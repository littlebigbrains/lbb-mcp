// The dataset tools: `lbb_datasets` (read), `lbb_datasets_manage` (write) and
// `lbb_datasets_delete`. Design: "Examples datasets and fine-tuning", sections 9.1
// to 9.4 and 9.12. The tools add no scope logic and no flag of their own: the
// server answers `409 examples_not_enabled` while `LBB_EXAMPLES_DATASETS` is off
// (a server of an older version has no route for these datasets: 404 `no route for …`).
// The tools keep the code, the status and the request id of that error and say in
// plain words that nothing was read or written (`unavailableText`). Every answer is one line of
// JSON: see `examples-answer.ts` for the envelope, the cap and the never-cut fields.
import type { LbbClient } from "@littlebigbrain/client";
import { z } from "zod";
import { type ToolHost, graphLabel, oneLine } from "./approval.js";
import {
  type Answer,
  capAnswer,
  consoleScope,
  examplesError,
  examplesResult,
  plain,
} from "./examples-answer.js";
import {
  ITEMS_PER_SAVE,
  MANAGE_ACTIONS,
  ORIGINS,
  manageAction,
  type ManageArgs,
} from "./examples-manage.js";
import { WINDOWED_IMPORT_KINDS } from "./examples-intake.js";
import {
  confirmGuard,
  importDigest,
  IMPORT_ITEMS_MAX,
} from "./examples-import-guard.js";
import { syntheticRoutesSource } from "./examples-model-intake.js";
import { comparisonManageFields } from "./examples-route-comparison.js";
import { RIGHTS_ACTIONS } from "./examples-versions.js";
import { type WriteApproval, writeBinding } from "./examples-confirm.js";
import {
  QUEUES,
  READ_ACTIONS,
  readAction,
  readExamplesDataset,
  resolveDataset,
  type ReadArgs,
} from "./examples-read.js";
import type { LbbServerOptions } from "./query-observer.js";
import {
  DESTRUCTIVE,
  MUTATING,
  READ_ONLY,
  detailSchema,
  graphScope,
  jsonObjectSchema,
} from "./tool-contracts.js";
import { enrichError, scoped } from "./tool-runtime.js";

/** Run an action and send its answer as one line of JSON, or its failure as the error envelope. */
async function respond(
  client: LbbClient,
  run: () => Promise<Answer>,
): Promise<ReturnType<typeof examplesResult>> {
  try {
    const { fetch, ...answer } = plain(await run());
    return examplesResult(capAnswer(answer, { fetch }));
  } catch (error) {
    return examplesError(await enrichError(client, error));
  }
}

const ARGUMENT_RULES =
  "Arguments are flat. No argument of an action is named action, graph or detail. id is a dataset's id (ds_…) or its exact name; item is an item's key or its id (ex_…). detail is compact (default: one line of JSON of about 2,000 characters, no gold geometry and no judgment id), standard (adds the selector types: polyline, point, box) or full (adds geometry, judgment ids and derived_from). A list takes limit and cursor and answers next_cursor. Every answer is {summary, data, counts, truncated, next, console}: next holds the exact arguments of the call to make next, and console is a full URL to show the user (not for guide and find). data.labels, data.policy, data.rights, data.dropped, data.excluded and data.test_only are never cut at any detail. A result over 80,000 characters is cut, long strings first, and truncated and next.detail say so. An error is {error: {type, code, message, param, request_id, doc_url, status, details?}}; details holds the reasons of a refusal. While the server's setting for datasets of labelled items is off every action answers 409 examples_not_enabled, and a server of an older version has no routes for these datasets and answers 404 not_found; both answers say in plain words that nothing was read or written, and retrying does not help: tell the person.";

