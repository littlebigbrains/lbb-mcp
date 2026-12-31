// The preview and the confirmation of the writes that change what a dataset holds or
// who may use it: `version_create`, `import` and `rights_draft`.
//
// A write is two calls. The first is a preview (`dry_run`, true unless the call says
// false): it writes nothing and answers what the write would do, with a `confirm` value
// that names exactly that request. The second repeats the request with `dry_run` false and
// that `confirm`; a request that differs in any field has another `confirm` and is refused
// before anything is sent. Where the client can ask the person (MCP form elicitation), the
// write asks too. A client that cannot ask still has the two calls, and the tool description
// tells the agent to show the person the preview and wait for a yes.
//
// What a confirm value names (so that a yes for one thing is never a yes for another):
// the environment the server resolved (the host's own account and environment, or the client's
// trusted endpoint and environment; never a tool argument), the graph of the call, the action,
// the request, and the idempotency key. A dataset version also names the commit, the graph
// epoch and the profile revision of its preview; an ordinary import names the complete
// server guard and its continuation.
// The server checks these pins on write.
import { createHash } from "node:crypto";
import type { LbbClient } from "@littlebigbrain/client";
import { BadArgument, environmentOfEndpoint } from "./examples-answer.js";
import type { McpConfirmScope } from "./query-observer.js";
import { ToolError } from "./tool-runtime.js";

/**
 * How a write asks the person. `canAsk` is true when the client can show a question (MCP form
 * elicitation); `ask` shows it and answers whether the person said yes. When the person says
 * no, the host holds the refusal it sends back, and the action stops with `approval_declined`.
 */
export interface WriteApproval {
  canAsk(): boolean;
  ask(message: string): Promise<boolean>;
}

/** A client that cannot ask: the write has the preview and its confirm value only. */
export const NO_APPROVAL: WriteApproval = {
  canAsk: () => false,
  ask: async () => true,
};

/** The person said no: nothing was written. */
export function declined(): ToolError {
  return new ToolError(
    "approval_declined",
    "The person declined, so nothing was written.",
  );
}

/** The text of a value with its keys in order, so equal requests have equal text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** What a confirm value is made of. */
export interface ConfirmBinding {
  action: string;
  /** The environment the server resolved. */
  scope: McpConfirmScope;
  /** The graph of the call: the connection's own, or the call's `graph`. */
  graph: string | undefined;
  /** The request's own fields. */
  request: object;
  /** The idempotency key the write sends. The preview names it and the write must repeat it. */
  key: string;
  /** The state a preview read and the server checks (dataset version or reviewed import window). */
  pin?: object;
}

/**
 * The confirm value of a write: `cf_` and 24 hex of everything in {@link ConfirmBinding}.
 * `dry_run` and `detail` are not part of it. A different environment (account, stack id,
 * endpoint or slug), graph, request, key or pin is another value.
 */
export function confirmValue(binding: ConfirmBinding): string {
  const digest = createHash("sha256")
    .update(
      stable({
        v: 2,
        action: binding.action,
        scope: {
          account: binding.scope.account ?? null,
          environment_id: binding.scope.environmentId ?? null,
          environment: binding.scope.environment ?? null,
          endpoint: binding.scope.endpoint,
        },
        graph: binding.graph ?? null,
        request: binding.request,
        key: binding.key,
        pin: binding.pin ?? null,
      }),
    )
    .digest("hex");
  return `cf_${digest.slice(0, 24)}`;
}

/**
 * The environment of a write, for the confirm value and for a question: what the host verified
 * (`confirmScope`), else the client's trusted endpoint and its environment. Never a tool
 * argument. `replayEnvironment` is the host's `environment` argument that a replay of the
 * call must carry (the directory connector reads it to pick the environment).
 */
export interface WriteBinding {
  scope: McpConfirmScope | undefined;
  replayEnvironment?: string;
}

export function writeBinding(
  client: LbbClient,
  options: {
    confirmScope?: McpConfirmScope;
    environmentArgument?: string;
    consoleEnvironment?: string;
  },
): WriteBinding {
  const replayEnvironment =
    options.environmentArgument && options.consoleEnvironment
      ? options.consoleEnvironment
      : undefined;
  if (options.confirmScope)
    return { scope: options.confirmScope, replayEnvironment };
  const endpoint = (client as { endpointUrl?: unknown }).endpointUrl;
  if (typeof endpoint !== "string" || endpoint === "")
    return { scope: undefined, replayEnvironment };
  // The stack: the client's own scope, else the host's setting, else what the endpoint's host names
  // (`<tenant>--<stack>.db…`). All three are the server's own configuration, never a tool argument.
  const scoped = (client as { environmentSlug?: unknown }).environmentSlug;
  const environment =
    typeof scoped === "string"
      ? scoped
      : (options.consoleEnvironment ?? environmentOfEndpoint(endpoint));
  return {
    scope: {
      endpoint,
      ...(environment ? { environment } : {}),
    },
    replayEnvironment,
  };
}

/** The environment of a write, or the refusal when the server could not resolve one. */
export function requireScope(binding: WriteBinding): McpConfirmScope {
  if (!binding.scope)
    throw new ToolError(
      "environment_unresolved",
      "This connection's environment could not be resolved (the client has no endpoint), so a confirmation cannot name it and nothing was sent. Use the TypeScript or Python SDK or the console for this write.",
    );
  return binding.scope;
}

/** The environment in a question for a person: the slug and the endpoint host, never a credential. */
export function scopeLabel(scope: McpConfirmScope): string {
  let host = scope.endpoint;
  try {
    host = new URL(scope.endpoint).host;
  } catch {
    // The endpoint is shown as it is.
  }
  const shownHost = host.replace(/[^\w.:-]/g, "?");
  return scope.environment
    ? `environment "${scope.environment.replace(/[^\w.-]/g, "?")}" (${shownHost})`
    : `the server at ${shownHost}`;
}

/** The `environment` argument that a replay of a call carries, when the host reads one. */
export function replayScope(binding: WriteBinding): Record<string, unknown> {
  return binding.replayEnvironment
    ? { environment: binding.replayEnvironment }
    : {};
}

/** Whether a call previews: `dry_run` is true unless the call says false. */
export function isPreview(dryRun: boolean | undefined): boolean {
  return dryRun !== false;
}

/** Refuse a write that does not carry the confirm value of its own preview. */
export function requireConfirm(
  action: string,
  given: string | undefined,
  expected: string,
): void {
  if (given === undefined)
    throw new BadArgument(
      `${action} with dry_run false needs confirm: call ${action} first with dry_run true (the default), show the person what it would do and ask, then repeat the call with dry_run false and the confirm value of that preview`,
      "confirm",
    );
  if (given !== expected)
    throw new BadArgument(
      `confirm does not match this request: it names a request that differs in some field. Run the preview of this exact request (dry_run true) and use its confirm value`,
      "confirm",
    );
}
