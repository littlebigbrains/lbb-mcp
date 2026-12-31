import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { type FetchLike } from "@littlebigbrain/client";
import * as publicApi from "./index.js";
import { canonicalize, connect, ok, type Call } from "./test-support.js";

test("pins the programmatic MCP package entrypoint", () => {
  assert.deepEqual(Object.keys(publicApi).sort(), [
    "buildLbbServer",
    "createMcpHttpServer",
    "registerLbbTools",
  ]);
});

test("exposes the Little Big Brain tool belt with annotations", async () => {
  const client = await connect(async () => ok());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "lbb_commit",
    "lbb_configure",
    "lbb_datasets",
    "lbb_datasets_delete",
    "lbb_datasets_manage",
    "lbb_embeddings",
    "lbb_embeddings_delete",
    "lbb_embeddings_manage",
    "lbb_evals",
    "lbb_evals_delete",
    "lbb_evals_manage",
    "lbb_files",
    "lbb_fit_sources",
    "lbb_fit_sources_delete",
    "lbb_fit_sources_manage",
    "lbb_inspect",
    "lbb_model_choice",
    "lbb_model_choice_manage",
    "lbb_models",
    "lbb_query",
    "lbb_rdf",
    "lbb_reviews",
    "lbb_reviews_manage",
    "lbb_workflows",
    "lbb_workflows_delete",
    "lbb_workflows_manage",
  ]);

  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  // Claude directory rules: each tool has a title, a name of at most 64
  // characters, and is read only or marked as one that changes data.
  for (const tool of tools) {
    assert.ok(tool.title && tool.title.length <= 40, tool.name);
    assert.ok(tool.name.length <= 64, tool.name);
    assert.ok(
      tool.annotations?.readOnlyHint === true ||
        tool.annotations?.destructiveHint === true,
      tool.name,
    );
  }
  assert.equal(byName.lbb_query.title, "Query graph");
  assert.equal(byName.lbb_models.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_inspect.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_query.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_embeddings.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_embeddings_manage.annotations?.readOnlyHint, false);
  assert.equal(byName.lbb_embeddings_manage.annotations?.destructiveHint, true);
  assert.equal(byName.lbb_embeddings_delete.annotations?.destructiveHint, true);
  assert.equal(byName.lbb_fit_sources.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_fit_sources_manage.annotations?.readOnlyHint, false);
  assert.equal(
    byName.lbb_fit_sources_delete.annotations?.destructiveHint,
    true,
  );
  assert.equal(byName.lbb_workflows.annotations?.readOnlyHint, true);
  assert.deepEqual(
    (
      byName.lbb_workflows.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      }
    ).properties.action?.enum,
    [
      "starters",
      "list",
      "get",
      "preview",
      "workflows",
      "queue",
      "revisions",
      "revision",
      "run_results",
      "tests",
      "tests_get",
    ],
  );
  // Files: read only, the list and the parsed pages with their boxes.
  assert.equal(byName.lbb_files.annotations?.readOnlyHint, true);
  assert.deepEqual(
    (
      byName.lbb_files.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      }
    ).properties.action?.enum,
    ["list", "pages", "datasets"],
  );
  // The list filters: a parse status (waiting: none yet) and a part of the name.
  assert.deepEqual(
    (
      byName.lbb_files.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      }
    ).properties.parse_status?.enum,
    ["parsed", "waiting", "unsupported", "failed"],
  );
  assert.equal(byName.lbb_workflows_manage.annotations?.readOnlyHint, false);
  assert.equal(byName.lbb_workflows_manage.annotations?.destructiveHint, true);
  assert.equal(byName.lbb_workflows_delete.annotations?.destructiveHint, true);
  // Developer workflows: the workflow settings, and pause and resume.
  const workflowManage = byName.lbb_workflows_manage.inputSchema as {
    properties: Record<string, { type?: string; enum?: string[] }>;
  };
  assert.deepEqual(workflowManage.properties.action?.enum, [
    "use",
    "refresh",
    "pause",
    "resume",
    "define",
    "run",
    "activate",
    "tests_create",
    "tests_answer",
    "tests_cancel",
  ]);
  // An activation changes what a workflow does from then on and deletes
  // no data: no approval, and the tool says so.
  for (const field of ["revision", "expected_revision"])
    assert.equal(workflowManage.properties[field]?.type, "string", field);
  assert.match(
    byName.lbb_workflows_manage.description ?? "",
    /deletes no data, so it asks nobody first/,
  );
  for (const field of ["workflow", "owns"])
    assert.equal(workflowManage.properties[field]?.type, "object", field);
  for (const field of ["batch", "shards", "window"])
    assert.equal(workflowManage.properties[field]?.type, "integer", field);
  for (const field of ["route_by", "trigger", "fan_in", "on_exhausted"])
    assert.equal(workflowManage.properties[field]?.type, "string", field);
  assert.equal(workflowManage.properties.budget_usd_per_month?.type, "number");
  assert.equal(byName.lbb_model_choice.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_model_choice_manage.annotations?.readOnlyHint, false);
  assert.equal(
    byName.lbb_model_choice_manage.annotations?.destructiveHint,
    true,
  );
  assert.match(
    byName.lbb_model_choice_manage.description ?? "",
    /switch only what the user confirmed/,
  );
  // Reviews: read only, and the writes that answer them.
  assert.equal(byName.lbb_reviews.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_reviews_manage.annotations?.readOnlyHint, false);
  // Accepting an item commits facts or applies an ontology change.
  assert.equal(byName.lbb_reviews_manage.annotations?.destructiveHint, true);
  const actionsOf = (name: string) =>
    (
      byName[name].inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      }
    ).properties.action?.enum;
  // Only a free estimate is read-only. The paid comparison is a separate,
  // preview-first action with a bounded stop and explicit model/artifact pins.
  const datasets = byName.lbb_datasets;
  const manage = byName.lbb_datasets_manage;
  assert.ok(actionsOf(datasets.name)?.includes("route_comparison_estimate"));
  assert.ok(!actionsOf(datasets.name)?.includes("route_comparison"));
  assert.ok(actionsOf(manage.name)?.includes("route_comparison"));
  assert.match(
    datasets.description ?? "",
    /route_comparison_estimate .*without model calls or spend/,
  );
  assert.match(
    datasets.description ?? "",
    /lbb_datasets_manage to preview and mint confirm before asking/,
  );
  assert.match(
    manage.description ?? "",
    /route_comparison .*non-idempotent paid diagnostic/,
  );
  assert.match(manage.description ?? "", /dry_run defaults to true/);
  assert.match(manage.description ?? "", /Jev ceiling is unverified/);
  assert.match(manage.description ?? "", /Repeating the run can spend again/);
  const comparisonFields = manage.inputSchema.properties as Record<
    string,
    { type?: string; minimum?: number; maximum?: number; required?: string[] }
  >;
  for (const field of [
    "id",
    "version",
    "root_digest",
    "graph_epoch",
    "model",
    "expected_estimate_digest",
    "confirm",
  ])
    assert.equal(comparisonFields[field]?.type, "string", field);
  assert.ok(!("expected_preview_digest" in comparisonFields));
  assert.match(
    JSON.stringify(comparisonFields.guard),
    /expected_preview_digest/,
  );
  assert.match(JSON.stringify(comparisonFields.source), /synthetic_routes/);
  assert.doesNotMatch(JSON.stringify(comparisonFields.source), /"calls"/);
  assert.equal(comparisonFields.stop_micro_usd?.type, "integer");
  assert.equal(comparisonFields.stop_micro_usd?.minimum, 1);
  assert.equal(comparisonFields.stop_micro_usd?.maximum, 100_000_000);
  assert.deepEqual(comparisonFields.expected_jev?.required?.sort(), [
    "model",
    "provider",
  ]);
  assert.deepEqual(comparisonFields.pins?.required?.sort(), [
    "adapter_sha256",
    "base_sha256",
    "config_sha256",
    "model",
  ]);
  assert.deepEqual(actionsOf("lbb_reviews"), ["list", "get", "patterns"]);
  assert.deepEqual(actionsOf("lbb_reviews_manage"), [
    "create",
    "answer",
    "answer_batch",
    "comment",
    "withdraw",
  ]);
  assert.match(
    byName.lbb_reviews_manage.description ?? "",
    /answer only what the user decided/,
  );
  assert.equal(byName.lbb_commit.annotations?.readOnlyHint, false);
  assert.equal(byName.lbb_commit.annotations?.idempotentHint, true);
  assert.equal(byName.lbb_commit.annotations?.destructiveHint, true);
  const commitProperties = byName.lbb_commit.inputSchema.properties as Record<
    string,
    {
      type?: string;
      enum?: string[];
      additionalProperties?: unknown;
    }
  >;
  assert.deepEqual(commitProperties.mode.enum, [
    "facts",
    "retract",
    "search_feedback",
    "records",
  ]);
  assert.equal(commitProperties.records.type, "object");
  assert.notEqual(commitProperties.records.additionalProperties, false);
  assert.equal(commitProperties.expected_graph_epoch.type, "string");
  assert.equal(byName.lbb_configure.annotations?.readOnlyHint, false);
  assert.equal(byName.lbb_configure.annotations?.idempotentHint, undefined);
  assert.match(
    byName.lbb_commit.description ?? "",
    /Feedback grades: 3=ideal\/good, 1=partial, 0=bad/,
  );
  // lbb_query teaches the SPARQL IRI scheme so an agent can write a valid query
  // without first reverse-engineering term IRIs from the ontology.
  assert.match(
    byName.lbb_query.description ?? "",
    /littlebigbrain\.com\/r\/NAME/,
  );
  assert.match(byName.lbb_query.description ?? "", /content-addressed/);
  // SPARQL text teaches the search pattern, and lbb_models reads activity.
  const queryText = (
    byName.lbb_query.inputSchema as {
      properties: Record<string, { description?: string }>;
    }
  ).properties.query.description;
  assert.match(queryText ?? "", /search:similarTo/);
  assert.match(queryText ?? "", /search field reports the plan/);
  const modelActions = (
    byName.lbb_models.inputSchema as {
      properties: Record<string, { enum?: string[] }>;
    }
  ).properties.action.enum;
  assert.ok(modelActions?.includes("activity"));
  // lbb_evals reads; lbb_evals_manage writes. No action is in both.
  const evalReads = actionsOf("lbb_evals") ?? [];
  const evalWrites = actionsOf("lbb_evals_manage") ?? [];
  assert.deepEqual(
    evalReads.filter((action) => evalWrites.includes(action)),
    [],
  );
  assert.equal(byName.lbb_evals.annotations?.readOnlyHint, true);
  assert.equal(byName.lbb_evals_manage.annotations?.destructiveHint, true);
  for (const action of ["summary", "checks", "datasets_get", "experiment"])
    assert.ok(evalReads.includes(action), action);
  for (const action of ["label", "review_check", "datasets_create", "delete"])
    assert.ok(evalWrites.includes(action), action);
  const evalActions = [...evalReads, ...evalWrites];
  for (const action of [
    "checks_summary",
    "checks",
    "review_check",
    "run_answers",
    "datasets",
    "datasets_get",
    "datasets_export",
    "datasets_create",
    "datasets_items",
    "experiments",
    "experiment",
    "experiments_estimate",
    "experiments_create",
    "experiments_cancel",
  ]) {
    assert.ok(evalActions?.includes(action), action);
  }
  // GPU runs: the reads and the free estimates are in lbb_evals; what starts, continues or stops a run is in lbb_evals_manage.
  for (const action of [
    "gpus",
    "gpu_runs",
    "run_models",
    "model_get",
    "model_logs",
    "model_estimate",
    "box_run_estimate",
    "box_run_logs",
  ])
    assert.ok(evalReads.includes(action), action);
  for (const action of [
    "model_train",
    "model_cancel",
    "model_continue",
    "box_run_add",
    "box_run_cancel",
  ])
    assert.ok(evalWrites.includes(action), action);
  // The comparison of models is read only: the six actions are in lbb_evals and none is a write.
  for (const action of [
    "models",
    "model_diff",
    "effects",
    "seeds",
    "progress",
    "best",
  ]) {
    assert.ok(evalReads.includes(action), action);
    assert.ok(!evalWrites.includes(action), action);
  }
  // A model that ran outside LBB: the record is written in lbb_evals_manage and read with model_get and run_models.
  for (const action of [
    "model_start",
    "model_log",
    "model_finish",
    "model_note",
    "model_results",
    "models_import",
  ])
    assert.ok(evalWrites.includes(action), action);
  // The fields of a training run are the ones of the routes: a run is its GPU, region and limits, a dataset is {id, role, weight}.
  type Field = {
    type?: string;
    enum?: string[];
    required?: string[];
    properties?: Record<string, Field>;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    minItems?: number;
    maxItems?: number;
    additionalProperties?: { type?: string } | boolean;
    items?: {
      required?: string[];
      additionalProperties?: boolean;
      properties?: Record<string, Field>;
    };
  };
  for (const name of ["lbb_evals", "lbb_evals_manage"]) {
    const fields = byName[name].inputSchema.properties as Record<string, Field>;
    for (const field of ["recipe", "gpu", "region", "idempotency_key"])
      assert.equal(fields[field]?.type, "string", `${name} ${field}`);
    assert.equal(fields.params?.type, "object", `${name} params`);
    assert.deepEqual(fields.params?.additionalProperties, { type: "string" });
    assert.equal(fields.max_eur?.type, "number", `${name} max_eur`);
    assert.equal(fields.max_eur?.exclusiveMinimum, 0);
    assert.equal(fields.max_eur?.maximum, 1000);
    assert.equal(fields.max_minutes?.type, "integer", `${name} max_minutes`);
    assert.equal(fields.max_minutes?.minimum, 1);
    assert.equal(fields.max_minutes?.maximum, 720);
    assert.equal(fields.datasets?.type, "array", `${name} datasets`);
    assert.equal(fields.datasets?.minItems, 1);
    // A dataset names one of id (in LBB) or described (outside LBB): neither is required by the schema, a refine says so.
    assert.deepEqual(fields.datasets?.items?.required?.sort(), ["role"]);
    assert.equal(fields.datasets?.items?.additionalProperties, false);
    assert.deepEqual(fields.datasets?.items?.properties?.role?.enum, [
      "train",
      "val",
    ]);
    assert.equal(fields.datasets?.items?.properties?.weight?.type, "number");
    assert.equal(fields.evaluate?.type, "array", `${name} evaluate`);
    assert.deepEqual(fields.evaluate?.items?.required, ["dataset"]);
    assert.equal(fields.evaluate?.items?.additionalProperties, false);
    assert.deepEqual(
      Object.keys(fields.evaluate?.items?.properties ?? {}).sort(),
      ["dataset", "experiment"],
    );
  }
  // The fields of a model that ran outside LBB are the ones of the routes, in both tools' schemas.
  for (const name of ["lbb_evals", "lbb_evals_manage"]) {
    const fields = byName[name].inputSchema.properties as Record<string, Field>;
    for (const field of [
      "group",
      "base",
      "architecture",
      "method",
      "parent",
      "control",
      "hypothesis",
      "notes",
      "code",
      "compute",
      "figures",
      "cost",
      "decision_note",
    ])
      assert.ok(fields[field], `${name} ${field}`);
    assert.equal(fields.points?.type, "array", `${name} points`);
    assert.equal(fields.points?.minItems, 1);
    assert.equal(fields.points?.maxItems, 1_000);
    assert.deepEqual(fields.points?.items?.required?.sort(), [
      "name",
      "step",
      "value",
    ]);
    assert.equal(fields.points?.items?.additionalProperties, false);
    assert.deepEqual(fields.decision?.enum, ["keep", "drop", "park"]);
    assert.deepEqual(fields.cost?.required?.sort(), ["amount", "currency"]);
    assert.deepEqual(fields.cost?.properties?.currency?.enum, ["eur", "usd"]);
    assert.deepEqual(fields.outputs?.items?.required?.sort(), [
      "kind",
      "sha256",
    ]);
    assert.deepEqual(fields.base?.required, ["name"]);
    assert.deepEqual(fields.parent?.required, ["model"]);
    assert.deepEqual(fields.reward?.items?.required?.sort(), ["kind", "ref"]);
    // A status of a model that ran outside LBB: planned at its start, stopped at its end.
    assert.ok(fields.status?.enum?.includes("planned"), `${name} planned`);
    assert.ok(fields.status?.enum?.includes("stopped"), `${name} stopped`);
    // The datasets of model_start name a release and the rows used, besides the id, the role and the weight, or
    // data outside LBB (described) in place of the id.
    assert.deepEqual(
      Object.keys(fields.datasets?.items?.properties ?? {}).sort(),
      ["described", "id", "release", "role", "rows", "weight"],
    );
    assert.deepEqual(fields.datasets?.items?.required?.sort(), ["role"]);
    assert.deepEqual(
      fields.datasets?.items?.properties?.described?.required?.sort(),
      ["name", "version"],
    );
    // Reported results and the import: the fields of the two routes, in both tools' schemas.
    assert.equal(fields.results?.type, "array", `${name} results`);
    assert.equal(fields.results?.minItems, 1);
    assert.equal(fields.results?.maxItems, 200);
    assert.deepEqual(fields.results?.items?.required?.sort(), [
      "label",
      "scorer",
      "test",
      "value",
    ]);
    assert.equal(fields.results?.items?.additionalProperties, false);
    assert.equal(fields.dry_run?.type, "boolean", `${name} dry_run`);
    assert.equal(fields.import_datasets?.maxItems, 200);
    assert.deepEqual(fields.import_datasets?.items?.required?.sort(), [
      "name",
      "version",
    ]);
    assert.equal(fields.import_models?.maxItems, 100);
    assert.deepEqual(fields.import_models?.items?.required, ["name"]);
    assert.deepEqual(fields.import_models?.items?.properties?.status?.enum, [
      "done",
      "failed",
      "stopped",
    ]);
    assert.equal(fields.import_results?.maxItems, 2_000);
    assert.deepEqual(fields.import_results?.items?.required?.sort(), [
      "model",
      "result",
    ]);
  }
  for (const name of ["lbb_evals", "lbb_evals_manage"]) {
    assert.match(
      byName[name].description ?? "",
      /frozen rel_ version as id \(not release\)/,
    );
    assert.match(
      byName[name].description ?? "",
      /train or val split|role train or val/,
    );
  }
  // Training spends the prepaid balance: the write tool says so, and asks for the estimate and the user's yes first.
  assert.match(
    byName.lbb_evals_manage.description ?? "",
    /SPENDS PREPAID BALANCE/,
  );
  assert.match(
    byName.lbb_evals_manage.description ?? "",
    /Call model_estimate \(lbb_evals\) first/,
  );
  assert.match(
    byName.lbb_evals.description ?? "",
    /get their explicit confirmation before anyone calls lbb_evals_manage model_train/,
  );
  // An experiment spends model budget: the agent shows the estimate first.
  assert.match(byName.lbb_evals.description ?? "", /experiments_estimate/);
  assert.match(
    byName.lbb_evals_manage.description ?? "",
    /review only what the user confirmed/,
  );
  // A dataset is deleted with lbb_evals_delete, which asks the person.
  assert.ok(!evalActions?.includes("datasets_delete"));
  assert.match(byName.lbb_evals_manage.description ?? "", /lbb_evals_delete/);
  assert.equal(byName.lbb_evals_delete.annotations?.destructiveHint, true);
  assert.deepEqual(
    (byName.lbb_evals_delete.inputSchema as { required?: string[] }).required,
    ["id"],
  );
  await client.close();
});

