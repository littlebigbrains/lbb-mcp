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
    return examplesResult(capAnswer(plain(await run())));
  } catch (error) {
    return examplesError(await enrichError(client, error));
  }
}

const ARGUMENT_RULES =
  "Arguments are flat. No argument of an action is named action, graph or detail. id is a dataset's id (ds_…) or its exact name; item is an item's key or its id (ex_…). detail is compact (default: one line of JSON of about 2,000 characters, no gold geometry and no judgment id), standard (adds the selector types: polyline, point, box) or full (adds geometry, judgment ids and derived_from). A list takes limit and cursor and answers next_cursor. Every answer is {summary, data, counts, truncated, next, console}: next holds the exact arguments of the call to make next, and console is a full URL to show the user (not for guide and find). data.labels, data.policy, data.rights, data.dropped, data.excluded and data.test_only are never cut at any detail. A result over 80,000 characters is cut, long strings first, and truncated and next.detail say so. An error is {error: {type, code, message, param, request_id, doc_url, status, details?}}; details holds the reasons of a refusal. While the server's setting for datasets of labelled items is off every action answers 409 examples_not_enabled, and a server of an older version has no routes for these datasets and answers 404 not_found; both answers say in plain words that nothing was read or written, and retrying does not help: tell the person.";

const READ_DESCRIPTION = `Read datasets of labelled items: small sets of named slots (an image, a page, a text, a pair of answers) with labels on them, under a task profile that names the labels, the raters and the tasks. People label the items in the console; an agent reads progress and saves items. The writes are in lbb_datasets_manage, deletes in lbb_datasets_delete. The kinds values and boxes are read in lbb_evals. ${ARGUMENT_RULES} Start with guide: the loop in six lines and the next call. find lists candidate sources (Files by type, box and values datasets) with a rights hint. It reads at most 600 Files a call, and its counts are for those Files: while data.more_files is true, call find again with cursor set to data.next_cursor (next holds that call) and add the counts up; the datasets are in the first answer only. datasets lists the graph's datasets (datasets of labelled items, and datasets of the kinds boxes and values, read only), dataset reads one: profile summary, the whole label list, tasks, raters, the queues, agreement per judged answer and a rights summary. items lists a dataset's items (status, split, label, queue todo, disagree, proposals, uncertain or audit, resolved): ids, keys, status, annotation counts; a split is the one set on the live item. item reads one item: slots (Files as names and sizes), annotations and judgments by detail, the adjudication and its rev; as_of_commit_seq reads it as that commit left it; history true lists the commits that changed it, newest first. queue gives the count of a queue, its first items and the label-page link. profile reads the profile; full adds the whole JSON. measurements sums one measurement of the profile (dataset lists the ids in data.measurements) over the completed gold of the live dataset: count, length, area or the sum of a property, in groups by the keys the profile names. Each group has its value, items and annotations. The unit is the profile's calibration unit; a profile without one measures in px and px2, and px is never added to a real unit. Items that are not done are never measured. data.account counts every item and gold shape left out (no calibration, an open save, a scale that cannot be applied), and data.complete is false when any was: never give a total as complete when it is not. Every page is read at one commit (commit_seq): follow next. A sum over values in two units is refused (measurement_units_mixed). export with format measurements_csv answers the groups as CSV text in data.csv when they fit one answer; when they do not, it says so and sends nothing cut. Every text cell of the CSV is guarded against formula injection. A server of an older version answers capability_missing and nothing is read.`;

const MANAGE_DESCRIPTION = `Write datasets of labelled items: make a dataset, change its profile, save items, ask people to label, settle disagreements. The reads are in lbb_datasets. ${ARGUMENT_RULES} datasets_create makes a dataset from template (a template name, for example vision.measure or pref.pairs) or profile (a task profile of at most 64 labels), with origin (where the data came from: ${ORIGINS.join(", ")}; default upload), and answers the dataset and its label-page link. profile_update replaces the profile against expected_rev (the profile revision you read; another value is 409 example_rev_mismatch); a label keeps its code by name, and a change that would invalidate saved annotations is 409 profile_in_use with counts. items_save saves 1 to ${ITEMS_PER_SAVE} items in one commit; each item is its whole state (an annotation it leaves out is removed), holds in properties the properties of the item itself that the profile declares on the item, and takes expected_rev, the rev you read, so a change by a person in the console is not overwritten (409 example_rev_mismatch). Every annotation you write is tagged via mcp; an agent write on an item in test or holdout is refused (example_invalid, agent_write_on_held_out); a refusal lists every reason in details and writes nothing. People confirm what becomes truth: do not treat your own labels as gold without a person. review_request (id, queue, raters, blind) answers one console link per rater; blind follows the profile. adjudicate (id, item, optionally pick = judgment ids, read with item detail=full) runs the dataset's rule now, or settles the undecided annotations with an owner pick. Writes send an idempotency key (yours in idempotency_key, or one the tool makes) and echo it; the same key again changes nothing. Widening rights is for an admin in the console; a prohibition (do not train) will apply at once. Delete with lbb_datasets_delete.`;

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
            "dataset, items, item, queue, profile, measurements, export: the dataset's id (ds_…) or exact name.",
          ),
        item: z
          .string()
          .optional()
          .describe("item: the item's key or id (ex_…)."),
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
        ),
      ),
  );

  host.register(
    "lbb_datasets_manage",
    {
      description: MANAGE_DESCRIPTION,
      inputSchema: {
        action: z.enum(MANAGE_ACTIONS),
        id: z
          .string()
          .optional()
          .describe(
            "profile_update, items_save, review_request, adjudicate: the dataset's id (ds_…) or exact name.",
          ),
        name: z
          .string()
          .optional()
          .describe("datasets_create: the dataset's name."),
        template: z
          .string()
          .optional()
          .describe(
            "datasets_create: a template name, for example vision.measure or pref.pairs.",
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
        idempotency_key: z
          .string()
          .min(1)
          .max(255)
          .optional()
          .describe(
            "A write: your key; the same key again changes nothing. Default: one the tool makes. Always echoed.",
          ),
        detail: detailSchema,
        ...graphScope,
      },
      annotations: MUTATING,
    },
    (args) =>
      respond(client, () =>
        manageAction(
          scoped(client, args.graph),
          args as ManageArgs,
          consoleScope(client, args.graph, options),
        ),
      ),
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
