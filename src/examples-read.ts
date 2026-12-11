// The read actions of `lbb_examples` (design 9.2), bound to the examples routes
// through the same client the other tools use. Every action answers an `Answer`
// (`{summary, data, counts, truncated, next, console}`) or throws: a failure is
// the server's error with its reasons, or a tool error (`not_available`,
// `invalid_request`).
//
// An action whose server route does not exist yet answers `not_available` and
// names where it comes: `releases`, `release` and `policy_check` wait for the
// releases and rights leg. Actions of a later version (estimates, models, experiments,
// lineage, export) are not in this tool yet.
import {
  LbbError,
  type EvalAnyDatasetList,
  type EvalExampleRead,
  type EvalExampleSplit,
  type EvalExampleStatus,
  type EvalExamplesDataset,
  type LbbClient,
} from "@littlebigbrain/client";
import {
  type Answer,
  BadArgument,
  type ConsoleScope,
  NotAvailable,
  call,
  consoleLinks,
  decodeCursor,
  encodeCursor,
  normalizeDetail,
  pageSize,
  type Detail,
} from "./examples-answer.js";
import {
  agreementView,
  countsView,
  datasetRow,
  exampleData,
  exampleRow,
  labelRows,
  profileOf,
  profileSummary,
  queuesView,
  ratersView,
} from "./examples-views.js";

/** The read actions, in the order the tool lists them. */
export const READ_ACTIONS = [
  "guide",
  "find",
  "datasets",
  "dataset",
  "examples",
  "example",
  "queue",
  "profile",
  "releases",
  "release",
  "policy_check",
  "measurements",
] as const;
export type ReadAction = (typeof READ_ACTIONS)[number];

/** The queues of the label page (design 9.2, M9). */
export const QUEUES = [
  "todo",
  "disagree",
  "proposals",
  "uncertain",
  "audit",
] as const;
export const RIGHTS_ACTIONS = [
  "label",
  "evaluate",
  "train",
  "send_to_processor",
  "distribute",
  "distribute_weights",
] as const;

/**
 * What does not answer yet, by action: where it comes and the server route it waits
 * for. The tool lists these in `guide`, and an action that needs one answers
 * `not_available` with the same words.
 */
export const WAITING: Readonly<
  Record<string, { arrives: string; needs: string; instead?: string }>
> = {
  releases: {
    arrives: "a later server version (releases and rights)",
    needs: "the release routes",
  },
  release: {
    arrives: "a later server version (releases and rights)",
    needs: "the release routes",
  },
  policy_check: {
    arrives: "a later server version (releases and rights)",
    needs: "the rights check route",
    instead:
      "Data may be used for training unless the dataset, a File or the environment is marked do not train.",
  },
  measurements: {
    arrives: "a later server version (measurements)",
    needs: "the measurements route",
  },
  upload: {
    arrives: "a later server version (upload and import)",
    needs: "the upload URL route",
    instead:
      "A file goes to the graph with the SDK (client.files.upload) or POST /v1/files; examples_save then names it by its sha256.",
  },
  import: {
    arrives: "a later server version (upload and import)",
    needs: "the import route",
    instead:
      "examples_save takes up to 50 examples in one call; save larger sets in batches.",
  },
  propose: {
    arrives: "a later server version (experiments)",
    needs: "the proposals route",
  },
  verdict: {
    arrives: "a later server version (experiments)",
    needs: "the verdicts route",
  },
  release_create: {
    arrives: "a later server version (releases and rights)",
    needs: "the release routes",
  },
  rights_draft: {
    arrives: "a later server version (releases and rights)",
    needs: "the rights routes",
  },
  release_delete: {
    arrives: "a later server version (releases and rights)",
    needs: "the release routes",
  },
};

/** The `not_available` error of an action that waits for a route. */
export function waiting(action: string, label = action): NotAvailable {
  const entry = WAITING[action];
  if (!entry) throw new Error(`no waiting entry for ${action}`);
  return new NotAvailable(label, entry.arrives, entry.needs, entry.instead);
}