test("pins the public MCP server identity and complete tool contract", async () => {
  const client = await connect(async () => ok());
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  assert.deepEqual(client.getServerVersion(), {
    name: "lbb",
    version,
  });

  const { tools } = await client.listTools();
  const contract = tools
    .map(
      ({
        name,
        title,
        description,
        inputSchema,
        outputSchema,
        annotations,
      }) => ({
        name,
        title,
        description,
        inputSchema,
        outputSchema,
        annotations,
      }),
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  const digest = createHash("sha256")
    .update(JSON.stringify(canonicalize(contract)))
    .digest("hex");

  assert.equal(
    digest,
    "0042fa4d4af388de4d5a15fcb4562d1cf8647117ae1a73c9b12fcaaefe76390d",
  );
  await client.close();
});

test("the retired retrieval tools are no longer registered", async () => {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init) => {
    calls.push({ input, init: init ?? {} });
    return ok({});
  };
  const client = await connect(fetch);

  const { tools } = await client.listTools();
  const registered = new Set(tools.map((tool) => tool.name));
  for (const name of ["lbb_search", "lbb_ground", "lbb_decode"]) {
    assert.equal(registered.has(name), false, `${name} must not be registered`);
    const result = await client.callTool({ name, arguments: {} });
    assert.equal(result.isError, true, `${name} must not be callable`);
  }
  assert.deepEqual(calls, [], "a retired tool must issue no HTTP request");

  await client.close();
});

