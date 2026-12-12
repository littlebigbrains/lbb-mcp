import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  boxExperimentSummary,
  consolePath,
  formatOf,
} from "./eval-box-experiments-tool.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LbbClient } from "@littlebigbrain/client";
import { buildLbbServer } from "./server.js";
import { connect, ok, payload, sent, type Call } from "./test-support.js";

const SHA = "ab".repeat(32);
const ID = "exp_1791967648726a1b2c3d4e5f6";

const SCORE = {
  images: 15,
  precision: 0.8,
  recall: 0.5,
  f1: 0.615384615,
  tp: 4,
  fp: 1,
  fn: 4,
  mean_iou: 0.71234,
  fp_types: { duplicate: 0, localisation: 1, class: 0, background: 0 },
  miss_types: { localisation: 0, class: 0, low_confidence: 2, missed: 2 },
  best: {
    confidence: 0.3,
    precision: 0.7,
    recall: 0.6,
    f1: 0.646,
    tp: 5,
    fp: 2,
    fn: 3,
    chosen_on_this_set: true,
  },
  sweep: [],
};

const EXPERIMENT = {
  id: ID,
  object: "eval_experiment",
  kind: "boxes",
  created: "2026-11-28T10:00:00.000000Z",
  name: "cvc test",
  dataset: { id: "ds_1", name: "cvc test", items: 15 },
  matching: { iou: 0.3, centre_scale: 1.5, confidence: 0.5 },
  arms: [
    {
      name: "D4",
      predictions: SHA,
      format: "jsonl",
      model: "rf-detr d4 s1",
      params: { imgsz: "1280" },
      added: "2026-11-28T10:00:00.000000Z",
    },
    {
      name: "D7",
      predictions: "cd".repeat(32),
      format: "coco_results",
      added: "2026-11-28T10:00:00.000000Z",
    },
  ],
};

const REPORT = {
  items: 15,
  baseline: "D4",
  labels_etag: "etag#b1",
  arms: [
    {
      name: "D4",
      input: { rows: 15, images: 15, boxes: 300, ignored: 0 },
      total: SCORE,
      labels: [{ ...SCORE, label: "door" }],
    },
    {
      name: "D7",
      input: { rows: 15, images: 15, boxes: 280, ignored: 2 },
      total: {
        ...SCORE,
        f1: 0.7,
        vs_baseline: {
          f1: 0.0846,
          ci_low: 0.01,
          ci_high: 0.15,
          outcome: "better",
        },
      },
      labels: [{ ...SCORE, label: "door", f1: 0.7 }],
    },
  ],
};

/** The actions that read: they are in `lbb_evals`; the others write and are in `lbb_evals_manage`. */
const READS = [
  "box_experiments",
  "box_experiment",
  "box_experiment_predictions",
  "box_experiment_verdicts",
  "gpus",
  "gpu_runs",
  "run_models",
  "model_get",
  "model_logs",
  "box_run_estimate",
  "box_run_logs",
];

/** The reply of the fake server: one for every call, or one for each path. */
type Reply = unknown | ((path: string) => unknown);

async function setup(reply: Reply, options?: Parameters<typeof connect>[1]) {
  const calls: Call[] = [];
  const client = await connect(async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return ok(
      typeof reply === "function"
        ? (reply as (path: string) => unknown)(new URL(input).pathname)
        : reply,
    );
  }, options);
  return { client, calls, last: () => sent(calls.at(-1)!) };
}

test("lbb_evals lists, reads, creates and adds to box experiments, with the console link", async () => {
  const { client, calls, last } = await setup({
    ...EXPERIMENT,
    report: REPORT,
  });
  try {
    const created = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_create",
        dataset: "ds_1",
        name: "cvc test",
        matching: { confidence: 0.25 },
        arms: [
          {
            name: "D4",
            predictions: SHA,
            format: "jsonl",
            model: "rf-detr d4 s1",
            params: { imgsz: "1280" },
          },
        ],
      },
    });
    assert.notEqual(created.isError, true, JSON.stringify(created));
    assert.equal(
      (payload(created) as unknown as { console: string }).console,
      consolePath(ID, { graph: "g" }),
    );
    const call = last();
    assert.equal(call.method, "POST");
    assert.equal(call.path, "/v1/evals/experiments/boxes");
    assert.deepEqual(call.body, {
      dataset: "ds_1",
      arms: [
        {
          name: "D4",
          predictions: SHA,
          format: "jsonl",
          model: "rf-detr d4 s1",
          params: { imgsz: "1280" },
        },
      ],
      name: "cvc test",
      matching: { confidence: 0.25 },
    });
    assert.match(call.key ?? "", /^eval-box-experiments\.create:/);

    const added = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_add_arm",
        id: ID,
        arm: {
          name: "D7",
          predictions: "cd".repeat(32),
          format: "coco_results",
        },
      },
    });
    assert.notEqual(added.isError, true, JSON.stringify(added));
    assert.equal(
      (payload(added) as unknown as { console: string }).console,
      consolePath(ID, { graph: "g" }),
    );
    assert.deepEqual(
      [last().method, last().path, last().query.id],
      ["POST", "/v1/evals/experiments/boxes/arms", ID],
    );
    assert.match(last().key ?? "", /^eval-box-experiments\.add-arm:/);

    const read = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_experiment", id: ID, baseline: "D4" },
    });
    assert.deepEqual(
      [last().method, last().path, last().query],
      [
        "GET",
        "/v1/evals/experiments/boxes/get",
        { graph: "g", id: ID, baseline: "D4" },
      ],
    );
    const body = payload(read) as unknown as {
      console: string;
      data: {
        leaderboard: { arm: string; f1: number }[];
        arms: { name: string; total: Record<string, unknown> }[];
        baseline: string;
        report?: unknown;
      };
    };
    assert.equal(body.console, consolePath(ID, { graph: "g" }));
    assert.equal(body.data.baseline, "D4");
    // The leaderboard orders the arms by F1; figures are rounded.
    assert.deepEqual(body.data.leaderboard, [
      { arm: "D7", f1: 0.7 },
      { arm: "D4", f1: 0.6154 },
    ]);
    assert.deepEqual(body.data.arms[1]?.total.vs_baseline, {
      f1: 0.0846,
      ci_low: 0.01,
      ci_high: 0.15,
      outcome: "better",
    });
    assert.equal(body.data.report, undefined, "the sweeps are for detail=full");
    assert.equal(
      (
        body.data.arms[0]?.total.best_threshold as {
          chosen_on_this_set: boolean;
        }
      ).chosen_on_this_set,
      true,
    );
    const full = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_experiment", id: ID, detail: "full" },
    });
    assert.ok(
      (payload(full) as unknown as { data: { report?: unknown } }).data.report,
    );
    assert.equal(
      sent(calls.at(-1)!).query.baseline,
      undefined,
      "no baseline unless named",
    );
  } finally {
    await client.close();
  }
});

