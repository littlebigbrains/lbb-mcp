// Bringing data into a dataset of labelled items: the write actions `upload` and `import` of
// `lbb_datasets_manage`. They bind to `POST /v1/files/upload-url` and
// `POST /v1/evals/examples/import`.
//
// `upload` answers a signed URL for one File (or an archive). The tool never sends the bytes: the
// agent sends them with a PUT from where the file is. The URL is a credential for 15 minutes, so
// it is in the answer once, never in a summary, an error or a log line.
//
// `import` is a preview and then a write, as `examples-confirm.ts` describes. The server writes the
// annotations of an import with `via: mcp`, and refuses an agent's gold on an item that holds a
// `test` or `holdout` split.
import type {
  EvalExamplesImportRequest,
  EvalExamplesImported,
  LbbClient,
} from "@littlebigbrain/client";
import { graphLabel, oneLine } from "./approval.js";
import {
  type Answer,
  BadArgument,
  type ConsoleScope,
  type Detail,
  call,
  consoleLinks,
} from "./examples-answer.js";
import {
  type WriteApproval,
  type WriteBinding,
  confirmValue,
  declined,
  isPreview,
  replayScope,
  requireConfirm,
  requireScope,
  scopeLabel,
} from "./examples-confirm.js";
import {
  type ConfirmGuard,
  guardedImport,
  IMPORT_ITEMS_MAX,
  requireImportGuard,
} from "./examples-import-guard.js";
import { resolveDataset } from "./examples-read.js";
import { importSample } from "./examples-views.js";
import {
  type ImportPage,
  type SyntheticSource,
  importSyntheticRoutes,
} from "./examples-model-intake.js";

/** Kind files takes an explicit list; the other ordinary kinds support reviewed windows. */
export const WINDOWED_IMPORT_KINDS = [
  "archive",
  "dataset",
  "coco",
  "jsonl",
] as const;
const IMPORT_KINDS = ["files", ...WINDOWED_IMPORT_KINDS] as const;

interface OrdinarySource {
  kind: (typeof IMPORT_KINDS)[number];
  files?: string[];
  file?: string;
  dataset?: string;
  offset?: number;
  limit?: number;
}

export interface IntakeArgs {
  id?: string;
  name?: string;
  bytes?: number;
  sha256?: string;
  media?: string;
  batch?: boolean;
  source?: OrdinarySource | SyntheticSource;
  mapping?: Record<string, unknown>;
  dry_run?: boolean;
  guard?: ConfirmGuard;
  expected_source_digest?: string;
  expected_next_offset?: number;
  confirm?: string;
  idempotency_key?: string;
  detail?: string;
  graph?: string;
}

export interface IntakeCtx {
  target: LbbClient;
  args: IntakeArgs;
  detail: Detail;
  scope: ConsoleScope;
  approval: WriteApproval;
  binding: WriteBinding;
}

const SHA256 = /^[0-9a-f]{64}$/;
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function keep(
  args: { graph?: string },
  detail: Detail,
): Record<string, unknown> {
  return {
    ...(args.graph ? { graph: args.graph } : {}),
    ...(detail === "compact" ? {} : { detail }),
  };
}

// ---- upload ---------------------------------------------------------------------

