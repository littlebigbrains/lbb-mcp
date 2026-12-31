import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { PLANS } from "./examples-double.js";
import {
  UPLOAD_TOKEN,
  versionsDouble,
  type VersionsDouble,
} from "./examples-versions-double.js";
import type { McpToolCallEvent } from "./query-observer.js";
import { connect } from "./test-support.js";

type Reply = {
  summary: string;
  data: any;
  counts?: Record<string, number>;
  truncated?: boolean;
  next?: Record<string, any>;
  console?: string;
  fetch?: unknown;
  error?: {
    type: string;
    code: string;
    message: string;
    param: string | null;
    status: number | null;
    details?: any;
  };
};

async function setup(
  options?: Parameters<typeof connect>[1],
  elicit?: Parameters<typeof connect>[2],
) {
  const double = versionsDouble();
  const client = await connect(double.fetch, options, elicit);
  return { double, client };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0]!.text;
  return {
    result,
    text,
    reply: JSON.parse(text) as Reply,
    isError: result.isError === true,
  };
}

const read = (client: Client, args: Record<string, unknown>) =>
  call(client, "lbb_datasets", args);
const manage = (client: Client, args: Record<string, unknown>) =>
  call(client, "lbb_datasets_manage", args);

/** The requests that are not reads, and not a preview. */
const written = (double: VersionsDouble) =>
  double.seen.filter(
    (seen) => seen.method !== "GET" && seen.body?.dry_run !== true,
  );

const SHA = "a".repeat(64);
const SHA_B = "b".repeat(64);

/** Preview a version, and answer the arguments of the write that the answer names. */
async function previewCreate(
  client: Client,
  extra: Record<string, unknown> = {},
) {
  const preview = await manage(client, {
    action: "version_create",
    id: PLANS,
    name: "v1",
    ...extra,
  });
  assert.equal(preview.isError, false, preview.text);
  return preview;
}

/** The write that a preview names: its next arguments, with any change a test makes. */
const writeOf = (
  client: Client,
  preview: Awaited<ReturnType<typeof previewCreate>>,
  change: Record<string, unknown> = {},
) => manage(client, { ...preview.reply.next!, ...change });

// ---- reads ----------------------------------------------------------------------

test("versions and version are in the read tool, and rights_draft, version_create, upload and import in the write tool", async () => {
  const { client } = await setup();
  try {
    const { tools } = await client.listTools();
    const actions = (name: string) =>
      (
        tools.find((tool) => tool.name === name)!.inputSchema as unknown as {
          properties: { action: { enum: string[] } };
        }
      ).properties.action.enum;
    for (const action of ["versions", "version", "policy_check"])
      assert.ok(actions("lbb_datasets").includes(action), action);
    for (const action of ["version_create", "rights_draft", "upload", "import"])
      assert.ok(actions("lbb_datasets_manage").includes(action), action);
    // No action makes or signs a grant.
    for (const name of [
      "lbb_datasets",
      "lbb_datasets_manage",
      "lbb_datasets_delete",
    ])
      assert.ok(
        !(
          tools.find((tool) => tool.name === name)!.inputSchema as {
            properties: { action?: { enum: string[] } };
          }
        ).properties.action?.enum.some((action) => /sign|grant/.test(action)),
        name,
      );
    const manageTool = tools.find(
      (tool) => tool.name === "lbb_datasets_manage",
    )!;
    assert.match(
      manageTool.description ?? "",
      /No action makes or signs a grant/,
    );
    assert.match(manageTool.description ?? "", /dataset_versions_v1/);
    assert.match(manageTool.description ?? "", /file_upload_url_v1/);
  } finally {
    await client.close();
  }
});