test("lbb_evals lists box experiments, each with its console path", async () => {
  const { client, last } = await setup({
    object: "list",
    data: [EXPERIMENT],
    has_more: true,
    next_cursor: ID,
  });
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_experiments", dataset: "ds_1", cursor: "c1" },
    });
    assert.deepEqual(
      [last().method, last().path, last().query.dataset, last().query.cursor],
      ["GET", "/v1/evals/experiments/boxes", "ds_1", "c1"],
    );
    const page = payload(result) as unknown as {
      data: {
        data: {
          id: string;
          console: string;
          arms: { name: string; model?: string }[];
        }[];
        next_cursor: string;
      };
    };
    assert.equal(page.data.data[0]?.console, consolePath(ID, { graph: "g" }));
    assert.deepEqual(page.data.data[0]?.arms[0], {
      name: "D4",
      model: "rf-detr d4 s1",
      format: "jsonl",
    });
    assert.equal(page.data.next_cursor, ID);
  } finally {
    await client.close();
  }
});

test("lbb_evals gives verdicts to predictions and reads them back, with the console link", async () => {
  const { client, last } = await setup({
    experiment: ID,
    arm: "D4",
    item: "plan-1",
    file: SHA,
    n: 2,
    verdict: "right",
    label: "door",
    box: [1, 2, 11, 12],
    conf: 0.9,
    by: "key:k1",
    at: "2026-11-28T10:00:00.000000Z",
    commit_seq: 7,
    label_change: "added",
  });
  try {
    const written = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_verdict",
        id: ID,
        arm_name: "D4",
        item: "plan-1",
        n: 2,
        verdict: "right",
        fix: "box",
        detail: "full",
      },
    });
    assert.notEqual(written.isError, true, JSON.stringify(written));
    assert.equal(
      (payload(written).data as { console: string }).console,
      consolePath(ID, { graph: "g" }),
    );
    let call = last();
    assert.equal(call.method, "POST");
    assert.equal(call.path, "/v1/evals/experiments/boxes/verdicts");
    assert.equal(call.query.id, ID);
    assert.deepEqual(call.body, {
      arm: "D4",
      item: "plan-1",
      n: 2,
      verdict: "right",
      fix: "box",
    });
    assert.match(call.key ?? "", /^eval-box-experiments\.verdict:/);
    // A fix of none is not sent.
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_verdict",
        id: ID,
        arm_name: "D4",
        item: "plan-1",
        n: 0,
        verdict: "wrong",
        fix: "none",
      },
    });
    call = last();
    assert.deepEqual(call.body, {
      arm: "D4",
      item: "plan-1",
      n: 0,
      verdict: "wrong",
    });
    await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "box_experiment_verdicts",
        id: ID,
        arm_name: "D4",
        item: "plan-1",
        verdict: "wrong",
        limit: 20,
        cursor: "c1",
      },
    });
    call = last();
    assert.equal(call.method, "GET");
    assert.equal(call.path, "/v1/evals/experiments/boxes/verdicts");
    assert.deepEqual(call.query, {
      graph: "g",
      id: ID,
      arm: "D4",
      item: "plan-1",
      verdict: "wrong",
      limit: "20",
      cursor: "c1",
    });
    await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "box_experiment_predictions",
        id: ID,
        arm_name: "D4",
        item: "plan-1",
      },
    });
    call = last();
    assert.equal(call.path, "/v1/evals/experiments/boxes/predictions");
    assert.deepEqual(call.query, {
      graph: "g",
      id: ID,
      arm: "D4",
      item: "plan-1",
    });
    // What a verdict needs: a place, an arm, an item, and right or wrong.
    for (const args of [
      {
        action: "box_experiments_verdict",
        id: ID,
        item: "p",
        n: 0,
        verdict: "right",
      },
      {
        action: "box_experiments_verdict",
        id: ID,
        arm_name: "D4",
        n: 0,
        verdict: "right",
      },
      {
        action: "box_experiments_verdict",
        id: ID,
        arm_name: "D4",
        item: "p",
        verdict: "right",
      },
      {
        action: "box_experiments_verdict",
        id: ID,
        arm_name: "D4",
        item: "p",
        n: 0,
        verdict: "partly",
      },
      { action: "box_experiment_predictions", id: ID, item: "p" },
      {
        action: "box_experiments_verdict",
        arm_name: "D4",
        item: "p",
        n: 0,
        verdict: "right",
      },
    ]) {
      const result = await client.callTool({
        name: READS.includes(args.action) ? "lbb_evals" : "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, JSON.stringify(args));
    }
  } finally {
    await client.close();
  }
});