test("dispatch tools advertise real object input schemas (regression: object args were stringified)", async () => {
  const client = await connect(async () => ok());
  const { tools } = await client.listTools();
  const schemaOf = (name: string) =>
    tools.find((tool) => tool.name === name)?.inputSchema as {
      type: string;
      properties: Record<
        string,
        { type?: string; enum?: string[]; properties?: Record<string, unknown> }
      >;
    };

  // lbb_inspect/lbb_query/lbb_configure dispatch on a discriminant, so their
  // schemas are z.discriminatedUnion. The MCP SDK only advertises a JSON Schema for
  // a ZodObject (it reads `.shape`); a union advertised an empty `properties: {}`,
  // which made clients stringify object-valued args (publish-schema
  // `ontology`/`shapes` sources and the structured-query `body`) so the server rejected
  // them as "Expected object, received string". Each tool must advertise a flattened
  // object schema with those object-valued fields typed as objects.
  const inspect = schemaOf("lbb_inspect");
  assert.equal(inspect.type, "object");
  assert.ok(
    Object.keys(inspect.properties).length > 1,
    "lbb_inspect must advertise real properties",
  );
  assert.ok(inspect.properties.action?.enum?.includes("ontology_search"));
  assert.ok(
    !inspect.properties.action?.enum?.includes("edges"),
    "lbb_inspect must not advertise the retired full edge-list action",
  );
  assert.ok(inspect.properties.action?.enum?.includes("schema"));
  assert.ok(!inspect.properties.action?.enum?.includes("schema_preview"));
  assert.ok(!inspect.properties.action?.enum?.includes("schema_audit"));

  const query = schemaOf("lbb_query");
  assert.ok(query.properties.mode?.enum?.includes("structured"));
  assert.equal(query.properties.body?.type, "object");
  assert.ok(query.properties.mode?.enum?.includes("question"));
  assert.equal(query.properties.question?.type, "string");
  assert.deepEqual(query.properties.route?.enum, [
    "lookup",
    "aggregate",
    "search",
    "history",
    "schema",
    "unanswerable",
  ]);

  const configure = schemaOf("lbb_configure");
  assert.ok(configure.properties.action?.enum?.includes("evolve_ontology"));
  assert.ok(
    configure.properties.action?.enum?.includes("publish_schema"),
    "atomic schema publication is advertised",
  );
  assert.equal(configure.properties.shapes?.type, "object");
  assert.equal(
    configure.properties.ops?.type,
    "array",
    "evolve_ontology ops advertised as an array",
  );
  assert.ok(
    configure.properties.action?.enum?.includes("suggest_ontology_change"),
    "agents can file ontology change suggestions",
  );
  assert.equal(configure.properties.change?.type, "array");
  assert.equal(
    configure.properties.facts?.type,
    "object",
    "agents can file graph facts for review",
  );
  assert.ok(inspect.properties.action?.enum?.includes("ontology_suggestions"));
  assert.ok(
    configure.properties.action?.enum?.includes("list_starters") &&
      configure.properties.action?.enum?.includes("apply_starter"),
    "agents can list and apply ontology starters",
  );
  assert.equal(configure.properties.starter?.type, "string");

  await client.close();
});

