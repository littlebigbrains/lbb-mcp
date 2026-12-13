import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type {
  EvalCompareCell,
  EvalCompareColumn,
  EvalCompareDelta,
  EvalCompareModel,
  EvalCompareScan,
  EvalModelBest,
  EvalModelDiff,
  EvalModelEffects,
  EvalModelProgressSeries,
  EvalModelSeeds,
  EvalModelTable,
  LbbClient,
} from "@littlebigbrain/client";
import {
  MODEL_COMPARE_ACTIONS,
  MODEL_COMPARISON_CLIENT_TOO_OLD_TEXT,
  MODEL_COMPARISON_UNAVAILABLE_TEXT,
  modelCompareAction,
  scanSentence,
} from "./eval-model-compare-tool.js";
import { connect, ok, sent, type Call } from "./test-support.js";
import { HARD_OUTPUT_CHARS } from "./tool-contracts.js";

// The six comparison actions of lbb_evals (models, model_diff, effects, seeds, progress and best): the
// request each makes, and how its answer shows the result. The fixtures have the shape of
// `database/crates/lbb-api/src/eval_model_compare.rs` and are typed with the client's own types; their
// values are synthetic.

const M1 = "mdl_51f9339358200b9c4a8c04f5";
const M2 = "mdl_a3c0d9e871b24f56a7e1c308";
const SCORED_COL = "col_0b6f3c1a9d2e4f7a8c5d1e02";
const REPORTED_COL = "col_c41d9e2f7a05b3861d4e7f90";
const SINGLE_SEED = {
  code: "single_seed",
  detail: "each side has one seed with a result on this column and no re-run",
} as const;

const SCAN_COMPLETE: EvalCompareScan = {
  complete: true,
  models: { total: 2, read: 2, skipped: 0 },
  experiments: { total: 1, read: 1, skipped: 0 },
  reports: { total: 1, read: 1, skipped: 0 },
  arms: { total: 2, read: 2, skipped: 0 },
};
const SCAN_PARTIAL: EvalCompareScan = {
  complete: false,
  models: { total: 800, read: 500, skipped: 0 },
  experiments: { total: 9, read: 9, skipped: 0 },
  reports: { total: 2, read: 1, skipped: 1 },
  arms: { total: 11, read: 2, skipped: 9 },
  arms_not_joined: { no_evidence: 1, no_model: 8 },
  limits: [{ what: "models", limit: 500, total: 800 }],
};

const SCORED: EvalCompareColumn = {
  key: SCORED_COL,
  kind: "scored",
  metric: "f1",
  label: "all",
  task: "detect",
  test: { name: "symbols-test", dataset: "ds_7f3a", examples: 609 },
  scorer: { name: "box_f1", version: "b1", params: { iou: "0.3" } },
  models: 2,
};
const REPORTED: EvalCompareColumn = {
  key: REPORTED_COL,
  kind: "reported",
  metric: "f1_10mm_from_text",
  label: "dims",
  test: { name: "clean-set-160", reference: "v2b", examples: 160 },
  scorer: { name: "f1_10mm_from_text", version: "metrics.py@a396bdeef" },
  models: 1,
};

const MODEL_A: EvalCompareModel = {
  id: M1,
  name: "rf-detr-s1",
  source: "trained",
  status: "done",
  created: "2026-12-10T08:12:41Z",
  method: "fine-tune",
  base: { name: "rf-detr-large" },
  seed: 1,
};
const MODEL_B: EvalCompareModel = {
  ...MODEL_A,
  id: M2,
  name: "rf-detr-s2",
  created: "2026-12-11T09:40:02Z",
  seed: 2,
  seed_group: { key: "group-1", size: 2 },
};

const SCORED_DELTA: EvalCompareDelta = {
  column: SCORED_COL,
  a: M2,
  b: M1,
  a_value: 0.975,
  b_value: 0.9798,
  value: -0.0048,
  interval: {
    low: -0.0101,
    high: 0.0004,
    method: "paired_bootstrap",
    draws: 1000,
    units: 609,
  },
  verdict: "not_distinguishable",
  warnings: [SINGLE_SEED],
};
const REPORTED_DELTA: EvalCompareDelta = {
  column: REPORTED_COL,
  a: M2,
  b: M1,
  a_value: 0.81,
  b_value: 0.676,
  value: 0.134,
  interval_missing: "reported",
  verdict: "no_paired_interval",
  warnings: [
    { code: "reported_only", detail: "both results are stated numbers" },
    SINGLE_SEED,
  ],
};

const SCORED_CELL: EvalCompareCell = {
  column: SCORED_COL,
  model: M2,
  value: 0.975,
  figures: { precision: 0.9812, recall: 0.9689, tp: 1873, fp: 36, fn: 60 },
  overlap: 0,
  evidence: {
    basis: "same_pod_evaluation",
    experiment: "exp_0f12",
    arm: "rf-detr-s2",
    predictions:
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    at: "2026-12-11T10:31:09Z",
  },
  runs: 1,
  vs_baseline: SCORED_DELTA,
};
const REPORTED_CELL: EvalCompareCell = {
  column: REPORTED_COL,
  model: M2,
  value: 0.929,
  stated_ci: [0.921, 0.937],
  evidence: {
    basis: "reported",
    at: "2026-12-10T21:04:00Z",
    by: "key:k_01",
    location: "R26 line",
  },
  runs: 1,
};

const TABLE: EvalModelTable = {
  object: "eval_model_table",
  columns: [SCORED, REPORTED],
  columns_total: 2,
  param_columns: ["lr"],
  baseline: MODEL_A,
  rows: [
    {
      model: MODEL_B,
      params: { lr: "0.0001" },
      cells: [SCORED_CELL, REPORTED_CELL],
      gaps: [{ column: SCORED_COL, reason: "predictions_deleted" }],
    },
  ],
  total: 4,
  has_more: true,
  next_cursor: `c:1781171402000000:${M2}`,
  scan: SCAN_COMPLETE,
};

const DIFF: EvalModelDiff = {
  object: "eval_model_diff",
  a: MODEL_B,
  b: MODEL_A,
  families: [
    {
      family: "seed",
      counted: true,
      differs: true,
      changes: [{ item: "seed", a: "2", b: "1" }],
      same: ["x"],
    },
    { family: "base", counted: true, unknown_for: [M1] },
  ],
  families_differing: ["seed"],
  declared_control: false,
  columns: [SCORED, REPORTED],
  results: [
    {
      column: SCORED_COL,
      a: SCORED_CELL,
      b: { ...SCORED_CELL, model: M1, value: 0.9798, vs_baseline: null },
      delta: SCORED_DELTA,
    },
    {
      column: REPORTED_COL,
      a: REPORTED_CELL,
      b: { ...REPORTED_CELL, model: M1, value: 0.676 },
      delta: REPORTED_DELTA,
      warnings: REPORTED_DELTA.warnings,
    },
  ],
  not_comparable: [
    {
      a: "col_x1",
      b: "col_y2",
      warnings: [
        { code: "different_scorer", detail: "the scorer versions differ" },
      ],
    },
  ],
  only_a: ["col_only_a"],
  scan: SCAN_COMPLETE,
};

