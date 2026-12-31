// The answer shape of the dataset tools (`lbb_datasets`, `lbb_datasets_manage`,
// `lbb_datasets_delete`): `{summary, data, counts, truncated, next, console}`, one
// line of JSON, and the error envelope with the reasons of a refusal. Design:
// "Examples datasets and fine-tuning", sections 9.1 and 9.12 (M1 to M19).
//
// - A compact answer is one line of JSON of about 2,000 characters at most (M3).
//   The generic pretty print would make it up to 1.7 times larger.
// - Never cut, at any detail (M2): `data.labels`, `data.policy`, `data.rights`,
//   `data.dropped`, `data.excluded` and `data.test_only`.
// - A result over 80,000 characters is cut, long strings first; `truncated` and
//   `next.detail` say so (M19).
// - Every answer about an object has `console`, a full URL (M16).
import { Buffer } from "node:buffer";
import { LbbCapabilityError, LbbError } from "@littlebigbrain/client";
import { ToolError } from "./tool-runtime.js";

/** The cap of one tool result, as the other tools have it. */
export const EXAMPLES_HARD_OUTPUT_CHARS = 80_000;

export type Detail = "compact" | "standard" | "full";

/** The fields of `data` that no detail level and no cap cuts (M2). */
export const NEVER_CUT_FIELDS = [
  "labels",
  "policy",
  "rights",
  "dropped",
  "excluded",
  "test_only",
] as const;

export interface Answer {
  summary: string;
  data: Record<string, unknown>;
  counts?: Record<string, number>;
  truncated?: true;
  next?: Record<string, unknown>;
  console?: string;
  /**
   * For a never-cut field that can pass the cap: the way to read it whole. `capAnswer`
   * uses it in place of the field when the field alone is more than one answer holds, and
   * it is not part of what the client reads.
   */
  fetch?: Partial<Record<(typeof NEVER_CUT_FIELDS)[number], string>>;
}

/** The error envelope of the dataset tools (M17). `details` holds the reasons of a refusal. */
export interface ErrorPayload {
  type: string;
  code: string;
  message: string;
  param: string | null;
  request_id: string | null;
  doc_url: string | null;
  status: number | null;
  details?: unknown;
}

export function normalizeDetail(detail?: string): Detail {
  return detail === "standard" || detail === "full" ? detail : "compact";
}

/** Items a list page shows at each detail, as `compactLimits` does for the other tools. */
export function pageSize(
  detail: Detail,
  limit: number | undefined,
  shown: Record<Detail, number> = { compact: 5, standard: 20, full: 100 },
): number {
  return Math.max(1, Math.min(limit ?? shown[detail], shown[detail]));
}

/** Where the errors of the tools are explained. */
export function docUrl(code: string): string {
  return `https://docs.littlebigbrain.com/sdks/errors/#${code}`;
}

/** An argument the action needs and the call left out, or got wrong. */
export class BadArgument extends ToolError {
  constructor(
    message: string,
    readonly param: string,
  ) {
    super("invalid_request", message);
  }
}

/**
 * The words of a server that cannot serve datasets of labelled items: one that has the
 * setting `LBB_EXAMPLES_DATASETS` off (409 `examples_not_enabled`), and one of
 * an older version whose router has no examples route (404 `not_found`,
 * `no route for /v1/evals/…`). Any other error: undefined. The code, the
 * status and the request id of the error stay as the server sent them.
 */
export function unavailableText(error: LbbError): string | undefined {
  if (
    error.status === 409 &&
    error.code === "route_comparison_estimate_changed"
  )
    return `${error.message} Preview a fresh estimate with lbb_datasets_manage route_comparison (dry_run true) and get new approval; do not retry the old confirmation.`;
  if (error.code === "release_head_moved")
    return `No dataset version was made: nothing was bound, queued or written. The dataset or its profile changed after the preview, or the idempotency_key already froze another state (a key names one version; use a new key for a new preview). ${error.message}. Preview again, show the person the new numbers, and use the new next arguments; the old confirm value does not apply.`;
  if (error.code === "graph_epoch_changed")
    return `The graph was made again after the preview, so no dataset version was made: nothing was bound, queued or written. Preview again against the graph as it is now.`;
  if (error.code === "examples_not_enabled")
    return `Datasets of labelled items are off on this server (its setting LBB_EXAMPLES_DATASETS), so nothing was read or written. Retrying does not help. Tell the person that these datasets are not switched on for this environment yet; the operator turns the setting on. Datasets of the kinds values and boxes work as before (lbb_evals).`;
  if (
    error.status === 404 &&
    error.code === "not_found" &&
    /^no route for \/v1\/(?:evals\/(?:examples|releases|rights|datasets\/(?:profile|report))|files\/upload-url)\b/.test(
      error.message,
    )
  )
    return `This server has no routes for datasets of labelled items: it is an older version, so nothing was read or written. Retrying does not help until the server is updated. Datasets of the kinds values and boxes work as before (lbb_evals).`;
  return undefined;
}

