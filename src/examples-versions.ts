// Dataset versions and rights in the dataset tools: the read actions `versions`, `version` and
// `policy_check` of `lbb_datasets`, and the write actions `version_create` and `rights_draft` of
// `lbb_datasets_manage`. They bind to the routes `/v1/evals/releases*` and `/v1/evals/rights*`
// (a dataset version is `rel_…` on the wire; the tool says `version`).
//
// What a dataset version holds is shown whole. Its rights decisions (`data.policy`), the items kept
// for tests only (`data.test_only`) and the items left out (`data.excluded`) are never cut, each with
// the node, policy, rule and sentence that decided. When one of them alone is more than an answer
// holds, the answer says so and names how to read it whole.
//
// The writes follow the preview and confirm rule of `examples-confirm.ts`. There is no action that
// signs a grant, and `rights_draft` makes marks that narrow (do not train) only: a grant widens the
// rights of data, so an admin makes it in the console.
//
// `version_create` makes the version that was previewed, or none. The preview answers the commit, the
// graph epoch and the profile revision it read, and the write repeats them as `expected_commit_seq`,
// `expected_graph_epoch` and `expected_profile_rev`; the server refuses the create when the dataset is at
// another commit (409 `release_head_moved`) or the graph was made again (409 `graph_epoch_changed`), before it
// binds a key, queues a job or writes. The confirm value names those three, the environment, the graph,
// the request and the idempotency key, so a yes for one preview is never a yes for another state. The write
// never previews a later state and creates it. A server that cannot pin (no capability
// `dataset_versions_pin_v1`) is refused up front, in the preview too.
import {
  type EvalDatasetVersion,
  type EvalDatasetVersionCreateRequest,
  type EvalDatasetVersionPin,
  type EvalDatasetVersionRoot,
  type EvalRightsAction,
  type EvalRightsCheck,
  type EvalRightsDraftRequest,
  type LbbClient,
  LbbError,
} from "@littlebigbrain/client";
import { graphLabel, oneLine } from "./approval.js";
import {
  type Answer,
  BadArgument,
  type ConsoleScope,
  type Detail,
  call,
  consoleLinks,
  decodeCursor,
  encodeCursor,
  pageSize,
} from "./examples-answer.js";
import {
  type WriteApproval,
  type WriteBinding,
  confirmValue,
  declined,
  isPreview,
  replayScope,
  requireConfirm,
  requireScope,
  scopeLabel,
} from "./examples-confirm.js";
import { resolveDataset } from "./examples-read.js";
import { ToolError } from "./tool-runtime.js";

/** The uses rights are checked for. */
export const RIGHTS_ACTIONS = [
  "label",
  "evaluate",
  "train",
  "send_to_processor",
  "distribute",
  "distribute_weights",
] as const;

/** A dataset version is `rel_` and 24 lower-case hex characters. */
const VERSION_ID = /^rel_[0-9a-f]{24}$/;

/** The most dataset versions the server lists in one answer. */
const VERSIONS_LIST_MAX = 200;

export interface VersionReadArgs {
  id?: string;
  item?: string;
  version?: string;
  rights_action?: EvalRightsAction;
  processor?: string;
  region?: string;
  purpose?: string;
  date?: string;
  cursor?: string;
  limit?: number;
  detail?: string;
  graph?: string;
}

export interface VersionWriteArgs {
  id?: string;
  name?: string;
  split_rule?: Record<string, unknown>;
  rights_actions?: EvalRightsAction[];
  context?: Record<string, unknown>;
  refuse_near_duplicates?: boolean;
  near_duplicate_bits?: number;
  near_duplicate_text?: number;
  effect?: "prohibit" | "permit";
  rights_action?: EvalRightsAction;
  node?: string;
  constraints?: Array<{ left: string; op: string; right: string[] }>;
  evidence?: string;
  dry_run?: boolean;
  confirm?: string;
  idempotency_key?: string;
  /** version_create: the pin of the preview, repeated on the write. */
  expected_commit_seq?: string;
  expected_graph_epoch?: string;
  expected_profile_rev?: string;
  detail?: string;
  graph?: string;
}

interface ReadCtx {
  target: LbbClient;
  args: VersionReadArgs;
  detail: Detail;
  scope: ConsoleScope;
}

