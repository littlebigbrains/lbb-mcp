// The write actions of `lbb_examples_manage` (design 9.3), bound to the
// examples routes. A write sends an idempotency key (yours, or one the tool makes)
// and echoes it. An action whose server route does not exist yet answers
// `not_available` and names where it comes (see `WAITING` in examples-read.ts).
import type {
  EvalExampleAdjudicateRequest,
  EvalExampleWrite,
  EvalExamplesDataset,
  EvalExampleOriginKind,
  LbbClient,
} from "@littlebigbrain/client";
import {
  type Answer,
  BadArgument,
  type ConsoleScope,
  call,
  consoleLinks,
  normalizeDetail,
  type Detail,
} from "./examples-answer.js";
import {
  QUEUES,
  readExamplesDataset,
  resolveDataset,
  waiting,
} from "./examples-read.js";
import {
  adjudicationView,
  labelRows,
  profileOf,
  profileSummary,
  ratersView,
} from "./examples-views.js";

/** The write actions, in the order the tool lists them. */
export const MANAGE_ACTIONS = [
  "datasets_create",
  "profile_update",
  "upload",
  "import",
  "examples_save",
  "propose",
  "review_request",
  "adjudicate",
  "verdict",
  "release_create",
  "rights_draft",
] as const;
export type ManageAction = (typeof MANAGE_ACTIONS)[number];

/** Where the data of a dataset came from (design 4.13). */
export const ORIGINS = [
  "synthetic",
  "public_permissive",
  "public_non_commercial",
  "public_unknown",
  "upload",
  "restricted",
] as const;

/** Examples one `examples_save` call holds at most, as the route has it. */
export const EXAMPLES_PER_SAVE = 50;

export interface ManageArgs {
  action: ManageAction;
  id?: string;
  name?: string;
  template?: string;
  profile?: Record<string, unknown>;
  origin?: (typeof ORIGINS)[number];
  expected_rev?: number;
  examples?: EvalExampleWrite[];
  example?: string;
  pick?: string[];
  queue?: (typeof QUEUES)[number];
  raters?: string[];
  blind?: boolean;
  source?: string;
  mapping?: Record<string, unknown>;
  dry_run?: boolean;
  bytes?: number;
  sha256?: string;
  media?: string;
  batch?: boolean;
  split_rule?: Record<string, unknown>;
  grant?: unknown;
  prohibit?: unknown;
  evidence?: string;
  experiment?: string;
  arm?: string;
  prediction?: string;
  value?: unknown;
  fix?: unknown;
  idempotency_key?: string;
  detail?: string;
  graph?: string;
}

interface ManageContext {
  target: LbbClient;
  args: ManageArgs;
  detail: Detail;
  scope: ConsoleScope;
}

function keep(args: ManageArgs, detail: Detail): Record<string, unknown> {
  return {
    ...(args.graph ? { graph: args.graph } : {}),
    ...(detail === "compact" ? {} : { detail }),
  };
}

/** The key of a write: the caller's, or one made for this call. It is echoed in the answer. */
function keyOf(ctx: ManageContext, what: string): string {
  return (
    ctx.args.idempotency_key ?? ctx.target.idempotencyKey(`examples.${what}`)
  );
}

async function datasetAnswer(
  ctx: ManageContext,
  ds: EvalExamplesDataset,
  summary: string,
  key: string,
): Promise<Answer> {
  const report = await ctx.target.evals.datasets.report(ds.id);
  const profile = profileOf(ds);
  const links = consoleLinks(ctx.scope);
  return {
    summary,
    data: {
      id: ds.id,
      name: ds.name,
      kind: "examples",
      origin: ds.origin?.kind,
      profile: profileSummary(profile, report.profile_rev, ctx.detail),
      labels: labelRows(report.labels, ctx.detail),
      raters: ratersView(profile),
      idempotency_key: key,
    },
    counts: { labels: report.labels.length },
    next: call("examples_save", {
      id: ds.id,
      examples: "<up to 50 examples>",
      ...keep(ctx.args, ctx.detail),
    }),
    console: links.label(ds.id, "todo"),
  };
}