test("versions lists the visible dataset versions, newest first, and says what it does not list", async () => {
  const { client, double } = await setup();
  try {
    double.states = ["visible"];
    const first = await previewCreate(client);
    const made = await writeOf(client, first);
    assert.equal(made.isError, false, made.text);
    // A first read makes it visible in the double.
    const visible = await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    assert.equal(visible.reply.data.graph_epoch, String(double.epoch));
    const list = await read(client, { action: "versions", id: PLANS });
    assert.equal(list.isError, false, list.text);
    assert.equal(list.reply.data.versions.length, 1);
    assert.equal(list.reply.data.versions[0].id, made.reply.data.id);
    assert.deepEqual(list.reply.data.versions[0].by_split, {
      test: 1,
      train: 5,
    });
    assert.match(
      list.reply.summary,
      /queued, building or failed is not listed/,
    );
    assert.deepEqual(list.reply.next, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    assert.equal(list.reply.data.server_limit_reached, undefined);
    const seen = double.seen.find(
      (s) => s.path === "/v1/evals/releases" && s.method === "GET",
    );
    assert.equal(seen?.query.limit, "200");
  } finally {
    await client.close();
  }
});

test("version reads one by id or exact name, and shows the whole policy, test-only and excluded lists at compact detail", async () => {
  const { client, double } = await setup();
  try {
    double.states = ["visible"];
    double.excluded = [
      {
        key: "plan-11-p0",
        reason: "rights",
        action: "evaluate",
        detail: [
          {
            node: `file:${SHA}`,
            policy: "pol_no11",
            rule: 0,
            why: "evaluate is prohibited here",
          },
        ],
      },
    ];
    const preview = await previewCreate(client);
    const made = await writeOf(client, preview);
    const id = made.reply.data.id as string;
    assert.match(id, /^rel_[0-9a-f]{24}$/);
    const byId = await read(client, {
      action: "version",
      id: PLANS,
      version: id,
    });
    assert.equal(byId.isError, false, byId.text);
    const data = byId.reply.data;
    assert.equal(data.state, "visible");
    assert.deepEqual(
      data.policy.map((p: any) => [p.action, p.result, p.policies]),
      [
        ["train", "partial", ["pol_grant07", "pol_no09"]],
        ["evaluate", "permit", []],
      ],
    );
    assert.equal(data.test_only[0].key, "plan-09-c0");
    assert.equal(data.test_only[0].detail[0].policy, "pol_no09");
    assert.equal(data.test_only[0].detail[0].why, "train is prohibited here");
    assert.equal(data.excluded[0].key, "plan-11-p0");
    assert.equal(data.excluded[0].detail[0].why, "evaluate is prohibited here");
    assert.equal(data.counts.test_only, 1);
    assert.equal(data.counts.excluded, 1);
    assert.equal(data.counts.items, 6);
    assert.equal(data.counts.examples, undefined);
    assert.match(byId.reply.summary, /1 kept for tests only, 1 left out/);
    assert.match(byId.reply.summary, /train partial, evaluate permit/);
    assert.equal(byId.reply.counts?.items, 6);
    assert.equal(byId.reply.truncated, undefined);
    // The same version by its name.
    const byName = await read(client, {
      action: "version",
      id: PLANS,
      version: "v1",
    });
    assert.equal(byName.reply.data.id, id);
    // A name nobody has.
    const none = await read(client, {
      action: "version",
      id: PLANS,
      version: "v9",
    });
    assert.equal(none.isError, true);
    assert.equal(none.reply.error?.code, "invalid_request");
    assert.equal(none.reply.error?.param, "version");
    assert.match(
      none.reply.error!.message,
      /queued, building or failed is not listed/,
    );
  } finally {
    await client.close();
  }
});

test("version says when the image near-duplicate check is incomplete", async () => {
  const { client, double } = await setup();
  try {
    double.imageCheck = "no_fingerprints";
    const preview = await previewCreate(client);
    assert.match(
      preview.reply.summary,
      /images were not checked for near-duplicates/,
    );
    assert.equal(
      preview.reply.data.leak.near_duplicate_checks.image,
      "no_fingerprints",
    );
  } finally {
    await client.close();
  }
});

test("a version that is not visible yet says so, and the next call reads it again", async () => {
  const { client } = await setup();
  try {
    const preview = await previewCreate(client);
    const made = await writeOf(client, preview);
    assert.equal(made.reply.data.state, "queued");
    assert.match(
      made.reply.summary,
      /is queued: it is built in the background/,
    );
    assert.match(made.reply.data.note, /model workflow process/);
    assert.deepEqual(made.reply.next, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    const queued = await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    assert.equal(queued.reply.data.state, "queued");
    assert.equal(queued.reply.data.policy, undefined);
    assert.deepEqual(queued.reply.next, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    const done = await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    assert.equal(done.reply.data.state, "visible");
    assert.deepEqual(done.reply.next, {
      action: "policy_check",
      id: PLANS,
      version: made.reply.data.id,
      rights_action: "train",
    });
  } finally {
    await client.close();
  }
});

test("policy_check answers one use for a dataset, a version or an item with the reasons whole", async () => {
  const { client, double } = await setup();
  try {
    const dataset = await read(client, {
      action: "policy_check",
      id: PLANS,
      rights_action: "train",
    });
    assert.equal(dataset.isError, false, dataset.text);
    assert.equal(dataset.reply.data.target, "dataset");
    assert.equal(dataset.reply.data.rights.result, "partial");
    assert.equal(dataset.reply.data.rights.items, 6);
    assert.equal(dataset.reply.data.rights.examples, undefined);
    assert.equal(dataset.reply.data.rights.left_out[0].key, "plan-09-c0");
    assert.equal(
      dataset.reply.data.rights.left_out[0].reasons[0].why,
      "train is prohibited here",
    );
    assert.match(
      dataset.reply.summary,
      /train on dataset .*: partial \(1 of 6 items denied\)/,
    );
    assert.deepEqual(dataset.reply.next, {
      action: "item",
      id: PLANS,
      item: "plan-09-c0",
    });

    const version = await read(client, {
      action: "policy_check",
      id: PLANS,
      version: `rel_${"0".repeat(24)}`,
      rights_action: "send_to_processor",
      processor: "gpu-eu-secure",
      region: "EU",
      date: "2026-12-12",
    });
    assert.equal(version.isError, false, version.text);
    const sent = double.seen.filter((s) => s.path === "/v1/evals/rights/check");
    assert.equal(sent[1]!.query.target, "release");
    assert.equal(sent[1]!.query.release, `rel_${"0".repeat(24)}`);
    assert.equal(sent[1]!.query.rights_action, "send_to_processor");
    assert.equal(sent[1]!.query.processor, "gpu-eu-secure");
    assert.equal(sent[1]!.query.region, "EU");
    assert.equal(sent[1]!.query.date, "2026-12-12");
    assert.equal(version.reply.data.target, "version");
    assert.equal(version.reply.data.context.processor, "gpu-eu-secure");

    const item = await read(client, {
      action: "policy_check",
      id: PLANS,
      item: "plan-09-c0",
      rights_action: "train",
    });
    assert.equal(item.reply.data.target, "item");
    assert.equal(item.reply.data.rights.result, "deny");
    assert.equal(item.reply.data.rights.reasons[0].policy, "pol_no09");
    assert.match(
      item.reply.summary,
      /deny; pol_no09: train is prohibited here/,
    );
    assert.equal(item.reply.next, undefined);
    assert.equal(sent.length >= 2, true);
  } finally {
    await client.close();
  }
});

test("policy_check needs a use, takes item or version and not both, and explains unknown rights for a use that leaves LBB", async () => {
  const { client, double } = await setup();
  try {
    const missing = await read(client, { action: "policy_check", id: PLANS });
    assert.equal(missing.reply.error?.param, "rights_action");
    const both = await read(client, {
      action: "policy_check",
      id: PLANS,
      item: "plan-03-p0",
      version: `rel_${"0".repeat(24)}`,
      rights_action: "train",
    });
    assert.equal(both.reply.error?.code, "invalid_request");
    assert.equal(both.reply.error?.param, "version");
    assert.equal(
      double.seen.filter((s) => s.path === "/v1/evals/rights/check").length,
      0,
      "nothing was sent",
    );
    double.check = (query) => ({
      ...versionsDouble().check(query),
      action: "send_to_processor",
      result: "deny",
      unknown_roots: 2,
      reasons: [
        {
          node: "dataset",
          policy: null,
          rule: null,
          why: "no mark and no origin",
        },
      ],
      left_out: [],
      excluded: 6,
    });
    const leaving = await read(client, {
      action: "policy_check",
      id: PLANS,
      rights_action: "send_to_processor",
    });
    assert.match(
      leaving.reply.data.note,
      /2 roots of the data have no mark and no origin/,
    );
    assert.match(
      leaving.reply.data.note,
      /label, evaluate and train are permitted/,
    );
  } finally {
    await client.close();
  }
});

// ---- version_create: preview, confirm, ask --------------------------------------

test("version_create previews by default: nothing is written, and the answer names the write and its confirm value", async () => {
  const { client, double } = await setup();
  try {
    const preview = await previewCreate(client, {
      split_rule: {
        rule: "hash",
        by: "independence",
        seed: "s1",
        train: 0.6,
        val: 0.2,
        test: 0.2,
      },
      rights_actions: ["train", "evaluate", "send_to_processor"],
      context: { processor: "gpu-eu-secure", region: "EU" },
    });
    const sent = double.seen.filter((s) => s.path === "/v1/evals/releases");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.body.dry_run, true);
    assert.deepEqual(sent[0]!.body.actions, [
      "train",
      "evaluate",
      "send_to_processor",
    ]);
    assert.deepEqual(written(double), []);
    const { data } = preview.reply;
    assert.equal(data.state, "dry_run");
    assert.equal(data.dry_run, true);
    assert.equal(data.would_refuse, false);
    assert.match(data.confirm, /^cf_[0-9a-f]{24}$/);
    assert.ok(data.idempotency_key);
    assert.equal(data.id, undefined);
    assert.equal(data.test_only[0].key, "plan-09-c0");
    assert.equal(data.policy.length, 2);
    assert.match(
      preview.reply.summary,
      /^Preview of dataset version "v1": 6 items \(test 1, train 5\)/,
    );
    assert.match(preview.reply.summary, /Nothing was written/);
    assert.match(preview.reply.summary, /Show the person this preview and ask/);
    // The next call is the write, with every argument of the request.
    assert.deepEqual(preview.reply.next, {
      action: "version_create",
      id: PLANS,
      name: "v1",
      split_rule: {
        rule: "hash",
        by: "independence",
        seed: "s1",
        train: 0.6,
        val: 0.2,
        test: 0.2,
      },
      rights_actions: ["train", "evaluate", "send_to_processor"],
      context: { processor: "gpu-eu-secure", region: "EU" },
      dry_run: false,
      confirm: data.confirm,
      idempotency_key: data.idempotency_key,
      expected_commit_seq: "40",
      expected_graph_epoch: "7",
      expected_profile_rev: "3",
    });
    // The preview names the state it read, as exact strings.
    assert.deepEqual(data.snapshot, {
      as_of_commit_seq: "40",
      graph_epoch: "7",
      profile_rev: "3",
    });
    assert.match(
      preview.reply.summary,
      /would freeze the dataset at commit 40, profile revision 3, graph epoch 7/,
    );
  } finally {
    await client.close();
  }
});

test("a refused preview says it would be refused, offers no confirm and no write", async () => {
  const { client, double } = await setup();
  try {
    double.refusal = {
      code: "release_split_conflict",
      message: "one group is in two splits",
      conflicts: [{ kind: "group", key: "sheet-3", splits: ["test", "train"] }],
    };
    const preview = await previewCreate(client);
    assert.equal(preview.reply.data.would_refuse, true);
    assert.equal(preview.reply.data.confirm, undefined);
    assert.equal(preview.reply.next, undefined);
    assert.equal(preview.reply.data.refusal.code, "release_split_conflict");
    assert.deepEqual(preview.reply.data.refusal.conflicts[0].splits, [
      "test",
      "train",
    ]);
    assert.match(
      preview.reply.summary,
      /would be refused \(release_split_conflict\)/,
    );
    assert.deepEqual(written(double), []);
  } finally {
    await client.close();
  }
});

test("the write needs the confirm value of its own preview, and sends nothing without it", async () => {
  const { client, double } = await setup();
  try {
    const preview = await previewCreate(client);
    const without = await manage(client, {
      action: "version_create",
      id: PLANS,
      name: "v1",
      dry_run: false,
    });
    assert.equal(without.isError, true);
    assert.equal(without.reply.error?.code, "invalid_request");
    assert.equal(without.reply.error?.param, "confirm");
    assert.match(
      without.reply.error!.message,
      /call version_create first with dry_run true/,
    );
    // Another name is another request: the confirm of the first does not stand for it.
    const other = await writeOf(client, preview, { name: "v2" });
    assert.equal(other.isError, true);
    assert.match(other.reply.error!.message, /does not match this request/);
    // The same request by the dataset's name has the confirm of its id.
    const byName = await manage(client, {
      action: "version_create",
      id: "Heating plans",
      name: "v1",
      idempotency_key: preview.reply.data.idempotency_key,
    });
    assert.equal(byName.reply.data.confirm, preview.reply.data.confirm);
    assert.deepEqual(written(double), []);
  } finally {
    await client.close();
  }
});

test("the write sends the key of the preview, and the same call again answers the same version", async () => {
  const { client, double } = await setup();
  try {
    const preview = await previewCreate(client);
    const args = preview.reply.next!;
    const first = await manage(client, args);
    assert.equal(first.isError, false, first.text);
    assert.equal(first.reply.data.state, "queued");
    assert.match(
      first.reply.summary,
      /^Queued dataset version "v1" \(rel_[0-9a-f]{24}\) is queued/,
    );
    assert.equal(
      first.reply.data.idempotency_key,
      preview.reply.data.idempotency_key,
    );
    assert.equal(
      written(double)[0]!.key,
      preview.reply.data.idempotency_key,
      "the key went on the wire",
    );
    const again = await manage(client, args);
    assert.equal(again.reply.data.id, first.reply.data.id);
    assert.equal(double.versions.size, 1);
    assert.match(
      first.reply.console!,
      /\/evals\/datasets\/ds_[0-9a-z]+\/releases\/rel_[0-9a-f]{24}$/,
    );
    // The write did not ask a refused preview again: a client that cannot ask sends one request.
    assert.equal(
      double.seen.filter(
        (s) => s.path === "/v1/evals/releases" && s.body.dry_run === true,
      ).length,
      1,
    );
  } finally {
    await client.close();
  }
});

test("where the client can ask, version_create asks the person with the numbers of a fresh preview, and writes only on a yes", async () => {
  const questions: string[] = [];
  let answer: "accept" | "decline" = "decline";
  const { client, double } = await setup(undefined, (params) => {
    questions.push(params.message);
    return answer === "accept"
      ? { action: "accept", content: { confirm: true } }
      : { action: "decline" };
  });
  try {
    const preview = await previewCreate(client);
    assert.deepEqual(questions, [], "a preview asks nobody");
    const declined = await manage(client, preview.reply.next!);
    assert.equal(declined.isError, true);
    assert.equal(declined.reply.error?.code, "approval_declined");
    assert.deepEqual(written(double), []);
    assert.equal(questions.length, 1);
    assert.match(
      questions[0]!,
      /Create the dataset version "v1" of dataset ds_/,
    );
    assert.match(questions[0]!, /in the server at h, graph "g"\?/);
    assert.match(
      questions[0]!,
      /as the preview saw it \(commit 40, profile revision 3, graph epoch 7\)/,
    );
    assert.match(
      questions[0]!,
      /6 items \(test 1, train 5\), 1 kept for tests only, 0 left out/,
    );
    answer = "accept";
    const made = await manage(client, preview.reply.next!);
    assert.equal(made.isError, false, made.text);
    assert.equal(written(double).length, 1);
    assert.equal(questions.length, 2);
  } finally {
    await client.close();
  }
});

test("a refused preview stops the write before it asks and before it sends", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(undefined, (params) => {
    questions.push(params.message);
    return { action: "accept", content: { confirm: true } };
  });
  try {
    const preview = await previewCreate(client);
    double.refusal = {
      code: "release_split_conflict",
      message: "one group is in two splits",
      conflicts: [],
    };
    const result = await manage(client, preview.reply.next!);
    assert.equal(result.isError, false, result.text);
    assert.equal(result.reply.data.created, false);
    assert.match(result.reply.summary, /^Not created\. .*would be refused/);
    assert.deepEqual(questions, []);
    assert.deepEqual(written(double), []);
  } finally {
    await client.close();
  }
});

test("version_create checks its arguments before it sends anything", async () => {
  const { client, double } = await setup();
  try {
    const noName = await manage(client, {
      action: "version_create",
      id: PLANS,
    });
    assert.equal(noName.reply.error?.param, "name");
    const long = await manage(client, {
      action: "version_create",
      id: PLANS,
      name: "x".repeat(101),
    });
    assert.equal(long.reply.error?.param, "name");
    assert.equal(
      double.seen.filter((s) => s.path === "/v1/evals/releases").length,
      0,
    );
  } finally {
    await client.close();
  }
});

// ---- rights_draft ---------------------------------------------------------------

test("rights_draft marks data do not train after a preview, and a mark applies at once", async () => {
  const { client, double } = await setup();
  try {
    const preview = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
    });
    assert.equal(preview.isError, false, preview.text);
    assert.equal(preview.reply.data.dry_run, true);
    assert.deepEqual(preview.reply.data.would_send, {
      dataset: PLANS,
      node: "dataset",
      effect: "prohibit",
      action: "train",
    });
    assert.match(
      preview.reply.summary,
      /Preview of a mark: no train on dataset/,
    );
    assert.match(
      preview.reply.summary,
      /no tool takes it away|cannot be taken away through these tools/,
    );
    assert.deepEqual(
      double.seen.filter((s) => s.path === "/v1/evals/rights/draft"),
      [],
    );
    const withoutConfirm = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
      dry_run: false,
    });
    assert.equal(withoutConfirm.reply.error?.param, "confirm");
    const made = await manage(client, preview.reply.next!);
    assert.equal(made.isError, false, made.text);
    assert.equal(made.reply.data.rights.state, "applied");
    assert.deepEqual(made.reply.data.rights.nodes, ["dataset"]);
    assert.equal(made.reply.data.rights.effect, "prohibit");
    assert.match(made.reply.data.rights.id, /^pol_/);
    assert.match(
      made.reply.console!,
      /\/evals\/datasets\/ds_[0-9a-z]+\/rights\?draft=pol_/,
    );
    assert.deepEqual(made.reply.next, {
      action: "policy_check",
      id: PLANS,
      rights_action: "train",
    });
    assert.equal(written(double).length, 1);
    assert.equal(written(double)[0]!.body.effect, "prohibit");
    assert.equal(written(double)[0]!.key, preview.reply.data.idempotency_key);
  } finally {
    await client.close();
  }
});

