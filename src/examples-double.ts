// An in-memory double of the examples routes, for the tests of the examples
// tools. It answers the shapes of `docs/architecture/examples-api.md` for the
// routes of the first server leg (datasets, profile, report, examples, history,
// judgments, adjudicate) and the Files list. It is not a server: it checks only
// what a test needs (the flag, `expected_rev`, the example limit, the delete).
// Not part of the published package (`tsconfig.build.json` leaves it out).
import { createHash } from "node:crypto";
import type { FetchLike } from "@littlebigbrain/client";

type Json = Record<string, any>;

export interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  body: any;
  key: string | undefined;
}

interface DatasetState {
  record: Json;
  examples: Map<string, Json>;
  /** The adjudication of an example by key, as the seed gives it. */
  adjudication: Map<string, Json>;
  /** Examples an owner pick settled: they stay in the disagree queue as resolved. */
  settled: Set<string>;
}

const hex = (value: unknown, length: number) =>
  createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, length);

export const PLANS = "ds_1765263000000a1b2c3d4e5f6";
export const SHELF = "ds_1765263100000b2c3d4e5f6a7";
export const BOXES = "ds_1765263200000c3d4e5f6a7b8";

const exampleId = (ds: string, key: string) => `ex_${hex([ds, key], 24)}`;

/** A plan profile: two raters, blind, majority; labels with polylines and points. */
export const PLAN_PROFILE: Json = {
  v: 1,
  slots: [{ name: "page", type: "image", required: true }],
  labels: [
    { name: "Flow", selectors: ["polyline"], slot: "page" },
    { name: "Return", selectors: ["polyline"], slot: "page" },
    { name: "Valve", selectors: ["point", "box"], slot: "page" },
  ],
  properties: [{ name: "size", type: "text", labels: ["Flow", "Return"] }],
  contexts: ["scale"],
  raters: { count: 2, blind: true, adjudication: "majority" },
  independence: "root_asset",
  tasks: [
    {
      id: "trace",
      given: ["page", "context:scale"],
      target: { labels: ["Flow", "Return", "Valve"] },
      private: [],
      scorers: [{ id: "lines" }],
      projection: "annotate/1",
    },
  ],
};

/** A shelf profile: boxes of brands, one rater. Nothing in the tools may lean on plans. */
export const SHELF_PROFILE: Json = {
  v: 1,
  slots: [{ name: "photo", type: "image", required: true }],
  labels: [
    { name: "Cola", selectors: ["box"], slot: "photo" },
    { name: "Juice", selectors: ["box"], slot: "photo" },
  ],
  properties: [{ name: "brand", type: "text", labels: ["Cola", "Juice"] }],
  raters: { count: 1, blind: false, adjudication: "none" },
  independence: "explicit",
  tasks: [
    {
      id: "detect",
      given: ["photo"],
      target: { labels: ["Cola", "Juice"] },
      private: [],
      scorers: [{ id: "detect" }],
      projection: "detect/1",
    },
  ],
};

const annotation = (
  id: string,
  label: string,
  t: string,
  v: unknown,
  extra: Json = {},
) => ({
  id,
  target: { slot: "page" },
  body: { kind: "label", label },
  selector: { t, v },
  stance: "gold",
  agent: "account:7",
  ...extra,
});

