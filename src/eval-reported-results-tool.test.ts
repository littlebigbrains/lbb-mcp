import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LbbClient } from "@littlebigbrain/client";
import {
  RESULTS_CLIENT_TOO_OLD_TEXT,
  importAnswer,
} from "./eval-external-model-tool.js";
import { buildLbbServer } from "./server.js";
import { connect, ok, payload, sent, type Call } from "./test-support.js";

const MODEL_ID = "mdl_0123456789abcdef01234567";

/** One reported result, as a caller states it. */
const RESULT = {
  test: { name: "clean-set-160", reference: "v2b", examples: 160 },
  scorer: { name: "metrics.py", version: "metrics.py@a396bdeef" },
  label: "all",
  value: 0.81,
  ci: [0.78, 0.84],
  test_settings: { zoom: "2" },
};

const RECEIPT = {
  object: "eval_model_results",
  model: MODEL_ID,
  accepted: 2,
  updated: 1,
  unchanged: 3,
  total: 9,
};

/** The report of an import dry run that found nothing wrong. */
const REPORT = {
  object: "eval_model_import",
  dry_run: true,
  applied: false,
  datasets: [
    { action: "create", id: "ds_a", name: "pool", version: "2026-11" },
    { action: "exists", id: "ds_b", name: "heldout", version: "v1" },
  ],
  models: [
    {
      action: "create",
      id: "mdl_a",
      name: "m-1",
      known: ["base"],
      unknown: [],
    },
    { action: "conflict", id: "mdl_b", name: "m-2" },
  ],
  results: [
    { model: "m-1", name: "m-1", create: 2, update: 1, unchanged: 0 },
    { model: "m-2", name: "m-2", create: 0, update: 0, unchanged: 4 },
  ],
  fields: {
    base: { known: 2, unknown: 0, conflicts: 1 },
    seed: { known: 0, unknown: 2, conflicts: 0 },
    method: { known: 2, unknown: 0, conflicts: 0 },
  },
  issues: [],
};

const ISSUE = {
  item: "models[1]",
  name: "m-2",
  code: "model_source_conflict",
  message: "A model of this name was trained in LBB.",
  param: "name",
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

interface Shown {
  summary: string;
  next?: Record<string, unknown>;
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

test("model_results sends the numbers to the results route and says how many were new, replaced and kept", async () => {
  const { client, last } = await setup(RECEIPT);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_results", id: MODEL_ID, results: [RESULT] },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/results");
    assert.equal(last().query.id, MODEL_ID);
    assert.deepEqual(last().body, { results: [RESULT] });
    const answer = shown(payload(result));
    assert.match(
      answer.summary,
      /2 new, 1 updated, 3 unchanged; 9 results in all/,
    );
    assert.deepEqual(
      {
        accepted: answer.data.accepted,
        updated: answer.data.updated,
        unchanged: answer.data.unchanged,
        total: answer.data.total,
      },
      { accepted: 2, updated: 1, unchanged: 3, total: 9 },
    );
    // A number is stated by the caller: the answer says that LBB did not score it, and a replaced number is named.
    assert.match(answer.data.note, /replaced an earlier number/);
    assert.match(answer.data.note, /LBB did not score/);
    assert.deepEqual(answer.next, {
      tool: "lbb_evals",
      action: "model_get",
      id: MODEL_ID,
    });
  } finally {
    await client.close();
  }
});

test("model_results without a replaced number tells the identity rule and the limit of a model", async () => {
  const { client } = await setup({ ...RECEIPT, updated: 0 });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_results", id: MODEL_ID, results: [RESULT] },
    });
    const answer = shown(payload(result));
    assert.match(answer.data.note, /The same result again changes nothing/);
    assert.match(answer.data.note, /at most 500/);
  } finally {
    await client.close();
  }
});

