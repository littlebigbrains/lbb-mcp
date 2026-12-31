import { test } from "node:test";
import assert from "node:assert/strict";
import {
  durationText,
  estimateFigures,
  logsPage,
  moneyText,
  perHourText,
  runCost,
  runnableOf,
} from "./eval-run-figures.js";
import { HARD_OUTPUT_CHARS } from "./tool-contracts.js";
import { connect, ok, payload, sent, type Call } from "./test-support.js";

const MODEL_ID = "mdl_0123456789abcdef01234567";
const USD = (amount: number) => ({ amount, currency: "usd" as const });

const QUOTE = {
  eur_per_hour: 0.7134,
  per_hour: USD(0.7134),
  locked_until: "2026-12-12T10:05:00Z",
};

/** A trained model as the server answers it. */
const MODEL = {
  id: MODEL_ID,
  object: "eval_model",
  name: "d4c-s1",
  source: "trained",
  task: "detect",
  status: "starting",
  run: {
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    quote: QUOTE,
    max_eur: 10,
    max_cost: USD(10),
    max_minutes: 120,
    reserved_eur: 10,
    reserved: USD(10),
    attempts: 1,
  },
  recipe: "train-a",
  base: { kind: "recipe" },
  datasets: [{ id: "ds_1", role: "train", items: 4 }],
  params: {},
  figures: {},
  outputs: {},
  created: "2026-12-12T09:00:00Z",
};

const ESTIMATE = {
  seconds: 860,
  quote: QUOTE,
  max_eur: 10,
  max_cost: USD(10),
};

const DATASETS = [
  { id: "ds_1", role: "train", weight: 2 },
  { id: "ds_2", role: "val" },
];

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
  console?: string;
  // The fields of a model, a page and an estimate; each test reads the ones it needs.
  data: Record<string, any>;
}

const shown = (result: Awaited<ReturnType<typeof payload>>) =>
  result as unknown as Shown;