test("lbb_query advertises commit pins for SPARQL text and rejects valid-time selectors", async () => {
  const client = await connect(async () => ok());
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((tool) => tool.name === "lbb_query")
      ?.inputSchema as {
      properties: Record<string, { description?: string }>;
    };
    assert.match(
      schema.properties.query.description ?? "",
      /Valid-time as_of is unsupported; use as_of_commit_seq/,
    );
    assert.match(
      schema.properties.as_of.description ?? "",
      /Unsupported in structured and SPARQL text modes; use as_of_commit_seq/,
    );
  } finally {
    await client.close();
  }
});

test("lbb_query documents the real structured FILTER shape with a runnable example", async () => {
  // Regression for the feedback that six calls were rejected walking the error
  // strings to a filter shape: the old doc described { filter, op, value }, which
  // the server rejects (`unknown variant filter, expected compare/and/or/not`).
  // The advertised `body` description must teach the real shape and enumerate the
  // operand/value wrappers so the first attempt parses.
  const client = await connect(async () => ok());
  const { tools } = await client.listTools();
  const query = tools.find((tool) => tool.name === "lbb_query")
    ?.inputSchema as {
    properties: Record<string, { description?: string }>;
  };
  const body = query.properties.body?.description ?? "";
  assert.ok(body.includes('"compare"'), "documents the compare filter variant");
  assert.ok(
    body.includes("eq | ne | lt | le | gt | ge"),
    "enumerates comparison ops as names, not symbols",
  );
  assert.ok(body.includes('"property"'), "documents the property operand term");
  assert.ok(body.includes('"value"'), "documents the value operand term");
  assert.ok(
    body.includes('"f64"') && body.includes('"str"'),
    "enumerates the typed value wrappers",
  );
  assert.ok(
    !body.includes("{ filter: { property"),
    "drops the wrong { filter: { property }, op, value } shape that the server rejects",
  );
  await client.close();
});