test("a mark on one File names it, and a node or evidence that is not a File's SHA-256 is refused before sending", async () => {
  const { client, double } = await setup();
  try {
    const preview = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "distribute_weights",
      node: `file:${SHA}`,
      constraints: [{ left: "purpose", op: "eq", right: ["research"] }],
      evidence: SHA_B,
    });
    assert.equal(preview.isError, false, preview.text);
    assert.equal(preview.reply.data.would_send.node, `file:${SHA}`);
    assert.match(
      preview.reply.summary,
      /the File aaaaaaaa… and everything derived from it/,
    );
    const made = await manage(client, preview.reply.next!);
    assert.deepEqual(made.reply.data.rights.nodes, [`file:${SHA}`]);
    assert.equal(made.reply.data.rights.evidence, SHA_B);
    assert.deepEqual(made.reply.data.rights.constraints, [
      { left: "purpose", op: "eq", right: ["research"] },
    ]);
    const badNode = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
      node: "file:abc",
    });
    assert.equal(badNode.reply.error?.param, "node");
    const badEvidence = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
      evidence: "xyz",
    });
    assert.equal(badEvidence.reply.error?.param, "evidence");
    assert.equal(double.drafts.size, 1);
  } finally {
    await client.close();
  }
});

test("rights_draft refuses a grant and points to the console: no action makes or signs one", async () => {
  const { client, double } = await setup({ consoleEnvironment: "staging" });
  try {
    const grant = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "permit",
      rights_action: "train",
      graph: "plans",
    });
    assert.equal(grant.isError, true);
    assert.equal(grant.reply.error?.code, "grant_needs_console");
    assert.match(
      grant.reply.error!.message,
      /an admin makes it in the console/,
    );
    assert.match(
      grant.reply.error!.message,
      /https:\/\/cloud\.littlebigbrain\.com\/#\/e\/staging\/g\/plans\/evals\/datasets\/ds_[0-9a-z]+\/rights/,
    );
    assert.deepEqual(
      double.seen.filter((s) => s.path.startsWith("/v1/evals/rights")),
      [],
    );
    const noUse = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
    });
    assert.equal(noUse.reply.error?.param, "rights_action");
  } finally {
    await client.close();
  }
});