const EFFECTS: EvalModelEffects = {
  object: "eval_model_effects",
  columns: [REPORTED],
  models: [MODEL_A, MODEL_B],
  groups: [
    {
      family: "params",
      pairs: [
        {
          basis: "one_factor",
          families: ["params"],
          a: M2,
          b: M1,
          delta: REPORTED_DELTA,
        },
      ],
    },
  ],
  pairs_total: 3,
  scan: SCAN_COMPLETE,
};

const SEEDS: EvalModelSeeds = {
  object: "eval_model_seeds",
  status: "group",
  model: MODEL_B,
  members: [MODEL_A, MODEL_B],
  columns: [SCORED],
  bands: [
    {
      column: SCORED_COL,
      seeds: { source: "seeds", n: 2, min: 0.975, max: 0.9798, spread: 0.0048 },
      values: [
        { model: M1, value: 0.9798 },
        { model: M2, value: 0.975 },
      ],
    },
  ],
  scan: SCAN_COMPLETE,
};

const PROGRESS: EvalModelProgressSeries = {
  object: "eval_model_progress",
  column: SCORED,
  color_by: "method",
  colors: ["fine-tune"],
  points: [
    {
      model: M1,
      name: "rf-detr-s1",
      at: "2026-12-10T08:12:41Z",
      value: 0.9798,
      color: "fine-tune",
      decision: "keep",
      best_so_far: true,
      kind: "scored",
    },
    {
      model: M2,
      name: "rf-detr-s2",
      at: "2026-12-11T09:40:02Z",
      value: 0.975,
      color: "fine-tune",
      best_so_far: false,
      kind: "scored",
    },
  ],
  scan: SCAN_COMPLETE,
};

const BEST: EvalModelBest = {
  object: "eval_model_best",
  columns: [SCORED, REPORTED],
  models: [MODEL_A, MODEL_B, { ...MODEL_A, id: "mdl_77", name: "ext-1" }],
  best: [
    {
      column: SCORED_COL,
      best: { ...SCORED_CELL, model: M1, value: 0.9798, vs_baseline: null },
      candidates: 3,
      tied: [{ model: M2, value: 0.975, delta: SCORED_DELTA }],
      unresolved: [
        {
          model: "mdl_77",
          value: 0.9,
          delta: {
            ...REPORTED_DELTA,
            column: SCORED_COL,
            warnings: [{ code: "incomplete", detail: "predictions deleted" }],
          },
        },
      ],
    },
    {
      column: REPORTED_COL,
      best: { ...REPORTED_CELL, model: "mdl_77", value: 0.95 },
      candidates: 1,
    },
  ],
  scan: SCAN_COMPLETE,
};

const ANSWERS: Record<string, unknown> = {
  "/v1/evals/models/table": TABLE,
  "/v1/evals/models/diff": DIFF,
  "/v1/evals/models/effects": EFFECTS,
  "/v1/evals/models/seeds": SEEDS,
  "/v1/evals/models/progress": PROGRESS,
  "/v1/evals/models/best": BEST,
};

type Reply = (path: string, query: URLSearchParams) => unknown;

const READS = "model_comparison_reads_v1";
const DIRECTION = "model_comparison_direction_v1";

async function setup(
  reply: Reply = (path) => ANSWERS[path] ?? {},
  capabilities = [READS],
) {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    const url = new URL(input);
    const answer =
      url.pathname === "/version"
        ? { capabilities }
        : reply(url.pathname, url.searchParams);
    if (answer && typeof answer === "object" && "__status" in answer) {
      const { __status, ...body } = answer as { __status: number };
      return {
        ok: false,
        status: __status,
        text: async () => JSON.stringify(body),
      };
    }
    return ok(answer);
  });
  return {
    client,
    calls,
    reads: () =>
      calls.map(sent).filter((request) => request.path !== "/version"),
  };
}

interface Shown {
  summary: string;
  data: Record<string, any>;
  truncated?: true;
  next?: Record<string, unknown>;
}

async function call(
  client: Client,
  args: Record<string, unknown>,
): Promise<Shown & { isError?: boolean; error?: Record<string, any> }> {
  const result = await client.callTool({
    name: "lbb_evals",
    arguments: args,
  });
  const text = (result.content as { text: string }[])[0].text;
  const body = JSON.parse(text);
  return result.isError ? { isError: true, ...body } : body;
}

const errorOf = (answer: { error?: Record<string, any> }) =>
  answer.error as { code: string; message: string; param: string | null };

// ---- the tool ------------------------------------------------------------------------------

test("the six actions are reads of lbb_evals and none is in lbb_evals_manage", async () => {
  const { client } = await setup();
  try {
    const { tools } = await client.listTools();
    const actions = (name: string) =>
      (
        tools.find((tool) => tool.name === name)?.inputSchema as unknown as {
          properties: { action: { enum: string[] } };
        }
      ).properties.action.enum;
    for (const action of MODEL_COMPARE_ACTIONS) {
      assert.ok(actions("lbb_evals").includes(action), action);
      assert.ok(!actions("lbb_evals_manage").includes(action), action);
    }
    const reads = tools.find((tool) => tool.name === "lbb_evals");
    assert.equal(reads?.annotations?.readOnlyHint, true);
    assert.match(reads?.description ?? "", /model_diff/);
    assert.match(reads?.description ?? "", /no_paired_interval/);
    const fields = (
      reads?.inputSchema as unknown as {
        properties: Record<string, { type?: string; enum?: string[] }>;
      }
    ).properties;
    assert.deepEqual(fields.result_kind?.enum, ["scored", "reported"]);
    assert.deepEqual(fields.direction?.enum, ["higher", "lower"]);
    const writes = tools.find((tool) => tool.name === "lbb_evals_manage");
    assert.equal(writes?.inputSchema.properties?.direction, undefined);
    assert.match(reads?.description ?? "", /finding in its favor/);
    assert.deepEqual(fields.model_source?.enum, ["trained", "external"]);
    assert.deepEqual(fields.has_decision?.enum, [
      "keep",
      "drop",
      "park",
      "none",
    ]);
    // `kind` keeps its meaning for datasets_create: the result kind has a name of its own.
    assert.deepEqual(fields.kind?.enum, ["values"]);
  } finally {
    await client.close();
  }
});

// ---- models ----------------------------------------------------------------------------------