async function datasetsCreate(ctx: ManageContext): Promise<Answer> {
  const { args, target } = ctx;
  if (!args.name)
    throw new BadArgument("datasets_create requires name", "name");
  if ((args.template === undefined) === (args.profile === undefined))
    throw new BadArgument(
      "datasets_create takes template (a template name, for example vision.measure or pref.pairs) or profile (a task profile), one of the two",
      args.template === undefined ? "profile" : "template",
    );
  const key = keyOf(ctx, "datasets_create");
  const made = (await target.evals.datasets.create(
    {
      name: args.name,
      kind: "examples",
      ...(args.template !== undefined ? { template: args.template } : {}),
      ...(args.profile !== undefined ? { profile: args.profile } : {}),
      origin: { kind: (args.origin ?? "upload") as EvalExampleOriginKind },
    },
    { idempotencyKey: key },
  )) as EvalExamplesDataset;
  return datasetAnswer(
    ctx,
    made,
    `Made the examples dataset ${made.name} (${made.id}) at profile revision ${made.profile_rev ?? 1}.`,
    key,
  );
}

async function profileUpdate(ctx: ManageContext): Promise<Answer> {
  const { args, target } = ctx;
  if (!args.profile)
    throw new BadArgument("profile_update requires profile", "profile");
  if (args.expected_rev === undefined)
    throw new BadArgument(
      "profile_update requires expected_rev: the profile revision you read (dataset or profile shows it)",
      "expected_rev",
    );
  const id = await resolveDataset(target, args.id);
  const key = keyOf(ctx, "profile_update");
  const updated = (await target.evals.datasets.updateProfile(
    id,
    args.profile,
    args.expected_rev,
    { idempotencyKey: key },
  )) as EvalExamplesDataset;
  return datasetAnswer(
    ctx,
    updated,
    `The profile of ${updated.name} is revision ${updated.profile_rev}.`,
    key,
  );
}

async function examplesSave(ctx: ManageContext): Promise<Answer> {
  const { args, target, detail } = ctx;
  const examples = args.examples;
  if (!examples?.length)
    throw new BadArgument(
      `examples_save requires examples: 1 to ${EXAMPLES_PER_SAVE} examples`,
      "examples",
    );
  if (examples.length > EXAMPLES_PER_SAVE)
    throw new BadArgument(
      `examples_save takes at most ${EXAMPLES_PER_SAVE} examples; send ${examples.length} in batches`,
      "examples",
    );
  const id = await resolveDataset(target, args.id);
  const key = keyOf(ctx, "examples_save");
  const saved = await target.evals.examples.save(
    { dataset: id, examples, via: "mcp" },
    { idempotencyKey: key },
  );
  const outcomes: Record<string, number> = {};
  for (const result of saved.results)
    outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
  const links = consoleLinks(ctx.scope);
  const shown = detail === "compact" ? 5 : detail === "standard" ? 20 : 100;
  const first = saved.results[0];
  return {
    summary: `Saved ${saved.results.length} example${saved.results.length === 1 ? "" : "s"} (${Object.entries(
      outcomes,
    )
      .map(([outcome, n]) => `${n} ${outcome}`)
      .join(
        ", ",
      )}) in commit ${saved.commit_seq ?? "none: nothing changed"}. Annotations written by an agent are tagged via mcp.`,
    data: {
      dataset: id,
      ...(saved.commit_seq !== undefined
        ? { commit_seq: saved.commit_seq }
        : {}),
      saved: saved.results.slice(0, shown).map((result) => ({
        key: result.key,
        id: result.id,
        outcome: result.outcome,
        rev: result.rev,
        annotations: result.annotation_ids.length,
        ...(detail !== "compact" || result.annotation_ids.length <= 8
          ? { annotation_ids: result.annotation_ids }
          : {}),
      })),
      via: "mcp",
      idempotency_key: key,
    },
    counts: { saved: saved.results.length, ...outcomes },
    ...(saved.results.length > shown ? { truncated: true as const } : {}),
    next: first
      ? call("example", {
          id,
          example: first.key,
          detail: "standard",
          ...(args.graph ? { graph: args.graph } : {}),
        })
      : undefined,
    console: links.label(id, undefined, first?.key),
  };
}

