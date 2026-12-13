// Comparison reads of models for coding agents (lbb_evals actions models, model_diff, effects, seeds, progress and
// best). They read the six routes `GET /v1/evals/models/{table,diff,effects,seeds,progress,best}` and write nothing:
// the six actions are in the read tool `lbb_evals` only, and none of them holds a balance or needs a GPU.
//
// What every answer keeps, at every detail level:
// - Test results LBB scored (`scored`) and numbers a caller stated (`reported`) are separate columns. The answers
//   list them apart (`cells.scored` and `cells.reported`, `results.scored` and `results.reported`, ...), and a
//   difference never joins the two kinds.
// - A difference carries the interval, the verdict, the noise band and the warnings exactly as the server sent them.
//   The tool computes no difference, no interval and no verdict. With no interval the answer keeps
//   `interval_missing` and the verdict `no_paired_interval`.
// - `scan` comes back whole, and the summary starts its scan sentence from it: with `scan.complete` false the
//   summary says that the scan is not complete and names the bounds that were reached.
// - What the detail level leaves out is counted: `data.omitted` names each list that was cut and by how many, and
//   `truncated` is set. A page of rows is never cut by the detail level: the page asks the server for the rows the
//   level shows, and `next_cursor` continues after the last row shown.
import type {
  EvalBestEntry,
  EvalBestTie,
  EvalCompareBand,
  EvalCompareCell,
  EvalCompareColumn,
  EvalCompareDelta,
  EvalCompareModel,
  EvalCompareResultLine,
  EvalCompareScan,
  EvalEffectPair,
  EvalModelBest,
  EvalModelDiff,
  EvalModelEffects,
  EvalModelProgressSeries,
  EvalModelSeeds,
  EvalModelTable,
  EvalModelTableRow,
  EvalProgressPoint,
  LbbClient,
  ModelTableOptions,
  Schemas,
} from "@littlebigbrain/client";
import { examplesResult, type Answer } from "./examples-answer.js";
import { dropEmpty } from "./eval-external-model-tool.js";
import { HARD_OUTPUT_CHARS, type Detail } from "./tool-contracts.js";
import {
  enrichError,
  errorResult,
  normalizeDetail,
  pageLimit,
  ToolError,
} from "./tool-runtime.js";

type Json = Record<string, unknown>;

/** The six actions. */
export type ModelCompareAction =
  "models" | "model_diff" | "effects" | "seeds" | "progress" | "best";

export const MODEL_COMPARE_ACTIONS: readonly ModelCompareAction[] = [
  "models",
  "model_diff",
  "effects",
  "seeds",
  "progress",
  "best",
];

/** What the actions take: the arguments of the tool, by the names the tool gives them. */
export interface ModelCompareArgs {
  /** Explicit graph scope to repeat on the suggested model diff. */
  graph?: string;
  /** `models`: `trained` or `external`. */
  model_source?: "trained" | "external";
  /** `models`: a status of a model, such as `done`. */
  status?: string;
  /** `models`: the method, such as `lora` or `grpo`. */
  method?: string;
  base_family?: string;
  tag?: string;
  /** `models`: `keep`, `drop`, `park` or `none` (no decision yet). */
  has_decision?: "keep" | "drop" | "park" | "none";
  group?: string;
  used?: string;
  created_from?: string;
  created_to?: string;
  /** `models`: a parameter and its value, `key=value`. */
  with_param?: string;
  /** `models`, `model_diff`: the baseline model, by id or name. */
  baseline?: string;
  /** One column key (`models`: one key, or at most 50 separated by commas). */
  column?: string;
  /** `effects`, `progress`, `best`: explicit ranking of one reported column. */
  direction?: "higher" | "lower";
  /** `models`: how many columns to show, 1 to 50. */
  column_count?: number;
  /** `scored` or `reported`. */
  result_kind?: "scored" | "reported";
  metric?: string;
  label?: string;
  test?: string;
  group_by?: string;
  sort?: "created_desc" | "created_asc" | "name";
  limit?: number;
  cursor?: string;
  /** `model_diff`: the model whose results are `a`. `seeds`: the model. */
  model?: string;
  /** `effects`: only pairs that differ in this family. */
  family?: "data" | "base" | "method" | "params" | "seed";
  /** `progress`: `method` (default) or `base_family`. */
  color_by?: "method" | "base_family";
}

const ARGUMENTS = {
  models: [
    "model_source",
    "status",
    "method",
    "base_family",
    "tag",
    "has_decision",
    "group",
    "used",
    "created_from",
    "created_to",
    "with_param",
    "baseline",
    "column",
    "column_count",
    "result_kind",
    "group_by",
    "sort",
    "limit",
    "cursor",
  ],
  model_diff: ["model", "baseline"],
  effects: [
    "column",
    "direction",
    "metric",
    "label",
    "test",
    "result_kind",
    "family",
    "limit",
  ],
  seeds: ["model", "column", "metric", "label", "test", "result_kind"],
  progress: [
    "column",
    "direction",
    "metric",
    "label",
    "test",
    "result_kind",
    "color_by",
  ],
  best: ["column", "direction", "metric", "label", "test", "result_kind"],
} as const satisfies Record<
  ModelCompareAction,
  readonly (keyof ModelCompareArgs)[]
>;