test("models checks the capability once, then sends one GET with the filters as the route names them", async () => {
  const { client, calls, reads } = await setup();
  try {
    await call(client, {
      action: "models",
      model_source: "trained",
      status: "done",
      method: "lora",
      base_family: "qwen3-vl",
      tag: "window",
      has_decision: "none",
      group: "D",
      used: "ds_7f3a",
      created_from: "2026-12-01",
      created_to: "2026-12-12",
      with_param: "lr=0.0001",
      baseline: "rf-detr-s1",
      column: `${SCORED_COL},${REPORTED_COL}`,
      result_kind: "scored",
      group_by: "param:lr",
      sort: "name",
      limit: 2,
      cursor: "c:1:x",
    });
    await call(client, { action: "models" });
    assert.deepEqual(
      calls.map((c) => new URL(c.input).pathname),
      ["/version", "/v1/evals/models/table", "/v1/evals/models/table"],
    );
    const first = reads()[0];
    assert.equal(first?.method, "GET");
    assert.equal(first?.body, undefined);
    assert.deepEqual(first?.query, {
      graph: "g",
      source: "trained",
      status: "done",
      method: "lora",
      base_family: "qwen3-vl",
      tag: "window",
      decision: "none",
      group: "D",
      used: "ds_7f3a",
      created_from: "2026-12-01",
      created_to: "2026-12-12",
      param: "lr=0.0001",
      baseline: "rf-detr-s1",
      column: `${SCORED_COL},${REPORTED_COL}`,
      kind: "scored",
      group_by: "param:lr",
      sort: "name",
      limit: "2",
      cursor: "c:1:x",
    });
    // The detail level shows 5 rows and 5 columns: the page asks for that, and the columns too.
    assert.deepEqual(reads()[1]?.query, {
      graph: "g",
      columns: "5",
      limit: "5",
    });
  } finally {
    await client.close();
  }
});

test("models lists scored and reported cells apart and keeps the warnings, the interval and the gaps as sent", async () => {
  const { client } = await setup();
  try {
    const answer = await call(client, { action: "models", baseline: M1 });
    const row = answer.data.rows[0];
    assert.deepEqual(Object.keys(row.cells).sort(), ["reported", "scored"]);
    assert.deepEqual(Object.keys(row.cells.scored), [SCORED_COL]);
    assert.deepEqual(Object.keys(row.cells.reported), [REPORTED_COL]);
    const scored = row.cells.scored[SCORED_COL];
    assert.equal(scored.value, 0.975);
    assert.equal(scored.evidence.basis, "same_pod_evaluation");
    assert.equal(scored.evidence.arm, "rf-detr-s2");
    assert.equal(scored.evidence.predictions, undefined);
    assert.deepEqual(scored.vs_baseline.interval, SCORED_DELTA.interval);
    assert.equal(scored.vs_baseline.verdict, "not_distinguishable");
    assert.deepEqual(scored.vs_baseline.warnings, [SINGLE_SEED]);
    const reported = row.cells.reported[REPORTED_COL];
    assert.deepEqual(reported.stated_ci, [0.921, 0.937]);
    // A reported cell has no difference of its own, and none is made up.
    assert.equal(reported.vs_baseline, undefined);
    assert.deepEqual(row.gaps, { [SCORED_COL]: "predictions_deleted" });
    assert.deepEqual(
      answer.data.columns.map((c: any) => [c.key, c.kind]),
      [
        [SCORED_COL, "scored"],
        [REPORTED_COL, "reported"],
      ],
    );
    assert.equal(answer.data.columns[1].test.reference, "v2b");
    assert.equal(answer.data.baseline.name, "rf-detr-s1");
    assert.match(answer.summary, /Scan complete\./);
    assert.deepEqual(answer.data.scan, SCAN_COMPLETE);
    assert.equal(answer.data.omitted, undefined);
    assert.equal(answer.truncated, undefined);
  } finally {
    await client.close();
  }
});

test("models continues a page with the cursor the server sent and the same filters, and never cuts rows by detail", async () => {
  const { client, reads } = await setup();
  try {
    const answer = await call(client, {
      action: "models",
      model_source: "external",
      baseline: M1,
      detail: "standard",
    });
    assert.equal(answer.data.next_cursor, TABLE.next_cursor);
    assert.equal(answer.data.has_more, true);
    assert.deepEqual(answer.next, {
      action: "models",
      model_source: "external",
      baseline: M1,
      cursor: TABLE.next_cursor,
      detail: "standard",
    });
    assert.equal(reads()[0]?.query.limit, "20");
    assert.match(answer.summary, /more follow/);
  } finally {
    await client.close();
  }
});

test("a scan that is not complete says so first in the summary, names the bounds and keeps the scan", async () => {
  const { client } = await setup((path) =>
    path === "/v1/evals/models/table"
      ? { ...TABLE, scan: SCAN_PARTIAL }
      : ANSWERS[path],
  );
  try {
    const answer = await call(client, { action: "models" });
    assert.match(answer.summary, /SCAN NOT COMPLETE/);
    assert.match(answer.summary, /models: limit 500 of 800/);
    assert.match(answer.summary, /reports: 1 skipped/);
    assert.match(answer.summary, /the part that was read/);
    assert.doesNotMatch(answer.summary, /Scan complete/);
    assert.deepEqual(answer.data.scan, SCAN_PARTIAL);
  } finally {
    await client.close();
  }
});

test("scanSentence says what a complete scan did not join, and never calls a partial scan whole", () => {
  assert.equal(scanSentence(SCAN_COMPLETE), "Scan complete.");
  assert.match(
    scanSentence({
      ...SCAN_COMPLETE,
      arms_not_joined: { no_model: 8, no_evidence: 1 },
    }),
    /Scan complete; 9 arms did not join a model/,
  );
  assert.match(
    scanSentence({ ...SCAN_PARTIAL, limits: [] }),
    /^SCAN NOT COMPLETE \(reports: 1 skipped\)/,
  );
  assert.match(
    scanSentence({ ...SCAN_PARTIAL, limits: [], reports: SCAN_PARTIAL.models }),
    /^SCAN NOT COMPLETE \(see scan\)/,
  );
});

/** A table of `rows` models and `columns` scored columns, every model with a cell on every column. */
function wide(rows: number, columns: number): EvalModelTable {
  const cols: EvalCompareColumn[] = Array.from({ length: columns }, (_, i) => ({
    ...SCORED,
    key: `col_${String(i).padStart(24, "0")}`,
    label: `label-${i}`,
  }));
  return {
    ...TABLE,
    columns: cols,
    columns_total: columns,
    rows: Array.from({ length: rows }, (_, r) => ({
      model: { ...MODEL_B, id: `mdl_${r}`, name: `m-${r}` },
      cells: cols.map((c) => ({ ...SCORED_CELL, column: c.key })),
      gaps: cols.map((c) => ({ column: c.key, reason: "run_failed" as const })),
    })),
    total: rows,
    has_more: false,
    next_cursor: null,
  };
}

