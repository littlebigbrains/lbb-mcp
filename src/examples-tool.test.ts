import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  BOXES,
  PLANS,
  PLAN_PROFILE,
  SHELF,
  examplesDouble,
  type DoubleFile,
  type ExamplesDouble,
} from "./examples-double.js";
import {
  NEVER_CUT_FIELDS,
  capAnswer,
  consoleUrl,
  environmentOfEndpoint,
} from "./examples-answer.js";
import { itemData } from "./examples-views.js";
import { connect, ok, sent, type Sent } from "./test-support.js";

type Reply = {
  summary: string;
  data: any;
  counts?: Record<string, number>;
  truncated?: boolean;
  next?: Record<string, any>;
  console?: string;
  error?: {
    type: string;
    code: string;
    message: string;
    param: string | null;
    request_id: string | null;
    doc_url: string | null;
    status: number | null;
    details?: any;
  };
};

async function setup() {
  const double = examplesDouble();
  const client = await connect(double.fetch);
  return { double, client };
}

/** One tool call: the text the client reads, and the parsed answer. */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0]!.text;
  const reply = JSON.parse(text) as Reply;
  return { result, text, reply, isError: result.isError === true };
}

const read = (client: Client, args: Record<string, unknown>) =>
  call(client, "lbb_datasets", args);
const manage = (client: Client, args: Record<string, unknown>) =>
  call(client, "lbb_datasets_manage", args);

const writes = (double: ExamplesDouble) =>
  double.seen.filter((seen) => seen.method !== "GET");

test("the three tools are registered with titles, annotations and flat actions", async () => {
  const { client } = await setup();
  try {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    for (const name of [
      "lbb_datasets",
      "lbb_datasets_manage",
      "lbb_datasets_delete",
    ]) {
      const tool = byName[name];
      assert.ok(tool, name);
      assert.ok(tool.title && tool.title.length <= 40, name);
      assert.ok(name.length <= 64);
    }
    assert.equal(byName.lbb_datasets!.annotations?.readOnlyHint, true);
    assert.equal(
      byName.lbb_datasets_manage!.annotations?.destructiveHint,
      true,
    );
    assert.equal(
      byName.lbb_datasets_delete!.annotations?.destructiveHint,
      true,
    );
    const schema = (name: string) =>
      byName[name]!.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      };
    assert.deepEqual(schema("lbb_datasets").properties.action?.enum, [
      "guide",
      "find",
      "datasets",
      "dataset",
      "items",
      "item",
      "queue",
      "profile",
      "measurements",
      "export",
      "versions",
      "version",
      "policy_check",
      "classification_report",
      "route_comparison_estimate",
    ]);
    assert.deepEqual(schema("lbb_datasets_manage").properties.action?.enum, [
      "datasets_create",
      "profile_update",
      "items_save",
      "review_request",
      "adjudicate",
      "version_create",
      "rights_draft",
      "upload",
      "import",
      "route_comparison",
    ]);
    // Only actions with a server route are in the tools: no stub answers not_available.
    for (const stub of ["release", "render"])
      assert.ok(!(stub in schema("lbb_datasets").properties), stub);
    // The measurement and the export format are arguments of the read tool, which has the route.
    for (const argument of ["measurement", "format"])
      assert.ok(argument in schema("lbb_datasets").properties, argument);
    for (const stub of [
      "grant",
      "prohibit",
      "experiment",
      "arm",
      "prediction",
      "value",
      "fix",
    ])
      assert.ok(!(stub in schema("lbb_datasets_manage").properties), stub);
    assert.deepEqual(schema("lbb_datasets_delete").properties.target?.enum, [
      "dataset",
    ]);
    for (const name of [
      "lbb_datasets",
      "lbb_datasets_manage",
      "lbb_datasets_delete",
    ])
      assert.doesNotMatch(
        byName[name]!.description ?? "",
        /not.available|not_available|come later|later server version/i,
        name,
      );
    // The evals tools send the labelled-item datasets to the dataset tools, and nowhere else.
    for (const name of ["lbb_evals", "lbb_evals_manage"]) {
      const text = byName[name]!.description ?? "";
      assert.match(text, /lbb_datasets and lbb_datasets_manage/, name);
      assert.doesNotMatch(text, /lbb_examples/, name);
    }
    // `action`, `graph` and `detail` each name one argument of the tool, nothing else.
    for (const name of Object.keys(byName).filter((n) =>
      n.startsWith("lbb_datasets"),
    )) {
      const keys = Object.keys(schema(name).properties);
      assert.equal(
        keys.filter((key) => /^(action|graph|detail)$/.test(key)).length,
        keys.includes("action") ? 3 : 2,
        name,
      );
    }
    // The actions of a later server version are not in the tool yet.
    for (const later of [
      "train_estimate",
      "propose_estimate",
      "lineage",
      "models",
    ])
      assert.ok(
        !schema("lbb_datasets").properties.action?.enum?.includes(later),
        later,
      );
  } finally {
    await client.close();
  }
});

test("compact answers are one line of JSON under 2,000 characters", async () => {
  const { client } = await setup();
  try {
    const calls: [string, Record<string, unknown>][] = [
      ["guide", {}],
      ["find", { media: "application/pdf" }],
      ["datasets", {}],
      ["dataset", { id: PLANS }],
      ["dataset", { id: SHELF }],
      ["items", { id: PLANS }],
      ["items", { id: PLANS, queue: "disagree" }],
      ["item", { id: PLANS, item: "plan-03-p0" }],
      ["item", { id: PLANS, item: "plan-03-p0", history: true }],
      ["queue", { id: PLANS, queue: "disagree" }],
      ["profile", { id: PLANS }],
    ];
    for (const [action, args] of calls) {
      const { text, reply, isError, result } = await read(client, {
        action,
        ...args,
      });
      assert.equal(isError, false, `${action}: ${text}`);
      assert.ok(!text.includes("\n"), `${action} is one line`);
      assert.ok(text.length < 2_000, `${action} has ${text.length} characters`);
      assert.deepEqual(result.structuredContent, reply, action);
      assert.ok(reply.summary.length > 0 && reply.summary.length < 400, action);
    }
  } finally {
    await client.close();
  }
});

test("every answer about an object has a console URL; guide and find have none (M16)", async () => {
  const { client } = await setup();
  try {
    for (const action of ["guide", "find"]) {
      const { reply } = await read(client, { action });
      assert.equal(reply.console, undefined, action);
    }
    const links: Record<string, string | undefined> = {};
    for (const [key, args] of Object.entries({
      datasets: { action: "datasets" },
      dataset: { action: "dataset", id: PLANS },
      items: { action: "items", id: PLANS, queue: "todo" },
      item: { action: "item", id: PLANS, item: "plan-03-p0" },
      queue: { action: "queue", id: PLANS, queue: "disagree" },
      profile: { action: "profile", id: PLANS },
    })) {
      links[key] = (await read(client, args)).reply.console;
    }
    for (const [key, link] of Object.entries(links))
      assert.match(
        link ?? "",
        /^https:\/\/cloud\.littlebigbrain\.com\/#\/g\/g\/evals\//,
        key,
      );
    assert.equal(
      links.dataset,
      `https://cloud.littlebigbrain.com/#/g/g/evals/datasets/${PLANS}`,
    );
    assert.equal(
      links.item,
      `https://cloud.littlebigbrain.com/#/g/g/evals/datasets/${PLANS}/label?item=plan-03-p0`,
    );
    assert.equal(
      links.queue,
      `https://cloud.littlebigbrain.com/#/g/g/evals/datasets/${PLANS}/label?queue=disagree`,
    );
  } finally {
    await client.close();
  }
});

test("a console link names the environment when the host knows it", async () => {
  const double = examplesDouble();
  const client = await connect(double.fetch, { consoleEnvironment: "staging" });
  try {
    const { reply } = await read(client, { action: "dataset", id: PLANS });
    assert.equal(
      reply.console,
      `https://cloud.littlebigbrain.com/#/e/staging/g/g/evals/datasets/${PLANS}`,
    );
    assert.equal(
      consoleUrl(
        { environment: "a-b", graph: "main" },
        "/evals/datasets/ds_1/label",
        {
          queue: "todo",
          item: "plan 3",
        },
      ),
      "https://cloud.littlebigbrain.com/#/e/a-b/g/main/evals/datasets/ds_1/label?queue=todo&item=plan%203",
    );
    assert.equal(
      environmentOfEndpoint("https://ab12cd--staging.db.eu.littlebigbrain.com"),
      "staging",
    );
    assert.equal(environmentOfEndpoint("http://localhost:8080"), undefined);
  } finally {
    await client.close();
  }
});

test("detail levels show what M14 says: selector types at standard, geometry and judgment ids at full", async () => {
  const { client } = await setup();
  try {
    const args = { action: "item", id: PLANS, item: "plan-03-p0" };
    const compact = await read(client, args);
    const standard = await read(client, { ...args, detail: "standard" });
    const full = await read(client, { ...args, detail: "full" });
    for (const reply of [compact, standard, full])
      assert.equal(reply.isError, false, reply.text);
    // compact: counts, no geometry, no judgment id
    assert.equal(compact.reply.data.annotations.total, 3);
    assert.deepEqual(compact.reply.data.annotations.by_name, {
      scale: 1,
      Flow: 1,
      Valve: 1,
    });
    assert.ok(!compact.text.includes("812.4"), "no geometry");
    assert.ok(!compact.text.includes("polyline"), "no selector type");
    assert.ok(!compact.text.includes("j42-f1"), "no judgment id");
    // a blind dataset: the caller's own two judgments only
    assert.deepEqual(compact.reply.data.judgments, { total: 2, raters: 1 });
    // standard: selector types, still no geometry and no judgment id
    assert.ok(standard.text.includes('"selector":"polyline"'));
    assert.ok(standard.text.includes('"selector":"point"'));
    assert.ok(!standard.text.includes("812.4"));
    assert.ok(!standard.text.includes("j42-f1"));
    assert.ok(!standard.text.includes("j42-r2"));
    // full: geometry, judgment ids, derived_from
    assert.ok(full.text.includes("812.4"));
    assert.ok(full.text.includes("j42-f1"));
    assert.ok(full.text.includes('"derived_from":["j42-f1","j57-f1"]'));
    assert.deepEqual(full.reply.data.annotations[1].selector, {
      t: "polyline",
      v: [
        [812.4, 1020],
        [812.4, 2210.5],
      ],
    });
    // the slot: a File as a name and a size
    assert.deepEqual(
      {
        file: compact.reply.data.slots[0].file,
        bytes: compact.reply.data.slots[0].bytes,
      },
      { file: "plan-03.png", bytes: 1_200_000 },
    );
    assert.match(compact.reply.data.rev, /^rv_[0-9a-f]{24}$/);
  } finally {
    await client.close();
  }
});