export interface ReadArgs {
  action: ReadAction;
  id?: string;
  example?: string;
  queue?: (typeof QUEUES)[number];
  status?: EvalExampleStatus;
  split?: EvalExampleSplit | "unassigned";
  label?: string;
  resolved?: boolean;
  release?: string;
  as_of_commit_seq?: number;
  render?: boolean;
  history?: boolean;
  rev?: number;
  rights_action?: string;
  processor?: string;
  purpose?: string;
  query?: string;
  measurement?: string;
  media?: string;
  kinds?: string[];
  cursor?: string;
  limit?: number;
  detail?: string;
  graph?: string;
}

export interface ReadContext {
  /** The client scoped to the call's graph. */
  target: LbbClient;
  args: ReadArgs;
  detail: Detail;
  scope: ConsoleScope;
}

const NOT_EXAMPLES = (id: string, kind: string) =>
  `${id} is a dataset of kind ${JSON.stringify(kind)}, not examples. The examples actions read datasets of kind examples; lbb_evals reads the others.`;

/** The id of a dataset from its id or its exact name, looked up page by page (at most 400 datasets). */
export async function resolveDataset(
  target: LbbClient,
  value: string | undefined,
  param = "id",
): Promise<string> {
  if (!value)
    throw new BadArgument(
      `${param} is required: the dataset's id (ds_…) or its name`,
      param,
    );
  if (/^ds_/.test(value)) return value;
  let cursor: string | undefined;
  for (let pages = 0; pages < 8; pages += 1) {
    const page = (await target.evals.datasets.list({
      limit: 50,
      cursor,
    })) as EvalAnyDatasetList;
    const hit = page.data.find((dataset) => dataset.name === value);
    if (hit) return hit.id;
    if (!page.has_more || !page.next_cursor) break;
    cursor = page.next_cursor;
  }
  throw new BadArgument(
    `no dataset is named ${JSON.stringify(value)}; datasets lists them. While the server's examples setting is off, a list leaves out every examples dataset and its ds_ id answers 409 examples_not_enabled`,
    param,
  );
}

/** A dataset of kind examples, with its profile and counts. */
export async function readExamplesDataset(
  target: LbbClient,
  id: string,
): Promise<EvalExamplesDataset> {
  const dataset = (await target.evals.datasets.get(id, {
    limit: 1,
  })) as EvalExamplesDataset;
  const kind: string = dataset.kind;
  if (kind !== "examples") throw new BadArgument(NOT_EXAMPLES(id, kind), "id");
  return dataset;
}

function filtersOf(args: ReadArgs) {
  return {
    id: args.id,
    status: args.status,
    split: args.split,
    label: args.label,
    queue: args.queue,
    resolved: args.resolved,
  };
}

/** The graph argument of a next call, kept when the call named one. */
function keep(args: ReadArgs, detail: Detail): Record<string, unknown> {
  return {
    ...(args.graph ? { graph: args.graph } : {}),
    ...(detail === "compact" ? {} : { detail }),
  };
}

// ---- guide ----------------------------------------------------------------------

const LOOP = [
  "1 Find data: find {media?}. Each source has a rights hint and the import call (import comes later).",
  "2 Bring it in: examples_save takes up to 50 examples a call. upload and import come later.",
  "3 Make the dataset: lbb_examples_manage datasets_create {name, template or profile, origin}.",
  "4 Label: people label in the console (review_request answers a link per rater). propose comes later.",
  "5 Check progress: dataset, queue {queue}, examples {queue}, example {example}.",
  "6 Disagreements: examples {queue: disagree}, then lbb_examples_manage adjudicate {pick}.",
  "7 Freeze and measure: releases, release_create {dry_run: true}, measurements. These come later.",
  "8 Rights: data may be used for training unless marked do not train. policy_check and rights_draft come later.",
  "9 Train and compare: train_estimate and experiments come in a later server version.",
  "10 Activate and explain: model choice and lineage come in a later server version.",
];