export async function uploadAction(ctx: IntakeCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.name || args.name.length > 255)
    throw new BadArgument(
      "upload requires name: the File's name, 1 to 255 characters (for an archive, images.tar or images.tar.zst)",
      "name",
    );
  if (
    args.bytes === undefined ||
    !Number.isSafeInteger(args.bytes) ||
    args.bytes < 0
  )
    throw new BadArgument(
      "upload requires bytes: the exact size of the File in bytes",
      "bytes",
    );
  if (!args.sha256 || !SHA256.test(args.sha256))
    throw new BadArgument(
      "upload requires sha256: the SHA-256 of the File's bytes, 64 lower-case hex characters",
      "sha256",
    );
  if (!args.media)
    throw new BadArgument(
      "upload requires media: the media type of the File, for example image/png",
      "media",
    );
  const made = await target.files.uploadUrl({
    name: args.name,
    bytes: args.bytes,
    sha256: args.sha256,
    media: args.media,
    ...(args.batch !== undefined ? { batch: args.batch } : {}),
  });
  const source = made.batch
    ? { kind: "archive", file: made.sha256 }
    : { kind: "files", files: [made.sha256] };
  return {
    summary: `Upload URL for ${oneLine(made.name)} (${plural(made.bytes, "byte")}), valid for ${made.expires_in} seconds. Nothing is stored until the bytes arrive. The URL is a credential: use it for this File only and do not paste it into chat, logs or files.`,
    data: {
      upload: {
        method: made.method,
        url: made.url,
        expires_at: made.expires_at,
        expires_in: made.expires_in,
        name: made.name,
        bytes: made.bytes,
        sha256: made.sha256,
        media: made.media,
        batch: made.batch,
      },
      how: [
        `Send the File's bytes as the body of one ${made.method} request to upload.url, from where the File is. Add no other credential.`,
        `The body must be exactly ${made.bytes} bytes with the SHA-256 ${made.sha256}. Any other body is refused (upload_mismatch) and nothing is stored.`,
        made.batch
          ? "The archive is stored as one File. An import with source kind archive turns its entries into Files and items."
          : "The File is stored under its SHA-256. An import with source kind files makes an item of it.",
      ],
    },
    next: call("import", {
      id: "<dataset id>",
      source,
      dry_run: true,
      ...keep(args, detail),
    }),
  };
}

// ---- import ---------------------------------------------------------------------

/** Check the source of an import and name a dataset source by its id. */
async function sourceOf(
  target: LbbClient,
  source: IntakeArgs["source"],
  mapping: IntakeArgs["mapping"],
): Promise<NonNullable<IntakeArgs["source"]>> {
  if (source?.kind === "synthetic_routes") {
    if (mapping !== undefined && Object.keys(mapping).length !== 0)
      throw new BadArgument(
        "synthetic_routes takes no mapping or caller labels; omit mapping or pass {}.",
        "mapping",
      );
    return source;
  }
  if (!source || !IMPORT_KINDS.includes(source.kind))
    throw new BadArgument(
      `import requires source: {kind: ${IMPORT_KINDS.join(" | ")} | synthetic_routes, ...}. The kinds query, workflow_runs and reviews are not read yet`,
      "source",
    );
  const hex = (value: string, what: string) => {
    if (!SHA256.test(value))
      throw new BadArgument(
        `${what} is the SHA-256 of a File: 64 lower-case hex characters`,
        "source",
      );
  };
  for (const file of source.files ?? []) hex(file, "source.files");
  if (source.file !== undefined) hex(source.file, "source.file");
  if (["archive", "coco", "jsonl"].includes(source.kind) && !source.file)
    throw new BadArgument(
      `source.file is required for kind ${source.kind}: the SHA-256 of the ${source.kind === "archive" ? "archive (an upload with batch true)" : source.kind === "coco" ? "COCO File" : "JSON Lines File"}`,
      "source",
    );
  await requireImportGuard(target);
  if (source.kind === "files") return source;
  // The unqualified server limit is 500. Make the reviewed window explicit on both calls.
  const window = { ...source, limit: source.limit ?? IMPORT_ITEMS_MAX };
  if (source.kind === "dataset") {
    if (!source.dataset)
      throw new BadArgument(
        "source.dataset is required for kind dataset: the id or exact name of a boxes or values dataset",
        "source",
      );
    return {
      ...window,
      dataset: await resolveDataset(target, source.dataset, "source"),
    };
  }
  return window;
}

function importRequest(
  id: string,
  source: OrdinarySource,
  mapping: Record<string, unknown> | undefined,
): EvalExamplesImportRequest {
  return {
    dataset: id,
    source,
    ...(mapping
      ? { mapping: mapping as EvalExamplesImportRequest["mapping"] }
      : {}),
    via: "mcp",
  };
}