/** Every argument one of the six actions takes. A filter an action does not take is refused, never ignored. */
const COMPARE_ARGUMENTS = [
  ...new Set(Object.values(ARGUMENTS).flat()),
] as (keyof ModelCompareArgs)[];

/** What a server (or a client) that lacks the six reads answers. */
export const MODEL_COMPARISON_UNAVAILABLE_TEXT =
  "This server does not have the comparison reads of models (its GET /version has no capability model_comparison_reads_v1), so nothing was read. Retrying does not help until the server is updated.";
export const MODEL_COMPARISON_CLIENT_TOO_OLD_TEXT =
  "This MCP server runs on a @littlebigbrain/client that has no comparison reads of models (client.evals.modelTable, modelDiff, modelEffects, modelSeeds, modelProgress, modelBest), so nothing was sent. Install a client release that has them and start the server again.";

/** What each detail level shows of the lists that a read can cut. */
interface Shown {
  rows: number;
  columns: number;
  pairs: number;
  points: number;
  ties: number;
  entries: number;
  results: number;
  changes: number;
  members: number;
}

type ViewLimits = Shown & { omitModels?: boolean };

const SHOWN: Record<Detail, Shown> = {
  compact: {
    rows: 5,
    columns: 5,
    pairs: 5,
    points: 20,
    ties: 3,
    entries: 5,
    results: 8,
    changes: 8,
    members: 5,
  },
  standard: {
    rows: 20,
    columns: 8,
    pairs: 20,
    points: 50,
    ties: 10,
    entries: 15,
    results: 25,
    changes: 20,
    members: 20,
  },
  full: {
    rows: 100,
    columns: 50,
    pairs: 100,
    points: 500,
    ties: 20,
    entries: 50,
    results: 100,
    changes: 100,
    members: 100,
  },
};

/** The most characters of an answer: the hard cap of the tools, with a margin for the envelope. */
const BUDGET = HARD_OUTPUT_CHARS - 2_000;
/** The most rows a page of the table holds. */
const TABLE_PAGE_MAX = 100;

const scale = (shown: Shown, factor: number): Shown =>
  Object.fromEntries(
    Object.entries(shown).map(([key, value]) => [
      key,
      Math.max(1, Math.floor(value * factor)),
    ]),
  ) as unknown as Shown;

/** The lists a read cut, with how many items each left out. */
type Omitted = Record<string, number>;

function take<T>(
  items: readonly T[] | undefined,
  max: number,
  name: string,
  omitted: Omitted,
): T[] {
  const all = items ?? [];
  if (all.length > max) omitted[name] = (omitted[name] ?? 0) + all.length - max;
  return all.slice(0, max);
}

const textOf = (value: unknown) => JSON.stringify(value);

// ---- the pieces ------------------------------------------------------------------------------------------------

/** The sentence about the scan: whole, or the bounds that were reached. */
export function scanSentence(scan: EvalCompareScan): string {
  if (scan.complete) {
    const unjoined = Object.values(scan.arms_not_joined ?? {}).reduce(
      (sum, count) => sum + count,
      0,
    );
    return unjoined > 0
      ? `Scan complete; ${unjoined} arm${unjoined === 1 ? "" : "s"} did not join a model (scan.arms_not_joined).`
      : "Scan complete.";
  }
  const parts: string[] = [];
  for (const limit of scan.limits ?? [])
    parts.push(
      `${limit.what}: limit ${limit.limit}${limit.total != null ? ` of ${limit.total}` : ""}`,
    );
  for (const kind of ["models", "experiments", "reports"] as const)
    if (scan[kind].skipped > 0)
      parts.push(`${kind}: ${scan[kind].skipped} skipped`);
  return `SCAN NOT COMPLETE (${parts.join("; ") || "see scan"}): the figures are those of the part that was read.`;
}

/** A model in a few fields. `full` keeps the whole record. */
function modelView(model: EvalCompareModel, full: boolean): Json {
  const base = dropEmpty({
    name: model.base?.name,
    revision: model.base?.revision,
    family: model.base?.family,
    params: model.base?.params,
  });
  return dropEmpty({
    id: model.id,
    name: model.name,
    source: model.source,
    status: model.status,
    created: model.created,
    method: model.method,
    base,
    seed: model.seed,
    group: model.group,
    decision: model.decision,
    tags: model.tags,
    seed_group: model.seed_group,
    parent: model.parent,
    control: model.control,
    unknown: model.unknown,
    ...(full
      ? {
          record_source: model.record_source,
          factor_declared: model.factor_declared,
          gpu: model.gpu,
          gpu_seconds: model.gpu_seconds,
          cost: model.cost,
          rows: model.rows,
        }
      : {}),
  });
}

function datasetView(dataset: Schemas["EvalModelDataset"]): Json {
  const described = dataset.described
    ? `${dataset.described.name}@${dataset.described.version}`
    : undefined;
  return dropEmpty({
    id: dataset.id,
    name: dataset.name,
    role: dataset.role,
    weight: dataset.weight,
    items: dataset.items,
    release: dataset.release,
    described,
  });
}

/** A column with the fields that make it one exact test with one scoring rule. */
function columnView(column: EvalCompareColumn): Json {
  return dropEmpty({
    key: column.key,
    kind: column.kind,
    metric: column.metric,
    label: column.label,
    task: column.task,
    test: column.test,
    scorer: column.scorer,
    settings: column.settings,
    models: column.models,
  });
}