async function guide(ctx: ReadContext): Promise<Answer> {
  const { target } = ctx;
  const page = (await target.evals.datasets.list({
    limit: 50,
  })) as EvalAnyDatasetList;
  const mine = page.data.filter((dataset) => dataset.kind === "examples");
  const first = mine[0];
  return {
    summary: `The examples loop in ten steps. ${mine.length}${page.has_more ? "+" : ""} examples dataset${mine.length === 1 ? "" : "s"} here. Next: ${first ? `read ${first.name}` : "make a dataset"}.`,
    data: {
      loop: LOOP,
      state: {
        examples_datasets: mine.map((dataset) => ({
          id: dataset.id,
          name: dataset.name,
        })),
        more_datasets: page.has_more,
      },
      available: READ_ACTIONS.filter((action) => !(action in WAITING)),
      not_available: Object.keys(WAITING),
    },
    next: first
      ? call("dataset", { id: first.id, ...keep(ctx.args, ctx.detail) })
      : call("find", keep(ctx.args, ctx.detail)),
  };
}

// ---- find -----------------------------------------------------------------------

/** Files a `find` reads: pages of 1,000, at most 3. */
const FIND_FILE_PAGES = 3;

async function find(ctx: ReadContext): Promise<Answer> {
  const { target, args } = ctx;
  const kinds = args.kinds?.length ? args.kinds : ["files", "dataset"];
  const sources: Record<string, unknown>[] = [];
  let scanned = 0;
  let more = false;
  if (kinds.includes("files")) {
    const byType = new Map<
      string,
      {
        count: number;
        bytes: number;
        sample: { name: string; sha256: string }[];
      }
    >();
    let after: string | undefined;
    for (let pages = 0; pages < FIND_FILE_PAGES; pages += 1) {
      const page = await target.files.list({
        limit: 1000,
        after,
        ...(args.query ? { name: args.query } : {}),
      });
      for (const file of page.files) {
        scanned += 1;
        const type = file.content_type;
        if (args.media && !type.startsWith(args.media)) continue;
        const entry = byType.get(type) ?? { count: 0, bytes: 0, sample: [] };
        entry.count += 1;
        entry.bytes += file.bytes;
        if (entry.sample.length < 3)
          entry.sample.push({ name: file.name, sha256: file.sha256 });
        byType.set(type, entry);
      }
      after = page.next ?? undefined;
      if (!after) break;
      more = true;
    }
    more = more && after !== undefined;
    for (const [media, entry] of [...byType.entries()].sort(
      (a, b) => b[1].count - a[1].count,
    )) {
      sources.push({
        kind: "files",
        media,
        count: entry.count,
        bytes: entry.bytes,
        sample: entry.sample,
        rights_hint:
          "Files are trainable unless marked do not train; their parents count (design 4.13).",
        import: call("import", {
          id: "<dataset>",
          source: "files",
          dry_run: true,
        }),
        import_available: false,
      });
    }
  }
  if (kinds.includes("dataset")) {
    const page = (await target.evals.datasets.list({
      limit: 50,
    })) as EvalAnyDatasetList;
    for (const dataset of page.data) {
      const kind: string = dataset.kind;
      if (kind === "examples") continue;
      if (
        args.query &&
        !dataset.name.toLowerCase().includes(args.query.toLowerCase())
      )
        continue;
      sources.push({
        kind: "dataset",
        dataset_kind: kind,
        id: dataset.id,
        name: dataset.name,
        items: dataset.item_count,
        rights_hint: "Copied data keeps its origin and its marks.",
        import: call("import", {
          id: "<dataset>",
          source: "dataset",
          dry_run: true,
        }),
        import_available: false,
      });
    }
  }
  return {
    summary: `${sources.length} candidate source${sources.length === 1 ? "" : "s"}${args.media ? ` for ${args.media}` : ""}; ${scanned} files read${more ? " (more exist: narrow with query or media)" : ""}.`,
    data: {
      sources: ctx.detail === "compact" ? sources.slice(0, 5) : sources,
      scanned_files: scanned,
      ...(more ? { more_files: true } : {}),
      not_searched: ["workflow_runs", "reviews", "catalog"],
    },
    counts: { sources: sources.length },
    ...(ctx.detail === "compact" && sources.length > 5
      ? { next: call("find", { ...args, detail: "standard" }) }
      : {}),
  };
}