export interface WriteCtx {
  target: LbbClient;
  args: VersionWriteArgs;
  detail: Detail;
  scope: ConsoleScope;
  approval: WriteApproval;
  binding: WriteBinding;
}

/** The graph argument of a next call, kept when the call named one. */
function keep(
  args: { graph?: string },
  detail: Detail,
): Record<string, unknown> {
  return {
    ...(args.graph ? { graph: args.graph } : {}),
    ...(detail === "compact" ? {} : { detail }),
  };
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The id of a dataset version from its id or its exact name, looked up among the visible versions. */
export async function resolveVersion(
  target: LbbClient,
  dataset: string,
  value: string | undefined,
): Promise<string> {
  if (!value)
    throw new BadArgument(
      "version is required: the id of a dataset version (rel_ and 24 hex characters) or its exact name",
      "version",
    );
  if (VERSION_ID.test(value)) return value;
  const list = await target.evals.versions.list(dataset, {
    limit: VERSIONS_LIST_MAX,
  });
  const hits = list.data.filter((version) => version.name === value);
  if (hits.length === 1) return hits[0]!.id;
  if (hits.length > 1)
    throw new BadArgument(
      `${hits.length} dataset versions are named ${JSON.stringify(value)}: use the id of one of them (${hits.map((hit) => hit.id).join(", ")})`,
      "version",
    );
  throw new BadArgument(
    `no visible dataset version is named ${JSON.stringify(value)}. versions lists them; a version that is queued, building or failed is not listed, so read it by its id`,
    "version",
  );
}

// ---- views ----------------------------------------------------------------------

/** The leak check, with the near-duplicate pairs cut to three at compact and the count of the rest. */
function leakView(leak: EvalDatasetVersionRoot["leak"], detail: Detail) {
  const cut = detail === "compact" ? 3 : leak.near_duplicate_pairs.length;
  const pairs = leak.near_duplicate_pairs.slice(0, cut);
  return {
    group_conflicts: leak.group_conflicts,
    asset_overlap: leak.asset_overlap,
    ancestor_overlap: leak.ancestor_overlap,
    near_duplicates: leak.near_duplicates,
    near_duplicate_checks: leak.near_duplicate_checks,
    ...(pairs.length > 0 ? { near_duplicate_pairs: pairs } : {}),
    ...(leak.near_duplicate_pairs.length > pairs.length
      ? {
          near_duplicate_pairs_more:
            leak.near_duplicate_pairs.length - pairs.length,
        }
      : {}),
  };
}

/** The counts of a dataset version, with the items under their own word. */
function countsView(counts: EvalDatasetVersionRoot["counts"]) {
  const { examples, ...rest } = counts;
  return { items: examples, ...rest };
}

/** What a visible dataset version holds. `policy`, `test_only` and `excluded` are whole at every detail. */
function rootData(root: EvalDatasetVersionRoot, detail: Detail) {
  const bytes = root.pages.reduce((sum, page) => sum + page.bytes, 0);
  return {
    created: root.created,
    created_by: root.created_by,
    ...(root.previous ? { previous: root.previous } : {}),
    profile_rev: root.profile.rev,
    labels_frozen: root.labels.codes.length,
    ...(root.split_rule ? { split_rule: root.split_rule } : {}),
    counts: countsView(root.counts),
    leak: leakView(root.leak, detail),
    policy: root.policy,
    test_only: root.test_only,
    excluded: root.excluded,
    pages: {
      count: root.pages.length,
      bytes,
      ...(detail === "full" ? { list: root.pages } : {}),
    },
    digest: root.digest,
  };
}

function splitsText(by: Record<string, number>): string {
  const parts = Object.entries(by)
    .filter(([, n]) => n > 0)
    .map(([split, n]) => `${split} ${n}`);
  return parts.length > 0 ? parts.join(", ") : "no split";
}

/** The sentences about a root: its counts, its rights results and what the leak check could not do. */
function rootSummary(root: EvalDatasetVersionRoot): string {
  const rights = root.policy
    .map((policy) => `${policy.action} ${policy.result}`)
    .join(", ");
  const incomplete: string[] = [];
  if (root.leak.near_duplicate_checks.image === "no_fingerprints")
    incomplete.push(
      "images were not checked for near-duplicates (their Files have no fingerprints)",
    );
  if (root.leak.near_duplicate_checks.text === "not_checked")
    incomplete.push(
      "texts were not checked for near-duplicates (too many items)",
    );
  const leaks =
    root.leak.group_conflicts +
    root.leak.asset_overlap +
    root.leak.ancestor_overlap;
  return `${plural(root.counts.examples, "item")} (${splitsText(root.counts.by_split)}); ${root.counts.test_only} kept for tests only, ${root.counts.excluded} left out; rights: ${rights || "none checked"}; ${leaks} overlap${leaks === 1 ? "" : "s"} between splits, ${root.leak.near_duplicates} near-duplicate${root.leak.near_duplicates === 1 ? "" : "s"}${incomplete.length > 0 ? `; ${incomplete.join("; ")}` : ""}.`;
}

/** The facts of a dataset version of any state: the data of an answer, and its summary. */
export function versionView(
  version: EvalDatasetVersion,
  detail: Detail,
): { data: Record<string, unknown>; summary: string } {
  const data: Record<string, unknown> = {
    ...(version.id ? { id: version.id } : {}),
    name: version.name,
    dataset: version.dataset,
    state: version.state,
    ...(version.graph_epoch != null
      ? { graph_epoch: String(version.graph_epoch) }
      : {}),
    ...(version.as_of_commit_seq != null
      ? { as_of_commit_seq: version.as_of_commit_seq }
      : {}),
    ...(detail === "full" && version.job ? { job: version.job } : {}),
    ...(version.error ? { error: version.error } : {}),
    ...(version.refusal ? { refusal: version.refusal } : {}),
    ...(version.root ? rootData(version.root, detail) : {}),
  };
  const label = `dataset version ${JSON.stringify(version.name)}`;
  let summary: string;
  switch (version.state) {
    case "visible":
      summary = `${label}${version.id ? ` (${version.id})` : ""}: ${version.root ? rootSummary(version.root) : "visible."}`;
      break;
    case "dry_run":
      summary = version.refusal
        ? `Preview of ${label}: it would be refused (${version.refusal.code}). Nothing was written.`
        : `Preview of ${label}: ${version.root ? rootSummary(version.root) : "no root."} Nothing was written.`;
      break;
    case "failed":
      summary = `${label} (${version.id}) failed${version.refusal ? ` and was refused (${version.refusal.code})` : ""}${version.error ? `: ${version.error}` : "."}`;
      break;
    default:
      summary = `${label} (${version.id}) is ${version.state}: it is built in the background and is not visible yet.`;
  }
  return { data, summary };
}

/** How to read a never-cut list whole when it is more than one answer holds. */
function fetchHints(dataset: string, id: string) {
  const read = `client.evals.versions.get(${JSON.stringify(dataset)}, ${JSON.stringify(id)}).root`;
  return {
    policy: `${read}.policy (TypeScript SDK; Python: client.evals.versions.get(...).root.policy)`,
    test_only: `${read}.test_only`,
    excluded: `${read}.excluded`,
  };
}

// ---- reads ----------------------------------------------------------------------

export async function versionsAction(ctx: ReadCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  const list = await target.evals.versions.list(id, {
    limit: VERSIONS_LIST_MAX,
  });
  const filters = { id };
  const offset = decodeCursor("versions", filters, args.cursor);
  const rows = list.data
    .slice(offset, offset + pageSize(detail, args.limit))
    .map((version) => ({
      id: version.id,
      name: version.name,
      as_of_commit_seq: version.as_of_commit_seq,
      profile_rev: version.profile_rev,
      by_split: version.by_split,
      ...(detail === "compact"
        ? {}
        : {
            digest: version.digest,
            ...(version.previous ? { previous: version.previous } : {}),
          }),
    }));
  const more = offset + rows.length < list.data.length;
  const atServerLimit = list.data.length >= VERSIONS_LIST_MAX;
  const first = rows[0];
  return {
    summary: `${plural(list.data.length, "dataset version")} of ${id}, newest first${more ? `; ${rows.length} shown` : ""}. A version that is queued, building or failed is not listed: read it with version.`,
    data: {
      dataset: id,
      versions: rows,
      has_more: more,
      ...(more
        ? {
            next_cursor: encodeCursor(
              "versions",
              filters,
              offset + rows.length,
            ),
          }
        : {}),
      ...(atServerLimit
        ? {
            server_limit_reached: `The server lists at most ${VERSIONS_LIST_MAX} dataset versions, newest first: older ones are not shown.`,
          }
        : {}),
    },
    counts: { returned: rows.length, listed: list.data.length },
    next: more
      ? call("versions", {
          id,
          cursor: encodeCursor("versions", filters, offset + rows.length),
          limit: args.limit,
          ...keep(args, detail),
        })
      : first
        ? call("version", { id, version: first.id, ...keep(args, detail) })
        : undefined,
    console: links.dataset(id),
  };
}

export async function versionAction(ctx: ReadCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  const id = await resolveDataset(target, args.id);
  const rel = await resolveVersion(target, id, args.version);
  const read = await target.evals.versions.get(id, rel);
  const view = versionView(read, detail);
  const links = consoleLinks(ctx.scope);
  const open = read.state === "queued" || read.state === "building";
  return {
    summary: view.summary,
    data: view.data,
    ...(read.root
      ? {
          counts: {
            items: read.root.counts.examples,
            test_only: read.root.counts.test_only,
            excluded: read.root.counts.excluded,
          },
        }
      : {}),
    next: open
      ? call("version", { id, version: rel, ...keep(args, detail) })
      : read.state === "visible"
        ? call("policy_check", {
            id,
            version: rel,
            rights_action: "train",
            ...keep(args, detail),
          })
        : undefined,
    console: links.version(id, rel),
    fetch: fetchHints(id, rel),
  };
}

const TARGET_WORDS = {
  example: "item",
  release: "version",
  dataset: "dataset",
} as const;

export async function policyCheckAction(ctx: ReadCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.rights_action)
    throw new BadArgument(
      `policy_check requires rights_action: ${RIGHTS_ACTIONS.join(", ")}`,
      "rights_action",
    );
  if (args.item !== undefined && args.version !== undefined)
    throw new BadArgument(
      "policy_check takes item or version, one of the two; with neither it checks the whole dataset",
      "version",
    );
  const id = await resolveDataset(target, args.id);
  const rel =
    args.version !== undefined
      ? await resolveVersion(target, id, args.version)
      : undefined;
  const check: EvalRightsCheck = await target.evals.rights.check(id, {
    rightsAction: args.rights_action,
    item: args.item,
    version: rel,
    processor: args.processor,
    region: args.region,
    purpose: args.purpose,
    date: args.date,
  });
  const links = consoleLinks(ctx.scope);
  const word = TARGET_WORDS[check.target] ?? check.target;
  const subject =
    check.target === "dataset"
      ? `dataset ${id}`
      : `${word} ${check.name ?? ""}`;
  const first = check.reasons[0] ?? check.left_out[0]?.reasons[0];
  const leaves = ["send_to_processor", "distribute", "distribute_weights"];
  const unknownNote =
    check.unknown_roots > 0 && leaves.includes(check.action)
      ? `${plural(check.unknown_roots, "root")} of the data ha${check.unknown_roots === 1 ? "s" : "ve"} no mark and no origin: with unknown rights, a use that leaves LBB is denied; label, evaluate and train are permitted.`
      : undefined;
  const firstLeft = check.left_out[0];
  return {
    summary: `${check.action} on ${subject.trim()}: ${check.result}${check.target === "dataset" || check.target === "release" ? ` (${check.excluded} of ${plural(check.examples, "item")} denied)` : ""}${first ? `; ${first.policy ?? "the rights of the data"}: ${first.why}` : ""}.`,
    data: {
      dataset: id,
      target: word,
      ...(check.name ? { name: check.name } : {}),
      rights_action: check.action,
      context: check.context,
      rights: {
        result: check.result,
        reasons: check.reasons,
        policies: check.policies,
        unknown_roots: check.unknown_roots,
        items: check.examples,
        excluded: check.excluded,
        left_out: check.left_out,
      },
      ...(unknownNote ? { note: unknownNote } : {}),
    },
    counts: { items: check.examples, denied: check.excluded },
    next:
      firstLeft && check.target !== "example"
        ? call("item", { id, item: firstLeft.key, ...keep(args, detail) })
        : undefined,
    console: rel ? links.version(id, rel) : links.dataset(id),
  };
}

