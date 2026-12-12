import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, ok, payload } from "./test-support.js";

// A server newer than this MCP server can add a use of a model. The tools show
// a row of such a use as it came; the tools' own arguments keep the strict
// list of uses, so a write of an unknown use is refused before any request.

function row(use: string) {
  return {
    id: `mch_${use}`,
    object: "model_choice",
    created: null,
    use,
    scope: "environment",
    source: "default",
    default: { provider: "mock", model: "m" },
    choosable: use !== "embed",
    options: [],
  };
}

test("lbb_model_choice shows a choice of a use a newer server adds as it came", async () => {
  const seen: string[] = [];
  const client = await connect(async (input) => {
    seen.push(input);
    return ok({
      object: "list",
      data: [row("extract"), row("annotate")],
      has_more: false,
    });
  });
  try {
    const result = await client.callTool({
      name: "lbb_model_choice",
      arguments: { action: "choices" },
    });
    assert.notEqual(result.isError, true);
    assert.match(
      JSON.stringify(payload(result).data),
      /"use":"annotate"/,
      "the unknown use is in the answer",
    );

    // A use this server does not list is still no argument.
    const refused = await client.callTool({
      name: "lbb_model_choice",
      arguments: { action: "choices", use: "annotate" },
    });
    assert.equal(refused.isError, true);
    const put = await client.callTool({
      name: "lbb_model_choice_manage",
      arguments: {
        action: "put_choice",
        use: "annotate",
        provider: "mock",
        model: "m",
      },
    });
    assert.equal(put.isError, true);
    assert.equal(seen.length, 1, "only the first call sent a request");
  } finally {
    await client.close();
  }
});

test("lbb_evals shows an experiment that changes a use a newer server adds as it came", async () => {
  const experiment = {
    id: "exp_1",
    object: "eval_experiment",
    change: { kind: "model", use: "annotate" },
  };
  const client = await connect(async () =>
    ok({ object: "list", data: [experiment], has_more: false }),
  );
  try {
    const result = await client.callTool({
      name: "lbb_evals",
      arguments: { action: "experiments" },
    });
    assert.notEqual(result.isError, true);
    assert.match(JSON.stringify(payload(result).data), /"use":"annotate"/);
  } finally {
    await client.close();
  }
});