// ---- datasets and one dataset ---------------------------------------------------

async function datasets(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  const links = consoleLinks(ctx.scope);
  const page = (await target.evals.datasets.list({
    limit: pageSize(detail, args.limit),
    cursor: args.cursor,
  })) as EvalAnyDatasetList;
  const rows = [];
  let unread = 0;
  for (const dataset of page.data) {
    const kind: string = dataset.kind;
    let counts;
    if (kind === "examples") {
      try {
        counts = (
          (await target.evals.datasets.get(dataset.id, { limit: 1 })) as
            EvalExamplesDataset | undefined
        )?.counts;
      } catch (error) {
        // A node of a mixed fleet whose setting is off lists nothing of this kind, but a list
        // served by a node that has it on can reach one that has it off: the row has no counts.
        if (!(
          error instanceof LbbError && error.code === "examples_not_enabled"
        ))
          throw error;
        unread += 1;
      }
    }
    rows.push(datasetRow(dataset, counts, links.dataset(dataset.id)));
  }
  const mine = rows.filter((row) => row.kind === "examples").length;
  return {
    summary: `${rows.length} dataset${rows.length === 1 ? "" : "s"} on this page: ${mine} examples, ${rows.length - mine} read only${page.has_more ? "; more follow" : ""}.${unread > 0 ? ` The counts of ${unread} examples dataset${unread === 1 ? " are" : "s are"} not shown: the node that answered has the examples setting off (409 examples_not_enabled); ask again.` : ""}`,
    data: {
      datasets: rows,
      has_more: page.has_more,
      ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
    },
    counts: { returned: rows.length, examples: mine },
    ...(page.has_more && page.next_cursor
      ? {
          next: call("datasets", {
            cursor: page.next_cursor,
            limit: args.limit,
            ...keep(args, detail),
          }),
        }
      : {}),
    console: links.datasets(),
  };
}

async function dataset(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  const id = await resolveDataset(target, args.id);
  const ds = await readExamplesDataset(target, id);
  const report = await target.evals.datasets.report(id);
  const profile = profileOf(ds);
  const raters = ratersView(profile);
  const counts = countsView(report.counts ?? ds.counts);
  const done = counts?.status.done ?? 0;
  const disagree = report.queues.disagree;
  const links = consoleLinks(ctx.scope);
  return {
    summary: `${ds.name}: ${counts?.total ?? 0} examples (${done} done), ${report.labels.length} label${report.labels.length === 1 ? "" : "s"}, ${(profile.tasks ?? []).length} task${(profile.tasks ?? []).length === 1 ? "" : "s"}, ${raters.count} rater${raters.count === 1 ? "" : "s"}${raters.blind ? " blind" : ""}${disagree > 0 ? `; ${disagree} in disagree` : ""}.`,
    data: {
      id: ds.id,
      name: ds.name,
      kind: "examples",
      origin: ds.origin?.kind,
      profile: profileSummary(profile, report.profile_rev, detail),
      labels: labelRows(report.labels, detail),
      raters,
      examples: counts,
      queues: queuesView(report.queues),
      agreement: agreementView(report.agreement, detail),
      rights: {
        origin: ds.origin?.kind,
        trainable: "unless marked do not train",
        marks: "not readable yet",
      },
      not_available: ["releases", "rights marks"],
    },
    counts: {
      examples: counts?.total ?? 0,
      labels: report.labels.length,
    },
    next:
      disagree > 0
        ? call("examples", {
            id: ds.id,
            queue: "disagree",
            ...keep(args, detail),
          })
        : call("examples", { id: ds.id, queue: "todo", ...keep(args, detail) }),
    console: links.dataset(ds.id),
  };
}

// ---- examples, one example, the queues ------------------------------------------