test("the labels of a dataset are never cut: 64 labels at compact", async () => {
  const { client, double } = await setup();
  try {
    const labels = Array.from({ length: 64 }, (_, index) => ({
      name: `Label ${index + 1}`,
      selectors: ["box"],
      slot: "photo",
    }));
    const made = await manage(client, {
      action: "datasets_create",
      name: "Many labels",
      profile: { ...PLAN_PROFILE, labels },
    });
    assert.equal(made.isError, false, made.text);
    assert.equal(made.reply.data.labels.length, 64);
    assert.deepEqual(made.reply.data.labels[63], {
      name: "Label 64",
      code: 64,
    });
    const dataset = await read(client, {
      action: "dataset",
      id: made.reply.data.id,
    });
    assert.equal(dataset.reply.data.labels.length, 64);
    assert.equal(dataset.reply.data.labels[0].code, 1);
    // a list of 64 labels is the one field that may pass the budget of about 2,000 characters
    assert.ok(dataset.text.length < 4_000, String(dataset.text.length));
    const standard = await read(client, {
      action: "profile",
      id: made.reply.data.id,
      detail: "standard",
    });
    assert.equal(standard.reply.data.labels.length, 64);
    assert.deepEqual(standard.reply.data.labels[0].selectors, ["box"]);
    void double;
  } finally {
    await client.close();
  }
});

test("the cap cuts long strings first and never the fields M2 names", () => {
  const long = "x".repeat(30_000);
  const answer = {
    summary: "s",
    data: {
      note: long,
      other: [long, long],
      labels: [{ name: long }],
      policy: { reasons: [long] },
      rights: long,
      dropped: { reasons: long },
      excluded: [long],
      test_only: [long],
    },
  };
  const capped = capAnswer(answer, { limit: 500_000 });
  assert.equal(
    JSON.stringify(capped),
    JSON.stringify(answer),
    "under the cap nothing changes",
  );
  const cut = capAnswer(
    {
      ...answer,
      data: { ...answer.data, note: long.repeat(3), other: [long.repeat(3)] },
    },
    { limit: 80_000 },
  );
  assert.equal(cut.truncated, true);
  assert.equal(cut.next?.detail, "full");
  assert.match(String((cut.data.note as string).slice(-20)), /cut/);
  for (const field of NEVER_CUT_FIELDS)
    assert.ok(
      !JSON.stringify(cut.data[field]).includes("[cut"),
      `${field} is not cut`,
    );
  // the six never-cut fields of 30,000 characters pass the cap together: the largest give way
  // to the command that reads them, and the ones kept are whole
  assert.ok(JSON.stringify(cut).length <= 80_000);
  const omitted = NEVER_CUT_FIELDS.filter((field) =>
    JSON.stringify(cut.data[field]).includes("omitted"),
  );
  assert.ok(omitted.length >= 1 && omitted.length < NEVER_CUT_FIELDS.length);
  // a never-cut field alone over the cap gives a fetch command instead
  const huge = capAnswer(
    { summary: "s", data: { labels: [{ name: long.repeat(10) }], keep: "ok" } },
    {
      limit: 80_000,
      fetch: { labels: "GET /v1/evals/datasets/report?id=ds_1" },
    },
  );
  assert.deepEqual(
    (huge.data.labels as { fetch: string }).fetch,
    "GET /v1/evals/datasets/report?id=ds_1",
  );
  assert.equal(huge.truncated, true);
  assert.equal(huge.data.keep, "ok");
});

test("next holds the exact arguments of the next call, and a page follows a page (M18)", async () => {
  const { client } = await setup();
  try {
    const first = await read(client, {
      action: "items",
      id: PLANS,
      limit: 1,
    });
    assert.equal(first.reply.data.items.length, 1);
    assert.equal(first.reply.data.has_more, true);
    assert.deepEqual(first.reply.next, {
      action: "items",
      id: PLANS,
      cursor: first.reply.data.next_cursor,
      limit: 1,
    });
    const keys = [first.reply.data.items[0].key];
    let next: Record<string, unknown> | undefined = first.reply.next;
    while (next?.cursor) {
      const page = await read(client, next);
      keys.push(page.reply.data.items[0].key);
      next = page.reply.next?.cursor ? page.reply.next : undefined;
    }
    assert.deepEqual(keys, ["plan-01-p0", "plan-03-p0", "plan-02-p0"]);
    // the last page points at the next step: reading the first item
    const last = await read(client, {
      action: "items",
      id: PLANS,
      queue: "disagree",
    });
    assert.deepEqual(last.reply.next, {
      action: "item",
      id: PLANS,
      item: "plan-03-p0",
    });
    // the graph argument is kept in a next call
    const graphed = await read(client, {
      action: "items",
      id: PLANS,
      limit: 1,
      graph: "other",
    });
    assert.equal(graphed.reply.next?.graph, "other");
  } finally {
    await client.close();
  }
});

test("items filters by queue, resolved, status, label and split, and says where a split is read from", async () => {
  const { client, double } = await setup();
  try {
    const disagree = await read(client, {
      action: "items",
      id: PLANS,
      queue: "disagree",
    });
    assert.deepEqual(
      disagree.reply.data.items.map(
        (row: { key: string; resolved: boolean }) => [row.key, row.resolved],
      ),
      [["plan-03-p0", false]],
    );
    const resolved = await read(client, {
      action: "items",
      id: PLANS,
      queue: "disagree",
      resolved: true,
    });
    assert.deepEqual(resolved.reply.data.items, []);
    const uncertain = await read(client, {
      action: "items",
      id: PLANS,
      queue: "uncertain",
    });
    assert.deepEqual(
      uncertain.reply.data.items.map((row: { key: string }) => row.key),
      ["plan-02-p0"],
    );
    const done = await read(client, {
      action: "items",
      id: PLANS,
      status: "done",
      label: "Valve",
    });
    assert.deepEqual(
      done.reply.data.items.map((row: { key: string }) => row.key),
      ["plan-03-p0"],
    );
    const split = await read(client, {
      action: "items",
      id: PLANS,
      split: "unassigned",
    });
    assert.equal(split.reply.data.split_from, "live");
    assert.match(split.reply.summary, /split is the one set on the live item/);
    const last = double.seen.at(-1)!;
    assert.equal(last.query.split, "unassigned");
  } finally {
    await client.close();
  }
});

test("a dataset is read by its name as well as its id", async () => {
  const { client } = await setup();
  try {
    const byName = await read(client, {
      action: "dataset",
      id: "Shelf photos",
    });
    assert.equal(byName.isError, false, byName.text);
    assert.equal(byName.reply.data.id, SHELF);
    const missing = await read(client, { action: "dataset", id: "No such" });
    assert.equal(missing.reply.error?.code, "invalid_request");
    assert.equal(missing.reply.error?.param, "id");
    const boxes = await read(client, { action: "dataset", id: BOXES });
    assert.equal(boxes.reply.error?.code, "invalid_request");
    assert.match(
      boxes.reply.error?.message ?? "",
      /kind "boxes", not a dataset of labelled items/,
    );
  } finally {
    await client.close();
  }
});

test("the dataset answer holds the whole label list, the raters, the queues and the agreement", async () => {
  const { client } = await setup();
  try {
    const { reply } = await read(client, { action: "dataset", id: PLANS });
    assert.deepEqual(reply.data.labels, [
      { name: "Flow", code: 1 },
      { name: "Return", code: 2 },
      { name: "Valve", code: 3 },
    ]);
    assert.deepEqual(reply.data.raters, {
      count: 2,
      blind: true,
      adjudication: "majority",
    });
    assert.deepEqual(reply.data.queues, {
      todo: 1,
      disagree: 1,
      uncertain: 1,
      audit: 2,
      proposals: 0,
    });
    assert.equal(reply.data.agreement.judged, 1);
    assert.equal(reply.data.items.total, 3);
    assert.equal(reply.data.profile.rev, 1);
    assert.deepEqual(reply.data.profile.slots, ["page:image"]);
    assert.equal(reply.data.profile.tasks[0].id, "trace");
    assert.equal(reply.data.not_available, undefined);
    assert.equal(reply.data.rights.origin, "synthetic");
    assert.deepEqual(reply.next, {
      action: "items",
      id: PLANS,
      queue: "disagree",
    });
    // the same call on a dataset of another domain: no plan word is needed
    const shelf = await read(client, { action: "dataset", id: SHELF });
    assert.deepEqual(shelf.reply.data.labels, [
      { name: "Cola", code: 1 },
      { name: "Juice", code: 2 },
    ]);
    assert.equal(shelf.reply.data.raters.blind, false);
  } finally {
    await client.close();
  }
});

test("datasets lists datasets of labelled items with counts and the others read only", async () => {
  const { client } = await setup();
  try {
    const { reply } = await read(client, { action: "datasets" });
    const rows = reply.data.datasets as Record<string, any>[];
    assert.equal(rows.length, 3);
    const plans = rows.find((row) => row.id === PLANS)!;
    assert.equal(plans.kind, "examples");
    assert.equal(plans.items.total, 3);
    assert.equal(plans.items.status.done, 2);
    const boxes = rows.find((row) => row.id === BOXES)!;
    assert.deepEqual(
      { kind: boxes.kind, read_only: boxes.read_only, items: boxes.items },
      { kind: "boxes", read_only: true, items: 12 },
    );
    assert.equal(reply.counts?.labelled, 2);
  } finally {
    await client.close();
  }
});

