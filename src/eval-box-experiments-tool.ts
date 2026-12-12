// Box experiments for coding agents (lbb_evals actions box_experiments, box_experiment, box_experiments_create,
// box_experiments_add_arm, box_experiments_verdict, box_experiment_verdicts and box_experiment_predictions). A box experiment scores models' uploaded predictions on a boxes dataset: one to 20 arms,
// each a predictions file of the graph. Scoring spends no model budget and writes nothing to
// the graph. The MCP server on the user's machine (stdio) can read a LOCAL predictions file and upload it first.
// GPU runs (gpus, gpu_runs, run_models, model_get, box_run_estimate, box_run_add, box_run_logs, box_run_cancel): an arm may run a model on a
// rented GPU. box_run_add spends the customer's prepaid balance, so its tool text tells the agent to show the estimate first.
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import type {
  ComputeRunsQuery,
  LbbClient,
  Schemas,
} from "@littlebigbrain/client";
import { type ConsoleScope, consoleUrl } from "./examples-answer.js";
import { run, ToolError } from "./tool-runtime.js";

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

/** What the actions on the GPUs, the models and the runs of arms take. */
export interface BoxRunArgs {
  id?: string;
  dataset?: string;
  arm_name?: string;
  run?: Schemas["EvalBoxRunRequest"];
  cursor?: string;
  /** `gpu_runs`: the filters of the list, and the rows of a page. */
  limit?: number;
  status?: string;
  task?: "detect" | "train";
  graph_id?: string;
  since?: string;
  until?: string;
}

/** The GPU runs of the environment, one page, with the console link of each row's experiment. */
export async function gpuRunsPage(target: LbbClient, args: BoxRunArgs) {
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
      return experiment
        ? { ...run, console: consolePath(experiment) }
        : { ...run };
    }),
    note: "The pages follow the graphs in the order of their ids and a graph's runs come newest first: read every page, then sort by created. A graph in incomplete may have runs this page does not show. status live answers at once with the run that goes now. The money is in the currency of the account's balance: max_eur, reserved_eur and charged_eur are amounts of that currency (dollars on a USD account), and max_cost, reserved and charged are the same amounts as {amount, currency}. Say the currency when you show a cost.",
  };
}

/**
 * `gpus` (the GPU types, with the live price and the stock), `gpu_runs` (every GPU run of the environment, one page), `run_models` (the models a run can use, with the
 * recipes and the models this graph trained), `model_get` (one trained model with the state of its run), `model_logs` (its log),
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
    | "box_run_estimate"
    | "box_run_add"
    | "box_run_logs"
    | "box_run_cancel",
  args: BoxRunArgs,
  detail: string | undefined,
  scope: ConsoleScope = {},
) {
  const boxes = target.evals.experiments.boxes;
  return run(
    client,
    `lbb_evals.${action}`,
    detail,
    async () => {
      switch (action) {
        case "gpus":
          return await target.compute.gpus();
        case "gpu_runs":
          return await gpuRunsPage(target, args);
        case "run_models":
          return await target.evals.runModels();
        case "model_get":
          if (!args.id)
            throw new Error("model_get requires id (a model id, mdl_…)");
          return await target.evals.getModel(args.id);
        case "model_logs":
          if (!args.id)
            throw new Error("model_logs requires id (a model id, mdl_…)");
          return await target.evals.modelLogs(args.id, {
            cursor: args.cursor,
          });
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
            note: "seconds is about how long the GPU is held, start-up included, and every second is billed. The quote holds its price until locked_until. max_eur is the most a run with the default limits charges, in the currency of the account's balance (EUR with VAT, or USD before tax; dollars on a USD account): max_cost is the same amount as {amount, currency}, and quote.per_hour is the price an hour in the same way. Say the currency when you show the cost.",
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
          });
          return {
            ...boxExperimentSummary(added, false, scope),
            note: "The run holds money from the prepaid balance and bills the GPU's time. Poll box_experiment until the arm's status is done, failed or cancelled; box_run_logs follows it. A status this package does not name comes from a newer server: it is not known to be final, so read box_run_logs before you decide the run ended.",
          };
        }
        case "box_run_logs": {
          if (!args.id || !args.arm_name)
            throw new Error("box_run_logs requires id and arm_name");
          const logs = await boxes.logs(args.id, args.arm_name, {
            cursor: args.cursor,
          });
          return { ...logs, console: consolePath(args.id, scope) };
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