// ---- writes ---------------------------------------------------------------------

function requestOf(
  id: string,
  args: VersionWriteArgs,
): EvalDatasetVersionCreateRequest {
  return {
    dataset: id,
    name: args.name!,
    ...(args.split_rule
      ? {
          split_rule:
            args.split_rule as unknown as EvalDatasetVersionCreateRequest["split_rule"],
        }
      : {}),
    ...(args.rights_actions?.length ? { actions: args.rights_actions } : {}),
    ...(args.context
      ? {
          context:
            args.context as unknown as EvalDatasetVersionCreateRequest["context"],
        }
      : {}),
    ...(args.refuse_near_duplicates !== undefined
      ? { refuse_near_duplicates: args.refuse_near_duplicates }
      : {}),
    ...(args.near_duplicate_bits !== undefined
      ? { near_duplicate_bits: args.near_duplicate_bits }
      : {}),
    ...(args.near_duplicate_text !== undefined
      ? { near_duplicate_text: args.near_duplicate_text }
      : {}),
  };
}

/** The capabilities a dataset version made from its preview needs. */
const VERSIONS_CAPABILITY = "dataset_versions_v1";
const PIN_CAPABILITY = "dataset_versions_pin_v1";

/**
 * Refuse, before anything else is sent, a server that cannot make the version that was previewed. A
 * server without `dataset_versions_pin_v1` ignores the pin and freezes the head it reads at the moment
 * of the call, so the person's yes would be for a state that is not the one made. A server that does
 * not say what it can do is refused too.
 */