/** The kind of each column of an answer, from the answer's own columns. */
function kinds(columns: readonly EvalCompareColumn[]): Map<string, string> {
  return new Map(columns.map((column) => [column.key, column.kind]));
}

/** `scored`, `reported`, or `unlisted` for a column the answer does not list. */
const kindOf = (known: Map<string, string>, column: string): string =>
  known.get(column) ?? "unlisted";

function bandView(band: EvalCompareBand | null | undefined) {
  return band ? dropEmpty({ ...band }) : undefined;
}

/** A difference as the server sent it: `a` minus `b`, its interval, its verdict, its band and its warnings. */
function deltaView(
  delta: EvalCompareDelta | null | undefined,
  withColumn: boolean,
): Json | undefined {
  if (!delta) return undefined;
  return dropEmpty({
    ...(withColumn ? { column: delta.column } : {}),
    value: delta.value,
    a_value: delta.a_value,
    b_value: delta.b_value,
    interval: delta.interval,
    interval_missing: delta.interval_missing,
    verdict: delta.verdict,
    band: bandView(delta.band),
    warnings: delta.warnings,
  });
}

/** A cell: the value, where it comes from, and its warnings. */
function cellView(cell: EvalCompareCell, full: boolean): Json {
  const evidence = cell.evidence;
  return dropEmpty({
    value: cell.value,
    runs: cell.runs,
    evidence: full
      ? evidence
      : {
          basis: evidence.basis,
          experiment: evidence.experiment,
          arm: evidence.arm,
          at: evidence.at,
          by: evidence.by,
          location: evidence.location,
        },
    figures: cell.figures,
    stated_ci: cell.stated_ci,
    overlap: cell.overlap,
    rerun_band: bandView(cell.rerun_band),
    warnings: cell.warnings,
    vs_baseline: deltaView(cell.vs_baseline, false),
  });
}

/** What detail leaves out of the answer, as `truncated`, `data.omitted` and the sentence that says how to see it. */
function withOmitted(answer: Answer, omitted: Omitted, detail: Detail): Answer {
  const left = Object.entries(omitted).filter(([, count]) => count > 0);
  if (left.length === 0) return answer;
  const names = left.map(([name, count]) => `${name} ${count}`).join(", ");
  const larger = detail === "compact" ? "standard" : "full";
  return {
    ...answer,
    summary:
      `${answer.summary} Detail ${detail} left out: ${names}.` +
      `${detail === "full" ? "" : ` Call again with detail ${larger} to see more.`}`,
    data: { ...answer.data, omitted: Object.fromEntries(left) },
    truncated: true,
    ...(answer.next || detail === "full" ? {} : { next: { detail: larger } }),
  };
}

/** The pieces of a column selector, as the call states them. */
function selectorOf(args: ModelCompareArgs) {
  return {
    column: args.column,
    metric: args.metric,
    label: args.label,
    test: args.test,
    kind: args.result_kind,
  };
}

function rankedSelectorOf(args: ModelCompareArgs) {
  return {
    ...selectorOf(args),
    ...(args.direction === undefined ? {} : { direction: args.direction }),
  };
}

/** The arguments of a call that carry its filters, to repeat them on the call of the next page. */
function echoOf(action: ModelCompareAction, args: ModelCompareArgs): Json {
  return Object.fromEntries(
    ARGUMENTS[action]
      .filter((name) => name !== "cursor")
      .flatMap((name) =>
        args[name] === undefined ? [] : [[name, args[name]]],
      ),
  );
}

// ---- the views of the six reads ---------------------------------------------------------------------------------

/** `models`: one row for each model, with its cells apart by kind. */
export function tableView(
  page: EvalModelTable,
  args: ModelCompareArgs,
  detail: Detail,
  columnLimit: number,
): Answer {
  const omitted: Omitted = {};
  const full = detail === "full";
  const columns = take(page.columns, columnLimit, "columns", omitted);
  const known = kinds(page.columns);
  const keep = new Set(columns.map((column) => column.key));
  const rows = page.rows.map((row: EvalModelTableRow) => {
    const cells: Record<string, Record<string, Json>> = {};
    let cutCells = 0;
    for (const cell of row.cells) {
      if (!keep.has(cell.column)) {
        cutCells += 1;
        continue;
      }
      const kind = kindOf(known, cell.column);
      (cells[kind] ??= {})[cell.column] = cellView(cell, full);
    }
    if (cutCells > 0) omitted.cells = (omitted.cells ?? 0) + cutCells;
    const rowGaps = row.gaps ?? [];
    const gaps = Object.fromEntries(
      rowGaps
        .filter((gap) => keep.has(gap.column))
        .map((gap) => [gap.column, gap.reason]),
    );
    const cutGaps = rowGaps.filter((gap) => !keep.has(gap.column)).length;
    if (cutGaps > 0) omitted.gaps = (omitted.gaps ?? 0) + cutGaps;
    return dropEmpty({
      model: modelView(row.model, full),
      data: row.data?.map(datasetView),
      params: row.params,
      reward: row.reward,
      group_key: row.group_key,
      cells,
      gaps,
    });
  });
  const scored = columns.filter((column) => column.kind === "scored").length;
  const reported = columns.filter(
    (column) => column.kind === "reported",
  ).length;
  const next =
    page.has_more && page.next_cursor
      ? {
          action: "models",
          ...echoOf("models", args),
          cursor: page.next_cursor,
          ...(detail === "compact" ? {} : { detail }),
        }
      : undefined;
  const answer: Answer = {
    summary:
      `lbb_evals.models: ${rows.length} of ${page.total} models` +
      `${page.has_more ? " (more follow: next.cursor)" : ""}; ` +
      `${columns.length} of ${page.columns_total} columns (${scored} scored, ${reported} reported)` +
      `${page.baseline ? `; difference to baseline ${page.baseline.name}` : ""}. ` +
      scanSentence(page.scan),
    data: dropEmpty({
      columns: columns.map(columnView),
      columns_total: page.columns_total,
      param_columns: page.param_columns,
      group_by: page.group_by,
      baseline: page.baseline ? modelView(page.baseline, false) : undefined,
      rows,
      total: page.total,
      has_more: page.has_more,
      next_cursor: page.next_cursor,
      scan: page.scan,
    }) as Json,
    ...(next ? { next } : {}),
  };
  return withOmitted(answer, omitted, detail);
}