test("money is shown with its currency, and an amount without one says so", () => {
  assert.equal(moneyText(USD(10), 10), "10.00 USD");
  assert.equal(moneyText({ amount: 1.5, currency: "eur" }, 1.5), "1.50 EUR");
  // The twin wins over the old field.
  assert.equal(moneyText(USD(7.25), 9), "7.25 USD");
  // The old field alone is an amount of the account's currency, which the server did not name.
  assert.equal(
    moneyText(undefined, 1.43),
    "1.43 (currency of the account's prepaid balance; the server did not name it)",
  );
  assert.equal(
    moneyText(null, 0),
    "0.00 (currency of the account's prepaid balance; the server did not name it)",
  );
  assert.equal(moneyText(null, null), undefined);
  assert.equal(moneyText(undefined, undefined), undefined);
  // A price an hour keeps up to four decimals and at least two.
  assert.equal(
    perHourText({ amount: 0.7134, currency: "eur" }, 0.7134),
    "0.7134 EUR per hour",
  );
  assert.equal(
    perHourText({ amount: 1.5, currency: "usd" }, 1.5),
    "1.50 USD per hour",
  );
  assert.equal(
    perHourText({ amount: 0.71, currency: "usd" }, 0.71),
    "0.71 USD per hour",
  );
  assert.equal(perHourText(undefined, undefined), undefined);
  assert.match(perHourText(undefined, 2) ?? "", /^2\.00 \(currency of/);
  // A currency a newer server adds is shown as it came.
  assert.equal(
    moneyText({ amount: 3, currency: "gbp" } as never, 3),
    "3.00 GBP",
  );
});

test("a duration is said in hours, minutes and seconds with the seconds kept", () => {
  assert.equal(durationText(0), "about 0 s");
  assert.equal(durationText(45), "about 45 s");
  assert.equal(durationText(60), "about 1 min (60 s)");
  assert.equal(durationText(192), "about 3 min 12 s (192 s)");
  assert.equal(durationText(860), "about 14 min 20 s (860 s)");
  assert.equal(durationText(3600), "about 1 h (3600 s)");
  assert.equal(durationText(3900), "about 1 h 5 min (3900 s)");
  // Seconds do not show next to hours.
  assert.equal(durationText(3725), "about 1 h 2 min (3725 s)");
  assert.equal(durationText(-4), "about 0 s");
});

test("the cost of a run reads the twins and falls back to the old fields", () => {
  assert.deepEqual(
    runCost({
      quote: QUOTE,
      max_eur: 10,
      max_cost: USD(10),
      reserved_eur: 10,
      reserved: USD(10),
      charged_eur: 3.2,
      charged: USD(3.2),
      gpu_seconds: 860,
    }),
    {
      price_per_hour: "0.7134 USD per hour",
      max_cost: "10.00 USD",
      reserved: "10.00 USD",
      charged: "3.20 USD",
      gpu_time: "about 14 min 20 s (860 s)",
    },
  );
  // An older server: no twin, and a run that has not ended has no charge.
  const old = runCost({
    quote: { eur_per_hour: 0.7134 },
    max_eur: 10,
    reserved_eur: 10,
    charged_eur: null,
    gpu_seconds: null,
  });
  assert.match(old.price_per_hour ?? "", /^0\.7134 \(currency of the account/);
  assert.match(old.max_cost ?? "", /^10\.00 \(currency of the account/);
  assert.equal(old.charged, undefined);
  assert.equal(old.gpu_time, undefined);
  assert.deepEqual(runCost(undefined), {});
  // A charge of zero is a charge.
  assert.equal(runCost({ charged: USD(0) } as never).charged, "0.00 USD");
});

test("the figures of an estimate are the ones to show the user", () => {
  assert.deepEqual(estimateFigures(ESTIMATE), {
    duration: "about 14 min 20 s (860 s)",
    price_per_hour: "0.7134 USD per hour",
    max_cost: "10.00 USD",
    quote_locked_until: "2026-12-12T10:05:00Z",
  });
  const old = estimateFigures({
    seconds: 192,
    quote: { eur_per_hour: 0.7134, locked_until: "2026-12-12T10:05:00Z" },
    max_eur: 1.43,
  });
  assert.match(old.max_cost ?? "", /^1\.43 \(currency of the account/);
});

test("only a trained model whose run is done is runnable", () => {
  const trained = (status: string) =>
    runnableOf({ id: MODEL_ID, task: "detect", source: "trained", status });
  assert.deepEqual(trained("done"), { runnable: true });
  for (const status of [
    "queued",
    "starting",
    "running",
    "resuming",
    "uploading",
  ])
    assert.match(
      trained(status).not_runnable_because ?? "",
      new RegExp(`is ${status}`),
      status,
    );
  for (const status of ["failed", "cancelled"]) {
    const verdict = trained(status);
    assert.equal(verdict.runnable, false, status);
    assert.match(verdict.not_runnable_because ?? "", /made no weights/);
    assert.match(verdict.not_runnable_because ?? "", /model_continue/);
  }
  // A status a newer server adds is not known to be a finished model.
  assert.equal(trained("paused").runnable, false);
  // A trained model with no status at all is not runnable either.
  assert.equal(
    runnableOf({ id: MODEL_ID, task: "detect", source: "trained" }).runnable,
    false,
  );
  // A model of the catalog runs, and a recipe trains.
  assert.deepEqual(runnableOf({ id: "detector-a", task: "detect" }), {
    runnable: true,
  });
  const recipe = runnableOf({ id: "train-a", task: "train" });
  assert.equal(recipe.runnable, false);
  assert.match(recipe.not_runnable_because ?? "", /model_estimate/);
});

function assertHostedTrainingDisclosure(text: string) {
  assert.match(
    text,
    /authorized request to start or continue hosted GPU training/,
  );
  assert.match(
    text,
    /process selected training and validation data and any checkpoints on RunPod in the selected region/,
  );
  assert.match(text, /may resume in another allowed region/);
  assert.match(text, /does not grant data rights or activate the model/);
}

test("lbb_evals model_estimate is a free quote: it sends the recipe, the datasets, the GPU and the params, and no limits", async () => {
  const { client, calls, last } = await setup(ESTIMATE);
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "model_estimate",
        recipe: "train-a",
        datasets: DATASETS,
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
        params: { epochs: "20" },
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/estimate");
    assert.deepEqual(last().body, {
      recipe: "train-a",
      datasets: DATASETS,
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      params: { epochs: "20" },
    });
    // An estimate is not a write: it carries no idempotency key.
    assert.equal(last().key, undefined);
    const answer = shown(payload(result));
    // The server's fields stay.
    assert.equal(answer.data.seconds, 860);
    assert.equal(answer.data.max_eur, 10);
    assert.deepEqual(answer.data.max_cost, USD(10));
    // The figures to show, with the currency, and the lock of the price.
    const { processing, ...figures } = answer.data.show_the_user;
    assertHostedTrainingDisclosure(processing);
    assert.deepEqual(figures, {
      region: "EU-RO-1",
      duration: "about 14 min 20 s (860 s)",
      price_per_hour: "0.7134 USD per hour",
      max_cost: "10.00 USD",
      quote_locked_until: "2026-12-12T10:05:00Z",
    });
    assert.match(
      answer.data.confirm,
      /Show the user the RunPod disclosure and the figures/,
    );
    assert.match(answer.data.confirm, /explicit confirmation of the cost/);
    assert.match(answer.data.confirm, /model_train or model_continue/);
    assert.match(answer.data.confirm, /spends the prepaid balance/);
    assert.equal(answer.data.ignored, undefined);
    assert.equal(answer.data.ignored_note, undefined);
    // At the compact detail a string is cut at 300 characters: nothing of the estimate is.
    assert.equal(
      (payload(result) as { truncated?: boolean }).truncated,
      undefined,
    );
    // No params: the field is not sent.
    await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "model_estimate",
        recipe: "train-a",
        datasets: DATASETS,
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
      },
    });
    assert.deepEqual(Object.keys(last().body as object).sort(), [
      "datasets",
      "gpu",
      "recipe",
      "region",
    ]);
    assert.equal(calls.length, 2);
  } finally {
    await client.close();
  }
});