/** What an import answer shows: the counts, the reasons, the rights and the sample. `dropped` and `rights` are whole. */
function importData(
  imported: EvalExamplesImported,
  detail: Detail,
): Record<string, unknown> {
  return {
    id: imported.id,
    dataset: imported.dataset,
    state: imported.state,
    source: imported.source,
    ...(detail === "compact" ? {} : { mapping: imported.mapping }),
    counts: imported.counts,
    dropped: {
      unmapped_labels: imported.unmapped_labels ?? [],
      annotations: imported.counts.dropped_annotations,
      skipped: imported.counts.skipped,
      problems: imported.problems ?? [],
    },
    ...(imported.rights ? { rights: imported.rights } : {}),
    sample: importSample(imported.sample, detail),
    ...(imported.next_offset != null
      ? { next_offset: imported.next_offset }
      : {}),
  };
}

function importSummary(imported: EvalExamplesImported): string {
  const c = imported.counts;
  const window =
    c.total > c.read
      ? ` (${plural(c.read, "item")} of ${c.total.toLocaleString("en-US")} in the source)`
      : "";
  return `${plural(c.read, "item")} read${window}: ${c.created} new, ${c.unchanged} unchanged; ${plural(c.dropped_annotations, "annotation")} dropped, ${c.skipped} skipped${c.files_stored > 0 ? `, ${plural(c.files_stored, "File")} stored` : ""}.`;
}