async function requirePinSupport(target: LbbClient): Promise<void> {
  const version = await target.request<{ capabilities?: unknown }>(
    "GET",
    "/version",
  );
  const advertised = Array.isArray(version?.capabilities)
    ? version.capabilities.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  if (!advertised.includes(VERSIONS_CAPABILITY))
    throw new ToolError(
      "dataset_versions_unsupported",
      `This server has no dataset versions (it does not advertise ${VERSIONS_CAPABILITY}), so nothing was sent. Retrying does not help until the server is updated.`,
    );
  if (!advertised.includes(PIN_CAPABILITY))
    throw new ToolError(
      "dataset_version_pin_unsupported",
      `This server cannot make the dataset version that was previewed (it does not advertise ${PIN_CAPABILITY}): it would freeze the dataset as it is at the moment of the call, not as the preview showed. Nothing was sent. Update the server, or make the version in the console.`,
    );
}

const COUNTER = /^(?:0|[1-9][0-9]*)$/;

/** The pin a write repeats: all three values from the preview, as the canonical strings it answered. */
function pinOfArgs(args: VersionWriteArgs): EvalDatasetVersionPin {
  const fields = [
    ["expected_commit_seq", args.expected_commit_seq],
    ["expected_graph_epoch", args.expected_graph_epoch],
    ["expected_profile_rev", args.expected_profile_rev],
  ] as const;
  for (const [name, value] of fields) {
    if (value === undefined)
      throw new BadArgument(
        `version_create with dry_run false needs ${name}: repeat expected_commit_seq, expected_graph_epoch and expected_profile_rev exactly as the preview's next arguments give them. The version is made from the state the person saw, or not at all`,
        name,
      );
    if (!COUNTER.test(value))
      throw new BadArgument(
        `${name} is a canonical decimal string, as the preview answered it`,
        name,
      );
  }
  return {
    expectedCommitSeq: args.expected_commit_seq!,
    expectedGraphEpoch: args.expected_graph_epoch!,
    expectedProfileRev: args.expected_profile_rev!,
  };
}

