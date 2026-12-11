// A scripted session: an agent runs the steps of the loop that have a server route
// through the tools, against the HTTP double of the examples routes. It follows `next`
// where the answer gives one and shows the user the console links. The steps that wait
// for a later server version (dataset versions, rights checks, experiments) are not in
// the tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { examplesDouble } from "./examples-double.js";
import { connect } from "./test-support.js";

interface Reply {
  summary: string;
  data: any;
  counts?: Record<string, number>;
  next?: Record<string, any>;
  console?: string;
  error?: { code: string; message: string; details?: any };
}

async function say(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]!.text;
  assert.ok(!text.includes("\n"), `${name} ${String(args.action)}: one line`);
  return JSON.parse(text) as Reply;
}

test("an agent runs the loop on an empty environment", async () => {
  const double = examplesDouble();
  // A fresh environment: no dataset yet.
  double.datasets.clear();
  const client = await connect(double.fetch, { consoleEnvironment: "staging" });
  const shownToUser: string[] = [];
  try {
    // 0. guide: the loop, and the next call for this state.
    const guide = await say(client, "lbb_datasets", { action: "guide" });
    assert.equal(guide.data.loop.length, 6);
    assert.deepEqual(guide.next, { action: "find" });

    // 1. Find data.
    const found = await say(client, "lbb_datasets", {
      ...guide.next,
      media: "image/",
    });
    const source = found.data.sources[0];
    assert.equal(source.kind, "files");
    assert.equal(source.media, "image/png");
    assert.equal(source.count, 2);
    assert.match(source.rights_hint, /trainable unless marked/);
    const pages = source.sample as { name: string; sha256: string }[];
    assert.equal(pages.length, 2);

    // 2. Bring it in: examples_save takes the items. No write has gone out yet.
    assert.equal(double.seen.filter((seen) => seen.method !== "GET").length, 0);

    // 3. Make the dataset.
    const made = await say(client, "lbb_datasets_manage", {
      action: "datasets_create",
      name: "Session set",
      template: "vision.measure",
      origin: "restricted",
    });
    const ds = made.data.id as string;
    assert.match(ds, /^ds_/);
    assert.equal(made.data.profile.rev, 1);
    assert.equal(made.data.labels.length, 3);
    shownToUser.push(made.console!);
    assert.equal(
      made.console,
      `https://cloud.littlebigbrain.com/#/e/staging/g/g/evals/datasets/${ds}/label?queue=todo`,
    );

    // 4. The agent saves the items itself and a person confirms the labels.
    const saved = await say(client, "lbb_datasets_manage", {
      action: "examples_save",
      id: ds,
      examples: pages.map((page, index) => ({
        key: page.name.replace(/\.png$/, ""),
        status: "todo",
        position: index,
        slots: [
          {
            name: "page",
            file: page.sha256,
            media: "image/png",
            width: 2000,
            height: 3000,
          },
        ],
        annotations: [
          {
            id: "f1",
            target: { slot: "page" },
            body: { kind: "label", label: "Flow" },
            selector: {
              t: "polyline",
              v: [
                [10, 10],
                [10, 400],
              ],
            },
            uncertain: true,
          },
        ],
      })),
    });
    assert.deepEqual(saved.counts, { saved: 2, created: 2 });
    assert.equal(saved.data.via, "mcp");
    const firstKey = saved.data.saved[0].key as string;
    assert.equal(saved.next?.action, "example");
    assert.equal(saved.next?.example, firstKey);

    // 5. People confirm: one console link per rater.
    const requested = await say(client, "lbb_datasets_manage", {
      action: "review_request",
      id: ds,
      queue: "uncertain",
      raters: ["me"],
    });
    assert.equal(requested.data.count, 2);
    assert.equal(requested.data.raters[0].rater, "me");
    shownToUser.push(requested.data.raters[0].console);

    // 6. Check progress: the queue, then one example at standard detail (selector types).
    const queue = await say(client, "lbb_datasets", { ...requested.next });
    assert.equal(queue.data.queue, "uncertain");
    assert.equal(queue.data.count, 2);
    const example = await say(client, "lbb_datasets", {
      ...saved.next,
      detail: "standard",
    });
    assert.equal(example.data.annotations[0].selector, "polyline");
    assert.equal(example.data.annotations[0].via, "mcp");
    assert.equal(example.data.annotations[0].uncertain, true);
    assert.ok(
      !JSON.stringify(example).includes("[[10,10]"),
      "no geometry at standard",
    );
    const progress = await say(client, "lbb_datasets", {
      action: "dataset",
      id: ds,
    });
    assert.equal(progress.data.examples.total, 2);
    assert.equal(progress.data.queues.uncertain, 2);
    shownToUser.push(progress.console!);

    // Every link the agent shows is a full console URL with the environment.
    for (const link of shownToUser)
      assert.match(
        link,
        /^https:\/\/cloud\.littlebigbrain\.com\/#\/e\/staging\/g\/g\/evals\/datasets\/ds_/,
      );
  } finally {
    await client.close();
  }
});

test("the same loop runs on a dataset of another domain with no change", async () => {
  const double = examplesDouble();
  double.datasets.clear();
  const client = await connect(double.fetch);
  try {
    const made = await say(client, "lbb_datasets_manage", {
      action: "datasets_create",
      name: "Cells",
      profile: {
        v: 1,
        slots: [{ name: "image", type: "image", required: true }],
        labels: [
          { name: "Live cell", selectors: ["point"], slot: "image" },
          { name: "Dead cell", selectors: ["point"], slot: "image" },
        ],
        raters: { count: 1, blind: false, adjudication: "none" },
        tasks: [],
      },
      origin: "public_permissive",
    });
    assert.deepEqual(made.data.labels, [
      { name: "Live cell", code: 1 },
      { name: "Dead cell", code: 2 },
    ]);
    const saved = await say(client, "lbb_datasets_manage", {
      action: "examples_save",
      id: "Cells",
      examples: [
        {
          key: "well-a1",
          status: "done",
          slots: [{ name: "image", file: "c".repeat(64) }],
          annotations: [
            {
              id: "c1",
              body: { kind: "label", label: "Live cell" },
              selector: { t: "point", v: [4, 5] },
            },
          ],
        },
      ],
    });
    assert.equal(saved.counts?.created, 1);
    const dataset = await say(client, "lbb_datasets", {
      action: "dataset",
      id: "Cells",
    });
    assert.equal(dataset.data.examples.total, 1);
    assert.equal(dataset.data.origin, "public_permissive");
  } finally {
    await client.close();
  }
});
