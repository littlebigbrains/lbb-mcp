// The ordinary import wire protocol. Older supported SDKs do not type the guard;
// use their scoped transport, never their unguarded import helper.
import {
  LbbError,
  type EvalExamplesImportRequest,
  type EvalExamplesImported,
  type LbbClient,
} from "@littlebigbrain/client";
import { z } from "zod";
import { stableJson, ToolError } from "./tool-runtime.js";

export const IMPORT_ITEMS_MAX = 50;
export const importDigest = z.string().regex(/^[0-9a-f]{64}$/);
export const confirmGuard = z.strictObject({
  mode: z.literal("confirm"),
  source_digest: importDigest,
  expected_preview_digest: importDigest,
  revisions: z.array(z.string().min(1).nullable()).max(IMPORT_ITEMS_MAX),
});
export type ConfirmGuard = z.infer<typeof confirmGuard>;
type Guard =
  { mode: "preview"; expected_source_digest?: string } | ConfirmGuard;

export async function requireImportGuard(target: LbbClient): Promise<void> {
  const version = await target.request<{ capabilities?: unknown }>(
    "GET",
    "/version",
  );
  if (
    !Array.isArray(version?.capabilities) ||
    !version.capabilities.includes("examples_import_guard_v1")
  )
    throw new ToolError(
      "capability_missing",
      "This server does not advertise examples_import_guard_v1. No import was sent; update the server to preview and confirm ordinary imports.",
    );
}

const count = z.number().int().nonnegative();
const resultShape = z.object({
  object: z.literal("example_import"),
  id: z.string().regex(/^imp_[0-9a-f]{24}$/),
  counts: z.object({
    total: count,
    read: count.max(IMPORT_ITEMS_MAX),
    created: count,
    updated: z.literal(0),
    unchanged: count,
    skipped: count,
    dropped_annotations: count,
    files_stored: count,
  }),
  rights: z.object({ origin: z.string(), trainable_by_default: z.boolean() }),
  mapping: z.object({
    slots: z.record(z.string(), z.string()),
    labels: z.record(z.string(), z.string()),
    drop_unmapped: z.boolean(),
    as: z.literal("gold"),
  }),
  sample: z
    .array(z.object({ key: z.string() }))
    .max(3)
    .optional(),
  unmapped_labels: z.array(z.string()).optional(),
  problems: z.array(z.string()).optional(),
});

export async function guardedImport(
  target: LbbClient,
  request: EvalExamplesImportRequest,
  key: string,
  guard: Guard,
  expectedNextOffset?: number,
) {
  const dry_run = guard.mode === "preview";
  const result = await target
    .request<EvalExamplesImported & { guard?: unknown }>(
      "POST",
      "/v1/evals/examples/import",
      {
        body: { ...request, dry_run, guard },
        idempotencyKey: key,
      },
    )
    .catch((error: unknown) => {
      if (
        error instanceof LbbError &&
        error.status === 409 &&
        error.code === "import_preview_changed"
      )
        throw new LbbError(error.status, error.body, {
          ...error.error,
          code: error.code,
          message:
            "The reviewed import changed. Stop; get a fresh preview with a new key and ask for approval again. Earlier windows are not rolled back.",
        });
      throw error;
    });
  const invalid = () =>
    new ToolError(
      "invalid_import_response",
      dry_run
        ? "The server did not return a valid guarded preview for this request. No confirmation is available."
        : "The server did not return a valid receipt for the confirmed window. Do not advance; retry the original confirmation unchanged.",
    );
  const source = request.source;
  const defaults = { files: [], file: null, dataset: null };
  if (
    !resultShape.safeParse(result).success ||
    result.dataset !== request.dataset ||
    result.dry_run !== dry_run ||
    result.state !== (dry_run ? "dry_run" : "done") ||
    stableJson({ ...defaults, ...source }) !==
      stableJson({ ...defaults, ...result.source })
  )
    throw invalid();

  for (const [field, value] of Object.entries(request.mapping ?? {})) {
    // Mapping is echoed with defaults filled in (including slots when the input was {}).
    if (value == null || (field === "slots" && Object.keys(value).length === 0))
      continue;
    if (
      stableJson(value) !==
      stableJson(result.mapping[field as keyof typeof result.mapping])
    )
      throw invalid();
  }
  const { read, total, created, unchanged, skipped } = result.counts;
  const offset = source.offset ?? 0;
  const limit = source.limit ?? IMPORT_ITEMS_MAX;
  const next = offset + limit < total ? offset + limit : undefined;
  const windowSize = Math.min(total - offset, limit);
  if (
    (offset > 0 && offset >= total) ||
    read > windowSize ||
    read + skipped < windowSize ||
    created + unchanged !== read ||
    result.next_offset !== next ||
    (dry_run && result.counts.files_stored !== 0) ||
    (source.kind === "files" &&
      (total !== source.files?.length || read !== total))
  )
    throw invalid();

  if (guard.mode === "confirm") {
    // The write receipt has no guard. The continuation must match the one reviewed.
    if (
      result.guard !== undefined ||
      guard.revisions.length !== read ||
      next !== expectedNextOffset
    )
      throw invalid();
    return { result };
  }
  const pin = confirmGuard.safeParse(result.guard);
  if (
    !pin.success ||
    pin.data.revisions.length !== read ||
    pin.data.revisions.filter((rev) => rev === null).length !== created ||
    (guard.expected_source_digest !== undefined &&
      pin.data.source_digest !== guard.expected_source_digest)
  )
    throw invalid();
  return { result, guard: pin.data };
}