/** The error envelope of a failure: the server's own code and reasons, or the tool's. */
export function errorPayload(error: unknown): ErrorPayload {
  if (error instanceof LbbError) {
    return {
      type: error.type ?? "api_error",
      code: error.code ?? "unstructured_error",
      message: unavailableText(error) ?? error.message,
      param: error.param ?? null,
      request_id: error.requestId ?? null,
      doc_url: error.docUrl ?? null,
      status: error.status,
      ...(error.details !== undefined ? { details: error.details } : {}),
    };
  }
  if (error instanceof LbbCapabilityError) {
    // The server's /version does not list the capability: it is an older build. Nothing was read.
    return {
      type: "tool_error",
      code: "capability_missing",
      message: `This server does not advertise ${error.capability}: it is an older version than this read, so nothing was read. Retrying does not help until the server is updated. Tell the person.`,
      param: null,
      request_id: null,
      doc_url: null,
      status: null,
    };
  }
  if (error instanceof ToolError) {
    const param = error instanceof BadArgument ? error.param : null;
    return {
      type: "tool_error",
      code: error.code,
      message: error.message,
      param,
      request_id: null,
      doc_url: docUrl(error.code),
      status: null,
    };
  }
  return {
    type: "tool_error",
    code: "tool_error",
    message: error instanceof Error ? error.message : String(error),
    param: null,
    request_id: null,
    doc_url: null,
    status: null,
  };
}

/** What the MCP client gets: the value as one line of JSON, and as structured content. */
export function examplesResult(value: Answer | { error: ErrorPayload }) {
  const isError = "error" in value;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: value as unknown as Record<string, unknown>,
    ...(isError ? { isError: true as const } : {}),
  };
}

export function examplesError(error: unknown) {
  return examplesResult({ error: errorPayload(error) });
}

// ---- console links -------------------------------------------------------------

/** What a console link needs to name: the environment and the graph of the call. */
export interface ConsoleScope {
  /** `https://cloud.littlebigbrain.com` unless the host says another. */
  base?: string;
  /** The environment (its slug), when the host knows it. */
  environment?: string;
  /** The graph of the call. */
  graph?: string;
}

const CONSOLE_BASE = "https://cloud.littlebigbrain.com";

/**
 * The environment a hosted endpoint serves, from its URL
 * (`https://<tenant-short-id>--<environment>.db.eu.littlebigbrain.com`).
 */
export function environmentOfEndpoint(
  baseUrl: string | undefined,
): string | undefined {
  if (!baseUrl) return undefined;
  try {
    const label = new URL(baseUrl).hostname.split(".")[0] ?? "";
    const at = label.indexOf("--");
    const environment = at >= 0 ? label.slice(at + 2) : "";
    return /^[a-z0-9](?:[a-z0-9-]{0,51}[a-z0-9])?$/.test(environment)
      ? environment
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A console page as a full URL. The address of a place (`#/e/<environment>/g/<graph>/…`)
 * names the environment and the graph; a call that knows neither gets the plain page.
 */
export function consoleUrl(
  scope: ConsoleScope,
  path: string,
  query: Record<string, string | undefined> = {},
): string {
  const place = `${scope.environment ? `/e/${encodeURIComponent(scope.environment)}` : ""}${scope.graph ? `/g/${encodeURIComponent(scope.graph)}` : ""}`;
  const params = Object.entries(query)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `${scope.base ?? CONSOLE_BASE}/#${place}${path}${params ? `?${params}` : ""}`;
}

/**
 * Where the console links of a call point: the host's environment, else the
 * `LBB_ENVIRONMENT` setting, else the environment of a hosted `LBB_BASE_URL`; and
 * the graph of the call.
 */
export function consoleScope(
  client: { graphName?: string },
  graph: string | undefined,
  options: { consoleEnvironment?: string; consoleBaseUrl?: string } = {},
): ConsoleScope {
  const environment =
    options.consoleEnvironment ??
    process.env.LBB_ENVIRONMENT?.trim() ??
    environmentOfEndpoint(process.env.LBB_BASE_URL?.trim());
  const where = graph ?? client.graphName;
  return {
    ...(options.consoleBaseUrl ? { base: options.consoleBaseUrl } : {}),
    ...(environment ? { environment } : {}),
    ...(where ? { graph: where } : {}),
  };
}

/** The console pages of design 9.10 an answer links to. */
export function consoleLinks(scope: ConsoleScope) {
  return {
    datasets: () => consoleUrl(scope, "/evals/datasets"),
    dataset: (ds: string) => consoleUrl(scope, `/evals/datasets/${ds}`),
    label: (ds: string, queue?: string, item?: string) =>
      consoleUrl(scope, `/evals/datasets/${ds}/label`, { queue, item }),
    version: (ds: string, version: string) =>
      consoleUrl(scope, `/evals/datasets/${ds}/releases/${version}`),
    rights: (ds: string, draft?: string) =>
      consoleUrl(scope, `/evals/datasets/${ds}/rights`, { draft }),
  };
}

// ---- paging --------------------------------------------------------------------

/** The call that makes the next step: its action and its exact arguments (M18). */
export function call(
  action: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return {
    action,
    ...Object.fromEntries(
      Object.entries(args).filter(([, value]) => value !== undefined),
    ),
  };
}

// ---- the cap -------------------------------------------------------------------

const size = (value: unknown): number => JSON.stringify(value).length;

function cutStrings(
  value: unknown,
  max: number,
  state: { truncated: boolean },
  keep: boolean,
): unknown {
  if (typeof value === "string") {
    if (keep || value.length <= max) return value;
    state.truncated = true;
    return `${value.slice(0, max)}... [cut ${value.length - max} chars]`;
  }
  if (Array.isArray(value))
    return value.map((item) => cutStrings(item, max, state, keep));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [
        key,
        cutStrings(child, max, state, keep),
      ]),
    );
  }
  return value;
}