const READ_DESCRIPTION = `Read datasets of labelled items: small sets of named slots (an image, a page, a text, a pair of answers) with labels on them, under a task profile that names the labels, the raters and the tasks. People label the items in the console; an agent reads progress and saves items. The writes are in lbb_datasets_manage, deletes in lbb_datasets_delete. The kinds values and boxes are read in lbb_evals. ${ARGUMENT_RULES} Start with guide: the loop in six lines and the next call. find lists candidate sources (Files by type, box and values datasets) with a rights hint. It reads at most 600 Files a call, and its counts are for those Files: while data.more_files is true, call find again with cursor set to data.next_cursor (next holds that call) and add the counts up; the datasets are in the first answer only. datasets lists the graph's datasets (datasets of labelled items, and datasets of the kinds boxes and values, read only), dataset reads one: profile summary, the whole label list, tasks, raters, the queues, agreement per judged answer and a rights summary. items lists a dataset's items (status, split, label, queue todo, disagree, proposals, uncertain or audit, resolved): ids, keys, status, annotation counts; a split is the one set on the live item. item reads one item: slots (Files as names and sizes), annotations and judgments by detail, the adjudication and its rev; as_of_commit_seq reads it as that commit left it; history true lists the commits that changed it, newest first. queue gives the count of a queue, its first items and the label-page link. profile reads the profile; full adds the whole JSON. measurements sums one measurement of the profile (dataset lists the ids in data.measurements) over the completed gold of the live dataset: count, length, area or the sum of a property, in groups by the keys the profile names. Each group has its value, items and annotations. The unit is the profile's calibration unit; a profile without one measures in px and px2, and px is never added to a real unit. Items that are not done are never measured. data.account counts every item and gold shape left out (no calibration, an open save, a scale that cannot be applied), and data.complete is false when any was: never give a total as complete when it is not. Every page is read at one commit (commit_seq): follow next. A sum over values in two units is refused (measurement_units_mixed). export with format measurements_csv answers the groups as CSV text in data.csv when they fit one answer; when they do not, it says so and sends nothing cut. Every text cell of the CSV is guarded against formula injection. A server of an older version answers capability_missing and nothing is read. versions lists the dataset's dataset versions (frozen copies of the dataset: its items with their labels, the splits, the profile and the rights decisions), newest first; a version that is queued, building or failed is not listed, so read it by id. version reads one by id (rel_ and 24 hex characters) or exact name: its state, counts by split, the leak check, and, never cut, the rights result of each checked use (policy), the items kept for tests only because a do not train mark covers them (test_only) and the items left out (excluded), each with the node, policy, rule and sentence that decided. The check for near-duplicate images is incomplete while the Files have no fingerprints; the answer says so. classification_report requires exact id and version IDs, root_digest, graph_epoch as decimal text, task, baseline_sha256 and candidate_sha256. Compares two uploaded Files on a frozen classification test. Never infer model identity or promote from this diagnostic. route_comparison_estimate (examples_route_comparison_v1) estimates a frozen Jev vs trained route model comparison without model calls or spend. Pass exact id (ds_), version (rel_), root_digest, graph_epoch (decimal text) and model (mdl_). Diagnostic only, never qualifying or switching live routing. Follow next in lbb_datasets_manage to preview and mint confirm before asking the person. policy_check (rights_action, and one of item or version, or neither for the whole dataset; processor, region, purpose and date name where the use happens) answers permit, deny or partial with the policies and rules that decided and the first 20 denied items (data.rights, never cut); it changes nothing. Check for a do not train mark on the item or a File it derives from. These actions need the server's examples setting on for the environment and a server that has dataset versions (capabilities dataset_versions_v1 and dataset_rights_v1).`;

