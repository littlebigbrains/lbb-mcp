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
  EvalExampleWrite,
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
import { resolveDataset } from "./examples-read.js";

/** The kinds of source the import reads. */
export const IMPORT_KINDS = [
  "files",
  "archive",
  "dataset",
  "coco",
  "jsonl",
] as const;

/** Items one import call takes at most, as the route has it. */
export const IMPORT_ITEMS_MAX = 500;

export interface IntakeArgs {
  id?: string;
  name?: string;
  bytes?: number;
  sha256?: string;
  media?: string;
  batch?: boolean;
  source?: {
    kind: (typeof IMPORT_KINDS)[number];
    files?: string[];
    file?: string;
    dataset?: string;
    offset?: number;
    limit?: number;
  };
  mapping?: Record<string, unknown>;
  dry_run?: boolean;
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

/** The sample of an import at the level of detail: the items as they would be saved. */
function sampleView(sample: EvalExampleWrite[] | undefined, detail: Detail) {
  return (sample ?? []).map((item) => {
    if (detail === "full") return item;
    const labels = [
      ...new Set(
        (item.annotations ?? [])
          .map((annotation) =>
            annotation.body.kind === "label"
              ? annotation.body.label
              : undefined,
          )
          .filter((label): label is string => label !== undefined),
      ),
    ];
    return {
      key: item.key,
      status: item.status,
      slots: (item.slots ?? []).length,
      annotations: (item.annotations ?? []).length,
      ...(detail === "standard"
        ? { labels, ...(item.group ? { group: item.group } : {}) }
        : {}),
    };
  });
}

/** Check the source of an import and name a dataset source by its id. */
async function sourceOf(
  target: LbbClient,
  source: IntakeArgs["source"],
): Promise<NonNullable<IntakeArgs["source"]>> {
  if (!source || !IMPORT_KINDS.includes(source.kind))
    throw new BadArgument(
      `import requires source: {kind: ${IMPORT_KINDS.join(" | ")}, ...}. The kinds query, workflow_runs and reviews are not read yet`,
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
  if (
    source.kind === "files" &&
    (source.offset !== undefined || source.limit !== undefined)
  )
    throw new BadArgument(
      "source.offset and source.limit take a window of an archive, a COCO File, a JSON Lines File or a dataset. Kind files names at most 500 Files and takes no window",
      "source",
    );
  if (source.kind === "files") {
    const count = source.files?.length ?? 0;
    if (count < 1 || count > IMPORT_ITEMS_MAX)
      throw new BadArgument(
        `source.files is 1 to ${IMPORT_ITEMS_MAX} Files for kind files; import a larger set in several calls`,
        "source",
      );
  }
  if (["archive", "coco", "jsonl"].includes(source.kind) && !source.file)
    throw new BadArgument(
      `source.file is required for kind ${source.kind}: the SHA-256 of the ${source.kind === "archive" ? "archive (an upload with batch true)" : source.kind === "coco" ? "COCO File" : "JSON Lines File"}`,
      "source",
    );
  if (source.kind === "dataset") {
    if (!source.dataset)
      throw new BadArgument(
        "source.dataset is required for kind dataset: the id or exact name of a boxes or values dataset",
        "source",
      );
    return {
      ...source,
      dataset: await resolveDataset(target, source.dataset, "source"),
    };
  }
  return source;
}

function importRequest(
  id: string,
  source: NonNullable<IntakeArgs["source"]>,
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
    sample: sampleView(imported.sample, detail),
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
  return `${plural(c.read, "item")} read${window}: ${c.created} new, ${c.updated} replaced, ${c.unchanged} unchanged; ${plural(c.dropped_annotations, "annotation")} dropped, ${c.skipped} skipped${c.files_stored > 0 ? `, ${plural(c.files_stored, "File")} stored` : ""}.`;
}

/**
 * What an import preview cannot promise. The route has no pin to a commit and no `expected_rev` for the
 * items it replaces, so the preview's counts are of its own moment: an item that a person or another
 * call saves before the write is replaced by the import's state. The server checks the held-out rule
 * again at the write (an agent's gold on an item in `test` or `holdout` is refused before any write),
 * so this tool cannot widen what an agent may write there.
 */
const IMPORT_UNPINNED =
  "This route has no pin to a commit and no revision check for the items it replaces: the counts are of the preview's moment, and an item that a person or another call saves before the write is replaced by the import's state. The server checks again at the write that no agent gold lands on an item in test or holdout.";

export async function importAction(ctx: IntakeCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  const scope = requireScope(ctx.binding);
  const source = await sourceOf(target, args.source);
  const id = await resolveDataset(target, args.id);
  const request = importRequest(id, source, args.mapping);
  const bound = { dataset: id, source, mapping: args.mapping ?? null };
  const preview = isPreview(args.dry_run);
  const key =
    args.idempotency_key ??
    (preview ? target.idempotencyKey("datasets.import") : undefined);
  const links = consoleLinks(ctx.scope);
  const replay = { ...keep(args, detail), ...replayScope(ctx.binding) };
  const confirmOf = (given: string) =>
    confirmValue({
      action: "import",
      scope,
      graph: target.graphName,
      request: bound,
      key: given,
    });
  const writeCall = (confirm: string, given: string) =>
    call("import", {
      id,
      source,
      mapping: args.mapping,
      dry_run: false,
      confirm,
      idempotency_key: given,
      ...replay,
    });
  const nextWindow = (offset: number) =>
    call("import", {
      id,
      source: { ...source, offset },
      mapping: args.mapping,
      dry_run: true,
      ...replay,
    });

  if (preview) {
    const dry = await target.evals.examples.importExamples({
      ...request,
      dry_run: true,
    });
    const confirm = confirmOf(key!);
    return {
      summary: `Preview of the import into ${id}: ${importSummary(dry)} Nothing was written. An item that exists already is replaced by its new state. Show the person this preview and ask; then call import again with the next arguments.`,
      data: {
        ...importData(dry, detail),
        dry_run: true,
        confirm,
        idempotency_key: key,
        unpinned: IMPORT_UNPINNED,
      },
      counts: {
        read: dry.counts.read,
        created: dry.counts.created,
        updated: dry.counts.updated,
      },
      next: writeCall(confirm, key!),
      console: links.dataset(id),
    };
  }

  if (args.confirm === undefined) requireConfirm("import", undefined, "");
  if (!key)
    throw new BadArgument(
      "import with dry_run false needs idempotency_key: the one the preview answered. The confirm value names it",
      "idempotency_key",
    );
  requireConfirm("import", args.confirm, confirmOf(key));
  if (ctx.approval.canAsk()) {
    const dry = await target.evals.examples.importExamples({
      ...request,
      dry_run: true,
    });
    const asked = await ctx.approval.ask(
      `Import ${plural(dry.counts.read, "item")} into dataset ${oneLine(id)} in ${scopeLabel(scope)}, ${graphLabel(target, args.graph)} (${dry.counts.created} new, ${dry.counts.updated} replaced, ${dry.counts.unchanged} unchanged)? An item that exists already is replaced by its new state, including one that a person saved after the preview. The annotations are saved as the source states them.`,
    );
    if (!asked) throw declined();
  }
  const done = await target.evals.examples.importExamples(request, {
    idempotencyKey: key,
  });
  return {
    summary: `Imported into ${id}: ${importSummary(done)}${done.next_offset != null ? ` The source holds more: the next call starts at ${done.next_offset}.` : ""} The annotations are tagged via mcp; a person should review them before they count as truth.`,
    data: { ...importData(done, detail), idempotency_key: key },
    counts: {
      read: done.counts.read,
      created: done.counts.created,
      updated: done.counts.updated,
      unchanged: done.counts.unchanged,
    },
    next:
      done.next_offset != null
        ? nextWindow(done.next_offset)
        : call("items", { id, queue: "audit", ...replay }),
    console: links.dataset(id),
  };
}
