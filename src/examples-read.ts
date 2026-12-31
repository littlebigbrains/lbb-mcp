// The read actions of `lbb_datasets` (design 9.2), bound to the examples routes
// through the same client the other tools use. Every action answers an `Answer`
// (`{summary, data, counts, truncated, next, console}`) or throws: a failure is
// the server's error with its reasons, or a tool error (`invalid_request`).
//
// Only actions with a server route are in the tool. Actions of a later version
// (estimates, models, experiments, lineage) are added when their routes exist.
// `measurements` and `export` (format `measurements_csv`) read
// `GET /v1/evals/measurements`, behind the server capability
// `evals_measurements_v1` (the SDK checks it, so a 404 is never read as no data);
// they read the live dataset only. The dataset version and rights reads are in
// `examples-versions.ts`.
import {
  LbbError,
  type EvalAnyDatasetList,
  type EvalExampleRead,
  type EvalExampleSplit,
  type EvalExampleStatus,
  type EvalExamplesDataset,
  type EvalMeasurements,
  type EvalMeasurementsAccount,
  type LbbClient,
} from "@littlebigbrain/client";
import {
  type Answer,
  BadArgument,
  type ConsoleScope,
  call,
  consoleLinks,
  decodeCursor,
  encodeCursor,
  normalizeDetail,
  pageSize,
  type Detail,
} from "./examples-answer.js";
import type { WriteBinding } from "./examples-confirm.js";
import { classificationReport } from "./examples-diagnostics.js";
import { routeComparisonEstimateAction } from "./examples-route-comparison.js";
import {
  policyCheckAction,
  versionAction,
  versionsAction,
  type VersionReadArgs,
} from "./examples-versions.js";
import {
  agreementView,
  countsView,
  datasetRow,
  itemData,
  itemRow,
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
  "items",
  "item",
  "queue",
  "profile",
  "measurements",
  "export",
  "versions",
  "version",
  "policy_check",
  "classification_report",
  "route_comparison_estimate",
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

export interface ReadArgs extends VersionReadArgs {
  action: ReadAction;
  root_digest?: string;
  graph_epoch?: string;
  model?: string;
  task?: string;
  baseline_sha256?: string;
  candidate_sha256?: string;
  id?: string;
  item?: string;
  queue?: (typeof QUEUES)[number];
  status?: EvalExampleStatus;
  split?: EvalExampleSplit | "unassigned";
  label?: string;
  resolved?: boolean;
  as_of_commit_seq?: number;
  measurement?: string;
  format?: "measurements_csv";
  history?: boolean;
  rev?: number;
  query?: string;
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

const NOT_LABELLED_ITEMS = (id: string, kind: string) =>
  `${id} is a dataset of kind ${JSON.stringify(kind)}, not a dataset of labelled items. These actions read datasets of labelled items (items under a task profile); lbb_evals reads the others.`;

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
    `no dataset is named ${JSON.stringify(value)}; datasets lists them. While the server's examples setting is off, a list leaves out every dataset of labelled items and its ds_ id answers 409 examples_not_enabled`,
    param,
  );
}

/** A dataset of labelled items (kind `examples`), with its profile and counts. */
export async function readExamplesDataset(
  target: LbbClient,
  id: string,
): Promise<EvalExamplesDataset> {
  const dataset = (await target.evals.datasets.get(id, {
    limit: 1,
  })) as EvalExamplesDataset;
  const kind: string = dataset.kind;
  if (kind !== "examples")
    throw new BadArgument(NOT_LABELLED_ITEMS(id, kind), "id");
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
  "1 Find data: find {media?}. Each source has a rights hint.",
  "2 Bring it in: upload then import (preview first), or items_save for up to 50 items a call.",
  "3 Make the dataset: lbb_datasets_manage datasets_create {name, template or profile, origin}.",
  "4 Label: people label in the console (review_request answers a link per rater).",
  "5 Check progress: dataset, queue {queue}, items {queue}, item {item}. Freeze with version_create (preview first), read with versions and version, check rights with policy_check.",
  "6 Disagreements: items {queue: disagree}, then lbb_datasets_manage adjudicate {pick}.",
];