/** The arguments of the write that repeats a preview: the request, the confirm value, the key and the pin. */
function createCall(
  request: EvalDatasetVersionCreateRequest,
  confirm: string,
  key: string,
  pin: EvalDatasetVersionPin,
  keepArgs: Record<string, unknown>,
) {
  return call("version_create", {
    id: request.dataset,
    name: request.name,
    split_rule: request.split_rule ?? undefined,
    rights_actions: request.actions,
    context: request.context,
    refuse_near_duplicates: request.refuse_near_duplicates,
    near_duplicate_bits: request.near_duplicate_bits ?? undefined,
    near_duplicate_text: request.near_duplicate_text ?? undefined,
    dry_run: false,
    confirm,
    idempotency_key: key,
    expected_commit_seq: pin.expectedCommitSeq,
    expected_graph_epoch: pin.expectedGraphEpoch,
    expected_profile_rev: pin.expectedProfileRev,
    ...keepArgs,
  });
}

const str = (value: unknown): string | undefined =>
  typeof value === "number" || typeof value === "string"
    ? String(value)
    : undefined;

/** What the preview's pin was read from, as a person reads it. */
function snapshotText(pin: EvalDatasetVersionPin): string {
  return `commit ${pin.expectedCommitSeq}, profile revision ${pin.expectedProfileRev}, graph epoch ${pin.expectedGraphEpoch}`;
}