/** The seed: plans with judgments, shelf photos, and a boxes dataset (read only). */
function seed(): Map<string, DatasetState> {
  const state = new Map<string, DatasetState>();
  const plan03 = {
    key: "plan-03-p0",
    status: "done",
    group: "Level 0",
    labelled_for: ["Flow", "Return", "Valve"],
    position: 1,
    slots: [
      {
        name: "page",
        file: "0251ceacc2f342a205d181aaf42bbc4af61591b68098e6b1e8cad05e5d0b40d3",
        width: 4967,
        height: 7022,
        media: "image/png",
      },
    ],
    annotations: [
      {
        id: "g-scale",
        target: { slot: "page" },
        body: { kind: "scale", per_px: 16.933, unit: "mm" },
        selector: { t: "box", v: [200, 300, 4800, 6800] },
        stance: "context",
        agent: "account:7",
      },
      annotation(
        "g-f1",
        "Flow",
        "polyline",
        [
          [812.4, 1020],
          [812.4, 2210.5],
        ],
        {
          properties: { size: "DN 25" },
          agent: "system:adjudication",
          derived_from: ["j42-f1", "j57-f1"],
          adjudication: "majority",
        },
      ),
      annotation("g-v1", "Valve", "point", [900.25, 1500.75]),
    ],
    judgments: [
      annotation(
        "j42-f1",
        "Flow",
        "polyline",
        [
          [812.4, 1020],
          [812.4, 2210.5],
        ],
        {
          stance: "judgment",
          agent: "account:42",
        },
      ),
      annotation(
        "j57-f1",
        "Flow",
        "polyline",
        [
          [812.4, 1020],
          [812.4, 2210.5],
        ],
        {
          stance: "judgment",
          agent: "account:57",
        },
      ),
      annotation(
        "j42-r2",
        "Return",
        "polyline",
        [
          [100.5, 100],
          [100.5, 900],
        ],
        {
          stance: "judgment",
          agent: "account:42",
        },
      ),
      annotation(
        "j57-r2",
        "Return",
        "polyline",
        [
          [100.5, 100],
          [140.5, 900],
        ],
        {
          stance: "judgment",
          agent: "account:57",
        },
      ),
    ],
  };
  const plan01 = {
    key: "plan-01-p0",
    status: "todo",
    labelled_for: [],
    position: 0,
    slots: [
      {
        name: "page",
        file: "a".repeat(64),
        width: 2000,
        height: 3000,
        media: "image/png",
      },
    ],
    annotations: [],
    judgments: [],
  };
  const plan02 = {
    key: "plan-02-p0",
    status: "done",
    labelled_for: ["Flow"],
    position: 2,
    slots: [
      {
        name: "page",
        file: "b".repeat(64),
        width: 2000,
        height: 3000,
        media: "image/png",
      },
    ],
    annotations: [
      annotation(
        "g-f9",
        "Flow",
        "polyline",
        [
          [5, 5],
          [5, 90],
        ],
        { uncertain: true },
      ),
    ],
    judgments: [],
  };
  state.set(PLANS, {
    record: {
      id: PLANS,
      object: "eval_dataset",
      created: "2026-12-09T10:00:00Z",
      name: "Heating plans",
      kind: "examples",
      item_count: 0,
      storage: "graph",
      profile: PLAN_PROFILE,
      profile_rev: 1,
      origin: { kind: "synthetic" },
    },
    examples: new Map(
      [plan01, plan02, plan03].map((example) => [example.key, example as Json]),
    ),
    adjudication: new Map([
      [
        "plan-03-p0",
        {
          mode: "majority",
          raters: 2,
          items: [
            {
              result: "decisive",
              label: "Flow",
              judgments: ["j42-f1", "j57-f1"],
              gold: "g-f1",
            },
            {
              result: "undecided",
              label: "Return",
              judgments: ["j42-r2", "j57-r2"],
            },
          ],
          resolved: false,
        },
      ],
    ]),
    settled: new Set(),
  });
  const shelves = ["shelf-a", "shelf-b"].map((key, position) => ({
    key,
    status: position === 0 ? "done" : "todo",
    group: key === "shelf-a" ? "store-1" : "store-2",
    labelled_for: ["Cola", "Juice"],
    position,
    slots: [
      {
        name: "photo",
        file: (position === 0 ? "c" : "d").repeat(64),
        width: 1200,
        height: 800,
        media: "image/jpeg",
      },
    ],
    annotations:
      position === 0
        ? [
            {
              id: "b1",
              target: { slot: "photo" },
              body: { kind: "label", label: "Cola" },
              selector: { t: "box", v: [10, 20, 110, 220] },
              stance: "gold",
              agent: "key:1",
              properties: { brand: "Fizz" },
            },
          ]
        : [],
    judgments: [],
  }));
  state.set(SHELF, {
    record: {
      id: SHELF,
      object: "eval_dataset",
      created: "2026-12-09T10:05:00Z",
      name: "Shelf photos",
      kind: "examples",
      item_count: 0,
      storage: "graph",
      profile: SHELF_PROFILE,
      profile_rev: 1,
      origin: { kind: "public_permissive" },
    },
    examples: new Map(shelves.map((example) => [example.key, example as Json])),
    adjudication: new Map(),
    settled: new Set(),
  });
  state.set(BOXES, {
    record: {
      id: BOXES,
      object: "eval_dataset",
      created: "2026-12-09T10:10:00Z",
      name: "Old boxes",
      kind: "boxes",
      item_count: 12,
      storage: "graph",
    },
    examples: new Map(),
    adjudication: new Map(),
    settled: new Set(),
  });
  return state;
}

