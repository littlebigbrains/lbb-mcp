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
    // An arm links its experiment; a trained model links its evaluation.
    assert.equal(shown.data[0]?.console, consolePath(ID));
    assert.equal(shown.data[1]?.console, consolePath("exp_eval"));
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