test("rights_draft asks the person where the client can, and a no writes nothing", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(undefined, (params) => {
    questions.push(params.message);
    return { action: "decline" };
  });
  try {
    const preview = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
    });
    const result = await manage(client, preview.reply.next!);
    assert.equal(result.reply.error?.code, "approval_declined");
    assert.match(
      questions[0]!,
      /^Mark dataset ds_[0-9a-z]+ in the server at h, graph "g" as no train\?/,
    );
    assert.deepEqual(double.drafts.size, 0);
  } finally {
    await client.close();
  }
});

// ---- upload ---------------------------------------------------------------------

test("upload answers a signed URL once, asks for nothing else, and the URL is not in the summary or the call log", async () => {
  const events: McpToolCallEvent[] = [];
  const { client, double } = await setup({
    log: (event) => events.push(event),
  });
  try {
    const upload = await manage(client, {
      action: "upload",
      name: "plan.png",
      bytes: 12,
      sha256: SHA,
      media: "image/png",
    });
    assert.equal(upload.isError, false, upload.text);
    assert.deepEqual(double.uploads, [
      { name: "plan.png", bytes: 12, sha256: SHA, media: "image/png" },
    ]);
    const { data } = upload.reply;
    assert.equal(data.upload.method, "PUT");
    assert.equal(
      data.upload.url,
      `http://h/v1/files/upload?token=${UPLOAD_TOKEN}`,
    );
    assert.equal(data.upload.expires_in, 900);
    assert.equal(data.upload.bytes, 12);
    assert.equal(data.upload.batch, false);
    assert.doesNotMatch(upload.reply.summary, /lbb_upl_|token=/);
    assert.match(upload.reply.summary, /valid for 900 seconds/);
    assert.match(
      upload.reply.summary,
      /Nothing is stored until the bytes arrive/,
    );
    assert.match(data.how[1], /exactly 12 bytes with the SHA-256 a{64}/);
    assert.doesNotMatch(JSON.stringify(data.how), /lbb_upl_/);
    assert.deepEqual(upload.reply.next, {
      action: "import",
      id: "<dataset id>",
      source: { kind: "files", files: [SHA] },
      dry_run: true,
    });
    assert.equal(upload.reply.console, undefined);
    // The tool sent no bytes: its only request is the one for the URL.
    assert.deepEqual(
      double.seen.map((s) => `${s.method} ${s.path}`),
      ["POST /v1/files/upload-url"],
    );
    // The call log has the action and the outcome, and no text of the answer.
    assert.ok(events.length > 0);
    assert.doesNotMatch(JSON.stringify(events), /lbb_upl_|token/);
  } finally {
    await client.close();
  }
});

test("upload of an archive points to the import of an archive, and a bad argument is refused before sending", async () => {
  const { client, double } = await setup();
  try {
    const archive = await manage(client, {
      action: "upload",
      name: "images.tar",
      bytes: 4096,
      sha256: SHA,
      media: "application/x-tar",
      batch: true,
    });
    assert.equal(archive.reply.data.upload.batch, true);
    assert.deepEqual(archive.reply.next?.source, {
      kind: "archive",
      file: SHA,
    });
    assert.deepEqual(double.uploads[0]!.batch, true);
    for (const [args, param] of [
      [{ bytes: 1, sha256: SHA, media: "image/png" }, "name"],
      [{ name: "a", sha256: SHA, media: "image/png" }, "bytes"],
      [{ name: "a", bytes: 1, sha256: "ABC", media: "image/png" }, "sha256"],
      [{ name: "a", bytes: 1, sha256: SHA }, "media"],
    ] as const) {
      const bad = await manage(client, { action: "upload", ...args });
      assert.equal(bad.isError, true);
      assert.equal(bad.reply.error?.param, param);
    }
    assert.equal(double.uploads.length, 1);
  } finally {
    await client.close();
  }
});