test("model_results refuses what the route would refuse before it sends anything", async () => {
  const { client, calls } = await setup(RECEIPT);
  try {
    const bad = [
      // No id.
      { action: "model_results", results: [RESULT] },
      // No results, and too many.
      { action: "model_results", id: MODEL_ID },
      { action: "model_results", id: MODEL_ID, results: [] },
      {
        action: "model_results",
        id: MODEL_ID,
        results: Array.from({ length: 201 }, () => RESULT),
      },
      // A test that names nothing.
      {
        action: "model_results",
        id: MODEL_ID,
        results: [{ ...RESULT, test: { reference: "v2b" } }],
      },
      // An interval with low above high.
      {
        action: "model_results",
        id: MODEL_ID,
        results: [{ ...RESULT, ci: [0.9, 0.1] }],
      },
      // A field the route does not know.
      {
        action: "model_results",
        id: MODEL_ID,
        results: [{ ...RESULT, p_value: 0.01 }],
      },
      // A source file that is not a SHA-256.
      {
        action: "model_results",
        id: MODEL_ID,
        results: [{ ...RESULT, source: { file: "notes.md" } }],
      },
    ];
    for (const args of bad) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, JSON.stringify(args).slice(0, 120));
    }
    assert.deepEqual(calls, []);
  } finally {
    await client.close();
  }
});

test("a test named by a described dataset and a result against another model go to the route as stated", async () => {
  const { client, last } = await setup(RECEIPT);
  try {
    const stated = {
      test: {
        described: { name: "heldout", version: "v1", rows: 160 },
        gold: { dims: 12 },
      },
      scorer: { name: "metrics.py" },
      label: "dims",
      value: 0.7,
      vs: { model: "baseline", delta: 0.05, ci: [0.01, 0.09] },
      source: { file: "a".repeat(64), location: "table 2" },
      n_unit: "image",
      notes: "from the report",
    };
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_results", id: MODEL_ID, results: [stated] },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.deepEqual(last().body, { results: [stated] });
  } finally {
    await client.close();
  }
});

test("models_import is a dry run that writes nothing, and it says what to run to write", async () => {
  const { client, last } = await setup(REPORT);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "models_import",
        dry_run: true,
        import_datasets: [
          { name: "pool", version: "2026-11", rows: 1000, digest: "sha256:ab" },
        ],
        import_models: [
          {
            name: "m-1",
            status: "done",
            base: { name: "base-8b" },
            datasets: [
              { id: "ds_1", role: "train", rows: 100 },
              { described: { name: "pool", version: "2026-11" }, role: "val" },
            ],
            unknown: ["seed"],
            field_sources: { base: "ABLATIONS.md" },
          },
        ],
        import_results: [{ model: "m-1", result: RESULT }],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/import");
    // The route names a dataset of a model by `dataset`; the tool's word is `id`.
    assert.deepEqual(last().body, {
      dry_run: true,
      datasets: [
        { name: "pool", version: "2026-11", rows: 1000, digest: "sha256:ab" },
      ],
      models: [
        {
          name: "m-1",
          status: "done",
          base: { name: "base-8b" },
          datasets: [
            { dataset: "ds_1", role: "train", rows: 100 },
            { described: { name: "pool", version: "2026-11" }, role: "val" },
          ],
          unknown: ["seed"],
          field_sources: { base: "ABLATIONS.md" },
        },
      ],
      results: [{ model: "m-1", result: RESULT }],
    });
    const answer = shown(payload(result));
    assert.match(
      answer.summary,
      /dry run: 2 datasets, 2 models, 7 results; no issues, nothing was written/,
    );
    assert.equal(answer.data.dry_run, true);
    assert.equal(answer.data.applied, false);
    assert.deepEqual(answer.data.datasets, {
      create: 1,
      exists: 1,
      conflict: 0,
    });
    assert.deepEqual(answer.data.models, {
      create: 1,
      exists: 0,
      conflict: 1,
    });
    assert.deepEqual(answer.data.results, {
      create: 2,
      update: 1,
      unchanged: 4,
    });
    // Only a field that is unknown or in conflict is shown, the worst first.
    assert.deepEqual(Object.keys(answer.data.fields), ["base", "seed"]);
    assert.match(answer.data.note, /dry_run=false to write them/);
    assert.deepEqual(answer.next, { action: "models_import", dry_run: false });
  } finally {
    await client.close();
  }
});