async function guide(ctx: ReadContext): Promise<Answer> {
  const { target } = ctx;
  const page = (await target.evals.datasets.list({
    limit: 50,
  })) as EvalAnyDatasetList;
  const mine = page.data.filter((dataset) => dataset.kind === "examples");
  const first = mine[0];
  return {
    summary: `The dataset loop in six steps. ${mine.length}${page.has_more ? "+" : ""} dataset${mine.length === 1 ? "" : "s"} of labelled items here. Next: ${first ? `read ${first.name}` : "make a dataset"}.`,
    data: {
      loop: LOOP,
      state: {
        datasets: mine.map((dataset) => ({
          id: dataset.id,
          name: dataset.name,
        })),
        more_datasets: page.has_more,
      },
    },
    next: first
      ? call("dataset", { id: first.id, ...keep(ctx.args, ctx.detail) })
      : call("find", keep(ctx.args, ctx.detail)),
  };
}

// ---- find -----------------------------------------------------------------------

/**
 * Files a `find` reads in one call: pages of 200, at most 3 (600 records). The store reads one
 * object for each File, so a page costs about as many reads as it has Files.
 */
const FIND_FILE_PAGE = 200;
const FIND_FILE_PAGES = 3;
/** A `find` starts no page once it has run this long (ms); the page in flight still ends. */
const FIND_FILE_BUDGET_MS = 15_000;

async function find(ctx: ReadContext): Promise<Answer> {
  const { target, args } = ctx;
  const kinds = args.kinds?.length ? args.kinds : ["files", "dataset"];
  // A cursor continues the Files of an earlier answer: the datasets were in that answer.
  if (args.cursor && !kinds.includes("files"))
    throw new BadArgument(
      "cursor continues a find over Files, and kinds has no files",
      "cursor",
    );
  const sources: Record<string, unknown>[] = [];
  let scanned = 0;
  let more = false;
  let after: string | undefined = args.cursor;
  if (kinds.includes("files")) {
    const byType = new Map<
      string,
      {
        count: number;
        bytes: number;
        sample: { name: string; sha256: string }[];
      }
    >();
    const started = Date.now();
    for (let pages = 0; pages < FIND_FILE_PAGES; pages += 1) {
      // The first page always runs, so a jump of the clock cannot make a call read nothing.
      if (pages > 0 && Date.now() - started >= FIND_FILE_BUDGET_MS) break;
      const page = await target.files.list({
        limit: FIND_FILE_PAGE,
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
      after = page.next || undefined;
      if (!after) break;
    }
    more = after !== undefined;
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
      });
    }
  }
  if (kinds.includes("dataset") && !args.cursor) {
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
      });
    }
  }
  return {
    summary: `${sources.length} candidate source${sources.length === 1 ? "" : "s"}${args.media ? ` for ${args.media}` : ""}; ${scanned} files read in this call${more ? ". More files follow: the counts are for the files of this call only; continue with find and the cursor data.next_cursor, and add the counts up" : ""}.`,
    data: {
      sources: ctx.detail === "compact" ? sources.slice(0, 5) : sources,
      scanned_files: scanned,
      ...(more ? { more_files: true, next_cursor: after } : {}),
      not_searched: ["workflow_runs", "reviews", "catalog"],
    },
    counts: { sources: sources.length },
    // A compact answer that cut sources is asked again at standard first (it keeps the cursor of
    // this call); the answer that cuts nothing then points at the files after these.
    ...(ctx.detail === "compact" && sources.length > 5
      ? { next: call("find", { ...args, detail: "standard" }) }
      : more
        ? { next: call("find", { ...args, cursor: after }) }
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
    summary: `${rows.length} dataset${rows.length === 1 ? "" : "s"} on this page: ${mine} of labelled items, ${rows.length - mine} read only${page.has_more ? "; more follow" : ""}.${unread > 0 ? ` The counts of ${unread} dataset${unread === 1 ? "" : "s"} of labelled items are not shown: the node that answered has the examples setting off (409 examples_not_enabled); ask again.` : ""}`,
    data: {
      datasets: rows,
      has_more: page.has_more,
      ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
    },
    counts: { returned: rows.length, labelled: mine },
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
    summary: `${ds.name}: ${counts?.total ?? 0} items (${done} done), ${report.labels.length} label${report.labels.length === 1 ? "" : "s"}, ${(profile.tasks ?? []).length} task${(profile.tasks ?? []).length === 1 ? "" : "s"}, ${raters.count} rater${raters.count === 1 ? "" : "s"}${raters.blind ? " blind" : ""}${disagree > 0 ? `; ${disagree} in disagree` : ""}.`,
    data: {
      id: ds.id,
      name: ds.name,
      kind: "examples",
      origin: ds.origin?.kind,
      profile: profileSummary(profile, report.profile_rev, detail),
      labels: labelRows(report.labels, detail),
      raters,
      ...((profile.measurements ?? []).length > 0
        ? {
            measurements: (profile.measurements ?? []).map((m) => ({
              id: m.id,
              quantity: m.quantity,
              ...(m.group_by?.length ? { group_by: m.group_by } : {}),
            })),
          }
        : {}),
      items: counts,
      queues: queuesView(report.queues),
      agreement: agreementView(report.agreement, detail),
      rights: {
        origin: ds.origin?.kind,
        trainable: "unless marked do not train",
        marks: "not readable yet",
      },
    },
    counts: {
      items: counts?.total ?? 0,
      labels: report.labels.length,
    },
    next:
      disagree > 0
        ? call("items", {
            id: ds.id,
            queue: "disagree",
            ...keep(args, detail),
          })
        : call("items", { id: ds.id, queue: "todo", ...keep(args, detail) }),
    console: links.dataset(ds.id),
  };
}