function familyView(
  family: EvalModelDiff["families"][number],
  detail: Detail,
  shown: Shown,
  omitted: Omitted,
): Json {
  const full = detail === "full";
  const same = family.same ?? [];
  if (!full && same.length > 0)
    omitted.same_items = (omitted.same_items ?? 0) + same.length;
  return dropEmpty({
    family: family.family,
    counted: family.counted,
    differs: family.differs,
    unknown_for: family.unknown_for,
    changes: take(family.changes, shown.changes, "changes", omitted),
    same: full ? same : undefined,
    same_count: full ? undefined : same.length || undefined,
  });
}

function lineView(line: EvalCompareResultLine, full: boolean): Json {
  return dropEmpty({
    column: line.column,
    a: cellView(line.a, full),
    b: cellView(line.b, full),
    delta: deltaView(line.delta, false),
    warnings: line.warnings,
  });
}

/** `model_diff`: the factors that differ and each shared column, scored and reported apart. */
export function diffView(
  diff: EvalModelDiff,
  detail: Detail,
  shown: Shown,
): Answer {
  const omitted: Omitted = {};
  const full = detail === "full";
  const known = kinds(diff.columns);
  const results: Record<string, EvalCompareResultLine[]> = {};
  for (const line of diff.results)
    (results[kindOf(known, line.column)] ??= []).push(line);
  const resultViews = Object.fromEntries(
    Object.entries(results).map(([kind, lines]) => [
      kind,
      take(lines, shown.results, `results.${kind}`, omitted).map((line) =>
        lineView(line, full),
      ),
    ]),
  );
  const columnViews = take(diff.columns, shown.columns, "columns", omitted);
  const withDelta = diff.results.filter((line) => line.delta).length;
  const notComparable = diff.not_comparable ?? [];
  const answer: Answer = {
    summary:
      `lbb_evals.model_diff: ${diff.a.name} minus ${diff.b.name} (${diff.b.name} is the baseline): ` +
      `${diff.families_differing.length} counted factor families differ` +
      `${diff.families_differing.length ? ` (${diff.families_differing.join(", ")})` : ""}` +
      `${diff.declared_control ? "; one is the declared control of the other" : ""}; ` +
      `${diff.results.length} shared columns, ${withDelta} with a difference, ${notComparable.length} not comparable. ` +
      scanSentence(diff.scan),
    data: dropEmpty({
      a: modelView(diff.a, full),
      b: modelView(diff.b, full),
      families: diff.families.map((family) =>
        familyView(family, detail, shown, omitted),
      ),
      families_differing: diff.families_differing,
      declared_control: diff.declared_control,
      warnings: diff.warnings,
      columns: columnViews.map(columnView),
      results: resultViews,
      not_comparable: take(
        notComparable,
        shown.results,
        "not_comparable",
        omitted,
      ),
      only_a: take(diff.only_a, shown.columns, "only_a", omitted),
      only_b: take(diff.only_b, shown.columns, "only_b", omitted),
      scan: diff.scan,
    }) as Json,
  };
  return withOmitted(answer, omitted, detail);
}

function pairView(
  pair: EvalEffectPair,
  names: Map<string, string>,
  known: Map<string, string>,
): Json {
  return dropEmpty({
    a: pair.a,
    a_name: names.get(pair.a),
    b: pair.b,
    b_name: names.get(pair.b),
    basis: pair.basis,
    families: pair.families,
    kind: kindOf(known, pair.delta.column),
    delta: deltaView(pair.delta, true),
    warnings: pair.warnings,
  });
}