test("examples training passes the frozen version as id for both splits, in the estimate and the run", async () => {
  const { client, last } = await setup((path: string) =>
    path.endsWith("/estimate") ? ESTIMATE : MODEL,
  );
  const version = "rel_0123456789abcdef01234567";
  const datasets = [
    { id: version, role: "train" },
    { id: version, role: "val" },
  ];
  const args = {
    recipe: "example-learner",
    datasets,
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
  };
  try {
    for (const [tool, action] of [
      ["lbb_evals", "model_estimate"],
      ["lbb_evals_manage", "model_train"],
    ]) {
      const result = await client.callTool({
        name: tool,
        arguments: {
          action,
          ...args,
          ...(action === "model_train" ? { name: "route-run" } : {}),
        },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert.deepEqual(
        (last().body as { datasets: unknown }).datasets,
        datasets,
      );
    }
  } finally {
    await client.close();
  }
});

test("model_estimate names the fields it does not send, and shows an amount without a currency as one", async () => {
  const { client, last } = await setup({
    seconds: 192,
    quote: { eur_per_hour: 0.7134, locked_until: "2026-12-12T10:05:00Z" },
    max_eur: 1.43,
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "model_estimate",
        recipe: "train-a",
        datasets: DATASETS,
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
        max_eur: 5,
        max_minutes: 30,
        evaluate: [{ dataset: "ds_eval" }],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    // The route takes none of them: the body is the five fields of an estimate.
    assert.deepEqual(Object.keys(last().body as object).sort(), [
      "datasets",
      "gpu",
      "recipe",
      "region",
    ]);
    const answer = shown(payload(result));
    assert.deepEqual(answer.data.ignored, [
      "evaluate",
      "max_eur",
      "max_minutes",
    ]);
    assert.match(
      answer.data.ignored_note,
      /not part of an estimate and was not sent/,
    );
    assert.match(answer.data.ignored_note, /default limits/);
    assert.match(
      answer.data.show_the_user.max_cost,
      /^1\.43 \(currency of the account's prepaid balance/,
    );
    assert.match(answer.data.show_the_user.price_per_hour, /^0\.7134 \(/);
  } finally {
    await client.close();
  }
});

test("model_estimate refuses what the schema or the action needs, and sends nothing", async () => {
  const { client, calls } = await setup(ESTIMATE);
  try {
    const base = {
      action: "model_estimate",
      recipe: "train-a",
      datasets: DATASETS,
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
    };
    for (const args of [
      { ...base, recipe: undefined },
      { ...base, datasets: undefined },
      { ...base, datasets: [] },
      { ...base, gpu: undefined },
      { ...base, region: undefined },
      // The schema: a role is train or val, a weight is above 0, a dataset has its own fields only.
      { ...base, datasets: [{ id: "ds_1", role: "test" }] },
      { ...base, datasets: [{ id: "ds_1", role: "train", weight: 0 }] },
      { ...base, datasets: [{ id: "ds_1", role: "train", extra: 1 }] },
      { ...base, params: { epochs: 20 } },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals",
        arguments: args,
      });
      assert.equal(result.isError, true, JSON.stringify(args));
    }
    // It reads, so the write tool does not have it.
    const wrong = await client.callTool({
      name: "lbb_evals_manage",
      arguments: base,
    });
    assert.equal(wrong.isError, true);
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("lbb_evals_manage model_train sends the run with its limits, the params and the evaluations, and keeps the caller's key", async () => {
  const { client, last } = await setup({ ...MODEL, status: "queued" });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_train",
        name: "d4c-s1",
        recipe: "train-a",
        datasets: DATASETS,
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
        params: { epochs: "20" },
        evaluate: [
          { dataset: "ds_eval" },
          { dataset: "ds_eval2", experiment: "exp_1" },
        ],
        max_eur: 5,
        max_minutes: 60,
        idempotency_key: "train-d4c-s1-1",
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models");
    assert.deepEqual(last().body, {
      name: "d4c-s1",
      recipe: "train-a",
      datasets: DATASETS,
      params: { epochs: "20" },
      evaluate: [
        { dataset: "ds_eval" },
        { dataset: "ds_eval2", experiment: "exp_1" },
      ],
      run: {
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
        max_eur: 5,
        max_minutes: 60,
      },
    });
    assert.equal(last().key, "train-d4c-s1-1");
    const answer = shown(payload(result));
    // The server's model, and what an agent needs on top of it.
    assert.equal(answer.data.id, MODEL_ID);
    assert.equal(answer.data.status, "queued");
    assert.equal(answer.data.runnable, false);
    assert.match(answer.data.not_runnable_because, /has no weights yet/);
    assert.deepEqual(answer.data.cost, {
      price_per_hour: "0.7134 USD per hour",
      max_cost: "10.00 USD",
      reserved: "10.00 USD",
    });
    assert.match(answer.data.outcome, /holds money from the prepaid balance/);
    assert.match(answer.data.note, /Poll model_get/);
  } finally {
    await client.close();
  }
});

test("model_train with only what it needs sends no limits and the client makes the key", async () => {
  const { client, last } = await setup(MODEL);
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_train",
        name: "d4c-s1",
        recipe: "train-a",
        datasets: [{ id: "ds_1", role: "train" }],
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.deepEqual(last().body, {
      name: "d4c-s1",
      recipe: "train-a",
      datasets: [{ id: "ds_1", role: "train" }],
      run: { gpu: "fake-gpu-24", region: "EU-RO-1" },
    });
    assert.match(last().key ?? "", /^evals\.train-model:/);
  } finally {
    await client.close();
  }
});

test("model_train refuses what the schema or the action needs, and sends nothing", async () => {
  const { client, calls } = await setup(MODEL);
  try {
    const base = {
      action: "model_train",
      name: "d4c-s1",
      recipe: "train-a",
      datasets: DATASETS,
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
    };
    for (const args of [
      { ...base, name: undefined },
      { ...base, recipe: undefined },
      { ...base, datasets: undefined },
      { ...base, gpu: undefined },
      { ...base, region: undefined },
      { ...base, max_eur: 0 },
      { ...base, max_eur: 1001 },
      { ...base, max_minutes: 0 },
      { ...base, max_minutes: 721 },
      { ...base, max_minutes: 1.5 },
      { ...base, idempotency_key: "" },
      { ...base, evaluate: [] },
      { ...base, evaluate: [{ experiment: "exp_1" }] },
      { ...base, evaluate: [{ dataset: "ds_e", extra: true }] },
    ]) {
      const result = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, JSON.stringify(args));
    }
    // The estimate is a read: the write tool has no estimate, and the read tool has no train.
    const read = await client.callTool({
      name: "lbb_evals",
      arguments: base,
    });
    assert.equal(read.isError, true);
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("lbb_evals_manage says that training spends the prepaid balance and asks for the estimate and a yes first", async () => {
  const { client } = await setup(MODEL);
  try {
    const { tools } = await client.listTools();
    const manage = tools.find((tool) => tool.name === "lbb_evals_manage");
    const read = tools.find((tool) => tool.name === "lbb_evals");
    const text = manage?.description ?? "";
    const training =
      text.split("Training (model_train and model_continue): ")[1] ?? "";
    assertHostedTrainingDisclosure(training);
    assert.match(
      training,
      /Show the user this disclosure with the cost estimate/,
    );
    assert.match(text, /model_train \(name, recipe, datasets/);
    assert.match(text, /SPENDS PREPAID BALANCE/);
    assert.match(
      text,
      /Call model_estimate \(lbb_evals\) first, show the user the price an hour, the duration and max_cost, and call model_train only after the user explicitly confirmed/,
    );
    // A continue spends in the same way, and takes what the route takes.
    assert.match(text, /model_continue \(id = mdl_…/);
    assert.match(
      text,
      /call model_continue only after the user explicitly confirmed/,
    );
    assert.match(text, /model_cancel \(id = mdl_…\)/);
    // The box run says it too, as before.
    assert.match(text, /SPENDS THE CUSTOMER'S PREPAID BALANCE/);
    // The estimate and the reads are in the read tool, and the writes only in the write tool.
    const actions = (tool: typeof manage) =>
      (
        tool?.inputSchema as {
          properties: Record<string, { enum?: string[] }>;
        }
      ).properties.action?.enum ?? [];
    assert.ok(actions(read).includes("model_estimate"));
    for (const action of ["model_train", "model_cancel", "model_continue"]) {
      assert.ok(actions(manage).includes(action), action);
      assert.ok(!actions(read).includes(action), action);
    }
    assert.ok(!actions(manage).includes("model_estimate"));
    assert.match(read?.description ?? "", /model_estimate \(recipe, datasets/);
    assert.match(
      read?.description ?? "",
      /get their explicit confirmation before anyone calls lbb_evals_manage model_train/,
    );
    assert.equal(read?.annotations?.readOnlyHint, true);
  } finally {
    await client.close();
  }
});

test("lbb_evals_manage model_cancel stops a training run and reads the model back", async () => {
  const { client, calls, last } = await setup({
    ...MODEL,
    status: "cancelled",
    run: { ...MODEL.run, charged_eur: 0.2, charged: USD(0.2), gpu_seconds: 61 },
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_cancel", id: MODEL_ID },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/cancel");
    assert.equal(last().query.id, MODEL_ID);
    assert.equal(last().body, undefined);
    assert.match(last().key ?? "", /^evals\.cancel-model:/);
    const answer = shown(payload(result));
    assert.equal(answer.data.status, "cancelled");
    assert.equal(answer.data.runnable, false);
    assert.equal(answer.data.cost.charged, "0.20 USD");
    assert.equal(answer.data.cost.gpu_time, "about 1 min 1 s (61 s)");
    assert.match(answer.data.outcome, /pods are terminated/);
    assert.match(answer.data.note, /model_continue/);
    // The caller's key goes on.
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_cancel",
        id: MODEL_ID,
        idempotency_key: "stop-1",
      },
    });
    assert.equal(last().key, "stop-1");
    // An id that is no model's is refused before a call.
    const before = calls.length;
    for (const args of [
      { action: "model_cancel" },
      { action: "model_cancel", id: "exp_1791967648726a1b2c3d4e5f6" },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args));
    }
    assert.equal(calls.length, before);
  } finally {
    await client.close();
  }
});

test("lbb_evals_manage model_continue names the new model, and the GPU and limits only when they change", async () => {
  const { client, calls, last } = await setup({ ...MODEL, name: "d4c-s2" });
  try {
    const kept = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "model_continue", id: MODEL_ID, name: "d4c-s2" },
    });
    assert.notEqual(kept.isError, true, JSON.stringify(kept));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/models/continue");
    assert.equal(last().query.id, MODEL_ID);
    // No run: the new run goes on the GPU, region and limits of the old one.
    assert.deepEqual(last().body, { name: "d4c-s2" });
    assert.match(last().key ?? "", /^evals\.continue-model:/);
    const answer = shown(payload(kept));
    assert.match(answer.data.outcome, /holds money from the prepaid balance/);
    assert.match(answer.data.outcome, new RegExp(`checkpoint of ${MODEL_ID}`));
    assert.equal(answer.data.cost.max_cost, "10.00 USD");
    const moved = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_continue",
        id: MODEL_ID,
        name: "d4c-s2",
        gpu: "fake-gpu-48",
        region: "EU-DE-1",
        max_eur: 20,
        max_minutes: 90,
        idempotency_key: "continue-1",
      },
    });
    assert.notEqual(moved.isError, true, JSON.stringify(moved));
    assert.deepEqual(last().body, {
      name: "d4c-s2",
      run: {
        gpu: "fake-gpu-48",
        region: "EU-DE-1",
        max_eur: 20,
        max_minutes: 90,
      },
    });
    assert.equal(last().key, "continue-1");
    // The GPU and the region come together.
    const gpuOnly = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "model_continue",
        id: MODEL_ID,
        name: "d4c-s2",
        gpu: "fake-gpu-48",
        region: "EU-DE-1",
      },
    });
    assert.notEqual(gpuOnly.isError, true);
    assert.deepEqual(last().body, {
      name: "d4c-s2",
      run: { gpu: "fake-gpu-48", region: "EU-DE-1" },
    });
    const before = calls.length;
    for (const args of [
      { action: "model_continue", name: "d4c-s2" },
      { action: "model_continue", id: MODEL_ID },
      { action: "model_continue", id: "exp_1", name: "d4c-s2" },
      { action: "model_continue", id: MODEL_ID, name: "d4c-s2", gpu: "g" },
      { action: "model_continue", id: MODEL_ID, name: "d4c-s2", region: "r" },
      { action: "model_continue", id: MODEL_ID, name: "d4c-s2", max_eur: 5 },
      {
        action: "model_continue",
        id: MODEL_ID,
        name: "d4c-s2",
        max_minutes: 30,
      },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args));
    }
    assert.equal(calls.length, before, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("model_continue takes no params, datasets or evaluate: the route keeps those of the model it continues", async () => {
  const { client, calls } = await setup(MODEL);
  try {
    for (const extra of [
      { params: { epochs: "30" } },
      { datasets: DATASETS },
      { evaluate: [{ dataset: "ds_eval" }] },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals_manage",
        arguments: {
          action: "model_continue",
          id: MODEL_ID,
          name: "d4c-s2",
          ...extra,
        },
      });
      assert.equal(refused.isError, true, JSON.stringify(extra));
      const error = (
        refused.structuredContent as {
          error: { code: string; message: string };
        }
      ).error;
      assert.equal(error.code, "model_continue_fixed");
      assert.match(error.message, /same datasets, recipe, base and params/);
      assert.match(error.message, /model_train/);
    }
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("lbb_evals model_get says whether a model is runnable, what its run costs, and what to do next", async () => {
  const ended = {
    ...MODEL,
    status: "failed",
    reason: "oom",
    run: {
      ...MODEL.run,
      charged_eur: 1.1,
      charged: USD(1.1),
      gpu_seconds: 900,
    },
  };
  for (const [model, runnable, pattern] of [
    [{ ...MODEL, status: "done" }, true, /trained and runnable/],
    [
      {
        ...MODEL,
        status: "done",
        figures: { stopped_early: "max_eur" },
      },
      true,
      /stopped at its limit \(max_eur\) and kept its weights/,
    ],
    [ended, false, /ended without weights/],
    [{ ...MODEL, status: "cancelled" }, false, /ended without weights/],
    [
      { ...MODEL, status: "running" },
      false,
      /not runnable until its status is done/,
    ],
    [
      { ...MODEL, status: "uploading" },
      false,
      /not runnable until its status is done/,
    ],
    [{ ...MODEL, status: "paused" }, false, /not known to be final/],
  ] as const) {
    const { client } = await setup(model);
    try {
      const result = await client.callTool({
        name: "lbb_evals",
        arguments: { action: "model_get", id: MODEL_ID },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      const answer = shown(payload(result));
      assert.equal(answer.data.runnable, runnable, model.status);
      assert.equal(
        answer.data.not_runnable_because === undefined,
        runnable,
        model.status,
      );
      assert.match(answer.data.note, pattern, model.status);
      // The server's fields stay, the twins with them.
      assert.equal(answer.data.status, model.status);
      assert.deepEqual(answer.data.run.max_cost, USD(10));
      assert.equal(answer.data.cost.max_cost, "10.00 USD");
      assert.equal(answer.data.cost.price_per_hour, "0.7134 USD per hour");
    } finally {
      await client.close();
    }
  }
  // A failed run shows what it charged.
  const { client } = await setup(ended);
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_get", id: MODEL_ID },
    });
    const answer = shown(payload(result));
    assert.equal(answer.data.reason, "oom");
    assert.equal(answer.data.cost.charged, "1.10 USD");
    assert.equal(answer.data.cost.gpu_time, "about 15 min (900 s)");
  } finally {
    await client.close();
  }
});

test("lbb_evals run_models marks a trained model that is not done as not runnable", async () => {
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
        id: "train-a",
        name: "Train A",
        task: "train",
        min_memory_gb: 24,
        contract: 2,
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
      {
        id: "mdl_aaaaaaaaaaaaaaaaaaaaaaaa",
        name: "d4c-bad",
        task: "detect",
        source: "trained",
        status: "failed",
        min_memory_gb: 8,
        contract: 1,
      },
    ],
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "run_models", detail: "standard" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const answer = shown(payload(result));
    const rows = answer.data.data as {
      id: string;
      runnable: boolean;
      not_runnable_because?: string;
    }[];
    assert.deepEqual(
      rows.map((row) => [row.id, row.runnable]),
      [
        ["detector-a", true],
        ["train-a", false],
        [MODEL_ID, true],
        ["mdl_aaaaaaaaaaaaaaaaaaaaaaaa", false],
      ],
    );
    assert.equal(rows[0]?.not_runnable_because, undefined);
    assert.match(rows[1]?.not_runnable_because ?? "", /recipe trains a model/);
    assert.equal(rows[2]?.not_runnable_because, undefined);
    assert.match(rows[3]?.not_runnable_because ?? "", /training run failed/);
    assert.match(answer.data.note, /runnable says/);
  } finally {
    await client.close();
  }
});

