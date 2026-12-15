import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { FetchLike, Schemas } from "@littlebigbrain/client";
import { SANDBOX_TIMING } from "./sandboxes-tool.js";
import {
  connect as connectTools,
  ok,
  payload,
  sent,
  type Call,
} from "./test-support.js";

// The GPU additions of the sandbox tools: `gpu_options`, a `create` with `gpu`, the refusals with their next
// steps, `files_keep`, and the words the descriptions teach an agent.

const connect = (fetch: FetchLike) => connectTools(fetch, { sandboxes: true });

const SBX = "sbx_0000000000001";

type Sandbox = Schemas["Sandbox"];

function gpuSandbox(
  status: Sandbox["status"],
  over: Record<string, unknown> = {},
): Sandbox {
  return {
    id: SBX,
    object: "sandbox",
    created: 1_793_174_400,
    created_by: "key:k1",
    expires_at: 1_793_188_800,
    auto_stop_seconds: 900,
    kind: "sandbox",
    limits: {
      vcpus: 8,
      memory_mib: 32_768,
      disk_mib: 20_480,
    },
    metadata: {},
    network: true,
    network_mode: "supplier_open",
    backend: "runpod",
    gpu: { type: "RTX 4090", count: 1 },
    region: "EU-RO-1",
    price: { per_hour: { amount: 0.8934, currency: "eur" } },
    resumable: false,
    cost: {
      settled_micro_usd: 0,
      estimate_micro_usd: 0,
      open_micro_usd: 0,
      so_far: { amount: 0, currency: "eur" },
      max: { amount: 2, currency: "eur" },
    },
    status,
    template: { id: "sbt_lbb_python_gpu", name: "lbb/python-gpu" },
    usage: { vcpu_seconds: 0, memory_gib_seconds: 0, disk_gib_seconds: 0 },
    ...over,
  } as Sandbox;
}

const OPTIONS = {
  object: "list",
  data: [
    {
      type: "RTX 4090",
      memory_gb: 24,
      price: { per_hour: { amount: 0.8934, currency: "eur" } },
      regions: [
        { id: "EU-RO-1", stock: "high" },
        { id: "EU-CZ-1", stock: "none" },
      ],
    },
    {
      type: "A100 80GB",
      memory_gb: 80,
      price: { per_hour: { amount: 2.4, currency: "eur" } },
      regions: [{ id: "EU-SE-1", stock: "low" }],
    },
  ],
};

/** A fake fetch with a queue of answers for each `METHOD path`, the last one repeating. */
function scripted(script: Record<string, unknown[]>) {
  const calls: Call[] = [];
  const position = new Map<string, number>();
  const fetch: FetchLike = async (input, init) => {
    const call = { input, init: init ?? {} };
    calls.push(call);
    const { method, path } = sent(call);
    const key = `${method} ${path}`;
    const replies = script[key];
    if (replies === undefined) return failure(404, "unknown_route", key);
    const index = position.get(key) ?? 0;
    position.set(key, index + 1);
    const reply = replies[Math.min(index, replies.length - 1)];
    return typeof reply === "function"
      ? (reply as () => Awaited<ReturnType<FetchLike>>)()
      : ok(reply);
  };
  return { calls, fetch };
}

const failure = (
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) => ({
  ok: false,
  status,
  text: async () =>
    JSON.stringify({
      error: {
        type: "conflict_error",
        code,
        message,
        param: null,
        ...(details ? { details } : {}),
      },
    }),
});

const refuses =
  (status: number, code: string, message: string, details?: object) => () =>
    failure(status, code, message, details as Record<string, unknown>);

async function callTool(
  client: Awaited<ReturnType<typeof connect>>,
  name: string,
  args: Record<string, unknown>,
) {
  return client.callTool({ name, arguments: args });
}

function errorOf(result: Awaited<ReturnType<typeof callTool>>) {
  assert.equal(result.isError, true, JSON.stringify(result));
  return (
    result.structuredContent as {
      error: { code: string; message: string; status: number | null };
    }
  ).error;
}

const GPU_CREATE = {
  action: "create",
  gpu: "RTX 4090",
  max_eur: 2,
  network_mode: "supplier_open",
  wait_ms: 0,
} as const;

