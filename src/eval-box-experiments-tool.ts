// Box experiments for coding agents (lbb_evals actions box_experiments, box_experiment, box_experiments_create,
// box_experiments_add_arm, box_experiments_verdict, box_experiment_verdicts and box_experiment_predictions). A box experiment scores models' uploaded predictions on a boxes dataset: one to 20 arms,
// each a predictions file of the graph. Scoring spends no model budget and writes nothing to
// the graph. The MCP server on the user's machine (stdio) can read a LOCAL predictions file and upload it first.
// GPU runs (gpus, gpu_runs, run_models, model_get, model_logs, model_estimate, model_train, model_cancel, model_continue,
// box_run_estimate, box_run_add, box_run_logs, box_run_cancel): an arm may run a model on a rented GPU, and a recipe may
// train a model on one. box_run_add, model_train and model_continue spend the customer's prepaid balance, so their tool text
// tells the agent to show the estimate first and to start only what the user confirmed. A model that ran outside LBB is
// read here too (run_models, model_get): it is a record and never runnable; its writes are in eval-external-model-tool.ts.
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import type {
  ComputeRunsQuery,
  LbbClient,
  Schemas,
} from "@littlebigbrain/client";
import type { z } from "zod";
import { type ConsoleScope, consoleUrl } from "./examples-answer.js";
import {
  externalModelView,
  reportedLimit,
  reportedResultsView,
} from "./eval-external-model-tool.js";
import {
  estimateFigures,
  gpuWithPrice,
  logsPage,
  runCost,
  runnableOf,
  withRunnable,
} from "./eval-run-figures.js";
import type { modelDatasetSchema } from "./tool-contracts.js";
import {
  enrichError,
  errorResult,
  run,
  ToolError,
  toolResult,
} from "./tool-runtime.js";

type Experiment = Schemas["EvalBoxExperiment"];
type ArmRequest = Schemas["EvalBoxArmRequest"];
type Report = Schemas["EvalBoxReport"];
type Score = Schemas["EvalBoxScore"];

/** The most a predictions file may hold, as the server has it. */
export const PREDICTIONS_BYTES_MAX = 64 * 1024 * 1024;
/** Experiments one list call returns at most. */
export const BOX_EXPERIMENTS_PAGE_MAX = 50;

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The console link of an experiment, a full URL with the environment and the
 * graph when the host knows them: the same link for either kind.
 */
export function consolePath(id: string, scope: ConsoleScope = {}): string {
  return consoleUrl(scope, `/evals/experiments/${id}`);
}

/** An arm as the tool takes it: `predictions` is a SHA-256, or a local path. */
export type ArmInput = Omit<ArmRequest, "format" | "predictions" | "run"> & {
  predictions: string;
  format?: ArmRequest["format"];
};

/** The format a local file's extension says: JSONL or COCO results. */
export function formatOf(path: string): ArmRequest["format"] | undefined {
  switch (extname(path).toLowerCase()) {
    case ".jsonl":
    case ".ndjson":
      return "jsonl";
    case ".json":
      return "coco_results";
    default:
      return undefined;
  }
}

/**
 * The arm the server takes. A SHA-256 passes as it is (and needs its
 * `format`). A local path is read and uploaded first, when this server runs
 * on the user's machine (`localFiles`); its `format` defaults from the file's
 * extension.
 */