test("an upload error keeps its code and carries no URL", async () => {
  const events: McpToolCallEvent[] = [];
  const { client, double } = await setup({
    log: (event) => events.push(event),
  });
  try {
    double.refuse.set("POST /v1/files/upload-url", {
      status: 413,
      error: {
        type: "invalid_request_error",
        code: "file_too_large",
        message: "the File is more than the limit",
        param: "bytes",
      },
    });
    const refused = await manage(client, {
      action: "upload",
      name: "big.tar",
      bytes: 2_000_000_000,
      sha256: SHA,
      media: "application/x-tar",
    });
    assert.equal(refused.isError, true);
    assert.equal(refused.reply.error?.code, "file_too_large");
    assert.equal(refused.reply.error?.status, 413);
    assert.doesNotMatch(refused.text, /token=/);
    assert.doesNotMatch(JSON.stringify(events), /token=/);
  } finally {
    await client.close();
  }
});

// ---- import ---------------------------------------------------------------------

const FILES_SOURCE = { kind: "files", files: [SHA, SHA_B] };

test("import previews by default: counts, the sample as it would be saved, the rights, and nothing written", async () => {
  const { client, double } = await setup();
  try {
    const preview = await manage(client, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
    });
    assert.equal(preview.isError, false, preview.text);
    const sent = double.seen.filter(
      (s) => s.path === "/v1/evals/examples/import",
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.body.dry_run, true);
    assert.equal(sent[0]!.body.via, "mcp");
    assert.deepEqual(sent[0]!.body.source, FILES_SOURCE);
    assert.deepEqual(sent[0]!.body.guard, { mode: "preview" });
    assert.equal(sent[0]!.key, preview.reply.data.idempotency_key);
    assert.equal(double.imports.length, 0);
    const { data } = preview.reply;
    assert.equal(data.state, "dry_run");
    assert.equal(data.dry_run, true);
    assert.deepEqual(
      [
        data.counts.read,
        data.counts.created,
        data.counts.updated,
        data.counts.total,
      ],
      [2, 1, 0, 2],
    );
    assert.deepEqual(data.rights, {
      origin: "upload",
      trainable_by_default: true,
    });
    assert.deepEqual(data.dropped, {
      unmapped_labels: [],
      annotations: 0,
      skipped: 0,
      problems: [],
    });
    assert.deepEqual(data.sample[0], {
      key: "item-0",
      status: "done",
      slots: 1,
      annotations: 1,
    });
    assert.match(data.confirm, /^cf_[0-9a-f]{24}$/);
    assert.match(
      preview.reply.summary,
      /^Preview of the import into ds_[0-9a-z]+: 2 items read: 1 new, 1 unchanged/,
    );
    assert.match(preview.reply.summary, /existing edits are never replaced/);
    assert.deepEqual(preview.reply.next, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
      dry_run: false,
      guard: data.guard,
      confirm: data.confirm,
      idempotency_key: data.idempotency_key,
    });
  } finally {
    await client.close();
  }
});

test("the import writes with the confirm of its preview, tagged via mcp, and says a person should review the annotations", async () => {
  const { client, double } = await setup();
  try {
    const preview = await manage(client, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
      mapping: { labels: { pipe: "Flow" } },
    });
    const noConfirm = await manage(client, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
      mapping: { labels: { pipe: "Flow" } },
      dry_run: false,
    });
    assert.equal(noConfirm.reply.error?.param, "confirm");
    assert.equal(double.imports.length, 0);
    // A changed mapping is another request.
    const changed = await manage(client, {
      ...preview.reply.next!,
      mapping: { labels: { pipe: "Return" } },
    });
    assert.match(changed.reply.error!.message, /does not match this request/);
    const done = await manage(client, preview.reply.next!);
    assert.equal(done.isError, false, done.text);
    assert.equal(done.reply.data.state, "done");
    assert.equal(
      done.reply.data.idempotency_key,
      preview.reply.data.idempotency_key,
    );
    assert.equal(double.imports.length, 1);
    assert.equal(double.imports[0]!.via, "mcp");
    assert.deepEqual(double.imports[0]!.guard, preview.reply.data.guard);
    assert.deepEqual(double.imports[0]!.mapping, { labels: { pipe: "Flow" } });
    assert.equal(
      double.seen.find((s) => s.method === "POST" && s.body?.dry_run === false)!
        .key,
      preview.reply.data.idempotency_key,
    );
    assert.match(done.reply.summary, /^Imported into ds_/);
    assert.match(
      done.reply.summary,
      /tagged via mcp; a person should review them/,
    );
    assert.deepEqual(done.reply.next, {
      action: "items",
      id: PLANS,
      queue: "audit",
    });
  } finally {
    await client.close();
  }
});

test("ordinary windows carry the first source digest and key into a separate preview and confirmation", async () => {
  const { client, double } = await setup();
  try {
    const source = { kind: "archive", file: SHA, limit: 2 };
    const preview = await manage(client, {
      action: "import",
      id: PLANS,
      source,
    });
    assert.equal(preview.isError, false, preview.text);
    assert.equal(preview.reply.next!.expected_next_offset, 2);
    const { source_digest } = preview.reply.data.guard;
    for (const change of [
      { expected_next_offset: undefined },
      { expected_next_offset: 1 },
    ]) {
      const tampered = await manage(client, {
        ...preview.reply.next!,
        ...change,
      });
      assert.equal(tampered.reply.error?.param, "confirm");
    }
    const done = await manage(client, preview.reply.next!);
    assert.equal(done.isError, false, done.text);
    assert.match(
      done.reply.summary,
      /The source holds more: the next call starts at 2/,
    );
    assert.deepEqual(done.reply.next, {
      action: "import",
      id: PLANS,
      source: { ...source, offset: 2 },
      expected_source_digest: source_digest,
      idempotency_key: preview.reply.data.idempotency_key,
      dry_run: true,
    });
    const missing = await manage(client, {
      ...done.reply.next!,
      expected_source_digest: undefined,
    });
    assert.equal(missing.reply.error?.param, "expected_source_digest");
    const second = await manage(client, done.reply.next!);
    assert.equal(second.isError, false, second.text);
    assert.deepEqual(double.seen.at(-1)!.body.guard, {
      mode: "preview",
      expected_source_digest: source_digest,
    });
    assert.equal(second.reply.next!.expected_source_digest, source_digest);
    assert.notEqual(second.reply.next!.confirm, preview.reply.next!.confirm);
    assert.equal(second.reply.next!.guard.source_digest, source_digest);
    const changed = await manage(client, {
      ...second.reply.next!,
      expected_source_digest: SHA_B,
    });
    assert.equal(changed.reply.error?.param, "confirm");
    const last = await manage(client, second.reply.next!);
    assert.equal(last.isError, false, last.text);
    assert.equal(last.reply.next!.action, "items");
    const posts = double.seen.filter(
      (s) => s.path === "/v1/evals/examples/import",
    );
    assert.deepEqual(
      posts.map((s) => s.body.guard.mode),
      ["preview", "confirm", "preview", "confirm"],
    );
    assert.ok(posts.every((s) => s.key === preview.reply.data.idempotency_key));
  } finally {
    await client.close();
  }
});