/** `data` with its long strings cut to `max`, except in the never-cut fields. */
function cutData(
  data: Record<string, unknown>,
  max: number,
): { data: Record<string, unknown>; truncated: boolean } {
  const never = new Set<string>(NEVER_CUT_FIELDS);
  const state = { truncated: false };
  const cut = Object.fromEntries(
    Object.entries(data).map(([key, child]) => [
      key,
      cutStrings(child, max, state, never.has(key)),
    ]),
  );
  return { data: cut, truncated: state.truncated };
}

/**
 * Keep an answer inside the cap (M19). Long strings are cut first, so a list or a
 * table stays whole; the never-cut fields keep their strings. `truncated` and
 * `next.detail` say so. When a never-cut field alone passes the cap, `fetch` tells
 * the command that reads it whole, and the field is replaced by that command.
 */
export function capAnswer(
  answer: Answer,
  options: {
    limit?: number;
    fetch?: Partial<Record<(typeof NEVER_CUT_FIELDS)[number], string>>;
  } = {},
): Answer {
  const limit = options.limit ?? EXAMPLES_HARD_OUTPUT_CHARS;
  if (size(answer) <= limit) return answer;
  for (const maxString of [20_000, 5_000, 1_000, 200]) {
    const cut: Answer = {
      ...answer,
      data: cutData(answer.data, maxString).data,
      truncated: true,
      next: { ...(answer.next ?? {}), detail: "full" },
    };
    if (size(cut) <= limit) return cut;
  }
  // The never-cut fields alone pass the cap: the largest are replaced by the command
  // that reads them whole, one at a time, until the answer fits.
  const data = { ...answer.data };
  const bySize = NEVER_CUT_FIELDS.filter((field) => field in data).sort(
    (a, b) => size(data[b]) - size(data[a]),
  );
  for (const field of bySize) {
    data[field] = {
      omitted: `${size(data[field])} characters, more than one answer holds`,
      ...(options.fetch?.[field] ? { fetch: options.fetch[field] } : {}),
    };
    const last: Answer = {
      ...answer,
      data: cutData(data, 200).data,
      truncated: true,
      next: { ...(answer.next ?? {}), detail: "full" },
    };
    if (size(last) <= limit) return last;
  }
  return {
    summary: `${answer.summary} [hard-capped]`,
    data: {
      note: "The answer was too large for one tool result. Narrow the call.",
    },
    truncated: true,
    ...(answer.console ? { console: answer.console } : {}),
  };
}

/** Plain JSON: a key that is undefined is no key, as it is on the wire. */
export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** An opaque cursor of a list that the tool pages itself: the action, its filters and an offset. */
export function encodeCursor(
  action: string,
  filters: unknown,
  offset: number,
): string {
  return Buffer.from(
    JSON.stringify({ v: 1, a: action, f: filters, o: offset }),
  ).toString("base64url");
}

export function decodeCursor(
  action: string,
  filters: unknown,
  cursor?: string,
): number {
  if (cursor === undefined) return 0;
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as { v: number; a: string; f: unknown; o: number };
    if (decoded.v !== 1 || !Number.isInteger(decoded.o) || decoded.o < 0)
      throw new Error("unsupported cursor");
    if (
      decoded.a !== action ||
      JSON.stringify(decoded.f) !== JSON.stringify(filters)
    )
      throw new Error(`the cursor belongs to another ${action} call`);
    return decoded.o;
  } catch (error) {
    throw new BadArgument(
      `invalid cursor: ${error instanceof Error ? error.message : String(error)}`,
      "cursor",
    );
  }
}
