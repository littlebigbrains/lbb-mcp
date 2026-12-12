// Models that ran outside LBB (lbb_evals_manage actions model_start, model_log, model_finish and model_note; the
// reads are model_get and run_models of lbb_evals). A training that ran on any GPU logs into LBB and becomes a model
// with `source: external`: the same id, page and lineage as a model LBB trained. These four actions write the model's
// record and its metric curve in the graph and nothing else: they run no GPU, hold no money and spend no balance.
// The routes keep what the record says: a param does not change once it is logged (409 param_conflict), a model that
// ended takes no more points (409 model_finished), a name held by a trained model is refused (409
// model_source_conflict), and a model holds a bounded number of points (400 metric_points_limit).
// Two more actions state what ran outside LBB: model_results (numbers a caller states of a model on a test, kept as
// `kind: reported`, never scored by LBB) and models_import (many models, described datasets and reported results in
// one call, with a dry run that writes nothing). A dataset outside LBB is a described dataset, named by its name and
// version; LBB never trains on one (400 described_dataset_not_trainable).
import { LbbError, type LbbClient, type Schemas } from "@littlebigbrain/client";
import type { z } from "zod";
import { moneyText, runnableOf } from "./eval-run-figures.js";
import {
  METRIC_POINTS_BATCH_MAX,
  REPORTED_RESULTS_BATCH_MAX,
} from "./tool-contracts.js";
import type {
  describedDatasetSchema,
  importModelSchema,
  importResultSchema,
  metricPointSchema,
  modelBaseSchema,
  modelCodeSchema,
  modelComputeSchema,
  modelCostSchema,
  modelDatasetSchema,
  modelFiguresSchema,
  modelOutputSchema,
  modelParentSchema,
  modelRewardSchema,
  reportedResultSchema,
} from "./tool-contracts.js";
import {
  compactLimits,
  enrichError,
  envelope,
  errorResult,
  normalizeDetail,
  ToolError,
  toolResult,
} from "./tool-runtime.js";

type Model = Schemas["EvalModel"];
type Json = Record<string, unknown>;

/** The actions that write the record of a model that ran outside LBB, the numbers reported of it, and an import. */
export type ExternalModelAction =
  | "model_start"
  | "model_log"
  | "model_finish"
  | "model_note"
  | "model_results"
  | "models_import";

/** What the actions take: the arguments of the tool, by the names of the routes' fields. */
export interface ExternalModelArgs {
  /** `model_log`, `model_finish`, `model_note`, `model_results`: the model's id (`mdl_…`). */
  id?: string;
  /** `model_start`: the model's name. */
  name?: string;
  /** `model_start`: `running` (default) or `planned`. `model_finish`: `done`, `failed` or `stopped`. */
  status?: string;
  group?: string;
  tags?: string[];
  base?: z.infer<typeof modelBaseSchema>;
  architecture?: string;
  method?: string;
  parent?: z.infer<typeof modelParentSchema>;
  control?: string;
  factor_declared?: string[];
  hypothesis?: string;
  notes?: string;
  datasets?: z.infer<typeof modelDatasetSchema>[];
  reward?: z.infer<typeof modelRewardSchema>[];
  params?: Record<string, string>;
  non_semantic?: string[];
  seed?: number;
  code?: z.infer<typeof modelCodeSchema>;
  compute?: z.infer<typeof modelComputeSchema>;
  /** `model_log`: the metric points of the batch, at most `METRIC_POINTS_BATCH_MAX`. */
  points?: z.infer<typeof metricPointSchema>[];
  figures?: z.infer<typeof modelFiguresSchema>;
  cost?: z.infer<typeof modelCostSchema>;
  outputs?: z.infer<typeof modelOutputSchema>[];
  /** `model_note`: the owner's decision. */
  decision?: "keep" | "drop" | "park";
  decision_note?: string;
  /** `model_start`: a key of the caller, so a retry after a lost answer starts nothing twice. */
  idempotency_key?: string;
  /** `model_results`: the numbers stated of the model, at most `REPORTED_RESULTS_BATCH_MAX`. */
  results?: z.infer<typeof reportedResultSchema>[];
  /** `models_import`: always stated. `true` checks and reports; `false` writes. */
  dry_run?: boolean;
  /** `models_import`: the described datasets, the models and the reported results of the import. */
  import_datasets?: z.infer<typeof describedDatasetSchema>[];
  import_models?: z.infer<typeof importModelSchema>[];
  import_results?: z.infer<typeof importResultSchema>[];
}