/** `effects`: pairs that differ in one factor, by family, in the order the server selected. */
export function effectsView(
  effects: EvalModelEffects,
  detail: Detail,
  shown: ViewLimits,
  graph?: string,
): Answer {
  const omitted: Omitted = {};
  const names = new Map(effects.models.map((model) => [model.id, model.name]));
  const known = kinds(effects.columns);
  const ids = new Set<string>();
  let first: EvalEffectPair | undefined;
  let listed = 0;
  let cut = 0;
  const groups = effects.groups.map((group) => {
    const keep = group.pairs.slice(0, shown.pairs - listed);
    first ??= keep[0];
    for (const { a, b } of keep) {
      ids.add(a);
      ids.add(b);
    }
    listed += keep.length;
    cut += group.pairs.length - keep.length;
    return {
      family: group.family,
      pairs: keep.map((pair) => pairView(pair, names, known)),
    };
  });
  if (cut > 0) omitted.pairs = cut;
  // Shared controls count once. Preserve the server's model order, not a
  // prefix (which can include unrelated models and miss displayed ones).
  const models =
    detail === "full" && !shown.omitModels
      ? effects.models.filter((model) => ids.has(model.id))
      : [];
  if (detail === "full") omitted.models = effects.models.length - models.length;
  const columns = take(effects.columns, shown.columns, "columns", omitted);
  const fetched = listed + cut;
  const answer: Answer = {
    summary:
      `lbb_evals.effects: ${effects.pairs_total} pairs matched, ${fetched} listed by the read, ${listed} shown` +
      `${effects.pairs_total > fetched ? " (pass limit, at most 200, to list more)" : ""}. ` +
      scanSentence(effects.scan),
    data: dropEmpty({
      columns: columns.map(columnView),
      groups: groups.filter((group) => group.pairs.length > 0),
      pairs_total: effects.pairs_total,
      models: models.map((model) => modelView(model, true)),
      scan: effects.scan,
    }) as Json,
    ...(first
      ? {
          next: {
            action: "model_diff",
            ...(graph === undefined ? {} : { graph }),
            model: first.a,
            baseline: first.b,
          },
        }
      : {}),
  };
  return withOmitted(answer, omitted, detail);
}

function bandsOf(
  seeds: EvalModelSeeds,
  names: Map<string, string>,
  known: Map<string, string>,
  shown: Shown,
  omitted: Omitted,
): Record<string, Json[]> {
  const byKind: Record<string, EvalModelSeeds["bands"]> = {};
  for (const band of seeds.bands)
    (byKind[kindOf(known, band.column)] ??= []).push(band);
  return Object.fromEntries(
    Object.entries(byKind).map(([kind, bands]) => [
      kind,
      take(bands, shown.entries, `bands.${kind}`, omitted).map((band) =>
        dropEmpty({
          column: band.column,
          seeds: bandView(band.seeds),
          reruns: bandView(band.reruns),
          values: band.values.map((value) => ({
            model: value.model,
            name: names.get(value.model),
            value: value.value,
          })),
        }),
      ),
    ]),
  );
}

const SEEDS_STATUS_TEXT: Record<string, string> = {
  group: "two or more models share the factors and differ in the seed",
  single_seed:
    "no other model has the same data, base, method and parameters, so there is no seed band",
  unknown_factors:
    "a factor of the model is unknown, so no seed group is formed",
};

/** `seeds`: the seed group of a model and its noise bands. */
export function seedsView(
  seeds: EvalModelSeeds,
  detail: Detail,
  shown: Shown,
): Answer {
  const omitted: Omitted = {};
  const full = detail === "full";
  const names = new Map(
    [seeds.model, ...seeds.members].map((model) => [model.id, model.name]),
  );
  const known = kinds(seeds.columns);
  const members = take(seeds.members, shown.members, "members", omitted);
  const columns = take(seeds.columns, shown.columns, "columns", omitted);
  const bands = bandsOf(seeds, names, known, shown, omitted);
  const answer: Answer = {
    summary:
      `lbb_evals.seeds: ${seeds.model.name}: ${seeds.status} (${SEEDS_STATUS_TEXT[seeds.status] ?? "see status"}); ` +
      `${seeds.members.length} models in the group, ${seeds.bands.length} columns with a band. ` +
      scanSentence(seeds.scan),
    data: dropEmpty({
      status: seeds.status,
      model: modelView(seeds.model, full),
      members: members.map((member) => modelView(member, full)),
      columns: columns.map(columnView),
      bands,
      warnings: seeds.warnings,
      scan: seeds.scan,
    }) as Json,
  };
  return withOmitted(answer, omitted, detail);
}

/**
 * Prioritize new bests, keeping the latest if they alone exceed `max`. Fill remaining places
 * with the latest other points and present the selection in time order.
 */
function pointsToShow(
  points: readonly EvalProgressPoint[],
  max: number,
): EvalProgressPoint[] {
  if (points.length <= max) return [...points];
  const records = points
    .map((point, index) => ({ point, index }))
    .filter(({ point }) => point.best_so_far);
  const others = points
    .map((point, index) => ({ point, index }))
    .filter(({ point }) => !point.best_so_far);
  const chosen = [...records.slice(-max), ...others.reverse()].slice(0, max);
  return chosen.sort((a, b) => a.index - b.index).map(({ point }) => point);
}

