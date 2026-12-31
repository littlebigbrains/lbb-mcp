// A frozen route diagnostic has two free reads (an estimate, and the manage
// preview that binds approval) and a non-idempotent, never-retried paid run.
import type { LbbClient } from "@littlebigbrain/client";
import { z } from "zod";
import { graphLabel } from "./approval.js";
import {
  type Answer,
  BadArgument,
  type ConsoleScope,
  call,
  consoleLinks,
  type Detail,
} from "./examples-answer.js";
import {
  confirmValue,
  declined,
  isPreview,
  replayScope,
  requireConfirm,
  requireScope,
  scopeLabel,
  type WriteApproval,
  type WriteBinding,
} from "./examples-confirm.js";
import {
  estimateRouteComparison,
  type RouteComparisonEstimate,
  type RouteComparisonRequest,
  runRouteComparison,
} from "./examples-diagnostics.js";
import { ToolError } from "./tool-runtime.js";

const modelId = z.string().regex(/^mdl_[0-9a-f]{24}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const stop = z
  .number()
  .int()
  .min(1)
  .max(100_000_000)
  .describe(
    "route_comparison: stop further dispatch at this amount in micro-USD; not a guaranteed bill ceiling. Defaults to the suggested stop on preview only.",
  );
const previewStop = z.object({ stop_micro_usd: stop.optional() });
const sourceFields = z.object({
  // Match the server's checked_id (25 lower-case hex), never its name lookup.
  id: z.string().regex(/^ds_[0-9a-f]{25}$/),
  version: z.string().regex(/^rel_[0-9a-f]{24}$/),
  root_digest: z.string().regex(/^blake3:[0-9a-f]{64}$/),
  graph_epoch: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,19})$/)
    .refine(
      (s) => s.length < 20 || s <= "18446744073709551615",
      "expected a canonical decimal u64",
    ),
  model: modelId,
});
const confirmationFields = z.object({
  expected_estimate_digest: sha256.describe(
    "route_comparison confirmation: repeat the preview's estimate_digest unchanged.",
  ),
  stop_micro_usd: stop,
  expected_jev: z
    .object({
      provider: z.string().min(1),
      model: z.string().min(1),
      effort: z.string().nullish(),
    })
    .strict()
    .describe(
      "route_comparison confirmation: the preview's exact Jev baseline.",
    ),
  pins: z
    .object({
      model: modelId,
      base_sha256: sha256,
      config_sha256: sha256,
      adapter_sha256: sha256,
    })
    .strict()
    .describe(
      "route_comparison confirmation: the preview's exact candidate model and artifact hashes.",
    ),
});
export const comparisonManageFields = {
  ...sourceFields.omit({ id: true }).partial().shape,
  ...confirmationFields.partial().shape,
};
type Source = z.infer<typeof sourceFields>;
type Confirmation = z.infer<typeof confirmationFields>;
export type ComparisonArgs = Partial<Source & Confirmation>;

type Context = {
  target: LbbClient;
  args: ComparisonArgs & {
    graph?: string;
    dry_run?: boolean;
    confirm?: string;
    idempotency_key?: string;
  };
  detail: Detail;
  scope: ConsoleScope;
  binding: WriteBinding;
};

function fields<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const path = issue.path.join(".");
  throw new BadArgument(
    `Missing or invalid route comparison field ${path}: ${issue.message}`,
    path,
  );
}

function frozen({ id, version, root_digest, graph_epoch }: Source) {
  return { dataset: id, release: version, root_digest, graph_epoch };
}

function replay(ctx: Context) {
  return {
    graph: ctx.args.graph,
    detail: ctx.detail === "compact" ? undefined : ctx.detail,
    ...replayScope(ctx.binding),
  };
}

function fromEstimate(e: RouteComparisonEstimate): Confirmation {
  return {
    expected_estimate_digest: e.estimate_digest,
    stop_micro_usd: e.suggested_stop_micro_usd,
    expected_jev: e.baseline,
    pins: e.candidate,
  };
}

async function estimateFor(target: LbbClient, source: Source) {
  const e = await estimateRouteComparison(target, {
    ...frozen(source),
    model: source.model,
  });
  if (
    e.diagnostic_only !== true ||
    e.qualifies !== false ||
    e.spend?.baseline_ceiling_verified !== false ||
    e.dataset !== source.id ||
    e.release !== source.version ||
    e.root_digest !== source.root_digest ||
    e.graph_epoch !== source.graph_epoch ||
    e.candidate?.model !== source.model ||
    !confirmationFields.safeParse(fromEstimate(e)).success
  )
    throw new ToolError(
      "route_comparison_estimate_invalid",
      "The server did not return a diagnostic-only estimate with the requested frozen source, model and spend pins. Do not run the comparison.",
    );
  return e;
}