/** Whether an answer was read at the pinned state. A field the answer leaves out is not a match. */
function readAt(
  answer: EvalDatasetVersion,
  pin: EvalDatasetVersionPin,
): string | undefined {
  const mismatches: string[] = [];
  const check = (name: string, actual: unknown, expected: string) => {
    if (str(actual) !== expected)
      mismatches.push(`${name} ${str(actual) ?? "missing"}, not ${expected}`);
  };
  check("commit", answer.as_of_commit_seq, pin.expectedCommitSeq);
  check("profile revision", answer.profile_rev, pin.expectedProfileRev);
  check("graph epoch", answer.graph_epoch, pin.expectedGraphEpoch);
  return mismatches.length > 0 ? mismatches.join("; ") : undefined;
}

export async function versionCreateAction(ctx: WriteCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.name)
    throw new BadArgument(
      "version_create requires name: 1 to 100 characters, for example v3",
      "name",
    );
  if (args.name.length > 100)
    throw new BadArgument(
      "name is at most 100 characters for a dataset version",
      "name",
    );
  const scope = requireScope(ctx.binding);
  await requirePinSupport(target);
  const id = await resolveDataset(target, args.id);
  const request = requestOf(id, args);
  const links = consoleLinks(ctx.scope);
  const replay = { ...keep(args, detail), ...replayScope(ctx.binding) };

  if (isPreview(args.dry_run)) {
    const key =
      args.idempotency_key ?? target.idempotencyKey("datasets.version_create");
    const preview = await target.evals.versions.create({
      ...request,
      dry_run: true,
    });
    const view = versionView(preview, detail);
    const refused = preview.refusal !== undefined && preview.refusal !== null;
    if (refused)
      return {
        summary: `${view.summary} Change the dataset or the split rule and preview again.`,
        data: { ...view.data, dry_run: true, would_refuse: true },
        console: links.dataset(id),
        fetch: fetchHints(id, "<id>"),
      };
    let pin: EvalDatasetVersionPin;
    try {
      pin = target.evals.versions.pinOf(preview);
    } catch (error) {
      throw new ToolError(
        "dataset_version_pin_missing",
        `The preview does not say which commit, profile revision and graph epoch it read (${error instanceof Error ? error.message : String(error)}), so a version cannot be made from it and nothing was created. Retrying does not help until the server is updated.`,
      );
    }
    const confirm = confirmValue({
      action: "version_create",
      scope,
      graph: target.graphName,
      request,
      key,
      pin,
    });
    return {
      summary: `${view.summary} It would freeze the dataset at ${snapshotText(pin)}: the create below makes that state or fails, and never a later one. Show the person this preview and ask; then call version_create again with the next arguments, unchanged.`,
      data: {
        ...view.data,
        dry_run: true,
        would_refuse: false,
        snapshot: {
          as_of_commit_seq: pin.expectedCommitSeq,
          graph_epoch: pin.expectedGraphEpoch,
          profile_rev: pin.expectedProfileRev,
        },
        confirm,
        idempotency_key: key,
        not_pinned:
          "The server reads rights when the build job runs, not at this preview: a do not train mark made after it (also one made with rights_draft) applies, so the built version can keep out more than this preview shows. Read the version after it is visible and compare its digest and its test_only and excluded lists with this preview.",
      },
      counts: preview.root
        ? {
            items: preview.root.counts.examples,
            test_only: preview.root.counts.test_only,
            excluded: preview.root.counts.excluded,
          }
        : undefined,
      next: createCall(request, confirm, key, pin, replay),
      console: links.dataset(id),
      fetch: fetchHints(id, "<id>"),
    };
  }

  // The write. It repeats the preview's request, key and pin; it never reads a later state to create.
  if (args.confirm === undefined)
    requireConfirm("version_create", undefined, "");
  const pin = pinOfArgs(args);
  const key = args.idempotency_key;
  if (!key)
    throw new BadArgument(
      "version_create with dry_run false needs idempotency_key: the one the preview answered. The confirm value names it, and the same key with the same pin is what makes a retry safe",
      "idempotency_key",
    );
  requireConfirm(
    "version_create",
    args.confirm,
    confirmValue({
      action: "version_create",
      scope,
      graph: target.graphName,
      request,
      key,
      pin,
    }),
  );
  if (ctx.approval.canAsk()) {
    // The numbers of the question come from a preview at the pinned state: if the dataset moved,
    // the server refuses that preview (409 release_head_moved), and the question says so. A retry of
    // a create that was queued with this key and this pin still gets its answer from the server.
    let counts: EvalDatasetVersionRoot["counts"] | undefined;
    let moved = false;
    try {
      const pinned = await target.evals.versions.create(
        { ...request, dry_run: true },
        pin,
      );
      if (pinned.refusal) {
        const refusal = versionView(pinned, detail);
        return {
          summary: `Not created. ${refusal.summary}`,
          data: { ...refusal.data, dry_run: true, created: false },
          console: links.dataset(id),
        };
      }
      const off = readAt(pinned, pin);
      if (off)
        throw new ToolError(
          "dataset_version_pin_mismatch",
          `The server answered a preview read at ${off}, not at the state the person confirmed (${snapshotText(pin)}), so nothing was created.`,
        );
      counts = pinned.root?.counts;
    } catch (error) {
      if (!(error instanceof LbbError) || error.code !== "release_head_moved")
        throw error;
      moved = true;
    }
    const asked = await ctx.approval.ask(
      `Create the dataset version ${JSON.stringify(oneLine(args.name))} of dataset ${oneLine(id)} in ${scopeLabel(scope)}, ${graphLabel(target, args.graph)}? It freezes the dataset as the preview saw it (${snapshotText(pin)})${counts ? `: ${plural(counts.examples, "item")} (${splitsText(counts.by_split)}), ${counts.test_only} kept for tests only, ${counts.excluded} left out` : ""}, never a later state.${moved ? " The dataset has changed since that preview: this call succeeds only as the repeat of a request that was queued with the same key and pin, and it never freezes the later state." : ""} It is built in the background and cannot be changed afterwards.`,
    );
    if (!asked) throw declined();
  }
  const made = await target.evals.versions.create(request, {
    ...pin,
    idempotencyKey: key,
  });
  const off = readAt(made, pin);
  if (off)
    throw new ToolError(
      "dataset_version_pin_violated",
      `The server answered dataset version ${made.id || "(no id)"}, read at ${off}, not at the state the person confirmed (${snapshotText(pin)}). That version exists (this call queued it, or an earlier call with the same key did) and cannot be deleted. Tell the person; do not use it as the confirmed version. To make the confirmed state, preview again and use a new idempotency key.`,
    );
  const view = versionView(made, detail);
  const open = made.state === "queued" || made.state === "building";
  return {
    summary: `${open ? "Queued " : made.state === "visible" ? "Created " : ""}${view.summary}`,
    data: {
      ...view.data,
      ...(open
        ? {
            note: "The dataset version is listed once it is visible. If it stays queued for several minutes, tell the person: building needs a model workflow process to be running on the server.",
          }
        : {}),
      snapshot: {
        as_of_commit_seq: pin.expectedCommitSeq,
        graph_epoch: pin.expectedGraphEpoch,
        profile_rev: pin.expectedProfileRev,
      },
      idempotency_key: key,
    },
    counts: made.root
      ? {
          items: made.root.counts.examples,
          test_only: made.root.counts.test_only,
          excluded: made.root.counts.excluded,
        }
      : undefined,
    next: call("version", { id, version: made.id, ...replay }),
    console: links.version(id, made.id),
    fetch: fetchHints(id, made.id),
  };
}