const MANAGE_DESCRIPTION = `Write datasets of labelled items: make a dataset, change its profile, bring items in, save items, ask people to label, settle disagreements, freeze a dataset version, mark data do not train. The reads are in lbb_datasets. ${ARGUMENT_RULES} datasets_create makes a dataset from template (a template name, for example vision.measure or pref.pairs) or profile (a task profile of at most 64 labels), with origin (where the data came from: ${ORIGINS.join(", ")}; default upload), and answers the dataset and its label-page link. profile_update replaces the profile against expected_rev (the profile revision you read; another value is 409 example_rev_mismatch); a label keeps its code by name, and a change that would invalidate saved annotations is 409 profile_in_use with counts. items_save saves 1 to ${ITEMS_PER_SAVE} items in one commit; each item is its whole state (an annotation it leaves out is removed), holds in properties the properties of the item itself that the profile declares on the item, and takes expected_rev, the rev you read, so a change by a person in the console is not overwritten (409 example_rev_mismatch). Every annotation you write is tagged via mcp; an agent write on an item in test or holdout is refused (example_invalid, agent_write_on_held_out); a refusal lists every reason in details and writes nothing. People confirm what becomes truth: do not treat your own labels as gold without a person. review_request (id, queue, raters, blind) answers one console link per rater; blind follows the profile. adjudicate (id, item, optionally pick = judgment ids, read with item detail=full) runs the dataset's rule now, or settles the undecided annotations with an owner pick. Except for route_comparison, writes send an idempotency key (yours in idempotency_key, or one the tool makes) and echo it; the same key again changes nothing. route_comparison (examples_route_comparison_v1) is a non-idempotent paid diagnostic on an exact frozen dataset id, version, root_digest, graph_epoch and model. Preview first (dry_run defaults to true): no model calls or spend. Show the person the estimate and stop_micro_usd; the Jev ceiling is unverified, further dispatch stops but the final bill is not capped. GPU pod time may be billed separately. Only after approval repeat next unchanged with dry_run false, confirm, expected_estimate_digest, stop_micro_usd, expected_jev and pins. Repeating the run can spend again. Never qualifies a model or switches live routing. On 409 route_comparison_estimate_changed get a fresh preview and approval. version_create (id, name; optional split_rule, rights_actions, context, refuse_near_duplicates, near_duplicate_bits, near_duplicate_text) freezes the dataset as a dataset version: exactly the state its preview read, or none. The preview answers data.snapshot (as_of_commit_seq, graph_epoch, profile_rev, each a decimal string) and next, whose arguments (expected_commit_seq, expected_graph_epoch, expected_profile_rev, confirm, idempotency_key) the write repeats unchanged; the server makes the version only if the dataset is still at that commit and the graph is the same one (409 release_head_moved or graph_epoch_changed: nothing was written; preview again). It never previews a later state and creates it. A retry of the same call, with the same key and pin, answers the version the first call queued even after the dataset changed. A server without the capability dataset_versions_pin_v1 is refused, in the preview too. It is built in the background and stays queued until a model workflow process runs on the server: tell the person if it does not leave queued. upload (name, bytes, sha256, media, batch) answers a signed URL, valid 15 minutes, to which the agent sends one File's exact bytes with a PUT from where the File is. The tool sends no bytes. The URL is a credential: do not paste it anywhere. batch true takes an archive (.tar or .tar.zst). import (id, source, mapping) brings items in. Files, archive, dataset, coco and jsonl require examples_import_guard_v1. Each preview covers at most 50 items, new or identical only. Repeat next unchanged as the same caller: its guard pins the source, mapped window and ordered target revisions. A files list has no offset or limit; split larger lists yourself. For other sources follow next after each write: a nonzero offset needs the first source_digest as expected_source_digest. Get approval for each window. On 409 import_preview_changed stop, preview with a fresh key and get new approval; earlier windows remain. For a lost response retry the original confirmation unchanged. synthetic_routes takes only seed (uint32) and per_route (1–8) on a text.route dataset with origin synthetic. It generates todo items in explicit groups from a fictional graph, with state and instructions text for six route labels. No graph input, supplied labels, model calls, model charge or gold: ask people to review and label the items. Omit mapping or give {}. All imports send via mcp. rights_draft (id, effect prohibit, rights_action, node dataset or file:<sha256>, constraints, evidence) marks data with a do not train style mark, which applies at once to the node and everything derived from it. No tool action takes a mark away. version_create, import and rights_draft take two calls: dry_run is true unless the call says false, so the first call previews and writes nothing. Show the person the preview, and after a yes repeat the call with dry_run false, the confirm value and the idempotency_key of that preview. The confirm value names the environment the server resolved (never an argument), the graph, the request and the key: a request, key, graph or environment that differs has another confirm and is refused before anything is sent. Where the client can ask, the tool also asks the person. synthetic_routes and rights_draft have no pin to a commit on the server: their previews say so in data.unpinned. Tell the person this when it matters. No action makes or signs a grant: widening rights is for an admin in the console, and a hosted environment cannot prove an admin yet. Delete with lbb_datasets_delete. These actions need the server's examples setting on for the environment, and a server with the capabilities dataset_versions_v1 and dataset_rights_v1 (versions and rights), dataset_versions_pin_v1 (version_create), examples_import_v1 (import) and file_upload_url_v1 (upload).`;