test("a local predictions file is uploaded first on a server that runs on the user's machine", async () => {
  const dir = await mkdtemp(join(tmpdir(), "box-arm-"));
  const path = join(dir, "d4-predictions.jsonl");
  const rows = '{"image":"plan-1.png","boxes":[]}\n';
  await writeFile(path, rows);
  const calls: Call[] = [];
  const client = await connect(
    async (input, init) => {
      calls.push({ input, init: init ?? {} });
      if (new URL(input).pathname === "/v1/files")
        return ok({ file: { sha256: SHA }, created: true });
      return ok(EXPERIMENT);
    },
    { localFiles: true },
  );
  try {
    const result = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_create",
        dataset: "ds_1",
        arms: [{ name: "D4", predictions: path, model: "rf-detr" }],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 2);
    const upload = calls[0]!;
    const url = new URL(upload.input);
    assert.equal(upload.init.method, "POST");
    assert.equal(url.pathname, "/v1/files");
    assert.equal(url.searchParams.get("name"), "d4-predictions.jsonl");
    assert.equal(Buffer.from(upload.init.body as never).toString(), rows);
    // The arm names the file by its SHA-256, and its format follows the
    // extension.
    assert.deepEqual(sent(calls[1]!).body, {
      dataset: "ds_1",
      arms: [
        { name: "D4", predictions: SHA, format: "jsonl", model: "rf-detr" },
      ],
    });
    // A path that is no file, and an extension that names no format.
    const missing = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_add_arm",
        id: ID,
        arm: { name: "x", predictions: join(dir, "nope.jsonl") },
      },
    });
    assert.equal(missing.isError, true);
    assert.match(
      JSON.stringify(missing.content),
      /is not a file on this machine/,
    );
    const odd = join(dir, "d4.bin");
    await writeFile(odd, "x");
    const noFormat = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_add_arm",
        id: ID,
        arm: { name: "x", predictions: odd },
      },
    });
    assert.equal(noFormat.isError, true);
    assert.match(JSON.stringify(noFormat.content), /needs format/);
    assert.equal(calls.length, 2, "nothing more was sent");
  } finally {
    await client.close();
  }
});

test("a hosted server reads no local path, and a SHA-256 needs its format", async () => {
  const { client, calls } = await setup(EXPERIMENT);
  try {
    const hosted = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_create",
        dataset: "ds_1",
        arms: [{ name: "D4", predictions: "/etc/passwd", format: "jsonl" }],
      },
    });
    assert.equal(hosted.isError, true);
    assert.match(
      JSON.stringify(hosted.content),
      /predictions is the SHA-256 of a file of the graph/,
    );
    const noFormat = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_experiments_add_arm",
        id: ID,
        arm: { name: "D4", predictions: SHA },
      },
    });
    assert.equal(noFormat.isError, true);
    assert.match(JSON.stringify(noFormat.content), /needs format/);
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("box experiment calls refuse what the schema or the action needs", async () => {
  const { client, calls } = await setup(EXPERIMENT);
  try {
    const arm = { name: "D4", predictions: SHA, format: "jsonl" };
    for (const args of [
      { action: "box_experiment" },
      { action: "box_experiments_add_arm", id: ID },
      { action: "box_experiments_add_arm", arm },
      { action: "box_experiments_create", arms: [arm] },
      { action: "box_experiments_create", dataset: "ds_1" },
      // The schema: 20 arms at most, only the arm's own fields, ranges.
      {
        action: "box_experiments_create",
        dataset: "ds_1",
        arms: Array.from({ length: 21 }, (_, n) => ({ ...arm, name: `a${n}` })),
      },
      {
        action: "box_experiments_create",
        dataset: "ds_1",
        arms: [{ ...arm, extra: 1 }],
      },
      {
        action: "box_experiments_create",
        dataset: "ds_1",
        arms: [{ ...arm, format: "yolo" }],
      },
      {
        action: "box_experiments_create",
        dataset: "ds_1",
        arms: [arm],
        matching: { confidence: 1.5 },
      },
    ]) {
      const result = await client.callTool({
        name: READS.includes(args.action) ? "lbb_evals" : "lbb_evals_manage",
        arguments: args,
      });
      assert.equal(result.isError, true, JSON.stringify(args));
    }
    assert.equal(calls.length, 0, "nothing was sent");
  } finally {
    await client.close();
  }
});

test("the extension of a local file says its format", () => {
  assert.equal(formatOf("/a/b.jsonl"), "jsonl");
  assert.equal(formatOf("/a/b.NDJSON"), "jsonl");
  assert.equal(formatOf("/a/b.json"), "coco_results");
  assert.equal(formatOf("/a/b"), undefined);
});

test("an experiment without a report has no leaderboard, and an arm without a score still shows", () => {
  const summary = boxExperimentSummary(EXPERIMENT as never, false);
  assert.equal(summary.leaderboard, undefined);
  assert.equal(summary.note, undefined);
  assert.equal(summary.console, consolePath(ID));
  const arms = summary.arms as { name: string; total?: unknown }[];
  assert.deepEqual(
    arms.map((arm) => arm.name),
    ["D4", "D7"],
  );
  assert.equal(arms[0]?.total, undefined);
  const gone = boxExperimentSummary(
    {
      ...EXPERIMENT,
      report: {
        ...REPORT,
        arms: [
          REPORT.arms[0],
          {
            name: "D7",
            input: { rows: 0, images: 0, boxes: 0, ignored: 0 },
            error:
              "the predictions file is not in the graph's files (deleted?)",
            total: { ...SCORE, f1: 0, tp: 0 },
            labels: [],
          },
        ],
      },
    } as never,
    false,
  );
  assert.deepEqual(gone.leaderboard, [{ arm: "D4", f1: 0.6154 }]);
});

