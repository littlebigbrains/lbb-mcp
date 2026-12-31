// version_create makes the version that was previewed, or none; import and rights_draft confirm for the
// environment, graph, request and key they were previewed in. Synthetic data only: the double of the
// dataset routes (`examples-versions-double.ts`) answers; no real server and no real key.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { FetchLike } from "@littlebigbrain/client";
import { PLANS } from "./examples-double.js";
import {
  UPLOAD_TOKEN,
  versionsDouble,
  type VersionsDouble,
} from "./examples-versions-double.js";
import type { LbbServerOptions } from "./query-observer.js";
import { connect } from "./test-support.js";

type Reply = {
  summary: string;
  data: any;
  next?: Record<string, any>;
  error?: {
    code: string;
    message: string;
    status: number | null;
    param: string | null;
  };
};

type ClientOptions = NonNullable<Parameters<typeof connect>[4]>;

/** A secret that must never reach an answer, a question or a log line. */
const BEARER = "test-bearer-aaaa-0000";

async function setup(
  options?: LbbServerOptions,
  clientOptions: ClientOptions = {},
  elicit?: Parameters<typeof connect>[2],
  double: VersionsDouble = versionsDouble(),
) {
  const client = await connect(
    double.fetch,
    options,
    elicit,
    {},
    { apiKey: BEARER, ...clientOptions },
  );
  return { double, client };
}

const everything: string[] = [];

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0]!.text;
  everything.push(text);
  return {
    text,
    reply: JSON.parse(text) as Reply,
    isError: result.isError === true,
  };
}

const manage = (client: Client, args: Record<string, unknown>) =>
  call(client, "lbb_datasets_manage", args);

const preview = (client: Client, extra: Record<string, unknown> = {}) =>
  manage(client, { action: "version_create", id: PLANS, name: "v1", ...extra });

const replay = (
  client: Client,
  first: { reply: Reply },
  change: Record<string, unknown> = {},
) => manage(client, { ...first.reply.next!, ...change });

/** The creates that reached the server (not the previews, not the reads). */
const creates = (double: VersionsDouble) =>
  double.seen.filter(
    (s) =>
      s.method === "POST" &&
      s.path === "/v1/evals/releases" &&
      s.body?.dry_run !== true,
  );
const posts = (double: VersionsDouble) =>
  double.seen.filter((s) => s.method === "POST");

const accept = { action: "accept", content: { confirm: true } } as const;

test("the preview names the state it read, and the write sends that pin in the query and never in the body", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    assert.equal(first.isError, false, first.text);
    assert.deepEqual(first.reply.data.snapshot, {
      as_of_commit_seq: "40",
      graph_epoch: "7",
      profile_rev: "3",
    });
    assert.deepEqual(
      {
        commit: first.reply.next!.expected_commit_seq,
        epoch: first.reply.next!.expected_graph_epoch,
        profile: first.reply.next!.expected_profile_rev,
        key: first.reply.next!.idempotency_key,
        confirm: first.reply.next!.confirm,
        dry_run: first.reply.next!.dry_run,
      },
      {
        commit: "40",
        epoch: "7",
        profile: "3",
        key: first.reply.data.idempotency_key,
        confirm: first.reply.data.confirm,
        dry_run: false,
      },
    );
    const made = await replay(client, first);
    assert.equal(made.isError, false, made.text);
    const [send] = creates(double);
    assert.equal(send!.query.expected_commit_seq, "40");
    assert.equal(send!.query.expected_graph_epoch, "7");
    assert.equal(send!.query.expected_profile_rev, "3");
    for (const field of Object.keys(send!.body))
      assert.ok(!field.startsWith("expected_"), field);
    assert.equal(send!.key, first.reply.data.idempotency_key);
    assert.deepEqual(made.reply.data.snapshot, first.reply.data.snapshot);
    assert.equal(double.versions.size, 1);
  } finally {
    await client.close();
  }
});

