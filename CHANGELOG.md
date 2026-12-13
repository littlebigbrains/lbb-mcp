# Changelog

All notable changes to the `@littlebigbrain/mcp` package are documented here.

## Unreleased

- `lbb_datasets` `find` is bounded. One call read up to 3,000 File records (3 pages of 1,000, one object read for each
  File) and could outlast the time limit of the host. It now reads pages of 200, at most 3 pages (600 records) a call,
  and starts no page after 15 seconds. The counts are for the Files of that call. When more Files follow, the answer
  has `data.more_files: true` and `data.next_cursor`, and `next` holds the same call with `cursor`; follow it and add
  the counts up. A call with `cursor` reads the Files after the cursor and leaves out the datasets, which are in the
  first answer. A `cursor` with `kinds` that has no `files` is refused (`invalid_request`, param `cursor`).

- Six read actions that compare models, in `lbb_evals` (none writes, none needs a GPU or a balance; they call
  `client.evals.modelTable`, `modelDiff`, `modelEffects`, `modelSeeds`, `modelProgress` and `modelBest`, the routes
  `GET /v1/evals/models/{table,diff,effects,seeds,progress,best}`). `models` lists one row for each model (trained
  models and models that ran outside LBB) with one column for each test: filters `model_source` (`trained` or
  `external`), `status`, `method`, `base_family`, `tag`, `has_decision` (`keep`, `drop`, `park` or `none`), `group`,
  `used` (a dataset or dataset version the model trained on), `created_from`, `created_to` and `with_param`
  (`key=value`); `baseline` (a model, by id or name) adds each cell's difference to the baseline's cell on the same
  column; `column` (a key, or at most 50 keys separated by commas) or `column_count` and `result_kind` choose the
  columns; `group_by`, `sort`, `limit` and `cursor`. `model_diff` (`model` and `baseline`, each by id or name) lists the
  factor families that differ and each column both models have a result on with its difference, model minus baseline.
  `effects` (`column`, or `metric`, `label`, `test` and `result_kind`; `family`; `limit`) lists pairs of models that
  differ in one factor. `seeds` (`model` and the column selector) shows the seed group of a model and its noise bands.
  `progress` (the selector must name one column; `color_by`) shows one column over time. `best` (the selector) shows the
  best model of each column, the models tied with it, and the models with no interval to it (`unresolved`). The
  argument for the kind of a result is `result_kind` (`scored` or `reported`): `kind` keeps its meaning for
  `datasets_create`. Every answer lists `scored` results (LBB computed them from the predictions of a model) and
  `reported` results (a caller stated them) apart (`cells.scored` and `cells.reported`, `results.scored` and
  `results.reported`, `best.scored` and `best.reported`), and a difference never joins the two. The answers keep each
  difference as the server sent it (`interval`, `interval_missing`, `verdict`, `band`, `warnings`): the tool computes no
  difference, no interval and no verdict. `scan` comes back whole, and the summary names the scan in a sentence: with
  `scan.complete` false it starts with `SCAN NOT COMPLETE`, names the bounds and says the figures are those of the part
  that was read. The `detail` level shows 5, 20 or 100 rows a page and counts what it leaves out (`data.omitted`,
  `truncated`, and the sentence in the summary); a page of rows is never cut by it: `next` holds the call with the
  server's `cursor` and the same filters. A page over the output cap is asked again with the rows that fit. A filter an
  action does not take is refused (`invalid_request`) and nothing is sent. The actions check the capability
  `model_comparison_reads_v1` of `GET /version`: a server without it answers `model_comparison_unavailable`, and a
  `@littlebigbrain/client` without the six calls answers `client_too_old`. An answer is one line of JSON.
- `lbb_datasets` has the actions `measurements` and `export`. `measurements` (`id`, `measurement`, `cursor`, `limit`)
  reads one page of one measurement of the profile (`dataset` lists the ids in `data.measurements`) over the completed
  gold of the live dataset, at one commit: groups with their `value`, `items` and `annotations`, the `unit` (`px` when
  the profile has no calibration unit, never added to a real unit), and `data.account` with every item and gold shape
  that was left out. `data.complete` is false when any was, and the summary says so. `export` with `format`
  `measurements_csv` answers the same groups as CSV text in `data.csv`, every text cell guarded against formula
  injection; a CSV too large for one answer is not cut: the answer says so and points at `measurements`. A server
  whose `/version` lacks the capability `evals_measurements_v1` answers the tool error `capability_missing` and nothing
  is read. A sum over values in two units is 400 `measurement_units_mixed`. No action takes a version.
- Dataset versions, rights, upload and import in the dataset tools, for a server that has them (capabilities `dataset_versions_v1`,
  `dataset_rights_v1`, `examples_import_v1` and `file_upload_url_v1`, and the examples setting on for the environment; the
  answers for a server that is older or has the setting off say in plain words that nothing was read or written).
  `lbb_datasets` has `versions` (the visible dataset versions of a dataset, newest first; a version that is queued, building
  or failed is not listed), `version` (one by id, `rel_…`, or exact name: its state, counts by split, the leak check, and the
  rights result of each checked use `policy`, the items kept for tests only `test_only` and the items left out `excluded`,
  each with the node, policy, rule and sentence that decided, never cut; a list that alone is more than one answer holds is
  replaced by how to read it whole) and `policy_check` (`rights_action`, and one of `item` or `version`, or neither for the whole
  dataset; `processor`, `region`, `purpose`, `date`). `lbb_datasets_manage` has `version_create`, `upload`, `import` and
  `rights_draft`. `version_create`, `import` and `rights_draft` take two calls: with `dry_run` true (the default) the first
  previews and writes nothing and answers a `confirm` value; the write repeats the request with `dry_run` false and that
  `confirm`, and a request that differs is refused before anything is sent. Where the client can show a question (MCP form
  elicitation), the write also asks the person, with the numbers of a fresh preview. `upload` (`name`, `bytes`, `sha256`,
  `media`, `batch`) answers a signed URL, valid 15 minutes, for the agent to send the File's exact bytes to with a PUT; the tool
  sends no bytes, and the URL is in the answer once, never in a summary, an error or the call log. `import` (`source`
  `{kind: files | archive | dataset | coco | jsonl, …, offset, limit}`, `mapping`) takes at most 500 items a call and says where the
  next window starts; its annotations are tagged `via: mcp` and the server refuses an agent's gold on an item in `test` or
  `holdout`. `rights_draft` sets a do not train mark that applies at once; a grant (`effect: permit`) is refused with
  `grant_needs_console`, and no action signs one. This needs the `@littlebigbrain/client` that has `client.evals.versions`,
  `client.evals.rights`, `client.files.uploadUrl` and `client.evals.examples.importExamples`; raise the client range of this
  package when that client is released.

- `version_create` makes the dataset version that was previewed, or none. The preview answers `data.snapshot` (the
  `as_of_commit_seq`, `graph_epoch` and `profile_rev` it read, each as an exact decimal string), and its `next` arguments
  carry them as `expected_commit_seq`, `expected_graph_epoch` and `expected_profile_rev` with `confirm` and
  `idempotency_key`; the write repeats them unchanged. The server makes the version only if the dataset is still at that
  commit and profile revision and the graph is the same one (409 `release_head_moved`, 409 `graph_epoch_changed`: nothing
  was bound, queued or written; the answer says to preview again), and the tool never previews a later state and creates
  it. A retry with the same key and the same pin after the dataset changed answers the version the first call froze; the
  same key with a new pin is refused, so a new preview needs a new key. The preview says in `data.not_pinned` that the
  server reads rights when the build job runs, so the built version can keep out more than the preview showed. Where the client can ask,
  the question names the environment, the graph and the pinned state, with the numbers of a preview read at that pin; it
  says so when the dataset has changed since. A server without the capability `dataset_versions_pin_v1` is refused up
  front (`dataset_version_pin_unsupported`), the preview too, and so is a preview that lacks the commit, the graph epoch
  or the profile revision, or has a number that JavaScript cannot hold exactly (`dataset_version_pin_missing`). An answer
  that does not match the pin is reported loudly with the id of the version that exists
  (`dataset_version_pin_violated`). The confirm value of `version_create`, `import` and `rights_draft` now names the
  environment the server resolved (the hosted account, stack id and endpoint, or the client's own endpoint and
  environment; never a tool argument), the graph, the request and the `idempotency_key`, so a preview made in one
  environment, graph or key is refused in another; the write needs the key of the preview (`idempotency_key`) and a
  server that cannot name its environment refuses (`environment_unresolved`); a server you run yourself names the stack
  from its client's environment, its `consoleEnvironment` option, or the host of its endpoint, and always its endpoint. The previews of `import` and `rights_draft`
  say in `data.unpinned` what the API cannot pin (an import replaces an item that a person saved after the preview; a mark
  is not tied to the state of the dataset at the preview). Still no action signs a grant, and every import is tagged
  `via: mcp`, so the server refuses an agent's gold on an item in `test` or `holdout`. This needs the
  `@littlebigbrain/client` that has the pin options of `client.evals.versions.create` and `client.endpointUrl`; raise the
  client range of this package when that client is released. New option of `LbbServerOptions`: `confirmScope`.