test("item history lists the commits, and as_of_commit_seq reads one commit", async () => {
  const { client } = await setup();
  try {
    const history = await read(client, {
      action: "item",
      id: PLANS,
      item: "plan-03-p0",
      history: true,
    });
    assert.deepEqual(history.reply.data.commits[0], {
      seq: 41,
      at: "2026-12-09T10:30:00Z",
      added: 12,
      removed: 0,
    });
    const pinned = await read(client, {
      action: "item",
      id: PLANS,
      item: "plan-03-p0",
      as_of_commit_seq: 12,
    });
    assert.equal(pinned.isError, false);
  } finally {
    await client.close();
  }
});

test("a blind dataset shows only the caller's judgments, and the queue says so", async () => {
  const { client } = await setup();
  try {
    const example = await read(client, {
      action: "item",
      id: PLANS,
      item: "plan-03-p0",
      detail: "full",
    });
    // the double answers account:42's two judgments only
    assert.equal(example.reply.data.judgments.length, 2);
    assert.ok(
      example.reply.data.judgments.every(
        (row: { rater: string }) => row.rater === "account:42",
      ),
    );
    const queue = await read(client, {
      action: "queue",
      id: PLANS,
      queue: "disagree",
    });
    assert.equal(queue.reply.data.blind, true);
    assert.match(queue.reply.summary, /raters are blind/);
    assert.equal(queue.reply.data.count, 1);
  } finally {
    await client.close();
  }
});

test("profile reads the revision, and full gives no SHACL inline (M7)", async () => {
  const { client } = await setup();
  try {
    const full = await read(client, {
      action: "profile",
      id: PLANS,
      detail: "full",
    });
    assert.equal(full.reply.data.json.v, 1);
    assert.equal(full.reply.data.shacl.available, false);
    assert.ok(!full.text.includes("sh:NodeShape"));
    const earlier = await read(client, {
      action: "profile",
      id: PLANS,
      rev: 2,
    });
    assert.equal(earlier.isError, true);
    assert.equal(earlier.reply.error?.code, "invalid_request");
    assert.equal(earlier.reply.error?.param, "rev");
    assert.match(
      earlier.reply.error?.message ?? "",
      /only the current revision, 1/,
    );
  } finally {
    await client.close();
  }
});

