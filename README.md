# @littlebigbrain/mcp

[Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for
[little big brain](https://littlebigbrain.com), a search platform for AI
applications such as chatbots, search tools, and agents.

Connect an MCP client to search your data, follow relationships, and read the
facts behind an answer. The tools also let you load data and define validation
rules.

[Documentation](https://docs.littlebigbrain.com/sdks/mcp/) ·
[Quickstart](https://docs.littlebigbrain.com/start/quickstart/) ·
[Issues](https://github.com/littlebigbrains/lbb-mcp/issues)

[![little big brain MCP server](https://glama.ai/mcp/servers/littlebigbrains/lbb-mcp/badges/score.svg)](https://glama.ai/mcp/servers/littlebigbrains/lbb-mcp)

## Connect

Create an environment in the [console](https://cloud.littlebigbrain.com), then choose a
hosted connection or a local process.

### Hosted connection

For clients that support remote MCP with OAuth, use this URL and sign in with
your little big brain account. Replace `<environment-slug>` with your environment's slug:

```text
https://mcp.littlebigbrain.com/mcp/<environment-slug>
```

For clients that use an `mcpServers` JSON configuration:

```json
{
  "mcpServers": {
    "lbb": {
      "url": "https://mcp.littlebigbrain.com/mcp/<environment-slug>"
    }
  }
}
```

This connection uses account sign-in and does not require an environment API key.
The [connection guide](https://docs.littlebigbrain.com/sdks/mcp/#hosted-streamable-http-oauth)
includes client-specific setup, including the origin URL and `X-LBB-Stack` header
for Codex.

### Local process

Requires Node.js 18+. Copy the complete endpoint and an environment API key from
**Connect** in the console, then add them to your client's MCP configuration:

```json
{
  "mcpServers": {
    "lbb": {
      "command": "npx",
      "args": ["-y", "@littlebigbrain/mcp"],
      "env": {
        "LBB_BASE_URL": "https://<your-complete-environment-host>",
        "LBB_API_KEY": "<your-environment-api-key>"
      }
    }
  }
}
```

The client starts the server and communicates through standard input and output
(stdio). Keep the key in your local configuration. Set `LBB_GRAPH` to change
the default graph from `main`.

A call that deletes or removes data asks you to approve it in the client. A
client that cannot show the question gets the error `approval_required`, and
nothing is sent. Set `LBB_MCP_DESTRUCTIVE=allow` in the server's environment
to run such calls without a question.

## Run a first query

This example stores three facts in a graph named `quickstart`: a service writes
to a database, and each has a label. The graph is created on its first write.

Ask your client to call `lbb_rdf` with these arguments:

```json
{
  "action": "import",
  "graph": "quickstart",
  "format": "ntriples",
  "source": "<https://example.org/auth-service> <https://example.org/writesTo> <https://example.org/user-db> .\n<https://example.org/auth-service> <http://www.w3.org/2000/01/rdf-schema#label> \"Auth Service\" .\n<https://example.org/user-db> <http://www.w3.org/2000/01/rdf-schema#label> \"User Database\" .",
  "idempotency_key": "mcp-quickstart-v1"
}
```

Now ask **which database does Auth Service write to?** The `lbb_query` call is:

```json
{
  "mode": "sparql",
  "graph": "quickstart",
  "consistency": "strong",
  "query": "SELECT ?database WHERE { <https://example.org/auth-service> <https://example.org/writesTo> ?db . ?db <http://www.w3.org/2000/01/rdf-schema#label> ?database } ORDER BY ?database LIMIT 10"
}
```

The result contains one row on a fresh graph:

| database |
| --- |
| User Database |

The query follows a stored relationship to its database label. Strong consistency
lets it read the import without waiting for a background index job.

An agent without a SPARQL query can pass the question in plain words:

```json
{
  "mode": "question",
  "graph": "quickstart",
  "question": "Which database does Auth Service write to?"
}
```

The server answers in plain words (`POST /v1/query/ask`). A router model picks
the kind of question. A reasoning model runs queries in a bounded loop, reads
their rows, and answers. The result holds `answer` (`text`, `citations`, the
IRIs the answer names, and `chart`, how to draw the rows, when the server
gave one), `steps`, the route, and the query and rows the answer stands on. `next` continues that query with `mode: "sparql"`. A
question takes about 8 s. Each question uses model tokens and counts toward a
daily limit of the environment, so the tool does not retry a failed call.

The server finds the names in the question in the graph and lists them in
`linked`. When the question is about records you already know, pass their
IRIs in `anchor` (at most 10): the queries use them directly. A question
about a date reads the last commit written by the end of that day; pass
`timeline` (`[{date, as_of_commit_seq, label?}]`) when the commits stand for
other dates. A question that asks what changed returns `history.added`,
`history.removed` and `history.changed`, with `history.totals`.

When the tool call carries a `_meta.progressToken`, the server sends a
progress notification for each step, for example `Route: lookup (router,
0.92)` or `Step 2, sparql SELECT ?db: 1 row`. The result is the same. Cancel
the call to stop the server's work.

To write the queries yourself, use `names`, `describe`, `commit_at` and
`compare`, then `mode: "sparql"`.

For your own data, start with `lbb_inspect` using `action: "guide"` or
`action: "ontology"`. Imported Resource Description Framework (RDF) data keeps
its original identifiers; inspect it with SPARQL when choosing query predicates.

## Tools

| Tool | Purpose |
| --- | --- |
| `lbb_inspect` | Read the schema, graph status, and entities, and list the namespaces and graphs of the catalog. |
| `lbb_query` | Ask a question in plain words, run SPARQL queries (also across every graph of a catalog namespace, with `mode: "namespace"`), search by meaning (also inside a SPARQL query with `search:similarTo`), or request summary statistics. Four modes help an agent write its own queries: `names` (the IRIs of the names in a text), `describe` (the classes and properties a question needs, with how many instances hold each property and the values of small classes), `commit_at` (the commit of a date) and `compare` (one query at two points, the rows paired by entity). |
| `lbb_rdf` | Import RDF documents or add facts with SPARQL `INSERT DATA`. |
| `lbb_embeddings` | Inspect search setup and preview the text to embed. |
| `lbb_embeddings_manage` | Set up or refresh embeddings, or change the embedding model. |
| `lbb_embeddings_delete` | Delete an embedding and its stored vectors. |
| `lbb_fit_sources` | Inspect fit from text and preview the text the fit reads. |
| `lbb_fit_sources_manage` | Declare, dry-run or refresh a fit source. |
| `lbb_fit_sources_delete` | Delete a fit source; its suggestions stay. |
| `lbb_workflows` | List the starter workflows this server offers and the workflows created from them on a graph (triggered workflows), read one with its status, and preview a new one. Read the workflows with triggers (target type, shards, routing, window, trigger) and what each watch has not sent yet, with origins. |
| `lbb_workflows_manage` | Create a workflow from a starter workflow on a class (a developer workflow with its workflow type, owned outputs and batch), ask it to run now, or pause and resume a developer workflow. Define a workflow with triggers of your worker (shards, routing field, window) and run it now. |
| `lbb_workflows_delete` | Delete a triggered workflow, or a workflow with triggers by its name. What it wrote stays. A workflow with open review items needs `open_review_items`: `withdraw` or `keep`. |
| `lbb_files` | List the files of a graph, all or by parse status or a part of the name, and read the parsed pages of one: each line with its id, its box on the page and its text. |
| `lbb_sandboxes` | Read sandboxes, saved templates, commands and their output, and the files of a sandbox's workspace. Registered with `LBB_MCP_SANDBOXES=1`; needs a server with a sandbox backend (see [Sandboxes](#sandboxes)). |
| `lbb_sandboxes_manage` | Run code in one call, make, change, stop and resume a sandbox, save a template, start or cancel a command, and write or delete workspace files. |
| `lbb_sandboxes_delete` | Destroy a sandbox, once the person approves. |
| `lbb_commit` | Write legacy JSON facts, explicitly commit versioned records, retract facts, or record search feedback. |
| `lbb_configure` | Define record types and relationships, list and apply ontology starters (CRM, documents, work), publish validation rules, or keep the graph's notes and worked examples for questions in plain words (`get_rewrite_profile`, `set_rewrite_profile`). |
| `lbb_evals` | Label query results and check whether later queries return the expected answers. Read the model checks of a graph, and agree with or correct a check that the user confirmed. |
| `lbb_datasets` | Read datasets of labelled items: small sets of named slots (an image, a page, a text, a pair of answers) with labels on them, under a task profile that people label in the console. Datasets, one dataset with its labels, raters, queues and agreement, the items of a queue, one item by detail level, its history, the profile, the measurements of the profile over the completed gold (with what was left out) and their CSV export. Dataset versions (`versions`, `version`: counts by split, the leak check, and in full the rights result of each checked use, the items kept for tests only and the items left out), and `policy_check` for one use of the whole dataset, one item or one dataset version. Every answer is one line of JSON with a console URL. |
| `lbb_datasets_manage` | Make a dataset from a template or a profile, change its profile, save up to 50 items (an agent's annotations are tagged `via: mcp`), ask people to label with one console link per rater, and settle disagreements with an owner pick. `upload` answers a signed URL for one File or an archive, `import` brings items in (up to 50 from ordinary sources per reviewed window, or a bounded synthetic route import as described below), `version_create` freezes the dataset as a dataset version, and `rights_draft` sets a do not train mark. `import`, `version_create` and `rights_draft` take two calls: the first previews and writes nothing, and the second repeats the preview's `next` arguments with `dry_run: false`, its `confirm` value and its `idempotency_key`; the confirm value names the environment the server resolved, the graph, the request and the key, so a preview made in another environment is refused. A client that can ask also asks the person. `version_create` makes the state its preview read, or none: the write carries the preview's commit, profile revision and graph epoch as `expected_commit_seq`, `expected_profile_rev` and `expected_graph_epoch`, and the server refuses it (409 `release_head_moved`, `graph_epoch_changed`) when the dataset or the graph moved; a retry with the same key and pin answers the version the first call froze. Ordinary imports pin the reviewed window. Synthetic route previews and `rights_draft` say in `data.unpinned` what their routes cannot pin. No action makes or signs a grant: that is for an admin in the console. These actions need the server's examples setting on for the environment, and the server capabilities `dataset_versions_v1`, `dataset_versions_pin_v1` (`version_create`), `dataset_rights_v1`, `examples_import_v1`, `examples_import_guard_v1` (ordinary imports) and `file_upload_url_v1`. |
| `lbb_datasets_delete` | Delete a dataset of labelled items, once the person approves. |
| `lbb_model_choice` | Read which model each use runs (question answers, query routing, search rerank, ontology fit, eval labels), the trials that test other models against the graph's ground truth, how widely the graph's trained models are shared (`shares`), and the trained models other graphs and other environments of the workspace shared with the environment (`shared`). |
| `lbb_model_choice_manage` | Start or stop a trial, switch a use to a tested model that meets the bar (a trained model for `route`, `fit`, `rerank` and `label`), revert to LBB's model, choose a model for the environment or a workflow, or share a trained model with the environment or the whole workspace (`share`; a workspace share asks the person to approve it). |
| `lbb_models` | Compare retrieval settings, read model training datasets, or read a month of managed-model activity. |

See [search by meaning](https://docs.littlebigbrain.com/guides/search-by-meaning/)
for embedding setup. To define constraints with the Shapes Constraint Language
(SHACL), see [query and validation](https://docs.littlebigbrain.com/guides/sparql-and-shacl/).

`mode=facts` adds facts to every graph. On a new graph, which stores RDF
statements, it removes no link or field that it does not name. It replaces the
other values of a field it sets, the label of a record it names and the target of
a relation that keeps one target. A link with `confidence` or `valid_time` needs
`evidence` there, which stores them. `mode=retract` with `retract_entities` needs
`purge_entity_properties: true` on such a graph and removes each record whole; a
record left with no link and no field because of it loses its type and label too,
and the question to the person says so. `retract_edges` works on every graph.
`entity_embeddings` is refused there, with the reason in the error. Explicit `mode=records` uses the separate versioned
contract described below and does not activate or convert an existing graph. RDF updates support additive `INSERT DATA`;
see the [RDF guide](https://docs.littlebigbrain.com/guides/load-rdf/) for format and
update limits.


## Collect examples for model improvement

Use `lbb_datasets_manage` with `action: "import"` and the destination dataset's `id`.
All sources below require examples enabled. The first call previews (`dry_run: true` by
default) and writes nothing. Show the person the counts, source and rights. Only after
approval replay `next` unchanged: it includes `dry_run: false`, `confirm` and the same
`idempotency_key`. MCP sends `via: "mcp"`. The confirmation binds the request to the graph,
environment and key.

- **Files, archive, COCO, JSON Lines or dataset.** Requires `examples_import_guard_v1`; there is no unguarded fallback. A preview reviews at most 50 mapped items. Kind `files` takes a list of 1–50 Files with no `offset` or `limit`; split and approve larger lists separately. For other sources the window `limit` defaults to 50. The write must use the same caller and key and echo the complete `guard` in `next`, including `source_digest`, `expected_preview_digest` and ordered `revisions` (null means no existing row). MCP only creates or accepts identical rows, never replaces edits. If the receipt has another window, follow `next`: its preview carries the first `source_digest` as `expected_source_digest` at the new offset. Approve each window separately; earlier windows are not rolled back. On `409 import_preview_changed`, stop, get a fresh preview with a new key and get new approval. For a lost response, retry the original confirmation unchanged.

- **Synthetic routes.** First use `datasets_create` with `template: "text.route"` and `origin: "synthetic"`. Preview `{"action":"import","id":"ds_…","source":{"kind":"synthetic_routes","seed":42,"per_route":2}}`. `seed` is an unsigned 32-bit integer; `per_route` is 1–8 for each of the six route labels. Omit `mapping` or pass `{}`. Recipe `route/1` builds text `state` and `instructions` about a fictional graph, with explicit independence groups and stable keys. It accepts no graph content or caller labels, makes no model calls and incurs no model charge. `data.generation` reports `review_required: true`; use `detail: "full"` to inspect up to six synthetic items. The write creates `todo` items, not gold. Ask people to review and label them before freezing a version.

For a training recipe using eligible examples, use a visible frozen version as **`datasets[].id`** in
`lbb_evals model_estimate` and `lbb_evals_manage model_train`, not the live `ds_…` and not a
`release` field. For example, `[{"id":"rel_…","role":"train"},{"id":"rel_…","role":"val"}]`
selects both splits of the same version. At least one train input is required; decision
calibration requires exactly one val input. Box recipes still take boxes dataset IDs. Show
the free estimate and obtain approval before starting a paid training run.

## Compare route models on a frozen test split

With `examples_route_comparison_v1`, `lbb_datasets route_comparison_estimate` estimates the cost of running the configured Jev baseline and a trained route model. Pass exact `id` (`ds_…`), `version` (`rel_…`), `root_digest`, `graph_epoch` (decimal text) and `model` (`mdl_…`). The estimate calls neither model and reserves no spend.

1. Pass the estimate’s `next` arguments to `lbb_datasets_manage route_comparison`. This preview (`dry_run: true` by default) is free. To review a different `stop_micro_usd`, set it on the preview.
2. Show the person the preview **before requesting approval**. The stop prevents further calls, not a higher final Jev bill. GPU pod time is billed separately when `gpu_time_separate` is true.
3. Only after approval, replay the preview’s `next` unchanged. The `confirm` value binds the graph, environment, frozen split, estimate digest, baseline, candidate artifacts and stop. A paid run has no idempotency key: repeating it can spend again. On `409 route_comparison_estimate_changed`, preview again and get fresh approval.

The result is diagnostic only: it never qualifies a model or switches live routing.

## Optional model comparisons

When `lbb_evals` offers [comparison reads](https://docs.littlebigbrain.com/sdks/mcp/#compare-models),
use `models` in the same graph to identify a reported column. Only `progress`, `best`
and `effects` accept an explicit `direction` (`higher` or `lower`) with its exact key.
Omit for highest first. Never infer a preference or fall back on missing support or
acknowledgement. Verify `data.direction` even on empty answers, keep `graph` on
`model_diff` follow-ups and report scan limits, omissions and signed differences.
A reported ranking is not a finding.

## Sandboxes

A sandbox runs code in an isolated workspace with its own disk. In the hosted service,
sandboxes are on for paid plans, and their time is paid from the prepaid balance
([prices](https://littlebigbrain.com/product/sandboxes/)). An environment without sandboxes answers every sandbox
tool with `sandbox_not_enabled` and runs nothing.

The server registers the three sandbox tools only when `LBB_MCP_SANDBOXES=1` is set. They
are off by default. The hosted server at `https://mcp.littlebigbrain.com` has them.

`lbb_sandboxes_manage` with `action: "run"` makes a sandbox, calls
`run(input, config)` with the `code` and `input` you send, and destroys the sandbox when
the run ends. Check `ok` before you use `result`. A run whose code raised an exception
comes back with `ok: false` and the end of its output. `create` makes a sandbox that you
keep, and `commands_create`, `files_write` and `files_read` work on it. Each call that
runs code sends an idempotency key and returns it, also in an error. When the outcome is
unknown, send the same `idempotency_key` to find the same run. A one-call run whose
sandbox was lost goes again under the next key, twice at most. A command on a sandbox you
keep never goes again. A tool takes only the arguments of its action. The tool
`lbb_sandboxes_manage` is marked destructive: `files_delete` cannot be undone and `stop`
ends running commands. `lbb_sandboxes_delete` asks the person to approve first.

Network is HTTPS (port 443) to public hosts through a proxy, for programs that honor
`HTTPS_PROXY`, which the sandbox sets for its commands. Private and internal addresses stay
blocked. `run`, `create` and `templates_create` take `network`: `false` gives no network, and
`true` asks for it. Left out, the template decides, and a template that does not say gets the
default of the server: network where the server gives it by default, none elsewhere.
`lbb_sandboxes` shows what a sandbox got in `network`. An owner or an admin can turn network off for the whole
environment. Every create that does not pass `network: false` itself then answers
`409 sandbox_network_disabled`: pass `network: false`, or ask an owner. A template saved
with a retired network policy answers `409 sandbox_template_network_unset` unless the call
passes `network`: pass it, or save the template again with `network`. A server that cannot
give network answers `409 sandbox_egress_not_available`, and a host whose network proxy is
not ready answers `503 sandbox_capacity_unavailable`. Nothing is made in either case. A
sandbox keeps the network it got. `lbb_sandboxes` shows `network` on a sandbox and on a
template.

The guide [Run code in a sandbox](https://docs.littlebigbrain.com/guides/sandboxes/)
has the levels and the limits.

## Versioned records commits

Use explicit `lbb_commit` `mode: "records"` with a nested `records` body whose
`version` is `records/1`. The server must recognize `records_commit_v1` and the
graph must already have qualified support; protocol recognition does not
activate a graph or offer a graph-type choice. Ordinary/missing/unactivated
graphs keep their typed refusal. There is no creation, conversion or activation
option here. This requires the matching client release containing
`records.commit`; publish that client before releasing this MCP update.

```json
{
  "mode": "records",
  "records": {
    "version": "records/1",
    "entities": [{
      "id": "https://example.org/service/auth",
      "add": {"https://example.org/title": {
        "@value": "Auth Service",
        "@type": "http://www.w3.org/2001/XMLSchema#string"
      }}
    }]
  },
  "idempotency_key": "auth-title:v1"
}
```

The complete object is forwarded without dropping unknown fields, lowercasing
IRIs, coercing literals or resolving schema keys locally. The server validates
it strictly. Do not mix legacy facts/embeddings/properties/retract/feedback or
`dry_run`/backfill arguments into records mode, even with empty or false values.
`expected_graph_epoch` adds an exact decimal incarnation guard.

An explicit idempotency key wins. When omitted, MCP derives a stable content key
from the original body, graph and epoch guard. The snapshot and key are fixed
before approval and transport retries. Keep the same original body/key after a
lost reply; do not use a new key to investigate an unknown result. An exhausted
POST transport failure or malformed success returns `record_outcome_unknown`,
`outcome: "unknown"` and the original `idempotency_key`, without legacy fallback.
A capability failure sends no POST and cannot become a write acceptance.
Typed server errors keep their original code/status and also retain the recovery
key; the tool does not invent an acceptance or refusal verdict for them.

Edits that may remove support use the existing destructive approval policy:
`set`, `unset`, `remove`, `delete`, `replace_scope`, or a relationship with
`asserted: false`. A set may replace an existing field. The question names the
graph and source owner/scope; refusal sends no API request. Add-only work needs
no destructive approval. The existing person-controlled
`LBB_MCP_DESTRUCTIVE=allow` setting applies; no body field can bypass approval.
The server remains responsible for current authority and reserved source owners.

Success returns the complete original receipt as compact JSON and structured
content. Resolved IDs, schema, projection counts, no-op and replay are never
compacted. Support can change with zero visible additions/removals. Acceptance,
publication and class embedding readiness are separate observations. MCP keeps
its 80,000 UTF-8 byte output ceiling: an unexpected oversized valid receipt reports
`record_accepted_output_limit` with `outcome: "accepted"`, sequence and key so the
full receipt can be recovered through the SDK/HTTP API. It never calls that
known acceptance a failed mutation or unknown outcome. Oversized error messages
are explicitly flagged while preserving ordinary typed codes/status.

The records body is bounded to one MiB and its escaped recovery key to 8 KiB at
the MCP boundary; the server's smaller total-request/idempotency limits still
apply. These limits do not expand any graph/source budget or enable admin erasure.

## Pages and saved queries

When a result includes `next`, pass those arguments to the same tool to read the
next page. Continue until `next` is absent. `row_limit` sets a maximum; large
values can make a page shorter.

SPARQL queries keep the same commit across pages. Save the query and its returned
commit sequence to check an answer later, then use `as_of_commit_seq` to select
that version. See [history and replay](https://docs.littlebigbrain.com/guides/time-travel-audit/)
for retention and evidence handling.

## Embed the server

To serve the tools from your own Node.js process:

```ts
import { createMcpHttpServer } from "@littlebigbrain/mcp";

createMcpHttpServer({
  baseUrl: process.env.LBB_BASE_URL!,
  mcpPath: "/mcp",
  allowedHosts: ["127.0.0.1", "localhost", "::1"],
}).listen(8080, "127.0.0.1");
```

Clients connect to `http://127.0.0.1:8080/mcp` and send an environment API key in
`Authorization: Bearer <key>`. See the
[Node.js integration guide](https://docs.littlebigbrain.com/sdks/mcp/#embed-in-a-node-process)
for HTTP options and integration with an existing MCP server.

## Development

From a clone of this repository:

```sh
npm ci
npm run build
npm run typecheck
npm test
```

## License

[Apache-2.0](LICENSE).