test("the preview says that rights are read when the build job runs, and that the version can keep out more", async () => {
  const { client } = await setup();
  try {
    const first = await preview(client);
    assert.match(
      first.reply.data.not_pinned,
      /reads rights when the build job runs/,
    );
    assert.match(first.reply.data.not_pinned, /compare its digest/);
  } finally {
    await client.close();
  }
});

test("numbers or strings: a server that answers the commit and the profile revision as exact strings pins the same way", async () => {
  const { client, double } = await setup();
  try {
    // The server's own form: the commit and the profile revision are JSON numbers, the epoch a string.
    const asNumbers = await preview(client);
    assert.equal(asNumbers.reply.next!.expected_commit_seq, "40");
    double.counters = "string";
    const asStrings = await preview(client);
    assert.equal(asStrings.reply.next!.expected_commit_seq, "40");
    assert.equal(asStrings.reply.next!.expected_profile_rev, "3");
    const made = await replay(client, asStrings);
    assert.equal(made.isError, false, made.text);
    assert.equal(creates(double)[0]!.query.expected_commit_seq, "40");
  } finally {
    await client.close();
  }
});

test("a commit that JavaScript cannot hold exactly fails closed in the preview, and nothing is made", async () => {
  const { client, double } = await setup();
  try {
    double.counters = "number";
    double.commit = 2 ** 53 + 2;
    const first = await preview(client);
    assert.equal(first.isError, true);
    assert.equal(first.reply.error?.code, "dataset_version_pin_missing");
    assert.match(first.reply.error!.message, /safe non-negative integer/);
    assert.equal(creates(double).length, 0);
    // The same commit as an exact string is fine.
    double.counters = "string";
    const exact = await preview(client);
    assert.equal(exact.isError, false, exact.text);
    assert.equal(exact.reply.next!.expected_commit_seq, String(2 ** 53 + 2));
  } finally {
    await client.close();
  }
});

// ---- the dataset moved after the preview ------------------------------------------

test("a save after the preview refuses the create: nothing is bound, queued or written, and the answer says to preview again", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    double.save();
    const made = await replay(client, first);
    assert.equal(made.isError, true);
    assert.equal(made.reply.error?.code, "release_head_moved");
    assert.equal(made.reply.error?.status, 409);
    assert.match(made.reply.error!.message, /Preview again/);
    assert.match(
      made.reply.error!.message,
      /nothing was bound, queued or written/,
    );
    assert.equal(double.versions.size, 0);
    // The tool did not read the later state and create it: the one create it sent carried the old pin.
    assert.equal(creates(double).length, 1);
    assert.equal(creates(double)[0]!.query.expected_commit_seq, "40");
    // A new preview names the new commit, and its write goes through.
    const second = await preview(client);
    assert.equal(second.reply.data.snapshot.as_of_commit_seq, "41");
    const done = await replay(client, second);
    assert.equal(done.isError, false, done.text);
    assert.equal(double.versions.size, 1);
  } finally {
    await client.close();
  }
});

test("a change of the profile after the preview refuses the create", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    double.profileRev += 1;
    const made = await replay(client, first);
    assert.equal(made.isError, true);
    assert.equal(made.reply.error?.code, "release_head_moved");
    assert.equal(double.versions.size, 0);
    const second = await preview(client);
    assert.equal(second.reply.data.snapshot.profile_rev, "4");
  } finally {
    await client.close();
  }
});

test("a graph that was made again after the preview refuses the create, whatever its commit", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    // The new graph reaches the same commit number: the commit alone would not tell.
    double.recreate();
    double.commit = 40;
    const made = await replay(client, first);
    assert.equal(made.isError, true);
    assert.equal(made.reply.error?.code, "graph_epoch_changed");
    assert.match(made.reply.error!.message, /made again/);
    assert.equal(double.versions.size, 0);
  } finally {
    await client.close();
  }
});

