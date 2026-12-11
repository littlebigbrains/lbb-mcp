// The examples tools: `lbb_examples` (read), `lbb_examples_manage` (write) and
// `lbb_examples_delete`. Design: "Examples datasets and fine-tuning", sections 9.1
// to 9.4 and 9.12. The tools add no scope logic and no flag of their own: the
// server answers `409 examples_not_enabled` while `LBB_EXAMPLES_DATASETS` is off
// (a server of an older version has no examples route: 404 `no route for …`).
// The tools keep the code, the status and the request id of that error and say in
// plain words that nothing was read or written (`unavailableText`). Every answer is one line of
// JSON: see `examples-answer.ts` for the envelope, the cap and the never-cut fields.
import type { LbbClient } from "@littlebigbrain/client";
import { z } from "zod";
import { type ToolHost, graphLabel, oneLine } from "./approval.js";
import {
  type Answer,
  NotAvailable,
  capAnswer,
  consoleScope,
  examplesError,
  examplesResult,
  plain,
} from "./examples-answer.js";
import {
  EXAMPLES_PER_SAVE,
  MANAGE_ACTIONS,
  ORIGINS,
  manageAction,
  type ManageArgs,
} from "./examples-manage.js";
import {
  QUEUES,
  READ_ACTIONS,
  RIGHTS_ACTIONS,
  WAITING,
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
  "Arguments are flat. No argument of an action is named action, graph or detail. id is a dataset's id (ds_…) or its exact name; example is an example's key or its id (ex_…). detail is compact (default: one line of JSON of about 2,000 characters, no gold geometry and no judgment id), standard (adds the selector types: polyline, point, box) or full (adds geometry, judgment ids and derived_from). A list takes limit and cursor and answers next_cursor. Every answer is {summary, data, counts, truncated, next, console}: next holds the exact arguments of the call to make next, and console is a full URL to show the user (not for guide and find). data.labels, data.policy, data.rights, data.dropped, data.excluded and data.test_only are never cut at any detail. A result over 80,000 characters is cut, long strings first, and truncated and next.detail say so. An error is {error: {type, code, message, param, request_id, doc_url, status, details?}}; details holds the reasons of a refusal. While the server's examples setting is off every action answers 409 examples_not_enabled, and a server of an older version has no examples routes and answers 404 not_found; both answers say in plain words that nothing was read or written, and retrying does not help: tell the person.";

const NOT_AVAILABLE_NOTE =
  "An action that needs a server route this server does not have yet answers the error not_available and names where it comes: nothing is sent.";

const READ_DESCRIPTION = `Read examples datasets: small sets of named slots (an image, a page, a text, a pair of answers) with annotations on them, under a task profile that names the labels, the raters and the tasks. People label them in the console; an agent reads progress and saves examples. The writes are in lbb_examples_manage, deletes in lbb_examples_delete. ${ARGUMENT_RULES} Start with guide: the loop in ten lines and the next call. find lists candidate sources (Files by type, box and values datasets) with a rights hint. datasets lists the graph's datasets (examples, and boxes and values read only), dataset reads one: profile summary, the whole label list, tasks, raters, the queues, agreement per judged item and a rights summary. examples lists a dataset's examples (status, split, label, queue todo, disagree, proposals, uncertain or audit, resolved): ids, keys, status, annotation counts; a split is the one set on the live example. example reads one: slots (Files as names and sizes), annotations and judgments by detail, the adjudication and its rev; as_of_commit_seq reads it as that commit left it; history true lists the commits that changed it, newest first; render true answers that the server does not draw an example yet. queue gives the count of a queue, its first examples and the label-page link. profile reads the profile; full adds the whole JSON. releases, release and policy_check (rights_action: ${RIGHTS_ACTIONS.join(", ")}) wait for the releases and rights routes, and measurements (quantities from gold annotations, grouped by keys the profile defines) for the measurements route. ${NOT_AVAILABLE_NOTE} Training, experiments, estimates and models come in a later server version.`;

const MANAGE_DESCRIPTION = `Write examples datasets: make a dataset, change its profile, save examples, ask people to label, settle disagreements. The reads are in lbb_examples. ${ARGUMENT_RULES} datasets_create makes a dataset from template (a template name, for example vision.measure or pref.pairs) or profile (a task profile of at most 64 labels), with origin (where the data came from: ${ORIGINS.join(", ")}; default upload), and answers the dataset and its label-page link. profile_update replaces the profile against expected_rev (the profile revision you read; another value is 409 example_rev_mismatch); a label keeps its code by name, and a change that would invalidate saved annotations is 409 profile_in_use with counts. examples_save saves 1 to ${EXAMPLES_PER_SAVE} examples in one commit; each example is its whole state (an annotation it leaves out is removed), holds in properties the properties of the example itself that the profile declares on the example, and takes expected_rev, the rev you read, so a change by a person in the console is not overwritten (409 example_rev_mismatch). Every annotation you write is tagged via mcp; an agent write on an example in test or holdout is refused (example_invalid, agent_write_on_held_out); a refusal lists every reason in details and writes nothing. People confirm what becomes truth: do not treat your own labels as gold without a person. review_request (id, queue, raters, blind) answers one console link per rater; blind follows the profile. adjudicate (id, example, optionally pick = judgment ids, read with example detail=full) runs the dataset's rule now, or settles the items with an owner pick. Writes send an idempotency key (yours in idempotency_key, or one the tool makes) and echo it; the same key again changes nothing. upload, import, propose, verdict, release_create and rights_draft wait for server routes. ${NOT_AVAILABLE_NOTE} Widening rights is for an admin in the console; a prohibition (do not train) will apply at once. Delete with lbb_examples_delete.`;

const DELETE_DESCRIPTION = (approval: string) =>
  `Delete an examples dataset by id (target dataset). The dataset leaves the list; its facts stay in the graph's history until the graph is deleted. The server reads the dataset first, so the question names it and its example count. target release waits for the release routes; a release that a model or an experiment names will answer 409 release_in_use with their names. ${approval}`;

const exampleWriteSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(200)
      .describe(
        "The example's key, 1 to 200 characters. The id (ex_…) comes from it, so the same key is the same example.",
      ),
    name: z.string().optional(),
    status: z
      .enum(["todo", "in_progress", "done", "skipped"])
      .describe("Where labelling stands."),
    split: z.enum(["train", "val", "test", "holdout"]).optional(),
    independence: z
      .string()
      .optional()
      .describe("Examples of one independence group are never split apart."),
    group: z.string().optional().describe("A report group."),
    properties: jsonObjectSchema
      .optional()
      .describe(
        "Properties of the example itself, typed values (at most 16) of the profile's properties declared on the example, such as a group key of a measurement.",
      ),
    labelled_for: z
      .array(z.string())
      .optional()
      .describe("The labels a person checked on this example."),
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
                "[A-Za-z0-9_-]{1,40}, unique in the example; absent: the server mints one. A kept id keeps its facts.",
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
                "By kind: label {label}, calibration {per_px, unit}, exemplar {label}, value {property, value, unit?, accept?}, preference {a, b, outcome: a|b|tie|abstain, margin?}, abstain.",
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
        "The rev you read (example). Another current rev is 409 example_rev_mismatch.",
      ),
  })
  .passthrough();