test("an action with no server route is refused by the schema and sends nothing", async () => {
  const { client, double } = await setup();
  try {
    for (const [name, args] of [
      ["lbb_datasets", { action: "releases", id: PLANS }],
      ["lbb_datasets", { action: "release", id: PLANS }],
      ["lbb_datasets", { action: "policy_check", rights_action: "train" }],
      ["lbb_datasets_manage", { action: "upload", id: PLANS }],
      ["lbb_datasets_manage", { action: "import", id: PLANS }],
      ["lbb_datasets_manage", { action: "propose", id: PLANS }],
      ["lbb_datasets_manage", { action: "verdict", id: PLANS }],
      ["lbb_datasets_manage", { action: "release_create", id: PLANS }],
      ["lbb_datasets_manage", { action: "rights_draft", id: PLANS }],
      ["lbb_datasets_delete", { target: "release", id: PLANS }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
    }
    assert.equal(double.seen.length, 0);
  } finally {
    await client.close();
  }
});

test("an error of the server passes through unchanged, with its reasons", async () => {
  const { client, double } = await setup();
  try {
    double.enabled = false;
    const off = await read(client, { action: "items", id: PLANS });
    assert.equal(off.isError, true);
    assert.equal(off.reply.error?.code, "examples_not_enabled");
    assert.equal(off.reply.error?.status, 409);
    assert.equal(off.reply.error?.type, "conflict_error");
    assert.equal(off.reply.error?.request_id, "req_test");
    assert.equal(
      off.reply.error?.doc_url,
      "https://docs.littlebigbrain.com/sdks/errors/#examples_not_enabled",
    );
    double.enabled = true;
    const refused = await manage(client, {
      action: "items_save",
      id: PLANS,
      items: [
        {
          key: "plan-09",
          status: "done",
          annotations: [{ id: "a1", body: { kind: "label", label: "Pipe" } }],
        },
      ],
    });
    assert.equal(refused.isError, true);
    assert.equal(refused.reply.error?.code, "example_invalid");
    assert.equal(refused.reply.error?.status, 400);
    assert.deepEqual(refused.reply.error?.details, [
      {
        example: "plan-09",
        annotation: "a1",
        path: "body.label",
        message: "unknown label",
        code: "label_unknown",
      },
    ]);
  } finally {
    await client.close();
  }
});

/** Everything the double holds, as text: a refused call leaves it as it was. */
const stateOf = (double: ExamplesDouble) =>
  JSON.stringify(
    [...double.datasets.entries()].map(([id, ds]) => [
      id,
      ds.record,
      [...ds.examples.entries()],
      [...ds.adjudication.entries()],
      [...ds.settled],
    ]),
  );

/** What every action says while the server has examples datasets off, or has no examples routes. */
function assertUnavailable(
  { reply, isError, text }: { reply: Reply; isError: boolean; text: string },
  label: string,
  kind: "off" | "older",
) {
  assert.equal(isError, true, `${label}: ${text}`);
  assert.ok(!text.includes("\n"), `${label}: one line`);
  const error = reply.error!;
  assert.equal(
    error.code,
    kind === "off" ? "examples_not_enabled" : "not_found",
  );
  assert.equal(error.status, kind === "off" ? 409 : 404, label);
  assert.equal(error.request_id, "req_test", label);
  assert.match(error.message, /nothing was read or written/i, label);
  assert.match(error.message, /Retrying does not help/, label);
  assert.match(
    error.message,
    kind === "off"
      ? /LBB_EXAMPLES_DATASETS.*not switched on/s
      : /older version.*no routes for datasets of labelled items|no routes for datasets of labelled items.*older version/s,
    label,
  );
  // The words are plain: no domain word, no route table.
  assert.ok(!/take-?off|drawing|plan\b|scale/i.test(error.message), label);
}

const ACTIONS_OFF: [string, Record<string, unknown>][] = [
  ["lbb_datasets", { action: "dataset", id: PLANS }],
  ["lbb_datasets", { action: "items", id: PLANS }],
  ["lbb_datasets", { action: "items", id: PLANS, queue: "disagree" }],
  ["lbb_datasets", { action: "item", id: PLANS, item: "plan-03-p0" }],
  [
    "lbb_datasets",
    { action: "item", id: PLANS, item: "plan-03-p0", history: true },
  ],
  ["lbb_datasets", { action: "queue", id: PLANS, queue: "todo" }],
  ["lbb_datasets", { action: "profile", id: PLANS }],
  [
    "lbb_datasets_manage",
    {
      action: "datasets_create",
      name: "Off set",
      template: "vision.measure",
      idempotency_key: "off-1",
    },
  ],
  [
    "lbb_datasets_manage",
    {
      action: "profile_update",
      id: PLANS,
      profile: PLAN_PROFILE,
      expected_rev: 1,
    },
  ],
  [
    "lbb_datasets_manage",
    {
      action: "items_save",
      id: PLANS,
      items: [{ key: "k-1", status: "todo" }],
    },
  ],
  [
    "lbb_datasets_manage",
    {
      action: "review_request",
      id: PLANS,
      queue: "todo",
      raters: ["me"],
      blind: true,
    },
  ],
  [
    "lbb_datasets_manage",
    { action: "adjudicate", id: PLANS, item: "plan-03-p0" },
  ],
];

test("with the server's examples setting off, every action that reads or writes answers one clear error and writes nothing", async () => {
  const double = examplesDouble();
  const asked: string[] = [];
  const client = await connect(double.fetch, undefined, (params) => {
    asked.push(params.message);
    return { action: "accept", content: { confirm: true } };
  });
  try {
    const before = stateOf(double);
    double.enabled = false;
    for (const [tool, args] of ACTIONS_OFF) {
      assertUnavailable(
        await call(client, tool, args),
        `${tool} ${String(args.action)}`,
        "off",
      );
    }
    // The delete reads the dataset first: it asks nobody and deletes nothing.
    assertUnavailable(
      await call(client, "lbb_datasets_delete", {
        target: "dataset",
        id: PLANS,
      }),
      "lbb_datasets_delete dataset",
      "off",
    );
    assert.deepEqual(asked, []);
    assert.equal(stateOf(double), before, "the server holds what it held");
    assert.ok(
      writes(double).every((seen) => seen.path.startsWith("/v1/evals/")),
      "a write is only an attempt on an examples route",
    );
    assert.ok(double.datasets.has(PLANS));
    // A save refused before any request (a bad argument) keeps its own error.
    const bad = await manage(client, { action: "items_save", id: PLANS });
    assert.equal(bad.isError, true);
    assert.equal(bad.reply.error?.code, "invalid_request");
    // The server comes back on: the same call works, nothing was cached.
    double.enabled = true;
    const again = await read(client, { action: "dataset", id: PLANS });
    assert.equal(again.isError, false, again.text);
  } finally {
    await client.close();
  }
});

test("with the setting off, the actions that need no examples route still answer, and a dataset by name says why it is missing", async () => {
  const { client, double } = await setup();
  try {
    double.enabled = false;
    // guide and find send no examples request.
    const guide = await read(client, { action: "guide" });
    assert.equal(guide.isError, false, guide.text);
    assert.equal(guide.reply.data.state.datasets.length, 0);
    const find = await read(client, { action: "find" });
    assert.equal(find.isError, false, find.text);
    // A list leaves out the examples datasets, as the server does; the other kinds stay.
    const list = await read(client, { action: "datasets" });
    assert.equal(list.isError, false, list.text);
    assert.ok(
      list.reply.data.datasets.every((row: any) => row.kind !== "examples"),
    );
    assert.ok(list.reply.data.datasets.some((row: any) => row.id === BOXES));
    // A list from a node that has the setting on, a counts read by a node that has it off:
    // the list still answers, and the row has no counts.
    double.enabled = true;
    double.refuse.set("GET /v1/evals/datasets/get", {
      status: 409,
      error: {
        type: "conflict_error",
        code: "examples_not_enabled",
        message: "off",
        param: null,
        request_id: "req_test",
        doc_url: null,
      },
    });
    const mixed = await read(client, { action: "datasets" });
    assert.equal(mixed.isError, false, mixed.text);
    assert.match(
      mixed.reply.summary,
      /counts of 1 dataset of labelled items are not shown/,
    );
    assert.ok(
      mixed.reply.data.datasets.some(
        (row: any) => row.kind === "examples" && row.items === undefined,
      ),
    );
    assert.ok(
      mixed.reply.data.datasets.some(
        (row: any) => row.kind === "examples" && row.items !== undefined,
      ),
    );
    double.enabled = false;
    // By name the dataset cannot be found; the error names the setting.
    const byName = await read(client, { action: "dataset", id: "Plans" });
    assert.equal(byName.isError, true);
    assert.equal(byName.reply.error?.code, "invalid_request");
    assert.match(byName.reply.error?.message ?? "", /examples setting is off/);
    assert.match(byName.reply.error?.message ?? "", /examples_not_enabled/);
    assert.ok(
      double.seen.every((seen) => !/\/examples|profile|report/.test(seen.path)),
      "no examples route was called",
    );
  } finally {
    await client.close();
  }
});

test("a server of an older version has no examples routes: every action says so in plain words", async () => {
  const { client, double } = await setup();
  try {
    const before = stateOf(double);
    double.noRoutes = true;
    for (const [tool, args] of ACTIONS_OFF) {
      // A dataset create with kind examples is refused by an older server as an unknown kind.
      if (args.action === "datasets_create") continue;
      assertUnavailable(
        await call(client, tool, args),
        `${tool} ${String(args.action)}`,
        "older",
      );
    }
    assert.equal(stateOf(double), before, "the server holds what it held");
    // A 404 of another route, such as a graph that does not exist, keeps its own words.
    double.noRoutes = false;
    double.refuse.set("GET /v1/evals/examples", {
      status: 404,
      error: {
        type: "invalid_request_error",
        code: "not_found",
        message: "no route for /v1/other",
        param: null,
        request_id: "req_test",
        doc_url: null,
      },
    });
    const other = await read(client, { action: "items", id: PLANS });
    assert.equal(other.reply.error?.message, "no route for /v1/other");
  } finally {
    await client.close();
  }
});

test("datasets_create makes a dataset from a template, with an idempotency key it echoes", async () => {
  const { client, double } = await setup();
  try {
    const made = await manage(client, {
      action: "datasets_create",
      name: "New plans",
      template: "vision.measure",
      origin: "restricted",
      idempotency_key: "make-1",
    });
    assert.equal(made.isError, false, made.text);
    const sent = writes(double)[0]!;
    assert.deepEqual(sent.body, {
      name: "New plans",
      kind: "examples",
      template: "vision.measure",
      origin: { kind: "restricted" },
    });
    assert.equal(sent.key, "make-1");
    assert.equal(made.reply.data.idempotency_key, "make-1");
    assert.equal(made.reply.data.origin, "restricted");
    assert.deepEqual(
      made.reply.data.labels.map((label: { name: string }) => label.name),
      ["Flow", "Return", "Valve"],
    );
    assert.match(
      made.reply.console ?? "",
      /\/evals\/datasets\/ds_[0-9a-f]{24}\/label\?queue=todo$/,
    );
    assert.equal(made.reply.next?.action, "items_save");
    assert.ok(!made.text.includes("\n") && made.text.length < 2_000);
    // template or profile, one of the two
    const both = await manage(client, {
      action: "datasets_create",
      name: "x",
      template: "vision.measure",
      profile: {},
    });
    assert.equal(both.reply.error?.code, "invalid_request");
    const neither = await manage(client, {
      action: "datasets_create",
      name: "x",
    });
    assert.equal(neither.reply.error?.code, "invalid_request");
    // an idempotency key the tool makes is echoed too
    const auto = await manage(client, {
      action: "datasets_create",
      name: "Auto",
      template: "pref.pairs",
    });
    assert.ok(writes(double).at(-1)!.key);
    assert.equal(auto.reply.data.idempotency_key, writes(double).at(-1)!.key);
  } finally {
    await client.close();
  }
});

test("profile_update checks the revision and passes profile_in_use through", async () => {
  const { client, double } = await setup();
  try {
    const stale = await manage(client, {
      action: "profile_update",
      id: PLANS,
      profile: PLAN_PROFILE,
      expected_rev: 7,
    });
    assert.equal(stale.reply.error?.code, "example_rev_mismatch");
    assert.equal(stale.reply.error?.param, "expected_rev");
    const inUse = await manage(client, {
      action: "profile_update",
      id: PLANS,
      profile: {
        ...PLAN_PROFILE,
        labels: [{ name: "Return", selectors: ["polyline"] }],
      },
      expected_rev: 1,
    });
    assert.equal(inUse.reply.error?.code, "profile_in_use");
    assert.deepEqual(inUse.reply.error?.details, {
      labels: { Flow: 2, Valve: 1 },
    });
    const ok = await manage(client, {
      action: "profile_update",
      id: PLANS,
      profile: {
        ...PLAN_PROFILE,
        labels: [...PLAN_PROFILE.labels, { name: "Pump", selectors: ["box"] }],
      },
      expected_rev: 1,
    });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(ok.reply.data.profile.rev, 2);
    assert.equal(ok.reply.data.labels.length, 4);
    const sent = writes(double).at(-1)!;
    assert.equal(sent.path, "/v1/evals/datasets/profile");
    assert.equal((sent.body as { expected_rev: number }).expected_rev, 1);
    const missing = await manage(client, {
      action: "profile_update",
      id: PLANS,
      profile: {},
    });
    assert.equal(missing.reply.error?.param, "expected_rev");
  } finally {
    await client.close();
  }
});

test("items_save tags the save via mcp, keeps expected_rev and answers the stable ids", async () => {
  const { client, double } = await setup();
  try {
    const read1 = await read(client, {
      action: "item",
      id: PLANS,
      item: "plan-02-p0",
    });
    const rev = read1.reply.data.rev as string;
    const saved = await manage(client, {
      action: "items_save",
      id: "Heating plans",
      items: [
        {
          key: "plan-02-p0",
          status: "done",
          expected_rev: rev,
          slots: [
            {
              name: "page",
              file: "b".repeat(64),
              width: 2000,
              height: 3000,
              media: "image/png",
            },
          ],
          annotations: [
            {
              id: "g-f9",
              body: { kind: "label", label: "Flow" },
              selector: {
                t: "polyline",
                v: [
                  [5, 5],
                  [5, 90],
                ],
              },
              uncertain: true,
            },
            {
              body: { kind: "label", label: "Return" },
              selector: {
                t: "polyline",
                v: [
                  [9, 5],
                  [9, 90],
                ],
              },
            },
          ],
        },
        { key: "plan-10-p0", status: "todo" },
      ],
    });
    assert.equal(saved.isError, false, saved.text);
    const sent = writes(double)[0]!;
    assert.equal((sent.body as { via: string }).via, "mcp");
    assert.equal((sent.body as { dataset: string }).dataset, PLANS);
    assert.ok(sent.key);
    assert.equal(saved.reply.data.idempotency_key, sent.key);
    assert.equal(saved.reply.data.via, "mcp");
    assert.deepEqual(saved.reply.counts, { saved: 2, updated: 1, created: 1 });
    assert.equal(saved.reply.data.saved[0].outcome, "updated");
    assert.equal(saved.reply.data.saved[0].annotation_ids[0], "g-f9");
    assert.match(
      saved.reply.data.saved[0].annotation_ids[1],
      /^an_[0-9a-f]{16}$/,
    );
    assert.equal(saved.reply.data.commit_seq, 41);
    assert.match(saved.reply.summary, /tagged via mcp/);
    // the annotations an agent wrote carry via mcp when the item is read again
    const after = await read(client, {
      action: "item",
      id: PLANS,
      item: "plan-02-p0",
    });
    assert.equal(after.reply.data.annotations.via_mcp, 2);
    // a stale rev is the server's 409, nothing else of the request is written
    const stale = await manage(client, {
      action: "items_save",
      id: PLANS,
      items: [{ key: "plan-02-p0", status: "done", expected_rev: rev }],
    });
    assert.equal(stale.reply.error?.code, "example_rev_mismatch");
    // a held-out item refuses an agent
    const held = await manage(client, {
      action: "items_save",
      id: PLANS,
      items: [{ key: "plan-11", status: "todo", split: "test" }],
    });
    assert.equal(held.reply.error?.details[0].code, "agent_write_on_held_out");
    // more than 50 items never reach the server
    const before = double.seen.length;
    const many = await client.callTool({
      name: "lbb_datasets_manage",
      arguments: {
        action: "items_save",
        id: PLANS,
        items: Array.from({ length: 51 }, (_, index) => ({
          key: `k${index}`,
          status: "todo",
        })),
      },
    });
    assert.equal(many.isError, true);
    assert.equal(double.seen.length, before);
    const none = await manage(client, { action: "items_save", id: PLANS });
    assert.equal(none.reply.error?.param, "items");
  } finally {
    await client.close();
  }
});

test("review_request answers one console link per rater and stores nothing", async () => {
  const { client, double } = await setup();
  try {
    const { reply, isError, text } = await manage(client, {
      action: "review_request",
      id: PLANS,
      queue: "todo",
      raters: ["me", "alice"],
      blind: true,
    });
    assert.equal(isError, false, text);
    assert.equal(reply.data.raters.length, 2);
    assert.deepEqual(reply.data.raters[0], {
      rater: "me",
      console: `https://cloud.littlebigbrain.com/#/g/g/evals/datasets/${PLANS}/label?queue=todo`,
    });
    assert.equal(reply.data.count, 1);
    assert.equal(writes(double).length, 0);
    const wrong = await manage(client, {
      action: "review_request",
      id: PLANS,
      queue: "todo",
      raters: ["me"],
      blind: false,
    });
    assert.equal(wrong.reply.error?.param, "blind");
  } finally {
    await client.close();
  }
});

test("adjudicate runs the rule, or settles the items with an owner pick", async () => {
  const { client, double } = await setup();
  try {
    const before = await manage(client, {
      action: "adjudicate",
      id: PLANS,
      item: "plan-03-p0",
    });
    assert.equal(before.isError, false, before.text);
    assert.equal(before.reply.counts?.waiting, 1);
    assert.ok(!before.text.includes("j42-r2"), "no judgment id at compact");
    assert.deepEqual(before.reply.next, {
      action: "item",
      id: PLANS,
      item: "plan-03-p0",
      detail: "full",
    });
    const picked = await manage(client, {
      action: "adjudicate",
      id: PLANS,
      item: "plan-03-p0",
      pick: ["j42-r2"],
      detail: "full",
    });
    assert.equal(picked.reply.data.adjudication.resolved, true);
    assert.equal(picked.reply.counts?.waiting, 0);
    assert.deepEqual((writes(double).at(-1)!.body as { pick: string[] }).pick, [
      "j42-r2",
    ]);
    // the item now leaves the disagree queue as resolved
    const queue = await read(client, {
      action: "items",
      id: PLANS,
      queue: "disagree",
      resolved: true,
    });
    assert.deepEqual(
      queue.reply.data.items.map((row: { key: string }) => row.key),
      ["plan-03-p0"],
    );
  } finally {
    await client.close();
  }
});

test("lbb_datasets_delete asks the person first and sends nothing when they decline", async () => {
  const double = examplesDouble();
  const asked: string[] = [];
  const client = await connect(double.fetch, undefined, (params) => {
    asked.push(params.message);
    return { action: "accept", content: { confirm: asked.length > 1 } };
  });
  try {
    const declined = await call(client, "lbb_datasets_delete", {
      target: "dataset",
      id: SHELF,
    });
    assert.equal(declined.reply.error?.code, "approval_declined");
    assert.equal(writes(double).length, 0);
    assert.match(asked[0] ?? "", /Delete the dataset "Shelf photos"/);
    assert.match(asked[0] ?? "", /with its 2 items/);
    assert.match(asked[0] ?? "", /facts stay in the graph's history/);
    const approved = await call(client, "lbb_datasets_delete", {
      target: "dataset",
      id: SHELF,
    });
    assert.equal(approved.isError, false, approved.text);
    assert.deepEqual(approved.reply.data.deleted, true);
    assert.deepEqual(
      writes(double).map((seen) => [seen.method, seen.path, seen.query.id]),
      [["DELETE", "/v1/evals/datasets", SHELF]],
    );
    assert.ok(!double.datasets.has(SHELF));
  } finally {
    await client.close();
  }
});

test("lbb_datasets_delete is refused when the client cannot ask", async () => {
  const { client, double } = await setup();
  try {
    const refused = await call(client, "lbb_datasets_delete", {
      target: "dataset",
      id: SHELF,
    });
    assert.equal(refused.reply.error?.code, "approval_required");
    assert.equal(writes(double).length, 0);
    assert.equal(double.seen.length, 0, "nothing is read or sent");
  } finally {
    await client.close();
  }
});

test("find lists Files by type and the box datasets, with a rights hint", async () => {
  const { client } = await setup();
  try {
    const { reply, isError } = await read(client, {
      action: "find",
      media: "application/pdf",
    });
    assert.equal(isError, false);
    const files = (reply.data.sources as Record<string, any>[]).filter(
      (source) => source.kind === "files",
    );
    assert.equal(files.length, 1);
    assert.equal(files[0]!.media, "application/pdf");
    assert.equal(files[0]!.count, 2);
    assert.equal(files[0]!.bytes, 6_100_000);
    assert.deepEqual(files[0]!.sample, [
      { name: "contract.pdf", sha256: "e".repeat(64) },
      { name: "spec.pdf", sha256: "f".repeat(64) },
    ]);
    assert.match(files[0]!.rights_hint, /trainable unless marked/);
    assert.equal(files[0]!.import, undefined);
    assert.equal(files[0]!.import_available, undefined);
    const sources = await read(client, { action: "find", kinds: ["dataset"] });
    assert.deepEqual(
      sources.reply.data.sources.map(
        (source: { id: string; dataset_kind: string }) => [
          source.id,
          source.dataset_kind,
        ],
      ),
      [[BOXES, "boxes"]],
    );
  } finally {
    await client.close();
  }
});

/** `count` image Files with distinct names and hashes, in the order the double lists them. */
function imageFiles(count: number): DoubleFile[] {
  return Array.from({ length: count }, (_, index) => ({
    sha256: index.toString(16).padStart(64, "0"),
    name: `img-${String(index).padStart(4, "0")}.png`,
    content_type: "image/png",
    bytes: 1_000,
  }));
}

/** The `GET /v1/files` requests of a double, in order. */
const fileLists = (double: ExamplesDouble) =>
  double.seen.filter(
    (seen) => seen.method === "GET" && seen.path === "/v1/files",
  );

/** The Files sources of a find answer. */
const fileSources = (reply: Reply) =>
  (reply.data.sources as Record<string, any>[]).filter(
    (source) => source.kind === "files",
  );

test("find reads at most 600 File records a call, in pages of 200, and answers a cursor", async () => {
  const { client, double } = await setup();
  try {
    double.files = imageFiles(1200);
    const { reply, isError } = await read(client, {
      action: "find",
      media: "image/",
    });
    assert.equal(isError, false);
    const lists = fileLists(double);
    assert.equal(lists.length, 3, "three pages at most");
    for (const seen of lists)
      assert.ok(
        Number(seen.query.limit) <= 200,
        `a page of ${seen.query.limit} Files`,
      );
    assert.equal(reply.data.scanned_files, 600);
    assert.equal(fileSources(reply)[0]!.count, 600);
    assert.equal(reply.data.more_files, true);
    assert.equal(typeof reply.data.next_cursor, "string");
    assert.deepEqual(reply.next, {
      action: "find",
      media: "image/",
      cursor: reply.data.next_cursor,
    });
    assert.match(reply.summary, /600 files read in this call/);
    assert.match(reply.summary, /More files follow/);
  } finally {
    await client.close();
  }
});

test("following next of a find reads every File once, and the datasets only in the first answer", async () => {
  const { client, double } = await setup();
  try {
    double.files = imageFiles(1200);
    const replies: Reply[] = [];
    let args: Record<string, unknown> = { action: "find", media: "image/" };
    for (let step = 0; step < 5; step += 1) {
      const { reply, isError } = await read(client, args);
      assert.equal(isError, false);
      replies.push(reply);
      if (!reply.next) break;
      args = reply.next;
    }
    assert.equal(replies.length, 2, "1,200 Files take two calls");
    const counted = replies.reduce(
      (sum, reply) =>
        sum + fileSources(reply).reduce((n, source) => n + source.count, 0),
      0,
    );
    assert.equal(counted, 1200);
    assert.deepEqual(
      replies.map((reply) => reply.data.scanned_files),
      [600, 600],
    );
    // Each page starts where the page before ended: no File is read twice or skipped.
    assert.deepEqual(
      fileLists(double).map((seen) => seen.query.after),
      [undefined, "fl.200", "fl.400", "fl.600", "fl.800", "fl.1000"],
    );
    assert.equal(
      double.seen.filter(
        (seen) => seen.method === "GET" && seen.path === "/v1/evals/datasets",
      ).length,
      1,
      "the datasets are listed once",
    );
    const kindsOf = (reply: Reply) =>
      new Set(
        (reply.data.sources as { kind: string }[]).map((source) => source.kind),
      );
    assert.ok(kindsOf(replies[0]!).has("dataset"));
    assert.ok(!kindsOf(replies[1]!).has("dataset"));
    assert.equal(replies[1]!.data.more_files, undefined);
    assert.equal(replies[1]!.data.next_cursor, undefined);
    assert.equal(replies[1]!.next, undefined);
  } finally {
    await client.close();
  }
});

test("find stops before a page once its time budget is spent, and answers a cursor", async () => {
  const double = examplesDouble();
  double.files = imageFiles(1200);
  let clock = 1_800_000_000_000;
  const served = double.fetch;
  // Each page of Files takes 10 s: the second ends at 20 s, past the 15 s budget.
  double.fetch = async (input, init) => {
    const response = await served(input, init);
    if (new URL(input).pathname === "/v1/files") clock += 10_000;
    return response;
  };
  const client = await connect(double.fetch);
  const now = mock.method(Date, "now", () => clock);
  try {
    const { reply, isError } = await read(client, {
      action: "find",
      media: "image/",
    });
    assert.equal(isError, false);
    assert.equal(fileLists(double).length, 2, "no third page after 20 s");
    assert.equal(reply.data.scanned_files, 400);
    assert.equal(reply.data.more_files, true);
    assert.equal(reply.data.next_cursor, "fl.400");
    assert.deepEqual(reply.next, {
      action: "find",
      media: "image/",
      cursor: "fl.400",
    });
  } finally {
    now.mock.restore();
    await client.close();
  }
});

test("find with a cursor and no Files in kinds is refused before anything is read", async () => {
  const { client, double } = await setup();
  try {
    const { reply } = await read(client, {
      action: "find",
      kinds: ["dataset"],
      cursor: "fl.200",
    });
    assert.equal(reply.error?.code, "invalid_request");
    assert.equal(reply.error?.param, "cursor");
    assert.equal(double.seen.length, 0);
  } finally {
    await client.close();
  }
});

test("guide gives the loop in six lines and the next call for the state", async () => {
  const { client } = await setup();
  try {
    const { reply } = await read(client, { action: "guide" });
    assert.equal(reply.data.loop.length, 6);
    assert.deepEqual(
      reply.data.state.datasets.map((d: { id: string }) => d.id),
      [PLANS, SHELF],
    );
    assert.deepEqual(reply.next, { action: "dataset", id: PLANS });
    assert.equal(reply.data.available, undefined);
    assert.equal(reply.data.not_available, undefined);
    assert.doesNotMatch(
      JSON.stringify(reply.data.loop),
      /lbb_examples|come later/,
    );
  } finally {
    await client.close();
  }
});

test("items_save sends the properties of the item itself, and item reads them back", async () => {
  const { client, double } = await setup();
  try {
    const saved = await manage(client, {
      action: "items_save",
      id: PLANS,
      items: [
        {
          key: "plan-11",
          status: "done",
          properties: { size: "DN 25", floor: "2" },
        },
      ],
    });
    assert.equal(saved.isError, false, saved.text);
    const sent = writes(double).at(-1)!;
    assert.deepEqual(sent.body.examples[0].properties, {
      size: "DN 25",
      floor: "2",
    });
    const got = await read(client, {
      action: "item",
      id: PLANS,
      item: "plan-11",
    });
    assert.equal(got.isError, false, got.text);
    assert.deepEqual(got.reply.data.properties, { size: "DN 25", floor: "2" });
    assert.ok(got.text.length <= 2_000, "still one short line at compact");
  } finally {
    await client.close();
  }
});

test("an item with a save in parts that is open shows it, at every detail", () => {
  const read = {
    object: "example",
    dataset: PLANS,
    id: "ex_1",
    rev: "rv_1",
    me: "key:7",
    saving: { save: "sv_1", done: 1, parts: 3 },
    example: { key: "plan-12", status: "todo" },
  } as unknown as Parameters<typeof itemData>[0];
  for (const detail of ["compact", "standard", "full"] as const) {
    const { data } = itemData(read, detail, { offset: 0, size: 10 });
    assert.deepEqual(data.saving, { save: "sv_1", done: 1, parts: 3 }, detail);
  }
  const plain = itemData(
    { ...read, saving: undefined } as unknown as Parameters<typeof itemData>[0],
    "compact",
    { offset: 0, size: 10 },
  );
  assert.equal("saving" in plain.data, false);
});

// ---- measurements and their export -------------------------------------------------

const PROFILE_WITH_MEASUREMENTS = {
  ...PLAN_PROFILE,
  scale: { unit: "m" },
  measurements: [
    {
      id: "length",
      quantity: "length",
      labels: ["Flow", "Return"],
      group_by: ["group", "label"],
    },
    { id: "valves", quantity: "count", labels: ["Valve"], group_by: ["group"] },
  ],
};

function measured(over: Record<string, unknown> = {}) {
  return {
    object: "measurements",
    dataset: PLANS,
    profile_rev: 1,
    measurement: "length",
    quantity: "length",
    group_by: ["group", "label"],
    labels: ["Flow", "Return"],
    unit: "m",
    scaled: true,
    commit_seq: 41,
    complete: true,
    account: {
      examples: 3,
      measured: 3,
      not_done: { todo: 0, in_progress: 0, skipped: 0 },
      saving: 0,
      invalid: 0,
      uncalibrated: 0,
      uncalibrated_examples: 0,
      left_out: [],
    },
    total_groups: 2,
    groups: [
      {
        key: { group: "Level 0", label: "Flow" },
        value: 12.5,
        examples: 2,
        annotations: 4,
      },
      {
        key: { group: "Level 1", label: "Return" },
        value: 3,
        examples: 1,
        annotations: 1,
      },
    ],
    ...over,
  };
}

const INCOMPLETE = {
  complete: false,
  account: {
    examples: 6,
    measured: 3,
    not_done: { todo: 2, in_progress: 0, skipped: 1 },
    saving: 0,
    invalid: 0,
    uncalibrated: 3,
    uncalibrated_examples: 3,
    left_out: [
      { example: "plan-03-p0-t00", reason: "uncalibrated" },
      { example: "plan-03-p0-t01", reason: "uncalibrated" },
      { example: "plan-09-c0", reason: "uncalibrated" },
      { example: "plan-10-c0", reason: "uncalibrated" },
    ],
  },
};

async function withMeasurements(over: Record<string, unknown> = {}) {
  const { double, client } = await setup();
  double.datasets.get(PLANS)!.record.profile = PROFILE_WITH_MEASUREMENTS;
  double.measurements.set(`${PLANS}:length`, measured(over));
  return { double, client };
}

test("classification_report binds the two submitted Files to the requested version, never promotion", async () => {
  const args = {
    action: "classification_report",
    id: PLANS,
    version: "rel_" + "a".repeat(24),
    root_digest: "blake3:" + "a".repeat(64),
    graph_epoch: "18446744073709551615",
    task: "route+A & tier=β#2",
    graph: "diagnostics",
    baseline_sha256: "a".repeat(64),
    candidate_sha256: "b".repeat(64),
  };
  const double = examplesDouble();
  double.capabilities.push("examples_classification_report_v1");
  let calls = 0;
  const client = await connect(async (input, init) => {
    const url = new URL(input);
    if (url.pathname !== "/v1/evals/examples/classification-report")
      return double.fetch(input, init);
    calls++;
    assert.equal(init?.method, "GET");
    assert.equal(init?.body, undefined);
    assert.equal(url.searchParams.get("graph"), args.graph);
    assert.equal(url.searchParams.get("dataset"), PLANS);
    assert.equal(url.searchParams.has("tier"), false);
    assert.equal(url.searchParams.get("release"), args.version);
    for (const field of [
      "root_digest",
      "graph_epoch",
      "task",
      "baseline_sha256",
      "candidate_sha256",
    ] as const)
      assert.equal(url.searchParams.get(field), args[field]);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () =>
        JSON.stringify({
          dataset: PLANS,
          release: args.version,
          root_digest: args.root_digest,
          graph_epoch: args.graph_epoch,
          task: args.task,
          split: "test",
          attribution: "unverified",
          promotion_eligible: false,
          ci_low: null,
          baseline: { sha256: args.baseline_sha256 },
          candidate: {
            sha256: calls === 1 ? args.candidate_sha256 : args.baseline_sha256,
          },
        }),
    };
  });
  try {
    assert.ok((await read(client, { ...args, version: "latest" })).isError);
    const result = await read(client, args);
    assert.equal(result.isError, false, result.text);
    assert.match(result.reply.summary, /unverified/);
    assert.equal(result.reply.data.promotion_eligible, false);
    assert.ok((await read(client, args)).isError);
    double.capabilities = [];
    const missing = await read(client, { ...args, graph: "older" });
    assert.equal(missing.reply.error?.code, "capability_missing");
    assert.match(
      missing.reply.error?.message ?? "",
      /examples_classification_report_v1/,
    );
    assert.equal(calls, 2);
  } finally {
    await client.close();
  }
});

const routeSource = {
  id: PLANS,
  version: "rel_" + "a".repeat(24),
  model: "mdl_" + "b".repeat(24),
  root_digest: "blake3:" + "c".repeat(64),
  graph_epoch: "18446744073709551615",
};
const routeSplit = {
  dataset: PLANS,
  release: routeSource.version,
  root_digest: routeSource.root_digest,
  graph_epoch: routeSource.graph_epoch,
};
const routeEstimate = {
  object: "examples_route_comparison_estimate",
  ...routeSplit,
  diagnostic_only: true,
  qualifies: false,
  test_rows: 12,
  overlapping_test_rows: 0,
  verified_training_sources: 2,
  destination: "gpu_pod",
  processor: "gpu-eu",
  spend: {
    baseline_ceiling_verified: false,
    gpu_time_separate: true,
    baseline_estimated_micro_usd: 24,
    candidate_per_call_micro_usd: 1,
    candidate_estimated_micro_usd: 12,
    estimated_micro_usd: 36,
  },
  suggested_stop_micro_usd: 10000,
  estimate_digest: "d".repeat(64),
  baseline: { provider: "typesafe", model: "jev-latest", effort: null },
  candidate: {
    model: routeSource.model,
    base_sha256: "1".repeat(64),
    config_sha256: "2".repeat(64),
    adapter_sha256: "3".repeat(64),
  },
};
const routePins = {
  expected_jev: routeEstimate.baseline,
  pins: routeEstimate.candidate,
  expected_estimate_digest: routeEstimate.estimate_digest,
  stop_micro_usd: routeEstimate.suggested_stop_micro_usd,
};
const routeReport = {
  ...routeSplit,
  diagnostic_only: true,
  qualifies: false,
  metrics: { accuracy_delta: -0.1 },
  spend: { actual_micro_usd: 12 },
};
const routePath = "/v1/evals/examples/route-comparison";
const routeCapability = "examples_route_comparison_v1";
const routeScope = {
  graph: "plans",
  environment: "staging",
  detail: "standard",
};
const previewArgs = {
  action: "route_comparison",
  ...routeSource,
  ...routeScope,
};

async function routeSession(capable = true) {
  const calls: Sent[] = [];
  const asked: string[] = [];
  const state = {
    approve: true,
    status: 200,
    estimate: structuredClone(routeEstimate),
    result: { ...routeReport },
  };
  const client = await connect(
    async (input, init) => {
      const request = sent({ input, init: init ?? {} });
      calls.push(request);
      if (request.path === "/version")
        return ok({ capabilities: capable ? [routeCapability] : [] });
      if (request.path === `${routePath}/estimate`) return ok(state.estimate);
      assert.equal(request.path, routePath);
      if (state.status === 0) throw new TypeError("lost comparison response");
      if (state.status === 200) return ok(state.result);
      const code =
        state.status === 409
          ? "route_comparison_estimate_changed"
          : "unavailable";
      return {
        ok: false,
        status: state.status,
        text: async () =>
          JSON.stringify({
            error: {
              code,
              message: "Comparison unavailable",
              request_id: "req_1",
            },
          }),
      };
    },
    { environmentArgument: "Which environment", consoleEnvironment: "staging" },
    (params) => {
      asked.push(params.message);
      return { action: "accept", content: { confirm: state.approve } };
    },
    { form: {} },
    { maxRetries: 3 },
  );
  return { client, calls, asked, state };
}

function routePosts(calls: Sent[]) {
  // Scoped SDK clients may check /version. No source resolution or other HTTP is allowed.
  for (const c of calls.filter((c) => c.path === "/version"))
    assert.equal(c.method, "GET");
  return calls.filter((c) => c.path !== "/version");
}
const routePost = (suffix: string, body: unknown) => ({
  method: "POST",
  path: routePath + suffix,
  body,
  query: {
    graph: routeScope.graph,
    expected_graph_epoch: routeSource.graph_epoch,
  },
  key: undefined,
});
const estimatePost = routePost("/estimate", {
  ...routeSplit,
  model: routeSource.model,
});

test("route_comparison_estimate returns the full free estimate and sends the agent to a manage preview before approval", async () => {
  const { client, calls, asked, state } = await routeSession();
  try {
    const args = { ...previewArgs, action: "route_comparison_estimate" };
    const { reply, isError, text } = await read(client, args);
    assert.equal(isError, false, text);
    assert.deepEqual(reply.data, routeEstimate);
    assert.match(reply.summary, /Diagnostic only.*qualifies: false/i);
    assert.match(reply.summary, /Jev ceiling is unverified/);
    assert.match(reply.summary, /GPU pod time is billed separately/);
    assert.match(reply.summary, /lbb_datasets_manage.*before asking/);
    assert.deepEqual(reply.next, {
      ...previewArgs,
      dry_run: true,
      stop_micro_usd: routePins.stop_micro_usd,
    });
    assert.deepEqual(routePosts(calls), [estimatePost]);
    state.estimate.spend.gpu_time_separate = false;
    assert.doesNotMatch(
      (await read(client, args)).reply.summary,
      /GPU pod time/,
    );
    assert.deepEqual(asked, []);
  } finally {
    await client.close();
  }
});

test("route comparisons refuse malformed or missing frozen selectors without any HTTP, and require the capability", async () => {
  const { client, calls, asked } = await routeSession(false);
  try {
    for (const [tool, action] of [
      ["lbb_datasets", "route_comparison_estimate"],
      ["lbb_datasets_manage", "route_comparison"],
    ] as const) {
      for (const change of [
        { id: "Plans" },
        { id: "ds_123" },
        { version: "latest" },
        { model: "route" },
        { model: "mdl_" + "A".repeat(24) },
        { root_digest: "blake3:" + "F".repeat(64) },
        { graph_epoch: "18446744073709551616" },
        { graph_epoch: "01" },
        ...Object.keys(routeSource).map((k) => ({ [k]: undefined })),
      ]) {
        const result = await client.callTool({
          name: tool,
          arguments: { ...previewArgs, action, ...change },
        });
        assert.equal(result.isError, true, JSON.stringify(change));
      }
      assert.deepEqual(calls, []);
      if (tool === "lbb_datasets_manage") {
        for (const stop_micro_usd of [0, -1, 1.5, 100_000_001]) {
          const result = await client.callTool({
            name: tool,
            arguments: { ...previewArgs, action, stop_micro_usd },
          });
          assert.equal(result.isError, true);
        }
        assert.deepEqual(calls, []);
      }
      const missing = await call(client, tool, { ...previewArgs, action });
      assert.equal(missing.reply.error?.code, "capability_missing");
      assert.ok(missing.reply.error?.message.includes(routeCapability));
      assert.deepEqual(routePosts(calls), []);
      calls.length = 0;
    }
    assert.deepEqual(asked, []);
  } finally {
    await client.close();
  }
});

test("route_comparison preview only estimates, defaults to dry_run and binds every pin and the chosen stop", async () => {
  const { client, calls, asked } = await routeSession();
  try {
    for (const extra of [{}, { dry_run: true, stop_micro_usd: 100_000_000 }]) {
      const preview = await manage(client, { ...previewArgs, ...extra });
      assert.equal(preview.isError, false, preview.text);
      const confirm = preview.reply.data.confirm;
      assert.match(confirm, /^cf_[a-f0-9]{24}$/);
      assert.deepEqual(preview.reply.data, {
        dry_run: true,
        estimate: routeEstimate,
        unpinned: false,
        confirm,
      });
      assert.deepEqual(preview.reply.next, {
        ...previewArgs,
        ...routePins,
        stop_micro_usd: extra.stop_micro_usd ?? routePins.stop_micro_usd,
        dry_run: false,
        confirm,
      });
      for (const phrase of [
        /qualifies: false/,
        /never switches live routing/,
        /Jev ceiling is unverified/,
        /stops further calls/,
        /GPU pod time is billed separately/,
        /non-idempotent/,
      ])
        assert.match(preview.reply.summary, phrase);
      assert.deepEqual(routePosts(calls), [estimatePost]);
      calls.length = 0;
    }
    assert.deepEqual(asked, []);
  } finally {
    await client.close();
  }
});

test("invalid diagnostic or spend flags never lead to a route comparison confirmation", async () => {
  const { client, state, calls, asked } = await routeSession();
  try {
    for (const flags of [
      { diagnostic_only: false },
      { qualifies: true },
      { spend: { ...routeEstimate.spend, baseline_ceiling_verified: true } },
    ]) {
      state.estimate = { ...routeEstimate, ...flags };
      assert.ok((await manage(client, previewArgs)).isError);
      assert.ok(
        (
          await read(client, {
            ...previewArgs,
            action: "route_comparison_estimate",
          })
        ).isError,
      );
      assert.deepEqual(routePosts(calls), [estimatePost, estimatePost]);
      calls.length = 0;
    }
    assert.deepEqual(asked, []);
  } finally {
    await client.close();
  }
});

test("a paid route comparison refuses missing or altered confirmation fields before approval and HTTP", async () => {
  const { client, calls, asked } = await routeSession();
  try {
    const next = (await manage(client, previewArgs)).reply.next!;
    calls.length = 0;
    for (const change of [
      ...["confirm", ...Object.keys(routePins)].map((k) => ({
        [k]: undefined,
      })),
      { confirm: "cf_" + "0".repeat(24) },
      { expected_estimate_digest: "4".repeat(64) },
      { pins: { ...routePins.pins, adapter_sha256: "4".repeat(64) } },
      { stop_micro_usd: 1 },
      { expected_jev: { ...routePins.expected_jev, model: "different" } },
      { model: "mdl_" + "f".repeat(24) },
      { graph_epoch: "0" },
      { graph: "elsewhere" },
    ]) {
      const result = await manage(client, { ...next, ...change });
      assert.equal(result.reply.error?.code, "invalid_request", result.text);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(asked, []);
  } finally {
    await client.close();
  }
});

test("declining the paid route comparison stops before any HTTP; approval dispatches the exact request once", async () => {
  const { client, calls, asked, state } = await routeSession();
  try {
    const next = (await manage(client, previewArgs)).reply.next!;
    calls.length = 0;
    state.approve = false;
    assert.equal(
      (await manage(client, next)).reply.error?.code,
      "approval_declined",
    );
    assert.deepEqual(calls, []);
    assert.equal(asked.length, 1);
    for (const text of [
      routeSource.id,
      routeSource.version,
      routeSource.model,
      `stop_micro_usd: ${routePins.stop_micro_usd}`,
      "Diagnostic only",
      "Jev ceiling is unverified",
      "non-idempotent",
    ])
      assert.ok(asked[0]!.includes(text), text);
    state.approve = true;
    const result = await manage(client, next);
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.reply.data, routeReport);
    assert.equal(asked.length, 2);
    assert.deepEqual(routePosts(calls), [
      routePost("", { ...routeSplit, ...routePins }),
    ]);
  } finally {
    await client.close();
  }
});

test("paid route comparison never retries a lost response or 503, preserves a stale estimate 409, and refuses qualifying results", async () => {
  const { client, calls, asked, state } = await routeSession();
  try {
    const next = (await manage(client, previewArgs)).reply.next!;
    for (const status of [0, 503, 409, 200]) {
      state.status = status;
      state.result.qualifies = true;
      calls.length = 0;
      const { reply, isError } = await manage(client, next);
      assert.ok(isError);
      assert.deepEqual(routePosts(calls), [
        routePost("", { ...routeSplit, ...routePins }),
      ]);
      if (status === 200)
        assert.equal(reply.error?.code, "route_comparison_result_invalid");
      else if (status === 0)
        assert.match(reply.error?.message ?? "", /lost comparison response/);
      else assert.equal(reply.error?.status, status);
      if (status === 409) {
        assert.equal(reply.error?.code, "route_comparison_estimate_changed");
        assert.equal(reply.error?.request_id, "req_1");
        assert.match(
          reply.error?.message ?? "",
          /Preview a fresh estimate.*get new approval/,
        );
      }
    }
    assert.equal(asked.length, 4);
  } finally {
    await client.close();
  }
});

test("measurements reads one page at one commit and says what it left out", async () => {
  const { double, client } = await withMeasurements(INCOMPLETE);
  try {
    const { text, reply, isError } = await read(client, {
      action: "measurements",
      id: PLANS,
      measurement: "length",
    });
    assert.equal(isError, false, text);
    assert.ok(!text.includes("\n"));
    assert.ok(text.length < 2_500, `${text.length} characters`);
    // The capability is read first, then the route; both with the dataset and the measurement.
    const paths = double.seen.map((seen) => seen.path);
    assert.ok(
      paths.indexOf("/version") < paths.indexOf("/v1/evals/measurements"),
    );
    const asked = double.seen.find(
      (seen) => seen.path === "/v1/evals/measurements",
    )!;
    assert.equal(asked.query.dataset, PLANS);
    assert.equal(asked.query.measurement, "length");
    assert.equal(asked.query.limit, "15");
    assert.equal(asked.query.version, undefined);
    // The answer says it is not complete, and why, in the summary and in the data.
    assert.match(reply.summary, /NOT complete/);
    assert.match(reply.summary, /3 gold shapes in 3 items have no calibration/);
    assert.match(reply.summary, /3 items not done are never measured/);
    assert.match(reply.summary, /commit 41/);
    assert.equal(reply.data.complete, false);
    assert.equal(reply.data.unit, "m");
    assert.equal(reply.data.scaled, true);
    assert.equal(reply.data.commit_seq, 41);
    assert.deepEqual(reply.data.groups[0], {
      key: { group: "Level 0", label: "Flow" },
      value: 12.5,
      items: 2,
      annotations: 4,
    });
    const account = reply.data.account;
    assert.equal(account.items, 6);
    assert.equal(account.uncalibrated_shapes, 3);
    assert.equal(account.uncalibrated_items, 3);
    assert.deepEqual(account.not_done, { todo: 2, in_progress: 0, skipped: 1 });
    // Compact names three of the four items left out, and counts the rest.
    assert.equal(account.left_out.length, 3);
    assert.equal(account.left_out_more, 1);
    assert.deepEqual(account.left_out[0], {
      item: "plan-03-p0-t00",
      reason: "uncalibrated",
    });
    assert.equal(reply.counts?.groups, 2);
    assert.match(reply.console ?? "", new RegExp(`/evals/datasets/${PLANS}`));
    // At standard every item left out is named.
    const standard = await read(client, {
      action: "measurements",
      id: PLANS,
      measurement: "length",
      detail: "standard",
    });
    assert.equal(standard.reply.data.account.left_out.length, 4);
    assert.equal(standard.reply.data.account.left_out_more, undefined);
  } finally {
    await client.close();
  }
});

test("a complete measurement says so, and pages follow next at the same commit", async () => {
  const { client, double } = await withMeasurements();
  try {
    const many = Array.from({ length: 40 }, (_, n) => ({
      key: { group: `G${String(n).padStart(2, "0")}`, label: "Flow" },
      value: n,
      examples: 1,
      annotations: 1,
    }));
    double.measurements.set(
      `${PLANS}:length`,
      measured({ groups: many, total_groups: 40 }),
    );
    const first = await read(client, {
      action: "measurements",
      id: PLANS,
      measurement: "length",
    });
    assert.match(
      first.reply.summary,
      /Complete: every done item and gold shape is in/,
    );
    assert.equal(first.reply.data.groups.length, 15);
    assert.equal(first.reply.data.has_more, true);
    assert.ok(first.text.length < 2_500, `${first.text.length} characters`);
    const next = first.reply.next!;
    assert.equal(next.action, "measurements");
    assert.equal(next.cursor, first.reply.data.next_cursor);
    assert.equal(next.measurement, "length");
    const second = await read(client, { ...next });
    assert.equal(second.reply.data.groups[0].key.group, "G15");
    assert.equal(second.reply.data.commit_seq, first.reply.data.commit_seq);
    const last = await read(client, {
      action: "measurements",
      id: PLANS,
      measurement: "length",
      cursor: "m1.30",
    });
    assert.equal(last.reply.data.has_more, false);
    assert.equal(last.reply.next, undefined);
  } finally {
    await client.close();
  }
});

test("the dataset names the measurements of its profile; a profile with several needs a name", async () => {
  const { client } = await withMeasurements();
  try {
    const { reply } = await read(client, { action: "dataset", id: PLANS });
    assert.deepEqual(reply.data.measurements, [
      { id: "length", quantity: "length", group_by: ["group", "label"] },
      { id: "valves", quantity: "count", group_by: ["group"] },
    ]);
    const missing = await read(client, { action: "measurements", id: PLANS });
    assert.equal(missing.isError, true);
    assert.equal(missing.reply.error?.code, "invalid_request");
    assert.equal(missing.reply.error?.param, "measurement");
    assert.match(missing.reply.error?.message ?? "", /length, valves/);
    // No dataset of that name or id: a 404 is an error, never an empty measurement.
    const gone = await read(client, {
      action: "measurements",
      id: "ds_1765263999999d4e5f6a7b8c9",
      measurement: "length",
    });
    assert.equal(gone.isError, true);
    assert.equal(gone.reply.error?.status, 404);
  } finally {
    await client.close();
  }
});

test("export passes the server csv through whole, with the completeness in the summary", async () => {
  // The text the server made: the tool passes it through, whole and unchanged.
  const serverCsv =
    "group,label,value,unit,examples,annotations,complete\r\n'=1+1,Flow,1,m,1,1,false\r\nLevel 1,Return,3,m,1,1,false\r\n";
  const { client, double } = await withMeasurements({
    ...INCOMPLETE,
    csv: serverCsv,
    groups: [
      {
        key: { group: "=1+1", label: "Flow" },
        value: 1,
        examples: 1,
        annotations: 1,
      },
      {
        key: { group: "Level 1", label: "Return" },
        value: 3,
        examples: 1,
        annotations: 1,
      },
    ],
  });
  try {
    const { reply, isError, text } = await read(client, {
      action: "export",
      id: PLANS,
      measurement: "length",
      format: "measurements_csv",
    });
    assert.equal(isError, false, text);
    assert.equal(reply.data.csv, serverCsv);
    assert.equal(reply.data.rows, 2);
    assert.equal(reply.data.complete, false);
    assert.match(reply.summary, /NOT complete/);
    assert.match(reply.summary, /formula injection/);
    const asked = double.seen.find(
      (seen) => seen.path === "/v1/evals/measurements",
    )!;
    assert.equal(asked.query.format, "measurements_csv");
    assert.equal(asked.query.limit, undefined);
    assert.equal(asked.query.cursor, undefined);
    // The export names its format, and takes no page.
    for (const args of [
      { id: PLANS, measurement: "length" },
      {
        id: PLANS,
        measurement: "length",
        format: "measurements_csv",
        limit: 5,
      },
      {
        id: PLANS,
        measurement: "length",
        format: "measurements_csv",
        cursor: "m1.1",
      },
    ]) {
      const refused = await read(client, { action: "export", ...args });
      assert.equal(refused.isError, true);
      assert.equal(refused.reply.error?.code, "invalid_request");
      // The parameter named is the one that is wrong.
      assert.equal(
        refused.reply.error?.param,
        "limit" in args ? "limit" : "cursor" in args ? "cursor" : "format",
      );
    }
  } finally {
    await client.close();
  }
});

test("an export too large for one answer is not sent, never cut", async () => {
  const { client, double } = await withMeasurements();
  try {
    const many = Array.from({ length: 2_500 }, (_, n) => ({
      key: { group: `Group number ${n}`, label: "Flow" },
      value: n,
      examples: 1,
      annotations: 1,
    }));
    const header = "group,label,value,unit,examples,annotations,complete\r\n";
    double.measurements.set(
      `${PLANS}:length`,
      measured({
        groups: many,
        total_groups: many.length,
        csv:
          header +
          many
            .map((g) => `${g.key.group},Flow,${g.value},m,1,1,true\r\n`)
            .join(""),
      }),
    );
    const { reply, text, isError } = await read(client, {
      action: "export",
      id: PLANS,
      measurement: "length",
      format: "measurements_csv",
    });
    assert.equal(isError, false, text);
    assert.equal(reply.data.csv, undefined);
    assert.equal(reply.data.rows, 2_500);
    assert.ok(reply.data.characters > 60_000);
    assert.equal(reply.truncated, undefined);
    assert.match(reply.summary, /too large for one answer, so it is not sent/);
    assert.equal(reply.next?.action, "measurements");
    assert.ok(text.length < 3_000, `${text.length} characters`);
  } finally {
    await client.close();
  }
});

test("a server of an older version answers capability_missing, not no data and not a 404", async () => {
  const { client, double } = await withMeasurements();
  try {
    double.capabilities = [];
    for (const args of [
      { action: "measurements", id: PLANS, measurement: "length" },
      {
        action: "export",
        id: PLANS,
        measurement: "length",
        format: "measurements_csv",
      },
    ]) {
      double.seen.length = 0;
      const { reply, isError } = await read(client, args);
      assert.equal(isError, true);
      assert.equal(reply.error?.code, "capability_missing");
      assert.equal(reply.error?.status, null);
      assert.match(reply.error?.message ?? "", /evals_measurements_v1/);
      assert.match(reply.error?.message ?? "", /older version/);
      assert.match(reply.error?.message ?? "", /nothing was read/);
      // Only the capability was asked: the route was never called.
      assert.ok(
        double.seen.every((seen) => seen.path !== "/v1/evals/measurements"),
      );
    }
  } finally {
    await client.close();
  }
});

test("the setting off and mixed units keep the server's own words and codes", async () => {
  const { client, double } = await withMeasurements();
  try {
    double.measurements.set(`${PLANS}:length`, {
      ...measured(),
      refuse: {
        code: "measurement_units_mixed",
        message: "the sum would add values in different units (EUR, USD)",
      },
    });
    const mixed = await read(client, {
      action: "measurements",
      id: PLANS,
      measurement: "length",
    });
    assert.equal(mixed.isError, true);
    assert.equal(mixed.reply.error?.code, "measurement_units_mixed");
    assert.equal(mixed.reply.error?.status, 400);
    assert.match(mixed.reply.error?.message ?? "", /EUR, USD/);
    double.enabled = false;
    const off = await read(client, {
      action: "measurements",
      id: PLANS,
      measurement: "length",
    });
    assert.equal(off.isError, true);
    assert.equal(off.reply.error?.code, "examples_not_enabled");
    assert.equal(off.reply.error?.status, 409);
    assert.match(off.reply.error?.message ?? "", /nothing was read or written/);
  } finally {
    await client.close();
  }
});