test("lbb_evals lists the GPUs and the models, estimates a run, adds it, reads its log and cancels it", async () => {
  const runArm = {
    name: "rf-1",
    format: "coco_results",
    added: "2026-11-29T10:00:00.000000Z",
    status: "starting",
    run: {
      model: "detector-a",
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      quote: {
        eur_per_hour: 0.7134,
        locked_until: "2026-11-29T10:05:00.000000Z",
      },
      max_eur: 10,
      max_minutes: 120,
      reserved_eur: 1.43,
    },
  };
  const { client, calls, last } = await setup((path: string) => {
    // A list route answers a list, a model route a model, and an experiment route an experiment.
    if (path === "/v1/compute/gpus" || path === "/v1/evals/models")
      return { object: "list", data: [] };
    if (path === "/v1/evals/models/get")
      return {
        id: "mdl_0123456789abcdef01234567",
        object: "eval_model",
        name: "d4c-s1",
        source: "trained",
        task: "detect",
        status: "running",
      };
    if (path === "/v1/evals/models/logs")
      return { object: "list", data: [], has_more: false, status: "running" };
    if (path === "/v1/evals/experiments/boxes/estimate")
      return {
        seconds: 192,
        quote: { eur_per_hour: 0.7134, locked_until: "2026-11-29T10:05:00Z" },
        max_eur: 1.43,
      };
    return { ...EXPERIMENT, arms: [...EXPERIMENT.arms, runArm] };
  });
  try {
    const run = { model: "detector-a", gpu: "fake-gpu-24", region: "EU-RO-1" };
    for (const [action, path] of [
      ["gpus", "/v1/compute/gpus"],
      ["run_models", "/v1/evals/models"],
    ] as const) {
      const listed = await client.callTool({
        name: "lbb_evals",
        arguments: { action },
      });
      assert.notEqual(listed.isError, true, JSON.stringify(listed));
      assert.equal(last().method, "GET");
      assert.equal(last().path, path);
    }
    // A trained model is read by its id.
    const model = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_get", id: "mdl_0123456789abcdef01234567" },
    });
    assert.notEqual(model.isError, true, JSON.stringify(model));
    assert.equal(last().method, "GET");
    assert.equal(last().path, "/v1/evals/models/get");
    assert.equal(last().query.id, "mdl_0123456789abcdef01234567");
    const noId = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_get" },
    });
    assert.equal(noId.isError, true);
    const logs = await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "model_logs",
        id: "mdl_0123456789abcdef01234567",
        cursor: "c1.0",
      },
    });
    assert.notEqual(logs.isError, true, JSON.stringify(logs));
    assert.equal(last().path, "/v1/evals/models/logs");
    assert.equal(last().query.id, "mdl_0123456789abcdef01234567");
    assert.equal(last().query.cursor, "c1.0");
    const estimated = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_run_estimate", dataset: "ds_1", run },
    });
    assert.notEqual(estimated.isError, true, JSON.stringify(estimated));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/experiments/boxes/estimate");
    assert.deepEqual(last().body, { dataset: "ds_1", ...run });
    const added = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_run_add",
        id: ID,
        arm_name: "rf-1",
        run: { ...run, max_minutes: 60 },
      },
    });
    assert.notEqual(added.isError, true, JSON.stringify(added));
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/experiments/boxes/arms");
    assert.equal(last().query.id, ID);
    assert.deepEqual(last().body, {
      name: "rf-1",
      run: { ...run, max_minutes: 60 },
    });
    assert.match(last().key ?? "", /^eval-box-experiments\.add-run:/);
    const shown = payload(added) as unknown as {
      console: string;
      data: { arms: { name: string; status?: string }[] };
    };
    assert.equal(shown.console, consolePath(ID, { graph: "g" }));
    assert.equal(shown.data.arms[2]?.status, "starting");
    await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "box_run_logs",
        id: ID,
        arm_name: "rf-1",
        cursor: "c0.0",
      },
    });
    assert.equal(last().path, "/v1/evals/experiments/boxes/arms/logs");
    assert.equal(last().query.arm, "rf-1");
    assert.equal(last().query.cursor, "c0.0");
    await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "box_run_cancel", id: ID, arm_name: "rf-1" },
    });
    assert.equal(last().method, "POST");
    assert.equal(last().path, "/v1/evals/experiments/boxes/arms/cancel");
    assert.equal(last().query.arm, "rf-1");
    // A run that spends money says so, and asks the agent to show the estimate.
    const { tools } = await client.listTools();
    const manage = tools.find((tool) => tool.name === "lbb_evals_manage");
    assert.match(
      manage?.description ?? "",
      /SPENDS THE CUSTOMER'S PREPAID BALANCE/,
    );
    // The calls above sent no call for an action that lacks its arguments.
    const before = calls.length;
    const refused = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "box_run_add", id: ID, run },
    });
    assert.equal(refused.isError, true);
    assert.equal(calls.length, before);
  } finally {
    await client.close();
  }
});

// A server newer than this package can write a status, a reason or a format into an
// arm that the closed unions of the types do not name. The tools show the value as it
// came and read no meaning into it.
const NEWER_ARM = {
  name: "rf-2",
  format: "yolo_txt",
  added: "2026-11-29T10:00:00.000000Z",
  status: "paused",
  reason: "preempted",
  run: {
    model: "detector-a",
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    quote: {
      eur_per_hour: 0.7134,
      locked_until: "2026-11-29T10:05:00.000000Z",
    },
    max_eur: 10,
    max_minutes: 120,
    reserved_eur: 1.43,
  },
};
const NEWER = { ...EXPERIMENT, arms: [...EXPERIMENT.arms, NEWER_ARM] };

test("lbb_evals lists and reads a box experiment with an arm status, reason and format a newer server adds", async () => {
  const { client } = await setup({
    object: "list",
    data: [EXPERIMENT, NEWER],
    has_more: false,
  });
  try {
    const listed = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_experiments" },
    });
    assert.notEqual(listed.isError, true, JSON.stringify(listed));
    const page = payload(listed) as unknown as {
      data: { data: { id: string; arms: Record<string, unknown>[] }[] };
    };
    assert.equal(page.data.data.length, 2);
    assert.deepEqual(page.data.data[1]?.arms[2], {
      name: "rf-2",
      format: "yolo_txt",
      status: "paused",
    });
  } finally {
    await client.close();
  }
  const read = await setup({ ...NEWER, report: REPORT });
  try {
    const result = await read.client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_experiment", id: ID },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const shown = payload(result) as unknown as {
      data: { arms: Record<string, unknown>[] };
    };
    const arm = shown.data.arms[2];
    assert.equal(arm?.status, "paused");
    assert.equal(arm?.reason, "preempted");
    assert.equal(arm?.format, "yolo_txt");
    assert.equal(arm?.name, "rf-2");
    // The arms of a known value are as before.
    assert.equal(shown.data.arms[0]?.format, "jsonl");
    assert.equal(shown.data.arms[0]?.status, undefined);
  } finally {
    await read.client.close();
  }
});