## 0.22.0 (2026-12-12)

- Numbers an agent states of a model, and a backfill of models: `lbb_evals_manage` has `model_results` and
  `models_import` (`POST /v1/evals/models/results` and `/v1/evals/models/import`). They write facts that the caller
  states and run nothing, so they hold no balance and need no estimate. `model_results` (`id`, `results` = 1 to 200 of
  `[{test, scorer, label, value, ci?, n_unit?, vs?, test_settings?, source?, notes?}]`) records numbers a model got
  on a test that ran outside LBB. A reported result is never one LBB scored: `model_get` shows it under
  `reported_results` with `kind` `reported`. The same result again changes nothing and another number replaces it; it
  answers `accepted`, `updated`, `unchanged` and `total` (a model holds at most 500). `models_import` (`dry_run`, which
  is always stated, and `import_datasets` = at most 200 `{name, version, url?, rows?, digest?, notes?}`,
  `import_models` = at most 100 models with the fields of `model_start`, `status`, `figures`, `cost`, `outputs`,
  `decision`, `started`, `ended`, `unknown` and `field_sources`, and `import_results` = at most 2,000
  `{model, result}`) checks everything first and writes nothing while any item is refused; `dry_run=true` never
  writes. It answers the count of each action (`create`, `exists`, `conflict`), the fields that are unknown or in
  conflict, and the issues (cut to the budget, with the count that is left). A dataset of `model_start` (and of an
  imported model) names `id` or the new `described` (`{name, version, url?, rows?, digest?, notes?}`: data that is not
  in LBB): exactly one of the two, and `model_estimate` and `model_train` refuse `described` because LBB never trains
  on it. `model_get` lists `reported_results` with a limit of the `detail` level and `more` for the rest. The two
  actions call `client.evals.reportModelResults` and `importModels`; on an older client they answer `client_too_old`
  and send nothing.

- Models that ran outside LBB: `lbb_evals_manage` has `model_start`, `model_log`, `model_finish` and `model_note`, so an
  agent that trains on any GPU can log the run into the graph and give the model a page, a lineage and a decision
  (`POST /v1/evals/models/external`, `/external/update`, `/external/finish`, `/models/metrics` and `/models/note`). They
  write only the model's record and its metric curve: they run nothing, hold no balance and spend no money, so they need
  no estimate. `model_start` (`name`, and optionally `status` = `running` (default) or `planned`, `group`, `tags`, `base`,
  `architecture`, `method`, `parent`, `control`, `factor_declared`, `hypothesis`, `notes`, `datasets` =
  `[{id, role, weight?, release?, rows?}]`, `reward`, `params`, `non_semantic`, `seed`, `code`, `compute`,
  `idempotency_key`) is idempotent by name: the same name again answers the model as it stands, a `planned` model
  starts with `running`, and a name that a trained model holds is `model_source_conflict`. It answers `id`, `status`,
  `source`, `name` and `factor_digest`, and `next` points at `model_log`. `model_log` (`id`, `points` =
  `[{step, name, value, at?, context?}]` up to 1,000 in a call, and optionally `params`, `non_semantic`, `tags`,
  `outputs`, `figures`) sends the params, tags and outputs to the update route first, so a param that changed is refused
  (`param_conflict`: a param does not change once it is logged) before a point is written, then the points to the
  metrics route; it answers `kept`, `duplicates`, `points`, `names` and `last_step`. A model holds at most 1,000 names,
  1,000,000 points and 1,000 batches (`metric_points_limit`). `model_finish` (`id`, `status` = `done`, `failed` or
  `stopped`, and optionally `figures`, `cost` = `{amount, currency, source?}`, `outputs`, `params`, `non_semantic`) ends
  the model and answers a summary; a model that ended takes no more points (`model_finished`). `model_note` (`id`,
  `hypothesis`, `decision` = `keep`, `drop` or `park`, `decision_note`, `tags`, `notes`) answers the intent and the
  decision as stored; the tool text says to set a decision only when the user decided. Each refusal keeps its code and
  status and adds a sentence that says what to do. The inputs `group`, `tags`, `base`, `architecture`, `method`,
  `parent`, `control`, `factor_declared`, `hypothesis`, `notes`, `reward`, `non_semantic`, `seed`, `code`, `compute`,
  `points`, `figures`, `cost`, `outputs`, `decision` and `decision_note` are new, `status` also takes `planned` and
  `stopped`, and a dataset of `datasets` may carry `release` and `rows` (`model_start` only: `model_estimate` and
  `model_train` refuse them). The four actions call `client.evals.startExternalModel`, `updateExternalModel`,
  `finishExternalModel`, `logModelMetrics` and `noteModel`, so they need the `@littlebigbrain/client` release that has
  them; on an older client they answer `client_too_old` and send nothing.

- `run_models` and `model_get` read a model that ran outside LBB (`source` `external`, task `external`, status
  `planned`, `running`, `done`, `failed` or `stopped`): it is never `runnable` (`not_runnable_because` says that it ran
  outside LBB and has no weights LBB can run). `model_get` shows its record in place of a GPU run: `method`, `base`,
  `params`, `datasets`, `tags`, `group`, `hypothesis`, `decision` with `decision_note`, `control`, `parent`, `code`,
  `compute`, `reward`, `factor_digest`, `figures`, `outputs`, `heartbeat` and `stopped_reason`, the `cost` the caller
  reported as text with its currency, and a `note` for the next step by status. It has no recipe, no GPU price and no
  limit. `experiments` refuses the statuses `planned` and `stopped`, which no experiment has.

- Training from an agent: `lbb_evals` has the read `model_estimate` and `lbb_evals_manage` has `model_train`,
  `model_cancel` and `model_continue`, so an agent can quote, start, follow, stop and continue a fine-tuned model
  (`POST /v1/evals/models/estimate`, `/v1/evals/models`, `/cancel` and `/continue`). `model_estimate` (`recipe`,
  `datasets`, `gpu`, `region`, `params?`) is the free quote: it writes and reserves nothing, and answers
  `show_the_user` with the time the GPU is held, the price an hour, `max_cost` and when the quote stops holding its
  price, all with the currency, and `confirm`, which tells the agent to show these figures and get the user's
  explicit confirmation before `model_train`. `model_train` (`name`, `recipe`, `datasets`, `gpu`, `region`,
  `params?`, `evaluate?`, `max_eur?`, `max_minutes?`, `idempotency_key?`) SPENDS PREPAID BALANCE: its tool text says
  to call `model_estimate` first, show the price, the duration and `max_cost`, and start only after the user
  confirmed. `model_cancel` (`id` = `mdl_…`) stops a run. `model_continue` (`id`, `name`, and `gpu` with `region`
  and optionally `max_eur`, `max_minutes`) starts a new model from the last checkpoint of a failed or cancelled
  one, with the same confirmation rule; it takes no `params`, `datasets` or `evaluate`, because the route keeps
  those of the model it continues, and says so (`model_continue_fixed`) when it is given one. An estimate takes no
  `evaluate` and no limits either: they are named in `ignored` and not sent, and its figures are those of the
  default limits. The inputs `recipe`, `datasets`, `evaluate`, `gpu`, `region`, `params`, `max_eur`, `max_minutes`
  and `idempotency_key` are new. `box_run_add` also takes `params`, the settings of the arm's run, which the route
  keeps on the arm (not in `run`).

- `run_models` and `model_get` say whether a model can run: every row has `runnable`. A trained model is runnable
  only when its status is `done`; one that is queued, running, failed or cancelled has `runnable: false` and
  `not_runnable_because`, so an agent does not pass a failed model as `run.model`. A recipe is `runnable: false` too:
  it is the `recipe` of `model_estimate` and `model_train`. `model_get`, `model_train`, `model_cancel` and
  `model_continue` answer the model with `runnable`, `cost` and a `note` for the next step.

- The money of GPU runs is shown as text with its currency next to the numbers. `gpus` rows have `price_text`,
  `gpu_runs` rows and the models have `cost` (`price_per_hour`, `max_cost`, `reserved`, `charged`, `gpu_time`), and
  `box_run_estimate` and `model_estimate` have `show_the_user`. Each takes the `{amount, currency}` twin when the
  server sends it and falls back to the `*_eur` field, which it then shows as an amount of the account's currency
  that the server did not name. The `note` strings are short: the compact detail cuts a string at 300 characters.

