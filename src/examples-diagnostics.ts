// The frozen diagnostic wire types from the API schema. Client 0.42–0.44
// provides the scoped request transport, but doesn't export these schemas.
import {
  LbbCapabilityError,
  type LbbClient,
  type ModelTrialModel,
} from "@littlebigbrain/client";

type FrozenSplit = {
  dataset: string;
  release: string;
  root_digest: string;
  graph_epoch: string; // decimal u64, including above Number.MAX_SAFE_INTEGER
};

type ClassificationArm = {
  accuracy: number;
  brier: number | null;
  calibrated: number;
  ece: number | null;
  examples: number;
  failed: number;
  macro_f1: number;
  predicted: number;
  sha256: string;
};

type ClassificationReport = FrozenSplit & {
  accuracy_delta: number;
  attribution: string;
  baseline: ClassificationArm;
  candidate: ClassificationArm;
  ci_high: number | null;
  ci_low: number | null;
  groups: number;
  object: string;
  params: string;
  promotion_eligible: boolean;
  scorer: string;
  split: string;
  task: string;
};

type CandidatePins = {
  adapter_sha256: string;
  base_sha256: string;
  config_sha256: string;
  model: string;
};

type RouteDiagnostic = FrozenSplit & {
  baseline: ModelTrialModel;
  candidate: CandidatePins;
  destination: string;
  diagnostic_only: boolean;
  object: string;
  processor: string | null;
  qualifies: boolean;
  test_rows: number;
};

export type RouteComparisonEstimate = RouteDiagnostic & {
  estimate_digest: string;
  overlapping_test_rows: number;
  spend: {
    baseline_ceiling_verified: boolean;
    baseline_estimated_micro_usd: number;
    candidate_estimated_micro_usd: number;
    candidate_per_call_micro_usd: number;
    estimated_micro_usd: number;
    gpu_time_separate: boolean;
  };
  suggested_stop_micro_usd: number;
  verified_training_sources: number;
};

export type RouteComparisonRequest = FrozenSplit & {
  expected_estimate_digest: string;
  expected_jev: ModelTrialModel;
  pins: CandidatePins;
  stop_micro_usd: number;
};

type RouteComparison = RouteDiagnostic & {
  metrics: unknown;
  spend: {
    actual_micro_usd: number;
    baseline_ceiling_verified: boolean;
    estimated_micro_usd: number;
    gpu_time_separate: boolean;
    stop_micro_usd: number;
  };
};

async function requireCapability(target: LbbClient, capability: string) {
  const version = await target.request<{ capabilities?: unknown }>(
    "GET",
    "/version",
  );
  const capabilities = version?.capabilities;
  if (
    !Array.isArray(capabilities) ||
    !capabilities.every((c) => typeof c === "string") ||
    !capabilities.includes(capability)
  )
    throw new LbbCapabilityError(capability);
}

export async function classificationReport(
  target: LbbClient,
  query: FrozenSplit & {
    task: string;
    baseline_sha256: string;
    candidate_sha256: string;
  },
) {
  await requireCapability(target, "examples_classification_report_v1");
  return target.request<ClassificationReport>(
    "GET",
    "/v1/evals/examples/classification-report",
    { query },
  );
}

const routePath = "/v1/evals/examples/route-comparison";
const routeCapability = "examples_route_comparison_v1";

export async function estimateRouteComparison(
  target: LbbClient,
  body: FrozenSplit & { model: string },
) {
  await requireCapability(target, routeCapability);
  return target.request<RouteComparisonEstimate>(
    "POST",
    `${routePath}/estimate`,
    { query: { expected_graph_epoch: body.graph_epoch }, body },
  );
}

export async function runRouteComparison(
  target: LbbClient,
  body: RouteComparisonRequest,
) {
  await requireCapability(target, routeCapability);
  // Repeating dispatch can spend again, even if the first response was lost.
  return target.request<RouteComparison>("POST", routePath, {
    query: { expected_graph_epoch: body.graph_epoch },
    body,
    retry: false,
    maxRetries: 0,
  });
}