/** What a server whose `@littlebigbrain/client` is older than the calls of a model that ran outside LBB answers. */
export const EXTERNAL_CLIENT_TOO_OLD_TEXT =
  "This MCP server runs on a @littlebigbrain/client that has no calls for a model that ran outside LBB (client.evals.startExternalModel, updateExternalModel, finishExternalModel, logModelMetrics, noteModel), so nothing was sent. Install a client release that has them and start the server again.";

/** The evals calls, when the client has the five of a model that ran outside LBB. An older client has not: the actions then answer with one plain error. */
function withExternalModels(target: LbbClient): LbbClient["evals"] {
  const evals = target.evals as Partial<LbbClient["evals"]>;
  if (
    typeof evals.startExternalModel !== "function" ||
    typeof evals.updateExternalModel !== "function" ||
    typeof evals.finishExternalModel !== "function" ||
    typeof evals.logModelMetrics !== "function" ||
    typeof evals.noteModel !== "function"
  )
    throw new ToolError("client_too_old", EXTERNAL_CLIENT_TOO_OLD_TEXT);
  return target.evals;
}

/** What a server whose `@littlebigbrain/client` has the calls of T1 but not the two of reported results and import answers. */
export const RESULTS_CLIENT_TOO_OLD_TEXT =
  "This MCP server runs on a @littlebigbrain/client that has no calls for reported results and imports (client.evals.reportModelResults, importModels), so nothing was sent. Install a client release that has them and start the server again.";

/** The call of `model_results`, when the client has it. */
function withReportedResults(
  target: LbbClient,
): Pick<LbbClient["evals"], "reportModelResults"> {
  const evals = target.evals as Partial<LbbClient["evals"]>;
  if (typeof evals.reportModelResults !== "function")
    throw new ToolError("client_too_old", RESULTS_CLIENT_TOO_OLD_TEXT);
  return target.evals;
}

/** The call of `models_import`, when the client has it. */
function withImport(
  target: LbbClient,
): Pick<LbbClient["evals"], "importModels"> {
  const evals = target.evals as Partial<LbbClient["evals"]>;
  if (typeof evals.importModels !== "function")
    throw new ToolError("client_too_old", RESULTS_CLIENT_TOO_OLD_TEXT);
  return target.evals;
}

/** What a model's id looks like: `mdl_` and 24 hex characters. */
const MODEL_ID = /^mdl_/;

function modelId(action: string, id: string | undefined): string {
  if (!id || !MODEL_ID.test(id))
    throw new Error(`${action} requires id (a model id, mdl_…)`);
  return id;
}

/** `value` without its null, undefined, empty-array and empty-object fields, at every depth. A zero and a false stay. */
export function dropEmpty<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => dropEmpty(item)) as T;
  if (value && typeof value === "object") {
    const kept: Json = {};
    for (const [key, field] of Object.entries(value as Json)) {
      const shown = dropEmpty(field);
      if (shown === null || shown === undefined) continue;
      if (Array.isArray(shown) && shown.length === 0) continue;
      if (
        typeof shown === "object" &&
        !Array.isArray(shown) &&
        Object.keys(shown).length === 0
      )
        continue;
      kept[key] = shown;
    }
    return kept as T;
  }
  return value;
}

/** What an agent says of the cost of a model that ran outside LBB: the caller's own figure, with its currency. */
function costText(cost: Model["cost"]): string | undefined {
  if (!cost) return undefined;
  if (cost.source === "unknown") return "unknown (the caller did not say)";
  const amount = moneyText(cost, undefined);
  return `${amount} (${cost.source === "reported" ? "as the caller reported it" : cost.source})`;
}

