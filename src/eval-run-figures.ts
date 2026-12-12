// The figures of GPU runs for an agent: money with its currency, durations, the cost of a run, whether a
// trained model can run, and one page of a run's log that never loses a line without saying so.
//
// The server writes every amount twice: `eur_per_hour`, `max_eur`, `reserved_eur` and `charged_eur` hold an
// amount of the currency of the account's prepaid balance (dollars on a USD account), and `per_hour`,
// `max_cost`, `reserved` and `charged` are the same amounts as `{amount, currency}`. A twin is absent when the
// server could not read the currency in time. These helpers show the twin when there is one and the old field
// when there is not, so an agent always shows the user a figure with its currency, or says that it has none.
import type { Schemas } from "@littlebigbrain/client";
import { HARD_OUTPUT_CHARS } from "./tool-contracts.js";
import { normalizeDetail } from "./tool-runtime.js";

type Money = Schemas["Money"];
type LogLine = Schemas["EvalBoxArmLogLine"];

/** The amount of money as text, at most `decimals` decimals and at least two: `0.7134`, `10.00`. */
function amountText(value: number, decimals: number): string {
  const text = value.toFixed(decimals);
  return decimals > 2 ? text.replace(/(\.\d{2}\d*?)0+$/, "$1") : text;
}

/**
 * An amount with its currency: `10.00 EUR`. `twin` is the `{amount, currency}` of the server, `amount` the
 * number of the old `*_eur` field. With neither the answer is `undefined`. With only the old field the amount
 * is shown with a note that its currency is the account's, because the name says EUR and a USD account
 * holds dollars.
 */
export function moneyText(
  twin: Money | null | undefined,
  amount: number | null | undefined,
  decimals = 2,
): string | undefined {
  if (twin && typeof twin.amount === "number")
    return `${amountText(twin.amount, decimals)} ${String(twin.currency).toUpperCase()}`;
  if (typeof amount === "number")
    return `${amountText(amount, decimals)} (currency of the account's prepaid balance; the server did not name it)`;
  return undefined;
}

/** A price an hour: four decimals at most, as the server rounds it. */
export function perHourText(
  twin: Money | null | undefined,
  amount: number | null | undefined,
): string | undefined {
  const text = moneyText(twin, amount, 4);
  return text === undefined ? undefined : `${text} per hour`;
}

