import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LbbClient } from "@littlebigbrain/client";
import { runnableOf } from "./eval-run-figures.js";
import {
  EXTERNAL_CLIENT_TOO_OLD_TEXT,
  externalNote,
} from "./eval-external-model-tool.js";
import { buildLbbServer } from "./server.js";
import { connect, ok, payload, sent, type Call } from "./test-support.js";

const MODEL_ID = "mdl_0123456789abcdef01234567";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

/** A model that ran outside LBB, as the server answers it. */
const EXTERNAL = {
  id: MODEL_ID,
  object: "eval_model",
  name: "ext-a",
  source: "external",
  task: "external",
  status: "running",
  record_source: "external_live",
  recipe: "",
  base: {
    kind: "external",
    name: "base-8b",
    revision: "r1",
    family: "fam",
    params: 8_000_000_000,
  },
  method: "grpo",
  architecture: "base-8b+adapter",
  group: "series-1",
  tags: ["t1", "t2"],
  hypothesis: "A lower rate holds the reward up",
  control: { model: "mdl_aaaaaaaaaaaaaaaaaaaaaaaa", name: "ext-0" },
  parent: {
    model: "mdl_bbbbbbbbbbbbbbbbbbbbbbbb",
    name: "ext-p",
    relation: "finetuned_from",
  },
  factor_declared: ["params"],
  factor_digest: "fd-1",
  factor_digest_noseed: "fd-1-noseed",
  datasets: [{ id: "ds_1", role: "train", items: 120, release: "rel_1" }],
  params: { lr: "0.0001", batch: "8" },
  figures: { steps_done: 10 },
  outputs: {},
  run: {
    gpu: "local-gpu",
    region: "local",
    attempts: 1,
    started: "2026-12-12T09:00:00Z",
  },
  heartbeat: "2026-12-12T09:30:00Z",
  created: "2026-12-12T09:00:00Z",
};

const RECEIPT = {
  object: "eval_model_metrics",
  model: MODEL_ID,
  accepted: 2,
  duplicates: 1,
  points: 12,
  names: 2,
  last_step: 40,
};

type Reply = unknown | ((path: string) => unknown);

async function setup(reply: Reply) {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return ok(
      typeof reply === "function"
        ? (reply as (path: string) => unknown)(new URL(input).pathname)
        : reply,
    );
  });
  return { client, calls, last: () => sent(calls.at(-1)!) };
}

/** A server that refuses with a code, as the routes do. */
async function refusing(status: number, code: string, message: string) {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return {
      ok: false,
      status,
      text: async () =>
        JSON.stringify({
          error: { type: "invalid_request_error", code, message },
        }),
    };
  });
  return { client, calls };
}

interface Shown {
  summary: string;
  next?: Record<string, unknown>;
  // The fields of a model and of a receipt; each test reads the ones it needs.
  data: Record<string, any>;
}

const shown = (result: Awaited<ReturnType<typeof payload>>) =>
  result as unknown as Shown;

const errorOf = (result: { structuredContent?: unknown }) =>
  (
    result.structuredContent as {
      error: { code: string; status: number | null; message: string };
    }
  ).error;