test("models_import with an issue says that nothing is written until the item is fixed", async () => {
  const { client } = await setup({
    ...REPORT,
    dry_run: false,
    issues: [ISSUE],
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "models_import",
        dry_run: false,
        import_models: [{ name: "m-2" }],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const answer = shown(payload(result));
    assert.match(
      answer.summary,
      /import not applied: .*1 issues, nothing was written/,
    );
    assert.deepEqual(answer.data.issues, [ISSUE]);
    assert.match(answer.data.note, /writes nothing while an item is refused/);
    assert.deepEqual(answer.next, { action: "models_import", dry_run: true });
  } finally {
    await client.close();
  }
});

test("models_import that wrote says so, and points at the models", async () => {
  const { client } = await setup({
    ...REPORT,
    dry_run: false,
    applied: true,
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "models_import",
        dry_run: false,
        import_models: [{ name: "m-1" }],
      },
    });
    const answer = shown(payload(result));
    assert.match(
      answer.summary,
      /import applied: 2 datasets, 2 models, 7 results written/,
    );
    assert.equal(answer.data.applied, true);
    assert.match(answer.data.note, /A call sent again changes nothing/);
    assert.deepEqual(answer.next, { tool: "lbb_evals", action: "run_models" });
  } finally {
    await client.close();
  }
});

test("models_import keeps the answer inside its budget and counts the issues it cut", () => {
  const issues = Array.from({ length: 40 }, (_, index) => ({
    ...ISSUE,
    item: `models[${index}]`,
    name: `model-${index}`,
    message: "x".repeat(400),
  }));
  const result = importAnswer({
    ...REPORT,
    issues,
    issues_more: 12,
  } as never);
  const text = (result.content as { text: string }[])[0].text;
  const body = JSON.parse(text) as Shown;
  assert.ok(body.data.issues.length >= 1);
  assert.ok(body.data.issues.length < 40, "the issues are cut");
  assert.equal(
    body.data.issues.length + body.data.issues_more,
    52,
    "every issue is shown or counted",
  );
  // A cut issue keeps its code, so the agent can act on it.
  assert.equal(body.data.issues[0].code, "model_source_conflict");
  assert.ok(body.data.issues[0].message.length <= 100);
});

test("models_import needs dry_run stated and something to import, and sends nothing without them", async () => {
  const { client, calls } = await setup(REPORT);
  try {
    for (const args of [
      { action: "models_import", import_models: [{ name: "m-1" }] },
      { action: "models_import", dry_run: true },
      { action: "models_import", dry_run: true, import_models: [] },
      // A dataset names an id or described, not both and not neither.
      {
        action: "models_import",
        dry_run: true,
        import_models: [
          {
            name: "m-1",
            datasets: [
              {
                id: "ds_1",
                described: { name: "pool", version: "1" },
                role: "train",
              },
            ],
          },
        ],
      },
      {
        action: "models_import",
        dry_run: true,
        import_models: [{ name: "m-1", datasets: [{ role: "train" }] }],
      },
      // The limits of the route.
      {
        action: "models_import",
        dry_run: true,
        import_models: Array.from({ length: 101 }, (_, index) => ({
          name: `m-${index}`,
        })),
      },
      {
        action: "models_import",
        dry_run: true,
        import_datasets: Array.from({ length: 201 }, (_, index) => ({
          name: `d-${index}`,
          version: "1",
        })),
      },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, JSON.stringify(args).slice(0, 100));
    }
    assert.deepEqual(calls, []);
  } finally {
    await client.close();
  }
});

test("a refused import keeps its code and says that nothing was written", async () => {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return {
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "described_dataset_not_trainable",
            message: "A described dataset cannot be trained on.",
          },
        }),
    };
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "models_import",
        dry_run: false,
        import_models: [{ name: "m-1" }],
      },
    });
    assert.equal(result.isError, true);
    const error = errorOf(result as never);
    assert.equal(error.code, "described_dataset_not_trainable");
    assert.equal(error.status, 400);
    assert.match(error.message, /writes nothing when an item is refused/);
    assert.match(error.message, /dry_run=true lists every issue/);
  } finally {
    await client.close();
  }
});

test("model_start names data outside LBB with described, and a training never takes it", async () => {
  const { client, calls, last } = await setup({
    id: MODEL_ID,
    object: "eval_model",
    name: "ext-a",
    source: "external",
    status: "running",
    factor_digest: "fd-1",
  });
  try {
    const started = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_start",
        name: "ext-a",
        datasets: [
          {
            described: { name: "pool", version: "2026-11", url: "s3://pool" },
            role: "train",
            rows: 900,
          },
        ],
      },
    });
    assert.notEqual(started.isError, true, JSON.stringify(started));
    assert.deepEqual((last().body as { datasets: unknown }).datasets, [
      {
        described: { name: "pool", version: "2026-11", url: "s3://pool" },
        role: "train",
        rows: 900,
      },
    ]);
    const before = calls.length;
    for (const action of ["model_estimate", "model_train"]) {
      const refused = await client.callTool({
        name: action === "model_estimate" ? "lbb_evals" : "lbb_evals_manage",
        arguments: {
          action,
          recipe: "train-a",
          gpu: "gpu-a",
          region: "EU-RO-1",
          datasets: [
            {
              described: { name: "pool", version: "2026-11" },
              role: "train",
            },
          ],
        },
      });
      assert.equal(refused.isError, true, action);
    }
    assert.equal(calls.length, before, "a training sends nothing for it");
  } finally {
    await client.close();
  }
});