async function examples(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (args.release) throw waiting("release", "examples with a release");
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  const page = await target.evals.examples.list(id, {
    status: args.status,
    split: args.split,
    label: args.label,
    queue: args.queue,
    resolved: args.resolved,
    limit: pageSize(detail, args.limit),
    cursor: args.cursor,
  });
  const rows = page.data.map(exampleRow);
  const first = rows[0];
  return {
    summary: `${rows.length} example${rows.length === 1 ? "" : "s"}${args.queue ? ` in queue ${args.queue}` : ""}${args.status ? ` with status ${args.status}` : ""}${page.has_more ? "; more follow" : ""}.${args.split ? " The split is the one set on the live example; a release's split comes with the releases." : ""}`,
    data: {
      dataset: id,
      ...(args.queue ? { queue: args.queue } : {}),
      ...(args.resolved !== undefined ? { resolved: args.resolved } : {}),
      ...(args.split ? { split_from: "live" } : {}),
      examples: rows,
      has_more: page.has_more,
      ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
    },
    counts: { returned: rows.length },
    next:
      page.has_more && page.next_cursor
        ? call("examples", {
            ...filtersOf(args),
            cursor: page.next_cursor,
            limit: args.limit,
            ...keep(args, detail),
          })
        : first
          ? call("example", { id, example: first.key, ...keep(args, detail) })
          : undefined,
    console: links.label(id, args.queue, first?.key),
  };
}

async function example(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.example)
    throw new BadArgument(
      "example is required: the example's key or its id (ex_…)",
      "example",
    );
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  if (args.history) {
    const history = await target.evals.examples.history(id, args.example, {
      limit: pageSize(detail, args.limit, {
        compact: 5,
        standard: 20,
        full: 20,
      }),
      cursor: args.cursor,
    });
    return {
      summary: `${history.commits.length} commit${history.commits.length === 1 ? "" : "s"} changed ${args.example}, newest first${history.has_more ? "; more follow" : ""}.`,
      data: {
        dataset: id,
        id: history.id,
        commits: history.commits.map((commit) => ({
          seq: commit.seq,
          at: commit.at,
          added: commit.added,
          removed: commit.removed,
        })),
        has_more: history.has_more,
        ...(history.next_cursor ? { next_cursor: history.next_cursor } : {}),
      },
      counts: { returned: history.commits.length },
      next:
        history.has_more && history.next_cursor
          ? call("example", {
              id,
              example: args.example,
              history: true,
              cursor: history.next_cursor,
              ...keep(args, detail),
            })
          : undefined,
      console: links.label(id, undefined, args.example),
    };
  }
  const read: EvalExampleRead = await target.evals.examples.get(
    id,
    args.example,
    { asOfCommitSeq: args.as_of_commit_seq },
  );
  const filters = { id, example: args.example };
  const offset =
    detail === "compact" ? 0 : decodeCursor("example", filters, args.cursor);
  const view = exampleData(read, detail, {
    offset,
    size: pageSize(detail, args.limit),
  });
  const cut = view.more > 0;
  return {
    summary: `${read.example.key}: ${read.example.status}, ${view.total} annotation${view.total === 1 ? "" : "s"}${(read.example.judgments ?? []).length > 0 ? `, ${(read.example.judgments ?? []).length} judgments` : ""}; rev ${read.rev}.`,
    data: {
      ...view.data,
      ...(args.render
        ? {
            render: {
              available: false,
              reason:
                "The server does not draw an example yet. The slots and annotations above are the data; the console shows them drawn.",
            },
          }
        : {}),
      ...(detail !== "compact"
        ? {
            not_available: [
              "model_sees (the predictor row comes with training)",
            ],
          }
        : {}),
    },
    counts: {
      annotations: view.total,
      ...(detail === "compact" ? {} : { shown: view.shown }),
    },
    ...(cut ? { truncated: true as const } : {}),
    next: cut
      ? call("example", {
          ...filters,
          cursor: encodeCursor("example", filters, view.shown),
          limit: args.limit,
          ...keep(args, detail),
        })
      : detail === "compact" && view.total > 0
        ? call("example", { ...filters, detail: "standard" })
        : undefined,
    console: links.label(id, undefined, read.example.key),
  };
}