test("a summary keeps an arm status, reason and format that this package does not name", () => {
  const summary = boxExperimentSummary(NEWER as never, false);
  const arms = summary.arms as {
    name: string;
    status?: string;
    reason?: string;
    format: string;
  }[];
  assert.deepEqual(
    arms.map((arm) => [arm.name, arm.format, arm.status, arm.reason]),
    [
      ["D4", "jsonl", undefined, undefined],
      ["D7", "coco_results", undefined, undefined],
      ["rf-2", "yolo_txt", "paused", "preempted"],
    ],
  );
});

test("lbb_evals reads the log of an arm in a status a newer server adds, and a model with a reason it adds", async () => {
  const log = await setup({
    object: "list",
    data: [
      {
        at: "2026-11-29T10:00:01.000000Z",
        level: "info",
        source: "lbb",
        text: "the model is paused",
      },
    ],
    has_more: false,
    next_cursor: "c1.0",
    status: "paused",
  });
  try {
    const result = await log.client.callTool({
      name: "lbb_evals",
      arguments: { action: "box_run_logs", id: ID, arm_name: "rf-2" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const shown = payload(result) as unknown as {
      console: string;
      data: { status: string; data: { text: string }[] };
    };
    assert.equal(shown.data.status, "paused");
    assert.equal(shown.data.data[0]?.text, "the model is paused");
    assert.equal(shown.console, consolePath(ID, { graph: "g" }));
  } finally {
    await log.client.close();
  }
  const model = await setup({
    id: "mdl_0123456789abcdef01234567",
    object: "eval_model",
    name: "d4c-s1",
    source: "trained",
    task: "detect",
    status: "failed",
    reason: "preempted",
  });
  try {
    const result = await model.client.callTool({
      name: "lbb_evals",
      arguments: { action: "model_get", id: "mdl_0123456789abcdef01234567" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const shown = payload(result) as unknown as {
      data: { status: string; reason: string };
    };
    assert.equal(shown.data.reason, "preempted");
    assert.equal(shown.data.status, "failed");
  } finally {
    await model.client.close();
  }
});

test("a run that was added says that a status it does not name is not final", async () => {
  const { client } = await setup(NEWER);
  try {
    const added = await client.callTool({
      name: "lbb_evals_manage",
      arguments: {
        action: "box_run_add",
        id: ID,
        arm_name: "rf-2",
        run: { model: "detector-a", gpu: "fake-gpu-24", region: "EU-RO-1" },
      },
    });
    assert.notEqual(added.isError, true, JSON.stringify(added));
    const shown = payload(added) as unknown as {
      data: { arms: { status?: string }[]; note: string };
    };
    assert.equal(shown.data.arms[2]?.status, "paused");
    assert.match(shown.data.note, /not known to be final/);
  } finally {
    await client.close();
  }
});

test("lbb_evals gpu_runs lists the GPU runs of the environment with the filters and a console link", async () => {
  const arm = {
    task: "detect",
    id: "run_0123456789abcdef01234567",
    name: "rf-1",
    graph_id: "plans",
    status: "running",
    model: "detector-a",
    experiment: ID,
    dataset: "ds_1",
    gpu: "gpu-24",
    region: "EU-RO-1",
    created: "2026-12-10T10:00:00.000000Z",
    max_eur: 5,
    reserved_eur: 1.43,
  };
  const model = {
    task: "train",
    id: "mdl_0123456789abcdef01234567",
    name: "d4c",
    graph_id: "drawings",
    status: "done",
    recipe: "train-a",
    evaluations: [{ dataset: "ds_eval", experiment: "exp_eval" }],
    gpu: "gpu-24",
    region: "EU-RO-1",
    created: "2026-12-10T09:00:00.000000Z",
    max_eur: 3,
    reserved_eur: 3,
    charged_eur: 0.12,
  };
  const { client, last } = await setup({
    object: "list",
    data: [arm, model],
    has_more: true,
    next_cursor: "drawings/1/mdl_x",
    incomplete: [{ graph_id: "stuck", reason: "timeout" }],
  });
  try {
    const page = await client.callTool({
      name: "lbb_evals",
      arguments: {
        action: "gpu_runs",
        task: "detect",
        status: "live",
        graph_id: "plans",
        since: "2026-12-10T00:00:00Z",
        until: "2026-12-11T00:00:00Z",
        limit: 20,
        cursor: "plans",
      },
    });
    assert.notEqual(page.isError, true, JSON.stringify(page));
    assert.equal(last().method, "GET");
    assert.equal(last().path, "/v1/compute/runs");
    assert.equal(last().query.task, "detect");
    assert.equal(last().query.status, "live");
    assert.equal(last().query.graph_id, "plans");
    assert.equal(last().query.since, "2026-12-10T00:00:00Z");
    assert.equal(last().query.until, "2026-12-11T00:00:00Z");
    assert.equal(last().query.limit, "20");
    assert.equal(last().query.cursor, "plans");
    const shown = (
      payload(page) as unknown as {
        data: {
          data: { console?: string; id: string }[];
          next_cursor: string;
          incomplete: { graph_id: string }[];
          note: string;
        };
      }
    ).data;
    // An arm links its experiment; a trained model links its evaluation. Each link names the graph of its row.
    assert.equal(shown.data[0]?.console, consolePath(ID, { graph: "plans" }));
    assert.equal(
      shown.data[1]?.console,
      consolePath("exp_eval", { graph: "drawings" }),
    );
    assert.equal(shown.next_cursor, "drawings/1/mdl_x");
    assert.equal(shown.incomplete[0]?.graph_id, "stuck");
    assert.match(shown.note, /sort by created/);
    // No filter sends none.
    await client.callTool({
      name: "lbb_evals",
      arguments: { action: "gpu_runs" },
    });
    assert.equal(last().path, "/v1/compute/runs");
    assert.equal(last().query.task, undefined);
    assert.equal(last().query.status, undefined);
    // The write tool does not take a read action.
    const wrong = await client.callTool({
      name: "lbb_evals_manage",
      arguments: { action: "gpu_runs" },
    });
    assert.equal(wrong.isError, true);
  } finally {
    await client.close();
  }
});

// ---- gpu_runs: the console link of a row names the graph of that row ---------------------------------

const CONSOLE = "https://cloud.littlebigbrain.com";
const USD = (amount: number) => ({ amount, currency: "usd" as const });

/** One row of the GPU run list as the server sends it. */
function gpuRow(over: Record<string, unknown>) {
  return {
    task: "detect",
    id: "run_0123456789abcdef01234567",
    name: "rf-1",
    graph_id: "plans",
    status: "running",
    gpu: "gpu-24",
    region: "EU-RO-1",
    created: "2026-12-10T10:00:00.000000Z",
    max_eur: 5,
    reserved_eur: 1.43,
    ...over,
  };
}

function withoutKey(row: Record<string, unknown>, key: string) {
  return Object.fromEntries(
    Object.entries(row).filter(([name]) => name !== key),
  );
}

function runList(rows: unknown[]) {
  return { object: "list", data: rows, has_more: false, incomplete: [] };
}

type ListedRun = {
  id: string;
  graph_id?: string;
  console?: string;
  reason?: string;
  error?: string;
  cost?: Record<string, string>;
};

/** The rows an `lbb_evals gpu_runs` call answered. */
function listed(result: Awaited<ReturnType<Client["callTool"]>>) {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return (payload(result) as unknown as { data: { data: ListedRun[] } }).data
    .data;
}

/** A server that answers the run list with the rows of the `graph_id` filter, after a pause that can differ. */
async function runsServer(
  rowsOf: (graph: string | null) => unknown[],
  options?: Parameters<typeof connect>[1],
  pauseMs: (graph: string | null) => number = () => 0,
) {
  return connect(async (input) => {
    const graph = new URL(input).searchParams.get("graph_id");
    await new Promise((done) => setTimeout(done, pauseMs(graph)));
    return ok(runList(rowsOf(graph)));
  }, options);
}

/** Run `fn` with these environment variables set (`undefined` removes one), and put the old values back. */
async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
) {
  const before = Object.fromEntries(
    Object.keys(vars).map((name) => [name, process.env[name]]),
  );
  const put = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  put(vars);
  try {
    await fn();
  } finally {
    put(before);
  }
}

test("gpu_runs links the experiment of each row in the graph of that row, over several graphs, for arms and trained models", async () => {
  const { client } = await setup(
    runList([
      gpuRow({
        id: "run_aaaaaaaaaaaaaaaaaaaaaaaa",
        graph_id: "plans",
        experiment: ID,
        dataset: "ds_1",
        status: "failed",
        reason: "oom",
        error: "CUDA out of memory in the third batch",
        max_cost: USD(5),
        reserved: USD(1.43),
        charged: USD(0.5),
        charged_eur: 0.5,
        gpu_seconds: 300,
      }),
      gpuRow({
        task: "train",
        id: "mdl_0123456789abcdef01234567",
        name: "d4c",
        graph_id: "drawings",
        recipe: "train-a",
        status: "done",
        // The first evaluation has no experiment yet: the link is the first that has one.
        evaluations: [
          { dataset: "ds_a" },
          { dataset: "ds_b", experiment: "exp_b" },
          { dataset: "ds_c", experiment: "exp_c" },
        ],
        max_cost: USD(3),
        reserved: USD(3),
        charged: USD(0.12),
        charged_eur: 0.12,
      }),
      gpuRow({
        id: "run_bbbbbbbbbbbbbbbbbbbbbbbb",
        graph_id: "elevations",
        experiment: "exp_e1",
      }),
      gpuRow({
        id: "run_cccccccccccccccccccccccc",
        graph_id: "plans",
        experiment: "exp_p2",
      }),
    ]),
  );
  try {
    // The call's own graph ("other" here, "g" on the client) is no part of any link.
    for (const arguments_ of [
      { action: "gpu_runs", graph: "other" },
      { action: "gpu_runs" },
    ]) {
      const rows = listed(
        await client.callTool({ name: "lbb_evals", arguments: arguments_ }),
      );
      assert.deepEqual(
        rows.map((row) => row.console),
        [
          `${CONSOLE}/#/g/plans/evals/experiments/${ID}`,
          `${CONSOLE}/#/g/drawings/evals/experiments/exp_b`,
          `${CONSOLE}/#/g/elevations/evals/experiments/exp_e1`,
          `${CONSOLE}/#/g/plans/evals/experiments/exp_p2`,
        ],
        JSON.stringify(arguments_),
      );
      // The costs, the failure and the row's own fields stay as they were.
      assert.equal(rows[0]?.graph_id, "plans");
      assert.equal(rows[0]?.reason, "oom");
      assert.equal(rows[0]?.error, "CUDA out of memory in the third batch");
      assert.deepEqual(rows[0]?.cost, {
        max_cost: "5.00 USD",
        reserved: "1.43 USD",
        charged: "0.50 USD",
        gpu_time: "about 5 min (300 s)",
      });
      assert.deepEqual(rows[1]?.cost, {
        max_cost: "3.00 USD",
        reserved: "3.00 USD",
        charged: "0.12 USD",
      });
      assert.equal(rows[1]?.graph_id, "drawings");
    }
  } finally {
    await client.close();
  }
});

test("gpu_runs gives no link to a row with no experiment, and keeps its costs and error", async () => {
  const { client } = await setup(
    runList([
      // An arm with no experiment.
      gpuRow({
        id: "run_aaaaaaaaaaaaaaaaaaaaaaaa",
        graph_id: "plans",
        status: "failed",
        reason: "start_timeout",
        error: "the GPU did not start",
        max_cost: USD(5),
      }),
      // A trained model with no evaluation, and one whose evaluations have no experiment yet.
      gpuRow({
        task: "train",
        id: "mdl_0123456789abcdef01234567",
        name: "d4c",
        graph_id: "drawings",
        status: "running",
      }),
      gpuRow({
        task: "train",
        id: "mdl_89abcdef0123456789abcdef",
        name: "d7c",
        graph_id: "drawings",
        status: "running",
        evaluations: [{ dataset: "ds_a" }, { dataset: "ds_b" }],
        max_cost: USD(3),
      }),
    ]),
    { consoleEnvironment: "staging" },
  );
  try {
    const rows = listed(
      await client.callTool({
        name: "lbb_evals",
        arguments: { action: "gpu_runs" },
      }),
    );
    assert.equal(rows.length, 3);
    for (const row of rows) assert.ok(!("console" in row), row.id);
    assert.equal(rows[0]?.error, "the GPU did not start");
    assert.equal(rows[0]?.reason, "start_timeout");
    assert.equal(rows[0]?.cost?.max_cost, "5.00 USD");
    assert.equal(rows[2]?.cost?.max_cost, "3.00 USD");
  } finally {
    await client.close();
  }
});

test("gpu_runs leaves the graph out of the link of a row that has none, and never uses the graph of the call", async () => {
  const { client } = await setup(
    runList([
      // No `graph_id` key at all, as an older server answers.
      withoutKey(
        gpuRow({ id: "run_aaaaaaaaaaaaaaaaaaaaaaaa", experiment: "exp_a" }),
        "graph_id",
      ),
      gpuRow({
        id: "run_bbbbbbbbbbbbbbbbbbbbbbbb",
        graph_id: "",
        experiment: "exp_b",
      }),
      gpuRow({
        id: "run_cccccccccccccccccccccccc",
        graph_id: null,
        experiment: "exp_c",
      }),
      gpuRow({
        task: "train",
        id: "mdl_0123456789abcdef01234567",
        graph_id: 7,
        evaluations: [{ dataset: "ds_a", experiment: "exp_d" }],
      }),
      gpuRow({
        id: "run_dddddddddddddddddddddddd",
        graph_id: "plans",
        experiment: "exp_e",
      }),
    ]),
    { consoleEnvironment: "staging" },
  );
  try {
    const rows = listed(
      await client.callTool({
        name: "lbb_evals",
        arguments: { action: "gpu_runs", graph: "other" },
      }),
    );
    // The page does not fail, and a row with a graph is not affected by the others.
    assert.deepEqual(
      rows.map((row) => row.console),
      [
        `${CONSOLE}/#/e/staging/evals/experiments/exp_a`,
        `${CONSOLE}/#/e/staging/evals/experiments/exp_b`,
        `${CONSOLE}/#/e/staging/evals/experiments/exp_c`,
        `${CONSOLE}/#/e/staging/evals/experiments/exp_d`,
        `${CONSOLE}/#/e/staging/g/plans/evals/experiments/exp_e`,
      ],
    );
  } finally {
    await client.close();
  }
});

test("gpu_runs escapes the graph of a row in the link, and a graph name is one path part", async () => {
  const { client } = await setup(
    runList([
      gpuRow({ graph_id: "my graph/2#a?b", experiment: "exp_a" }),
      gpuRow({ graph_id: "über", experiment: "exp_b" }),
      gpuRow({ graph_id: "a.b_c-d", experiment: "exp_c" }),
    ]),
  );
  try {
    const rows = listed(
      await client.callTool({
        name: "lbb_evals",
        arguments: { action: "gpu_runs" },
      }),
    );
    assert.deepEqual(
      rows.map((row) => row.console),
      [
        `${CONSOLE}/#/g/my%20graph%2F2%23a%3Fb/evals/experiments/exp_a`,
        `${CONSOLE}/#/g/%C3%BCber/evals/experiments/exp_b`,
        `${CONSOLE}/#/g/a.b_c-d/evals/experiments/exp_c`,
      ],
    );
    // Each link has one place and one page: the raw name does not add a path part or an address mark.
    for (const row of rows)
      assert.equal(row.console?.split("#").length, 2, row.console);
  } finally {
    await client.close();
  }
});

test("gpu_runs keeps the environment and the console base URL of the call, with the graph of the row", async () => {
  const rows = [
    gpuRow({ graph_id: "plans", experiment: ID }),
    gpuRow({
      task: "train",
      id: "mdl_0123456789abcdef01234567",
      graph_id: "drawings",
      evaluations: [{ dataset: "ds_a", experiment: "exp_b" }],
    }),
  ];
  const named = await setup(runList(rows), {
    consoleEnvironment: "staging",
    consoleBaseUrl: "https://console.example.test",
  });
  try {
    assert.deepEqual(
      listed(
        await named.client.callTool({
          name: "lbb_evals",
          arguments: { action: "gpu_runs", graph: "other" },
        }),
      ).map((row) => row.console),
      [
        `https://console.example.test/#/e/staging/g/plans/evals/experiments/${ID}`,
        "https://console.example.test/#/e/staging/g/drawings/evals/experiments/exp_b",
      ],
    );
  } finally {
    await named.client.close();
  }
  // An environment name is escaped as in every other link; the base URL alone is kept too.
  const based = await setup(runList(rows), {
    consoleBaseUrl: "https://console.example.test",
  });
  try {
    await withEnv(
      { LBB_ENVIRONMENT: undefined, LBB_BASE_URL: undefined },
      async () => {
        assert.deepEqual(
          listed(
            await based.client.callTool({
              name: "lbb_evals",
              arguments: { action: "gpu_runs" },
            }),
          ).map((row) => row.console),
          [
            `https://console.example.test/#/g/plans/evals/experiments/${ID}`,
            "https://console.example.test/#/g/drawings/evals/experiments/exp_b",
          ],
        );
      },
    );
  } finally {
    await based.client.close();
  }
});

test("gpu_runs calls at the same time, for two environments and two graphs, keep their own links", async () => {
  const rowsOf = (graph: string | null) =>
    graph === null
      ? []
      : [
          gpuRow({ graph_id: graph, experiment: `exp_${graph}` }),
          gpuRow({
            task: "train",
            id: "mdl_0123456789abcdef01234567",
            graph_id: graph,
            evaluations: [{ dataset: "ds_a", experiment: `exp_${graph}_eval` }],
          }),
        ];
  // `plans` answers late, so the answers end in another order than the calls began.
  const pause = (graph: string | null) => (graph === "plans" ? 30 : 0);
  const staging = await runsServer(
    rowsOf,
    { consoleEnvironment: "staging" },
    pause,
  );
  const production = await runsServer(
    rowsOf,
    { consoleEnvironment: "production" },
    pause,
  );
  const call = (client: Client, graph: string) =>
    client.callTool({
      name: "lbb_evals",
      arguments: { action: "gpu_runs", graph_id: graph },
    });
  try {
    const [a, b, c, d] = await Promise.all([
      call(staging, "plans"),
      call(production, "drawings"),
      call(staging, "drawings"),
      call(production, "plans"),
    ]);
    const links = (result: typeof a) =>
      listed(result).map((row) => row.console);
    assert.deepEqual(links(a), [
      `${CONSOLE}/#/e/staging/g/plans/evals/experiments/exp_plans`,
      `${CONSOLE}/#/e/staging/g/plans/evals/experiments/exp_plans_eval`,
    ]);
    assert.deepEqual(links(b), [
      `${CONSOLE}/#/e/production/g/drawings/evals/experiments/exp_drawings`,
      `${CONSOLE}/#/e/production/g/drawings/evals/experiments/exp_drawings_eval`,
    ]);
    assert.deepEqual(links(c), [
      `${CONSOLE}/#/e/staging/g/drawings/evals/experiments/exp_drawings`,
      `${CONSOLE}/#/e/staging/g/drawings/evals/experiments/exp_drawings_eval`,
    ]);
    assert.deepEqual(links(d), [
      `${CONSOLE}/#/e/production/g/plans/evals/experiments/exp_plans`,
      `${CONSOLE}/#/e/production/g/plans/evals/experiments/exp_plans_eval`,
    ]);
  } finally {
    await staging.close();
    await production.close();
  }
});

test("gpu_runs follows the environment of the setting at each call, and the host's environment wins", async () => {
  const rows = [gpuRow({ graph_id: "plans", experiment: ID })];
  const link = async (client: Client) =>
    listed(
      await client.callTool({
        name: "lbb_evals",
        arguments: { action: "gpu_runs" },
      }),
    )[0]?.console;
  const plain = await setup(runList(rows));
  const hosted = await setup(runList(rows), { consoleEnvironment: "staging" });
  try {
    await withEnv(
      { LBB_ENVIRONMENT: undefined, LBB_BASE_URL: undefined },
      async () => {
        const at = (environment: string) =>
          `${CONSOLE}/#/e/${environment}/g/plans/evals/experiments/${ID}`;
        assert.equal(
          await link(plain.client),
          `${CONSOLE}/#/g/plans/evals/experiments/${ID}`,
        );
        // The same server, the setting changes between two calls.
        process.env.LBB_ENVIRONMENT = "alpha";
        assert.equal(await link(plain.client), at("alpha"));
        process.env.LBB_ENVIRONMENT = "beta";
        assert.equal(await link(plain.client), at("beta"));
        // A hosted endpoint names its environment when the setting does not.
        delete process.env.LBB_ENVIRONMENT;
        process.env.LBB_BASE_URL =
          "https://ab12cd--gamma.db.eu.littlebigbrain.com";
        assert.equal(await link(plain.client), at("gamma"));
        process.env.LBB_ENVIRONMENT = "alpha";
        assert.equal(await link(plain.client), at("alpha"));
        // The environment the host gives is not changed by the settings.
        assert.equal(await link(hosted.client), at("staging"));
        delete process.env.LBB_ENVIRONMENT;
        delete process.env.LBB_BASE_URL;
        assert.equal(
          await link(plain.client),
          `${CONSOLE}/#/g/plans/evals/experiments/${ID}`,
        );
      },
    );
  } finally {
    await plain.client.close();
    await hosted.client.close();
  }
});

test("gpu_runs of a local server with no graph and no environment links each row in its own graph", async () => {
  const calls: Call[] = [];
  const lbb = new LbbClient({
    baseUrl: "http://localhost:8080",
    apiKey: "k",
    fetch: async (input, init) => {
      calls.push({ input, init: init ?? {} });
      return ok(
        runList([
          gpuRow({ graph_id: "plans", experiment: ID }),
          gpuRow({
            task: "train",
            id: "mdl_0123456789abcdef01234567",
            graph_id: "drawings",
            evaluations: [{ dataset: "ds_a", experiment: "exp_b" }],
          }),
          gpuRow({ id: "run_bbbbbbbbbbbbbbbbbbbbbbbb", graph_id: "plans" }),
        ]),
      );
    },
  });
  const server = buildLbbServer(lbb, {
    log: () => {},
    destructiveWithoutApproval: "refuse",
    sandboxes: false,
    localFiles: true,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    await withEnv(
      {
        LBB_ENVIRONMENT: undefined,
        LBB_BASE_URL: "http://localhost:8080",
      },
      async () => {
        const rows = listed(
          await client.callTool({
            name: "lbb_evals",
            arguments: { action: "gpu_runs" },
          }),
        );
        assert.deepEqual(
          rows.map((row) => row.console),
          [
            `${CONSOLE}/#/g/plans/evals/experiments/${ID}`,
            `${CONSOLE}/#/g/drawings/evals/experiments/exp_b`,
            undefined,
          ],
        );
      },
    );
    assert.equal(sent(calls.at(-1)!).path, "/v1/compute/runs");
  } finally {
    await client.close();
  }
});