/** `progress`: one column over time. */
export function progressView(
  series: EvalModelProgressSeries,
  detail: Detail,
  shown: Shown,
): Answer {
  const omitted: Omitted = {};
  const records = series.points.filter((point) => point.best_so_far).length;
  const chosen = pointsToShow(series.points, shown.points);
  let pointsShown: string | undefined;
  if (chosen.length < series.points.length) {
    omitted.points = series.points.length - chosen.length;
    pointsShown =
      records > chosen.length
        ? `the latest ${chosen.length} of ${records} points that set a new best, oldest first; earlier records omitted`
        : records === chosen.length
          ? "every point that set a new best, oldest first; all other points omitted"
          : "every point that set a new best, then the latest of the others, oldest first";
  }
  const answer: Answer = {
    summary:
      `lbb_evals.progress: ${series.points.length} models on one ${series.column.kind} column (${series.column.metric}, label ${series.column.label}), ` +
      `${records} set a new best, coloured by ${series.color_by}. ` +
      scanSentence(series.scan),
    data: dropEmpty({
      column: columnView(series.column),
      color_by: series.color_by,
      colors: series.colors,
      points: chosen.map((point) =>
        dropEmpty({
          at: point.at,
          model: point.model,
          name: point.name,
          value: point.value,
          color: point.color,
          decision: point.decision,
          best_so_far: point.best_so_far,
          warnings: point.warnings,
        }),
      ),
      points_shown: pointsShown,
      scan: series.scan,
    }) as Json,
  };
  return withOmitted(answer, omitted, detail);
}

function tieView(tie: EvalBestTie, names: Map<string, string>): Json {
  return dropEmpty({
    model: tie.model,
    name: names.get(tie.model),
    value: tie.value,
    delta: deltaView(tie.delta, false),
  });
}

function entryView(
  entry: EvalBestEntry,
  names: Map<string, string>,
  full: boolean,
  shown: Shown,
  omitted: Omitted,
): Json {
  return dropEmpty({
    column: entry.column,
    best: {
      model: entry.best.model,
      name: names.get(entry.best.model),
      ...cellView(entry.best, full),
    },
    candidates: entry.candidates,
    tied: take(entry.tied, shown.ties, "tied", omitted).map((tie) =>
      tieView(tie, names),
    ),
    unresolved: take(entry.unresolved, shown.ties, "unresolved", omitted).map(
      (tie) => tieView(tie, names),
    ),
  });
}

/** `best`: the best model of each column, the models tied with it, and the models with no interval to it. */
export function bestView(
  best: EvalModelBest,
  detail: Detail,
  shown: Shown,
): Answer {
  const omitted: Omitted = {};
  const full = detail === "full";
  const names = new Map(best.models.map((model) => [model.id, model.name]));
  const known = kinds(best.columns);
  const byKind: Record<string, EvalBestEntry[]> = {};
  for (const entry of best.best)
    (byKind[kindOf(known, entry.column)] ??= []).push(entry);
  const entries = Object.fromEntries(
    Object.entries(byKind).map(([kind, list]) => [
      kind,
      take(list, shown.entries, `best.${kind}`, omitted).map((entry) =>
        entryView(entry, names, full, shown, omitted),
      ),
    ]),
  );
  const columns = take(best.columns, shown.columns, "columns", omitted);
  const unresolved = best.best.reduce(
    (sum, entry) => sum + (entry.unresolved?.length ?? 0),
    0,
  );
  const answer: Answer = {
    summary:
      `lbb_evals.best: ${best.best.length} columns with a best model` +
      `${unresolved ? `; ${unresolved} models have no interval to the best (unresolved: LBB cannot say they are behind)` : ""}. ` +
      scanSentence(best.scan),
    data: dropEmpty({
      columns: columns.map(columnView),
      best: entries,
      scan: best.scan,
    }) as Json,
  };
  return withOmitted(answer, omitted, detail);
}

// ---- the calls --------------------------------------------------------------------------------------------------

/** Capabilities the server was seen to have, by the connection client. */
const confirmed = new WeakSet<object>();

type Reads = Pick<
  LbbClient["evals"],
  | "modelTable"
  | "modelDiff"
  | "modelEffects"
  | "modelSeeds"
  | "modelProgress"
  | "modelBest"
  | "supportsModelComparison"
> & {
  // Earlier client versions have the six reads but ignore the direction option.
  supportsModelComparisonDirection?: () => Promise<boolean>;
};

/** The reads, when the client has them. An older client has not: the actions then answer with one plain error. */
function withComparisonReads(target: LbbClient): Reads {
  const evals = target.evals as Partial<Reads>;
  if (
    typeof evals.modelTable !== "function" ||
    typeof evals.modelDiff !== "function" ||
    typeof evals.modelEffects !== "function" ||
    typeof evals.modelSeeds !== "function" ||
    typeof evals.modelProgress !== "function" ||
    typeof evals.modelBest !== "function" ||
    typeof evals.supportsModelComparison !== "function"
  )
    throw new ToolError("client_too_old", MODEL_COMPARISON_CLIENT_TOO_OLD_TEXT);
  return target.evals;
}

/** Refuse an argument the action does not take: a filter that is ignored would give an answer to another question. */
function checkArguments(action: ModelCompareAction, args: ModelCompareArgs) {
  const takes: readonly string[] = ARGUMENTS[action];
  const extra = COMPARE_ARGUMENTS.filter(
    (name) => args[name] !== undefined && !takes.includes(name),
  );
  if (extra.length > 0)
    throw new ToolError(
      "invalid_request",
      `${action} does not take ${extra.join(", ")}. It takes ${takes.join(", ")}.`,
    );
  if (
    args.direction !== undefined &&
    ((args.direction !== "higher" && args.direction !== "lower") ||
      !/^col_[0-9a-fA-F]{24}$/.test(args.column ?? "") ||
      (args.result_kind !== undefined && args.result_kind !== "reported"))
  )
    throw new ToolError(
      "invalid_request",
      "direction (higher or lower) requires one exact reported column key from models.",
    );
}