test("a pin that is not the preview's is another request: the confirm value refuses it before anything is sent", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    for (const change of [
      { expected_commit_seq: "41" },
      { expected_graph_epoch: "8" },
      { expected_profile_rev: "4" },
    ]) {
      const refused = await replay(client, first, change);
      assert.equal(refused.isError, true, JSON.stringify(change));
      assert.equal(refused.reply.error?.param, "confirm");
      assert.match(refused.reply.error!.message, /does not match this request/);
    }
    // A write with no pin at all is refused with the way to get one.
    const withoutCommit = { ...first.reply.next! };
    delete withoutCommit.expected_commit_seq;
    const none = await manage(client, withoutCommit);
    assert.equal(none.reply.error?.param, "expected_commit_seq");
    assert.match(none.reply.error!.message, /the preview's next arguments/);
    // A pin that is not a canonical counter is refused by the tool's own schema or by the tool.
    const bad = await manage(client, {
      ...first.reply.next!,
      expected_commit_seq: "040",
    }).catch((error: unknown) => error);
    assert.ok(bad instanceof Error || (bad as { isError: boolean }).isError);
    assert.equal(creates(double).length, 0);
  } finally {
    await client.close();
  }
});

// ---- the same key and the same pin -------------------------------------------------

test("the same key and the same pin after the head moved answer the version the first call queued", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    const made = await replay(client, first);
    assert.equal(made.isError, false, made.text);
    double.save();
    double.save();
    const again = await replay(client, first);
    assert.equal(again.isError, false, again.text);
    assert.equal(again.reply.data.id, made.reply.data.id);
    assert.equal(double.versions.size, 1);
    assert.equal(
      again.reply.data.snapshot.as_of_commit_seq,
      "40",
      "the version froze the preview's commit, not the later head",
    );
  } finally {
    await client.close();
  }
});

test("a retry that finds the first version failed says so, and does not say it was created", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    await replay(client, first);
    double.states = ["failed"];
    double.refusal = {
      code: "release_split_conflict",
      message: "one group is in two splits",
      conflicts: [],
    };
    double.save();
    const again = await replay(client, first);
    assert.equal(again.isError, false, again.text);
    assert.equal(again.reply.data.state, "failed");
    assert.doesNotMatch(again.reply.summary, /^Created/);
    assert.match(
      again.reply.summary,
      /failed and was refused \(release_split_conflict\)/,
    );
    assert.equal(double.versions.size, 1);
  } finally {
    await client.close();
  }
});

test("the same key with a new pin is refused by the server, and nothing is made twice", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    await replay(client, first);
    double.save();
    const second = await preview(client, {
      idempotency_key: first.reply.data.idempotency_key,
    });
    assert.equal(second.reply.data.snapshot.as_of_commit_seq, "41");
    assert.notEqual(second.reply.data.confirm, first.reply.data.confirm);
    // The key froze commit 40: it answers only a pin that names that commit.
    const later = await replay(client, second);
    assert.equal(later.isError, true, later.text);
    assert.equal(later.reply.error?.code, "release_head_moved");
    assert.match(later.reply.error!.message, /use a new key for a new preview/);
    assert.equal(double.versions.size, 1);
    // A new key for the new preview makes the version of the new state.
    const third = await preview(client);
    const made = await replay(client, third);
    assert.equal(made.isError, false, made.text);
    assert.equal(double.versions.size, 2);
    assert.equal(made.reply.data.snapshot.as_of_commit_seq, "41");
  } finally {
    await client.close();
  }
});

test("a key that is not the preview's is another request", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    const other = await replay(client, first, {
      idempotency_key: "another-key",
    });
    assert.equal(other.isError, true);
    assert.match(other.reply.error!.message, /does not match this request/);
    const withoutKey = { ...first.reply.next! };
    delete withoutKey.idempotency_key;
    const none = await manage(client, withoutKey);
    assert.equal(none.reply.error?.param, "idempotency_key");
    assert.equal(creates(double).length, 0);
  } finally {
    await client.close();
  }
});