test("model_start sends the model's factors and intent, with the dataset named by dataset, and a key", async () => {
  const { client, calls, last } = await setup(EXTERNAL);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_start",
        name: "ext-a",
        group: "series-1",
        tags: ["t1"],
        base: { name: "base-8b", revision: "r1", family: "fam" },
        architecture: "base-8b+adapter",
        method: "grpo",
        parent: { model: "ext-p", relation: "finetuned_from" },
        control: "ext-0",
        factor_declared: ["params"],
        hypothesis: "A lower rate holds the reward up",
        notes: "first try",
        datasets: [
          { id: "ds_1", role: "train", weight: 2, release: "rel_1", rows: 120 },
          { id: "ds_2", role: "val" },
        ],
        reward: [{ kind: "scorer", ref: "s#v1", weight: 0.5 }],
        params: { lr: "0.0001" },
        non_semantic: ["save_steps"],
        seed: 7,
        code: { commit: "c0ffee", dirty: false },
        compute: { supplier: "local", gpu: "gpu-a", count: 2 },
        idempotency_key: "start-1",
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/external");
    assert.equal(last().query.id, undefined);
    assert.equal(last().key, "start-1");
    // The route names a dataset by `dataset`; the tool's word is `id`, as for a training run.
    assert.deepEqual(last().body, {
      name: "ext-a",
      group: "series-1",
      tags: ["t1"],
      base: { name: "base-8b", revision: "r1", family: "fam" },
      architecture: "base-8b+adapter",
      method: "grpo",
      parent: { model: "ext-p", relation: "finetuned_from" },
      control: "ext-0",
      factor_declared: ["params"],
      hypothesis: "A lower rate holds the reward up",
      notes: "first try",
      datasets: [
        {
          dataset: "ds_1",
          role: "train",
          weight: 2,
          release: "rel_1",
          rows: 120,
        },
        { dataset: "ds_2", role: "val" },
      ],
      reward: [{ kind: "scorer", ref: "s#v1", weight: 0.5 }],
      params: { lr: "0.0001" },
      non_semantic: ["save_steps"],
      seed: 7,
      code: { commit: "c0ffee", dirty: false },
      compute: { supplier: "local", gpu: "gpu-a", count: 2 },
    });
    const answer = shown(payload(result));
    assert.match(answer.summary, /ext-a is running/);
    assert.deepEqual(
      Object.keys(answer.data).sort(),
      [
        "factor_digest",
        "factor_digest_noseed",
        "id",
        "name",
        "note",
        "source",
        "status",
      ].sort(),
    );
    assert.equal(answer.data.id, MODEL_ID);
    assert.equal(answer.data.source, "external");
    assert.equal(answer.data.status, "running");
    assert.equal(answer.data.factor_digest, "fd-1");
    // The next call logs into the model.
    assert.deepEqual(answer.next, { action: "model_log", id: MODEL_ID });
    assert.match(answer.data.note, /param does not change once it is logged/);
    assert.equal(calls.length, 1);
  } finally {
    await client.close();
  }
});

test("model_start with only a name sends only the name, with a key of the client's own", async () => {
  const { client, last } = await setup(EXTERNAL);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_start", name: "ext-a" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.deepEqual(last().body, { name: "ext-a" });
    assert.match(last().key ?? "", /^evals\.start-external-model:/);
    // Empty lists and maps are not sent.
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_start",
        name: "ext-a",
        tags: [],
        params: {},
        non_semantic: [],
      },
    });
    assert.deepEqual(last().body, { name: "ext-a" });
  } finally {
    await client.close();
  }
});

test("model_start of a planned model says it has not started and points at the start", async () => {
  const { client, last } = await setup({ ...EXTERNAL, status: "planned" });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_start", name: "ext-a", status: "planned" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.deepEqual(last().body, { name: "ext-a", status: "planned" });
    const answer = shown(payload(result));
    assert.equal(answer.data.status, "planned");
    assert.match(answer.data.note, /has not started/);
    assert.deepEqual(answer.next, { action: "model_start", name: "ext-a" });
  } finally {
    await client.close();
  }
});

test("model_start of a model that has ended says so and points at the read", async () => {
  for (const status of ["done", "failed"]) {
    const { client } = await setup({ ...EXTERNAL, status });
    try {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: { action: "model_start", name: "ext-a" },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      const answer = shown(payload(result));
      assert.equal(answer.data.status, status);
      assert.match(answer.data.note, new RegExp(`has ended \\(${status}\\)`));
      assert.match(answer.data.note, /use another name for a new one/);
      assert.deepEqual(answer.next, {
        tool: "lbb_evals",
        action: "model_get",
        id: MODEL_ID,
      });
    } finally {
      await client.close();
    }
  }
});