const diagnostic =
  "Diagnostic only (qualifies: false); this never switches live routing.";
const spendWarning =
  "The Jev ceiling is unverified: stop_micro_usd stops further calls, not the final bill.";
const repeatWarning =
  "The paid run is non-idempotent: repeating it can spend again.";
function estimateSummary(e: RouteComparisonEstimate) {
  return `No model calls or spend. ${diagnostic} ${spendWarning}${e.spend.gpu_time_separate ? " GPU pod time is billed separately." : ""}`;
}

export async function routeComparisonEstimateAction(
  ctx: Context,
): Promise<Answer> {
  const source = fields(sourceFields, ctx.args);
  const estimate = await estimateFor(ctx.target, source);
  return {
    summary: `${estimateSummary(estimate)} Call lbb_datasets_manage with next to preview and get a bound confirm value before asking the person.`,
    data: { ...estimate },
    next: call("route_comparison", {
      dry_run: true,
      ...source,
      stop_micro_usd: estimate.suggested_stop_micro_usd,
      ...replay(ctx),
    }),
    console: consoleLinks(ctx.scope).version(source.id, source.version),
  };
}

export async function routeComparisonAction(
  ctx: Context & { approval: WriteApproval },
): Promise<Answer> {
  const { args, target } = ctx;
  const scope = requireScope(ctx.binding);
  const source = fields(sourceFields, args);
  const split = frozen(source);
  const console = consoleLinks(ctx.scope).version(source.id, source.version);
  if (args.idempotency_key !== undefined)
    throw new BadArgument(
      "A route comparison is non-idempotent and takes no idempotency key.",
      "idempotency_key",
    );
  // Hash exactly the body the SDK will send. The estimate digest binds the
  // server's estimate; unlike an idempotency key it does not deduplicate runs.
  const token = (request: RouteComparisonRequest) =>
    confirmValue({
      action: "route_comparison",
      scope,
      graph: target.graphName,
      request,
      key: request.expected_estimate_digest,
      pin: { ...split, estimate_digest: request.expected_estimate_digest },
    });
  if (isPreview(args.dry_run)) {
    const { stop_micro_usd } = fields(previewStop, args);
    const estimate = await estimateFor(target, source);
    const confirmation = {
      ...fromEstimate(estimate),
      stop_micro_usd: stop_micro_usd ?? estimate.suggested_stop_micro_usd,
    };
    const confirm = token({ ...split, ...confirmation });
    return {
      summary: `${estimateSummary(estimate)} ${repeatWarning} Show the person this preview (stop_micro_usd: ${confirmation.stop_micro_usd}); only after approval repeat next unchanged.`,
      data: { dry_run: true, estimate, confirm, unpinned: false },
      next: call("route_comparison", {
        dry_run: false,
        confirm,
        ...source,
        ...confirmation,
        ...replay(ctx),
      }),
      console,
    };
  }

  // No lookups, including a capability probe, before confirmation and approval.
  const request = { ...split, ...fields(confirmationFields, args) };
  requireConfirm("route_comparison", args.confirm, token(request));
  if (request.pins.model !== source.model)
    throw new BadArgument(
      "model must match the candidate pins from the preview.",
      "model",
    );
  if (
    ctx.approval.canAsk() &&
    !(await ctx.approval.ask(
      `Run the paid route comparison on dataset ${source.id}, version ${source.version}, model ${source.model} in ${scopeLabel(scope)}, ${graphLabel(target, args.graph)}, with stop_micro_usd: ${request.stop_micro_usd}? ${diagnostic} ${spendWarning} GPU pod time, if used, is billed separately. ${repeatWarning}`,
    ))
  )
    throw declined();
  const result = await runRouteComparison(target, request);
  if (result.diagnostic_only !== true || result.qualifies !== false)
    throw new ToolError(
      "route_comparison_result_invalid",
      `The paid run did not return a diagnostic-only, non-qualifying result. ${repeatWarning}`,
    );
  return {
    summary: `${diagnostic} ${repeatWarning}`,
    data: { ...result },
    console,
  };
}