export async function importAction(ctx: IntakeCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  const scope = requireScope(ctx.binding);
  const source = await sourceOf(target, args.source, args.mapping);
  const preview = isPreview(args.dry_run);
  const synthetic = source.kind === "synthetic_routes";
  const ordinary = !synthetic;
  if (
    (!ordinary || preview) &&
    (args.guard !== undefined || args.expected_next_offset !== undefined)
  )
    throw new BadArgument(
      "Only an ordinary import confirmation takes the guard and expected_next_offset from next.",
      "guard",
    );
  if (!ordinary && args.expected_source_digest !== undefined)
    throw new BadArgument(
      "Only ordinary imports take expected_source_digest.",
      "expected_source_digest",
    );
  if (ordinary && preview && source.offset && !args.expected_source_digest)
    throw new BadArgument(
      "A nonzero offset needs expected_source_digest from the first reviewed window. Follow next.",
      "expected_source_digest",
    );
  const id = await resolveDataset(target, args.id);
  const send = async (
    dry: boolean,
    key: string,
  ): Promise<ImportPage & { guard?: ConfirmGuard }> => {
    if (synthetic)
      return importSyntheticRoutes(
        target,
        {
          dataset: id,
          source,
          mapping: args.mapping,
          dry_run: dry,
        },
        key,
        detail,
      );
    const request = importRequest(id, source, args.mapping);
    const guard = dry
      ? {
          mode: "preview" as const,
          expected_source_digest: args.expected_source_digest,
        }
      : args.guard;
    if (!guard)
      throw new BadArgument(
        "Repeat the full guard from the reviewed preview.",
        "guard",
      );
    const page = await guardedImport(
      target,
      request,
      key,
      guard,
      args.expected_next_offset,
    );
    const { result } = page;
    return {
      guard: page.guard,
      data: importData(result, detail),
      summary: importSummary(result),
      counts: result.counts,
      next_offset: result.next_offset,
    };
  };
  const notice = synthetic
    ? `Recipe route/1 (seed ${source.seed}, ${source.per_route} per route) uses a fictional graph, makes no model calls and writes only todo items without gold. A person must review and label them. Confirmation does not pin the dataset.`
    : "Only new or identical items are accepted; existing edits are never replaced. Approve each window separately.";
  const bound = {
    dataset: id,
    source,
    mapping: args.mapping ?? null,
    expected_source_digest: args.expected_source_digest,
  };
  const key =
    args.idempotency_key ??
    (preview ? target.idempotencyKey("datasets.import") : undefined);
  const links = consoleLinks(ctx.scope);
  const replay = { ...keep(args, detail), ...replayScope(ctx.binding) };
  const pinOf = (guard?: ConfirmGuard, next?: number | null) =>
    guard ? { guard, expected_next_offset: next ?? undefined } : undefined;
  const confirmOf = (given: string, pin: ReturnType<typeof pinOf>) =>
    confirmValue({
      action: "import",
      scope,
      graph: target.graphName,
      request: bound,
      key: given,
      pin,
    });
  const writeCall = (
    confirm: string,
    given: string,
    pin: ReturnType<typeof pinOf>,
  ) =>
    call("import", {
      id,
      source,
      mapping: args.mapping,
      dry_run: false,
      ...pin,
      expected_source_digest: args.expected_source_digest,
      confirm,
      idempotency_key: given,
      ...replay,
    });
  const nextWindow = (offset: number) =>
    call("import", {
      id,
      source: { ...source, offset },
      mapping: args.mapping,
      // One key across windows, but a separate preview and approval for each one.
      idempotency_key: key,
      expected_source_digest: args.guard?.source_digest,
      dry_run: true,
      ...replay,
    });

  if (preview) {
    const dry = await send(true, key!);
    const pin = pinOf(dry.guard, dry.next_offset);
    const confirm = confirmOf(key!, pin);
    return {
      summary: `Preview of the import into ${id}: ${dry.summary} Nothing was written. ${notice} Show the person this preview and ask; then call import again with the next arguments.`,
      data: {
        ...dry.data,
        dry_run: true,
        confirm,
        idempotency_key: key,
        ...(synthetic ? { unpinned: notice } : { guard: dry.guard }),
      },
      counts: {
        read: dry.counts.read,
        created: dry.counts.created,
        updated: dry.counts.updated,
      },
      next: writeCall(confirm, key!, pin),
      console: links.dataset(id),
    };
  }

  if (args.confirm === undefined) requireConfirm("import", undefined, "");
  if (!key)
    throw new BadArgument(
      "import with dry_run false needs idempotency_key: the one the preview answered. The confirm value names it",
      "idempotency_key",
    );
  if (ordinary && !args.guard)
    throw new BadArgument(
      "An ordinary import write needs the full guard from its preview. Repeat next unchanged.",
      "guard",
    );
  requireConfirm(
    "import",
    args.confirm,
    confirmOf(key, pinOf(args.guard, args.expected_next_offset)),
  );
  if (ctx.approval.canAsk()) {
    const where = `dataset ${oneLine(id)} in ${scopeLabel(scope)}, ${graphLabel(target, args.graph)}`;
    let question: string;
    if (synthetic) {
      const dry = await send(true, key);
      question = `Import into ${where}? ${dry.summary} ${notice}`;
    } else {
      question = `Import the reviewed ${plural(args.guard!.revisions.length, "item")} into ${where} (preview ${args.guard!.expected_preview_digest})? ${notice}`;
    }
    if (!(await ctx.approval.ask(question))) throw declined();
  }
  const done = await send(false, key);
  return {
    summary: `Imported into ${id}: ${done.summary}${done.next_offset != null ? ` The source holds more: the next call starts at ${done.next_offset}.` : ""} ${synthetic ? "Review and label the todo items; no gold was generated." : "The annotations are tagged via mcp; a person should review them before they count as truth."}`,
    data: { ...done.data, idempotency_key: key },
    counts: {
      read: done.counts.read,
      created: done.counts.created,
      updated: done.counts.updated,
      unchanged: done.counts.unchanged,
    },
    next:
      done.next_offset != null
        ? nextWindow(done.next_offset)
        : call("items", { id, queue: synthetic ? "todo" : "audit", ...replay }),
    console: links.dataset(id),
  };
}