test("model_start refuses what the route would refuse, before any call", async () => {
  const { client, calls } = await setup(EXTERNAL);
  try {
    for (const args of [
      { action: "model_start" },
      { action: "model_start", name: "ext-a", status: "done" },
      { action: "model_start", name: "ext-a", status: "stopped" },
      { action: "model_start", name: "ext-a", base: { revision: "r1" } },
      { action: "model_start", name: "ext-a", base: { name: "b", extra: 1 } },
      { action: "model_start", name: "ext-a", factor_declared: ["weather"] },
      {
        action: "model_start",
        name: "ext-a",
        reward: [{ kind: "oracle", ref: "x" }],
      },
      {
        action: "model_start",
        name: "ext-a",
        parent: { model: "p", relation: "copied_from" },
      },
      { action: "model_start", name: "ext-a", params: { lr: 0.1 } },
      { action: "model_start", name: "ext-a", datasets: [{ id: "ds_1" }] },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args));
    }
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("model_log sends points to the metrics route and answers what was kept", async () => {
  const { client, calls, last } = await setup(RECEIPT);
  try {
    const points = [
      { step: 39, name: "train/loss", value: 0.5 },
      {
        step: 40,
        name: "eval/score",
        value: 0.75,
        at: 1_765_000_000_000,
        context: { split: "val" },
      },
    ];
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_log", id: MODEL_ID, points },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    // Points only: one call, to the metrics route, with no key (a repeat is safe).
    assert.equal(calls.length, 1);
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/metrics");
    assert.equal(last().query.id, MODEL_ID);
    assert.deepEqual(last().body, { points });
    assert.equal(last().key, undefined);
    const answer = shown(payload(result));
    assert.equal(
      answer.summary,
      "2 points kept, 1 duplicates; 12 points of 2 metrics in all, last step 40",
    );
    assert.deepEqual(
      {
        id: answer.data.id,
        kept: answer.data.kept,
        duplicates: answer.data.duplicates,
        points: answer.data.points,
        names: answer.data.names,
        last_step: answer.data.last_step,
      },
      {
        id: MODEL_ID,
        kept: 2,
        duplicates: 1,
        points: 12,
        names: 2,
        last_step: 40,
      },
    );
    assert.match(answer.data.note, /1 of the points were already held/);
    assert.equal(answer.data.logged, undefined);
    assert.deepEqual(answer.next, { action: "model_log", id: MODEL_ID });
  } finally {
    await client.close();
  }
});

test("model_log sends the params and tags to the update route first, then the points", async () => {
  const { client, calls } = await setup((path: string) =>
    path.endsWith("/metrics") ? RECEIPT : { ...EXTERNAL, status: "running" },
  );
  try {
    const points = [{ step: 1, name: "train/loss", value: 1 }];
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_log",
        id: MODEL_ID,
        points,
        params: { lr: "0.0001" },
        non_semantic: ["save_steps"],
        tags: ["t3"],
        outputs: [{ kind: "adapter", sha256: SHA_A }],
        figures: { steps_done: 40 },
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 2);
    const [update, metrics] = calls.map(sent);
    // The update goes first: a param that changed is refused before a point is written.
    assert.equal(update?.path, "/v1/evals/models/external/update");
    assert.equal(update?.query.id, MODEL_ID);
    assert.deepEqual(update?.body, {
      params: { lr: "0.0001" },
      non_semantic: ["save_steps"],
      tags: ["t3"],
      outputs: [{ kind: "adapter", sha256: SHA_A }],
      figures: { steps_done: 40 },
    });
    assert.equal(metrics?.path, "/v1/evals/models/metrics");
    assert.deepEqual(metrics?.body, { points });
    const answer = shown(payload(result));
    assert.equal(answer.data.kept, 2);
    assert.deepEqual(answer.data.logged, [
      "params",
      "non_semantic",
      "tags",
      "outputs",
      "figures",
    ]);
    assert.equal(answer.data.status, "running");
  } finally {
    await client.close();
  }
});

test("model_log with params and no points calls only the update route", async () => {
  const { client, calls, last } = await setup(EXTERNAL);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_log",
        id: MODEL_ID,
        params: { lr: "0.0001" },
        tags: ["t3"],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.equal(last().path, "/v1/evals/models/external/update");
    assert.deepEqual(last().body, {
      params: { lr: "0.0001" },
      tags: ["t3"],
    });
    const answer = shown(payload(result));
    assert.equal(answer.summary, "params, tags logged");
    assert.equal(answer.data.kept, undefined);
    assert.deepEqual(answer.data.logged, ["params", "tags"]);
  } finally {
    await client.close();
  }
});