const DELETE_DESCRIPTION = (approval: string) =>
  `Delete a dataset of labelled items by id. The dataset leaves the list; its facts stay in the graph's history until the graph is deleted. The server reads the dataset first, so the question names it and its item count. ${approval}`;

const itemWriteSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(200)
      .describe(
        "The item's key, 1 to 200 characters. The id (ex_…) comes from it, so the same key is the same item.",
      ),
    name: z.string().optional(),
    status: z
      .enum(["todo", "in_progress", "done", "skipped"])
      .describe("Where labelling stands."),
    split: z.enum(["train", "val", "test", "holdout"]).optional(),
    independence: z
      .string()
      .optional()
      .describe("Items of one independence group are never split apart."),
    group: z.string().optional().describe("A report group."),
    properties: jsonObjectSchema
      .optional()
      .describe(
        "Properties of the item itself, typed values (at most 16) of the profile's properties declared on the item, such as a group key of a measurement.",
      ),
    labelled_for: z
      .array(z.string())
      .optional()
      .describe("The labels a person checked on this item."),
    position: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("The place in the queue; absent keeps it."),
    slots: z
      .array(
        z
          .object({
            name: z.string(),
            file: z
              .string()
              .optional()
              .describe("The SHA-256 of a File of the graph."),
            text: z.string().optional(),
            entity: z.string().optional(),
            width: z.number().int().optional(),
            height: z.number().int().optional(),
            media: z.string().optional(),
            role: z.string().optional(),
            candidate_id: z.string().optional(),
          })
          .passthrough(),
      )
      .optional()
      .describe(
        "Named inputs: exactly one of file, text or entity each (a slot of the profile).",
      ),
    annotations: z
      .array(
        z
          .object({
            id: z
              .string()
              .optional()
              .describe(
                "[A-Za-z0-9_-]{1,40}, unique in the item; absent: the server mints one. A kept id keeps its facts.",
              ),
            target: z
              .object({
                slot: z.string().optional(),
                index: z.number().int().optional(),
                annotation: z.string().optional(),
              })
              .optional(),
            body: z
              .object({ kind: z.string() })
              .passthrough()
              .describe(
                "By kind: label {label}, scale {per_px, unit} (the units per pixel of an image), exemplar {label}, value {property, value, unit?, accept?}, preference {a, b, outcome: a|b|tie|abstain, margin?}, abstain.",
              ),
            selector: z
              .object({ t: z.string() })
              .passthrough()
              .optional()
              .describe(
                'A typed selector, for example {"t":"polyline","v":[[x,y],…]}, {"t":"box","v":[x0,y0,x1,y1]}, {"t":"point","v":[x,y]}.',
              ),
            stance: z.enum(["gold", "exclude", "context"]).optional(),
            properties: jsonObjectSchema.optional(),
            links: z
              .array(z.object({ name: z.string(), to: z.string() }))
              .optional(),
            uncertain: z.boolean().optional(),
            confidence: z.number().min(0).max(1).optional(),
          })
          .passthrough(),
      )
      .optional(),
    expected_rev: z
      .string()
      .optional()
      .describe(
        "The rev you read (item). Another current rev is 409 example_rev_mismatch.",
      ),
  })
  .passthrough();