test("the 50-row cap permits a full File list and does not cap a COCO lookup list at 50", async () => {
  const { client, double } = await setup();
  const files = Array.from({ length: 51 }, (_, i) =>
    i.toString(16).padStart(64, "0"),
  );
  try {
    const first = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "files", files: files.slice(0, 50) },
    });
    assert.equal(first.isError, false, first.text);
    assert.equal(first.reply.next!.guard.revisions.length, 50);
    assert.deepEqual(double.seen.at(-1)!.body.source, {
      kind: "files",
      files: files.slice(0, 50),
    });

    // Skipped entries advance the source offset, but have no mapped target revision.
    const inner = double.importAnswer;
    double.importAnswer = (body) => {
      const r = inner(body);
      if (r.guard) r.guard.revisions = [];
      return {
        ...r,
        counts: {
          ...r.counts,
          read: 0,
          total: 51,
          created: 0,
          unchanged: 0,
          skipped: 50,
        },
        sample: [],
        next_offset: 50,
      };
    };
    const coco = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "coco", file: SHA, files },
    });
    assert.equal(coco.isError, false, coco.text);
    assert.deepEqual(coco.reply.next!.guard.revisions, []);
    assert.equal(coco.reply.next!.source.limit, 50);
    const receipt = await manage(client, coco.reply.next!);
    assert.equal(receipt.isError, false, receipt.text);
    assert.equal(receipt.reply.next!.source.offset, 50);
    assert.equal(
      receipt.reply.next!.expected_source_digest,
      coco.reply.next!.guard.source_digest,
    );
  } finally {
    await client.close();
  }
});

test("ordinary imports require guard support on both calls, with no legacy write or preview", async () => {
  const { client, double } = await setup();
  const args = { action: "import", id: PLANS, source: FILES_SOURCE };
  try {
    const first = await manage(client, args);
    assert.equal(first.isError, false, first.text);
    const missing = await manage(client, {
      ...first.reply.next!,
      guard: undefined,
    });
    assert.equal(missing.reply.error?.param, "guard");
    double.capabilities = double.capabilities.filter(
      (c) => c !== "examples_import_guard_v1",
    );
    for (const attempt of [args, first.reply.next!]) {
      const denied = await manage(client, attempt);
      assert.equal(denied.reply.error?.code, "capability_missing");
      assert.match(denied.reply.error!.message, /examples_import_guard_v1/);
    }
    assert.equal(
      double.seen.filter((s) => s.path === "/v1/evals/examples/import").length,
      1,
    );
    assert.equal(double.imports.length, 0);
  } finally {
    await client.close();
  }
});

test("ordinary previews reject malformed or mismatched guards, counts, source and continuation", async () => {
  const { client, double } = await setup();
  const inner = double.importAnswer;
  try {
    const corruptions: Array<(r: Record<string, any>) => object> = [
      () => ({ guard: undefined }),
      ...[
        { mode: "preview" },
        { source_digest: undefined },
        { expected_preview_digest: "bad" },
        { revisions: [true, null] },
        { revisions: [] },
        { revisions: Array(51).fill(null) },
        { extra: 1 },
      ].map((change) => (r: Record<string, any>) => ({
        guard: { ...r.guard, ...change },
      })),
      () => ({ dataset: "wrong" }),
      () => ({ state: "done" }),
      () => ({ dry_run: false }),
      (r) => ({
        source: { ...r.source, files: [...r.source.files].reverse() },
      }),
      (r) => ({ mapping: { ...r.mapping, labels: {} } }),
      () => ({ next_offset: 2 }),
      (r) => ({ counts: { ...r.counts, read: 51 } }),
      (r) => ({ counts: { ...r.counts, updated: 1 } }),
    ];
    for (const corrupt of corruptions) {
      double.importAnswer = (body) => {
        const r = inner(body);
        return { ...r, ...corrupt(r) };
      };
      const result = await manage(client, {
        action: "import",
        id: PLANS,
        source: FILES_SOURCE,
        mapping: { labels: { pipe: "Flow" } },
      });
      assert.equal(
        result.reply.error?.code,
        "invalid_import_response",
        String(corrupt),
      );
      assert.equal(result.reply.next, undefined);
    }
    double.importAnswer = inner;
    const wrongSource = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "jsonl", file: SHA, offset: 1 },
      expected_source_digest: SHA_B,
    });
    assert.equal(wrongSource.reply.error?.code, "invalid_import_response");
    assert.equal(double.imports.length, 0);
  } finally {
    await client.close();
  }
});

test("an ordinary conflict does not trigger reapproval or an unguarded retry", async () => {
  const { client, double } = await setup();
  try {
    const path = "/v1/evals/examples/import";
    const first = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "jsonl", file: SHA },
    });
    assert.equal(first.isError, false, first.text);
    assert.equal(first.reply.next!.source.limit, 50);
    double.refuse.set(`POST ${path}`, {
      status: 409,
      error: {
        code: "import_preview_changed",
        type: "conflict_error",
        message: "window changed",
      },
    });
    const conflict = await manage(client, first.reply.next!);
    assert.equal(conflict.reply.error?.code, "import_preview_changed");
    assert.match(
      conflict.reply.error!.message,
      /new key and ask for approval again/,
    );
    assert.equal(conflict.reply.next, undefined);
    assert.deepEqual(
      double.seen.filter((s) => s.path === path).map((s) => s.body.guard.mode),
      ["preview", "confirm"],
    );
    assert.equal(double.imports.length, 0);
  } finally {
    await client.close();
  }
});

test("a malformed write receipt cannot start a different continuation; retry sends the identical confirmation", async () => {
  const { client, double } = await setup();
  const inner = double.importAnswer;
  try {
    const first = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "archive", file: SHA, limit: 2 },
    });
    double.importAnswer = (body) => {
      const r = inner(body);
      r.counts.total = 2;
      delete r.next_offset;
      return r;
    };
    const bad = await manage(client, first.reply.next!);
    assert.equal(bad.reply.error?.code, "invalid_import_response");
    assert.equal(bad.reply.next, undefined);
    double.importAnswer = inner;
    const receipt = await manage(client, first.reply.next!);
    assert.equal(receipt.isError, false, receipt.text);
    const sent = double.seen.filter(
      (s) => s.path === "/v1/evals/examples/import",
    );
    assert.deepEqual(sent[2], sent[1]);
    assert.equal(receipt.reply.next!.dry_run, true);
  } finally {
    await client.close();
  }
});

test("a dataset source is named by id, and a bad source is refused before sending", async () => {
  const { client, double } = await setup();
  try {
    const copy = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "dataset", dataset: "boxes-plans" },
    });
    // The name of a dataset that does not exist answers like any dataset name.
    assert.equal(copy.isError, true);
    assert.equal(copy.reply.error?.param, "source");
    for (const [source, text] of [
      [{ kind: "files", files: ["xyz"] }, /64 lower-case hex characters/],
      [{ kind: "archive" }, /source.file is required for kind archive/],
      [{ kind: "coco" }, /source.file is required for kind coco/],
      [{ kind: "dataset" }, /source.dataset is required/],
    ] as const) {
      const bad = await manage(client, { action: "import", id: PLANS, source });
      assert.equal(bad.isError, true, JSON.stringify(source));
      assert.equal(bad.reply.error?.param, "source");
      assert.match(bad.reply.error!.message, text);
    }
    for (const [source, message] of [
      [{ kind: "files" }, /files/],
      [{ kind: "files", files: Array(51).fill(SHA) }, /split a larger list/],
      [{ kind: "files", files: [SHA], offset: 0 }, /no offset or limit/],
      [{ kind: "files", files: [SHA], limit: 1 }, /no offset or limit/],
      [{ kind: "jsonl", file: SHA, limit: 51 }, /50/],
    ] as const) {
      const denied = await client.callTool({
        name: "lbb_datasets_manage",
        arguments: { action: "import", id: PLANS, source },
      });
      assert.equal(denied.isError, true);
      assert.match(JSON.stringify(denied.content), message);
    }
    const noSource = await manage(client, { action: "import", id: PLANS });
    assert.equal(noSource.reply.error?.param, "source");
    assert.equal(
      double.seen.filter((s) => s.path === "/v1/evals/examples/import").length,
      0,
    );
    // The three kinds the server does not read are not in the schema.
    const refused = await client.callTool({
      name: "lbb_datasets_manage",
      arguments: { action: "import", id: PLANS, source: { kind: "query" } },
    });
    assert.equal(refused.isError, true);
  } finally {
    await client.close();
  }
});