test("model_log refuses a call with nothing to log, a bad id, a bad point and too many points, before any call", async () => {
  const { client, calls } = await setup(RECEIPT);
  try {
    const point = { step: 1, name: "train/loss", value: 1 };
    for (const args of [
      { action: "model_log", points: [point] },
      {
        action: "model_log",
        id: "exp_1791967648726a1b2c3d4e5f6",
        points: [point],
      },
      { action: "model_log", id: MODEL_ID },
      { action: "model_log", id: MODEL_ID, params: {}, tags: [] },
      { action: "model_log", id: MODEL_ID, points: [] },
      {
        action: "model_log",
        id: MODEL_ID,
        points: [{ ...point, name: "Train Loss" }],
      },
      {
        action: "model_log",
        id: MODEL_ID,
        points: [{ ...point, name: "n".repeat(101) }],
      },
      { action: "model_log", id: MODEL_ID, points: [{ ...point, step: -1 }] },
      { action: "model_log", id: MODEL_ID, points: [{ ...point, step: 1.5 }] },
      {
        action: "model_log",
        id: MODEL_ID,
        points: [{ ...point, value: "0.5" }],
      },
      {
        action: "model_log",
        id: MODEL_ID,
        points: Array.from({ length: 1_001 }, (_, step) => ({
          ...point,
          step,
        })),
      },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args).slice(0, 100));
    }
    assert.equal(calls.length, 0, "nothing was sent");
    // 1,000 points is the most one call takes.
    const full = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_log",
        id: MODEL_ID,
        points: Array.from({ length: 1_000 }, (_, step) => ({
          ...point,
          step,
        })),
      },
    });
    assert.notEqual(full.isError, true, JSON.stringify(full).slice(0, 200));
    assert.equal(calls.length, 1);
  } finally {
    await client.close();
  }
});

test("model_finish ends the model with its figures, cost and outputs, and answers a summary", async () => {
  const ended = {
    ...EXTERNAL,
    status: "done",
    figures: { steps_done: 100, steps_planned: 100, train_seconds: 3600 },
    cost: { amount: 12.5, currency: "eur", source: "reported" },
    outputs: {
      final_metrics: { "train/loss": 0.25 },
      files: [
        { kind: "weights", sha256: SHA_A },
        { kind: "adapter", sha256: SHA_B, uri: "s3://bucket/adapter" },
      ],
    },
  };
  const { client, calls, last } = await setup(ended);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_finish",
        id: MODEL_ID,
        status: "done",
        figures: { steps_done: 100, steps_planned: 100, train_seconds: 3600 },
        cost: { amount: 12.5, currency: "eur" },
        outputs: [
          { kind: "weights", sha256: SHA_A },
          { kind: "adapter", sha256: SHA_B, uri: "s3://bucket/adapter" },
        ],
        params: { final: "yes" },
        non_semantic: ["final"],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/external/finish");
    assert.equal(last().query.id, MODEL_ID);
    assert.equal(last().key, undefined);
    assert.deepEqual(last().body, {
      status: "done",
      figures: { steps_done: 100, steps_planned: 100, train_seconds: 3600 },
      cost: { amount: 12.5, currency: "eur" },
      outputs: [
        { kind: "weights", sha256: SHA_A },
        { kind: "adapter", sha256: SHA_B, uri: "s3://bucket/adapter" },
      ],
      params: { final: "yes" },
      non_semantic: ["final"],
    });
    const answer = shown(payload(result));
    assert.equal(answer.summary, `ext-a is done (${MODEL_ID})`);
    assert.equal(answer.data.status, "done");
    assert.equal(answer.data.cost, "12.50 EUR (as the caller reported it)");
    assert.deepEqual(answer.data.final_metrics, { "train/loss": 0.25 });
    assert.deepEqual(answer.data.outputs, {
      files: 2,
      kinds: ["weights", "adapter"],
    });
    assert.equal(answer.data.method, "grpo");
    assert.equal(answer.data.base, "base-8b");
    assert.equal(answer.data.factor_digest, "fd-1");
    assert.match(answer.data.note, /only when the user made it/);
    assert.deepEqual(answer.next, { action: "model_note", id: MODEL_ID });
    // The status alone is a call.
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_finish", id: MODEL_ID, status: "failed" },
    });
    assert.deepEqual(last().body, { status: "failed" });
  } finally {
    await client.close();
  }
});