/** Seconds as words: `about 14 min 20 s (860 s)`. */
export function durationText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `about ${total} s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const parts = [
    ...(hours ? [`${hours} h`] : []),
    ...(minutes ? [`${minutes} min`] : []),
    ...(!hours && rest ? [`${rest} s`] : []),
  ];
  return `about ${parts.join(" ")} (${total} s)`;
}

/** What a run costs and holds, as text with the currency. Only what the run has is in the answer. */
export interface RunCost {
  price_per_hour?: string;
  max_cost?: string;
  reserved?: string;
  charged?: string;
  gpu_time?: string;
}

/** The run fields the cost reads; a run of an arm, of a model and a row of `gpu_runs` have them. */
interface RunMoney {
  quote?: {
    eur_per_hour?: number;
    per_hour?: Money | null;
  } | null;
  max_eur?: number | null;
  max_cost?: Money | null;
  reserved_eur?: number | null;
  reserved?: Money | null;
  charged_eur?: number | null;
  charged?: Money | null;
  gpu_seconds?: number | null;
}

/** The cost of a run: price, the most it can charge, the hold, what it charged and the time the GPU was held. */
export function runCost(run: RunMoney | null | undefined): RunCost {
  if (!run) return {};
  const cost: RunCost = {
    price_per_hour: perHourText(run.quote?.per_hour, run.quote?.eur_per_hour),
    max_cost: moneyText(run.max_cost, run.max_eur),
    reserved: moneyText(run.reserved, run.reserved_eur),
    charged: moneyText(run.charged, run.charged_eur),
    gpu_time:
      typeof run.gpu_seconds === "number"
        ? durationText(run.gpu_seconds)
        : undefined,
  };
  return Object.fromEntries(
    Object.entries(cost).filter(([, value]) => value !== undefined),
  ) as RunCost;
}

/** The estimate of a run, in the words an agent shows the user before it spends money. */
export interface EstimateFigures {
  duration: string;
  price_per_hour: string | undefined;
  max_cost: string | undefined;
  quote_locked_until: string;
}

interface Estimate {
  seconds: number;
  quote: {
    eur_per_hour: number;
    locked_until: string;
    per_hour?: Money | null;
  };
  max_eur: number;
  max_cost?: Money | null;
}

/** The figures of an estimate: seconds, the price an hour, `max_cost`, and when the quote's price stops holding. */
export function estimateFigures(estimate: Estimate): EstimateFigures {
  return {
    duration: durationText(estimate.seconds),
    price_per_hour: perHourText(
      estimate.quote.per_hour,
      estimate.quote.eur_per_hour,
    ),
    max_cost: moneyText(estimate.max_cost, estimate.max_eur),
    quote_locked_until: estimate.quote.locked_until,
  };
}

/** A GPU type with its price as text. */
export function gpuWithPrice<
  T extends {
    price: { eur_per_hour: number; per_hour?: Money | null };
  },
>(gpu: T) {
  return {
    ...gpu,
    price_text: perHourText(gpu.price.per_hour, gpu.price.eur_per_hour),
  };
}

/** The statuses after which a training run does not change. */
const ENDED = new Set(["done", "failed", "cancelled"]);

/** Whether a status of a run is one of the three that end it. */
export function isEnded(status: string | null | undefined): boolean {
  return typeof status === "string" && ENDED.has(status);
}

/** A row of `run_models`, or a trained model, with what an agent needs to pick the right use of it. */
interface ModelRow {
  id: string;
  task?: string;
  source?: string | null;
  status?: string | null;
}

/**
 * Whether a model can run as the `model` of a GPU run, with the reason when it cannot. A trained model can run
 * only when its training run is `done`: a model that is `queued`, `running`, `failed` or `cancelled` has no
 * weights to run. A model that ran outside LBB (`source` `external`, task `external`, whatever its status:
 * `planned`, `running`, `done`, `failed` or `stopped`) is a record: LBB has no weights of it that it can run. A
 * recipe (task `train`) trains a model and is not run itself. A model the operator lets people run (task
 * `detect`, no `source`) can run.
 */
export function runnableOf(model: ModelRow): {
  runnable: boolean;
  not_runnable_because?: string;
} {
  if (model.source === "external" || model.task === "external")
    return {
      runnable: false,
      not_runnable_because:
        "it ran outside LBB and has no weights LBB can run, so do not pass it as run.model.",
    };
  if (model.source === "trained") {
    const status = model.status ?? "unknown";
    if (status === "done") return { runnable: true };
    if (status === "failed" || status === "cancelled")
      return {
        runnable: false,
        not_runnable_because: `its training run ${status}: it made no weights, so do not pass it as run.model. lbb_evals_manage model_continue may start a new model from its last checkpoint.`,
      };
    return {
      runnable: false,
      not_runnable_because: `its training run is ${status}: it has no weights yet. Poll model_get until status is done.`,
    };
  }
  if (model.task === "train")
    return {
      runnable: false,
      not_runnable_because:
        "a recipe trains a model; pass it as recipe to model_estimate and model_train, not as run.model",
    };
  return { runnable: true };
}

/** A row of `run_models` with `runnable` and, for a model that cannot run, why. */
export function withRunnable<T extends ModelRow>(model: T) {
  return { ...model, ...runnableOf(model) };
}

/** What a server page of a run's log is, and what this tool shows of it. */
interface LogsPage {
  object?: string;
  data: LogLine[];
  has_more: boolean;
  next_cursor?: string | null;
  status: string;
}

/** The lines of a page that were left out, as positions among the lines of the page, from and to included. */
export interface OmittedRange {
  from: number;
  to: number;
}

/** The characters the answer keeps free for what the tool adds around the page: its summary and its console link. */
const LOG_MARGIN = 1_024;

/** The most characters of an `info` line, by detail. A `warn` or `error` line keeps all it has (the server cuts one at 4,096). */
function infoChars(detail: string | undefined): number {
  switch (normalizeDetail(detail)) {
    case "full":
      return 4_096;
    case "standard":
      return 1_000;
    default:
      return 500;
  }
}

/** Positions as ranges: `[1, 2, 3, 7]` is `[{from: 1, to: 3}, {from: 7, to: 7}]`. */
function rangesOf(positions: number[]): OmittedRange[] {
  const ranges: OmittedRange[] = [];
  for (const position of [...positions].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last.to === position - 1) last.to = position;
    else ranges.push({ from: position, to: position });
  }
  return ranges;
}

/**
 * One page of the log of a run (`model_logs`, `box_run_logs`) for an agent. The server answers up to 200 lines
 * and a `next_cursor` that points after the LAST line of the page, so the page must reach the agent whole: a
 * detail level that cut it to its first lines would lose the rest, and the last lines are the ones that say
 * why a run failed. Every line is shown, an `info` line cut at a number of characters by detail
 * (`... [truncated N chars]`). A page over the output budget keeps every `warn` and `error` line and the
 * first and last lines, and drops `info` lines from the middle outward; the answer says which positions it
 * dropped (`omitted`), and `n` is the position of each line shown in the page. `next_cursor` is passed as the
 * server gave it: the run goes on after this page, and the last page has one too, so a follower asks again
 * with it until `final` is true and `has_more` is false.
 */
export function logsPage(page: LogsPage, detail: string | undefined) {
  const infoMax = infoChars(detail);
  const lines = page.data.map((line, n) => ({
    n,
    ...line,
    text:
      line.level === "info" && line.text.length > infoMax
        ? `${line.text.slice(0, infoMax)}... [truncated ${line.text.length - infoMax} chars]`
        : line.text,
  }));
  const final = isEnded(page.status);
  const dropped = new Set<number>();
  const answer = () => {
    const shown = lines.filter((line) => !dropped.has(line.n));
    const omitted = rangesOf([...dropped]);
    const where = omitted
      .map((range) =>
        range.from === range.to ? `${range.from}` : `${range.from}-${range.to}`,
      )
      .join(", ");
    return {
      object: page.object ?? "list",
      status: page.status,
      final,
      has_more: page.has_more,
      // The server sets it on the last page too: a follower asks again with it.
      next_cursor: page.next_cursor ?? undefined,
      lines: {
        in_page: lines.length,
        shown: shown.length,
        ...(omitted.length ? { omitted } : {}),
      },
      data: shown,
      note: `${omitted.length ? `This page had ${lines.length} lines and the answer shows ${shown.length}: the info lines at positions ${where} were left out to fit the output. Every warn and error line is shown, and n is a line's position in the page. ` : ""}next_cursor continues after the last line of this page, and the last page has one too: ask again with it to follow the run${final ? "; the run has ended, so when has_more is false there is nothing more to read" : ""}.`,
    };
  };
  // The size of the whole answer as the tool writes it: the page, indented, with room for the fields around it.
  const fits = () =>
    JSON.stringify({ data: answer() }, null, 2).length <=
    HARD_OUTPUT_CHARS - LOG_MARGIN;
  if (!fits()) {
    // The `info` lines go first, from the middle of the page outward: the head says how the run began and the tail says where it is.
    const middle = (lines.length - 1) / 2;
    const infoFirst = lines
      .filter((line) => line.level === "info")
      .sort(
        (a, b) => Math.abs(a.n - middle) - Math.abs(b.n - middle) || a.n - b.n,
      );
    // One line at a time: a page is 200 lines at most.
    for (const line of infoFirst) {
      if (fits()) break;
      dropped.add(line.n);
    }
    // Only `warn` and `error` lines are left over the budget: the oldest go, the newest stay.
    for (const line of lines) {
      if (fits()) break;
      dropped.add(line.n);
    }
  }
  return answer();
}