test("an unmapped label or a gold write on a held-out item is the server's refusal, with its reasons", async () => {
  const { client, double } = await setup();
  try {
    double.refuse.set("POST /v1/evals/examples/import", {
      status: 400,
      error: {
        type: "invalid_request_error",
        code: "invalid_request",
        message:
          "1 source label(s) map to no label of the profile: pipe. Name them in `mapping.labels`, or set `drop_unmapped`",
        param: "mapping",
      },
    });
    const unmapped = await manage(client, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
    });
    assert.equal(unmapped.isError, true);
    assert.equal(unmapped.reply.error?.param, "mapping");
    assert.match(unmapped.reply.error!.message, /drop_unmapped/);
    double.refuse.set("POST /v1/evals/examples/import", {
      status: 400,
      error: {
        type: "invalid_request_error",
        code: "example_invalid",
        message: "1 example breaks a rule",
        param: null,
        details: [
          {
            example: "plan-03-p0",
            path: "split",
            message: "an agent does not write gold on a test item",
            code: "agent_write_on_held_out",
          },
        ],
      },
    });
    const held = await manage(client, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
    });
    assert.equal(held.reply.error?.code, "example_invalid");
    assert.equal(held.reply.error?.details[0].code, "agent_write_on_held_out");
  } finally {
    await client.close();
  }
});

test("import asks about the reviewed window without fetching a fresh preview", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(undefined, (params) => {
    questions.push(params.message);
    return { action: "accept", content: { confirm: true } };
  });
  try {
    const preview = await manage(client, {
      action: "import",
      id: PLANS,
      source: FILES_SOURCE,
    });
    assert.deepEqual(questions, []);
    const done = await manage(client, preview.reply.next!);
    assert.equal(done.isError, false, done.text);
    assert.match(
      questions[0]!,
      /^Import the reviewed 2 items into dataset ds_[0-9a-z]+ in the server at h, graph "g" \(preview [a-f0-9]{64}\)\?/,
    );
    assert.equal(double.imports.length, 1);
    assert.deepEqual(
      double.seen
        .filter((s) => s.path === "/v1/evals/examples/import")
        .map((s) => s.body.guard.mode),
      ["preview", "confirm"],
    );
  } finally {
    await client.close();
  }
});

test("synthetic routes: a seeded preview and confirmation retain the key, show review-only samples and point to todo", async () => {
  let allow = false;
  const { client, double } = await setup(undefined, () =>
    allow
      ? { action: "accept", content: { confirm: true } }
      : { action: "decline" },
  );
  const source = { kind: "synthetic_routes", seed: 0xffffffff, per_route: 8 };
  const generation = {
    recipe: "route/1",
    model_calls: 0,
    review_required: true,
  };
  const rights = { origin: "synthetic", trainable_by_default: true };
  const sample = Array.from({ length: 6 }, (_, i) => ({
    key: `route-${i}`,
    status: "todo",
    independence: `group-${i}`,
    slots: [
      { name: "state", text: "A fictional graph" },
      { name: "instructions", text: "Pick a route" },
    ],
    annotations: [],
  }));
  double.importAnswer = (body) => ({
    object: "example_import",
    id: "imp_synthetic",
    dataset: PLANS,
    state: body.dry_run ? "dry_run" : "done",
    source,
    generation,
    rights,
    mapping: {},
    counts: { total: 48, read: 48, created: 48, updated: 0, unchanged: 0 },
    sample,
  });
  try {
    const args = {
      action: "import",
      id: PLANS,
      source,
      detail: "full",
      mapping: {},
    };
    const noPreview = await manage(client, { ...args, dry_run: false });
    assert.equal(noPreview.reply.error?.param, "confirm");
    const preview = await manage(client, args);
    assert.equal(preview.isError, false, preview.text);
    assert.deepEqual(preview.reply.data.sample, sample);
    assert.deepEqual(preview.reply.data.generation, generation);
    assert.deepEqual(preview.reply.data.mapping, {});
    assert.deepEqual(preview.reply.data.rights, rights);
    assert.match(preview.reply.summary, /no model calls.*without gold/);
    const next = preview.reply.next!;
    const otherSeed = await manage(client, {
      ...next,
      source: { ...source, seed: 0 },
    });
    assert.equal(otherSeed.reply.error?.param, "confirm");
    const refused = await client.callTool({
      name: "lbb_datasets_manage",
      arguments: next,
    });
    assert.equal(refused.isError, true);
    assert.equal(double.imports.length, 0);
    allow = true;
    const done = await manage(client, next);
    assert.equal(done.isError, false, done.text);
    assert.deepEqual(done.reply.next, {
      action: "items",
      id: PLANS,
      queue: "todo",
      detail: "full",
    });
    const sent = double.seen.filter(
      (s) => s.path === "/v1/evals/examples/import",
    );
    assert.deepEqual(
      sent.map((s) => s.body.dry_run),
      [true, true, true, false],
    );
    assert.ok(sent.every((s) => s.key === next.idempotency_key));
    assert.deepEqual(sent.at(-1)!.body, {
      dataset: PLANS,
      source,
      mapping: {},
      dry_run: false,
      via: "mcp",
    });
  } finally {
    await client.close();
  }
});

test("an ordinary reply cannot confirm synthetic route generation", async () => {
  const { client, double } = await setup();
  try {
    const preview = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "synthetic_routes", seed: 0, per_route: 1 },
    });
    assert.equal(preview.isError, true);
    assert.equal(preview.reply.next, undefined);
    assert.equal(double.imports.length, 0);
  } finally {
    await client.close();
  }
});

test("synthetic_routes rejects cross-source inputs and out-of-bounds requests without an import", async () => {
  const { client, double } = await setup();
  const routes = { kind: "synthetic_routes", seed: 0, per_route: 1 };
  try {
    for (const fields of [
      { source: { kind: "unknown" } },
      { source: routes, expected_source_digest: SHA },
      { source: { ...routes, seed: -1 } },
      { source: { ...routes, seed: 2 ** 32 } },
      { source: { ...routes, seed: 0.5 } },
      { source: { ...routes, per_route: 0 } },
      { source: { ...routes, per_route: 9 } },
      { source: { ...routes, graph: "g" } },
      { source: { ...routes, labels: [] } },
      { source: routes, mapping: { labels: {} } },
    ]) {
      const r = await client.callTool({
        name: "lbb_datasets_manage",
        arguments: { action: "import", id: PLANS, ...fields },
      });
      assert.equal(r.isError, true, JSON.stringify(fields));
    }
    assert.equal(
      double.seen.filter((s) => s.path === "/v1/evals/examples/import").length,
      0,
    );
  } finally {
    await client.close();
  }
});