test("a changed form is another request", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client, {
      split_rule: {
        rule: "hash",
        by: "independence",
        seed: "s1",
        train: 0.6,
        val: 0.2,
        test: 0.2,
      },
    });
    for (const change of [
      { name: "v2" },
      { rights_actions: ["train", "evaluate", "distribute"] },
      { refuse_near_duplicates: true },
      { context: { region: "EU" } },
      {
        split_rule: {
          rule: "hash",
          by: "independence",
          seed: "s2",
          train: 0.6,
          val: 0.2,
          test: 0.2,
        },
      },
    ]) {
      const refused = await replay(client, first, change);
      assert.equal(refused.isError, true, JSON.stringify(change));
      assert.match(refused.reply.error!.message, /does not match this request/);
    }
    assert.equal(creates(double).length, 0);
  } finally {
    await client.close();
  }
});

// ---- the environment ---------------------------------------------------------------

test("a preview made for one environment is refused in another, even with the same slug, graph name and graph epoch", async () => {
  const double = versionsDouble();
  const a = await setup(
    undefined,
    { baseUrl: "https://t1--prod.db.eu.example.test", environment: "prod" },
    undefined,
    double,
  );
  const b = await setup(
    undefined,
    { baseUrl: "https://t2--prod.db.eu.example.test", environment: "prod" },
    undefined,
    double,
  );
  const c = await setup(
    undefined,
    { baseUrl: "https://t1--prod.db.eu.example.test", environment: "staging" },
    undefined,
    double,
  );
  try {
    const first = await preview(a.client);
    assert.equal(first.isError, false, first.text);
    // Another host, the same slug, graph and epoch.
    const otherHost = await replay(b.client, first);
    assert.equal(otherHost.isError, true);
    assert.match(otherHost.reply.error!.message, /does not match this request/);
    // The same host with another environment scope.
    const otherStack = await replay(c.client, first);
    assert.equal(otherStack.isError, true);
    assert.match(
      otherStack.reply.error!.message,
      /does not match this request/,
    );
    assert.equal(creates(double).length, 0, "no create was sent");
    assert.equal(double.versions.size, 0);
    // The environment it was made for takes it.
    const made = await replay(a.client, first);
    assert.equal(made.isError, false, made.text);
    // The previews of the three scopes differ.
    const second = await preview(b.client, {
      idempotency_key: first.reply.data.idempotency_key,
    });
    assert.notEqual(second.reply.data.confirm, first.reply.data.confirm);
  } finally {
    await a.client.close();
    await b.client.close();
    await c.client.close();
  }
});

test("a graph that differs is another request, and so does the graph argument", async () => {
  const double = versionsDouble();
  const a = await setup(undefined, { graph: "main" }, undefined, double);
  const b = await setup(undefined, { graph: "other" }, undefined, double);
  try {
    const first = await preview(a.client);
    const other = await replay(b.client, first);
    assert.match(other.reply.error!.message, /does not match this request/);
    const named = await replay(a.client, first, { graph: "other" });
    assert.match(named.reply.error!.message, /does not match this request/);
    assert.equal(double.versions.size, 0);
    // The graph argument that the preview used is in the next arguments, and the write goes through.
    const withGraph = await preview(a.client, { graph: "other" });
    assert.equal(withGraph.reply.next!.graph, "other");
    const made = await replay(a.client, withGraph);
    assert.equal(made.isError, false, made.text);
  } finally {
    await a.client.close();
    await b.client.close();
  }
});