test("detail compact shows 5 columns and counts what it left out; standard and full show more", async () => {
  const { client } = await setup((path, query) =>
    path === "/v1/evals/models/table"
      ? wide(2, Number(query.get("columns") ?? 20))
      : ANSWERS[path],
  );
  try {
    const compact = await call(client, { action: "models", column_count: 7 });
    // An explicit column_count is what the caller asked for: the level does not cut it.
    assert.equal(compact.data.columns.length, 7);
    assert.equal(compact.data.omitted, undefined);

    const cut = await call(client, { action: "models" });
    assert.equal(cut.data.columns.length, 5);
    assert.equal(Object.keys(cut.data.rows[0].cells.scored).length, 5);
    assert.equal(cut.data.columns_total, 5);
  } finally {
    await client.close();
  }
  // A read that returns more columns than the level shows: the answer counts the cut.
  const { client: second } = await setup((path) =>
    path === "/v1/evals/models/table" ? wide(2, 9) : ANSWERS[path],
  );
  try {
    const answer = await call(second, { action: "models" });
    assert.equal(answer.data.columns.length, 5);
    assert.equal(answer.truncated, true);
    assert.deepEqual(answer.data.omitted, { columns: 4, cells: 8, gaps: 8 });
    assert.match(
      answer.summary,
      /Detail compact left out: columns 4, cells 8, gaps 8\./,
    );
    assert.match(answer.summary, /detail standard/);
    assert.equal(answer.data.columns_total, 9);
    assert.equal(answer.next?.cursor, undefined);
    assert.deepEqual(answer.next, { detail: "standard" });
    const full = await call(second, { action: "models", detail: "full" });
    assert.equal(full.data.columns.length, 9);
    assert.equal(full.data.omitted, undefined);
    assert.equal(full.truncated, undefined);
    // full keeps the whole evidence, the predictions' digest too.
    assert.equal(
      Object.values<any>(full.data.rows[0].cells.scored)[0].evidence
        .predictions,
      SCORED_CELL.evidence.predictions,
    );
  } finally {
    await second.close();
  }
});

test("a page over the output budget is asked again with fewer rows, and next_cursor is the one of that page", async () => {
  const limits: string[] = [];
  const { client } = await setup((path, query) => {
    if (path !== "/v1/evals/models/table") return ANSWERS[path];
    limits.push(query.get("limit") ?? "");
    const page = wide(Number(query.get("limit")), 40);
    return {
      ...page,
      has_more: true,
      next_cursor: `after-${page.rows.length}`,
    };
  });
  try {
    const answer = await call(client, {
      action: "models",
      detail: "full",
      column_count: 40,
    });
    assert.ok(limits.length > 1, limits.join(","));
    assert.ok(Number(limits.at(-1)) < Number(limits[0]));
    assert.equal(
      answer.data.rows.length,
      Number(limits.at(-1)),
      "every row the server sent is shown",
    );
    assert.equal(answer.data.next_cursor, `after-${answer.data.rows.length}`);
    assert.ok(JSON.stringify(answer).length <= HARD_OUTPUT_CHARS);
  } finally {
    await client.close();
  }
});

// ---- model_diff -----------------------------------------------------------------------------

test("model_diff sends model as a and baseline as b, and lists results apart by kind with the difference as sent", async () => {
  const { client, reads } = await setup();
  try {
    const answer = await call(client, {
      action: "model_diff",
      model: "rf-detr-s2",
      baseline: M1,
    });
    assert.deepEqual(reads()[0]?.query, { graph: "g", a: "rf-detr-s2", b: M1 });
    assert.equal(reads()[0]?.path, "/v1/evals/models/diff");
    const { scored, reported } = answer.data.results;
    assert.equal(scored.length, 1);
    assert.equal(reported.length, 1);
    assert.deepEqual(scored[0].delta.interval, SCORED_DELTA.interval);
    // No paired interval for the reported pair: the answer keeps why, and the verdict says no finding.
    assert.equal(reported[0].delta.interval, undefined);
    assert.equal(reported[0].delta.interval_missing, "reported");
    assert.equal(reported[0].delta.verdict, "no_paired_interval");
    assert.deepEqual(
      reported[0].warnings.map((w: any) => w.code),
      ["reported_only", "single_seed"],
    );
    assert.equal(
      answer.data.not_comparable[0].warnings[0].code,
      "different_scorer",
    );
    assert.deepEqual(answer.data.only_a, ["col_only_a"]);
    assert.deepEqual(answer.data.families_differing, ["seed"]);
    // A family whose value a model does not know has no `differs`, and says for whom.
    assert.equal(answer.data.families[1].differs, undefined);
    assert.deepEqual(answer.data.families[1].unknown_for, [M1]);
    assert.match(answer.summary, /rf-detr-s2 minus rf-detr-s1/);
    assert.match(
      answer.summary,
      /2 shared columns, 2 with a difference, 1 not comparable/,
    );
    // The compact level shows how many items are the same, and counts what it left out.
    assert.equal(answer.data.families[0].same, undefined);
    assert.equal(answer.data.families[0].same_count, 1);
    assert.deepEqual(answer.data.omitted, { same_items: 1 });
  } finally {
    await client.close();
  }
});

test("model_diff keeps a result with no difference as it is: the pair is listed, no difference is added", async () => {
  const withheld: EvalModelDiff = {
    ...DIFF,
    results: [
      {
        column: SCORED_COL,
        a: SCORED_CELL,
        b: { ...SCORED_CELL, model: M1, value: 0.9 },
        warnings: [{ code: "different_test", detail: "other examples" }],
      },
    ],
  };
  const { client } = await setup((path) =>
    path === "/v1/evals/models/diff" ? withheld : ANSWERS[path],
  );
  try {
    const answer = await call(client, {
      action: "model_diff",
      model: M2,
      baseline: M1,
    });
    const line = answer.data.results.scored[0];
    assert.equal(line.delta, undefined);
    assert.equal(line.warnings[0].code, "different_test");
    assert.equal(line.a.value, 0.975);
    assert.equal(line.b.value, 0.9);
    assert.match(answer.summary, /1 shared columns, 0 with a difference/);
  } finally {
    await client.close();
  }
});

test("model_diff needs model and baseline and sends nothing without them", async () => {
  const { client, calls } = await setup();
  try {
    for (const args of [
      { action: "model_diff", baseline: M1 },
      { action: "model_diff", model: M1 },
      { action: "model_diff", model: " ", baseline: M1 },
    ]) {
      const answer = await call(client, args);
      assert.equal(errorOf(answer).code, "invalid_request");
      assert.match(errorOf(answer).message, /requires (model|baseline)/);
    }
    assert.equal(calls.length, 0);
  } finally {
    await client.close();
  }
});

// ---- effects ---------------------------------------------------------------------------------

test("effects sends the column selector, shows each pair with names, kind and warnings, and suggests the diff of the first pair", async () => {
  const { client, reads } = await setup();
  try {
    const answer = await call(client, {
      action: "effects",
      metric: "f1",
      label: "window",
      test: "clean-set-160",
      result_kind: "reported",
      family: "params",
      limit: 10,
    });
    assert.deepEqual(reads()[0]?.query, {
      graph: "g",
      metric: "f1",
      label: "window",
      test: "clean-set-160",
      kind: "reported",
      family: "params",
      limit: "10",
    });
    const pair = answer.data.groups[0].pairs[0];
    assert.equal(answer.data.groups[0].family, "params");
    assert.equal(pair.a_name, "rf-detr-s2");
    assert.equal(pair.b_name, "rf-detr-s1");
    assert.equal(pair.kind, "reported");
    assert.equal(pair.delta.interval, undefined);
    assert.equal(pair.delta.verdict, "no_paired_interval");
    assert.deepEqual(
      pair.delta.warnings.map((w: any) => w.code),
      ["reported_only", "single_seed"],
    );
    assert.equal(answer.data.pairs_total, 3);
    assert.match(
      answer.summary,
      /3 pairs matched, 1 listed by the read, 1 shown/,
    );
    assert.match(answer.summary, /pass limit/);
    assert.deepEqual(answer.next, {
      action: "model_diff",
      model: M2,
      baseline: M1,
    });
  } finally {
    await client.close();
  }
});