// ---- items, one item, the queues ------------------------------------------------

async function items(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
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
  const rows = page.data.map(itemRow);
  const first = rows[0];
  return {
    summary: `${rows.length} item${rows.length === 1 ? "" : "s"}${args.queue ? ` in queue ${args.queue}` : ""}${args.status ? ` with status ${args.status}` : ""}${page.has_more ? "; more follow" : ""}.${args.split ? " The split is the one set on the live item." : ""}`,
    data: {
      dataset: id,
      ...(args.queue ? { queue: args.queue } : {}),
      ...(args.resolved !== undefined ? { resolved: args.resolved } : {}),
      ...(args.split ? { split_from: "live" } : {}),
      items: rows,
      has_more: page.has_more,
      ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
    },
    counts: { returned: rows.length },
    next:
      page.has_more && page.next_cursor
        ? call("items", {
            ...filtersOf(args),
            cursor: page.next_cursor,
            limit: args.limit,
            ...keep(args, detail),
          })
        : first
          ? call("item", { id, item: first.key, ...keep(args, detail) })
          : undefined,
    console: links.label(id, args.queue, first?.key),
  };
}

async function item(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.item)
    throw new BadArgument(
      "item is required: the item's key or its id (ex_…)",
      "item",
    );
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  if (args.history) {
    const history = await target.evals.examples.history(id, args.item, {
      limit: pageSize(detail, args.limit, {
        compact: 5,
        standard: 20,
        full: 20,
      }),
      cursor: args.cursor,
    });
    return {
      summary: `${history.commits.length} commit${history.commits.length === 1 ? "" : "s"} changed ${args.item}, newest first${history.has_more ? "; more follow" : ""}.`,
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
          ? call("item", {
              id,
              item: args.item,
              history: true,
              cursor: history.next_cursor,
              ...keep(args, detail),
            })
          : undefined,
      console: links.label(id, undefined, args.item),
    };
  }
  const read: EvalExampleRead = await target.evals.examples.get(id, args.item, {
    asOfCommitSeq: args.as_of_commit_seq,
  });
  const filters = { id, item: args.item };
  const offset =
    detail === "compact" ? 0 : decodeCursor("item", filters, args.cursor);
  const view = itemData(read, detail, {
    offset,
    size: pageSize(detail, args.limit),
  });
  const cut = view.more > 0;
  return {
    summary: `${read.example.key}: ${read.example.status}, ${view.total} annotation${view.total === 1 ? "" : "s"}${(read.example.judgments ?? []).length > 0 ? `, ${(read.example.judgments ?? []).length} judgments` : ""}; rev ${read.rev}.`,
    data: {
      ...view.data,
    },
    counts: {
      annotations: view.total,
      ...(detail === "compact" ? {} : { shown: view.shown }),
    },
    ...(cut ? { truncated: true as const } : {}),
    next: cut
      ? call("item", {
          ...filters,
          cursor: encodeCursor("item", filters, view.shown),
          limit: args.limit,
          ...keep(args, detail),
        })
      : detail === "compact" && view.total > 0
        ? call("item", { ...filters, detail: "standard" })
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
    summary: `Queue ${args.queue} of ${ds.name} holds ${count} item${count === 1 ? "" : "s"}.${raters.blind ? " The raters are blind: each sees only their own answers." : ""}`,
    data: {
      dataset: id,
      queue: args.queue,
      count,
      queues: queuesView(report.queues),
      items: page.data.map(itemRow),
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
      ? call("item", {
          id,
          item: page.data[0].key,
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
    throw new BadArgument(
      `profile revision ${args.rev} cannot be read: only the current revision, ${rev}, is served`,
      "rev",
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

// ---- measurements and their export -------------------------------------------------

/** Groups a page of a measurement shows at each detail. */
const MEASUREMENT_PAGE = { compact: 15, standard: 100, full: 500 } as const;
/** Items of `left_out` a compact answer names. */
const LEFT_OUT_COMPACT = 3;
/** The most characters of a CSV one answer carries: more is not cut, it is not sent. */
const CSV_INLINE_JSON_CHARS = 60_000;

/** The account of a measurement read, in the words of the tool: items, not examples. */
function accountView(account: EvalMeasurementsAccount, detail: Detail) {
  const shown =
    detail === "compact"
      ? account.left_out.slice(0, LEFT_OUT_COMPACT)
      : account.left_out;
  return {
    items: account.examples,
    measured: account.measured,
    not_done: account.not_done,
    open_save: account.saving,
    invalid: account.invalid,
    uncalibrated_shapes: account.uncalibrated,
    uncalibrated_items: account.uncalibrated_examples,
    left_out: shown.map((left) => ({
      item: left.example,
      reason: left.reason,
    })),
    ...(shown.length < account.left_out.length
      ? { left_out_more: account.left_out.length - shown.length }
      : {}),
  };
}

/** What a measurement left out, in one sentence a person can read; empty when nothing. */
function leftOutText(account: EvalMeasurementsAccount): string {
  const parts: string[] = [];
  const plural = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? "" : "s"}`;
  if (account.uncalibrated > 0)
    parts.push(
      `${plural(account.uncalibrated, "gold shape")} in ${plural(account.uncalibrated_examples, "item")} ha${account.uncalibrated === 1 ? "s" : "ve"} no calibration and ${account.uncalibrated === 1 ? "is" : "are"} not in the sums`,
    );
  if (account.saving > 0)
    parts.push(`${plural(account.saving, "item")} with an open save`);
  if (account.invalid > 0)
    parts.push(
      `${plural(account.invalid, "item")} with a scale that cannot be applied or facts that cannot be read`,
    );
  return parts.join("; ");
}

function groupRows(groups: EvalMeasurements["groups"]) {
  return groups.map((group) => ({
    key: group.key,
    value: group.value,
    items: group.examples,
    annotations: group.annotations,
  }));
}

function notDoneTotal(account: EvalMeasurementsAccount): number {
  return Object.values(account.not_done).reduce((sum, n) => sum + n, 0);
}

async function measurements(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  const limit = pageSize(detail, args.limit, MEASUREMENT_PAGE);
  const page = await target.evals.examples.measurements(id, {
    measurement: args.measurement,
    limit,
    cursor: args.cursor,
  });
  const left = leftOutText(page.account);
  const notDone = notDoneTotal(page.account);
  const unit = page.unit ?? "items counted";
  return {
    summary: `${page.measurement} (${page.quantity}, ${unit}): ${page.groups.length} of ${page.total_groups} group${page.total_groups === 1 ? "" : "s"}. ${page.complete ? "Complete: every done item and gold shape is in." : `NOT complete: ${left}.`} ${notDone} item${notDone === 1 ? "" : "s"} not done ${notDone === 1 ? "is" : "are"} never measured. Read at commit ${page.commit_seq}.`,
    data: {
      dataset: id,
      measurement: page.measurement,
      quantity: page.quantity,
      group_by: page.group_by,
      ...(page.labels.length > 0 ? { labels: page.labels } : {}),
      ...(page.unit ? { unit: page.unit } : {}),
      scaled: page.scaled,
      complete: page.complete,
      commit_seq: page.commit_seq,
      account: accountView(page.account, detail),
      groups: groupRows(page.groups),
      has_more: page.has_more,
      ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
    },
    counts: { returned: page.groups.length, groups: page.total_groups },
    next:
      page.has_more && page.next_cursor
        ? call("measurements", {
            id,
            measurement: page.measurement,
            cursor: page.next_cursor,
            limit: args.limit,
            ...keep(args, detail),
          })
        : undefined,
    console: links.dataset(id),
  };
}

async function exportMeasurements(ctx: ReadContext): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (args.format !== "measurements_csv")
    throw new BadArgument(
      "format is required: measurements_csv, the only export",
      "format",
    );
  for (const name of ["cursor", "limit"] as const)
    if (args[name] !== undefined)
      throw new BadArgument(
        `an export holds every group: it takes no ${name}`,
        name,
      );
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  const exported = await target.evals.examples.measurementsCsv(id, {
    measurement: args.measurement,
  });
  const csv = exported.csv;
  const left = leftOutText(exported.account);
  const state = exported.complete
    ? "complete"
    : `NOT complete (${left}); the last column of every row says false`;
  const inline = JSON.stringify(csv).length <= CSV_INLINE_JSON_CHARS;
  const base = {
    dataset: id,
    measurement: exported.measurement,
    format: "measurements_csv",
    rows: exported.total_groups,
    characters: csv.length,
    ...(exported.unit ? { unit: exported.unit } : {}),
    complete: exported.complete,
    commit_seq: exported.commit_seq,
    account: accountView(exported.account, detail),
  };
  return {
    summary: inline
      ? `CSV of ${exported.measurement}: ${exported.total_groups} row${exported.total_groups === 1 ? "" : "s"}, ${state}. Every text cell is guarded against formula injection. Read at commit ${exported.commit_seq}.`
      : `The CSV of ${exported.measurement} has ${exported.total_groups} rows and ${csv.length} characters: too large for one answer, so it is not sent (a cut CSV would be a wrong one). Read the groups with measurements, page by page, or export it with the SDK or from the console. ${state}.`,
    data: inline ? { ...base, csv } : base,
    counts: { rows: exported.total_groups },
    next: inline
      ? undefined
      : call("measurements", {
          id,
          measurement: exported.measurement,
          ...keep(args, detail),
        }),
    console: links.dataset(id),
  };
}

/** Run one read action. */
export async function readAction(
  client: LbbClient,
  args: ReadArgs,
  scope: ConsoleScope,
  binding: WriteBinding,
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
    case "items":
      return items(ctx);
    case "item":
      return item(ctx);
    case "queue":
      return queue(ctx);
    case "profile":
      return profile(ctx);
    case "measurements":
      return measurements(ctx);
    case "export":
      return exportMeasurements(ctx);
    case "versions":
      return versionsAction(ctx);
    case "version":
      return versionAction(ctx);
    case "route_comparison_estimate":
      return routeComparisonEstimateAction({ ...ctx, binding });
    case "classification_report": {
      const {
        id,
        version,
        root_digest,
        graph_epoch,
        task,
        baseline_sha256,
        candidate_sha256,
      } = args;
      if (!id || !/^ds_[a-z0-9]+$/.test(id))
        throw new BadArgument("Use the exact dataset ID", "id");
      if (!version || !/^rel_[0-9a-f]{24}$/.test(version))
        throw new BadArgument("Use the exact version ID", "version");
      if (
        !root_digest ||
        !graph_epoch ||
        !task ||
        !baseline_sha256 ||
        !candidate_sha256
      )
        throw new BadArgument(
          "Pass root_digest, graph_epoch, task, baseline_sha256 and candidate_sha256.",
          "action",
        );
      const result = await classificationReport(client, {
        dataset: id,
        release: version,
        root_digest,
        graph_epoch,
        task,
        baseline_sha256,
        candidate_sha256,
      });
      if (
        result.attribution !== "unverified" ||
        result.promotion_eligible !== false ||
        result.dataset !== id ||
        result.release !== version ||
        result.root_digest !== root_digest ||
        result.graph_epoch !== graph_epoch ||
        result.task !== task ||
        result.split !== "test" ||
        result.baseline?.sha256 !== baseline_sha256 ||
        result.candidate?.sha256 !== candidate_sha256
      )
        throw new BadArgument(
          "The diagnostic does not match the requested comparison.",
          "version",
        );
      return {
        summary:
          "Submitted predictions only. Model attribution is unverified. Not eligible for promotion. Accuracy delta is candidate minus baseline." +
          (result.ci_low === null ? " Too few groups for an interval." : ""),
        data: { ...result },
        console: consoleLinks(scope).version(id, version),
      };
    }
    case "policy_check":
      return policyCheckAction(ctx);
  }
}