/** The digest of the contract of `tools`, as the pin above computes it. */
function contractDigest(
  tools: {
    name: string;
    title?: string;
    description?: string;
    inputSchema?: unknown;
    outputSchema?: unknown;
    annotations?: unknown;
  }[],
): string {
  const contract = tools
    .map(
      ({
        name,
        title,
        description,
        inputSchema,
        outputSchema,
        annotations,
      }) => ({
        name,
        title,
        description,
        inputSchema,
        outputSchema,
        annotations,
      }),
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(contract)))
    .digest("hex");
}

test("the sandbox tools are registered only when asked, and pinned when they are", async () => {
  const sandboxTools = [
    "lbb_sandboxes",
    "lbb_sandboxes_delete",
    "lbb_sandboxes_manage",
  ];
  const off = await connect(async () => ok());
  const on = await connect(async () => ok(), { sandboxes: true });
  try {
    const offTools = (await off.listTools()).tools;
    const onTools = (await on.listTools()).tools;
    const isSandbox = (tool: { name: string }) =>
      sandboxTools.includes(tool.name);
    // Off: none of the three. The default state is the one the pin of
    // "the public MCP server identity and complete tool contract" covers.
    assert.deepEqual(offTools.filter(isSandbox), []);
    // On: the same tools as before, and the three.
    assert.deepEqual(
      onTools
        .filter(isSandbox)
        .map((tool) => tool.name)
        .sort(),
      sandboxTools,
    );
    assert.equal(
      contractDigest(onTools.filter((tool) => !isSandbox(tool))),
      contractDigest(offTools),
    );
    assert.equal(
      contractDigest(onTools.filter(isSandbox)),
      "0037429681cfa710ee7d2665c51fd96b21b43e7f13c0c56954e5c1d83d590705",
    );
  } finally {
    await off.close();
    await on.close();
  }
});