test("effects asks for 50 pairs by default and counts the pairs the detail level leaves out", async () => {
  const pairs = Array.from({ length: 8 }, (_, i) => ({
    basis: "one_factor" as const,
    families: ["data"],
    a: M2,
    b: M1,
    delta: { ...REPORTED_DELTA, value: 0.1 - i / 100 },
  }));
  const { client, reads } = await setup((path) =>
    path === "/v1/evals/models/effects"
      ? { ...EFFECTS, groups: [{ family: "data", pairs }], pairs_total: 8 }
      : ANSWERS[path],
  );
  try {
    const answer = await call(client, { action: "effects" });
    assert.equal(reads()[0]?.query.limit, "50");
    assert.equal(answer.data.groups[0].pairs.length, 5);
    assert.deepEqual(answer.data.omitted, { pairs: 3 });
    assert.equal(answer.truncated, true);
    assert.equal(answer.data.groups[0].pairs[0].delta.value, 0.1);
  } finally {
    await client.close();
  }
});

// ---- seeds -----------------------------------------------------------------------------------

test("seeds sends the model as id and the selector, and shows the bands with the names of the models", async () => {
  const { client, reads } = await setup();
  try {
    const answer = await call(client, {
      action: "seeds",
      model: "rf-detr-s2",
      column: SCORED_COL,
      result_kind: "scored",
    });
    assert.deepEqual(reads()[0]?.query, {
      graph: "g",
      id: "rf-detr-s2",
      column: SCORED_COL,
      kind: "scored",
    });
    const band = answer.data.bands.scored[0];
    assert.equal(band.seeds.spread, 0.0048);
    assert.equal(band.reruns, undefined);
    assert.deepEqual(
      band.values.map((v: any) => [v.name, v.value]),
      [
        ["rf-detr-s1", 0.9798],
        ["rf-detr-s2", 0.975],
      ],
    );
    assert.equal(answer.data.status, "group");
    assert.match(answer.summary, /rf-detr-s2: group/);
  } finally {
    await client.close();
  }
});

test("seeds says in words that a model with one seed has no band, and needs a model", async () => {
  const { client, calls } = await setup((path) =>
    path === "/v1/evals/models/seeds"
      ? { ...SEEDS, status: "single_seed", members: [MODEL_B], bands: [] }
      : ANSWERS[path],
  );
  try {
    const answer = await call(client, { action: "seeds", model: M2 });
    assert.equal(answer.data.status, "single_seed");
    assert.match(answer.summary, /no seed band/);
    assert.equal(answer.data.bands, undefined);
    const refused = await call(client, { action: "seeds" });
    assert.equal(errorOf(refused).code, "invalid_request");
    assert.equal(
      calls.filter((c) => new URL(c.input).pathname.endsWith("/seeds")).length,
      1,
    );
  } finally {
    await client.close();
  }
});

// ---- progress --------------------------------------------------------------------------------

test("progress sends the selector and color_by and shows the points oldest first", async () => {
  const { client, reads } = await setup();
  try {
    const answer = await call(client, {
      action: "progress",
      column: SCORED_COL,
      color_by: "base_family",
    });
    assert.deepEqual(reads()[0]?.query, {
      graph: "g",
      column: SCORED_COL,
      color_by: "base_family",
    });
    assert.equal(answer.data.column.kind, "scored");
    assert.deepEqual(
      answer.data.points.map((p: any) => [p.name, p.best_so_far]),
      [
        ["rf-detr-s1", true],
        ["rf-detr-s2", false],
      ],
    );
    assert.equal(answer.data.points[0].decision, "keep");
    assert.equal(answer.data.points[1].decision, undefined);
    assert.match(answer.summary, /2 models on one scored column/);
    assert.match(answer.summary, /1 set a new best/);
    assert.equal(answer.data.omitted, undefined);
  } finally {
    await client.close();
  }
});

test("progress with more points than the level shows keeps every point that set a new best, then the latest, and says so", async () => {
  const points = Array.from({ length: 60 }, (_, i) => ({
    model: `mdl_${i}`,
    name: `m-${i}`,
    at: `2026-12-${String(1 + Math.floor(i / 3)).padStart(2, "0")}T00:00:00Z`,
    value: 0.5 + i / 1000,
    color: "fine-tune",
    best_so_far: i % 10 === 0,
    kind: "scored" as const,
  }));
  const { client } = await setup((path) =>
    path === "/v1/evals/models/progress"
      ? { ...PROGRESS, points }
      : ANSWERS[path],
  );
  try {
    const answer = await call(client, {
      action: "progress",
      column: SCORED_COL,
    });
    const shown: any[] = answer.data.points;
    assert.equal(shown.length, 20);
    assert.deepEqual(answer.data.omitted, { points: 40 });
    // The six records (0, 10, ..., 50) are all there, and the latest 14 of the others.
    assert.deepEqual(
      shown.filter((p) => p.best_so_far).map((p) => p.name),
      ["m-0", "m-10", "m-20", "m-30", "m-40", "m-50"],
    );
    assert.equal(shown.at(-1).name, "m-59");
    assert.deepEqual(
      shown.map((p) => p.at),
      [...shown.map((p) => p.at)].sort(),
    );
    assert.match(answer.data.points_shown, /every point that set a new best/);
    assert.equal(answer.truncated, true);
    const full = await call(client, {
      action: "progress",
      column: SCORED_COL,
      detail: "full",
    });
    assert.equal(full.data.points.length, 60);
    assert.equal(full.data.omitted, undefined);
  } finally {
    await client.close();
  }
});

test("compact lower progress says when even earlier records are omitted", async () => {
  const points = Array.from({ length: 21 }, (_, i) => ({
    ...PROGRESS.points[0],
    model: `mdl_${i}`,
    name: `run-${i}`,
    at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    value: 21 - i,
    kind: "reported",
    best_so_far: true,
  }));
  const { client } = await setup(
    () => ({ ...PROGRESS, column: REPORTED, direction: "lower", points }),
    [READS, DIRECTION],
  );
  try {
    const answer = await call(client, {
      action: "progress",
      ...LOWER,
      detail: "compact",
    });
    assert.deepEqual(
      answer.data.points.map((p: any) => p.value),
      points.slice(1).map((p) => p.value),
    );
    assert.deepEqual(answer.data.omitted, { points: 1 });
    assert.match(answer.data.points_shown, /latest 20 of 21/);
    assert.doesNotMatch(answer.data.points_shown, /every point/);
    assert.equal(answer.data.direction, "lower");
  } finally {
    await client.close();
  }
});

