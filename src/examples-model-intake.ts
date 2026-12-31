// Generate synthetic routes through the scoped SDK transport: older supported
// client releases do not type this source.
import {
  LbbError,
  type EvalExampleWrite,
  type LbbClient,
} from "@littlebigbrain/client";
import { z } from "zod";
import type { Detail } from "./examples-answer.js";
import { importSample } from "./examples-views.js";

export const syntheticRoutesSource = z.strictObject({
  kind: z.literal("synthetic_routes"),
  seed: z.number().int().min(0).max(0xffffffff),
  per_route: z.number().int().min(1).max(8),
});
export type SyntheticSource = z.infer<typeof syntheticRoutesSource>;

export interface ImportPage {
  summary: string;
  data: Record<string, unknown>;
  counts: { read: number; created: number; updated: number; unchanged: number };
  next_offset?: number | null;
}

interface SyntheticImport {
  id: string;
  dataset: string;
  state: "dry_run" | "done";
  counts: ImportPage["counts"] & { total: number; updated: 0 };
  rights: { origin: string; trainable_by_default: boolean };
  source: SyntheticSource;
  generation: { recipe: "route/1"; model_calls: 0; review_required: true };
  sample: EvalExampleWrite[];
}

export async function importSyntheticRoutes(
  target: LbbClient,
  request: {
    dataset: string;
    source: SyntheticSource;
    mapping?: Record<string, unknown>;
    dry_run: boolean;
  },
  idempotencyKey: string,
  detail: Detail,
): Promise<ImportPage> {
  const { dataset, source, dry_run } = request;
  const result = await target
    .request<SyntheticImport>("POST", "/v1/evals/examples/import", {
      body: { ...request, via: "mcp" },
      idempotencyKey,
    })
    .catch((error: unknown) => {
      if (
        error instanceof LbbError &&
        (error.code === "import_source_unsupported" ||
          (error.status === 400 &&
            error.message.includes("unknown variant `synthetic_routes`")))
      )
        throw new LbbError(error.status, "", {
          type: error.type,
          code: error.code,
          param: error.param,
          request_id: error.requestId,
          doc_url: error.docUrl,
          message:
            "This server does not support the synthetic_routes import source. It needs a server with recipe route/1 and examples enabled.",
        });
      throw error;
    });
  if (
    result.dataset !== dataset ||
    result.state !== (dry_run ? "dry_run" : "done") ||
    result.source?.kind !== "synthetic_routes" ||
    result.source.seed !== source.seed ||
    result.source.per_route !== source.per_route ||
    result.generation?.recipe !== "route/1" ||
    result.generation.model_calls !== 0 ||
    result.generation.review_required !== true ||
    result.counts?.updated !== 0 ||
    !Array.isArray(result.sample) ||
    result.sample.some(
      (item) => item.status !== "todo" || (item.annotations?.length ?? 0) !== 0,
    )
  )
    throw new Error(
      "Expected a review-only synthetic_routes result (route/1, no model calls).",
    );
  const { id, state, counts, rights, generation } = result;
  return {
    summary: `${counts.read} synthetic route examples: ${counts.created} new, ${counts.unchanged} unchanged.`,
    data: {
      id,
      dataset,
      state,
      source: result.source,
      counts,
      rights,
      generation,
      mapping: {},
      sample: importSample(result.sample.slice(0, 6), detail),
    },
    counts,
  };
}
