import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, ok, payload } from "./test-support.js";

// A server newer than this MCP server can write a model with a field the
// tools do not know, or a task they do not list. The tools show a row of such
// a model as it came; the tools' own arguments keep the strict list of tasks,
// so a request for an unknown task is refused before any request.

const NEWER = {
  provider: "anthropic",
  model: "claude-haiku-5-5",
  effort: "low",
  region: "eu",
};

function trial(job: string) {
  return {
    id: "00000001791454313946-18f056c7",
    job,
    candidate: NEWER,
    current: NEWER,
    status: "running",
  };
}

test("lbb_model_choice shows a trial and a switch with a model field a newer server adds as they came", async () => {
  const seen: string[] = [];
  const client = await connect(async (input) => {
    seen.push(input);
    if (input.includes("/v1/models/switches")) {
      return ok({
        switches: [
          {
            job: "ask",
            model: NEWER,
            previous: NEWER,
            trial: "t",
            by: "token",
            at_ms: 1,
          },
        ],
      });
    }
    return ok({ trials: [trial("ask"), trial("annotate")] });
  });
  try {
    const trials = await client.callTool({
      name: "lbb_model_choice",
      arguments: { action: "trials" },
    });
    assert.notEqual(trials.isError, true);
    const text = JSON.stringify(payload(trials).data);
    assert.match(text, /"region":"eu"/, "the model field is in the answer");
    assert.match(text, /"job":"annotate"/, "the task is in the answer");

    const switches = await client.callTool({
      name: "lbb_model_choice",
      arguments: { action: "switches" },
    });
    assert.notEqual(switches.isError, true);
    assert.match(JSON.stringify(payload(switches).data), /"region":"eu"/);

    // A task this server does not list is still no argument.
    const refused = await client.callTool({
      name: "lbb_model_choice",
      arguments: { action: "trials", job: "annotate" },
    });
    assert.equal(refused.isError, true);
    assert.equal(seen.length, 2, "only the first two calls sent a request");
  } finally {
    await client.close();
  }
});

test("lbb_workflows shows a test with a model field a newer server adds as it came", async () => {
  const test_ = {
    id: "wtest_1",
    object: "workflow_test",
    status: "done",
    models: { extract: NEWER },
  };
  const client = await connect(async () =>
    ok({ object: "list", data: [test_], has_more: false }),
  );
  try {
    const result = await client.callTool({
      name: "lbb_workflows",
      arguments: { action: "tests" },
    });
    assert.notEqual(result.isError, true);
    assert.match(JSON.stringify(payload(result).data), /"region":"eu"/);
  } finally {
    await client.close();
  }
});