const NODE = /^(?:dataset|file:[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;

export async function rightsDraftAction(ctx: WriteCtx): Promise<Answer> {
  const { target, args, detail } = ctx;
  if (!args.effect)
    throw new BadArgument(
      "rights_draft requires effect: prohibit (a do not train mark)",
      "effect",
    );
  if (!args.rights_action)
    throw new BadArgument(
      `rights_draft requires rights_action: ${RIGHTS_ACTIONS.join(", ")}`,
      "rights_action",
    );
  const id = await resolveDataset(target, args.id);
  const links = consoleLinks(ctx.scope);
  if (args.effect !== "prohibit")
    throw new ToolError(
      "grant_needs_console",
      `rights_draft makes marks that narrow the rights of data, such as do not train. A grant widens them, so an admin makes it in the console: ${links.rights(id)}. No action of these tools makes or signs a grant.`,
    );
  if (args.node !== undefined && !NODE.test(args.node))
    throw new BadArgument(
      "node is dataset (the default) or file: and the SHA-256 of a File (64 lower-case hex characters)",
      "node",
    );
  if (args.evidence !== undefined && !SHA256.test(args.evidence))
    throw new BadArgument(
      "evidence is the SHA-256 of a File of the graph (64 lower-case hex characters)",
      "evidence",
    );
  const node = args.node ?? "dataset";
  const request: EvalRightsDraftRequest = {
    dataset: id,
    node,
    effect: "prohibit",
    action: args.rights_action,
    ...(args.constraints?.length
      ? {
          constraints:
            args.constraints as unknown as EvalRightsDraftRequest["constraints"],
        }
      : {}),
    ...(args.evidence ? { evidence: args.evidence } : {}),
  };
  const scope = requireScope(ctx.binding);
  const replay = { ...keep(args, detail), ...replayScope(ctx.binding) };
  const preview = isPreview(args.dry_run);
  const key =
    args.idempotency_key ??
    (preview ? target.idempotencyKey("datasets.rights_draft") : undefined);
  const where =
    node === "dataset"
      ? `dataset ${id}`
      : `the File ${node.slice(5, 13)}… and everything derived from it`;
  const effectText = `It applies at once to ${where}, and it cannot be taken away through these tools: widening rights is for an admin in the console.`;
  // The route has no commit pin, and the preview calls no server route that reads the dataset's state: a
  // mark only narrows rights, so nothing a concurrent save does makes it wider than shown. What it cannot
  // catch is a change of the dataset or of the Files between the preview and the write.
  const unpinned =
    "This route has no pin to a commit and no dry run: this preview is the request as the tool would send it, not a read of the dataset. The write is bound to this environment, graph, dataset id, request and key, but not to the state of the dataset's Files or items at the preview.";

  if (preview) {
    const confirm = confirmValue({
      action: "rights_draft",
      scope,
      graph: target.graphName,
      request,
      key: key!,
    });
    return {
      summary: `Preview of a mark: no ${request.action} on ${where}. ${effectText} Nothing was written. Show the person this preview and ask; then call rights_draft again with the next arguments.`,
      data: {
        dataset: id,
        dry_run: true,
        would_send: request,
        applies: "at once",
        confirm,
        idempotency_key: key,
        unpinned,
      },
      next: call("rights_draft", {
        id,
        effect: "prohibit",
        rights_action: request.action,
        node,
        constraints: request.constraints,
        evidence: request.evidence ?? undefined,
        dry_run: false,
        confirm,
        idempotency_key: key,
        ...replay,
      }),
      console: links.rights(id),
    };
  }

  if (args.confirm === undefined) requireConfirm("rights_draft", undefined, "");
  if (!key)
    throw new BadArgument(
      "rights_draft with dry_run false needs idempotency_key: the one the preview answered. The confirm value names it",
      "idempotency_key",
    );
  requireConfirm(
    "rights_draft",
    args.confirm,
    confirmValue({
      action: "rights_draft",
      scope,
      graph: target.graphName,
      request,
      key,
    }),
  );
  if (ctx.approval.canAsk()) {
    const asked = await ctx.approval.ask(
      `Mark ${where} in ${scopeLabel(scope)}, ${graphLabel(target, args.graph)} as no ${request.action}? ${effectText}`,
    );
    if (!asked) throw declined();
  }
  const made = await target.evals.rights.draft(request, {
    idempotencyKey: key,
  });
  return {
    summary: `Marked: no ${made.action} on ${made.nodes.join(", ") || where} (${made.id}, ${made.state}). ${effectText}`,
    data: {
      dataset: id,
      rights: {
        id: made.id,
        state: made.state,
        effect: made.effect,
        action: made.action,
        nodes: made.nodes,
        constraints: made.constraints,
        ...(made.evidence ? { evidence: made.evidence } : {}),
        ...(made.by ? { by: made.by } : {}),
      },
      idempotency_key: key,
    },
    next: call("policy_check", {
      id,
      rights_action: made.action,
      ...keep(args, detail),
    }),
    console: links.rights(id, made.id),
  };
}