test("lbb_evals gpus and gpu_runs show the price and the cost as text with the currency", async () => {
  const gpu = {
    id: "gpu-24",
    name: "GPU 24",
    memory_gb: 24,
    price: { eur_per_hour: 0.7134, per_hour: USD(0.7134) },
    available: true,
    regions: [],
  };
  const old = {
    ...gpu,
    id: "gpu-old",
    price: { eur_per_hour: 1.5 },
  };
  const gpus = await setup({ object: "list", data: [gpu, old] });
  try {
    const result = await gpus.client.callTool({
      name: "lbb_evals",
      arguments: { action: "gpus" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const rows = shown(payload(result)).data.data as {
      price_text: string;
      price: { eur_per_hour: number; per_hour?: unknown };
    }[];
    assert.equal(rows[0]?.price_text, "0.7134 USD per hour");
    // The server's fields stay as they were.
    assert.equal(rows[0]?.price.eur_per_hour, 0.7134);
    assert.deepEqual(rows[0]?.price.per_hour, USD(0.7134));
    assert.match(rows[1]?.price_text ?? "", /^1\.50 \(currency of the account/);
  } finally {
    await gpus.client.close();
  }
  const runs = await setup({
    object: "list",
    data: [
      {
        task: "train",
        id: MODEL_ID,
        name: "d4c",
        graph_id: "drawings",
        status: "done",
        gpu: "gpu-24",
        region: "EU-RO-1",
        created: "2026-12-12T09:00:00Z",
        max_eur: 3,
        max_cost: USD(3),
        reserved_eur: 3,
        reserved: USD(3),
        charged_eur: 0.12,
        charged: USD(0.12),
        gpu_seconds: 300,
      },
      {
        task: "detect",
        id: "run_0123456789abcdef01234567",
        name: "rf-1",
        graph_id: "plans",
        status: "running",
        gpu: "gpu-24",
        region: "EU-RO-1",
        created: "2026-12-12T09:00:00Z",
        max_eur: 5,
        reserved_eur: 5,
      },
    ],
    has_more: false,
  });
  try {
    const result = await runs.client.callTool({
      name: "lbb_evals",
      arguments: { action: "gpu_runs" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const answer = shown(payload(result));
    const rows = answer.data.data as { cost: Record<string, string> }[];
    assert.deepEqual(rows[0]?.cost, {
      max_cost: "3.00 USD",
      reserved: "3.00 USD",
      charged: "0.12 USD",
      gpu_time: "about 5 min (300 s)",
    });
    assert.match(
      rows[1]?.cost.max_cost ?? "",
      /^5\.00 \(currency of the account/,
    );
    assert.equal(rows[1]?.cost.charged, undefined);
    assert.match(
      answer.data.money_note,
      /cost shows each row's figures as text/,
    );
  } finally {
    await runs.client.close();
  }
});

test("box_run_estimate shows the figures to show the user, and box_run_add keeps the params on the arm", async () => {
  const { client, last } = await setup((path: string) =>
    path === "/v1/evals/experiments/boxes/estimate"
      ? ESTIMATE
      : {
          id: "exp_1791967648726a1b2c3d4e5f6",
          object: "eval_experiment",
          kind: "boxes",
          created: "2026-12-12T10:00:00Z",
          name: "cvc",
          dataset: { id: "ds_1", name: "cvc", items: 15 },
          matching: { iou: 0.3, centre_scale: 1.5, confidence: 0.5 },
          arms: [
            {
              name: "rf-1",
              format: "coco_results",
              added: "2026-12-12T10:00:00Z",
              params: { imgsz: "1280" },
              status: "starting",
            },
          ],
        },
  );
  try {
    const run = { model: MODEL_ID, gpu: "fake-gpu-24", region: "EU-RO-1" };
    const estimate = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_run_estimate", dataset: "ds_1", run },
    });
    assert.notEqual(estimate.isError, true, JSON.stringify(estimate));
    assert.deepEqual(last().body, { dataset: "ds_1", ...run });
    const figures = shown(payload(estimate)).data.show_the_user;
    assert.equal(figures.processing, undefined);
    assert.equal(figures.max_cost, "10.00 USD");
    assert.equal(figures.price_per_hour, "0.7134 USD per hour");
    assert.equal(figures.duration, "about 14 min 20 s (860 s)");
    // The params sit on the arm beside run: the run's own fields are the model, the GPU, the region and the limits.
    const added = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_run_add",
        id: "exp_1791967648726a1b2c3d4e5f6",
        arm_name: "rf-1",
        run,
        params: { imgsz: "1280" },
      },
    });
    assert.notEqual(added.isError, true, JSON.stringify(added));
    assert.equal(last().path, "/v1/evals/experiments/boxes/arms");
    assert.deepEqual(last().body, {
      name: "rf-1",
      run,
      params: { imgsz: "1280" },
    });
    // Without params, the field is not sent.
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_run_add",
        id: "exp_1791967648726a1b2c3d4e5f6",
        arm_name: "rf-1",
        run,
      },
    });
    assert.deepEqual(last().body, { name: "rf-1", run });
  } finally {
    await client.close();
  }
});