/** The model arguments an action needs: checked before anything is sent, the capability check included. */
function requireModels(action: ModelCompareAction, args: ModelCompareArgs) {
  const need: Partial<Record<ModelCompareAction, (keyof ModelCompareArgs)[]>> =
    {
      model_diff: ["model", "baseline"],
      seeds: ["model"],
    };
  for (const name of need[action] ?? [])
    if (!args[name]?.toString().trim())
      throw new ToolError(
        "invalid_request",
        `${action} requires ${name}: a model, by id (mdl_…) or name`,
      );
}

/**
 * `models` (the table of models, one row each, one column for each test), `model_diff` (two models: what differs and
 * their results), `effects` (pairs that differ in one factor), `seeds` (the seed group of a model and its noise
 * bands), `progress` (one column over time) and `best` (the best model of each column). All six read.
 */
export function modelCompareAction(
  client: LbbClient,
  target: LbbClient,
  action: ModelCompareAction,
  args: ModelCompareArgs,
  detailArg: string | undefined,
) {
  const detail: Detail = normalizeDetail(detailArg);
  const shown = SHOWN[detail];
  return (async () => {
    let result;
    try {
      checkArguments(action, args);
      requireModels(action, args);
      const reads = withComparisonReads(target);
      if (args.direction !== undefined) {
        // Never reuse the legacy reads-only gate. The scoped SDK checks both capabilities.
        if (typeof reads.supportsModelComparisonDirection !== "function")
          throw new ToolError(
            "client_too_old",
            "This @littlebigbrain/client cannot request a ranking. Upgrade the client and restart MCP.",
          );
        if ((await reads.supportsModelComparisonDirection()) !== true)
          throw new ToolError(
            "model_comparison_direction_unavailable",
            "Ranking needs both model_comparison_reads_v1 and model_comparison_direction_v1 in GET /version. No comparison was requested.",
          );
      } else if (!confirmed.has(client)) {
        if (!(await reads.supportsModelComparison()))
          throw new ToolError(
            "model_comparison_unavailable",
            MODEL_COMPARISON_UNAVAILABLE_TEXT,
          );
        confirmed.add(client);
      }
      result = examplesResult(
        await answerOf(reads, action, args, detail, shown),
      );
    } catch (error) {
      result = errorResult(await enrichError(client, error));
    }
    // Check the actual serialization, including the last reduction. Never
    // clip a scan, warning or other evidence to squeeze in an oversized result.
    if (result.content[0].text.length > HARD_OUTPUT_CHARS)
      return errorResult(
        new ToolError(
          "output_too_large",
          "The comparison cannot fit in one tool result. Use the SDK to read it in full.",
        ),
      );
    return result;
  })();
}

/** Reduce whole lists, down to one item, before any read-specific fallback. */
function fitted(
  build: (shown: ViewLimits) => Answer,
  shown: Shown,
  fallbacks: ViewLimits[] = [],
): Answer {
  let answer = build(shown);
  const smaller = [0.5, 0.25, 0.1, 0.05, 0.02, 0].map((factor) =>
    scale(shown, factor),
  );
  for (const level of [...smaller, ...fallbacks]) {
    if (textOf(answer).length <= HARD_OUTPUT_CHARS) break;
    answer = build(level);
  }
  return answer;
}

/** Require acknowledgement before showing any result, including zero pairs or points. */
function fittedRanking(
  args: ModelCompareArgs,
  answer: EvalModelEffects | EvalModelProgressSeries | EvalModelBest,
  build: (shown: ViewLimits) => Answer,
  shown: Shown,
): Answer {
  const { direction } = args;
  if (
    direction !== undefined &&
    (!("direction" in answer) || answer.direction !== direction)
  )
    throw new Error(`Server did not acknowledge direction=${direction}`);
  const fallbacks: ViewLimits[] = [];
  if ("pairs_total" in answer) {
    // Prefer a complete pair over its optional model and column records.
    // If even one pair is too large, keep the totals, omissions and scan.
    const one = { ...scale(shown, 0), omitModels: true };
    fallbacks.push(
      one,
      { ...one, columns: 0 },
      { ...one, pairs: 0 },
      { ...one, pairs: 0, columns: 0 },
    );
  }
  return fitted(
    (level) => {
      const view = build(level);
      if (direction === undefined) return view;
      return {
        ...view,
        summary: `${view.summary} Caller-selected direction=${direction} on one reported column; ranking is not a finding.`,
        data: { ...view.data, direction },
      };
    },
    shown,
    fallbacks,
  );
}