/**
 * What an agent does next with a model that ran outside LBB, by its status. At most 300 characters: the compact
 * detail cuts a string there.
 */
export function externalNote(model: Model): string {
  const status: string = model.status;
  switch (status) {
    case "planned":
      return "A planned model: it has not started. model_start with the same name starts it (status running); until then a start with other fields replaces the plan.";
    case "running":
      return "It runs outside LBB and has no weights LBB can run. model_log adds points, params and tags; model_finish ends it. A model that sends nothing for 24 hours shows stopped (no_heartbeat).";
    case "done":
      return "It ran outside LBB and ended: it has no weights LBB can run. model_note records the hypothesis and the decision (keep, drop or park). outputs lists the files it named.";
    case "failed":
      return "It ran outside LBB and failed. model_note records why and the decision (keep, drop or park).";
    case "stopped":
      return model.stopped_reason === "no_heartbeat"
        ? "Its script sent no heartbeat for 24 hours, so it shows stopped. model_log reaches it if it has not ended (409 model_finished if it has); model_finish ends it."
        : "It ended as stopped, with no verdict. model_note records why and the decision (keep, drop or park).";
    default:
      return `The status ${JSON.stringify(status)} is not one this package names. It comes from a newer server: read the model as it is.`;
  }
}

type Reported = NonNullable<Model["reported_results"]>[number];

/** Data outside LBB as one word: its name and its version. */
function describedLabel(described: { name: string; version: string }): string {
  return `${described.name}@${described.version}`;
}

/** What names a test: the caller's name for it, else its described dataset, else the release or the dataset it is. */
function testName(test: Reported["test"]): string | undefined {
  return (
    test.name ??
    (test.described ? describedLabel(test.described) : undefined) ??
    test.release ??
    test.dataset ??
    undefined
  );
}

/** How many numbers `model_get` lists of a model, by the detail level: the level never cuts the list. */
export function reportedLimit(detail: string | undefined): number {
  return compactLimits(normalizeDetail(detail)).maxItems;
}

/**
 * The numbers reported of a model, apart from anything LBB scored: `kind` reported, how many there are, and the
 * first `limit` as one short record each (the test, the scorer's name, the label, the value and its interval).
 * `more` says how many are left out. Nothing when the model has none.
 */