/** A model with reported results, as the server answers it. */
function withReported(source: "external" | "trained", count: number) {
  return {
    id: MODEL_ID,
    object: "eval_model",
    name: "m-1",
    source,
    task: source === "external" ? "external" : "detect",
    status: "done",
    recipe: source === "external" ? "" : "train-a",
    base: { kind: source === "external" ? "external" : "recipe" },
    datasets: [],
    params: {},
    figures: {},
    outputs: {},
    created: "2026-12-12T09:00:00Z",
    reported_results: Array.from({ length: count }, (_, index) => ({
      kind: "reported",
      label: index % 2 ? "dims" : "all",
      value: 0.5 + index / 100,
      ci: [0.4, 0.6],
      reported_at: "2026-12-12T09:30:00Z",
      scorer: { name: "metrics.py", version: "v1" },
      test:
        index % 3
          ? { described: { name: "heldout", version: "v1" }, reference: "v2b" }
          : { name: "clean-set-160" },
      test_settings: { zoom: "2" },
    })),
  };
}

test("model_get lists the reported results of a model, kept apart from what LBB scored, for a model that ran outside LBB and one it trained", async () => {
  for (const source of ["external", "trained"] as const) {
    const { client } = await setup(withReported(source, 4));
    try {
      const result = await client.callTool({
        name: "lbb_evals",
        arguments: { action: "model_get", id: MODEL_ID },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      const { reported_results: reported } = shown(payload(result)).data;
      assert.equal(reported.kind, "reported", source);
      assert.equal(reported.count, 4, source);
      assert.equal(reported.results.length, 4, source);
      assert.equal(reported.more, undefined, source);
      assert.deepEqual(reported.results[0], {
        test: "clean-set-160",
        scorer: "metrics.py",
        label: "all",
        value: 0.5,
        ci: [0.4, 0.6],
        settings: "zoom=2",
      });
      // A test named by a described dataset shows that name and its version.
      assert.match(reported.results[1].test, /heldout/, source);
      assert.equal(reported.results[1].reference, "v2b", source);
    } finally {
      await client.close();
    }
  }
});

test("model_get cuts a long list of reported results to the budget and counts the rest", async () => {
  const { client } = await setup(withReported("external", 300));
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_get", id: MODEL_ID },
    });
    const { reported_results: reported } = shown(payload(result)).data;
    assert.equal(reported.count, 300);
    assert.ok(reported.results.length < 300, "the list is cut");
    assert.ok(reported.results.length >= 1);
    assert.equal(reported.results.length + reported.more, 300);
  } finally {
    await client.close();
  }
});

test("a model without reported results shows no empty list", async () => {
  for (const source of ["external", "trained"] as const) {
    const { client } = await setup(withReported(source, 0));
    try {
      const result = await client.callTool({
        name: "lbb_evals",
        arguments: { action: "model_get", id: MODEL_ID },
      });
      assert.equal(
        shown(payload(result)).data.reported_results,
        undefined,
        source,
      );
    } finally {
      await client.close();
    }
  }
});

test("a client older than the two calls gives one plain error and sends nothing", async () => {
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
  Object.defineProperty(lbb.evals, "reportModelResults", { value: undefined });
  Object.defineProperty(lbb.evals, "importModels", { value: undefined });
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
      { action: "model_results", id: MODEL_ID, results: [RESULT] },
      {
        action: "models_import",
        dry_run: true,
        import_models: [{ name: "m-1" }],
      },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, args.action);
      const error = errorOf(result as never);
      assert.equal(error.code, "client_too_old", args.action);
      assert.equal(error.message, RESULTS_CLIENT_TOO_OLD_TEXT, args.action);
    }
    assert.deepEqual(calls, []);
  } finally {
    await client.close();
  }
});