export function registerExamplesTools(
  host: ToolHost,
  client: LbbClient,
  options: LbbServerOptions = {},
): void {
  host.register(
    "lbb_examples",
    {
      description: READ_DESCRIPTION,
      inputSchema: {
        action: z.enum(READ_ACTIONS),
        id: z
          .string()
          .optional()
          .describe(
            "dataset, examples, example, queue, profile: the dataset's id (ds_…) or exact name.",
          ),
        example: z
          .string()
          .optional()
          .describe("example: the example's key or id (ex_…)."),
        queue: z
          .enum(QUEUES)
          .optional()
          .describe(
            "examples, queue: todo, disagree (judgments with no majority), proposals, uncertain or audit (a sample of done examples).",
          ),
        status: z
          .enum(["todo", "in_progress", "done", "skipped"])
          .optional()
          .describe("examples: keep this status."),
        split: z
          .enum(["train", "val", "test", "holdout", "unassigned"])
          .optional()
          .describe(
            "examples: keep this split (the one set on the live example).",
          ),
        label: z
          .string()
          .optional()
          .describe(
            "examples: keep examples with a gold annotation of this label.",
          ),
        resolved: z
          .boolean()
          .optional()
          .describe(
            "examples with queue disagree: true lists the examples an owner settled.",
          ),
        release: z
          .string()
          .optional()
          .describe("release, examples: a release id (not available yet)."),
        as_of_commit_seq: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("example: read the example as this graph commit left it."),
        render: z
          .boolean()
          .optional()
          .describe(
            "example: the image with its annotations drawn (not available yet).",
          ),
        history: z
          .boolean()
          .optional()
          .describe(
            "example: the commits that changed the example, newest first, at most 20 a page.",
          ),
        rev: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("profile: the profile revision (the current one)."),
        rights_action: z
          .enum(RIGHTS_ACTIONS)
          .optional()
          .describe(
            "policy_check: the use to check. Not named action: the tool has one.",
          ),
        processor: z
          .string()
          .optional()
          .describe("policy_check: the processor."),
        purpose: z.string().optional().describe("policy_check: the purpose."),
        query: z
          .string()
          .optional()
          .describe("find: words in the name of a source."),
        measurement: z
          .string()
          .optional()
          .describe(
            "measurements: a measurement id of the profile (not available yet).",
          ),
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
          .describe("A list: the next_cursor of the page before."),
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
    "lbb_examples_manage",
    {
      description: MANAGE_DESCRIPTION,
      inputSchema: {
        action: z.enum(MANAGE_ACTIONS),
        id: z
          .string()
          .optional()
          .describe(
            "profile_update, upload, import, examples_save, propose, review_request, adjudicate, release_create, rights_draft: the dataset's id (ds_…) or exact name.",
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
        examples: z
          .array(exampleWriteSchema)
          .min(1)
          .max(EXAMPLES_PER_SAVE)
          .optional()
          .describe(
            `examples_save: 1 to ${EXAMPLES_PER_SAVE} examples, each with its whole state.`,
          ),
        example: z
          .string()
          .optional()
          .describe("adjudicate: the example's key or id (ex_…)."),
        pick: z
          .array(z.string())
          .optional()
          .describe(
            "adjudicate: judgment ids (example detail=full); the copy of each becomes gold by an owner pick. Absent: the dataset's rule runs.",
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
        source: z
          .string()
          .optional()
          .describe(
            "import: files, archive, dataset, coco, jsonl, query, workflow_runs or reviews (not available yet).",
          ),
        mapping: jsonObjectSchema
          .optional()
          .describe(
            "import: {key, slots, labels, group?, independence?, as?} (not available yet).",
          ),
        dry_run: z
          .boolean()
          .optional()
          .describe("import, release_create: count first (not available yet)."),
        bytes: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("upload: the size."),
        sha256: z
          .string()
          .optional()
          .describe("upload: the SHA-256 of the file."),
        media: z.string().optional().describe("upload: the media type."),
        batch: z.boolean().optional().describe("upload: an archive URL."),
        split_rule: jsonObjectSchema
          .optional()
          .describe("release_create: the split rule (not available yet)."),
        grant: z
          .unknown()
          .optional()
          .describe("rights_draft (not available yet)."),
        prohibit: z
          .unknown()
          .optional()
          .describe("rights_draft (not available yet)."),
        evidence: z
          .string()
          .optional()
          .describe("rights_draft (not available yet)."),
        experiment: z
          .string()
          .optional()
          .describe("verdict (not available yet)."),
        arm: z.string().optional().describe("verdict (not available yet)."),
        prediction: z
          .string()
          .optional()
          .describe("verdict (not available yet)."),
        value: z.unknown().optional().describe("verdict (not available yet)."),
        fix: z.unknown().optional().describe("verdict (not available yet)."),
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
    "lbb_examples_delete",
    {
      description: DELETE_DESCRIPTION(host.approvalText),
      inputSchema: {
        target: z
          .enum(["dataset", "release"])
          .describe(
            "What to delete: a dataset, or (not available yet) a release.",
          ),
        id: z.string().describe("The dataset's id (ds_…) or exact name."),
        detail: detailSchema,
        ...graphScope,
      },
      annotations: DESTRUCTIVE,
    },
    async ({ target, id, detail, graph }, extra) => {
      const scoper = scoped(client, graph);
      if (target === "release") {
        const entry = WAITING.release_delete;
        return examplesError(
          new NotAvailable(
            "deleting a release",
            entry?.arrives ?? "a later server version",
            entry?.needs ?? "the release routes",
          ),
        );
      }
      let datasetId: string;
      try {
        datasetId = await resolveDataset(scoper, id);
      } catch (error) {
        return examplesError(await enrichError(client, error));
      }
      // The question names the dataset, so the tool reads it first. A failed read (a server
      // with the examples setting off, a dataset that is gone) answers in the examples error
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
          return `Delete the examples dataset "${oneLine(dataset.name)}" (${oneLine(datasetId)}) of ${graphLabel(client, graph)} with its ${total} example${total === 1 ? "" : "s"}? It leaves the list. Its facts stay in the graph's history until the graph is deleted.`;
        },
      });
      if (unreadable !== undefined) return examplesError(unreadable);
      if (refused) return refused;
      return respond(client, async () => {
        const deleted = await scoper.evals.datasets.delete(datasetId);
        return {
          summary: `Deleted the examples dataset ${datasetId}.`,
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