export async function resolveArm(
  client: Pick<LbbClient, "files">,
  arm: ArmInput,
  localFiles: boolean,
): Promise<ArmRequest> {
  const { predictions, format, ...rest } = arm;
  if (SHA256.test(predictions)) {
    if (!format)
      throw new ToolError(
        "arm_format_required",
        `arm ${JSON.stringify(arm.name)} needs format: coco_results or jsonl`,
      );
    return { ...rest, predictions, format };
  }
  if (!localFiles)
    throw new ToolError(
      "predictions_not_uploaded",
      `arm ${JSON.stringify(arm.name)}: predictions is the SHA-256 of a file of the graph (64 lowercase hex characters). This server reads no local path: upload the file with POST /v1/files (client.files.upload) and pass its sha256, or use the MCP server you run on your machine (npx @littlebigbrain/mcp), which uploads a local path for you.`,
    );
  const path = predictions.startsWith("~/")
    ? join(homedir(), predictions.slice(2))
    : resolve(predictions);
  const file = await stat(path).catch(() => undefined);
  if (!file?.isFile())
    throw new ToolError(
      "predictions_not_found",
      `arm ${JSON.stringify(arm.name)}: ${path} is not a file on this machine; pass the SHA-256 of an uploaded file, or the path of a predictions file`,
    );
  if (file.size > PREDICTIONS_BYTES_MAX)
    throw new ToolError(
      "predictions_too_large",
      `arm ${JSON.stringify(arm.name)}: ${path} holds ${file.size} bytes; a predictions file holds at most ${PREDICTIONS_BYTES_MAX}`,
    );
  const picked = format ?? formatOf(path);
  if (!picked)
    throw new ToolError(
      "arm_format_required",
      `arm ${JSON.stringify(arm.name)} needs format: coco_results or jsonl (the extension of ${basename(path)} does not say)`,
    );
  const uploaded = await client.files.upload(
    new Uint8Array(await readFile(path)),
    {
      name: basename(path),
      contentType:
        picked === "jsonl" ? "application/x-ndjson" : "application/json",
    },
  );
  return { ...rest, predictions: uploaded.file.sha256, format: picked };
}