test("a host that serves many environments adds an optional environment argument, and no tool sees it", async () => {
  const calls: { url: string; body?: string }[] = [];
  const fetch: FetchLike = async (input, init) => {
    calls.push({
      url: String(input),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return ok({ graphs: [], items: [], next_cursor: null });
  };
  const plain = await connect(fetch, { sandboxes: true });
  try {
    const { tools } = await plain.listTools();
    for (const tool of tools)
      assert.equal(
        (tool.inputSchema as { properties?: Record<string, unknown> })
          .properties?.environment,
        undefined,
        tool.name,
      );
  } finally {
    await plain.close();
  }

  const client = await connect(fetch, {
    sandboxes: true,
    environmentArgument: "The environment to use.",
  });
  try {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const schema = tool.inputSchema as {
        properties?: Record<string, { type?: string }>;
        required?: string[];
      };
      assert.equal(schema.properties?.environment?.type, "string", tool.name);
      assert.ok(!schema.required?.includes("environment"), tool.name);
    }
    // A union tool and a strict tool both take it, and neither sends it on.
    for (const call of [
      { name: "lbb_inspect", arguments: { action: "graphs" } },
      { name: "lbb_sandboxes", arguments: { action: "list" } },
    ]) {
      calls.length = 0;
      const result = await client.callTool({
        ...call,
        arguments: { ...call.arguments, environment: "staging" },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      assert.ok(calls.length > 0, call.name);
      for (const sent of calls) {
        assert.doesNotMatch(sent.url, /environment|staging/, call.name);
        assert.doesNotMatch(sent.body ?? "", /staging/, call.name);
      }
    }
    // The argument is an environment ID, nothing else.
    const bad = await client.callTool({
      name: "lbb_inspect",
      arguments: { action: "graphs", environment: "Not An Id" },
    });
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
  }
});