/** A File as `GET /v1/files` lists it, without `uploaded_at`. */
export interface DoubleFile {
  sha256: string;
  name: string;
  content_type: string;
  bytes: number;
}

const FILES: DoubleFile[] = [
  {
    sha256: "0251ceacc2f342a205d181aaf42bbc4af61591b68098e6b1e8cad05e5d0b40d3",
    name: "plan-03.png",
    content_type: "image/png",
    bytes: 1_200_000,
  },
  {
    sha256: "a".repeat(64),
    name: "plan-01.png",
    content_type: "image/png",
    bytes: 900_000,
  },
  {
    sha256: "e".repeat(64),
    name: "contract.pdf",
    content_type: "application/pdf",
    bytes: 5_400_000,
  },
  {
    sha256: "f".repeat(64),
    name: "spec.pdf",
    content_type: "application/pdf",
    bytes: 700_000,
  },
];

export interface ExamplesDouble {
  fetch: FetchLike;
  /** Every request, in order. */
  seen: Seen[];
  /** The datasets by id. */
  datasets: Map<string, DatasetState>;
  /**
   * The Files `GET /v1/files` lists, in the order it lists them. The route pages them by `limit`
   * (default 1,000) and `after` (the `next` it answered), and answers `next: null` after the last.
   */
  files: DoubleFile[];
  /**
   * While false, as on a server whose `LBB_EXAMPLES_DATASETS` is off: every examples route
   * answers 409 `examples_not_enabled`, a list leaves out the examples datasets, and a read of
   * one answers the same 409.
   */
  enabled: boolean;
  /** While true, as on a server of an older version: no examples route exists (404 `no route for …`). */
  noRoutes: boolean;
  /** The next answer of a route, instead of the double's own: [method path] -> error. */
  refuse: Map<string, { status: number; error: Json }>;
  /** The capabilities `GET /version` lists; a server of an older version (`noRoutes`) lists none. */
  capabilities: string[];
  /**
   * The measurements a test sets, by `<dataset id>:<measurement id>`: the whole answer of the
   * route without its paging fields. The double pages `groups` by `limit` and `cursor` (`m1.<offset>`)
   * and answers the `csv` the test set for `format=measurements_csv`, unchanged.
   */
  measurements: Map<string, Json>;
  commit: number;
}

/** The offset a `GET /v1/files` cursor (`fl.<offset>`) names, or undefined for any other text. */
function cursorOffset(cursor: string): number | undefined {
  const match = /^fl\.(\d+)$/.exec(cursor);
  return match ? Number(match[1]) : undefined;
}