test("an unavailable generator is distinguished from the examples gate", async () => {
  const { client, double } = await setup();
  const path = "POST /v1/evals/examples/import";
  const args = {
    action: "import",
    id: PLANS,
    source: { kind: "synthetic_routes", seed: 0, per_route: 1 },
  };
  try {
    double.refuse.set(path, {
      status: 400,
      error: {
        code: "import_source_unsupported",
        message: "not read by this server",
        param: "source",
        request_id: "req_gate",
      },
    });
    const gated = await manage(client, args);
    assert.equal(gated.reply.error?.code, "import_source_unsupported");
    assert.equal(gated.reply.error?.status, 400);
    assert.match(
      gated.reply.error!.message,
      /does not support the synthetic_routes/,
    );
    assert.match(gated.text, /req_gate/);
    assert.equal(gated.reply.next, undefined);
    double.refuse.delete(path);
    double.enabled = false;
    const off = await manage(client, args);
    assert.equal(off.reply.error?.code, "examples_not_enabled");
    assert.match(off.reply.error!.message, /LBB_EXAMPLES_DATASETS/);
    assert.equal(double.imports.length, 0);
  } finally {
    await client.close();
  }
});

// ---- scope, caps and servers that cannot serve ----------------------------------

test("every console link names the environment and the graph of the call", async () => {
  const { client } = await setup({ consoleEnvironment: "staging" });
  try {
    const base =
      "https://cloud.littlebigbrain.com/#/e/staging/g/plans/evals/datasets";
    const preview = await previewCreate(client, { graph: "plans" });
    assert.match(preview.reply.console!, new RegExp(`^${base}/ds_[0-9a-z]+$`));
    const made = await manage(client, {
      ...preview.reply.next!,
      graph: "plans",
    });
    assert.match(
      made.reply.console!,
      new RegExp(`^${base}/ds_[0-9a-z]+/releases/rel_[0-9a-f]{24}$`),
    );
    const version = await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
      graph: "plans",
    });
    assert.match(
      version.reply.console!,
      new RegExp(`^${base}/ds_[0-9a-z]+/releases/rel_[0-9a-f]{24}$`),
    );
    const check = await read(client, {
      action: "policy_check",
      id: PLANS,
      version: made.reply.data.id,
      rights_action: "train",
      graph: "plans",
    });
    assert.match(
      check.reply.console!,
      new RegExp(`^${base}/ds_[0-9a-z]+/releases/rel_[0-9a-f]{24}$`),
    );
    const marked = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
      graph: "plans",
    });
    assert.match(
      marked.reply.console!,
      new RegExp(`^${base}/ds_[0-9a-z]+/rights$`),
    );
    // The next call keeps the graph it was made for.
    assert.equal(preview.reply.next?.graph, "plans");
    assert.equal(marked.reply.next?.graph, "plans");
  } finally {
    await client.close();
  }
});

test("a never-cut list that alone is more than one answer holds is replaced by how to read it whole, and the rest stays", async () => {
  const { client, double } = await setup();
  try {
    double.states = ["visible"];
    double.excluded = Array.from({ length: 1_500 }, (_, index) => ({
      key: `item-${index}`,
      reason: "rights",
      action: "evaluate",
      detail: [
        {
          node: `file:${SHA}`,
          policy: "pol_no11",
          rule: 0,
          why: "evaluate is prohibited here and the sentence is long enough to count ".repeat(
            2,
          ),
        },
      ],
    }));
    const preview = await previewCreate(client);
    const made = await manage(client, preview.reply.next!);
    const version = await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    const done = await read(client, {
      action: "version",
      id: PLANS,
      version: made.reply.data.id,
    });
    assert.equal(version.isError, false);
    assert.ok(done.text.length <= 80_000, `${done.text.length} characters`);
    assert.equal(done.reply.truncated, true);
    assert.match(
      done.reply.data.excluded.omitted,
      /characters, more than one answer holds/,
    );
    assert.match(
      done.reply.data.excluded.fetch,
      /client\.evals\.versions\.get\(".*", "rel_[0-9a-f]{24}"\)\.root\.excluded/,
    );
    // The counts and the other lists are whole.
    assert.equal(done.reply.data.counts.excluded, 1_500);
    assert.equal(done.reply.data.policy.length, 2);
    assert.equal(done.reply.data.test_only[0].key, "plan-09-c0");
    assert.equal(
      done.reply.fetch,
      undefined,
      "the fetch hints are not part of the answer",
    );
  } finally {
    await client.close();
  }
});

test("with the setting off or on an older server, each new action answers in plain words and writes nothing", async () => {
  const { client, double } = await setup();
  try {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["lbb_datasets", { action: "versions", id: PLANS }],
      [
        "lbb_datasets",
        { action: "version", id: PLANS, version: `rel_${"0".repeat(24)}` },
      ],
      [
        "lbb_datasets",
        { action: "policy_check", id: PLANS, rights_action: "train" },
      ],
      [
        "lbb_datasets_manage",
        { action: "version_create", id: PLANS, name: "v1" },
      ],
      [
        "lbb_datasets_manage",
        {
          action: "upload",
          name: "a.png",
          bytes: 1,
          sha256: SHA,
          media: "image/png",
        },
      ],
      [
        "lbb_datasets_manage",
        { action: "import", id: PLANS, source: FILES_SOURCE },
      ],
    ];
    // The setting is off for the environment: the datasets listing leaves the dataset out, but its id works
    // for the actions that name it, and the server answers 409 on each route.
    double.enabled = false;
    for (const [tool, args] of calls.filter(
      ([, args]) => args.action !== "upload",
    )) {
      const named = { ...args, id: PLANS };
      const result = await call(client, tool, named);
      assert.equal(result.isError, true, `${tool} ${String(args.action)}`);
      assert.equal(result.reply.error?.code, "examples_not_enabled");
      assert.equal(result.reply.error?.status, 409);
      assert.match(result.reply.error!.message, /off on this server/);
      assert.match(result.reply.error!.message, /nothing was read or written/);
    }
    const upload = await call(client, calls[4]![0], calls[4]![1]);
    assert.equal(upload.reply.error?.code, "examples_not_enabled");
    assert.deepEqual(
      written(double).filter((s) => s.path !== "/v1/evals/datasets"),
      [...written(double).filter((s) => s.path === "/v1/files/upload-url")],
    );
    // An older server has no route for them.
    double.enabled = true;
    double.noRoutes = true;
    for (const [tool, args] of calls) {
      const result = await call(client, tool, args);
      assert.equal(result.isError, true, `${tool} ${String(args.action)}`);
      assert.equal(result.reply.error?.code, "not_found");
      assert.match(result.reply.error!.message, /older version/);
      assert.match(result.reply.error!.message, /nothing was read or written/);
    }
    assert.equal(double.imports.length, 0);
    assert.equal(double.versions.size, 0);
    assert.equal(double.drafts.size, 0);
  } finally {
    await client.close();
  }
});