test("model_finish refuses a status that is not an end, and a cost with no currency, before any call", async () => {
  const { client, calls } = await setup(EXTERNAL);
  try {
    for (const args of [
      { action: "model_finish", id: MODEL_ID },
      { action: "model_finish", id: MODEL_ID, status: "running" },
      { action: "model_finish", id: MODEL_ID, status: "planned" },
      { action: "model_finish", id: MODEL_ID, status: "cancelled" },
      { action: "model_finish", status: "done" },
      { action: "model_finish", id: "exp_1", status: "done" },
      {
        action: "model_finish",
        id: MODEL_ID,
        status: "done",
        cost: { amount: 1 },
      },
      {
        action: "model_finish",
        id: MODEL_ID,
        status: "done",
        cost: { amount: -1, currency: "eur" },
      },
      {
        action: "model_finish",
        id: MODEL_ID,
        status: "done",
        outputs: [{ kind: "weights", sha256: "abc" }],
      },
      {
        action: "model_finish",
        id: MODEL_ID,
        status: "done",
        outputs: [{ kind: "video", sha256: SHA_A }],
      },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args));
    }
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("model_note records the intent and the decision and answers them as stored", async () => {
  const noted = {
    ...EXTERNAL,
    status: "done",
    hypothesis: "A lower rate holds the reward up",
    decision: "keep",
    decision_note: "best of the series",
    decided_at: "2026-12-12T11:00:00Z",
    tags: ["t1", "t2", "t3"],
    notes: "second try",
  };
  const { client, calls, last } = await setup(noted);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_note",
        id: MODEL_ID,
        hypothesis: "A lower rate holds the reward up",
        decision: "keep",
        decision_note: "best of the series",
        tags: ["t3"],
        notes: "second try",
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/note");
    assert.equal(last().query.id, MODEL_ID);
    assert.equal(last().key, undefined);
    assert.deepEqual(last().body, {
      hypothesis: "A lower rate holds the reward up",
      decision: "keep",
      decision_note: "best of the series",
      tags: ["t3"],
      notes: "second try",
    });
    const answer = shown(payload(result));
    assert.equal(answer.summary, "ext-a: decision keep");
    assert.deepEqual(answer.data, {
      id: MODEL_ID,
      name: "ext-a",
      status: "done",
      hypothesis: "A lower rate holds the reward up",
      decision: "keep",
      decision_note: "best of the series",
      decided_at: "2026-12-12T11:00:00Z",
      tags: ["t1", "t2", "t3"],
      notes: "second try",
    });
    assert.deepEqual(answer.next, {
      tool: "lbb_evals",
      action: "model_get",
      id: MODEL_ID,
    });
    // A field left out is not sent, and an empty text is a choice (it clears).
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_note", id: MODEL_ID, decision_note: "" },
    });
    assert.deepEqual(last().body, { decision_note: "" });
  } finally {
    await client.close();
  }
});