/** One line of a log. */
function line(n: number, level: string, text: string) {
  return {
    at: `2026-12-12T09:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}Z`,
    level,
    source: "model",
    text,
  };
}

test("model_logs shows every line of a page of 116 lines, the last error line too, with the cursor whole", async () => {
  // The dogfood: a page of 116 lines read at the compact detail came back with its first 5 lines
  // and a cursor after the 116th, so the lines that say why the run failed were gone.
  const lines = Array.from({ length: 115 }, (_, n) =>
    line(n, "info", `step ${n} loss 0.${n}`),
  );
  lines.push(
    line(115, "error", "CUDA out of memory: tried to allocate 2.00 GiB"),
  );
  const { client, last } = await setup({
    object: "list",
    data: lines,
    has_more: false,
    next_cursor: "c1.116",
    status: "failed",
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_logs", id: MODEL_ID },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().path, "/v1/evals/models/logs");
    const answer = shown(payload(result));
    const shownLines = answer.data.data as {
      n: number;
      level: string;
      text: string;
    }[];
    assert.equal(shownLines.length, 116);
    assert.equal(shownLines.at(-1)?.level, "error");
    assert.equal(
      shownLines.at(-1)?.text,
      "CUDA out of memory: tried to allocate 2.00 GiB",
    );
    assert.deepEqual(
      shownLines.map((l) => l.n),
      Array.from({ length: 116 }, (_, n) => n),
    );
    assert.deepEqual(answer.data.lines, { in_page: 116, shown: 116 });
    // The cursor is the server's, whole, and the page says the run has ended.
    assert.equal(answer.data.next_cursor, "c1.116");
    assert.equal(answer.data.has_more, false);
    assert.equal(answer.data.final, true);
    assert.equal(answer.data.status, "failed");
    assert.match(answer.data.note, /ask again with it to follow the run/);
    assert.match(answer.data.note, /nothing more to read/);
    // Nothing was cut, so the answer is not marked truncated.
    assert.equal(
      (payload(result) as { truncated?: boolean }).truncated,
      undefined,
    );
    assert.match(answer.summary, /116 of 116/);
  } finally {
    await client.close();
  }
});

test("model_logs pages by cursor: the next page is asked with the next_cursor of the page before", async () => {
  const first = Array.from({ length: 200 }, (_, n) =>
    line(n, "info", `step ${n}`),
  );
  const pages: Record<string, unknown> = {
    "": {
      object: "list",
      data: first,
      has_more: true,
      next_cursor: "c0.200",
      status: "running",
    },
    "c0.200": {
      object: "list",
      data: [
        line(200, "warn", "loss is not finite"),
        line(201, "info", "step 201"),
      ],
      has_more: false,
      next_cursor: "c0.202",
      status: "running",
    },
    "c0.202": {
      object: "list",
      data: [],
      has_more: false,
      next_cursor: "c0.202",
      status: "done",
    },
  };
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return ok(pages[new URL(input).searchParams.get("cursor") ?? ""]);
  });
  try {
    const read = async (cursor?: string) =>
      shown(
        payload(
          await client.callTool({
            name: "lbb_evals",
            arguments: { action: "model_logs", id: MODEL_ID, cursor },
          }),
        ),
      ).data;
    const one = await read();
    assert.equal(one.data.length, 200);
    assert.equal(one.has_more, true);
    assert.equal(one.next_cursor, "c0.200");
    assert.equal(one.final, false);
    assert.equal(sent(calls.at(-1)!).query.cursor, undefined);
    const two = await read(one.next_cursor);
    assert.equal(sent(calls.at(-1)!).query.cursor, "c0.200");
    assert.deepEqual(
      two.data.map((l: { level: string }) => l.level),
      ["warn", "info"],
    );
    assert.equal(two.has_more, false);
    assert.equal(two.final, false);
    // The last page has a cursor too: a follower asks again, and the run is done.
    const three = await read(two.next_cursor);
    assert.equal(sent(calls.at(-1)!).query.cursor, "c0.202");
    assert.deepEqual(three.data, []);
    assert.equal(three.next_cursor, "c0.202");
    assert.equal(three.final, true);
    assert.equal(three.has_more, false);
  } finally {
    await client.close();
  }
});