export function examplesDouble(): ExamplesDouble {
  const double: ExamplesDouble = {
    seen: [],
    datasets: seed(),
    files: [...FILES],
    enabled: true,
    noRoutes: false,
    refuse: new Map(),
    capabilities: ["evals_measurements_v1"],
    measurements: new Map(),
    commit: 40,
    fetch: async () => {
      throw new Error("replaced below");
    },
  };

  const answer = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    text: async () => JSON.stringify(body),
  });
  const error = (
    status: number,
    code: string,
    message: string,
    extra: Json = {},
  ) =>
    answer(status, {
      error: {
        type: status === 409 ? "conflict_error" : "invalid_request_error",
        code,
        message,
        param: null,
        request_id: "req_test",
        doc_url: `https://docs.littlebigbrain.com/sdks/errors/#${code}`,
        ...extra,
      },
    });

  const revOf = (example: Json) =>
    `rv_${hex({ ...example, judgments: undefined }, 24)}`;
  const summaryOf = (ds: DatasetState, example: Json) => {
    const adjudication = ds.adjudication.get(example.key);
    return {
      id: exampleId(ds.record.id, example.key),
      key: example.key,
      status: example.status,
      ...(example.split ? { split: example.split } : {}),
      ...(example.group ? { group: example.group } : {}),
      position: example.position ?? 0,
      annotations: (example.annotations ?? []).length,
      judgments: (example.judgments ?? []).length,
      uncertain: (example.annotations ?? []).some((a: Json) => a.uncertain),
      ...(adjudication ? { resolved: adjudication.resolved } : {}),
    };
  };
  const inQueue = (
    ds: DatasetState,
    example: Json,
    queue: string,
    resolved?: string,
  ) => {
    const adjudication = ds.adjudication.get(example.key);
    const undecided =
      ds.settled.has(example.key) ||
      adjudication?.items.some((item: Json) => item.result === "undecided");
    switch (queue) {
      case "todo":
        return example.status === "todo" || example.status === "in_progress";
      case "disagree":
        return resolved === "true"
          ? Boolean(undecided) && adjudication?.resolved === true
          : Boolean(undecided) && adjudication?.resolved !== true;
      case "uncertain":
        return (example.annotations ?? []).some((a: Json) => a.uncertain);
      case "audit":
        return example.status === "done";
      default:
        return false;
    }
  };
  const labelsOf = (ds: DatasetState) =>
    ((ds.record.profile?.labels ?? []) as Json[]).map((label, index) => ({
      code: index + 1,
      name: label.name,
      selectors: label.selectors ?? [],
    }));
  const countsOf = (ds: DatasetState) => {
    const by_status: Record<string, number> = {
      todo: 0,
      in_progress: 0,
      done: 0,
      skipped: 0,
    };
    const by_split: Record<string, number> = {
      train: 0,
      val: 0,
      test: 0,
      holdout: 0,
      unassigned: 0,
    };
    for (const example of ds.examples.values()) {
      by_status[example.status] = (by_status[example.status] ?? 0) + 1;
      by_split[example.split ?? "unassigned"] += 1;
    }
    return { examples: ds.examples.size, by_status, by_split };
  };

  double.fetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const query = Object.fromEntries(url.searchParams);
    double.seen.push({
      method,
      path: url.pathname,
      query,
      body,
      key: init?.headers?.["idempotency-key"],
    });
    const forced = double.refuse.get(`${method} ${url.pathname}`);
    if (forced) {
      double.refuse.delete(`${method} ${url.pathname}`);
      return answer(forced.status, { error: forced.error });
    }
    if (method === "GET" && url.pathname === "/version")
      return answer(200, {
        version: "2026-10-27",
        capabilities: double.noRoutes ? [] : double.capabilities,
        git_commit: "test",
        built_at: "test",
        persisted_format: "test",
      });
    const examplesRoute =
      url.pathname.startsWith("/v1/evals/examples") ||
      url.pathname === "/v1/evals/measurements" ||
      url.pathname === "/v1/evals/datasets/profile" ||
      url.pathname === "/v1/evals/datasets/report";
    if (examplesRoute && double.noRoutes)
      return answer(404, {
        error: {
          type: "invalid_request_error",
          code: "not_found",
          message: `no route for ${url.pathname}`,
          param: null,
          request_id: "req_test",
          doc_url: "https://docs.littlebigbrain.com/sdks/errors/#not_found",
        },
      });
    if (examplesRoute && !double.enabled)
      return error(
        409,
        "examples_not_enabled",
        "examples datasets are off on this server (LBB_EXAMPLES_DATASETS), so every examples route answers 409 examples_not_enabled",
      );

    const datasetOf = (id: string | undefined) =>
      id ? double.datasets.get(id) : undefined;

    // ---- Files
    if (method === "GET" && url.pathname === "/v1/files") {
      const limit = Number(query.limit ?? 1000);
      const start = query.after === undefined ? 0 : cursorOffset(query.after);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
        return error(400, "invalid_request", "limit must be 1 to 1000", {
          param: "limit",
        });
      if (start === undefined)
        return error(400, "invalid_request", "after is not a cursor", {
          param: "after",
        });
      const page = double.files.slice(start, start + limit);
      const end = start + page.length;
      return answer(200, {
        files: page.map((file) => ({
          ...file,
          uploaded_at: "2026-12-09T09:00:00Z",
        })),
        next: end < double.files.length ? `fl.${end}` : null,
      });
    }

    // ---- datasets
    if (url.pathname === "/v1/evals/datasets") {
      if (method === "GET") {
        // A list shows the records without `counts`; the record of the double holds none.
        // While the flag is off it leaves out the examples datasets, as the server does.
        const rows = [...double.datasets.values()]
          .map((ds) => ds.record)
          .filter((record) => double.enabled || record.kind !== "examples");
        return answer(200, { object: "list", data: rows, has_more: false });
      }
      if (method === "POST") {
        if (body.kind === "examples") {
          if (double.noRoutes)
            return error(400, "invalid_request", "unknown dataset kind", {
              param: "kind",
            });
          if (!double.enabled)
            return error(
              409,
              "examples_not_enabled",
              "examples datasets are off on this server (LBB_EXAMPLES_DATASETS), so every examples route answers 409 examples_not_enabled",
            );
          if ((body.template === undefined) === (body.profile === undefined))
            return error(400, "invalid_request", "give template or profile", {
              param: "template",
            });
          const profile =
            body.profile ??
            (body.template === "pref.pairs"
              ? {
                  ...SHELF_PROFILE,
                  labels: [],
                  raters: { count: 3, blind: true, adjudication: "majority" },
                }
              : body.template === "vision.measure"
                ? PLAN_PROFILE
                : undefined);
          if (!profile)
            return error(
              400,
              "invalid_request",
              `unknown template ${body.template}`,
              { param: "template" },
            );
          const id = `ds_${hex(body.name, 24)}`;
          const record = {
            id,
            object: "eval_dataset",
            created: "2026-12-09T11:00:00Z",
            name: body.name,
            kind: "examples",
            item_count: 0,
            storage: "graph",
            profile,
            profile_rev: 1,
            origin: body.origin ?? { kind: "upload" },
          };
          const ds: DatasetState = {
            record,
            examples: new Map(),
            adjudication: new Map(),
            settled: new Set(),
          };
          double.datasets.set(id, ds);
          return answer(200, { ...record, counts: countsOf(ds) });
        }
        return error(
          400,
          "invalid_request",
          "this double creates examples datasets only",
        );
      }
      if (method === "DELETE") {
        const ds = datasetOf(query.id);
        if (!ds) return error(404, "not_found", "no such dataset");
        double.datasets.delete(query.id!);
        return answer(200, {
          id: query.id,
          object: "eval_dataset",
          deleted: true,
        });
      }
    }
    if (method === "GET" && url.pathname === "/v1/evals/datasets/get") {
      const ds = datasetOf(query.id);
      if (!ds) return error(404, "not_found", "no such dataset");
      const kind = ds.record.kind;
      if (kind !== "examples") return answer(200, ds.record);
      if (!double.enabled)
        return error(
          409,
          "examples_not_enabled",
          "examples datasets are off on this server (LBB_EXAMPLES_DATASETS), so every examples route answers 409 examples_not_enabled",
        );
      return answer(200, { ...ds.record, counts: countsOf(ds) });
    }
    if (method === "GET" && url.pathname === "/v1/evals/datasets/report") {
      const ds = datasetOf(query.id);
      if (!ds) return error(404, "not_found", "no such dataset");
      const all = [...ds.examples.values()];
      const judged = all.filter(
        (example) => (example.judgments ?? []).length > 0,
      );
      const items = [...ds.adjudication.values()].flatMap(
        (adjudication) => adjudication.items,
      );
      const withMajority = items.filter(
        (item: Json) => item.result !== "undecided",
      ).length;
      return answer(200, {
        object: "examples_report",
        dataset: ds.record.id,
        profile_rev: ds.record.profile_rev,
        counts: countsOf(ds),
        queues: {
          todo: all.filter((example) => inQueue(ds, example, "todo")).length,
          disagree: all.filter((example) => inQueue(ds, example, "disagree"))
            .length,
          uncertain: all.filter((example) => inQueue(ds, example, "uncertain"))
            .length,
          audit: all.filter((example) => inQueue(ds, example, "audit")).length,
          proposals: 0,
        },
        agreement: {
          examples_judged: judged.length,
          items: items.length,
          with_majority: withMajority,
          ...(items.length > 0
            ? { share_with_majority: withMajority / items.length }
            : {}),
          examples_all_items_with_majority: judged.filter(
            (example) =>
              !ds.adjudication
                .get(example.key)
                ?.items.some((item: Json) => item.result === "undecided"),
          ).length,
          judgments: judged.reduce(
            (sum, example) => sum + (example.judgments ?? []).length,
            0,
          ),
          abstain: 0,
          tie: 0,
        },
        labels: labelsOf(ds),
      });
    }
    if (method === "POST" && url.pathname === "/v1/evals/datasets/profile") {
      const ds = datasetOf(body.id);
      if (!ds) return error(404, "not_found", "no such dataset");
      if (body.expected_rev !== ds.record.profile_rev)
        return error(409, "example_rev_mismatch", "the profile changed", {
          param: "expected_rev",
        });
      const removed = ((ds.record.profile.labels ?? []) as Json[]).filter(
        (label) =>
          !((body.profile.labels ?? []) as Json[]).some(
            (next) => next.name === label.name,
          ),
      );
      const inUse: Record<string, number> = {};
      for (const label of removed) {
        const used = [...ds.examples.values()].filter((example) =>
          (example.annotations ?? []).some(
            (a: Json) => a.body?.label === label.name,
          ),
        ).length;
        if (used > 0) inUse[label.name] = used;
      }
      if (Object.keys(inUse).length > 0)
        return error(
          409,
          "profile_in_use",
          "saved annotations use a removed label",
          {
            details: { labels: inUse },
          },
        );
      ds.record.profile = body.profile;
      ds.record.profile_rev += 1;
      return answer(200, { ...ds.record, counts: countsOf(ds) });
    }

    // ---- examples
    if (url.pathname === "/v1/evals/examples") {
      if (method === "POST") {
        const ds = datasetOf(body.dataset);
        if (!ds) return error(404, "not_found", "no such dataset");
        if (body.examples.length > 50)
          return error(400, "invalid_request", "at most 50 examples");
        const results: Json[] = [];
        for (const write of body.examples as Json[]) {
          const existing = ds.examples.get(write.key);
          if (
            write.expected_rev !== undefined &&
            existing &&
            write.expected_rev !== revOf(existing)
          )
            return error(409, "example_rev_mismatch", "the example changed", {
              param: "expected_rev",
            });
          if (
            body.via === "mcp" &&
            (write.split === "test" || write.split === "holdout")
          )
            return error(400, "example_invalid", "the save breaks 1 rule", {
              details: [
                {
                  example: write.key,
                  path: "split",
                  message: "an agent may not write on a held-out example",
                  code: "agent_write_on_held_out",
                },
              ],
            });
          const labels = new Set(
            ((ds.record.profile.labels ?? []) as Json[]).map(
              (label) => label.name,
            ),
          );
          const unknown = (write.annotations ?? []).find(
            (a: Json) =>
              a.body?.label !== undefined && !labels.has(a.body.label),
          );
          if (unknown)
            return error(400, "example_invalid", "the save breaks 1 rule", {
              details: [
                {
                  example: write.key,
                  annotation: unknown.id,
                  path: "body.label",
                  message: "unknown label",
                  code: "label_unknown",
                },
              ],
            });
          let minted = 0;
          const annotations = (write.annotations ?? []).map((a: Json) => ({
            ...a,
            id: a.id ?? `an_${hex([write.key, minted++], 16)}`,
            stance: a.stance ?? "gold",
            agent: "key:7",
            ...(body.via ? { via: body.via } : {}),
          }));
          const stored: Json = {
            ...write,
            annotations,
            judgments: existing?.judgments ?? [],
          };
          delete stored.expected_rev;
          const before = existing ? revOf(existing) : undefined;
          ds.examples.set(write.key, stored);
          const rev = revOf(stored);
          results.push({
            key: write.key,
            id: exampleId(ds.record.id, write.key),
            outcome: !existing
              ? "created"
              : before === rev
                ? "unchanged"
                : "updated",
            rev,
            annotation_ids: annotations.map((a: Json) => a.id),
          });
        }
        double.commit += 1;
        return answer(200, {
          object: "example_save",
          dataset: ds.record.id,
          commit_seq: double.commit,
          results,
        });
      }
      if (method === "GET") {
        const ds = datasetOf(query.dataset);
        if (!ds) return error(404, "not_found", "no such dataset");
        let rows = [...ds.examples.values()].sort(
          (a, b) =>
            (a.position ?? 0) - (b.position ?? 0) || a.key.localeCompare(b.key),
        );
        if (query.status)
          rows = rows.filter((example) => example.status === query.status);
        if (query.split)
          rows = rows.filter(
            (example) => (example.split ?? "unassigned") === query.split,
          );
        if (query.label)
          rows = rows.filter((example) =>
            (example.annotations ?? []).some(
              (a: Json) => a.stance === "gold" && a.body?.label === query.label,
            ),
          );
        if (query.queue)
          rows = rows.filter((example) =>
            inQueue(ds, example, query.queue!, query.resolved),
          );
        const limit = Number(query.limit ?? 100);
        const offset = query.cursor ? Number(query.cursor) : 0;
        const page = rows.slice(offset, offset + limit);
        const more = offset + page.length < rows.length;
        return answer(200, {
          object: "example_list",
          dataset: ds.record.id,
          data: page.map((example) => summaryOf(ds, example)),
          has_more: more,
          ...(more ? { next_cursor: String(offset + page.length) } : {}),
        });
      }
      if (method === "DELETE") {
        const ds = datasetOf(query.dataset);
        if (!ds) return error(404, "not_found", "no such dataset");
        ds.examples.delete(query.example!);
        double.commit += 1;
        return answer(200, {
          id: exampleId(ds.record.id, query.example!),
          object: "example",
          deleted: true,
          commit_seq: double.commit,
        });
      }
    }
    if (method === "GET" && url.pathname === "/v1/evals/examples/get") {
      const ds = datasetOf(query.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const example = [...ds.examples.values()].find(
        (row) =>
          row.key === query.example ||
          exampleId(ds.record.id, row.key) === query.example,
      );
      if (!example) return error(404, "not_found", "no such example");
      const adjudication = ds.adjudication.get(example.key);
      const blind = ds.record.profile?.raters?.blind === true;
      return answer(200, {
        object: "example",
        dataset: ds.record.id,
        id: exampleId(ds.record.id, example.key),
        rev: revOf(example),
        commit_seq: double.commit,
        // A blind dataset answers only the caller's own judgments: the caller is account:42.
        example: {
          ...example,
          judgments: blind
            ? (example.judgments ?? []).filter(
                (j: Json) => j.agent === "account:42",
              )
            : (example.judgments ?? []),
        },
        files: (example.slots ?? [])
          .filter((slot: Json) => slot.file)
          .map((slot: Json) => {
            const file = FILES.find((f) => f.sha256 === slot.file);
            return {
              sha256: slot.file,
              ...(file ? { name: file.name, bytes: file.bytes } : {}),
            };
          }),
        ...(adjudication ? { adjudication } : {}),
      });
    }
    if (method === "GET" && url.pathname === "/v1/evals/examples/history") {
      const ds = datasetOf(query.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      return answer(200, {
        object: "example_history",
        dataset: ds.record.id,
        id: exampleId(ds.record.id, query.example!),
        commits: [
          { seq: 41, at: "2026-12-09T10:30:00Z", added: 12, removed: 0 },
          { seq: 40, at: "2026-12-09T10:00:00Z", added: 30, removed: 2 },
        ],
        has_more: false,
      });
    }
    if (method === "POST" && url.pathname === "/v1/evals/examples/adjudicate") {
      const ds = datasetOf(body.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const adjudication = ds.adjudication.get(body.example);
      if (!adjudication) return error(404, "not_found", "no judgments");
      if ((body.pick ?? []).length > 0) {
        adjudication.items = adjudication.items.map((item: Json) =>
          item.result === "undecided" &&
          item.judgments.some((id: string) => body.pick.includes(id))
            ? { ...item, result: "decisive", gold: `g-${item.label}` }
            : item,
        );
        adjudication.resolved = !adjudication.items.some(
          (item: Json) => item.result === "undecided",
        );
        ds.settled.add(body.example);
        double.commit += 1;
      }
      return answer(200, {
        object: "example",
        dataset: ds.record.id,
        id: exampleId(ds.record.id, body.example),
        ...(double.commit ? { commit_seq: double.commit } : {}),
        adjudication,
      });
    }
    if (method === "GET" && url.pathname === "/v1/evals/measurements") {
      const ds = datasetOf(query.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const declared = (ds.record.profile?.measurements ?? []) as Json[];
      const id =
        query.measurement ??
        (declared.length === 1 ? declared[0]!.id : undefined);
      if (!id)
        return error(
          400,
          "invalid_request",
          `the profile declares ${declared.length} measurements (${declared.map((m) => m.id).join(", ")}): name one with \`measurement\``,
          { param: "measurement" },
        );
      const found = double.measurements.get(`${ds.record.id}:${id}`);
      if (!found)
        return error(
          400,
          "invalid_request",
          `the profile has no measurement ${JSON.stringify(id)}`,
          { param: "measurement" },
        );
      if (found.refuse)
        return error(400, found.refuse.code, found.refuse.message, {
          param: "measurement",
        });
      const csv = query.format === "measurements_csv";
      const all = found.groups as Json[];
      const offset = query.cursor
        ? Number(query.cursor.replace(/^m1\./, ""))
        : 0;
      const groups = csv
        ? []
        : all.slice(offset, offset + Number(query.limit ?? 500));
      const end = offset + groups.length;
      const more = !csv && end < all.length;
      // The export is the text a test sets in `csv`, as the server made it: the double makes none.
      return answer(200, {
        ...found,
        groups,
        has_more: more,
        ...(more ? { next_cursor: `m1.${end}` } : {}),
        ...(csv ? { csv: found.csv } : {}),
      });
    }
    return error(
      404,
      "not_found",
      `the double has no route ${method} ${url.pathname}`,
    );
  };
  return double;
}