test("model_note refuses an empty note, a decision that is not one, and a bad id, before any call", async () => {
  const { client, calls } = await setup(EXTERNAL);
  try {
    for (const args of [
      { action: "model_note", id: MODEL_ID },
      { action: "model_note", id: MODEL_ID, tags: [] },
      { action: "model_note", id: MODEL_ID, decision: "maybe" },
      { action: "model_note", id: MODEL_ID, hypothesis: "h".repeat(2_001) },
      { action: "model_note", decision: "keep" },
      { action: "model_note", id: "exp_1", decision: "keep" },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args).slice(0, 100));
    }
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("the four actions are writes of lbb_evals_manage, are not in the read tool, and spend nothing", async () => {
  const { client } = await setup(EXTERNAL);
  try {
    const { tools } = await client.listTools();
    const manage = tools.find((tool) => tool.name === "lbb_evals_manage");
    const read = tools.find((tool) => tool.name === "lbb_evals");
    const actions = (tool: typeof manage) =>
      (
        tool?.inputSchema as {
          properties: Record<string, { enum?: string[] }>;
        }
      ).properties.action?.enum ?? [];
    for (const action of [
      "model_start",
      "model_log",
      "model_finish",
      "model_note",
    ]) {
      assert.ok(actions(manage).includes(action), action);
      assert.ok(!actions(read).includes(action), action);
    }
    // They write: the write tool is not read only. The delete split is for datasets, and these delete nothing.
    assert.equal(manage?.annotations?.readOnlyHint, false);
    assert.equal(read?.annotations?.readOnlyHint, true);
    const text = manage?.description ?? "";
    assert.match(text, /model_start \(name, optionally status = running/);
    assert.match(text, /idempotent by name/);
    assert.match(text, /param_conflict/);
    assert.match(text, /model_source_conflict/);
    assert.match(text, /model_log \(id, points = \[\{step, name, value/);
    assert.match(text, /up to 1,000 in a call/);
    assert.match(text, /metric_points_limit/);
    assert.match(text, /model_finish \(id, status = done, failed or stopped/);
    assert.match(text, /model_finished/);
    assert.match(
      text,
      /model_note \(id, optionally hypothesis, decision = keep/,
    );
    assert.match(text, /Set decision only when the user decided/);
    assert.match(
      text,
      /write only the model's record and its metric curve in this graph\. They run nothing, hold no balance and spend no money/,
    );
    // The reads say what an external model looks like.
    const readText = read?.description ?? "";
    assert.match(readText, /source external, task external, status planned/);
    assert.match(readText, /never runnable \(it has no weights LBB can run\)/);
    assert.match(readText, /A model that ran outside LBB \(source external\)/);
    assert.match(readText, /stopped_reason no_heartbeat/);
  } finally {
    await client.close();
  }
});

test("the status argument takes planned and stopped, and experiments refuses them", async () => {
  const { client, calls } = await setup({ data: [], has_more: false });
  try {
    for (const status of ["planned", "stopped"]) {
      const refused = await client.callTool({
        name: "lbb_evals",
        arguments: { action: "experiments", status },
      });
      assert.equal(refused.isError, true, status);
    }
    assert.equal(calls.length, 0, "nothing was sent");
    // A status an experiment has still goes through.
    const listed = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "experiments", status: "running" },
    });
    assert.notEqual(listed.isError, true, JSON.stringify(listed));
    assert.equal(calls.length, 1);
    // A training run takes release and rows from no one: they are for model_start.
    const refusedTrain = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_train",
        name: "d4c",
        recipe: "train-a",
        datasets: [{ id: "ds_1", role: "train", rows: 4 }],
        gpu: "gpu-a",
        region: "r1",
      },
    });
    assert.equal(refusedTrain.isError, true);
    assert.match(
      errorOf(refusedTrain as never).message,
      /release and rows are for model_start/,
    );
    assert.equal(calls.length, 1, "no training request was sent");
  } finally {
    await client.close();
  }
});

test("a param that changed is a 409 param_conflict with its code and what to do", async () => {
  const { client, calls } = await refusing(
    409,
    "param_conflict",
    "param lr is logged as 0.0001",
  );
  try {
    for (const args of [
      { action: "model_start", name: "ext-a", params: { lr: "0.1" } },
      { action: "model_log", id: MODEL_ID, params: { lr: "0.1" } },
      {
        action: "model_log",
        id: MODEL_ID,
        params: { lr: "0.1" },
        points: [{ step: 1, name: "train/loss", value: 1 }],
      },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true);
      const error = errorOf(result as never);
      assert.equal(error.code, "param_conflict");
      assert.equal(error.status, 409);
      assert.match(error.message, /param lr is logged as 0\.0001/);
      assert.match(error.message, /does not change once it is logged/);
    }
    // The update fails first, so a point is written for none of them.
    assert.deepEqual(
      calls.map((call) => sent(call).path),
      [
        "/v1/evals/models/external",
        "/v1/evals/models/external/update",
        "/v1/evals/models/external/update",
      ],
    );
  } finally {
    await client.close();
  }
});

test("a model that ended is a 409 model_finished for a log and a finish with another status", async () => {
  const { client } = await refusing(
    409,
    "model_finished",
    "the model has ended",
  );
  try {
    for (const args of [
      {
        action: "model_log",
        id: MODEL_ID,
        points: [{ step: 1, name: "train/loss", value: 1 }],
      },
      { action: "model_log", id: MODEL_ID, tags: ["t1"] },
      { action: "model_finish", id: MODEL_ID, status: "failed" },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true);
      const error = errorOf(result as never);
      assert.equal(error.code, "model_finished");
      assert.equal(error.status, 409);
      assert.match(error.message, /model_note still records/);
    }
  } finally {
    await client.close();
  }
});

test("a name that a trained model holds is a 409 model_source_conflict", async () => {
  const { client } = await refusing(
    409,
    "model_source_conflict",
    "the name is held by a trained model",
  );
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_start", name: "d4c-s1" },
    });
    assert.equal(result.isError, true);
    const error = errorOf(result as never);
    assert.equal(error.code, "model_source_conflict");
    assert.equal(error.status, 409);
    assert.match(error.message, /choose another name/);
  } finally {
    await client.close();
  }
});