async function answerOf(
  reads: Reads,
  action: ModelCompareAction,
  args: ModelCompareArgs,
  detail: Detail,
  shown: Shown,
): Promise<Answer> {
  switch (action) {
    case "models": {
      const keys = args.column?.split(",").filter(Boolean).length;
      // The page asks the server for the rows the level shows, so the level never cuts a page: next_cursor
      // continues after the last row shown. A page over the budget is asked again with fewer rows.
      let rows = pageLimit(detail, args.limit, TABLE_PAGE_MAX);
      let columnLimit = args.column_count ?? keys ?? shown.columns;
      for (let attempt = 0; ; attempt += 1) {
        const page = await reads.modelTable({
          source: args.model_source,
          status: args.status as Schemas["EvalModelStatus"] | undefined,
          method: args.method,
          baseFamily: args.base_family,
          tag: args.tag,
          decision: args.has_decision,
          group: args.group,
          used: args.used,
          createdFrom: args.created_from,
          createdTo: args.created_to,
          param: args.with_param,
          baseline: args.baseline,
          column: args.column
            ?.split(",")
            .map((key) => key.trim())
            .filter(Boolean),
          columns: args.column ? undefined : Math.min(columnLimit, 50),
          kind: args.result_kind,
          groupBy: args.group_by as ModelTableOptions["groupBy"],
          sort: args.sort,
          limit: rows,
          cursor: args.cursor,
        });
        const answer = tableView(page, args, detail, columnLimit);
        const size = textOf(answer).length;
        if (size <= BUDGET || attempt >= 5) return answer;
        if (page.rows.length > 1) {
          // The rows that fit, by the size of a row of this page.
          const perRow = size / page.rows.length;
          rows = Math.max(
            1,
            Math.min(page.rows.length - 1, Math.floor((BUDGET * 0.9) / perRow)),
          );
        } else columnLimit = Math.max(1, Math.floor(columnLimit / 2));
      }
    }
    case "model_diff": {
      const diff = await reads.modelDiff(
        args.model as string,
        args.baseline as string,
      );
      return fitted((level) => diffView(diff, detail, level), shown);
    }
    case "effects": {
      const effects = await reads.modelEffects({
        ...rankedSelectorOf(args),
        family: args.family,
        limit: Math.min(args.limit ?? 50, 200),
      });
      return fittedRanking(
        args,
        effects,
        (level) => effectsView(effects, detail, level, args.graph),
        shown,
      );
    }
    case "seeds": {
      const seeds = await reads.modelSeeds(
        args.model as string,
        selectorOf(args),
      );
      return fitted((level) => seedsView(seeds, detail, level), shown);
    }
    case "progress": {
      const series = await reads.modelProgress({
        ...rankedSelectorOf(args),
        colorBy: args.color_by,
      });
      return fittedRanking(
        args,
        series,
        (level) => progressView(series, detail, level),
        shown,
      );
    }
    case "best": {
      const best = await reads.modelBest(rankedSelectorOf(args));
      return fittedRanking(
        args,
        best,
        (level) => bestView(best, detail, level),
        shown,
      );
    }
  }
}

/** The words of the tool description for the six actions. */
export const MODEL_COMPARE_TEXT =
  "Compare models (read only; they need no GPU and hold no balance). models: one row for each model (trained models and models that ran outside LBB), one column for each test; filters model_source (trained or external), status, method, base_family, tag, has_decision (keep, drop, park or none), group, used (a dataset ds_… or dataset version rel_… the model trained on), created_from, created_to, with_param (key=value); baseline (a model, by id or name) adds each cell's difference to the baseline's cell on the same column; column (a column key, or keys separated by commas, at most 50) or column_count (1 to 50) and result_kind choose the columns; group_by (group, base_family, method or param:<key>); sort; limit and cursor page the rows, newest first (follow next while has_more). model_diff (model and baseline, each by id or name): the factor families that differ (data, base, method, params, seed, code, compute, parent) and each column both have a result on with its difference, model minus baseline. effects (column, or metric, label, test and result_kind; family; limit): pairs of models that differ in one factor, with the effect on one measure, the largest signed difference first by default; it never fits a model across runs. seeds (model; the column selector): the seed group of a model and the noise band of each column. progress (the column selector must name one column; color_by): one column over time with the points that set a new best. best (the column selector): the best model of each column, the models tied with it, and the models with no interval to it (unresolved). Only progress, best and effects accept direction=higher or lower for one exact reported column key from models. Only use it when the caller chooses; never infer it. Omit for highest first. Lower means strictly lower records, lowest winner or smallest signed effects, never inverted deltas. If direction is unavailable or not acknowledged, do not fall back or rerank locally. How to read them: a column is one exact test with one scoring rule. Test results that LBB scored from the predictions of a model (scored) and numbers a caller stated (reported) sit on separate columns and are listed apart (cells.scored and cells.reported); a difference never joins the two kinds. A difference is model minus baseline. It has an interval only when LBB computed a paired interval over the same test images (interval.method paired_bootstrap) or the caller stated one (stated); otherwise interval_missing says why and the verdict is no_paired_interval, which is no finding. A verdict is finding, within_seed_noise, not_distinguishable, unconfirmed (the interval excludes 0 and LBB does not call it a finding: no known spread for the control, or several factors differ) or no_paired_interval. Say a model is better only for a finding in its favor, never from a reported ranking. Warnings (different_test, different_scorer, reference_changed, within_seed_noise, single_seed, several_factors, small_test, incomplete, train_test_overlap, reported_only, test_settings_differ, compute_differs) come with each difference: report them with the number. A model with no cell on a column was not tested there unless gaps says why. A model whose record lists a factor as unknown never equals another model in that factor. Read the scan sentence of the summary before you state a figure as whole: with scan.complete false a bound was reached or a record was skipped, and the answer holds the part that was read. detail compact, standard or full sets how much of each list is shown; data.omitted counts what a level left out, and a page of rows continues with next. A server without the capability model_comparison_reads_v1 answers model_comparison_unavailable.";