- `model_logs` and `box_run_logs` no longer lose log lines. The compact detail cut a page of up to 200 lines to its
  first 5 while `next_cursor` pointed after the last line, so the lines that say why a run failed were gone and a
  follower could not get them back. Every line of a page is shown (an `info` line is cut at 500 characters at the
  compact detail, 1,000 at standard; a `warn` or `error` line is whole). A page over the output budget keeps every
  `warn` and `error` line and the lines at its head and its tail, drops `info` lines from the middle, and names them
  (`lines.omitted`; `n` is a line's position in the page). `next_cursor` is the server's, whole; it is set on the last
  page too, and `final` says that the run has ended.

- The money of a GPU run names its currency in the text of the tools and in the answers. `lbb_evals`
  `gpus`, `gpu_runs`, `model_get`, `box_run_estimate` and the arms of a box experiment keep `eur_per_hour`,
  `max_eur`, `reserved_eur` and `charged_eur`, which hold an amount of the currency of the account's
  prepaid balance (`eur` with VAT, `usd` before tax: on a USD account they are dollars). Each answer also
  has the same amount with its currency: `price.per_hour`, `quote.per_hour`, `max_cost`, `reserved`
  and `charged`, each `{amount, currency}`. Say the currency when you show a price or a cost to the user.
  `box_run_add` and `max_eur` of a run are in that currency too.

- `lbb_evals` has the action `gpu_runs`: every GPU run of the environment, arms and training
  runs, in one page over many graphs, with the filters `task`, `status`, `graph_id`, `since`
  and `until`. `status` `live` answers at once with the run that goes now. Each row of an arm
  or of a scored model has the `console` link of its experiment. The `status` input also takes
  `starting`, `resuming`, `uploading` and `live`, which only `gpu_runs` uses: `experiments`
  refuses them.

- `lbb_evals` `box_run_estimate` and `lbb_evals_manage` `box_run_add` take any `boxes` dataset. The tool text
  no longer says that a dataset must be created `public`, and no longer lists
  `run_data_not_allowed` among the refusals.

- Three tools for datasets of labelled items: `lbb_datasets` (read), `lbb_datasets_manage` (write)
  and `lbb_datasets_delete`. A dataset of kind `examples` holds small sets of named slots (an image, a
  page, a text, a pair of answers) with labels on them, under a task profile that people label
  in the console. Every answer is one line of JSON, `{summary, data, counts, truncated, next,
  console}`, with `console` a full URL. `compact` shows no gold geometry and no judgment id,
  `standard` adds the selector types, `full` adds geometry, judgment ids and `derived_from`. The
  fields `labels`, `policy`, `rights`, `dropped`, `excluded` and `test_only` are never cut.
  `items_save` tags what an agent writes `via: mcp`, and takes the `properties` of the item
  itself. The read actions are `guide`, `find`, `datasets`, `dataset`, `items`, `item`, `queue` and
  `profile`; an item is named by the argument `item`. `lbb_datasets_delete` asks the person first, as the other delete tools do.
- While the server's examples setting is off, every call that reads or writes a dataset of
  labelled items answers 409 `examples_not_enabled`, with plain words: nothing was read or written,
  and retrying does not help. A server of an older version has no routes for these datasets and answers 404
  `not_found` with the same plain words. `datasets` still answers (the server's list leaves out
  these datasets). `lbb_datasets_delete` asks nobody and deletes nothing.
- The tools list only actions that have a server route. Actions that wait for a later server
  version (dataset versions, rights checks, measurements, upload, import, proposals, verdicts) are
  not in the tools; they come with their routes.
- `lbb_evals` `datasets_image` draws the boxes of the item on a PNG image: an outline in a colour per
  label (the answer's `label_colors`), ignore regions dashed grey. Another image type is shown as it is.
- The `console` field of every box experiment answer is a full URL
  (`https://cloud.littlebigbrain.com/#/…/evals/experiments/<id>`), with the environment and the graph
  when the host knows them (`consoleEnvironment` option, `LBB_ENVIRONMENT`, or a hosted `LBB_BASE_URL`).

- `lbb_evals` `datasets_image` finds any item of a `boxes` dataset. It looked only at the
  first page of the dataset's items, so an item after the first 100 answered that the
  dataset has no such item. It now reads the item by its name
  (`GET /v1/evals/datasets/item`).

- The sandbox tool text lists the 18 Tesseract languages of `lbb/ocr`: the seven
  before, plus `ben`, `deu`, `fra`, `heb`, `hin`, `hrv`, `msa`, `sqi`, `srp_latn`,
  `tur` and `urd`.

## 0.21.0 (2026-12-07)

- Requires `@littlebigbrain/client` ^0.39.0. It carries the sandbox `network` field and the
  removal of `suggestDataset` that the tools use.

- `lbb_model_choice_manage` and the workflow test `models` take the Gemini
  providers the server runs. `provider` is now `anthropic`, `google`,
  `google-ai-studio`, `typesafe` or `mock`. `put_choice` runs `google` for
  extract and `google-ai-studio` for decide. `start` tests a `google` candidate
  on ask; it refuses `google-ai-studio` before a request, as the trial endpoint
  does. The tool text names which provider each use runs.

- `lbb_models` loses the `suggest_dataset` action. The suggestion ranker went
  with the legacy BM25 engine, and its route is gone.

- `lbb_workflows_delete` takes `open_review_items` (`withdraw` or `keep`). A
  workflow with open review items answers `409 workflow_has_open_review_items`
  (`details.open` or `details.open_at_least`) and deletes nothing without it. The
  parameter is sent with `request`, so it reaches the server with any release of
  `@littlebigbrain/client`. The approval question says what happens to the items.
  `lbb_reviews` names `accept_blocked` on a value item of a deleted workflow.

- `lbb_sandboxes_manage` `run`, `create` and `templates_create` take `network`
  (boolean). `true` gives HTTPS (port 443) to public hosts through a proxy, for programs
  that honor `HTTPS_PROXY`; `false` gives no network. Left out, the template decides,
  and a template that does not say gets the default of the server (network where the
  server gives it by default, none elsewhere). An owner
  or an admin can turn network off for the environment, and a create that asks for
  network, also by default, then answers `409 sandbox_network_disabled`. The tool text
  says to pass `network: false` or to ask an owner. A template that was saved with a
  retired network policy answers `409 sandbox_template_network_unset` to a run or create
  that does not pass `network`. `409 sandbox_egress_not_available`
  and `503 sandbox_capacity_unavailable` keep their code and message. `lbb_sandboxes`
  shows `network` on a sandbox and on a template. `run`, `create` and
  `templates_create` all send the body with `request`, so `network` (an explicit `false`
  too) reaches the server with any release of `@littlebigbrain/client`, also the ones
  before the field.

- The text of the three sandbox tools is corrected. Sandboxes are on every paid plan;
  no invitation or waitlist is named any more, and the tools no longer say that a
  sandbox has no network. The answers for an environment without sandboxes
  (`sandbox_not_enabled`) and for a server without sandbox routes say where sandboxes
  are on, and keep their code and status.

- The sandbox tools say that sandbox time is paid by the second from the account's
  prepaid balance, separate from the plan, with the prices. A `run`, `create` or `resume`
  that the balance cannot cover answers `balance_insufficient` in plain words: the
  shortfall in the currency of the account, that nothing started, and the console page
  where the person tops up. A sandbox stopped with `status_reason` `balance` or
  `balance_unavailable` is resumed after a top-up.

- A host that sets `destructiveWithoutApproval: "allow"` now gets tool
  descriptions that say how the rule works for it: the server asks by form
  when the client can show one, and otherwise the client's own confirmation
  applies, because every destructive tool is marked destructive. They no longer
  name `LBB_MCP_DESTRUCTIVE`. A host that leaves the option unset, or sets
  `refuse`, keeps the old text. The call is logged as `allowed_by_setting`, as
  before. The hosted directory connector sets `allow`; the hosted endpoint of
  one environment still answers `approval_required`.
- The `lbb_rdf` text now says what `update` accepts: only `INSERT DATA`. The
  data plane refuses `DELETE DATA`, `DELETE WHERE`, `DELETE/INSERT`, `CLEAR`,
  `DROP`, `MOVE`, `COPY`, `ADD`, `CREATE` and `LOAD` with HTTP 400 and writes
  nothing.
- `lbb_evals` and `lbb_evals_manage` run models on rented GPUs for box experiments. In
  `lbb_evals`: `gpus` (the GPU types, the live price in EUR an hour with VAT and the
  stock of each region), `run_models` (the models an operator allows),
  `box_run_estimate` (`dataset`, `run` = `{model, gpu, region}`: the seconds, a quote
  that holds its price for 5 minutes and `max_eur`) and `box_run_logs` (`id`,
  `arm_name`, optionally `cursor`). In `lbb_evals_manage`: `box_run_add` (`id`,
  `arm_name`, `run`) adds an arm that runs a model and spends the customer's prepaid
  balance, so the tool text tells the agent to show the estimate and start only what
  the user confirmed; `box_run_cancel` (`id`, `arm_name`) stops one. An arm shows its
  `status`, `reason` and `run`.

## 0.20.0 (2026-11-29)

- The package requires `@littlebigbrain/client` `^0.37.0`, the first client with
  box experiments and dataset labels.

- `lbb_evals_manage` `datasets_labels` (`id`, `labels`, optionally `rename`) sets a boxes
  dataset's labels: the full new ordered list, and a rename. A label has an id that
  does not change (`install.label_ids`), so a rename, a reorder or a new label is one
  graph commit that rewrites no box, and no box experiment arm changes its scores. A
  label in use is refused with its count.

- `lbb_evals_manage` gives verdicts to the predictions of a box experiment's arms:
  `box_experiments_verdict` (`id`, `arm_name`, `item`, `n`, `verdict` = right or
  wrong, optionally `fix` = box or label) writes one; in `lbb_evals`,
  `box_experiment_verdicts` reads them by page, and `box_experiment_predictions` lists an arm's
  predictions on one image with the place `n` a verdict names. `right` on a
  prediction that matches no label also adds its box to the labels.

- `lbb_evals` reads a `boxes` dataset by page: `datasets_get` takes `limit` and
  `cursor` and answers `next_cursor`. `datasets_item` (`id`, `item` = the item's
  name, optionally `as_of_commit_seq`) reads one item with its boxes and who
  saved each, as an earlier save left it. `lbb_files` `list` takes `dataset` (a
  boxes dataset, `ds_…`) and answers each file's place in it, and the new
  action `datasets` (`sha256` or `name`) lists the boxes datasets that hold one
  file.

- `lbb_evals` and `lbb_evals_manage` take box experiments: models' uploaded
  predictions on a `boxes` dataset, scored on the server.
  `box_experiments_create` (`dataset`, `arms`, `name`, `matching`) makes
  one, and `box_experiments_add_arm` (`id`, `arm`) adds an arm (both in
  `lbb_evals_manage`). An arm is
  `{name, predictions, format, model, params}`: `predictions` is the SHA-256 of
  an uploaded file, or, on the MCP server you run on your machine (stdio), a
  local file path that the server uploads first. `format` is `coco_results` or
  `jsonl`, and defaults from a local file's extension.
  `box_experiment` (`id`, `baseline`) reads the report, as a leaderboard with
  the figures per arm and label, the error types, the best threshold and each
  arm's F1 difference against the baseline with its 95% interval
  (`detail=full` adds the whole report). `box_experiments` lists them.
  Every answer has `console`, the console path of the experiment. A server from
  before this change answers 404.
- `buildLbbServer` takes the option `localFiles`; the stdio server sets it.
- `datasets_create` says it makes a `values` dataset (500 items at most); a
  `boxes` dataset keeps its items in the graph, with no limit of items.
- **Breaking:** `lbb_evals` now only reads. Its write actions moved to the new
  tool `lbb_evals_manage`: `label`, `judge`, `golden`, `accept`, `delete`, `run`,
  `run_answers`, `review_check`, `diagnose`, `answer_tests_create`,
  `answer_tests_cancel`, `datasets_create`, `datasets_items`,
  `experiments_create` and `experiments_cancel`. Send these to
  `lbb_evals_manage` with the same arguments.
- Every tool has a `title`, for example "Query graph".
- Every tool that changes data has `destructiveHint: true`. Before, the
  `_manage` tools of embeddings, fit sources, workflows and model choices had
  `false`. A client that asks before such a call now asks for these tools too.
  The server itself still asks only before the calls that remove data.
- The `lbb_query` description names its query language and links its docs.
- `buildLbbServer` takes `environmentArgument`. With it, every tool takes an
  optional `environment` argument and drops it before it runs. A host that
  serves one URL for many environments reads it to pick one.
- `lbb_evals action=datasets_coco` reads a `boxes` dataset in the COCO
  object detection format. It answers counts per label and status, a few
  images with their boxes, and the COCO file when it fits the answer. Its
  `fetch` gives the commands that write the whole dataset with its images to
  a folder: the Python SDK's `download`, or `curl`.
- `lbb_evals action=datasets_image` shows one image of a `boxes` dataset
  (`id`, `item` = the image's `file_name`) with its boxes.

## 0.19.0 (2026-11-27)

- `lbb_query mode=namespace` runs one SPARQL SELECT or ASK across every ready
  graph of a catalog namespace, with child namespaces by default.
  `namespace` takes a path such as `acme/projects`, `root` or an `ns_` id.
  `GRAPH ?g` binds each source graph as `urn:lbb:graph:<graph_id>`. The result
  lists the source graphs and their pinned epochs, the coverage and the rows.
  A cursor page runs the query again and fails when the selection of graphs
  changed. An unknown path answers `namespace_not_found`. The mode takes no
  `graph`. The deployment must enable the application catalog and reference
  datasets, and the call needs an environment credential or a signed-in
  session. A token limited to some graphs gets `403`.
- `lbb_inspect action=namespaces` lists one namespace, its child namespaces
  with their paths and the graphs it owns. It starts at the root.
- The namespace tools call `client.sparqlNamespace` and `client.catalog`. The
  package requires `@littlebigbrain/client` `^0.34.0 || ^0.35.0`. Client 0.33.1
  adds the connection's graph to the namespace query, which the server refuses.
- The three sandbox tools use the current environment. Remove the `graph` argument from sandbox tool calls. A deletion confirmation names the sandbox in this environment.

- The sandbox tools need `@littlebigbrain/client` 0.35.0, which has the sandbox
  calls (`client.sandboxes`). A server on client 0.34.0 starts as before, and the
  three tools answer with one plain error.
- Three tools for sandboxes, which run code in an isolated workspace with no
  network. Access to sandboxes opens by invitation. In an environment without
  sandboxes every call answers `409 sandbox_not_enabled`, and on a server whose
  build has no sandbox routes it answers `404 not_found`. The tool says in plain
  words that nothing ran and how a person joins the waitlist, and keeps the code
  and the status.
- The server registers the three tools only when the environment sets
  `LBB_MCP_SANDBOXES=1` (or the option `sandboxes: true` of `buildLbbServer`). They
  are off by default, so the tool list is the same as before, because the tools
  work only against a server that runs a sandbox backend.
- `lbb_sandboxes` reads. `retrieve` and `list` (filters `status`, `template`,
  `workflow`, `created_by`, `kind`), `templates_list` and `templates_retrieve`,
  `commands_list`, `commands_retrieve` and `commands_logs` (one output stream by
  byte offset, 4 to 12,000 bytes a call), `files_list` and `files_read` (UTF-8
  text, or base64 for a binary file, 4 to 12,000 bytes a call, with `next` for the
  following offset).
- `lbb_sandboxes_manage` writes. `run` is the one-call run: it makes a sandbox,
  calls `run(input, config)` and destroys the sandbox. The answer has `ok`,
  `result`, `status`, `exit_code` and the command id. A run whose code raised an
  exception has `ok: false` and the end of its output. A run that outlives its
  wait comes back as running with the ids to read it; one call ends within 50
  seconds, all attempts included, and a cancel of the call stops it at once.
  `create`, `update`, `stop` and `resume` work on a sandbox you keep.
  `templates_create` saves a template version. `commands_create` starts `argv` or
  a `run`, `commands_cancel` ends a command, and `files_write` and `files_delete`
  change the workspace. The tool is marked destructive (`files_delete` cannot be
  undone, `stop` ends running commands) and asks no question.
- `lbb_sandboxes_delete` destroys a sandbox. It asks the person to approve first,
  with the sandbox, its template and its status in the question, as the other
  delete tools do. A client that cannot ask gets `approval_required`.
- Every call that runs code (`run`, `create`, `commands_create`,
  `templates_create`) sends an idempotency key: yours (`idempotency_key`), else one
  the tool makes. Every answer of these actions returns the key, also an error. A
  retry after a `5xx` or a lost connection sends the same key, so the code runs
  once. When the outcome is unknown, the error says so: send the same key to find
  the same run. A one-call run whose sandbox the host lost goes again under the
  key with `.2` and `.3`, twice at most; its key is at most 253 characters. A
  command on a sandbox you keep never goes again.
- A tool takes only the arguments of its action and refuses any other before a
  request: `run` takes no `sandbox` (use `commands_create`), and `update` takes
  no `expires_in_seconds`. `files_write` refuses text that is not base64.
- Results keep to the output budget. The result of a run, the end of each output
  stream and the code of a template are cut to a size that grows with `detail`,
  and the answer says what it left out. The command record stores `argv` and
  `code`, so secrets go in `env` or `stdin`; the record keeps the names of `env`
  and the size of `stdin`, and never their values.
- The keep of a workspace file as a File and the import of a File into a
  workspace are not in these tools. They come with the Files rows of the sandbox
  plan.
- `lbb_evals` says what a partial eval run means. A run that skipped goldens has
  `partial: true`, `ran` and `skipped_by`, and its `regression` speaks only for the
  goldens that ran, so the tool text tells the model to say how many ran and why,
  and never to call a partial run a pass.

## 0.18.1 (2026-11-03)

- Requires `@littlebigbrain/client` `^0.33.1`, which writes to a graph that
  stores RDF statements.
- `lbb_commit` with `mode=facts` and its `dry_run` add facts to a graph that
  stores RDF statements, as every new graph does. The commit removes no link or
  field that it does not name. It replaces the other values of a field it sets,
  the label of a record it names and the target of a relation that keeps one
  target, as on a graph of records. A link with `confidence` or `valid_time`
  needs `evidence` there, which stores them. The behavior comes from
  `@littlebigbrain/client` 0.33.1.
- `lbb_commit` has `purge_entity_properties`. With `retract_entities` it also
  clears the field values of each record, so the record leaves the current
  graph whole. A graph that stores RDF needs it for `retract_entities`, because
  a record there has no state of links only. The question to the person says
  when the records lose their field values, and that a record left with no link
  and no field loses its type and label too.
- `entity_embeddings` on a graph that stores RDF is refused with
  `rdf_native_graph` and a message that names `lbb_embeddings_manage` and
  `lbb_query` `mode=search`. Nothing is written.

## 0.18.0 (2026-11-02)

- Requires `@littlebigbrain/client` `^0.33.0`, which has the `inputs` option of
  `workflows.named.run`.
- The tools name the hosted agent starter (`agent`). `lbb_workflows` says
  that `agent` is the hosted `lbb.agent@v1` starter, that it proposes values
  only for `owns.properties` and produces no files, and that the catalog entry
  shows `available=false` with `agent_unavailable` on a cell that cannot run
  it. It also describes the compact `agent` record of `run_results` and the
  shorter retention of the full saved steps. `lbb_workflows_manage` says how
  `use` takes an agent: `owns.properties` (1 to 64), `params.agent`, a
  top-level `gate` and an optional `budget_usd_per_month`. The `params` and
  `owns` arguments of `use` and `preview` describe the same shape. The tool
  contract digest changes with the new text.
- `lbb_workflows_manage` action `run` takes `inputs`: 1 to 16 explicit `{iri}`
  or `{sha256}` entries. The server sends each one as a new message of origin
  `manual`, pinned to the current revision, with a new work key. Use it to run
  an input again after it failed or after its pin wait ended, without a rescan
  of the whole watch. While a turn still waits for its pin, a new message for
  the same input queues behind that turn. Use the original source IRI from
  `run_results`, not the subject of a proposed value.
- An `iri` entry must be what the server accepts: an absolute `http://`,
  `https://` or `urn:` IRI of at most 2048 bytes, with no whitespace and none
  of `< > " { } | \ ^` and the backtick. The tool refuses any other `iri`
  before it sends a request. The advertised schema keeps its 4096-character
  maximum, because a refinement is not part of the JSON schema. The server
  refuses a `sha256` of a generated file, which the tool cannot know.
- The server takes `inputs` for an agent workflow only, and not while the
  workflow is paused. Other actions refuse `inputs` before any request. A call
  without `inputs` is the run now it was before. The tool contract digest
  changes with the new argument.
- `inputs` goes through `workflows.named.run(name, { inputs })` of client
  0.33.0. The wire request to `POST /v1/workflows/named/run` does not change.
  The tool text and the contract digest do not change either.

## 0.17.0 (2026-10-30)

- Requires `@littlebigbrain/client` `^0.32.0`, which has the methods the new
  tools call: `records.commit`, `evals.experiments`, and the `experiment`
  option of `models.choices.put` and `workflows.named.activateRevision`.
- The text of `lbb_files` says that a generated file, one that a workflow run
  wrote, has no Document, expires unless a person keeps it, and is never
  evidence. The tool contract digest changes with the new text.

- `lbb_reviews` names the origin `evals:datasets`: an item that asks if one
  value, which an experiment's arms differ on, is right or wrong. `eval_id`
  keeps the items of one dataset. An answer becomes a label of the dataset's
  item. `lbb_evals` datasets accept `source` (`kind`, `id`, `at`) on a label,
  so an agent can send back an item as it read it. The tool contract digest
  changes with the new text and argument.

- Add explicit `lbb_commit mode=records` using the strict SDK records helper,
  exact body/key/epoch snapshots, existing destructive approval and complete
  receipts. Unknown POST outcomes retain the original key; oversized known
  acceptance remains accepted. No graph activation, conversion or legacy fact
  behavior changes. It uses `records.commit` of client 0.32.0.

- `lbb_files` `pages` names a page that needs OCR (`ocr_required: true`, no
  lines) and counts such pages in its summary, so a scan no longer reads as
  an empty page. The tool contract digest does not change.

- `lbb_evals` has the actions `experiments`, `experiment`,
  `experiments_estimate`, `experiments_create` and `experiments_cancel`. A
  start spends model budget, so the tool tells the agent to show the
  estimate first and to start only what the user confirmed. An experiment
  changes no workflow and no graph. The tool contract digest changes with
  the new arguments.

- `lbb_workflows` actions `revisions` and `revision` return `last_tested` on a
  revision of a `values.extract` workflow, and the description of
  `lbb_workflows_manage` action `activate` tells an agent to say so when it
  is `null`; an experiment's arm adds `experiment` to the fact. No new
  action or parameter.
- `lbb_model_choice_manage` `put_choice` and `lbb_workflows_manage`
  `activate` take `experiment` (`exp_…`): the write applies that
  experiment's B, and the server refuses it with `experiment_outdated`
  when the workflow no longer runs the experiment's A. Neither asks for
  approval, as before. The tool contract digest changes with the new
  argument. Use `experiment` only after every node runs the version with
  experiments: an earlier node ignores it on an activation and skips the
  check of A.

## 0.16.0 (2026-10-26)

- `lbb_inspect action=entity` accepts full RDF IRIs and the opt-in `records/1` view, with exact terms, separate assertions, schema guards and snapshot pins. Complete records exceeding the output budget fail explicitly instead of being compacted. It uses `entities.retrieve` of client 0.31.0.
- Requires `@littlebigbrain/client` `^0.31.0`, which has the methods the new
  tools call: `reviews`, `workflows.tests`, `evals.datasets`,
  `models.choices`, the settings revisions of `workflows.named` and
  `entities.retrieve`.
- The tool schemas are built with Zod 4 (`zod` `^4.6.6`; 0.15 used
  `^3`). Their JSON schemas change in form, so the pinned tool contract
  digest changes too.
- `lbb_model_choice` action `choices` lists the model choices of the
  workflow uses (`extract`, `decide`, `embed`): the environment's, and with
  `workflow` the row in force for each use of that workflow, one page with
  `cursor` and `limit`.
  `lbb_model_choice_manage` actions `put_choice` (`use`, `provider`,
  `model`, `effort`, `workflow`) and `delete_choice` (`use`, `workflow`)
  set and remove a choice. They change only the model of future calls and
  remove no data, so neither asks for approval. `provider` takes `mock` on
  a local server. `lbb_workflows_manage` `tests_create` takes `models`
  (`extract`, `decide`): the test runs on those models. These actions call
  the client's `models.choices` and `models` on tests, which ship in the
  client release after 0.30.0: the MCP release that has them requires
  that client.
- `lbb_workflows_manage` `define` takes one trigger of four: `class` (a
  watch), `media_types` (a content trigger on uploads), `schedule`
  (`{cron, timezone}` or `{every, offset}`, and `jitter`) or `stream`
  (`{max_wait}`: the events a client sends, in batches). A call with none
  or two of them is refused before any request.
- `lbb_workflows` reads the history of a workflow's settings (`revisions`)
  and one revision (`revision`); `lbb_workflows_manage` `activate` uses a
  kept revision again, with `expected_revision`. An activation deletes no
  data and asks for no confirmation.
- `lbb_reviews` `list` and `patterns` take `eval_id`: the items Evals filed
  for one record (a calibration session, a model call's check, a golden).
  Answering such an item (a grade or a choice) asks for no approval.
- `lbb_workflows_manage` `define` takes `budget_usd_per_month` (the
  workflow's own monthly model budget), `on_exhausted` (`block` or `skip`)
  and `fan_in` (the id of the workflow's fan-in identity).
- `lbb_workflows` `queue` pages with `cursor`, the string `next_cursor` of
  the page before, in place of the number `after`. The answer lists the
  items in `data`, with `has_more` and `next_cursor`; `workflows` answers
  one page of the workflows in `data` and takes `cursor` and `limit` too.
- `lbb_configure` `evolve_ontology` `add_property` takes `unit`: the unit of
  an `i64` or `f64` field, for example `mm`, `kg` or `h`. Writers that read
  text, such as `values.extract`, convert numbers to it.
- `evolve_ontology` gains `set_property_unit` (`property`, `unit`; no
  `unit` clears it) and `set_property_constraint` (`property`,
  `allowed_values`; an empty list clears it). `add_property` takes
  `allowed_values`, the values a commit may write to the field.
- The request bodies are checked against the API contract at compile time.
  `lbb_commit` now checks each `entity_embeddings` item (`type`, `name`,
  `model_id`, `vector`, optional `key`, `entity_id` and `metric`) and each
  `evidence` (a string, or `text`, `source_id`, `region` and
  `observation_id`) before it sends the commit. `search_feedback.profile`
  is one of `baseline`, `scored_atom_v1`, `graph_aware_v1` and `ndcg_v1`.
- **Breaking:** a destructive write asks the person first, and it is refused
  when the client cannot ask. With MCP form elicitation, the server shows a
  question that names what the call removes first, with the counts, and one
  confirm box. A decline sends nothing and returns the error
  `approval_declined`. A client without form elicitation (none, or URL
  elicitation only) and the HTTP transport get `approval_required`, and
  nothing is sent. This changes 0.15 callers of `lbb_commit` `mode=retract`,
  of an `lbb_rdf` update that removes, and of the `*_delete` tools. `confirm`
  is no longer an input of the `*_delete` tools: no tool argument lets a
  call through, since the agent sets the arguments. To run these calls
  without a question, as 0.15 did, the person sets
  `LBB_MCP_DESTRUCTIVE=allow` in the MCP server's environment. A Node
  process that runs the server can pass `destructiveWithoutApproval:
  "allow"` instead.
- **Hosted endpoint:** its HTTP transport cannot ask the person, and the
  service does not set `LBB_MCP_DESTRUCTIVE`. So the hosted MCP endpoint
  answers every destructive call with `approval_required`, whose message
  names the console and the SDKs as the way to make that change. The
  reason: a setting on the server is the only switch an injected prompt
  cannot turn. A later release adds an option a person turns on for one
  API key.
- These calls ask: `lbb_embeddings_delete`, `lbb_fit_sources_delete`,
  `lbb_workflows_delete` and `lbb_evals_delete`; `lbb_commit`
  `mode=retract`, with the links and records it removes; `lbb_rdf` an update
  with `DELETE`, `CLEAR`, `DROP`, `MOVE` or `COPY`, with each operation that
  removes quoted first; `lbb_configure` `evolve_ontology` with
  `remove_entity_type`, `remove_relation`, or `narrow_relation` with
  `remove_domain` or `remove_range`, and `publish_schema` with
  `desired_mode: "reject"`; `lbb_reviews_manage` `answer` and
  `answer_batch` that accept or correct a `value` item or accept a `change`
  item, with the count and the effect (the server reads the items and their
  changes first). A preview (`dry_run`) does not ask. A question escapes
  newlines and other control characters in names, so a name cannot add
  lines of its own.
- `lbb_commit`, `lbb_configure` and `lbb_reviews_manage` are marked
  `destructiveHint: true`. The hint names the most a call of the tool can
  do: an `lbb_commit` retract removes facts, an `evolve_ontology` can remove
  types and relations, and accepting a review item commits facts or applies
  an ontology change. So `lbb_commit` stays destructive, although most of
  its calls add facts.
- The server logs one JSON line per tool call to standard error: the tool,
  its action, the outcome, the error code, the approval decision and the
  JSON-RPC request id. A line holds no arguments, names or texts. The `log`
  server option receives the events instead.
- Inputs are no stricter than the server: the `evidence` and
  `entity_embeddings` of `lbb_commit`, the facts of
  `suggest_ontology_change` and the evidence of a review item take `null`
  for an optional field, and pass a field the server does not know through
  (the server ignores it), as 0.15.1 did. So `source_id: null` and
  `key: null` work again. `search_feedback.profile` takes `null`.
- A list page over 80,000 characters (`lbb_reviews` `list`,
  `lbb_workflows` `queue` and `tests`, `lbb_evals` `datasets`) is asked for
  again with the items that fit, so `next_cursor` continues after the last
  item shown. The output had shown 3 items while `next_cursor` pointed after
  the whole page. `next_cursor` is never shortened, and `queue` asks for at
  most the items its `detail` level shows.
- The pinned tool contract (its digest in the tests) changes for the
  `evolve_ontology` unit and constraint operations (#1269) and for this
  release's tools: reviews, workflow tests, Evals datasets and their delete,
  and the approval rule.
- New tools for review items (`/v1/reviews`). `lbb_reviews` reads them:
  `list` (filters `status`, `kind`, `scope`, `origin_id`, `workflow`,
  `run` and `key`; one page with `next_cursor`), `get` (`id`) and
  `patterns`. `lbb_reviews_manage` writes them: `create` (an item of kind
  `value`, `choice`, `grade` or `answer`), `answer`, `answer_batch`,
  `comment` and `withdraw`. Each write sends an idempotency key, and a
  retry after a network failure or a 5xx sends the same key, so the write
  happens once. A list page holds at most the items the `detail`
  level shows (5, 20 or 100), so `next_cursor` continues after the last
  item you read.
- Workflow tests: `lbb_workflows` gains `tests` (a page of the graph's
  tests; `name`, `limit`, `cursor`) and `tests_get` (`id`).
  `lbb_workflows_manage` gains `tests_create` (`name` of a workflow of the
  graph, or `install` for one not created yet, and `iris` or `sample`),
  `tests_answer` (`id`, `iri`, `property`, `answer`; `null` removes the
  answer) and `tests_cancel` (`id`). A test writes nothing to the graph.
- Evals datasets: `lbb_evals` gains `datasets` (a page; `limit`, `cursor`),
  `datasets_get`, `datasets_export` (`records` and `expected`, as a
  template's samples), `datasets_create` (`name`, `kind`, `items`,
  `install`, `about`, or `source: {kind: "test", id}`) and `datasets_items`
  (`id`, `items`). `items` takes the examples of a dataset as well as the
  labels of `label`. The new tool `lbb_evals_delete` deletes a dataset by
  `id` once the person approves. It reads the dataset first, so the
  question names the dataset and its item count. A later `datasets_get` or
  `datasets_export` of it answers 404, and the next save of its test makes
  a new dataset.

## 0.15.1 (2026-10-17)

- Require `@littlebigbrain/client` ^0.28.0.

## 0.15.0 (2026-10-16)

- `lbb_files` `list` returns 50 files a call, the newest upload first; when
  more follow, `next` names the `after` of the next call (the new `after`
  input). This release needs a server that pages `GET /v1/files`.
- `lbb_files` `list` takes the filters `parse_status` and `name`.
  `parse_status` is `parsed`, `waiting`, `unsupported` or `failed`. `name` is
  a part of the file name, in any case. A filtered list reads the published
  generation and returns its commit as `as_of_commit_seq`. A file uploaded a
  moment ago can be missing from it until publication. Its `next` repeats the
  filters, because the server binds the cursor to them.
- `lbb_files` `pages` by `name` finds a file of any age. It looks the name up
  with the list's `name` filter. When that list has no exact match, it reads
  the newest 50 files. They hold a file uploaded since the publication.
- Require `@littlebigbrain/client` ^0.27.0 (the `files.list` filters).

## 0.14.0 (2026-10-14)

- Workflows with triggers (`/v1/workflows/named`): `lbb_workflows` gains
  `workflows` (every workflow, or one by `name`, with its target type,
  shards, routing, window, trigger and each shard's inbox) and `queue`
  (what a workflow's watch has not sent yet, with origins; `after`,
  `limit`, `trigger`). `lbb_workflows_manage` gains `define` (a workflow
  of your worker: `shards`, `route_by`, `window`, `trigger`) and `run`;
  `pause` and `resume` without `starter` name a workflow with triggers.
  `lbb_workflows_delete` without `starter` deletes one.
- Require `@littlebigbrain/client` ^0.26.0 (`workflows.named`).

## 0.13.0 (2026-10-13)

- `lbb_evals` gains `run_answers` (`answers`, `runner`): it checks your own
  agent's answers to the question goldens. `results` takes `runner`, and
  `label` takes `route` with an answer label that names the query.
- Require `@littlebigbrain/client` ^0.25.0.
- The `lbb_workflows` and `lbb_workflows_manage` descriptions name
  `values.extract`, the new id of the starter workflow Values from text
  (formerly `infer.llm`, which the server still accepts).
- The `lbb_workflows` description names `documents.map`, the starter
  workflow that proposes the links of `documents.link` as `FactProposal`
  instances in the graph's own ontology.

## 0.12.0 (2026-10-11)

- Require `@littlebigbrain/client` ^0.23.0.
- New tools for starter workflows and triggered workflows: `lbb_workflows`
  (read only: `starters`, `list`, `get`, `preview`), `lbb_workflows_manage`
  (`use`, `refresh`) and `lbb_workflows_delete` (`confirm` must repeat the
  name). A starter workflow is a template; a triggered workflow is created
  from one and follows a class of the graph. `search.embed` and
  `ontology.fit` are the embeddings and fit sources, and their six tools
  stay unchanged.
- Developer workflows: `lbb_workflows_manage` gains `pause` and `resume`,
  and `use` (and the `lbb_workflows` preview) take `workflow`
  (`workflow_type`, `version`), `owns` (`classes`, `relations`,
  `properties`) and `batch` (1 to 64) for the starter workflow `workflow`.
- New read-only tool `lbb_files` for the files of a graph: `list` shows
  each file with its SHA-256, name, size, `Document` IRI and parse status;
  `pages` reads the parsed pages of one file (by `sha256`, or by its exact
  `name`) from `from` to `to` (default one page), each line as
  `<line id> [x0,y0,x1,y1] <text>` with the box normalized to the page.
  `contains` keeps the lines that hold a text, `max_lines` caps the lines
  (default 200, at most 1,000, and about 60,000 characters), and `next`
  names the `from` and `line_offset` of the next call. Needs the client's
  `files` (the next `@littlebigbrain/client` release).
- The `lbb_workflows` description names the document workflows
  (`documents.parse`, `documents.link`) and `infer.llm`.
- `lbb_configure` `suggest_ontology_change` takes `facts` (`triplets`,
  `entity_properties`, `replace_owned`, `summary`): graph facts a person
  confirms, which accepting commits. `change` may then be empty. The
  `lbb_inspect` `ontology_suggestions` description names `fact_count`.

## 0.11.0 (2026-10-08)

Breaking: `lbb_query` with `mode: "question"` always answers in plain words.
The server moved questions to `POST /v1/query/ask` and removed the one-shot
rewrite.

- Require `@littlebigbrain/client` ^0.22.0. (0.11.0 was not published on
  2026-10-06: it waited for this client.)
- New tools for model choice: `lbb_model_choice` (read only: `options`,
  `trials`, `trial`, `trial_call`, `switches`) and `lbb_model_choice_manage`
  (`start`, `stop`, `switch`, `revert`). A trial tests another model on a
  use of a model on the graph (`ask`, `route`, `rerank`, `fit`, `label`)
  against the ground truth of its checked calls; `switch` makes the use run
  a tested model that meets the bar, and the description tells agents to
  switch only what the user confirmed.
- New tools for fit from text: `lbb_fit_sources` (read only: `list`, `get`,
  `preview`), `lbb_fit_sources_manage` (`declare`, `dry_run`, `refresh`) and
  `lbb_fit_sources_delete`. A fit source names the fields of a class that
  hold text; the server reads every record and files ontology change
  suggestions with verified quotes. `dry_run` returns the proposals for up
  to 3 records and files nothing.
- `lbb_query` with `mode: "question"`: `answer.chart` holds the server's
  chart hint for the rows (`kind`, `x`, `y`, `series`) when it gave one.
- Remove the `answer` and `run` arguments of `mode: "question"`. The tool
  refuses them. A question now always runs the server's answer loop and
  returns `answer` (`text` and `citations`, or `null` when the loop stopped
  first) and `steps`, with the route and the query and rows the answer stands
  on. The tool no longer returns a query without running it. To write the
  queries yourself, use `names`, `describe`, `commit_at` and `compare`, then
  `mode: "sparql"`.
- The tool calls `POST /v1/query/ask` and never sends `run` or `previous`.
  `limit` is the rows each query of the loop returns.
- Progress names the route, each step of the loop (its tool, its input, and
  its rows or differences), and the answer. The progress of a written query,
  its run, its rows and its correction is gone. Progress needs the next
  `@littlebigbrain/client` release, which adds `query.askStream`. With an
  older client the tool answers without progress.
- A comparison holds no rows: `history.added`, `history.removed` and
  `history.changed` hold what differs, and `as_of_commit_seq` is the later
  point. The summary says "compared two points".
- The pinned tool-contract digest moves with the removed arguments.
- `lbb_query` gains four modes for writing your own queries, none of which
  calls a model. `names` (`text`, `limit`) finds the IRIs of the names in a
  text, the person before a document that has the person's name. `describe`
  (`question`, or `classes` and `properties` as IRIs) returns the server's
  description of the parts of the graph a question needs: how many sampled
  instances hold each property, and the values of small classes; `detail:
  "full"` adds it as JSON. `commit_at` (`date` or `moment`) finds the commit of
  a date. `compare` (`query`, `before`, `after`, `key`, `max_rows`, `limit`)
  runs one `SELECT` at two points and returns `added`, `removed` and
  `changed` as lexical rows with their `totals`; `next` holds the arguments
  of the next page (`compare_cursor`).
- `lbb_query` with `mode: "question"` keeps a comparison's `history.added`,
  `history.removed` and `history.changed` with `history.totals`. Each list
  shows at most 20, 100 or 500 entries by detail; `history.shown` and a note
  say when a list is cut and how to read it all with `mode=compare`.

## 0.10.0 (2026-10-05)

- `lbb_query` with `mode: "question"` takes `answer: true`. The server then
  answers in plain words after its model ran queries and read their rows (at
  most 4 rounds). The result adds `answer` (`text` and `citations`, or `null`
  when the loop stopped first) and `steps`; the rows are those of the query
  the answer stands on. Progress names each step and the answer.
- Require `@littlebigbrain/client` ^0.20.0.
- `lbb_query` with `mode: "sparql"` describes the SPARQL rerank:
  `search:rerank true ; search:relevance ?r` lets the rerank model (Jev) keep
  the hits that answer the words and binds its answer. When the rerank of a
  query does not apply, `notes` says why and that the relevance is unbound.
- `lbb_query` with `mode: "question"` reports progress. When the tool call
  carries `_meta.progressToken`, the tool reads the rewrite as a stream and
  sends `notifications/progress` for each step: the graph description, the
  route, each query, the run, the rows, and a correction. The tool result and
  its errors stay the same. Cancelling the call stops the server's work.
- Progress needs the next `@littlebigbrain/client` release, which adds
  `query.rewriteStream`. With an older client the tool answers without
  progress. A call without a progress token sends the request as before.
- `lbb_query` with `mode: "question"` takes `anchor`: entity IRIs the
  question is about, at most 10. The server reads each one, and the query
  uses the IRIs directly instead of matching their names.
- The answer holds `linked`, the names of the question the server linked to
  entities, and `anchors`, what it read about each anchored IRI. An anchor
  that is not in the graph adds a note.
- `lbb_configure` gains `get_rewrite_profile` and `set_rewrite_profile`: the
  graph's notes and up to 20 worked examples that `lbb_query mode=question`
  reads for every question. `set_rewrite_profile` takes `expected_version`
  and `dry_run`.
- `lbb_query` with `mode: "sparql"` describes the SPARQL rerank:
  `search:rerank true ; search:relevance ?r` lets the rerank model (Jev) keep
  the hits that answer the words and binds its answer. When the rerank of a
  query does not apply, `notes` says why and that the relevance is unbound.
- `lbb_query` with `mode: "question"` takes `timeline`: dated points that
  stand for the graph's commits (`{date, as_of_commit_seq, label?}`, at most
  200). A question about a date reads the commit of the latest point on or
  before it; without a timeline the server reads the last commit written by
  the end of that day.
- The answer's `history` names the commit the date resolved to and how
  (`resolved_by`). For a question that asks what changed it holds `added`
  and `removed`, the rows that differ, as `{variable: value}`; the rows of
  the answer are the later run. A note says which commit the server read, or
  that it could not place the date. The progress of a comparison names the
  earlier and the later run.
- The pinned tool-contract digest moves with the new argument.

## 0.9.0 (2026-10-04)

- Require `@littlebigbrain/client` ^0.19.0.
- `lbb_query` with `mode: "sparql"` returns the `search` report of a query
  that searches by meaning with a `search:similarTo` pattern: the plan, the
  hits asked for and bound, and `complete`. When `complete` is false, `notes`
  says so. The `query` argument describes the pattern with an example.
- Add `activity` to `lbb_models`. It reads one month of the environment's
  managed-model use (`month`, `yyyy-mm`; the current month by default): calls,
  items, estimated tokens and cost per feature and model, by day and by
  graph, and the model each feature uses now.
- `lbb_inspect` with `action: "entity"` refuses a valid-time `as_of` before
  any request and names `as_of_commit_seq`. It sent `as_of` to the server,
  which answers it with 400.
- `lbb_query mode=search` takes `rerank`: `true` orders the best hits by the
  managed rerank model (Jev), each hit with its `relevance`; `false` keeps
  the similarity order. Without it the graph's search setting decides.
- Add `mode: "question"` to `lbb_query`, for an app or agent that has a
  question in plain words and no SPARQL query. It takes `question` and
  optional `context`, `route`, `limit` and `run` (default `true`), and calls
  `POST /v1/query/rewrite`. The result holds the route (`kind`, `confidence`,
  `by`), the rationale, the SPARQL query and its entailment, the rows, the
  `error` and the eval `trace_id`. The rows are bounded as in `mode: "sparql"`,
  and `next` continues the same query with `mode: "sparql"` at the commit the
  run read. A failed call is not retried, because each call uses model tokens.
- Add the model checks to `lbb_evals`. `checks_summary` reads a month of the
  graph's checks per job and model, and the judge's agreement with people
  (`month`, `yyyy-mm`; the current month by default). `checks` lists the
  month's checks, newest first, with the judge's verdict, score and reason
  and the ground truth; `job`, `verdict` and `reviewed` filter, and `after`
  pages. `review_check` records a person's review of one check (`call_id`):
  `agree: true` keeps the judge's verdict, and `agree: false` with `verdict`
  and an optional `score`, `reference` and `note` corrects it. The review
  becomes the call's ground truth, so the tool tells the agent to review only
  what the user confirmed. An incomplete review sends no request.

## 0.8.1 (2026-10-03)

- `suggest_ontology_change` takes up to 128 operations in `change`, the same
  limit as the server. It refused more than 64.

## 0.8.0 (2026-10-02)

- Add `list_starters` and `apply_starter` to `lbb_configure`. `list_starters`
  lists the base ontologies (`crm`, `documents`, `work`) with each one's
  status on the graph: `absent`, `partial` or `applied`, what applying would
  add, and the terms the graph holds differently. `apply_starter` adds what
  the graph lacks of one in one ontology version; `dry_run: true` answers the
  operations without writing.
- Add `suggest_ontology_change` to `lbb_configure`. An agent files an
  ontology change for a person to review instead of applying it. The change
  uses the same operations as `evolve_ontology`.
- Add `ontology_suggestions` to `lbb_inspect`. It lists the suggestions and
  their state. Agents cannot accept suggestions.
- Require `@littlebigbrain/client` ^0.17.0.

## 0.7.1 (2026-09-26)

- `lbb_query` with `mode: "search"` honours `detail`. Every search used the
  compact limits (5 hits, text cut at 300 characters) whatever the caller
  asked for. `compact` stays the default.

## 0.7.0 (2026-09-26)

- Remove the `state`, `history`, `transitions`, and `why` actions from
  `lbb_inspect`. Their routes answered `429 ingest_busy` on every graph and
  are removed from the server. Read a node's past values with SPARQL and
  `as_of_commit_seq` through `lbb_query`.
- Require `@littlebigbrain/client` ^0.15.0.

## 0.6.0 (2026-09-25)

Breaking removal of branches, observe, and planner training. Every graph has
one line of history.

- Remove the `branch` argument from every tool, `LBB_BRANCH` from the stdio
  server, and `?branch=` from the HTTP server. Tools are scoped by graph only.
- Remove the `lbb_branch` and `lbb_observe` tools.
- Remove the `planner_dataset` and `planner_preference_dataset` actions from
  `lbb_models`. The server no longer trains the planner.
- Require `@littlebigbrain/client` ^0.14.0.

## 0.5.2 (2026-09-24)

- Require `@littlebigbrain/client` 0.13.2 or later in the 0.13 series, which
  provides the search and evaluation methods used by the MCP tools.
- Add tools to inspect, configure, and delete embeddings, plus search by
  meaning through `lbb_query` with class and relationship filters.
- Add `lbb_evals` for query traces, result labels, and repeatable checks against
  saved queries.
- Keep SPARQL pages on the same commit and return complete values within each
  page's size limit.
- Rewrite the README with connection instructions, a complete RDF import and
  query example, expected output, and links to the current guides.

## 0.5.1 (2026-09-18)

- Bound query pages by UTF-8 bytes while preserving complete RDF values.
- Advance continuation cursors by the number of rows actually delivered, so
  large pages cannot skip rows when they reach the output budget.
- Return an actionable error when a single complete row exceeds that budget.

## 0.5.0 (2026-09-18)

- Return complete ontology and schema definitions with bounded, version-bound
  pagination; add graph discovery and publication-readiness inspection.
- Preview configuration and fact writes with `dry_run`, and expose superclass
  changes through ontology evolution.
- Add `lbb_rdf` for RDF document import and additive `INSERT DATA` updates.
  RDF deletion/replacement and named graphs remain unsupported by the engine.
- Expose query entailment, consistency, and minimum published sequence options,
  preserving them across pagination.
- Require `@littlebigbrain/client` 0.13.1 or newer in the 0.13.x line.
- Report the installed package version in the MCP initialization handshake.

## 0.4.3 (2026-08-31)

- Publish against the `@littlebigbrain/client` 0.13.x line, which adds the
  observed-schema summary and publication-status client methods. MCP's tool
  surface is unchanged.

## 0.4.2 (2026-08-24)

- Publish against the maintained `@littlebigbrain/client` 0.12.x line. MCP's
  schema publication and conformance tools are unchanged; request-time SHACL
  models and `/v1/query/shacl` were never part of its supported tool surface.

## 0.4.1 (2026-08-22)

- Publish against the maintained `@littlebigbrain/client` 0.11.x line so new
  MCP installations receive the publication-readiness fixes. The previously
  published 0.4.0 manifest still referenced the older 0.10.x client line.

## 0.4.0 (2026-08-21)

Breaking removal of every non-SPARQL query surface. SPARQL is the only query
surface, so the retrieval tools that fronted the removed routes are gone.

- Remove the `lbb_search` tool (hybrid search and multi-query fusion).
- Remove the `lbb_ground` tool (vocabulary completion, term resolution, and the
  groundability audit).
- Remove the `lbb_decode` tool (constrained relation decoding).
- `lbb_query` mode=structured now runs only on the structured SPARQL route. A
  body carrying `combinators` (UNION/OPTIONAL/MINUS/EXISTS) is rejected with a
  message pointing at mode=sparql, because the analytics route was removed.
- `lbb_query` mode=analyze drops the `facets` metric, which read the removed
  semantic graph search route. `entity_types`, `relations`, `overview`, and
  `sparql` are unchanged.
- `lbb_inspect`, `lbb_models`, `lbb_commit` (including mode=search_feedback),
  `lbb_configure`, `lbb_branch`, and `lbb_observe` are unchanged.
- Requires `@littlebigbrain/client` 0.11.x, the release with the same query-surface removal.


## 0.3.0 (2026-08-21)

Breaking removal of the standalone graph-traversal surface.

- Remove the `follow_paths` tool and graph-inspection traversal actions.
- Use SPARQL 1.1 property paths through the query tools for exact multi-hop
  graph queries; semantic search retains bounded graph-path evidence.
- Require `@littlebigbrain/client` 0.10.x, the release that carries the same
  traversal-surface removal and the RDF import `build` option.

## 0.2.7

- Require `@littlebigbrain/client` 0.9.x so MCP installations use the public
  durable-import-capable client contract.
- Repair the standalone package lockfile so clean installs resolve the declared
  client dependency.