test("a model past its limits is a 400 metric_points_limit, and a part of the call that was written is named", async () => {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    if (new URL(input).pathname.endsWith("/update")) return ok(EXTERNAL);
    return {
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "metric_points_limit",
            message: "the model would hold 1000001 points",
          },
        }),
    };
  });
  try {
    const points = [{ step: 1, name: "train/loss", value: 1 }];
    const alone = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_log", id: MODEL_ID, points },
    });
    assert.equal(alone.isError, true);
    const error = errorOf(alone as never);
    assert.equal(error.code, "metric_points_limit");
    assert.equal(error.status, 400);
    assert.match(error.message, /1,000,000 points and 1,000 batches/);
    assert.doesNotMatch(error.message, /were written/);
    // With params: they went first and were written, and the answer says so.
    const both = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_log",
        id: MODEL_ID,
        points,
        params: { lr: "0.0001" },
        tags: ["t3"],
      },
    });
    assert.equal(both.isError, true);
    const second = errorOf(both as never);
    assert.equal(second.code, "metric_points_limit");
    assert.match(
      second.message,
      /The params, tags of this call were written; the points were not\./,
    );
  } finally {
    await client.close();
  }
});

test("an error of another code keeps its own words", async () => {
  const { client } = await refusing(404, "model_not_found", "no such model");
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_note", id: MODEL_ID, decision: "drop" },
    });
    assert.equal(result.isError, true);
    const error = errorOf(result as never);
    assert.equal(error.code, "model_not_found");
    assert.equal(error.message, "no such model");
  } finally {
    await client.close();
  }
});

test("model_get shows a model that ran outside LBB as a record that is never runnable, whatever its status", async () => {
  const cases = [
    ["planned", /has not started/],
    ["running", /model_log adds points/],
    ["done", /ended: it has no weights LBB can run/],
    ["failed", /failed\. model_note/],
    ["stopped", /ended as stopped/],
    ["paused", /not one this package names/],
  ] as const;
  for (const [status, pattern] of cases) {
    const { client, last } = await setup({
      ...EXTERNAL,
      status,
      decision: "park",
      decision_note: "wait for the data",
      cost: { amount: 3, currency: "usd", source: "reported" },
    });
    try {
      const result = await client.callTool({
        name: "lbb_evals",
        arguments: { action: "model_get", id: MODEL_ID },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert.equal(last().path, "/v1/evals/models/get");
      assert.equal(last().query.id, MODEL_ID);
      const answer = shown(payload(result));
      assert.equal(answer.data.status, status);
      assert.equal(answer.data.source, "external");
      assert.equal(answer.data.runnable, false, status);
      assert.match(
        answer.data.not_runnable_because,
        /ran outside LBB and has no weights LBB can run/,
      );
      assert.match(answer.data.note, pattern, status);
      assert.ok(
        answer.data.note.length <= 300,
        "the compact detail cuts at 300",
      );
      // The tracking fields.
      assert.equal(answer.data.method, "grpo");
      assert.equal(answer.data.base.name, "base-8b");
      assert.equal(answer.data.base.revision, "r1");
      assert.deepEqual(answer.data.tags, ["t1", "t2"]);
      assert.equal(answer.data.hypothesis, "A lower rate holds the reward up");
      assert.equal(answer.data.decision, "park");
      assert.equal(answer.data.decision_note, "wait for the data");
      assert.equal(answer.data.control.name, "ext-0");
      assert.equal(answer.data.parent.relation, "finetuned_from");
      assert.equal(answer.data.factor_digest, "fd-1");
      assert.deepEqual(answer.data.params, { lr: "0.0001", batch: "8" });
      assert.equal(answer.data.cost, "3.00 USD (as the caller reported it)");
      // No recipe and no GPU hold: only the times of the run.
      assert.equal(answer.data.recipe, undefined);
      assert.deepEqual(answer.data.run, { started: "2026-12-12T09:00:00Z" });
    } finally {
      await client.close();
    }
  }
});

test("model_get says why a model stopped when its script sent no heartbeat, and shows an unknown cost as unknown", async () => {
  const { client } = await setup({
    ...EXTERNAL,
    status: "stopped",
    stopped_reason: "no_heartbeat",
    cost: { amount: 0, currency: "eur", source: "unknown" },
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_get", id: MODEL_ID },
    });
    const answer = shown(payload(result));
    assert.equal(answer.data.stopped_reason, "no_heartbeat");
    assert.match(answer.data.note, /no heartbeat for 24 hours/);
    assert.match(answer.data.note, /409 model_finished/);
    assert.equal(answer.data.cost, "unknown (the caller did not say)");
    assert.equal(answer.data.runnable, false);
  } finally {
    await client.close();
  }
});

test("a model_finish and a model_note on an unknown status of a newer server keep working", async () => {
  const { client } = await setup({ ...EXTERNAL, status: "paused" });
  try {
    const note = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_note", id: MODEL_ID, decision: "park" },
    });
    assert.notEqual(note.isError, true, JSON.stringify(note));
    assert.equal(shown(payload(note)).data.status, "paused");
    const finish = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_finish", id: MODEL_ID, status: "stopped" },
    });
    assert.notEqual(finish.isError, true, JSON.stringify(finish));
    assert.equal(shown(payload(finish)).data.status, "paused");
  } finally {
    await client.close();
  }
});