export function registerExamplesTools(
  host: ToolHost,
  client: LbbClient,
  options: LbbServerOptions = {},
): void {
  host.register(
    "lbb_datasets",
    {
      description: READ_DESCRIPTION,
      inputSchema: {
        action: z.enum(READ_ACTIONS),
        id: z
          .string()
          .optional()
          .describe(
            "classification_report and route_comparison_estimate require the exact dataset ID (ds_…). Other dataset reads accept an ID or exact name.",
          ),
        item: z
          .string()
          .optional()
          .describe("item, policy_check: the item's key or id (ex_…)."),
        version: z
          .string()
          .optional()
          .describe(
            "classification_report and route_comparison_estimate require the exact version ID (rel_ and 24 lower-case hex characters). version and policy_check also accept an exact name.",
          ),
        root_digest: z
          .string()
          .regex(/^blake3:[0-9a-f]{64}$/)
          .optional(),
        graph_epoch: z
          .string()
          .regex(/^(0|[1-9][0-9]*)$/)
          .optional(),
        model: z
          .string()
          .optional()
          .describe(
            "route_comparison_estimate: exact trained route model ID (mdl_ and 24 lower-case hex characters).",
          ),
        task: z.string().min(1).optional(),
        baseline_sha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        candidate_sha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        rights_action: z
          .enum(RIGHTS_ACTIONS)
          .optional()
          .describe(
            "policy_check: the use to check: label, evaluate, train, send_to_processor, distribute or distribute_weights.",
          ),
        processor: z
          .string()
          .optional()
          .describe(
            "policy_check: where the use happens, a processor id such as gpu-eu-secure.",
          ),
        region: z
          .string()
          .optional()
          .describe("policy_check: a region, such as EU."),
        purpose: z
          .string()
          .optional()
          .describe("policy_check: the purpose of the use."),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("policy_check: the day of the use, YYYY-MM-DD."),
        queue: z
          .enum(QUEUES)
          .optional()
          .describe(
            "items, queue: todo, disagree (judgments with no majority), proposals, uncertain or audit (a sample of done items).",
          ),
        status: z
          .enum(["todo", "in_progress", "done", "skipped"])
          .optional()
          .describe("items: keep this status."),
        split: z
          .enum(["train", "val", "test", "holdout", "unassigned"])
          .optional()
          .describe("items: keep this split (the one set on the live item)."),
        label: z
          .string()
          .optional()
          .describe("items: keep items with a gold annotation of this label."),
        resolved: z
          .boolean()
          .optional()
          .describe(
            "items with queue disagree: true lists the items an owner settled.",
          ),
        as_of_commit_seq: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("item: read the item as this graph commit left it."),
        measurement: z
          .string()
          .optional()
          .describe(
            "measurements, export: the id of a measurement of the profile (dataset lists them); optional when the profile declares one.",
          ),
        format: z
          .enum(["measurements_csv"])
          .optional()
          .describe("export: the export format (the only one)."),
        history: z
          .boolean()
          .optional()
          .describe(
            "item: the commits that changed the item, newest first, at most 20 a page.",
          ),
        rev: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("profile: the profile revision (the current one)."),
        query: z
          .string()
          .optional()
          .describe("find: words in the name of a source."),
        media: z
          .string()
          .optional()
          .describe(
            "find: a media type or prefix, such as application/pdf or image/.",
          ),
        kinds: z
          .array(z.string())
          .optional()
          .describe("find: source kinds to search: files, dataset."),
        cursor: z
          .string()
          .optional()
          .describe(
            "A list: the next_cursor of the page before. find: the next_cursor of the find before, to read the Files after those.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe(
            "A list: items a page holds, at most 5, 20 or 100 by detail.",
          ),
        detail: detailSchema,
        ...graphScope,
      },
      annotations: READ_ONLY,
    },
    (args) =>
      respond(client, () =>
        readAction(
          scoped(client, args.graph),
          args as ReadArgs,
          consoleScope(client, args.graph, options),
          writeBinding(client, options),
        ),
      ),
  );

  host.register(
    "lbb_datasets_manage",
    {
      description: MANAGE_DESCRIPTION,
      inputSchema: {
        action: z.enum(MANAGE_ACTIONS),
        ...comparisonManageFields,
        id: z
          .string()
          .optional()
          .describe(
            "route_comparison requires the exact dataset ID (ds_…). profile_update, items_save, review_request, adjudicate, version_create, rights_draft and import also accept an exact name.",
          ),
        name: z
          .string()
          .optional()
          .describe(
            "datasets_create: the dataset's name. version_create: the dataset version's name, 1 to 100 characters. upload: the File's name.",
          ),
        template: z
          .string()
          .optional()
          .describe(
            "datasets_create: a template name, for example vision.measure, pref.pairs or text.route (use origin synthetic for synthetic_routes).",
          ),
        profile: jsonObjectSchema
          .optional()
          .describe(
            "datasets_create, profile_update: the task profile, {v: 1, slots, labels, …}.",
          ),
        origin: z
          .enum(ORIGINS)
          .optional()
          .describe(
            "datasets_create: where the data came from. Default upload.",
          ),
        expected_rev: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("profile_update: the profile_rev you read."),
        items: z
          .array(itemWriteSchema)
          .min(1)
          .max(ITEMS_PER_SAVE)
          .optional()
          .describe(
            `items_save: 1 to ${ITEMS_PER_SAVE} items, each with its whole state.`,
          ),
        item: z
          .string()
          .optional()
          .describe("adjudicate: the item's key or id (ex_…)."),
        pick: z
          .array(z.string())
          .optional()
          .describe(
            "adjudicate: judgment ids (item detail=full); the copy of each becomes gold by an owner pick. Absent: the dataset's rule runs.",
          ),
        queue: z
          .enum(QUEUES)
          .optional()
          .describe("review_request: the queue the people label."),
        raters: z
          .array(z.string())
          .min(1)
          .max(20)
          .optional()
          .describe('review_request: the people, for example ["me"].'),
        blind: z
          .boolean()
          .optional()
          .describe("review_request: must equal the profile's raters.blind."),
        split_rule: jsonObjectSchema
          .optional()
          .describe(
            'version_create: how the items are split: {rule: "hash", by: "independence", seed, train, val, test, sticky_from?}; the three fractions add up to 1 and every item of one independence group lands in one split. Absent: each item keeps the split it has.',
          ),
        rights_actions: z
          .array(z.enum(RIGHTS_ACTIONS))
          .optional()
          .describe(
            "version_create: the uses the dataset version checks. A version always checks train and evaluate.",
          ),
        context: jsonObjectSchema
          .optional()
          .describe(
            "version_create: where the checked uses happen: {processor?, region?, purpose?, date?}.",
          ),
        refuse_near_duplicates: z
          .boolean()
          .optional()
          .describe(
            "version_create: refuse the version when near-duplicates cross two splits.",
          ),
        near_duplicate_bits: z
          .number()
          .int()
          .min(0)
          .max(8)
          .optional()
          .describe(
            "version_create: image fingerprints this many bits apart or fewer are near-duplicates (default 4).",
          ),
        near_duplicate_text: z
          .number()
          .min(0.5)
          .max(1)
          .optional()
          .describe(
            "version_create: texts at least this similar are near-duplicates (default 0.8).",
          ),
        effect: z
          .enum(["prohibit", "permit"])
          .optional()
          .describe(
            "rights_draft: prohibit (a do not train style mark, applies at once). permit is refused: a grant is made by an admin in the console.",
          ),
        rights_action: z
          .enum(RIGHTS_ACTIONS)
          .optional()
          .describe(
            "rights_draft: the use the mark covers: label, evaluate, train, send_to_processor, distribute or distribute_weights.",
          ),
        node: z
          .string()
          .optional()
          .describe(
            "rights_draft: dataset (the default) or file: and the SHA-256 of a File; everything derived from the File is covered too.",
          ),
        constraints: z
          .array(
            z.object({
              left: z.enum(["purpose", "recipient", "spatial", "date_time"]),
              op: z.enum(["eq", "is_any_of", "lteq"]),
              right: z.array(z.string()).min(1),
            }),
          )
          .max(8)
          .optional()
          .describe("rights_draft: conditions on the mark, at most 8."),
        evidence: z
          .string()
          .optional()
          .describe(
            "rights_draft: the SHA-256 of a File of the graph that backs the mark.",
          ),
        bytes: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("upload: the exact size of the File in bytes."),
        sha256: z
          .string()
          .optional()
          .describe(
            "upload: the SHA-256 of the File's bytes, 64 lower-case hex characters.",
          ),
        media: z
          .string()
          .optional()
          .describe("upload: the File's media type, such as image/png."),
        batch: z
          .boolean()
          .optional()
          .describe(
            "upload: true for an archive (.tar or .tar.zst) that an import turns into Files and items.",
          ),
        source: z
          .discriminatedUnion("kind", [
            syntheticRoutesSource,
            z.strictObject(
              {
                kind: z.literal("files"),
                files: z
                  .array(z.string())
                  .min(1)
                  .max(
                    IMPORT_ITEMS_MAX,
                    "Kind files takes at most 50 Files; split a larger list and preview and approve each list separately.",
                  )
                  .describe(
                    "The SHA-256 of each File. Kind files takes no offset or limit.",
                  ),
              },
              {
                error:
                  "Kind files takes only files (1 to 50 SHA-256 values), with no offset or limit.",
              },
            ),
            z.strictObject({
              kind: z.enum(WINDOWED_IMPORT_KINDS),
              files: z
                .array(z.string())
                .max(500)
                .optional()
                .describe(
                  "coco: the Files the images are looked up in; pagination requires every image basename to be covered.",
                ),
              file: z
                .string()
                .optional()
                .describe(
                  "archive, coco, jsonl: the SHA-256 of the archive, the COCO File or the JSON Lines File.",
                ),
              dataset: z
                .string()
                .optional()
                .describe(
                  "dataset: the id or exact name of a boxes or values dataset.",
                ),
              offset: z
                .number()
                .int()
                .nonnegative()
                .optional()
                .describe(
                  "archive, coco, jsonl, dataset: the first item of the source this call takes (default 0).",
                ),
              limit: z
                .number()
                .int()
                .min(1)
                .max(IMPORT_ITEMS_MAX)
                .optional()
                .describe(
                  "archive, coco, jsonl, dataset: items per reviewed window (1 to 50, default 50).",
                ),
            }),
          ])
          .optional()
          .describe(
            "import: ordinary sources or review-only synthetic_routes. The kinds query, workflow_runs and reviews are not read yet.",
          ),
        mapping: jsonObjectSchema
          .optional()
          .describe(
            'import: synthetic_routes accepts only {} or no mapping. For ordinary sources: {key (a source field, or {from: "file_name", strip_ext: true}), slots (slot name to a source field or "file"), labels (source label to profile label), drop_unmapped, group, independence, as: "gold"}. A source label the profile lacks is refused unless drop_unmapped is true.',
          ),
        dry_run: z
          .boolean()
          .optional()
          .describe(
            "version_create, import, rights_draft, route_comparison: true (the default) previews without writing or spending. false executes, and needs confirm.",
          ),
        confirm: z
          .string()
          .optional()
          .describe(
            "route_comparison with dry_run false: the bound token from the preview, naming the exact estimate digest, model pins and stop. version_create, import, rights_draft with dry_run false: the confirm value that the preview of this exact request answered. It names the environment, graph, request and idempotency_key and, for version_create and guarded imports, the pin.",
          ),
        guard: confirmGuard
          .optional()
          .describe(
            "Ordinary import with dry_run false: the complete guard from the reviewed preview, including its ordered revisions (null means absent). Repeat next unchanged.",
          ),
        expected_source_digest: importDigest
          .optional()
          .describe(
            "Ordinary import continuation: the first window's source_digest, required for a nonzero offset. Keep it on confirmation.",
          ),
        expected_next_offset: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Ordinary import confirmation: the continuation offset if the preview returned one. Repeat next unchanged; this does not select the current window.",
          ),
        expected_commit_seq: z
          .string()
          .regex(/^(?:0|[1-9][0-9]*)$/)
          .max(20)
          .optional()
          .describe(
            "version_create with dry_run false: the commit the preview read (its data.snapshot.as_of_commit_seq), a canonical decimal string. Repeat the preview's next arguments unchanged. The server makes the version only if the dataset is still at this commit (409 release_head_moved otherwise).",
          ),
        expected_graph_epoch: z
          .string()
          .regex(/^(?:0|[1-9][0-9]*)$/)
          .max(20)
          .optional()
          .describe(
            "version_create with dry_run false: the graph epoch the preview read (data.snapshot.graph_epoch), a canonical decimal string. A graph that was made again is 409 graph_epoch_changed.",
          ),
        expected_profile_rev: z
          .string()
          .regex(/^(?:0|[1-9][0-9]*)$/)
          .max(10)
          .optional()
          .describe(
            "version_create with dry_run false: the profile revision the preview read (data.snapshot.profile_rev), a canonical decimal string.",
          ),
        idempotency_key: z
          .string()
          .min(1)
          .max(255)
          .optional()
          .describe(
            "Not for route_comparison (repeating it can spend again). Other writes: your key; the same key again changes nothing. Default: one the tool makes. Always echoed. The preview of version_create, import and rights_draft makes one and names it; the write must repeat it (the confirm value names it).",
          ),
        detail: detailSchema,
        ...graphScope,
      },
      annotations: MUTATING,
    },
    async (args, extra) => {
      // A write that asks the person when the client can: the host holds the refusal to send back.
      let refused: Awaited<ReturnType<ToolHost["approve"]>>;
      const approval: WriteApproval = {
        canAsk: () =>
          Boolean(
            host.server.server.getClientCapabilities()?.elicitation?.form,
          ),
        ask: async (message) => {
          refused = await host.approve(extra, { message });
          return refused === undefined;
        },
      };
      const result = await respond(client, () =>
        manageAction(
          scoped(client, args.graph),
          args as ManageArgs,
          consoleScope(client, args.graph, options),
          approval,
          writeBinding(client, options),
        ),
      );
      return refused ?? result;
    },
  );

  host.register(
    "lbb_datasets_delete",
    {
      description: DELETE_DESCRIPTION(host.approvalText),
      inputSchema: {
        target: z
          .enum(["dataset"])
          .optional()
          .describe("What to delete: a dataset (the only target)."),
        id: z.string().describe("The dataset's id (ds_…) or exact name."),
        detail: detailSchema,
        ...graphScope,
      },
      annotations: DESTRUCTIVE,
    },
    async ({ id, detail, graph }, extra) => {
      const scoper = scoped(client, graph);
      let datasetId: string;
      try {
        datasetId = await resolveDataset(scoper, id);
      } catch (error) {
        return examplesError(await enrichError(client, error));
      }
      // The question names the dataset, so the tool reads it first. A failed read (a server
      // with the setting for these datasets off, a dataset that is gone) answers in the examples error
      // envelope, one line, and asks nobody.
      let unreadable: unknown;
      const refused = await host.approve(extra, {
        message: async () => {
          const dataset = await readExamplesDataset(scoper, datasetId).catch(
            async (error: unknown) => {
              unreadable = await enrichError(client, error);
              throw unreadable;
            },
          );
          const total = dataset.counts?.examples ?? 0;
          return `Delete the dataset "${oneLine(dataset.name)}" (${oneLine(datasetId)}) of ${graphLabel(client, graph)} with its ${total} item${total === 1 ? "" : "s"}? It leaves the list. Its facts stay in the graph's history until the graph is deleted.`;
        },
      });
      if (unreadable !== undefined) return examplesError(unreadable);
      if (refused) return refused;
      return respond(client, async () => {
        const deleted = await scoper.evals.datasets.delete(datasetId);
        return {
          summary: `Deleted the dataset ${datasetId}.`,
          data: {
            id: deleted.id,
            deleted: deleted.deleted,
            ...(detail && detail !== "compact"
              ? { object: deleted.object }
              : {}),
          },
        };
      });
    },
  );
}