test("a host that verified the account and the stack id names them: another account or stack id is refused, and the tool arguments name neither", async () => {
  const scope = (account: string, environmentId: string, endpoint: string) => ({
    confirmScope: { account, environmentId, environment: "prod", endpoint },
  });
  const double = versionsDouble();
  const a = await setup(
    scope("acct_1", "stack_a", "https://t1--prod.db.eu.example.test"),
    {},
    undefined,
    double,
  );
  const sameEverythingButAccount = await setup(
    scope("acct_2", "stack_a", "https://t1--prod.db.eu.example.test"),
    {},
    undefined,
    double,
  );
  const sameButStackId = await setup(
    scope("acct_1", "stack_b", "https://t1--prod.db.eu.example.test"),
    {},
    undefined,
    double,
  );
  try {
    const first = await preview(a.client);
    for (const other of [sameEverythingButAccount, sameButStackId]) {
      const refused = await replay(other.client, first);
      assert.equal(refused.isError, true);
      assert.match(refused.reply.error!.message, /does not match this request/);
    }
    // The directory connector's `environment` argument is read by the host, never by the tool:
    // it is not a way to name the environment, and the replay carries it.
    const directory = await setup(
      {
        ...scope("acct_1", "stack_a", "https://t1--prod.db.eu.example.test"),
        environmentArgument: "The environment to use.",
        consoleEnvironment: "prod",
      },
      {},
      undefined,
      double,
    );
    const viaDirectory = await preview(directory.client, {
      environment: "prod",
    });
    assert.equal(viaDirectory.reply.next!.environment, "prod");
    const made = await replay(directory.client, viaDirectory);
    assert.equal(made.isError, false, made.text);
    await directory.client.close();
    assert.equal(creates(double).length, 1);
  } finally {
    await a.client.close();
    await sameEverythingButAccount.client.close();
    await sameButStackId.client.close();
  }
});

test("a standalone server names the stack its endpoint's host names, and asks about it", async () => {
  const questions: string[] = [];
  const { client } = await setup(
    undefined,
    { baseUrl: "https://t1--prod.db.eu.littlebigbrain.com" },
    (params) => {
      questions.push(params.message);
      return accept;
    },
  );
  try {
    const first = await preview(client);
    const made = await replay(client, first);
    assert.equal(made.isError, false, made.text);
    assert.match(
      questions[0]!,
      /in environment "prod" \(t1--prod\.db\.eu\.littlebigbrain\.com\), graph "g"\?/,
    );
  } finally {
    await client.close();
  }
});

test("a client with no endpoint cannot name its environment: every dataset write fails closed", async () => {
  const { client, double } = await setup(undefined, { baseUrl: "not a url" });
  try {
    const result = await preview(client);
    assert.equal(result.isError, true);
    assert.equal(result.reply.error?.code, "environment_unresolved");
    const rights = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
    });
    assert.equal(rights.reply.error?.code, "environment_unresolved");
    assert.equal(posts(double).length, 0);
  } finally {
    await client.close();
  }
});

// ---- a server that cannot pin ------------------------------------------------------

test("a server without the pin capability is refused up front, in the preview and in the write, and nothing is sent to the dataset routes", async () => {
  const { client, double } = await setup();
  try {
    const first = await preview(client);
    double.capabilities = double.capabilities.filter(
      (name) => name !== "dataset_versions_pin_v1",
    );
    const sentBefore = double.seen.length;
    for (const result of [await preview(client), await replay(client, first)]) {
      assert.equal(result.isError, true);
      assert.equal(result.reply.error?.code, "dataset_version_pin_unsupported");
      assert.match(result.reply.error!.message, /dataset_versions_pin_v1/);
    }
    assert.deepEqual(
      double.seen.slice(sentBefore).map((s) => s.path),
      ["/version", "/version"],
    );
    assert.equal(double.versions.size, 0);
  } finally {
    await client.close();
  }
});

test("a server that advertises nothing, or no dataset versions, is refused too", async () => {
  const { client, double } = await setup();
  try {
    double.capabilities = [];
    const none = await preview(client);
    assert.equal(none.reply.error?.code, "dataset_versions_unsupported");
    double.capabilities = ["dataset_versions_pin_v1"];
    const noVersions = await preview(client);
    assert.equal(noVersions.reply.error?.code, "dataset_versions_unsupported");
    assert.equal(posts(double).length, 0);
  } finally {
    await client.close();
  }
});