async function queue(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.queue)
    throw new BadArgument(`queue is required: ${QUEUES.join(", ")}`, "queue");
  const id = await resolveDataset(target, args.id);
  const ds = await readExamplesDataset(target, id);
  const report = await target.evals.datasets.report(id);
  const raters = ratersView(profileOf(ds));
  const page = await target.evals.examples.list(id, {
    queue: args.queue,
    resolved: args.resolved,
    limit: pageSize(detail, args.limit),
  });
  const links = consoleLinks(ctx.scope);
  const count = report.queues[args.queue];
  return {
    summary: `Queue ${args.queue} of ${ds.name} holds ${count} example${count === 1 ? "" : "s"}.${raters.blind ? " The raters are blind: each sees only their own answers." : ""}`,
    data: {
      dataset: id,
      queue: args.queue,
      count,
      queues: queuesView(report.queues),
      examples: page.data.map(exampleRow),
      has_more: page.has_more,
      ...(raters.blind
        ? {
            blind: true,
            per_rater:
              "not available: the server does not count a queue per rater yet",
          }
        : {}),
    },
    counts: { queue: count },
    next: page.data[0]
      ? call("example", {
          id,
          example: page.data[0].key,
          ...keep(args, detail),
        })
      : undefined,
    console: links.label(id, args.queue),
  };
}

async function profile(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  const id = await resolveDataset(target, args.id);
  const ds = await readExamplesDataset(target, id);
  const report = await target.evals.datasets.report(id);
  const rev = report.profile_rev;
  if (args.rev !== undefined && args.rev !== rev)
    throw new NotAvailable(
      `profile revision ${args.rev}`,
      "a later leg",
      "a route that reads an earlier revision",
      `The current revision is ${rev}.`,
    );
  const links = consoleLinks(ctx.scope);
  const json = profileOf(ds);
  return {
    summary: `Profile revision ${rev} of ${ds.name}: ${report.labels.length} labels, ${(json.tasks ?? []).length} tasks.`,
    data: {
      id,
      rev,
      profile: profileSummary(json, rev, detail),
      labels: labelRows(report.labels, detail),
      raters: ratersView(json),
      ...(detail === "full"
        ? {
            json,
            shacl: {
              available: false,
              reason:
                "No route serves the compiled shapes yet. They are never sent inline: a four-label profile compiles to about 42,000 characters.",
            },
          }
        : {}),
    },
    counts: { labels: report.labels.length },
    next:
      detail === "full"
        ? undefined
        : call("profile", {
            id,
            ...(args.graph ? { graph: args.graph } : {}),
            detail: "full",
          }),
    console: links.dataset(id),
  };
}

/** Run one read action. */
export async function readAction(
  client: LbbClient,
  args: ReadArgs,
  scope: ConsoleScope,
): Promise<Answer> {
  const ctx: ReadContext = {
    target: client,
    args,
    detail: normalizeDetail(args.detail),
    scope,
  };
  switch (args.action) {
    case "guide":
      return guide(ctx);
    case "find":
      return find(ctx);
    case "datasets":
      return datasets(ctx);
    case "dataset":
      return dataset(ctx);
    case "examples":
      return examples(ctx);
    case "example":
      return example(ctx);
    case "queue":
      return queue(ctx);
    case "profile":
      return profile(ctx);
    case "releases":
    case "release":
    case "measurements":
      throw waiting(args.action);
    case "policy_check": {
      if (
        args.rights_action &&
        !(RIGHTS_ACTIONS as readonly string[]).includes(args.rights_action)
      )
        throw new BadArgument(
          `rights_action ${JSON.stringify(args.rights_action)} is not one of ${RIGHTS_ACTIONS.join(", ")}`,
          "rights_action",
        );
      throw waiting("policy_check");
    }
  }
}