/** A number as the answer shows it: four decimals. */
function figure(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function scoreLine(score: Score) {
  return {
    ...(score.label !== undefined && score.label !== null
      ? { label: score.label }
      : {}),
    f1: figure(score.f1),
    precision: figure(score.precision),
    recall: figure(score.recall),
    tp: score.tp,
    fp: score.fp,
    fn: score.fn,
    ...(score.mean_iou != null ? { mean_iou: figure(score.mean_iou) } : {}),
    fp_types: score.fp_types,
    miss_types: score.miss_types,
    ...(score.best
      ? {
          best_threshold: {
            confidence: score.best.confidence,
            f1: figure(score.best.f1),
            precision: figure(score.best.precision),
            recall: figure(score.best.recall),
            chosen_on_this_set: true,
          },
        }
      : {}),
    ...(score.vs_baseline
      ? {
          vs_baseline: {
            f1: figure(score.vs_baseline.f1),
            ci_low: figure(score.vs_baseline.ci_low),
            ci_high: figure(score.vs_baseline.ci_high),
            outcome: score.vs_baseline.outcome,
          },
        }
      : {}),
  };
}

/**
 * A box experiment for an agent: the arms with their figures (all labels
 * together, then each label), the leaderboard by F1, and the console path.
 * `full` adds the whole report (the sweep of every label and arm).
 */
export function boxExperimentSummary(
  experiment: Experiment,
  full: boolean,
  scope: ConsoleScope = {},
): Record<string, unknown> {
  const report: Report | null | undefined = experiment.report;
  const reported = new Map(report?.arms.map((arm) => [arm.name, arm]));
  const arms = experiment.arms.map((arm) => {
    const scored = reported.get(arm.name);
    return {
      name: arm.name,
      model: arm.model ?? undefined,
      params: arm.params ?? undefined,
      ...(arm.predictions ? { predictions: arm.predictions } : {}),
      format: arm.format,
      ...(arm.status ? { status: arm.status } : {}),
      ...(arm.reason ? { reason: arm.reason } : {}),
      ...(arm.run ? { run: arm.run } : {}),
      ...(scored
        ? {
            ...(scored.error ? { error: scored.error } : {}),
            input: scored.input,
            total: scoreLine(scored.total),
            labels: scored.labels.map(scoreLine),
          }
        : {}),
    };
  });
  const leaderboard = (report?.arms ?? [])
    .filter((arm) => !arm.error)
    .map((arm) => ({ arm: arm.name, f1: figure(arm.total.f1) }))
    .sort((a, b) => b.f1 - a.f1);
  return {
    id: experiment.id,
    name: experiment.name,
    kind: experiment.kind,
    dataset: experiment.dataset,
    matching: experiment.matching,
    ...(report
      ? {
          images: report.items,
          baseline: report.baseline,
          labels_etag: report.labels_etag,
          leaderboard,
        }
      : {}),
    arms,
    note: report
      ? "Figures are at matching.confidence. best_threshold was chosen on the scored items themselves, so its F1 is optimistic. vs_baseline is the arm's F1 minus the baseline's with a paired bootstrap 95% interval over the images."
      : undefined,
    console: consolePath(experiment.id, scope),
    ...(full ? { report } : {}),
  };
}

/** What the actions that read or write one box experiment take. */
export interface BoxExperimentArgs {
  id?: string;
  dataset?: string;
  name?: string;
  matching?: Schemas["EvalBoxMatchingRequest"];
  arms?: ArmInput[];
  arm?: ArmInput;
  baseline?: string;
}

/** `box_experiment`, `box_experiments_create` and `box_experiments_add_arm`. */
export function boxExperimentAction(
  client: LbbClient,
  target: LbbClient,
  localFiles: boolean,
  action:
    "box_experiment" | "box_experiments_create" | "box_experiments_add_arm",
  args: BoxExperimentArgs,
  detail: string | undefined,
  scope: ConsoleScope = {},
) {
  const boxes = target.evals.experiments.boxes;
  const full = detail === "full";
  return run(
    client,
    `lbb_evals.${action}`,
    detail,
    async () => {
      switch (action) {
        case "box_experiment": {
          if (!args.id)
            throw new Error("box_experiment requires id (the experiment's)");
          const read = await boxes.get(args.id, { baseline: args.baseline });
          return boxExperimentSummary(read, full, scope);
        }
        case "box_experiments_add_arm": {
          if (!args.id || !args.arm)
            throw new Error("box_experiments_add_arm requires id and arm");
          const arm = await resolveArm(target, args.arm, localFiles);
          return boxExperimentSummary(
            await boxes.addArm(args.id, arm),
            full,
            scope,
          );
        }
        case "box_experiments_create": {
          if (!args.dataset || !args.arms?.length)
            throw new Error(
              "box_experiments_create requires dataset and arms (1 to 20)",
            );
          const arms: ArmRequest[] = [];
          for (const arm of args.arms)
            arms.push(await resolveArm(target, arm, localFiles));
          const created = await boxes.create({
            dataset: args.dataset,
            arms,
            ...(args.name ? { name: args.name } : {}),
            ...(args.matching ? { matching: args.matching } : {}),
          });
          return boxExperimentSummary(created, full, scope);
        }
      }
    },
    (data) => ({ console: (data as { console: string }).console }),
  );
}

/** What the actions on the verdicts of an experiment's predictions take. */
export interface BoxVerdictArgs {
  id?: string;
  arm_name?: string;
  item?: string;
  n?: number;
  verdict?: "right" | "partly" | "wrong";
  fix?: "none" | "box" | "label";
  limit?: number;
  cursor?: string;
}

/**
 * `box_experiments_verdict` (one verdict on a prediction), `box_experiment_verdicts` (the verdicts, by page) and
 * `box_experiment_predictions` (an arm's predictions on one image, with their `n`).
 */
export function boxVerdictAction(
  client: LbbClient,
  target: LbbClient,
  action:
    | "box_experiments_verdict"
    | "box_experiment_verdicts"
    | "box_experiment_predictions",
  args: BoxVerdictArgs,
  detail: string | undefined,
  scope: ConsoleScope = {},
) {
  const boxes = target.evals.experiments.boxes;
  return run(
    client,
    `lbb_evals.${action}`,
    detail,
    async () => {
      if (!args.id) throw new Error(`${action} requires id (the experiment's)`);
      const link = consolePath(args.id, scope);
      if (args.verdict === "partly")
        throw new Error("a verdict on a prediction is right or wrong");
      switch (action) {
        case "box_experiments_verdict": {
          if (
            !args.arm_name ||
            !args.item ||
            args.n === undefined ||
            !args.verdict
          )
            throw new Error(
              "box_experiments_verdict requires id, arm_name, item, n and verdict (right or wrong)",
            );
          const written = await boxes.verdict(args.id, {
            arm: args.arm_name,
            item: args.item,
            n: args.n,
            verdict: args.verdict,
            ...(args.fix && args.fix !== "none" ? { fix: args.fix } : {}),
          });
          return { ...written, console: link };
        }
        case "box_experiment_verdicts": {
          const page = await boxes.verdicts(args.id, {
            ...(args.arm_name ? { arm: args.arm_name } : {}),
            ...(args.item ? { item: args.item } : {}),
            ...(args.verdict ? { verdict: args.verdict } : {}),
            ...(args.limit ? { limit: args.limit } : {}),
            ...(args.cursor ? { cursor: args.cursor } : {}),
          });
          return { ...page, console: link };
        }
        case "box_experiment_predictions": {
          if (!args.arm_name || !args.item)
            throw new Error(
              "box_experiment_predictions requires id, arm_name and item",
            );
          const listed = await boxes.predictions(
            args.id,
            args.arm_name,
            args.item,
          );
          return { ...listed, console: link };
        }
      }
    },
    (data) => ({ console: (data as { console: string }).console }),
  );
}

/** `box_experiments`: one page of the graph's box experiments, each with its console path. */
export async function boxExperimentsPage(
  target: LbbClient,
  args: { dataset?: string; cursor?: string },
  limit: number,
  scope: ConsoleScope = {},
) {
  const page = await target.evals.experiments.boxes.list({
    dataset: args.dataset,
    limit,
    cursor: args.cursor,
  });
  return {
    ...page,
    data: page.data.map((experiment) => ({
      id: experiment.id,
      name: experiment.name,
      created: experiment.created,
      dataset: experiment.dataset,
      matching: experiment.matching,
      arms: experiment.arms.map((arm) => ({
        name: arm.name,
        model: arm.model ?? undefined,
        format: arm.format,
        status: arm.status ?? undefined,
      })),
      console: consolePath(experiment.id, scope),
    })),
  };
}

/**
 * A dataset of a model: `{id, role, weight?}`, and for a model that ran outside LBB (`model_start`) `release`, `rows`
 * and, in place of `id`, `described` (data outside LBB).
 */
export type ModelDatasetArg = z.infer<typeof modelDatasetSchema>;

/**
 * The datasets a training run reads: `{id, role, weight?}`. `release`, `rows` and `described` say what a model that
 * ran outside LBB used.
 */
function trainingDatasets(
  action: string,
  datasets: ModelDatasetArg[],
): Schemas["EvalModelDatasetRequest"][] {
  if (datasets.some((dataset) => dataset.release || dataset.rows !== undefined))
    throw new Error(
      `${action} takes datasets as {id, role, weight?}: release and rows are for model_start. For an examples recipe pass the frozen rel_ version as id and select its split with role train or val`,
    );
  return datasets.map(({ id, role, weight, described }) => {
    if (described !== undefined || id === undefined)
      throw new Error(
        `${action} takes datasets as {id, role, weight?}: data outside LBB (described) is for model_start, and LBB never trains on it`,
      );
    return { id, role, ...(weight !== undefined ? { weight } : {}) };
  });
}

/** What the actions on the GPUs, the models and the runs of arms take. */
export interface BoxRunArgs {
  id?: string;
  dataset?: string;
  arm_name?: string;
  run?: Schemas["EvalBoxRunRequest"];
  /** `box_run_add`: the settings the arm's run was made with, kept on the arm. `model_estimate`, `model_train`: the recipe's params. */
  params?: Record<string, string>;
  /** `model_train`, `model_continue`: the new model's name. */
  name?: string;
  /** `model_estimate`, `model_train`: the recipe, and the datasets it reads. */
  recipe?: string;
  datasets?: ModelDatasetArg[];
  /** `model_train`: the datasets the model is evaluated on in the same pod. */
  evaluate?: Schemas["EvalModelEvaluateRequest"][];
  /** `model_estimate`, `model_train`, `model_continue`: the GPU and region, and (not an estimate) the limits of the run. */
  gpu?: string;
  region?: string;
  max_eur?: number;
  max_minutes?: number;
  /** `model_train`, `model_continue`, `model_cancel`: a key of the caller, so a retry holds nothing twice. */
  idempotency_key?: string;
  cursor?: string;
  /** `gpu_runs`: the filters of the list, and the rows of a page. */
  limit?: number;
  status?: string;
  task?: "detect" | "train";
  graph_id?: string;
  since?: string;
  until?: string;
}

/**
 * The console link of the experiment of a GPU run. The list spans the graphs of the environment, so the link names
 * the graph of the row (`graph_id`, the graph as the console address has it), never the graph of the call. A row
 * with no graph gets a link with no graph: the console asks which graph to open. The environment and the base URL
 * stay those of the call.
 */
function runConsolePath(
  experiment: string,
  graph: string | undefined,
  scope: ConsoleScope,
): string {
  const place: ConsoleScope = {
    ...(scope.base ? { base: scope.base } : {}),
    ...(scope.environment ? { environment: scope.environment } : {}),
    ...(typeof graph === "string" && graph !== "" ? { graph } : {}),
  };
  return consolePath(experiment, place);
}

/** The GPU runs of the environment, one page, with the console link of each row's experiment in the graph of that row. */
export async function gpuRunsPage(
  target: LbbClient,
  args: BoxRunArgs,
  scope: ConsoleScope = {},
) {
  const page = await target.compute.runs({
    task: args.task,
    status: args.status as ComputeRunsQuery["status"],
    graphId: args.graph_id,
    since: args.since,
    until: args.until,
    limit: args.limit,
    cursor: args.cursor,
  });
  return {
    ...page,
    data: page.data.map((run) => {
      const experiment =
        run.experiment ??
        run.evaluations?.find((evaluation) => evaluation.experiment)
          ?.experiment;
      const cost = runCost(run);
      return {
        ...run,
        ...(Object.keys(cost).length ? { cost } : {}),
        ...(experiment
          ? { console: runConsolePath(experiment, run.graph_id, scope) }
          : {}),
      };
    }),
    note: "The pages follow the graphs in the order of their ids and a graph's runs come newest first: read every page, then sort by created. A graph in incomplete may have runs this page does not show. status live answers at once with the run that goes now.",
    // Kept apart: an answer at the compact detail cuts a string at 300 characters.
    money_note:
      "max_eur, reserved_eur and charged_eur are amounts of the currency of the account's balance (dollars on a USD account); max_cost, reserved and charged are the same amounts as {amount, currency}. cost shows each row's figures as text with the currency. Say the currency when you show a cost.",
  };
}

/** The model ids of the training routes: `mdl_` and 24 hex characters. */
const MODEL_ID = /^mdl_/;

function modelId(action: string, id: string | undefined): string {
  if (!id || !MODEL_ID.test(id))
    throw new Error(`${action} requires id (a model id, mdl_…)`);
  return id;
}

/** What a caller's `idempotency_key` becomes in the options of a call: nothing, and the client makes its own key. */
function keyOf(key: string | undefined): { idempotencyKey?: string } {
  return key ? { idempotencyKey: key } : {};
}

const SPENDS_NOTE =
  "It holds money from the prepaid balance and bills the GPU's time, start-up included.";

/** What an agent says about a trained model: where its run is, and whether it can run. At most 300 characters: the compact detail cuts a string there. */
function modelNote(model: Schemas["EvalModel"]): string {
  const status: string = model.status;
  if (status === "done")
    return model.figures?.stopped_early
      ? `The run stopped at its limit (${model.figures.stopped_early}) and kept its weights: the model is runnable. model_continue is for a run that ended without weights.`
      : "The model is trained and runnable: pass its id as run.model of box_run_estimate and box_run_add.";
  if (status === "failed" || status === "cancelled")
    return "The run ended without weights: the model is not runnable. model_logs says why. model_continue (lbb_evals_manage) starts a new model from its last checkpoint and spends the prepaid balance: model_estimate and the user's confirmation first.";
  if (
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "resuming" ||
    status === "uploading"
  )
    return "Training goes on in the background and the model is not runnable until its status is done. Poll model_get; model_logs follows the run; model_cancel stops it and charges what the pods used.";
  return `The status ${JSON.stringify(status)} is not one this package names. It comes from a newer server and is not known to be final: read model_logs before you decide the run ended. The model is not known to be runnable.`;
}

/**
 * A model as the answer shows it. A trained model: the server's fields, `runnable`, the cost as text, a note, and what
 * the call did. A model that ran outside LBB (`source` `external`): its record, never runnable, with its tracking fields.
 */
function modelView(
  model: Schemas["EvalModel"],
  outcome?: string,
  limit = reportedLimit(undefined),
) {
  if (model.source === "external")
    return externalModelView(model, outcome, limit);
  const cost = runCost(model.run);
  const { reported_results: all, ...rest } = model;
  const reported = reportedResultsView(all, limit);
  return {
    ...rest,
    ...runnableOf(model),
    ...(Object.keys(cost).length ? { cost } : {}),
    ...(reported ? { reported_results: reported } : {}),
    ...(outcome ? { outcome } : {}),
    note: modelNote(model),
  };
}

// Keep this visible in full at compact detail (300 characters).
export const HOSTED_TRAINING_DISCLOSURE =
  "An authorized request to start or continue hosted GPU training tells LBB to process selected training and validation data and any checkpoints on RunPod in the selected region. If a pod is lost, the run may resume in another allowed region. This does not grant data rights or activate the model.";

/** The figures to show: its own short fields, as the compact detail cuts a string at 300 characters. */
const ESTIMATE_NOTE =
  "show_the_user is in the currency of the account's balance (EUR with VAT, or USD before tax). max_cost is the most a run with the default limits charges and holds back. The quote holds its price until quote_locked_until. An estimate writes nothing and reserves nothing.";

/**
 * `gpus` (the GPU types, with the live price and the stock), `gpu_runs` (every GPU run of the environment, one page), `run_models` (the models a run can use, with the
 * recipes and the models this graph trained, each with `runnable`), `model_get` (one trained model with the state of its run), `model_logs` (its log),
 * `model_estimate` (what a training run takes and costs: it writes nothing), `model_train` (it spends the prepaid balance), `model_cancel`,
 * `model_continue` (a new model from the last checkpoint of a failed or cancelled one: it spends the prepaid balance too),
 * `box_run_estimate` (seconds, the quote and `max_eur`), `box_run_add` (an arm that runs a model: it spends the
 * prepaid balance), `box_run_logs` and `box_run_cancel`.
 */
export function boxRunAction(
  client: LbbClient,
  target: LbbClient,
  action:
    | "gpus"
    | "gpu_runs"
    | "run_models"
    | "model_get"
    | "model_logs"
    | "model_estimate"
    | "model_train"
    | "model_cancel"
    | "model_continue"
    | "box_run_estimate"
    | "box_run_add"
    | "box_run_logs"
    | "box_run_cancel",
  args: BoxRunArgs,
  detail: string | undefined,
  scope: ConsoleScope = {},
) {
  const boxes = target.evals.experiments.boxes;
  // The log of a run is one page the server cuts, with a cursor after its last line: the detail level
  // must not cut it again, so these two answer through `logsPage`.
  if (action === "model_logs" || action === "box_run_logs") {
    return (async () => {
      try {
        if (action === "model_logs") {
          if (!args.id)
            throw new Error("model_logs requires id (a model id, mdl_…)");
          const page = logsPage(
            await target.evals.modelLogs(args.id, { cursor: args.cursor }),
            detail,
          );
          return toolResult({
            summary: `lbb_evals.model_logs (lines: ${page.lines.shown} of ${page.lines.in_page}, status ${page.status})`,
            data: page,
          });
        }
        if (!args.id || !args.arm_name)
          throw new Error("box_run_logs requires id and arm_name");
        const page = logsPage(
          await boxes.logs(args.id, args.arm_name, { cursor: args.cursor }),
          detail,
        );
        return toolResult({
          summary: `lbb_evals.box_run_logs (lines: ${page.lines.shown} of ${page.lines.in_page}, status ${page.status})`,
          data: page,
          console: consolePath(args.id, scope),
        });
      } catch (error) {
        return errorResult(await enrichError(client, error));
      }
    })();
  }
  return run(
    client,
    `lbb_evals.${action}`,
    detail,
    async () => {
      switch (action) {
        case "gpus": {
          const gpus = await target.compute.gpus();
          return { ...gpus, data: gpus.data.map(gpuWithPrice) };
        }
        case "gpu_runs":
          return await gpuRunsPage(target, args, scope);
        case "run_models": {
          const models = await target.evals.runModels();
          return {
            ...models,
            data: models.data.map(withRunnable),
            note: "runnable says whether a row can be run.model of a GPU run. A trained model is runnable only when its status is done; a model that ran outside LBB (source external, status planned, running, done, failed or stopped) is never runnable; not_runnable_because says why not. A recipe (task train) is the recipe of model_estimate and model_train, not run.",
          };
        }
        case "model_get": {
          if (!args.id)
            throw new Error("model_get requires id (a model id, mdl_…)");
          return modelView(
            await target.evals.getModel(args.id),
            undefined,
            reportedLimit(detail),
          );
        }
        case "model_estimate": {
          if (
            !args.recipe ||
            !args.datasets?.length ||
            !args.gpu ||
            !args.region
          )
            throw new Error(
              "model_estimate requires recipe (a recipe of run_models), datasets ([{id, role}], at least one with role train), gpu and region (from gpus)",
            );
          const estimate = await target.evals.estimateModel({
            recipe: args.recipe,
            datasets: trainingDatasets("model_estimate", args.datasets),
            gpu: args.gpu,
            region: args.region,
            ...(args.params ? { params: args.params } : {}),
          });
          // The route takes no evaluate and no limits: the figures are those of the default limits.
          const ignored = (
            ["evaluate", "max_eur", "max_minutes"] as const
          ).filter((field) => args[field] !== undefined);
          return {
            ...estimate,
            show_the_user: {
              ...estimateFigures(estimate),
              region: args.region,
              processing: HOSTED_TRAINING_DISCLOSURE,
            },
            confirm:
              "Show the user the RunPod disclosure and the figures. Get their explicit confirmation of the cost before calling lbb_evals_manage model_train or model_continue: either action spends the prepaid balance.",
            ...(ignored.length
              ? {
                  ignored,
                  ignored_note: `${ignored.join(", ")} ${ignored.length === 1 ? "is" : "are"} not part of an estimate and was not sent: the figures are for the default limits (max_eur 10, max_minutes 120). model_train takes your limits.`,
                }
              : {}),
            note: ESTIMATE_NOTE,
          };
        }
        case "model_train": {
          if (
            !args.name ||
            !args.recipe ||
            !args.datasets?.length ||
            !args.gpu ||
            !args.region
          )
            throw new Error(
              "model_train requires name, recipe (a recipe of run_models), datasets ([{id, role}], at least one with role train), gpu and region (from gpus)",
            );
          const model = await target.evals.trainModel(
            {
              name: args.name,
              recipe: args.recipe,
              datasets: trainingDatasets("model_train", args.datasets),
              ...(args.params ? { params: args.params } : {}),
              ...(args.evaluate?.length ? { evaluate: args.evaluate } : {}),
              run: {
                gpu: args.gpu,
                region: args.region,
                ...(args.max_eur !== undefined
                  ? { max_eur: args.max_eur }
                  : {}),
                ...(args.max_minutes !== undefined
                  ? { max_minutes: args.max_minutes }
                  : {}),
              },
            },
            keyOf(args.idempotency_key),
          );
          return modelView(model, SPENDS_NOTE, reportedLimit(detail));
        }
        case "model_cancel":
          return modelView(
            await target.evals.cancelModel(
              modelId("model_cancel", args.id),
              keyOf(args.idempotency_key),
            ),
            "The pods are terminated, what they used is charged and the rest of the hold is released. A repeat changes nothing.",
            reportedLimit(detail),
          );
        case "model_continue": {
          const id = modelId("model_continue", args.id);
          if (!args.name)
            throw new Error("model_continue requires id and name");
          if (args.params || args.datasets || args.evaluate)
            throw new ToolError(
              "model_continue_fixed",
              "model_continue trains on the same datasets, recipe, base and params as the model it continues, and takes no params, datasets or evaluate. Start a new model with model_train to change them.",
            );
          const limits =
            args.max_eur !== undefined || args.max_minutes !== undefined;
          if ((args.gpu || args.region || limits) && !(args.gpu && args.region))
            throw new Error(
              "model_continue takes gpu and region together, and max_eur and max_minutes only with them (read them from run.gpu and run.region of model_get). Leave all four out to run on the GPU, region and limits of the model it continues.",
            );
          const model = await target.evals.continueModel(
            id,
            {
              name: args.name,
              ...(args.gpu && args.region
                ? {
                    run: {
                      gpu: args.gpu,
                      region: args.region,
                      ...(args.max_eur !== undefined
                        ? { max_eur: args.max_eur }
                        : {}),
                      ...(args.max_minutes !== undefined
                        ? { max_minutes: args.max_minutes }
                        : {}),
                    },
                  }
                : {}),
            },
            keyOf(args.idempotency_key),
          );
          return modelView(
            model,
            `${SPENDS_NOTE} A new model that starts from the last checkpoint of ${id}.`,
            reportedLimit(detail),
          );
        }
        case "box_run_estimate": {
          if (!args.dataset || !args.run)
            throw new Error(
              "box_run_estimate requires dataset and run ({model, gpu, region})",
            );
          const estimate = await boxes.estimate({
            dataset: args.dataset,
            model: args.run.model,
            gpu: args.run.gpu,
            region: args.run.region,
          });
          return {
            ...estimate,
            show_the_user: estimateFigures(estimate),
            confirm:
              "SHOW THESE FIGURES TO THE USER before you call lbb_evals_manage box_run_add: it spends the prepaid balance.",
            note: "seconds is about how long the GPU is held, start-up included, and every second is billed. max_eur is the most a run with the default limits charges, in the currency of the account's balance: max_cost is the same amount as {amount, currency}, and show_the_user has it as text with the currency.",
          };
        }
        case "box_run_add": {
          if (!args.id || !args.arm_name || !args.run)
            throw new Error(
              "box_run_add requires id (the experiment's), arm_name and run ({model, gpu, region, max_eur?, max_minutes?})",
            );
          const added = await boxes.addRun(args.id, {
            name: args.arm_name,
            run: args.run,
            // The settings belong to the arm, beside run: the run's own fields are the model, the GPU, the region and the limits.
            ...(args.params ? { params: args.params } : {}),
          });
          return {
            ...boxExperimentSummary(added, false, scope),
            note: "The run holds money from the prepaid balance and bills the GPU's time. Poll box_experiment until the arm's status is done, failed or cancelled; box_run_logs follows it. A status this package does not name comes from a newer server: it is not known to be final, so read box_run_logs before you decide the run ended.",
          };
        }
        case "box_run_cancel": {
          if (!args.id || !args.arm_name)
            throw new Error("box_run_cancel requires id and arm_name");
          return boxExperimentSummary(
            await boxes.cancelArm(args.id, args.arm_name),
            false,
            scope,
          );
        }
      }
    },
    (data) => {
      const link = (data as { console?: string }).console;
      return link ? { console: link } : {};
    },
  );
}