test("a preview that lacks the commit, the graph epoch or the profile revision fails closed", async () => {
  for (const field of ["as_of_commit_seq", "graph_epoch", "profile_rev"]) {
    const double = versionsDouble();
    const inner = double.fetch;
    const stripped: FetchLike = async (input, init) => {
      const response = await inner(input, init);
      const url = new URL(input);
      if (url.pathname !== "/v1/evals/releases" || init?.method !== "POST")
        return response;
      const body = JSON.parse(await response.text());
      delete body[field];
      return { ...response, text: async () => JSON.stringify(body) };
    };
    double.fetch = stripped;
    const { client } = await setup(undefined, {}, undefined, double);
    try {
      const result = await preview(client);
      assert.equal(result.isError, true, field);
      assert.equal(
        result.reply.error?.code,
        "dataset_version_pin_missing",
        field,
      );
      assert.match(result.reply.error!.message, new RegExp(`no ${field}`));
      assert.equal(creates(double).length, 0);
    } finally {
      await client.close();
    }
  }
});

test("a server that ignores the pin and freezes another commit is reported loudly, with the version it made", async () => {
  const double = versionsDouble();
  const inner = double.fetch;
  // A server that answers a create at the head, whatever the query says (the failure that the
  // capability gate is there to prevent): here the answer is rewritten to say commit 41.
  double.fetch = async (input, init) => {
    const response = await inner(input, init);
    const url = new URL(input);
    if (
      url.pathname !== "/v1/evals/releases" ||
      init?.method !== "POST" ||
      JSON.parse(init.body ?? "{}").dry_run === true
    )
      return response;
    const body = JSON.parse(await response.text());
    body.as_of_commit_seq = "41";
    return { ...response, text: async () => JSON.stringify(body) };
  };
  const { client } = await setup(undefined, {}, undefined, double);
  try {
    const first = await preview(client);
    const made = await replay(client, first);
    assert.equal(made.isError, true);
    assert.equal(made.reply.error?.code, "dataset_version_pin_violated");
    assert.match(made.reply.error!.message, /rel_[0-9a-f]{24}/);
    assert.match(made.reply.error!.message, /commit 41, not 40/);
    assert.match(made.reply.error!.message, /cannot be deleted/);
    assert.match(made.reply.error!.message, /use a new idempotency key/);
  } finally {
    await client.close();
  }
});

// ---- the person is asked -----------------------------------------------------------

test("the question names the environment, the graph and the pinned state, and a yes creates exactly that state", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(
    undefined,
    { baseUrl: "https://t1--prod.db.eu.example.test", environment: "prod" },
    (params) => {
      questions.push(params.message);
      return accept;
    },
  );
  try {
    const first = await preview(client);
    const made = await replay(client, first);
    assert.equal(made.isError, false, made.text);
    assert.equal(questions.length, 1);
    assert.match(
      questions[0]!,
      /in environment "prod" \(t1--prod\.db\.eu\.example\.test\), graph "g"\?/,
    );
    assert.match(
      questions[0]!,
      /as the preview saw it \(commit 40, profile revision 3, graph epoch 7\): 6 items/,
    );
    assert.equal(creates(double).length, 1);
    // Every request that asked for numbers carried the pin; none read a later state.
    for (const request of double.seen
      .filter((s) => s.method === "POST" && s.path === "/v1/evals/releases")
      .slice(1))
      assert.equal(request.query.expected_commit_seq, "40");
  } finally {
    await client.close();
  }
});

test("a no creates nothing and keeps the pin and the key: the same call after a yes makes the same version", async () => {
  let answer: "accept" | "decline" = "decline";
  const { client, double } = await setup(undefined, {}, () =>
    answer === "accept" ? accept : { action: "decline" },
  );
  try {
    const first = await preview(client);
    const declined = await replay(client, first);
    assert.equal(declined.reply.error?.code, "approval_declined");
    assert.equal(creates(double).length, 0);
    assert.equal(double.versions.size, 0);
    answer = "accept";
    const made = await replay(client, first);
    assert.equal(made.isError, false, made.text);
    assert.equal(creates(double).length, 1);
    assert.equal(creates(double)[0]!.key, first.reply.data.idempotency_key);
    assert.equal(creates(double)[0]!.query.expected_commit_seq, "40");
  } finally {
    await client.close();
  }
});