async function reviewRequest(ctx: ManageContext): Promise<Answer> {
  const { args, target, detail } = ctx;
  if (!args.queue)
    throw new BadArgument(
      `review_request requires queue: ${QUEUES.join(", ")}`,
      "queue",
    );
  if (!args.raters?.length)
    throw new BadArgument(
      'review_request requires raters: the people who label, for example ["me"]',
      "raters",
    );
  const id = await resolveDataset(target, args.id);
  const ds = await readExamplesDataset(target, id);
  const profile = profileOf(ds);
  const raters = ratersView(profile);
  if (args.blind !== undefined && args.blind !== raters.blind)
    throw new BadArgument(
      `blind comes from the profile: ${ds.name} has raters.blind ${raters.blind}. Change it with profile_update.`,
      "blind",
    );
  const report = await target.evals.datasets.report(id);
  const links = consoleLinks(ctx.scope);
  const link = links.label(id, args.queue);
  const count = report.queues[args.queue];
  return {
    summary: `Queue ${args.queue} of ${ds.name} holds ${count} example${count === 1 ? "" : "s"}. ${args.raters.length} link${args.raters.length === 1 ? "" : "s"} for the raters; the people open them in the console and sign in.`,
    data: {
      dataset: id,
      queue: args.queue,
      count,
      blind: raters.blind,
      raters: args.raters.map((rater) => ({ rater, console: link })),
      note: "Nothing is stored on the server: the label page shows each person their own queue.",
    },
    counts: { raters: args.raters.length, queue: count },
    next: call("queue", { id, queue: args.queue, ...keep(args, detail) }),
    console: link,
  };
}

async function adjudicate(ctx: ManageContext): Promise<Answer> {
  const { args, target, detail } = ctx;
  if (!args.example)
    throw new BadArgument(
      "adjudicate requires example: the example's key or its id (ex_…)",
      "example",
    );
  const id = await resolveDataset(target, args.id);
  const key = keyOf(ctx, "adjudicate");
  const request: EvalExampleAdjudicateRequest = {
    dataset: id,
    example: args.example,
    ...(args.pick?.length ? { pick: args.pick } : {}),
  };
  const judged = await target.evals.examples.adjudicate(request, {
    idempotencyKey: key,
  });
  const links = consoleLinks(ctx.scope);
  const view = adjudicationView(judged.adjudication, detail);
  const waitingItems = judged.adjudication.items.filter(
    (item) => item.result === "undecided",
  );
  return {
    summary: `${args.example}: ${judged.adjudication.mode} adjudication of ${judged.adjudication.raters} rater${judged.adjudication.raters === 1 ? "" : "s"}; ${waitingItems.length} item${waitingItems.length === 1 ? "" : "s"} wait for an owner pick; ${judged.adjudication.resolved ? "resolved" : "not resolved"}.`,
    data: {
      dataset: id,
      id: judged.id,
      adjudication: view,
      ...(judged.commit_seq !== undefined
        ? { commit_seq: judged.commit_seq }
        : {}),
      idempotency_key: key,
    },
    counts: {
      items: judged.adjudication.items.length,
      waiting: waitingItems.length,
    },
    next:
      waitingItems.length > 0
        ? call("example", {
            id,
            example: args.example,
            detail: "full",
            ...(args.graph ? { graph: args.graph } : {}),
          })
        : undefined,
    console: links.label(id, "disagree", args.example),
  };
}

/** Run one write action. */
export async function manageAction(
  client: LbbClient,
  args: ManageArgs,
  scope: ConsoleScope,
): Promise<Answer> {
  const ctx: ManageContext = {
    target: client,
    args,
    detail: normalizeDetail(args.detail),
    scope,
  };
  switch (args.action) {
    case "datasets_create":
      return datasetsCreate(ctx);
    case "profile_update":
      return profileUpdate(ctx);
    case "examples_save":
      return examplesSave(ctx);
    case "review_request":
      return reviewRequest(ctx);
    case "adjudicate":
      return adjudicate(ctx);
    case "upload":
    case "import":
    case "propose":
    case "verdict":
    case "release_create":
    case "rights_draft":
      throw waiting(args.action);
  }
}