test("run_models lists a model that ran outside LBB as not runnable, in every status", async () => {
  const statuses = ["planned", "running", "done", "failed", "stopped"];
  const { client } = await setup({
    object: "list",
    data: [
      {
        id: "detector-a",
        name: "A",
        task: "detect",
        min_memory_gb: 8,
        contract: 1,
      },
      {
        id: MODEL_ID,
        name: "d4c-s1",
        task: "detect",
        source: "trained",
        status: "done",
        runs_with: "detector-a",
        min_memory_gb: 8,
        contract: 1,
      },
      ...statuses.map((status, index) => ({
        id: `mdl_${String(index).repeat(24)}`,
        name: `ext-${status}`,
        task: "external",
        source: "external",
        status,
        min_memory_gb: 0,
        contract: 0,
      })),
    ],
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "run_models", detail: "full" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const answer = shown(payload(result));
    const rows = answer.data.data as {
      id: string;
      status?: string;
      runnable: boolean;
      not_runnable_because?: string;
    }[];
    assert.deepEqual(
      rows.map((row) => row.runnable),
      [true, true, false, false, false, false, false],
    );
    for (const row of rows.slice(2)) {
      assert.match(
        row.not_runnable_because ?? "",
        /ran outside LBB and has no weights LBB can run/,
        row.status,
      );
    }
    assert.match(answer.data.note, /ran outside LBB \(source external/);
    assert.match(answer.data.note, /never runnable/);
  } finally {
    await client.close();
  }
});

test("a model that ran outside LBB is never runnable, by its source or its task", () => {
  for (const status of ["planned", "running", "done", "failed", "stopped"]) {
    const verdict = runnableOf({
      id: MODEL_ID,
      task: "external",
      source: "external",
      status,
    });
    assert.equal(verdict.runnable, false, status);
    assert.match(verdict.not_runnable_because ?? "", /no weights LBB can run/);
  }
  // The task alone says it too, for a row that came with no source.
  assert.equal(runnableOf({ id: MODEL_ID, task: "external" }).runnable, false);
  // A trained model and a catalog model are as before.
  assert.deepEqual(
    runnableOf({
      id: MODEL_ID,
      task: "detect",
      source: "trained",
      status: "done",
    }),
    { runnable: true },
  );
  assert.deepEqual(runnableOf({ id: "detector-a", task: "detect" }), {
    runnable: true,
  });
});

test("the note of an external model fits the compact detail for every status", () => {
  for (const status of [
    "planned",
    "running",
    "done",
    "failed",
    "stopped",
    "paused",
  ]) {
    for (const stopped_reason of [undefined, "no_heartbeat"]) {
      const note = externalNote({
        ...EXTERNAL,
        status,
        stopped_reason,
      } as never);
      assert.ok(note.length > 0 && note.length <= 300, `${status}: ${note}`);
    }
  }
});

test("a client older than the calls of a model that ran outside LBB gives one plain error and sends nothing", async () => {
  const calls: Call[] = [];
  const lbb = new LbbClient({
    baseUrl: "http://h",
    apiKey: "k",
    graph: "g",
    fetch: async (input, init) => {
      calls.push({ input, init: init ?? {} });
      return ok({});
    },
  });
  Object.defineProperty(lbb.evals, "startExternalModel", { value: undefined });
  const server = buildLbbServer(lbb, {
    log: () => {},
    destructiveWithoutApproval: "refuse",
    sandboxes: false,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    for (const args of [
      { action: "model_start", name: "ext-a" },
      { action: "model_log", id: MODEL_ID, tags: ["t1"] },
      { action: "model_finish", id: MODEL_ID, status: "done" },
      { action: "model_note", id: MODEL_ID, decision: "keep" },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, args.action);
      const error = errorOf(result as never);
      assert.equal(error.code, "client_too_old", args.action);
      assert.equal(error.message, EXTERNAL_CLIENT_TOO_OLD_TEXT, args.action);
    }
    assert.deepEqual(calls, []);
  } finally {
    await client.close();
  }
});