test("progress passes the 400 of a selector that names no single column, with its param and the candidates", async () => {
  const { client } = await setup((path) =>
    path === "/v1/evals/models/progress"
      ? {
          __status: 400,
          error: {
            type: "invalid_request",
            code: "invalid_request",
            param: "column",
            message: "the selector matches 2 columns: col_a, col_b",
          },
        }
      : ANSWERS[path],
  );
  try {
    const answer = await call(client, { action: "progress", metric: "f1" });
    assert.equal(answer.isError, true);
    assert.equal(errorOf(answer).code, "invalid_request");
    assert.equal(errorOf(answer).param, "column");
    assert.match(errorOf(answer).message, /col_a, col_b/);
  } finally {
    await client.close();
  }
});

// ---- best ------------------------------------------------------------------------------------

test("best lists the columns apart by kind, the tied models apart from the models with no interval, and counts the unresolved", async () => {
  const { client, reads } = await setup();
  try {
    const answer = await call(client, { action: "best", metric: "f1" });
    assert.deepEqual(reads()[0]?.query, { graph: "g", metric: "f1" });
    const scored = answer.data.best.scored[0];
    const reported = answer.data.best.reported[0];
    assert.equal(scored.best.name, "rf-detr-s1");
    assert.equal(scored.candidates, 3);
    assert.equal(scored.tied[0].name, "rf-detr-s2");
    assert.equal(scored.tied[0].delta.interval.method, "paired_bootstrap");
    assert.equal(scored.unresolved[0].name, "ext-1");
    assert.equal(scored.unresolved[0].delta.interval, undefined);
    assert.equal(scored.unresolved[0].delta.verdict, "no_paired_interval");
    assert.equal(reported.best.name, "ext-1");
    assert.equal(reported.tied, undefined);
    assert.match(
      answer.summary,
      /1 models have no interval to the best \(unresolved/,
    );
  } finally {
    await client.close();
  }
});

// ---- explicit ranking --------------------------------------------------------------------------

const LOWER = { column: REPORTED_COL, direction: "lower" } as const;
const EMPTY_EFFECTS = {
  ...EFFECTS,
  groups: [],
  columns: [],
  models: [],
  pairs_total: 0,
};

test("explicit rankings keep server order, signed intervals, uncertainty and scan at every detail", async () => {
  const delta = {
    ...REPORTED_DELTA,
    a_value: 3,
    b_value: 8,
    value: -5,
    interval_missing: null,
    interval: { method: "stated", low: -6, high: 0 },
  };
  const ranked: Record<string, unknown> = {
    "/v1/evals/models/effects": {
      ...EFFECTS,
      direction: "lower",
      scan: SCAN_PARTIAL,
      groups: [
        {
          family: "params",
          pairs: [{ ...EFFECTS.groups[0].pairs[0], delta }],
        },
      ],
    },
    "/v1/evals/models/progress": {
      ...PROGRESS,
      direction: "higher",
      column: REPORTED,
      points: PROGRESS.points.map((point, i) => ({
        ...point,
        kind: "reported",
        value: i ? 3 : 8,
      })),
    },
    "/v1/evals/models/best": {
      ...BEST,
      direction: "lower",
      columns: [REPORTED],
      best: [
        {
          column: REPORTED_COL,
          best: { ...REPORTED_CELL, model: M2, value: 3, stated_ci: [2, 4] },
          candidates: 3,
          tied: [{ model: M1, value: 8, delta }],
          unresolved: [
            {
              model: "mdl_77",
              value: 3,
              delta: {
                ...REPORTED_DELTA,
                b: "mdl_77",
                a_value: 3,
                b_value: 3,
                value: 0,
              },
            },
          ],
        },
      ],
    },
  };
  const { client, calls, reads } = await setup(
    (path) => ranked[path],
    [READS, DIRECTION],
  );
  try {
    for (const detail of ["compact", "standard", "full"]) {
      const effects = await call(client, {
        action: "effects",
        ...LOWER,
        family: "params",
        limit: 1,
        detail,
      });
      assert.deepEqual(effects.data.scan, SCAN_PARTIAL);
      assert.match(effects.summary, /SCAN NOT COMPLETE/);
      assert.equal(effects.data.pairs_total, 3);
      const pair = effects.data.groups[0].pairs[0];
      assert.equal(pair.delta.value, -5);
      assert.deepEqual(pair.delta.interval, delta.interval);
      assert.equal(pair.delta.verdict, "no_paired_interval");
      assert.deepEqual(pair.delta.warnings, delta.warnings);
      assert.deepEqual(effects.next, {
        action: "model_diff",
        model: M2,
        baseline: M1,
      });
      const progress = await call(client, {
        action: "progress",
        column: REPORTED_COL,
        direction: "higher",
        color_by: "method",
        detail,
      });
      assert.deepEqual(
        progress.data.points.map((p: any) => [p.value, p.best_so_far]),
        [
          [8, true],
          [3, false],
        ],
      );
      const best = await call(client, {
        action: "best",
        ...LOWER,
        result_kind: "reported",
        detail,
      });
      const entry = best.data.best.reported[0];
      assert.equal(entry.best.model, M2);
      assert.equal(entry.tied[0].delta.value, -5);
      assert.equal(entry.unresolved[0].model, "mdl_77");
      assert.equal(entry.unresolved[0].delta.value, 0);
      assert.equal(entry.unresolved[0].delta.interval_missing, "reported");
      for (const view of [effects, progress, best]) {
        const direction = view === progress ? "higher" : "lower";
        assert.equal(view.data.direction, direction);
        assert.match(view.summary, new RegExp(`direction=${direction}`));
        assert.match(view.summary, /not a finding/);
        assert.ok(JSON.stringify(view).length < HARD_OUTPUT_CHARS);
      }
    }
    assert.equal(calls.length, 10); // one GET /version, nine reads
    assert.deepEqual(
      reads()
        .slice(0, 3)
        .map((r) => r.query),
      [
        { graph: "g", ...LOWER, family: "params", limit: "1" },
        {
          graph: "g",
          column: REPORTED_COL,
          direction: "higher",
          color_by: "method",
        },
        { graph: "g", ...LOWER, kind: "reported" },
      ],
    );
  } finally {
    await client.close();
  }
});

// All 80 lowest signed differences use the same control. The model list is
// newest first, not a prefix in the order the pairs first mention each ID.
function taggedEffects(): EvalModelEffects {
  const models = Array.from({ length: 81 }, (_, i) => ({
    ...MODEL_A,
    id: `mdl_${i.toString(16).padStart(24, "0")}`,
    name: `run-${i}`,
    created: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    tags: Array.from({ length: 20 }, (_, j) => `tag-${j}`.padEnd(50, "x")),
  }));
  const b = models[0].id;
  const pairs = models.slice(1).map(({ id: a }) => ({
    ...EFFECTS.groups[0].pairs[0],
    a,
    b,
    warnings: [SINGLE_SEED],
    delta: {
      ...REPORTED_DELTA,
      a,
      b,
      a_value: 0,
      b_value: 1,
      value: -1,
      interval_missing: null,
      interval: { method: "stated" as const, low: -2, high: 0 },
    },
  }));
  return {
    ...EFFECTS,
    direction: "lower",
    models: models.reverse(),
    columns: [{ ...REPORTED, models: 81 }],
    groups: [{ family: "params", pairs }],
    pairs_total: 3240,
    scan: SCAN_PARTIAL,
  };
}

async function fullEffects(effects: EvalModelEffects): Promise<Shown> {
  const { client, reads } = await setup(() => effects, [READS, DIRECTION]);
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "effects", ...LOWER, limit: 80, detail: "full" },
    });
    assert.ok(!result.isError);
    assert.equal(reads().length, 1);
    const text = (result.content as { text: string }[])[0].text;
    assert.ok(text.length <= HARD_OUTPUT_CHARS, `${text.length} characters`);
    const answer = JSON.parse(text);
    assert.deepEqual(result.structuredContent, answer);
    assert.equal(answer.truncated, true);
    assert.equal(answer.data.direction, "lower");
    assert.match(answer.summary, /direction=lower/);
    assert.match(answer.summary, /SCAN NOT COMPLETE/);
    assert.equal(answer.data.pairs_total, effects.pairs_total);
    assert.deepEqual(answer.data.scan, effects.scan);
    return answer;
  } finally {
    await client.close();
  }
}