test("a log page over the output budget keeps every warn and error line, the first and the last lines, and says what it left out", async () => {
  const text = "x".repeat(2_000);
  const lines = Array.from({ length: 200 }, (_, n) =>
    line(n, "info", `${n} ${text}`),
  );
  lines[60] = line(60, "warn", "slow data loader");
  lines[130] = line(130, "error", "step 130 failed: retrying");
  lines[199] = line(
    199,
    "error",
    "CUDA out of memory: tried to allocate 2.00 GiB",
  );
  const { client } = await setup({
    object: "list",
    data: lines,
    has_more: true,
    next_cursor: "c3.12",
    status: "failed",
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_logs", id: MODEL_ID, detail: "full" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const content = (result.content as { text: string }[])[0]!.text;
    assert.ok(
      content.length <= HARD_OUTPUT_CHARS,
      `the answer is ${content.length} characters`,
    );
    const answer = shown(payload(result));
    const kept = answer.data.data as { n: number; level: string }[];
    assert.ok(kept.length < 200 && kept.length > 20, `${kept.length} lines`);
    const positions = kept.map((l) => l.n);
    // The warn and the errors, and the head and the tail of the page.
    for (const n of [0, 1, 60, 130, 198, 199])
      assert.ok(positions.includes(n), `line ${n}`);
    assert.equal(kept.at(-1)?.level, "error");
    // What was left out is named, and a left-out line is an info line from the middle.
    const omitted = answer.data.lines.omitted as { from: number; to: number }[];
    assert.ok(omitted.length >= 1);
    for (const range of omitted)
      for (let n = range.from; n <= range.to; n += 1) {
        assert.ok(!positions.includes(n), `line ${n} is shown and omitted`);
        assert.equal(lines[n]?.level, "info", `line ${n}`);
      }
    assert.equal(answer.data.lines.in_page, 200);
    assert.equal(answer.data.lines.shown, kept.length);
    assert.equal(
      kept.length + omitted.reduce((sum, r) => sum + (r.to - r.from + 1), 0),
      200,
    );
    assert.match(answer.data.note, /were left out to fit the output/);
    assert.match(answer.data.note, /Every warn and error line is shown/);
    // The cursor is still the server's: it follows the last line of the page.
    assert.equal(answer.data.next_cursor, "c3.12");
    assert.equal(answer.data.has_more, true);
  } finally {
    await client.close();
  }
});

test("a log line is cut by detail only when it is an info line, and the cut is said", () => {
  const long = "y".repeat(2_000);
  const page = {
    data: [
      line(0, "info", long),
      line(1, "error", long),
      line(2, "warn", long),
    ],
    has_more: false,
    next_cursor: "c0.3",
    status: "running",
  };
  const compact = logsPage(page, undefined).data;
  assert.equal(
    compact[0]?.text.length,
    500 + "... [truncated 1500 chars]".length,
  );
  assert.match(compact[0]?.text ?? "", /\.\.\. \[truncated 1500 chars\]$/);
  // An error or a warn line is whole.
  assert.equal(compact[1]?.text, long);
  assert.equal(compact[2]?.text, long);
  assert.equal(
    logsPage(page, "standard").data[0]?.text.length,
    1_000 + "... [truncated 1000 chars]".length,
  );
  assert.equal(logsPage(page, "full").data[0]?.text, long);
  // A page with no line and no cursor from the server is still an answer.
  const empty = logsPage(
    { data: [], has_more: false, next_cursor: null, status: "queued" },
    undefined,
  );
  assert.deepEqual(empty.data, []);
  assert.equal(empty.next_cursor, undefined);
  assert.equal(empty.final, false);
});

test("box_run_logs shows a whole page too, with its console link", async () => {
  const lines = Array.from({ length: 30 }, (_, n) =>
    line(n, "info", `step ${n}`),
  );
  lines.push(line(30, "error", "the run stopped: max_cost"));
  const { client, last } = await setup({
    object: "list",
    data: lines,
    has_more: false,
    next_cursor: "c0.31",
    status: "failed",
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "box_run_logs",
        id: "exp_1791967648726a1b2c3d4e5f6",
        arm_name: "rf-1",
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(last().path, "/v1/evals/experiments/boxes/arms/logs");
    assert.equal(last().query.arm, "rf-1");
    const answer = shown(payload(result));
    assert.equal(answer.data.data.length, 31);
    assert.equal(answer.data.data.at(-1).text, "the run stopped: max_cost");
    assert.equal(answer.data.next_cursor, "c0.31");
    assert.match(
      answer.console ?? "",
      /evals\/experiments\/exp_1791967648726a1b2c3d4e5f6$/,
    );
    // Both log actions need what they read by.
    for (const args of [
      { action: "box_run_logs", id: "exp_1" },
      { action: "model_logs" },
    ]) {
      const refused = await client.callTool({
        name: "lbb_evals",
        arguments: args,
      });
      assert.equal(refused.isError, true, JSON.stringify(args));
    }
  } finally {
    await client.close();
  }
});

test("a failing log read is an error with the server's code", async () => {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return {
      ok: false,
      status: 404,
      text: async () =>
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "model_not_found",
            message: "no such model",
          },
        }),
    };
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_logs", id: MODEL_ID },
    });
    assert.equal(result.isError, true);
    const error = (result.structuredContent as { error: { code: string } })
      .error;
    assert.equal(error.code, "model_not_found");
  } finally {
    await client.close();
  }
});