test("gpu_options reads the live catalog, with the price of an hour and the stock of each region", async () => {
  const { calls, fetch } = scripted({
    "GET /v1/sandboxes/gpu-options": [OPTIONS],
  });
  const client = await connect(fetch);
  try {
    const result = await callTool(client, "lbb_sandboxes", {
      action: "gpu_options",
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.equal(sent(calls[0]).method, "GET");
    const answer = payload(result);
    const data = answer.data as {
      data: Array<{ type: string }>;
      prices: string[];
    };
    assert.deepEqual(
      data.data.map((option) => option.type),
      ["RTX 4090", "A100 80GB"],
    );
    assert.deepEqual(data.prices, [
      "RTX 4090 (24 GB) €0.8934 an hour; EU-RO-1 high, EU-CZ-1 none",
      "A100 80GB (80 GB) €2.40 an hour; EU-SE-1 low",
    ]);
    assert.match(
      JSON.stringify(answer.next),
      /action=create gpu=<type> max_eur=<cap> network_mode=supplier_open/,
    );
    // An action takes only its own arguments.
    const stray = await callTool(client, "lbb_sandboxes", {
      action: "gpu_options",
      sandbox: SBX,
    });
    assert.match(errorOf(stray).message, /does not take `sandbox`/);
    assert.equal(calls.length, 1);
  } finally {
    await client.close();
  }
});

test("gpu_options takes a bare list too, and an environment without GPU sandboxes answers with its next step", async () => {
  const bare = scripted({ "GET /v1/sandboxes/gpu-options": [OPTIONS.data] });
  const first = await connect(bare.fetch);
  try {
    const result = await callTool(first, "lbb_sandboxes", {
      action: "gpu_options",
    });
    assert.notEqual(result.isError, true);
    assert.equal((payload(result).data as { data: unknown[] }).data.length, 2);
  } finally {
    await first.close();
  }
  const off = scripted({
    "GET /v1/sandboxes/gpu-options": [
      refuses(
        409,
        "sandbox_gpu_not_enabled",
        "GPU sandboxes are not enabled for this environment.",
      ),
    ],
  });
  const second = await connect(off.fetch);
  try {
    const error = errorOf(
      await callTool(second, "lbb_sandboxes", { action: "gpu_options" }),
    );
    assert.equal(error.code, "sandbox_gpu_not_enabled");
    assert.equal(error.status, 409);
    assert.match(error.message, /^GPU sandboxes are not enabled for this/);
    assert.match(error.message, /ask an owner of the environment, or LBB/);
    assert.match(error.message, /Retrying does not help/);
  } finally {
    await second.close();
  }
});

test("a GPU create sends the template, the limit, the cap and the consent under a key, then waits for running", async () => {
  const { calls, fetch } = scripted({
    "POST /v1/sandboxes": [
      gpuSandbox("starting", { status_detail: "pulling_image" }),
    ],
    "GET /v1/sandboxes/get": [
      gpuSandbox("starting", { status_detail: "connecting" }),
      gpuSandbox("running"),
    ],
  });
  const client = await connect(fetch);
  const timing = { ...SANDBOX_TIMING };
  Object.assign(SANDBOX_TIMING, { pauseMs: 1, pauseMaxMs: 2 });
  try {
    const result = await callTool(client, "lbb_sandboxes_manage", {
      ...GPU_CREATE,
      region: "EU-RO-1",
      limits: { disk_mib: 20_480 },
      wait_ms: 5_000,
      idempotency_key: "train-7",
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const [create, ...reads] = calls.map(sent);
    assert.equal(create.method, "POST");
    assert.equal(create.path, "/v1/sandboxes");
    assert.equal(create.key, "train-7");
    assert.deepEqual(create.body, {
      template: "lbb/python-gpu",
      limits: { disk_mib: 20_480, gpu: { type: "RTX 4090", count: 1 } },
      region: "EU-RO-1",
      max_eur: 2,
      network_mode: "supplier_open",
    });
    assert.equal(reads.length, 2);
    const answer = payload(result) as ReturnType<typeof payload> & {
      idempotency_key?: string;
    };
    assert.equal(answer.idempotency_key, "train-7");
    assert.match(
      answer.summary,
      /^sandbox sbx_0000000000001 running, template lbb\/python-gpu; GPU RTX 4090 in EU-RO-1, €0\.8934 an hour, cost cap €2\.00, €0\.00 so far\./,
    );
    assert.match(answer.summary, /It costs money until it ends/);
    assert.match(
      answer.summary,
      /A stop destroys the pod and the workspace: keep results with files_keep first/,
    );
    const data = answer.data as Record<string, unknown>;
    assert.equal(data.status, "running");
    assert.equal(data.backend, "runpod");
    assert.deepEqual(data.gpu, { type: "RTX 4090", count: 1 });
    assert.equal(data.resumable, false);
  } finally {
    Object.assign(SANDBOX_TIMING, timing);
    await client.close();
  }
});

test("a GPU create that is still starting after its wait answers where the start is and how to read it again", async () => {
  const { calls, fetch } = scripted({
    "POST /v1/sandboxes": [
      gpuSandbox("starting", { status_detail: "pulling_image" }),
    ],
  });
  const client = await connect(fetch);
  try {
    const result = await callTool(client, "lbb_sandboxes_manage", GPU_CREATE);
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.equal(calls.length, 1);
    const answer = payload(result);
    assert.match(
      answer.summary,
      /sandbox sbx_0000000000001 starting \(pulling_image\), template lbb\/python-gpu; GPU RTX 4090/,
    );
    assert.match(
      answer.summary,
      /it is not running yet: read it again with lbb_sandboxes action=retrieve until its status is running/,
    );
  } finally {
    await client.close();
  }
});

test("a GPU create without the cap, the consent or the type is refused before any request", async () => {
  const { calls, fetch } = scripted({});
  const client = await connect(fetch);
  try {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [
        { ...GPU_CREATE, max_eur: undefined },
        /requires max_eur[^]*show the person/,
      ],
      [
        { ...GPU_CREATE, network_mode: undefined },
        /requires network_mode supplier_open[^]*consent/,
      ],
      [{ ...GPU_CREATE, gpu: "  " }, /needs a GPU type/],
      [{ action: "create", max_eur: 2 }, /for a GPU sandbox: pass gpu too/],
      [
        { action: "create", network_mode: "supplier_open" },
        /for a GPU sandbox: pass gpu too/,
      ],
      [
        { action: "create", region: "EU-RO-1" },
        /for a GPU sandbox: pass gpu too/,
      ],
      [
        { ...GPU_CREATE, action: "run", code: "pass" },
        /run takes no GPU[^]*action=create \(gpu, max_eur, network_mode\)/,
      ],
      [
        { action: "update", sandbox: SBX, gpu: "RTX 4090" },
        /update does not take `gpu`/,
      ],
    ];
    for (const [args, message] of cases) {
      const error = errorOf(
        await callTool(client, "lbb_sandboxes_manage", args),
      );
      assert.match(error.message, message, JSON.stringify(args));
      assert.match(error.message, /Nothing was sent|does not take/);
    }
    assert.equal(calls.length, 0);
    // The cap is a positive number: the schema refuses 0 and a text.
    for (const max_eur of [0, -1, "2"]) {
      const result = await callTool(client, "lbb_sandboxes_manage", {
        ...GPU_CREATE,
        max_eur,
      });
      assert.equal(result.isError, true, String(max_eur));
    }
    assert.equal(calls.length, 0);
  } finally {
    await client.close();
  }
});

test("each refusal of a GPU create keeps its code and gets a next step in plain words", async () => {
  const cases: Array<{
    status: number;
    code: string;
    next: RegExp;
  }> = [
    {
      status: 409,
      code: "sandbox_gpu_not_enabled",
      next: /ask an owner of the environment, or LBB, to turn them on/,
    },
    {
      status: 409,
      code: "sandbox_gpu_busy",
      next: /lbb_sandboxes action=list status=running/,
    },
    {
      status: 503,
      code: "sandbox_capacity_unavailable",
      next: /action=gpu_options[^]*show the person the new price[^]*a new one: the old key answers the sandbox that failed/,
    },
    {
      status: 409,
      code: "sandbox_egress_not_available",
      next: /Leave out network and pass network_mode supplier_open/,
    },
  ];
  for (const { status, code, next } of cases) {
    const { fetch } = scripted({
      "POST /v1/sandboxes": [refuses(status, code, "The server's sentence.")],
    });
    const client = await connect(fetch);
    try {
      const result = await callTool(client, "lbb_sandboxes_manage", GPU_CREATE);
      const error = errorOf(result);
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert.match(error.message, /^The server's sentence\. /, code);
      assert.match(error.message, next, code);
      // The key of the call is in the answer, so that the call can be sent again.
      assert.match(
        JSON.stringify(result.structuredContent),
        /"idempotency_key":"sandboxes\.create/,
      );
      // A refusal of the capacity is known whole: nothing started, so the outcome is not unknown.
      assert.doesNotMatch(error.message, /outcome is unknown/, code);
    } finally {
      await client.close();
    }
  }
});

test("the network codes of a create with no GPU keep the server's own words", async () => {
  for (const [status, code] of [
    [503, "sandbox_capacity_unavailable"],
    [409, "sandbox_egress_not_available"],
  ] as const) {
    const { fetch } = scripted({
      "POST /v1/sandboxes": [refuses(status, code, "no network")],
    });
    const client = await connect(fetch);
    try {
      const error = errorOf(
        await callTool(client, "lbb_sandboxes_manage", {
          action: "create",
          network: true,
        }),
      );
      assert.equal(error.code, code);
      // The server's words, and for a 5xx the unknown outcome of every call that runs code.
      assert.match(error.message, /^no network/);
      assert.doesNotMatch(error.message, /gpu_options|supplier_open/);
    } finally {
      await client.close();
    }
  }
});

test("a GPU create that the balance refuses names the cap, the shortfall and the top-up page", async () => {
  const { fetch } = scripted({
    "POST /v1/sandboxes": [
      refuses(
        402,
        "balance_insufficient",
        "the prepaid balance does not cover this sandbox",
        { balance_eur: 0.5, max_eur: 2, short_eur: 1.5, currency: "eur" },
      ),
    ],
  });
  const client = await connect(fetch);
  try {
    const error = errorOf(
      await callTool(client, "lbb_sandboxes_manage", GPU_CREATE),
    );
    assert.equal(error.code, "balance_insufficient");
    assert.equal(error.status, 402);
    assert.match(
      error.message,
      /does not cover the cap of this GPU sandbox \(max_eur\)/,
    );
    assert.match(
      error.message,
      /short by €1\.50 \(balance €0\.50, needed €2\.00\)/,
    );
    assert.match(error.message, /Nothing was started and nothing was charged/);
    assert.match(
      error.message,
      /top up the balance at https:\/\/cloud\.littlebigbrain\.com\//,
    );
    assert.match(error.message, /or to accept a lower cap/);
  } finally {
    await client.close();
  }
});

test("a resume of a GPU sandbox says that it cannot, and what to do instead", async () => {
  const { fetch } = scripted({
    "POST /v1/sandboxes/resume": [
      refuses(
        409,
        "sandbox_resume_not_supported",
        "A GPU sandbox cannot resume.",
      ),
    ],
  });
  const client = await connect(fetch);
  try {
    const error = errorOf(
      await callTool(client, "lbb_sandboxes_manage", {
        action: "resume",
        sandbox: SBX,
      }),
    );
    assert.equal(error.code, "sandbox_resume_not_supported");
    assert.match(error.message, /^A GPU sandbox cannot resume\. /);
    assert.match(
      error.message,
      /Keep what the person needs as Files before you stop one/,
    );
    assert.match(error.message, /action=files_keep/);
  } finally {
    await client.close();
  }
});

test("a stopped GPU sandbox shows that it is gone and cannot resume", async () => {
  const { fetch } = scripted({
    "POST /v1/sandboxes/stop": [
      gpuSandbox("destroying", { status_reason: "requested" }),
    ],
  });
  const client = await connect(fetch);
  try {
    const result = await callTool(client, "lbb_sandboxes_manage", {
      action: "stop",
      sandbox: SBX,
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const answer = payload(result);
    assert.match(answer.summary, /destroying \(requested\)/);
    assert.match(answer.summary, /GPU RTX 4090 in EU-RO-1/);
    assert.equal((answer.data as { resumable: boolean }).resumable, false);
  } finally {
    await client.close();
  }
});

test("files_keep saves a workspace file as a File of the connection's graph, or of the graph named", async () => {
  const { calls, fetch } = scripted({
    "POST /v1/files": [
      { sha256: "a".repeat(64), name: "metrics.json", created: true },
    ],
  });
  const client = await connect(fetch);
  try {
    const kept = await callTool(client, "lbb_sandboxes_manage", {
      action: "files_keep",
      sandbox: SBX,
      path: "metrics.json",
    });
    assert.notEqual(kept.isError, true, JSON.stringify(kept));
    const other = await callTool(client, "lbb_sandboxes_manage", {
      action: "files_keep",
      sandbox: SBX,
      path: "train.txt",
      graph: "outputs",
    });
    assert.notEqual(other.isError, true, JSON.stringify(other));
    const [first, second] = calls.map(sent);
    assert.equal(first.method, "POST");
    assert.equal(first.path, "/v1/files");
    assert.equal(first.query.source_sandbox, SBX);
    assert.equal(first.query.source_path, "metrics.json");
    assert.equal(first.query.graph, "g");
    assert.equal(second.query.graph, "outputs");
    // It needs the sandbox and the path, and takes no other argument.
    for (const args of [
      { action: "files_keep", path: "metrics.json" },
      { action: "files_keep", sandbox: SBX },
      { action: "files_keep", sandbox: SBX, path: "a.json", recursive: true },
    ]) {
      assert.equal(
        (await callTool(client, "lbb_sandboxes_manage", args)).isError,
        true,
        JSON.stringify(args),
      );
    }
    assert.equal(calls.length, 2);
  } finally {
    await client.close();
  }
});

test("the descriptions teach an agent to show the price and the cap, to keep results, and that a stop destroys the pod", async () => {
  const client = await connect(async () => ok());
  try {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    const manage = byName.lbb_sandboxes_manage.description ?? "";
    const read = byName.lbb_sandboxes.description ?? "";
    assert.match(
      manage,
      /Before you create one, read lbb_sandboxes action=gpu_options and show the person the GPU, the price of an hour and the cap you will pass as max_eur, and wait for their yes/,
    );
    assert.match(manage, /holds the whole max_eur from the prepaid balance/);
    assert.match(manage, /network_mode supplier_open is the person's consent/);
    assert.match(
      manage,
      /A stop destroys the pod: stop and an auto stop end the GPU sandbox and its workspace for good/,
    );
    assert.match(manage, /resume answers 409 sandbox_resume_not_supported/);
    assert.match(
      manage,
      /Before you stop it, keep what the person needs as Files with files_keep/,
    );
    assert.match(manage, /a command that is running keeps the sandbox busy/);
    assert.match(read, /gpu_options \(no argument\)/);
    assert.match(read, /show the price to the person/);
    const properties = (
      byName.lbb_sandboxes_manage.inputSchema as {
        properties: Record<string, { description?: string; enum?: string[] }>;
      }
    ).properties;
    assert.deepEqual(properties.network_mode.enum, ["supplier_open"]);
    assert.match(
      properties.max_eur.description ?? "",
      /holds all of it from the balance/,
    );
    assert.match(
      properties.gpu.description ?? "",
      /Show the person the price and the cap first/,
    );
  } finally {
    await client.close();
  }
});

/** A page of the public docs, found in an ancestor of the working directory. */
function page(name: string): string | undefined {
  let dir = process.cwd();
  for (;;) {
    const candidate = resolve(dir, "docs-site/src/content/docs", name);
    if (existsSync(candidate)) return readFileSync(candidate, "utf8");
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

test("the tool calls that the docs show use an action and arguments that the tools have", async (t) => {
  const pages = ["guides/train-on-a-gpu-sandbox.mdx", "sdks/mcp.mdx"].map(
    (name) => [name, page(name)] as const,
  );
  if (pages.some(([, text]) => text === undefined)) {
    t.skip("the docs are not in this checkout");
    return;
  }
  const client = await connect(async () => ok());
  try {
    const { tools } = await client.listTools();
    const schemas = new Map(
      tools.map((tool) => [
        tool.name,
        tool.inputSchema as {
          properties: Record<string, { enum?: string[] }>;
        },
      ]),
    );
    let checked = 0;
    for (const [name, text] of pages) {
      for (const line of (text ?? "").split("\n")) {
        const match = /^(lbb_sandboxes(?:_manage|_delete)?) (\w+=.*)$/.exec(
          line,
        );
        if (match === null) continue;
        const schema = schemas.get(match[1]);
        assert.ok(schema, `${name}: ${match[1]} is a tool`);
        // The names of the arguments: a word before `=` that starts the text or follows a space outside quotes.
        const withoutQuotes = match[2].replace(/"(?:[^"\\]|\\.)*"/g, '""');
        for (const argument of withoutQuotes.matchAll(/(?:^|\s)(\w+)=/g)) {
          assert.ok(
            argument[1] in schema.properties,
            `${name}: ${match[1]} takes no ${argument[1]}: ${line}`,
          );
          checked += 1;
        }
        const action = /action=(\w+)/.exec(match[2])?.[1];
        if (action !== undefined)
          assert.ok(
            schema.properties.action.enum?.includes(action),
            `${name}: ${match[1]} has no action ${action}: ${line}`,
          );
      }
    }
    assert.ok(checked >= 30, `the docs show many tool calls (${checked})`);
  } finally {
    await client.close();
  }
});