test("after a no and a save, a yes does not create the later state: the create is refused", async () => {
  let answer: "accept" | "decline" = "decline";
  const questions: string[] = [];
  const { client, double } = await setup(undefined, {}, (params) => {
    questions.push(params.message);
    return answer === "accept" ? accept : { action: "decline" };
  });
  try {
    const first = await preview(client);
    await replay(client, first);
    double.save();
    answer = "accept";
    const later = await replay(client, first);
    assert.equal(later.isError, true);
    assert.equal(later.reply.error?.code, "release_head_moved");
    assert.equal(double.versions.size, 0);
    // The question said that the dataset had changed and what the call could still do.
    assert.match(questions[1]!, /The dataset has changed since that preview/);
    assert.match(questions[1]!, /never freezes the later state/);
    assert.doesNotMatch(questions[1]!, /6 items/);
  } finally {
    await client.close();
  }
});

test("a retry after the head moved, with the same key and pin, asks again and answers the first version", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(undefined, {}, (params) => {
    questions.push(params.message);
    return accept;
  });
  try {
    const first = await preview(client);
    const made = await replay(client, first);
    assert.equal(made.isError, false, made.text);
    double.save();
    const again = await replay(client, first);
    assert.equal(again.isError, false, again.text);
    assert.equal(again.reply.data.id, made.reply.data.id);
    assert.equal(double.versions.size, 1);
    assert.equal(questions.length, 2);
    assert.match(
      questions[1]!,
      /repeat of a request that was queued with the same key and pin/,
    );
  } finally {
    await client.close();
  }
});

test("a graph made again stops the write before it asks", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(undefined, {}, (params) => {
    questions.push(params.message);
    return accept;
  });
  try {
    const first = await preview(client);
    double.recreate();
    double.commit = 40;
    const later = await replay(client, first);
    assert.equal(later.reply.error?.code, "graph_epoch_changed");
    assert.deepEqual(questions, []);
    assert.equal(creates(double).length, 0);
  } finally {
    await client.close();
  }
});

// ---- import and rights_draft: scope and key, and what the API cannot pin -----------

test("an import is confirmed for its environment, graph, request, key and full server guard", async () => {
  const double = versionsDouble();
  const a = await setup(
    undefined,
    { baseUrl: "https://t1--prod.db.eu.example.test", environment: "prod" },
    undefined,
    double,
  );
  const b = await setup(
    undefined,
    { baseUrl: "https://t2--prod.db.eu.example.test", environment: "prod" },
    undefined,
    double,
  );
  try {
    const first = await manage(a.client, {
      action: "import",
      id: PLANS,
      source: { kind: "files", files: ["a".repeat(64), "b".repeat(64)] },
    });
    assert.equal(first.isError, false, first.text);
    assert.equal(first.reply.data.unpinned, undefined);
    const { guard } = first.reply.data;
    assert.equal(guard.mode, "confirm");
    assert.match(guard.revisions[0], /^rv_[a-f0-9]{24}$/);
    assert.equal(guard.revisions[1], null);
    // Another environment, key or request is another confirmation.
    for (const [client, change] of [
      [b.client, {}],
      [a.client, { idempotency_key: "another-key" }],
      [a.client, { source: { kind: "files", files: ["b".repeat(64)] } }],
      [a.client, { mapping: { drop_unmapped: true } }],
      [a.client, { guard: { ...guard, source_digest: "d".repeat(64) } }],
      [
        a.client,
        { guard: { ...guard, expected_preview_digest: "c".repeat(64) } },
      ],
      [
        a.client,
        { guard: { ...guard, revisions: [...guard.revisions].reverse() } },
      ],
      [a.client, { graph: "other" }],
    ] as const) {
      const refused = await replay(client, first, change);
      assert.equal(refused.isError, true, JSON.stringify(change));
      assert.match(refused.reply.error!.message, /does not match this request/);
    }
    assert.equal(double.imports.length, 0);
    const missingKey = await manage(a.client, {
      ...first.reply.next!,
      idempotency_key: undefined,
    });
    assert.equal(missingKey.reply.error?.param, "idempotency_key");
    const made = await replay(a.client, first);
    assert.equal(made.isError, false, made.text);
    assert.equal(double.imports.length, 1);
    // The held-out rule stays the server's: every import is tagged as the agent's.
    assert.equal(double.imports[0]!.via, "mcp");
    assert.equal(double.seen.at(-1)!.key, first.reply.data.idempotency_key);
  } finally {
    await a.client.close();
    await b.client.close();
  }
});