test("full ranked effects keep only the models in the displayed pairs and count omissions separately", async () => {
  const effects = taggedEffects();
  const answer = await fullEffects(effects);
  const pairs = answer.data.groups[0].pairs;
  assert.ok(pairs.length > 0 && pairs.length < 80);
  const kept = effects.groups[0].pairs.slice(0, pairs.length);
  const ids = new Set(kept.flatMap(({ a, b }) => [a, b]));
  assert.deepEqual(
    answer.data.models,
    effects.models.filter((m) => ids.has(m.id)),
  );
  assert.deepEqual(answer.data.omitted, {
    pairs: 80 - pairs.length,
    models: 81 - ids.size,
  });
  for (const [i, { a, b, delta, warnings }] of kept.entries()) {
    const pair = pairs[i];
    assert.deepEqual([pair.a, pair.b], [a, b]);
    assert.deepEqual(pair.warnings, warnings);
    assert.equal(pair.delta.value, -1);
    assert.deepEqual(pair.delta.interval, delta.interval);
    assert.equal(pair.delta.verdict, delta.verdict);
    assert.deepEqual(pair.delta.warnings, delta.warnings);
  }
});

test("effects fit the serialized answer even when ten complete pairs still exceed the cap", async () => {
  const effects = taggedEffects();
  const warnings = [{ ...SINGLE_SEED, detail: "\n".repeat(7_500) }];
  for (const pair of effects.groups[0].pairs) pair.warnings = warnings;
  const answer = await fullEffects(effects);
  const pairs = answer.data.groups[0].pairs;
  assert.ok(pairs.length > 0 && pairs.length < 10);
  for (const pair of pairs) assert.deepEqual(pair.warnings, warnings);
  assert.equal(answer.data.omitted.pairs, 80 - pairs.length);
  assert.equal(answer.data.omitted.models, 81 - answer.data.models.length);
});

test("effects omit oversized metadata before a pair, and never show a pair without its evidence", async () => {
  const huge = "x".repeat(HARD_OUTPUT_CHARS);
  const effects: EvalModelEffects = {
    ...EFFECTS,
    direction: "lower",
    scan: SCAN_PARTIAL,
    models: [{ ...MODEL_A, tags: [huge] }, MODEL_B],
  };
  const kept = await fullEffects(effects);
  assert.deepEqual(kept.data.omitted, { models: 2 });
  assert.equal(kept.data.models, undefined);
  assert.deepEqual(
    kept.data.groups[0].pairs[0].delta.warnings,
    REPORTED_DELTA.warnings,
  );
  const pair = {
    ...EFFECTS.groups[0].pairs[0],
    warnings: [{ ...SINGLE_SEED, detail: huge }],
  };
  const cut = await fullEffects({
    ...effects,
    groups: [{ family: "params", pairs: [pair] }],
  });
  assert.deepEqual(cut.data.omitted, { models: 2, pairs: 1 });
  assert.equal(cut.data.groups, undefined);
  assert.equal(cut.next, undefined);
  assert.match(cut.summary, /3 pairs matched, 1 listed by the read, 0 shown/);
  const minimal = await fullEffects({
    ...effects,
    columns: [{ ...REPORTED, label: huge }],
    groups: [{ family: "params", pairs: [pair] }],
  });
  assert.deepEqual(minimal.data.omitted, { columns: 1, models: 2, pairs: 1 });
  assert.equal(minimal.data.columns, undefined);
});

test("an irreducible oversized scan is refused rather than cut or emitted over the cap", async () => {
  const scan = {
    ...SCAN_PARTIAL,
    limits: [{ what: "x".repeat(HARD_OUTPUT_CHARS), limit: 1 }],
  };
  const { client } = await setup(
    () => ({ ...EMPTY_EFFECTS, direction: "lower", scan }),
    [READS, DIRECTION],
  );
  try {
    const answer = await call(client, { action: "effects", ...LOWER });
    assert.equal(answer.isError, true);
    assert.equal(errorOf(answer).code, "output_too_large");
    assert.ok(JSON.stringify(answer).length <= HARD_OUTPUT_CHARS);
    assert.equal(answer.data, undefined);
  } finally {
    await client.close();
  }
});

test("a cached v1 read never authorizes ranking; neither capability alone suffices", async () => {
  for (const bit of [READS, DIRECTION]) {
    const { client, calls, reads } = await setup(undefined, [bit]);
    try {
      if (bit === READS) {
        const legacy = await call(client, { action: "best" });
        assert.equal(legacy.data.direction, undefined);
        assert.equal(calls.length, 2);
      }
      const answer = await call(client, { action: "effects", ...LOWER });
      assert.equal(answer.isError, true);
      assert.equal(
        errorOf(answer).code,
        "model_comparison_direction_unavailable",
      );
      assert.equal(reads().length, bit === READS ? 1 : 0);
      assert.equal(calls.map(sent).at(-1)?.path, "/version");
    } finally {
      await client.close();
    }
  }
});

test("replaying the suggested diff keeps the explicit graph but never the ranking", async () => {
  const { client, reads } = await setup(
    (path) =>
      path.endsWith("/effects") ? { ...EFFECTS, direction: "lower" } : DIFF,
    [READS, DIRECTION],
  );
  try {
    const { next } = await call(client, {
      action: "effects",
      graph: "other",
      ...LOWER,
    });
    assert.deepEqual(next, {
      action: "model_diff",
      graph: "other",
      model: M2,
      baseline: M1,
    });
    const diff = await call(client, next);
    assert.ok(!diff.isError);
    assert.equal(reads()[0].query.graph, "other");
    assert.equal(reads()[1].path, "/v1/evals/models/diff");
    assert.deepEqual(reads()[1].query, { graph: "other", a: M2, b: M1 });
  } finally {
    await client.close();
  }
});

