// Models that ran outside LBB (lbb_evals_manage actions model_start, model_log, model_finish and model_note; the
// reads are model_get and run_models of lbb_evals). A training that ran on any GPU logs into LBB and becomes a model
// with `source: external`: the same id, page and lineage as a model LBB trained. These four actions write the model's
// record and its metric curve in the graph and nothing else: they run no GPU, hold no money and spend no balance.
// The routes keep what the record says: a param does not change once it is logged (409 param_conflict), a model that
// ended takes no more points (409 model_finished), a name held by a trained model is refused (409
// model_source_conflict), and a model holds a bounded number of points (400 metric_points_limit).
import { LbbError, type LbbClient, type Schemas } from "@littlebigbrain/client";
import type { z } from "zod";
import { moneyText, runnableOf } from "./eval-run-figures.js";
import { METRIC_POINTS_BATCH_MAX } from "./tool-contracts.js";
import type {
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
} from "./tool-contracts.js";
import {
  enrichError,
  envelope,
  errorResult,
  ToolError,
  toolResult,
} from "./tool-runtime.js";

type Model = Schemas["EvalModel"];
type Json = Record<string, unknown>;

/** The actions that write the record of a model that ran outside LBB. */
export type ExternalModelAction =
  "model_start" | "model_log" | "model_finish" | "model_note";

/** What the four actions take: the arguments of the tool, by the names of the routes' fields. */
export interface ExternalModelArgs {
  /** `model_log`, `model_finish`, `model_note`: the model's id (`mdl_…`). */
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

/**
 * A model that ran outside LBB as `model_get` shows it: the server's record without what only a trained model has
 * (the recipe, the GPU hold, the quote), the fields it does not have left out, `runnable` (never), the cost as text
 * and a note for the next step. The tracking fields stay under the names the route has: method, base, tags, group,
 * hypothesis, decision, control, parent, factor_declared, code, compute, reward, params and the digests.
 */
export function externalModelView(model: Model, outcome?: string) {
  const { id, name, source, status, run, cost, ...rest } = model;
  // An external model has no recipe: the field is empty.
  const record: Partial<typeof rest> = { ...rest };
  delete record.recipe;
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
      ? {
          datasets: args.datasets?.map(({ id, ...rest }) => ({
            dataset: id,
            ...rest,
          })),
        }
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