export function reportedResultsView(
  results: Model["reported_results"],
  limit: number,
) {
  if (!results?.length) return undefined;
  const settings = (result: Reported) => {
    const text = Object.entries(result.test_settings ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join(", ");
    return text.length > 80 ? `${text.slice(0, 77)}...` : text || undefined;
  };
  return dropEmpty({
    kind: "reported",
    count: results.length,
    results: results.slice(0, limit).map((result) => ({
      test: testName(result.test),
      reference: result.test.reference,
      scorer: result.scorer.name,
      label: result.label,
      value: result.value,
      ci: result.ci,
      settings: settings(result),
    })),
    more: results.length > limit ? results.length - limit : undefined,
  });
}

/** A dataset of a model: data outside LBB shows as `described: name@version`. */
function datasetView(dataset: Model["datasets"][number]) {
  const { described, ...rest } = dataset;
  if (!described) return dataset;
  return { ...rest, name: undefined, described: describedLabel(described) };
}

/**
 * A model that ran outside LBB as `model_get` shows it: the server's record without what only a trained model has
 * (the recipe, the GPU hold, the quote), the fields it does not have left out, `runnable` (never), the cost as text
 * and a note for the next step. The tracking fields stay under the names the route has: method, base, tags, group,
 * hypothesis, decision, control, parent, factor_declared, code, compute, reward, params and the digests.
 */
export function externalModelView(
  model: Model,
  outcome?: string,
  limit = reportedLimit(undefined),
) {
  const { id, name, source, status, run, cost, ...rest } = model;
  // An external model has no recipe: the field is empty.
  const record: Partial<typeof rest> = { ...rest };
  delete record.recipe;
  delete record.reported_results;
  const times = dropEmpty({
    started: run?.started,
    ended: run?.ended,
    gpu_seconds: run?.gpu_seconds,
  });
  return dropEmpty({
    id,
    name,
    source,
    status,
    ...runnableOf(model),
    ...record,
    ...(Object.keys(times).length ? { run: times } : {}),
    ...(model.datasets?.length
      ? { datasets: model.datasets.map(datasetView) }
      : {}),
    reported_results: reportedResultsView(model.reported_results, limit),
    cost: costText(cost),
    ...(outcome ? { outcome } : {}),
    note: externalNote(model),
  });
}

/** A model that ran outside LBB in a few lines: what the answer of `model_finish` shows. */
function externalSummary(model: Model) {
  const files = model.outputs?.files ?? [];
  return dropEmpty({
    id: model.id,
    name: model.name,
    source: model.source,
    status: model.status,
    stopped_reason: model.stopped_reason,
    method: model.method,
    base: model.base?.name,
    group: model.group,
    tags: model.tags,
    decision: model.decision,
    figures: model.figures,
    cost: costText(model.cost),
    final_metrics: model.outputs?.final_metrics,
    outputs: files.length
      ? { files: files.length, kinds: [...new Set(files.map((f) => f.kind))] }
      : undefined,
    factor_digest: model.factor_digest,
  });
}

/** What the route's answer to a note holds of the intent and the decision, as stored. */
function noteView(model: Model) {
  return dropEmpty({
    id: model.id,
    name: model.name,
    status: model.status,
    hypothesis: model.hypothesis,
    decision: model.decision,
    decision_note: model.decision_note,
    decided_at: model.decided_at,
    tags: model.tags,
    notes: model.notes,
  });
}

/** What a refusal of these routes means for an agent, appended to the server's message. */
const HINTS: Record<string, string> = {
  param_conflict:
    "A param does not change once it is logged: log the new value under another key, or start a new model with another name.",
  model_finished:
    "The model has ended: it takes no more points, params or outputs. model_note still records the hypothesis, the decision, tags and notes.",
  model_source_conflict:
    "A model that LBB trained holds this name (or the name is the other source's): choose another name.",
  metric_points_limit:
    "A model holds at most 1,000 metric names, 1,000,000 points and 1,000 batches: send fewer, larger batches (up to 1,000 points each) and stop logging what no curve needs.",
  described_dataset_conflict:
    "A described dataset is found by its name and version, and it holds another value of a field you state. Use another version for other content, or leave the field out.",
  described_dataset_not_trainable:
    "A described dataset names data outside LBB: LBB neither trains on it nor releases it. Name it in a model that ran outside LBB (model_start, models_import).",
};

/** The error with a sentence that says what to do about it, and what an earlier part of the call already wrote. */
function explain(error: unknown, written?: string): unknown {
  if (!(error instanceof LbbError)) return error;
  const hint = error.code ? HINTS[error.code] : undefined;
  if (!hint && !written) return error;
  return new LbbError(error.status, error.body, {
    ...(error.error ?? {}),
    message: [error.message, hint, written].filter(Boolean).join(" "),
  } as ConstructorParameters<typeof LbbError>[2]);
}

/** The fields of a call that name something, as the route takes them. */
function listed<T>(value: T[] | undefined): { value: T[] } | undefined {
  return value?.length ? { value } : undefined;
}

/** A dataset as the route takes it: a dataset in LBB is named by `dataset` (`id` is the tool's word); data outside LBB by `described`. */
function wireDataset({
  id,
  ...rest
}: z.infer<typeof modelDatasetSchema>): Schemas["EvalExternalDataset"] {
  return id === undefined ? rest : { dataset: id, ...rest };
}

/** A model of an import as the route takes it: the datasets of the model are named as in a start. */
function importModelBody({
  datasets,
  ...rest
}: z.infer<typeof importModelSchema>): Schemas["EvalImportModel"] {
  return {
    ...rest,
    ...(listed(datasets) ? { datasets: datasets?.map(wireDataset) } : {}),
  };
}

/** The body of an import: `dry_run` always stated, and at least one of the datasets, the models and the results. */
function importBody(
  args: ExternalModelArgs,
): Schemas["EvalModelImportRequest"] {
  if (typeof args.dry_run !== "boolean")
    throw new Error(
      "models_import requires dry_run: true checks everything and writes nothing, false writes",
    );
  if (
    !args.import_datasets?.length &&
    !args.import_models?.length &&
    !args.import_results?.length
  )
    throw new Error(
      "models_import requires import_datasets, import_models or import_results",
    );
  return {
    dry_run: args.dry_run,
    ...(listed(args.import_datasets) ? { datasets: args.import_datasets } : {}),
    ...(listed(args.import_models)
      ? { models: args.import_models?.map(importModelBody) }
      : {}),
    ...(listed(args.import_results) ? { results: args.import_results } : {}),
  };
}

/** The body of a start: the fields the caller named. A dataset is named by `dataset` on the route; `id` is the tool's word. */
function startBody(
  args: ExternalModelArgs,
): Schemas["EvalExternalModelStartRequest"] {
  if (!args.name) throw new Error("model_start requires name");
  if (
    args.status !== undefined &&
    args.status !== "running" &&
    args.status !== "planned"
  )
    throw new Error("model_start status is running (default) or planned");
  return {
    name: args.name,
    ...(args.status ? { status: args.status } : {}),
    ...(args.group ? { group: args.group } : {}),
    ...(listed(args.tags) ? { tags: args.tags } : {}),
    ...(args.base ? { base: args.base } : {}),
    ...(args.architecture ? { architecture: args.architecture } : {}),
    ...(args.method ? { method: args.method } : {}),
    ...(args.parent ? { parent: args.parent } : {}),
    ...(args.control ? { control: args.control } : {}),
    ...(listed(args.factor_declared)
      ? { factor_declared: args.factor_declared }
      : {}),
    ...(args.hypothesis ? { hypothesis: args.hypothesis } : {}),
    ...(args.notes ? { notes: args.notes } : {}),
    ...(listed(args.datasets)
      ? { datasets: args.datasets?.map(wireDataset) }
      : {}),
    ...(listed(args.reward) ? { reward: args.reward } : {}),
    ...(args.params && Object.keys(args.params).length
      ? { params: args.params }
      : {}),
    ...(listed(args.non_semantic) ? { non_semantic: args.non_semantic } : {}),
    ...(args.seed !== undefined ? { seed: args.seed } : {}),
    ...(args.code ? { code: args.code } : {}),
    ...(args.compute ? { compute: args.compute } : {}),
  } as Schemas["EvalExternalModelStartRequest"];
}

/** The fields of a `model_log` call that go to the update route (the points go to the metrics route). */
function updateBody(
  args: ExternalModelArgs,
): Schemas["EvalExternalModelUpdateRequest"] {
  return {
    ...(args.params && Object.keys(args.params).length
      ? { params: args.params }
      : {}),
    ...(listed(args.non_semantic) ? { non_semantic: args.non_semantic } : {}),
    ...(listed(args.tags) ? { tags: args.tags } : {}),
    ...(listed(args.outputs) ? { outputs: args.outputs } : {}),
    ...(args.figures && Object.keys(args.figures).length
      ? { figures: args.figures }
      : {}),
  };
}

/** The characters the answer of an import keeps, about: counts, the fields with something unknown, and the first issues. */
const IMPORT_ANSWER_CHARS = 2_000;
/** The most issues the answer of an import lists, and the fields it lists. */
const IMPORT_ISSUES_SHOWN = 10;
const IMPORT_FIELDS_SHOWN = 12;

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** How many entries an import creates, finds as stated or refuses. A word of a newer server counts under its own name. */
function tallyActions(entries: { action: string }[]): Record<string, number> {
  const counts: Record<string, number> = { create: 0, exists: 0, conflict: 0 };
  for (const entry of entries)
    counts[entry.action] = (counts[entry.action] ?? 0) + 1;
  return counts;
}

/**
 * The answer of an import in about 2,000 characters: the counts of datasets, models and results by action, the fields
 * that some model does not know or that conflict, the first issues, and what to do next. An issue shows its item, name,
 * code, param and the start of its message; when the answer would be longer, the later issues are left out (`issues_more`).
 */
export function importAnswer(report: Schemas["EvalModelImportReport"]) {
  const results = { create: 0, update: 0, unchanged: 0 };
  for (const entry of report.results) {
    results.create += entry.create;
    results.update += entry.update;
    results.unchanged += entry.unchanged;
  }
  const fieldRows = Object.entries(report.fields ?? {})
    .filter(([, count]) => count.unknown > 0 || count.conflicts > 0)
    .sort(
      ([a, x], [b, y]) =>
        y.conflicts - x.conflicts ||
        y.unknown - x.unknown ||
        a.localeCompare(b),
    );
  const issueRows = report.issues.map((issue) => ({
    item: issue.item,
    name: cut(issue.name, 40),
    code: issue.code,
    param: issue.param ? cut(issue.param, 40) : undefined,
    message: cut(issue.message, 100),
  }));
  const counted = `${report.datasets.length} datasets, ${report.models.length} models, ${results.create + results.update + results.unchanged} results`;
  const issueCount = report.issues.length + (report.issues_more ?? 0);
  const clean = issueCount === 0;
  const summary = report.applied
    ? `import applied: ${counted} written`
    : `${report.dry_run ? "dry run" : "import not applied"}: ${counted}; ${clean ? "no issues" : `${issueCount} issues`}, nothing was written`;
  const note = report.applied
    ? "The datasets, models and results are written. A call sent again changes nothing."
    : clean
      ? "Nothing was written. Run again with the same import_datasets, import_models and import_results and dry_run=false to write them."
      : "The import writes nothing while an item is refused. Fix the items in issues, then run the dry run again.";
  const next: Json = report.applied
    ? { tool: "lbb_evals", action: "run_models" }
    : { action: "models_import", dry_run: !clean };
  const view = (shown: number) =>
    dropEmpty({
      dry_run: report.dry_run,
      applied: report.applied,
      datasets: tallyActions(report.datasets),
      models: tallyActions(report.models),
      results,
      fields: Object.fromEntries(fieldRows.slice(0, IMPORT_FIELDS_SHOWN)),
      fields_more:
        fieldRows.length > IMPORT_FIELDS_SHOWN
          ? fieldRows.length - IMPORT_FIELDS_SHOWN
          : undefined,
      issues: issueRows.slice(0, shown),
      issues_more: issueCount > shown ? issueCount - shown : undefined,
      note,
    });
  // Longer than the budget: keep fewer issues, never fewer than one.
  let shown = Math.min(issueRows.length, IMPORT_ISSUES_SHOWN);
  while (
    shown > 1 &&
    JSON.stringify({ summary, data: view(shown), next }).length >
      IMPORT_ANSWER_CHARS
  )
    shown -= 1;
  return toolResult({ summary, data: view(shown), next });
}

/** What one answer is: a summary line, the data and the `next` call that follows. */
function answer(
  label: string,
  summary: string,
  data: Json,
  detail: string | undefined,
  next: Json | undefined,
) {
  return toolResult({ ...envelope(label, data, detail, next), summary });
}

/**
 * `model_start` (a model that ran outside LBB: idempotent by name), `model_log` (metric points, and params, tags and
 * outputs), `model_finish` (its end: done, failed or stopped) and `model_note` (the hypothesis and the decision).
 * None of them spends money or runs anything: each writes the model's record in the graph.
 */
export function externalModelAction(
  client: LbbClient,
  target: LbbClient,
  action: ExternalModelAction,
  args: ExternalModelArgs,
  detail: string | undefined,
) {
  if (action === "model_results" || action === "models_import")
    return reportedAction(client, target, action, args, detail);
  const label = `lbb_evals.${action}`;
  return (async () => {
    try {
      const evals = withExternalModels(target);
      switch (action) {
        case "model_start": {
          const body = startBody(args);
          const model = await evals.startExternalModel(
            body,
            args.idempotency_key
              ? { idempotencyKey: args.idempotency_key }
              : {},
          );
          // What the answer says to do next depends on where the model is: a plan starts, a model that
          // ended is read, any other is logged into.
          const status: string = model.status;
          const ended = status === "done" || status === "failed";
          return answer(
            label,
            `${model.name} is ${model.status} (${model.id}, source ${model.source})`,
            dropEmpty({
              id: model.id,
              name: model.name,
              status: model.status,
              source: model.source,
              factor_digest: model.factor_digest,
              factor_digest_noseed: model.factor_digest_noseed,
              note:
                status === "planned"
                  ? "A planned model has not started: model_start with the same name (and no status, or running) starts it. The same name again is the same model, so a repeat changes nothing."
                  : ended
                    ? `The model of this name has ended (${status}): the same name is the same model, so use another name for a new one. model_note records the decision.`
                    : "The same name again answers this model as it stands. Log with model_log (id); a param does not change once it is logged (param_conflict). model_finish ends it.",
            }),
            detail,
            status === "planned"
              ? { action: "model_start", name: model.name }
              : ended
                ? { tool: "lbb_evals", action: "model_get", id: model.id }
                : { action: "model_log", id: model.id },
          );
        }
        case "model_log": {
          const id = modelId(action, args.id);
          const points = args.points ?? [];
          const update = updateBody(args);
          if (!points.length && !Object.keys(update).length)
            throw new Error(
              "model_log requires points (up to 1,000: [{step, name, value}]) or params, non_semantic, tags, outputs or figures",
            );
          if (points.length > METRIC_POINTS_BATCH_MAX)
            throw new Error(
              "model_log takes at most 1,000 points in a call: send the rest in the next call",
            );
          // The params go first: a param that changed is refused (param_conflict) before a point is written.
          let status: string | undefined;
          const wrote: string[] = [];
          if (Object.keys(update).length) {
            const model = await evals.updateExternalModel(id, update);
            status = model.status;
            for (const field of [
              "params",
              "non_semantic",
              "tags",
              "outputs",
              "figures",
            ] as const) {
              const sent = update[field];
              if (sent && Object.keys(sent).length) wrote.push(field);
            }
          }
          const receipt = points.length
            ? await evals.logModelMetrics(id, { points }).catch((error) => {
                throw explain(
                  error,
                  wrote.length
                    ? `The ${wrote.join(", ")} of this call were written; the points were not.`
                    : undefined,
                );
              })
            : undefined;
          const data = dropEmpty({
            id,
            ...(receipt
              ? {
                  kept: receipt.accepted,
                  duplicates: receipt.duplicates,
                  points: receipt.points,
                  names: receipt.names,
                  last_step: receipt.last_step,
                }
              : {}),
            logged: wrote.length ? wrote : undefined,
            status,
            note: receipt?.duplicates
              ? `${receipt.duplicates} of the points were already held or sent twice: a point is one per step, name and context, and the later value wins.`
              : "model_log again for the next batch; model_finish ends the model.",
          });
          return answer(
            label,
            receipt
              ? `${receipt.accepted} points kept, ${receipt.duplicates} duplicates; ${receipt.points} points of ${receipt.names} metrics in all, last step ${receipt.last_step ?? "none"}`
              : `${wrote.join(", ")} logged`,
            data,
            detail,
            { action: "model_log", id },
          );
        }
        case "model_finish": {
          const id = modelId(action, args.id);
          if (
            args.status !== "done" &&
            args.status !== "failed" &&
            args.status !== "stopped"
          )
            throw new Error(
              "model_finish requires id and status: done, failed or stopped",
            );
          const model = await evals.finishExternalModel(id, {
            status: args.status,
            ...(args.figures && Object.keys(args.figures).length
              ? { figures: args.figures }
              : {}),
            ...(args.cost ? { cost: args.cost } : {}),
            ...(listed(args.outputs) ? { outputs: args.outputs } : {}),
            ...(args.params && Object.keys(args.params).length
              ? { params: args.params }
              : {}),
            ...(listed(args.non_semantic)
              ? { non_semantic: args.non_semantic }
              : {}),
          });
          return answer(
            label,
            `${model.name} is ${model.status} (${model.id})`,
            {
              ...externalSummary(model),
              note: "The model ended: it takes no more points, params or outputs, and a repeat with the same status changes nothing. model_note records the hypothesis and the decision (keep, drop or park); set a decision only when the user made it.",
            },
            detail,
            { action: "model_note", id },
          );
        }
        case "model_note": {
          const id = modelId(action, args.id);
          const body: Schemas["EvalModelNoteRequest"] = {
            ...(args.hypothesis !== undefined
              ? { hypothesis: args.hypothesis }
              : {}),
            ...(args.decision ? { decision: args.decision } : {}),
            ...(args.decision_note !== undefined
              ? { decision_note: args.decision_note }
              : {}),
            ...(listed(args.tags) ? { tags: args.tags } : {}),
            ...(args.notes !== undefined ? { notes: args.notes } : {}),
          };
          if (!Object.keys(body).length)
            throw new Error(
              "model_note requires hypothesis, decision (keep, drop or park), decision_note, tags or notes",
            );
          const model = await evals.noteModel(id, body);
          return answer(
            label,
            `${model.name}: ${model.decision ? `decision ${model.decision}` : "no decision yet"}`,
            noteView(model),
            detail,
            { tool: "lbb_evals", action: "model_get", id },
          );
        }
      }
    } catch (error) {
      return errorResult(await enrichError(client, explain(error)));
    }
  })();
}

/**
 * `model_results` (numbers a caller states of a model on a test that ran outside LBB: kept as reported, never scored
 * by LBB) and `models_import` (models, described datasets and reported results in one call, with a dry run). Neither
 * runs anything or spends money.
 */
function reportedAction(
  client: LbbClient,
  target: LbbClient,
  action: "model_results" | "models_import",
  args: ExternalModelArgs,
  detail: string | undefined,
) {
  const label = `lbb_evals.${action}`;
  return (async () => {
    try {
      if (action === "models_import") {
        const body = importBody(args);
        const report = await withImport(target)
          .importModels(body)
          .catch((error) => {
            throw explain(
              error,
              error instanceof LbbError &&
                (error.status === 400 || error.status === 409)
                ? "An import writes nothing when an item is refused: fix it and send the call again (dry_run=true lists every issue)."
                : undefined,
            );
          });
        return importAnswer(report);
      }
      const id = modelId(action, args.id);
      const results = args.results ?? [];
      if (!results.length)
        throw new Error(
          "model_results requires results (1 to 200: [{test, scorer, label, value}])",
        );
      if (results.length > REPORTED_RESULTS_BATCH_MAX)
        throw new Error(
          "model_results takes at most 200 results in a call: send the rest in the next call",
        );
      const receipt = await withReportedResults(target).reportModelResults(id, {
        results,
      });
      return answer(
        label,
        `${receipt.accepted} new, ${receipt.updated} updated, ${receipt.unchanged} unchanged; ${receipt.total} results in all`,
        dropEmpty({
          id,
          accepted: receipt.accepted,
          updated: receipt.updated,
          unchanged: receipt.unchanged,
          total: receipt.total,
          note: receipt.updated
            ? `${receipt.updated} replaced an earlier number of the same test, reference, scorer, label and settings. These are numbers you stated: LBB did not score them.`
            : "These are numbers you stated: LBB did not score them. The same result again changes nothing; another number replaces it. A model holds at most 500.",
        }),
        detail,
        { tool: "lbb_evals", action: "model_get", id },
      );
    } catch (error) {
      return errorResult(await enrichError(client, explain(error)));
    }
  })();
}