test("a scoped ranking needs its echo on each answer, even with no pairs; no fallback on 400", async () => {
  const replies = [
    { ...EMPTY_EFFECTS, direction: "lower" },
    EMPTY_EFFECTS,
    { ...EMPTY_EFFECTS, direction: "higher" },
    {
      __status: 400,
      error: { code: "invalid_request", param: "column", message: "stale" },
    },
  ];
  const { client, reads } = await setup(
    () => replies.shift(),
    [READS, DIRECTION],
  );
  const args = { action: "effects", graph: "other", ...LOWER };
  try {
    const empty = await call(client, args);
    assert.equal(empty.data.direction, "lower");
    assert.equal(empty.data.pairs_total, 0);
    for (let i = 0; i < 2; i++) {
      const refused = await call(client, args);
      assert.equal(refused.isError, true);
      assert.equal(errorOf(refused).code, "tool_error");
      assert.match(errorOf(refused).message, /acknowledge direction=lower/);
      assert.equal(refused.data, undefined);
    }
    const stale = await call(client, args);
    assert.equal(errorOf(stale).code, "invalid_request");
    assert.equal(errorOf(stale).param, "column");
    assert.equal(stale.error?.status, 400);
    assert.equal(reads().length, 4);
    for (const { query } of reads()) {
      assert.equal(query.graph, "other");
      assert.equal(query.direction, "lower");
    }
  } finally {
    await client.close();
  }
});

test("a six-read client without direction support is refused, and a client dropping the echo is caught", async () => {
  let requests = 0;
  const read = async () => {
    requests++;
    return EMPTY_EFFECTS;
  };
  const evals = {
    supportsModelComparison: async () => true,
    modelTable: read,
    modelDiff: read,
    modelSeeds: read,
    modelEffects: read,
    modelBest: read,
    modelProgress: read,
  };
  for (const old of [true, false]) {
    const target = {
      evals: old
        ? evals
        : { ...evals, supportsModelComparisonDirection: async () => true },
    } as unknown as LbbClient;
    const result = await modelCompareAction(
      target,
      target,
      "effects",
      LOWER,
      "compact",
    );
    assert.equal(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.error.code, old ? "client_too_old" : "tool_error");
    assert.equal(requests, old ? 0 : 1);
  }
});

test("direction needs a ranking action and one exact reported column before /version", async () => {
  const { client, calls } = await setup();
  try {
    for (const args of [
      { action: "models", ...LOWER },
      { action: "model_diff", model: M2, baseline: M1, ...LOWER },
      { action: "seeds", model: M2, ...LOWER },
      { action: "summary", direction: "lower" },
      { action: "effects", metric: "loss", direction: "higher" },
      { action: "best", ...LOWER, column_count: 1 },
      { action: "progress", ...LOWER, column: `${REPORTED_COL},` },
      { action: "progress", ...LOWER, result_kind: "scored" },
    ]) {
      const refusal = await call(client, args);
      assert.equal(errorOf(refusal).code, "invalid_request");
    }
    const invalid = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "best", column: REPORTED_COL, direction: "LOWER" },
    });
    assert.equal(invalid.isError, true);
    assert.equal(calls.length, 0);
  } finally {
    await client.close();
  }
});

// ---- what the tool refuses and what it never does ----------------------------------------------

test("a filter the action does not take is refused, and nothing is sent", async () => {
  const { client, calls } = await setup();
  try {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ action: "effects", status: "done" }, /effects does not take status/],
      [
        { action: "best", tag: "x", cursor: "c" },
        /best does not take tag, cursor/,
      ],
      [{ action: "models", family: "data" }, /models does not take family/],
      [
        { action: "model_diff", model: M1, baseline: M2, limit: 3 },
        /model_diff does not take limit/,
      ],
      [
        { action: "progress", column: SCORED_COL, group_by: "method" },
        /progress does not take group_by/,
      ],
    ];
    for (const [args, message] of cases) {
      const answer = await call(client, args);
      assert.equal(answer.isError, true);
      assert.equal(errorOf(answer).code, "invalid_request");
      assert.match(errorOf(answer).message, message);
      assert.match(errorOf(answer).message, /It takes /);
    }
    assert.equal(calls.length, 0);
  } finally {
    await client.close();
  }
});

test("a server without the capability answers model_comparison_unavailable and no read is sent", async () => {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return ok(
      new URL(input).pathname === "/version" ? { capabilities: [] } : {},
    );
  });
  try {
    const answer = await call(client, { action: "models" });
    assert.equal(answer.isError, true);
    assert.equal(errorOf(answer).code, "model_comparison_unavailable");
    assert.equal(errorOf(answer).message, MODEL_COMPARISON_UNAVAILABLE_TEXT);
    assert.deepEqual(
      calls.map((c) => new URL(c.input).pathname),
      ["/version"],
    );
    // The answer is not remembered: a server that is updated is read at the next call.
    await call(client, { action: "best" });
    assert.equal(calls.length, 2);
  } finally {
    await client.close();
  }
});

test("a client without the reads answers client_too_old and sends nothing", async () => {
  const target = { evals: {} } as unknown as LbbClient;
  const result = await modelCompareAction(
    target,
    target,
    "models",
    {},
    undefined,
  );
  assert.equal(result.isError, true);
  const body = JSON.parse(result.content[0].text) as {
    error: { code: string; message: string };
  };
  assert.equal(body.error.code, "client_too_old");
  assert.equal(body.error.message, MODEL_COMPARISON_CLIENT_TOO_OLD_TEXT);
});

test("every request of the six actions is a GET, and none writes", async () => {
  const { client, calls } = await setup();
  try {
    await call(client, { action: "models" });
    await call(client, { action: "model_diff", model: M2, baseline: M1 });
    await call(client, { action: "effects" });
    await call(client, { action: "seeds", model: M2 });
    await call(client, { action: "progress", column: SCORED_COL });
    await call(client, { action: "best" });
    const methods = calls.map((c) => c.init.method ?? "GET");
    assert.equal(calls.length, 7);
    assert.deepEqual([...new Set(methods)], ["GET"]);
    for (const c of calls) assert.equal(c.init.body, undefined);
  } finally {
    await client.close();
  }
});

test("an answer is one line of JSON and fits the output cap at every detail level", async () => {
  const { client } = await setup();
  try {
    for (const detail of ["compact", "standard", "full"]) {
      const result = await client.callTool({
        name: "lbb_evals",
        arguments: { action: "models", detail },
      });
      const text = (result.content as { text: string }[])[0].text;
      assert.equal(text.includes("\n"), false);
      assert.ok(text.length <= HARD_OUTPUT_CHARS, detail);
    }
  } finally {
    await client.close();
  }
});