test("a confirmation cannot be applied to another window of the same import", async () => {
  const { client } = await setup();
  try {
    const first = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "archive", file: "a".repeat(64), limit: 2 },
    });
    const next = await manage(client, {
      ...first.reply.next!,
      source: { kind: "archive", file: "a".repeat(64), limit: 2, offset: 2 },
    });
    assert.equal(next.isError, true);
    assert.match(next.reply.error!.message, /does not match this request/);
  } finally {
    await client.close();
  }
});

test("a mark is confirmed for its environment, graph, request and key; a grant is still refused", async () => {
  const double = versionsDouble();
  const a = await setup(
    undefined,
    { baseUrl: "https://t1--prod.db.eu.example.test", environment: "prod" },
    undefined,
    double,
  );
  const b = await setup(
    undefined,
    { baseUrl: "https://t2--prod.db.eu.example.test", environment: "prod" },
    undefined,
    double,
  );
  try {
    const first = await manage(a.client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
    });
    assert.equal(first.isError, false, first.text);
    assert.match(
      first.reply.data.unpinned,
      /no pin to a commit and no dry run/,
    );
    for (const [client, change] of [
      [b.client, {}],
      [a.client, { idempotency_key: "another-key" }],
      [a.client, { rights_action: "distribute" }],
      [a.client, { node: `file:${"a".repeat(64)}` }],
      [a.client, { graph: "other" }],
    ] as const) {
      const refused = await replay(client, first, change);
      assert.equal(refused.isError, true, JSON.stringify(change));
      assert.match(refused.reply.error!.message, /does not match this request/);
    }
    assert.equal(double.drafts.size, 0);
    // A grant has no path, with a valid confirm or without.
    const grant = await manage(a.client, {
      ...first.reply.next!,
      effect: "permit",
    });
    assert.equal(grant.reply.error?.code, "grant_needs_console");
    assert.equal(double.drafts.size, 0);
    const made = await replay(a.client, first);
    assert.equal(made.isError, false, made.text);
    assert.equal(double.drafts.size, 1);
  } finally {
    await a.client.close();
    await b.client.close();
  }
});

// ---- secrets ---------------------------------------------------------------------------

test("no answer, error or question carries the bearer or a signed URL", async () => {
  const questions: string[] = [];
  const { client, double } = await setup(undefined, {}, (params) => {
    questions.push(params.message);
    return accept;
  });
  try {
    const first = await preview(client);
    await replay(client, first);
    double.save();
    await replay(client, first);
    await manage(client, {
      action: "upload",
      name: "plan.png",
      bytes: 12,
      sha256: "a".repeat(64),
      media: "image/png",
    });
    const dry = await manage(client, {
      action: "import",
      id: PLANS,
      source: { kind: "files", files: ["a".repeat(64)] },
    });
    await replay(client, dry);
    const rights = await manage(client, {
      action: "rights_draft",
      id: PLANS,
      effect: "prohibit",
      rights_action: "train",
    });
    await replay(client, rights);
  } finally {
    await client.close();
  }
  const text = [...everything, ...questions].join("\n");
  assert.ok(
    !text.includes(BEARER),
    "the bearer is not in any answer or question",
  );
  assert.ok(!/authorization/i.test(text));
  // The signed URL of an upload is in the upload answer once, and nowhere else.
  assert.equal(text.split(UPLOAD_TOKEN).length - 1, 1);
  for (const asked of questions) assert.ok(!asked.includes(UPLOAD_TOKEN));
  assert.equal(
    JSON.stringify(double.seen.map((s) => s.query)).includes(BEARER),
    false,
  );
});
