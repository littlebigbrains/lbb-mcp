// An in-memory double of the routes of dataset versions, rights, the upload URL and the import, for
// the tests of the dataset tools. It extends the double of the examples routes
// (`examples-double.ts`) and answers the shapes of `docs/architecture/examples-api.md`, with the
// fields a server leaves empty as `null`, as it serializes them.
//
// The root of a dataset version is the library's own output, copied byte for byte from
// `database/crates/lbb-examples/tests/fixtures/golden/release_drawing_root.json`: its policy, its
// item kept for tests only and its leak check are the real shapes.
//
// It is not a server: it checks what a test needs (the setting, the key of a write, the size of an
// import). Not part of the published package (`tsconfig.build.json` leaves it out).
import { createHash } from "node:crypto";
import { type ExamplesDouble, examplesDouble } from "./examples-double.js";

type Json = Record<string, any>;

/** The root of a dataset version as the library wrote it. */
export const GOLDEN_ROOT: Json = {
  format: "lbb-release/1",
  release: "rel_c9010ce7392c57e41328f47e",
  dataset: "ds_1765263000000a1b2c3d4e5f6",
  name: "v1",
  as_of_commit_seq: 1,
  created: "2026-12-09T10:00:00Z",
  created_by: "account:7",
  previous: null,
  profile: {
    rev: 1,
    blake3: "310a3b20cb212411f43a40cf67c7d804ef460f2fdeb0a44984eae16e2e07f34e",
  },
  labels: {
    blake3: "27d35f4dc3b2c83db364c2b11e46fd9cbeec8c5b8c84fb4cd15691f2e7374b82",
    codes: [1, 2, 3, 4],
  },
  split_rule: {
    rule: "hash",
    by: "independence",
    seed: "s1",
    train: 0.6,
    val: 0.2,
    test: 0.2,
  },
  counts: {
    examples: 6,
    done: 6,
    by_split: {
      test: 1,
      train: 5,
    },
    groups: 3,
    test_only: 1,
    excluded: 0,
    read_before_open_save: 0,
  },
  leak: {
    group_conflicts: 0,
    asset_overlap: 0,
    ancestor_overlap: 0,
    near_duplicates: 0,
    near_duplicate_pairs: [],
    near_duplicate_checks: {
      image: "checked",
      text: "checked",
    },
  },
  policy: [
    {
      action: "train",
      context: {
        processor: "gpu-eu-secure",
        region: "EU",
        purpose: null,
        date: null,
      },
      result: "partial",
      policies: ["pol_grant07", "pol_no09"],
      unknown: 0,
      excluded: 1,
    },
    {
      action: "evaluate",
      context: {
        processor: null,
        region: "EU",
        purpose: null,
        date: null,
      },
      result: "permit",
      policies: [],
      unknown: 0,
      excluded: 0,
    },
  ],
  test_only: [
    {
      key: "plan-09-c0",
      action: "train",
      detail: [
        {
          node: "file:b79d3a7f45fb844773dc15d8dfc28ddb32085fe1b294550263b731f60cce4226",
          policy: "pol_no09",
          rule: 0,
          why: "train is prohibited here",
        },
      ],
    },
  ],
  excluded: [],
  pages: [
    {
      key: "pages/0c5c8419a376bfd53e35e35452ed5924402d35febd6dd2745de3f44c03d35bff.jsonl",
      examples: 6,
      bytes: 14343,
    },
  ],
  digest:
    "blake3:ec2b2200cd2217d8993c7ccb70aab2104f28a8f31402dc3e4eb9372937f5f9a8",
};

const hex = (value: unknown, length: number) =>
  createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, length);

/** What the double keeps of a dataset version it queued. */
export interface VersionState {
  id: string;
  dataset: string;
  request: Json;
  key: string | undefined;
  /** Reads so far: the answer of a read is `states[reads]`, the last one after that. */
  reads: number;
}

export interface VersionsDouble extends ExamplesDouble {
  /** The dataset versions by id. */
  versions: Map<string, VersionState>;
  /** The states a dataset version answers on its reads, in order. Default `queued`, `building`, `visible`. */
  states: string[];
  /** Set to make a preview or a read answer this refusal and no root. */
  refusal: Json | undefined;
  /** The excluded items a root lists. */
  excluded: Json[];
  /** What the image near-duplicate check of a root says: `checked` or `no_fingerprints`. */
  imageCheck: string;
  /** Policies made through `rights/draft`, by id. */
  drafts: Map<string, Json>;
  /** The answer of a rights check, from its query. */
  check: (query: Record<string, string>) => Json;
  /** The upload URLs asked for. */
  uploads: Json[];
  /** The answer of an import, from its body. */
  importAnswer: (body: Json) => Json;
  /** The imports written (not the previews). */
  imports: Json[];
  /** The capabilities `/version` answers. Default: every one of the dataset routes, with the pin. */
  capabilities: string[];
  /** The graph's incarnation, as `graph_epoch` of an answer and `expected_graph_epoch` of a pinned create. */
  epoch: number;
  /** The profile revision, as `profile_rev` of an answer and `expected_profile_rev` of a pinned create. */
  profileRev: number;
  /**
   * How `as_of_commit_seq` and `profile_rev` of an answer are written: a JSON number, as the
   * server does, or a canonical string. `graph_epoch` is always a canonical string.
   */
  counters: "number" | "string";
  /** The commit a version froze, by id: a retry with the same key and pin answers it after the head moved. */
  frozen: Map<string, string>;
  /** The profile revision a version froze, by id. */
  frozenProfile: Map<string, string>;
  /** Move the head, as an item saved by a person does. */
  save: () => void;
  /** Make the graph again: a new epoch, and the head starts over. */
  recreate: () => void;
}

export const UPLOAD_TOKEN = "lbb_upl_testtoken";

/** The version of a root: the golden one under the request's dataset and name. */
function rootFor(
  double: VersionsDouble,
  dataset: string,
  name: string,
  id: string,
): Json {
  return {
    ...GOLDEN_ROOT,
    release: id || GOLDEN_ROOT.release,
    dataset,
    name,
    graph: null,
    incarnation: null,
    excluded: double.excluded,
    counts: { ...GOLDEN_ROOT.counts, excluded: double.excluded.length },
    leak: {
      ...GOLDEN_ROOT.leak,
      near_duplicate_checks: {
        ...GOLDEN_ROOT.leak.near_duplicate_checks,
        image: double.imageCheck,
      },
    },
  };
}

export function versionsDouble(): VersionsDouble {
  const base = examplesDouble();
  const double = Object.assign(base, {
    versions: new Map<string, VersionState>(),
    states: ["queued", "building", "visible"],
    refusal: undefined as Json | undefined,
    excluded: [] as Json[],
    imageCheck: "checked",
    drafts: new Map<string, Json>(),
    uploads: [] as Json[],
    imports: [] as Json[],
    capabilities: [
      "examples_read_v1",
      "examples_write_v1",
      "dataset_versions_v1",
      "dataset_versions_pin_v1",
      "dataset_rights_v1",
      "examples_import_v1",
      "examples_import_guard_v1",
      "file_upload_url_v1",
    ],
    epoch: 7,
    profileRev: 3,
    counters: "number" as "number" | "string",
    frozen: new Map<string, string>(),
    frozenProfile: new Map<string, string>(),
    save: () => {
      double.commit += 1;
    },
    recreate: () => {
      double.epoch += 1;
      double.commit = 1;
    },
    check: (query: Record<string, string>): Json => ({
      object: "rights_check",
      dataset: query.dataset,
      target: query.target ?? "dataset",
      name: query.release ?? query.example ?? null,
      action: query.rights_action ?? "train",
      context: {
        processor: query.processor ?? null,
        region: query.region ?? null,
        purpose: query.purpose ?? null,
        date: query.date ?? null,
      },
      result: query.target === "example" ? "deny" : "partial",
      reasons:
        query.target === "example" ? [GOLDEN_ROOT.test_only[0].detail[0]] : [],
      unknown_roots: 0,
      policies: ["pol_no09"],
      examples: query.target === "example" ? 1 : 6,
      excluded: 1,
      left_out: [
        { key: "plan-09-c0", reasons: [GOLDEN_ROOT.test_only[0].detail[0]] },
      ],
    }),
    importAnswer: (body: Json): Json => {
      const files: string[] = body.source.files ?? [];
      const { offset = 0, limit = 50, ...identity } = body.source;
      const total = body.source.kind === "files" ? files.length : 3;
      const read = Math.min(limit, total - offset);
      const revisions = Array.from({ length: read }, (_, i) =>
        i === 0 ? `rv_${hex([offset, i], 24)}` : null,
      );
      return {
        object: "example_import",
        id: `imp_${hex([body.dataset, body.source], 24)}`,
        dataset: body.dataset,
        dry_run: body.dry_run === true,
        state: body.dry_run === true ? "dry_run" : "done",
        ...(body.guard?.mode === "preview"
          ? {
              guard: {
                mode: "confirm",
                source_digest: hex(identity, 64),
                expected_preview_digest: hex(
                  [body.dataset, body.source, revisions],
                  64,
                ),
                revisions,
              },
            }
          : {}),
        next_offset: offset + limit < total ? offset + limit : undefined,
        source: { files: [], file: null, dataset: null, ...body.source },
        mapping: {
          key: { from: "file_name", strip_ext: true },
          slots: { page: "file" },
          labels: {},
          drop_unmapped: false,
          group: null,
          independence: null,
          as: "gold",
          ...(body.mapping ?? {}),
        },
        counts: {
          total,
          read,
          created: Math.max(0, read - 1),
          updated: 0,
          unchanged: Math.min(1, read),
          dropped_annotations: 0,
          files_stored:
            !body.dry_run && body.source.kind === "archive" ? read : 0,
          skipped: 0,
        },
        unmapped_labels: [],
        sample: files.slice(0, 3).map((file, index) => ({
          key: `item-${index}`,
          status: "done",
          slots: [{ name: "page", file }],
          annotations: [
            {
              id: "i0",
              body: { kind: "label", label: "Flow" },
              selector: { t: "box", v: [0, 0, 10, 10] },
              stance: "gold",
            },
          ],
        })),
        rights: { origin: "upload", trainable_by_default: true },
      };
    },
  }) as VersionsDouble;

  const inner = base.fetch;
  const answer = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    text: async () => JSON.stringify(body),
  });
  const error = (status: number, code: string, message: string) =>
    answer(status, {
      error: {
        type: status === 409 ? "conflict_error" : "invalid_request_error",
        code,
        message,
        param: null,
        request_id: "req_test",
        doc_url: `https://docs.littlebigbrain.com/sdks/errors/#${code}`,
      },
    });
  const own = (path: string) =>
    path === "/version" ||
    path.startsWith("/v1/evals/releases") ||
    path.startsWith("/v1/evals/rights") ||
    path === "/v1/evals/examples/import" ||
    path === "/v1/files/upload-url";

  const counter = (value: number): number | string =>
    double.counters === "string" ? String(value) : value;
  const state = (version: VersionState) => {
    const states = double.states;
    const at = states[Math.min(version.reads, states.length - 1)]!;
    version.reads += 1;
    return at;
  };
  const versionAnswer = (version: VersionState, at: string) => ({
    object: "release",
    id: version.id,
    dataset: version.dataset,
    name: version.request.name,
    state: at,
    job: "job_example_release",
    error: null,
    refusal: at === "failed" ? double.refusal : null,
    as_of_commit_seq: counter(
      Number(double.frozen.get(version.id) ?? double.commit),
    ),
    graph_epoch: String(double.epoch),
    profile_rev: counter(double.profileRev),
    root:
      at === "visible"
        ? rootFor(double, version.dataset, version.request.name, version.id)
        : null,
  });

  double.fetch = async (input, init) => {
    const url = new URL(input);
    const path = url.pathname;
    if (!own(path)) return inner(input, init);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const query = Object.fromEntries(url.searchParams);
    const key = init?.headers?.["idempotency-key"];
    double.seen.push({ method, path, query, body, key });
    if (path === "/version")
      return answer(200, {
        version: "test",
        capabilities: double.capabilities,
      });
    const forced = double.refuse.get(`${method} ${path}`);
    if (forced) {
      double.refuse.delete(`${method} ${path}`);
      return answer(forced.status, { error: forced.error });
    }
    if (double.noRoutes)
      return answer(404, {
        error: {
          type: "invalid_request_error",
          code: "not_found",
          message: `no route for ${path}`,
          param: null,
          request_id: "req_test",
          doc_url: "https://docs.littlebigbrain.com/sdks/errors/#not_found",
        },
      });
    if (!double.enabled)
      return error(
        409,
        "examples_not_enabled",
        "examples datasets are off on this server (LBB_EXAMPLES_DATASETS), so every examples route answers 409 examples_not_enabled",
      );
    const dataset = (id: string | undefined) =>
      id ? double.datasets.get(id) : undefined;

    // ---- dataset versions
    if (method === "POST" && path === "/v1/evals/releases") {
      const ds = dataset(body.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      // The pin, as the server reads it: query only, never the body; all three or none.
      const names = [
        "expected_commit_seq",
        "expected_profile_rev",
        "expected_graph_epoch",
      ];
      const given = names.filter((name) => query[name] !== undefined);
      if (given.length > 0 && given.length < names.length)
        return error(
          400,
          "invalid_request",
          "a pinned create takes `expected_commit_seq`, `expected_profile_rev` and `expected_graph_epoch` together",
        );
      const pinned = given.length === names.length;
      if (pinned && query.expected_graph_epoch !== String(double.epoch))
        return error(
          409,
          "graph_epoch_changed",
          "the graph was made again after the check",
        );
      const id = `rel_${hex([ds.record.id, key ?? body], 24)}`;
      if (pinned) {
        // A key that froze a release answers only a pin that names its commit and profile; any other
        // pin is refused. A key that froze nothing needs the pin to be the state now.
        const froze = double.frozen.get(id);
        const stale =
          froze !== undefined
            ? body.dry_run === true ||
              query.expected_commit_seq !== froze ||
              query.expected_profile_rev !== double.frozenProfile.get(id)
            : query.expected_commit_seq !== String(double.commit) ||
              query.expected_profile_rev !== String(double.profileRev);
        if (stale)
          return error(
            409,
            "release_head_moved",
            `the graph is at commit ${double.commit} and the profile at revision ${double.profileRev}, not the state the release was checked at: preview again, then create`,
          );
      }
      if (body.dry_run === true)
        return answer(200, {
          object: "release",
          id: "",
          dataset: ds.record.id,
          name: body.name,
          state: "dry_run",
          job: null,
          error: null,
          refusal: double.refusal ?? null,
          as_of_commit_seq: counter(double.commit),
          graph_epoch: String(double.epoch),
          profile_rev: counter(double.profileRev),
          root: double.refusal
            ? null
            : rootFor(double, ds.record.id, body.name, ""),
        });
      const found = double.versions.get(id);
      if (found) {
        if (JSON.stringify(found.request) !== JSON.stringify(body))
          return error(
            409,
            "idempotency_conflict",
            "the key was used with another request",
          );
        return answer(200, versionAnswer(found, state(found)));
      }
      const made: VersionState = {
        id,
        dataset: ds.record.id,
        request: body,
        key,
        reads: 0,
      };
      double.versions.set(id, made);
      // The commit the version freezes: the pin, else the head read now.
      double.frozen.set(id, query.expected_commit_seq ?? String(double.commit));
      double.frozenProfile.set(
        id,
        query.expected_profile_rev ?? String(double.profileRev),
      );
      return answer(200, versionAnswer(made, "queued"));
    }
    if (method === "GET" && path === "/v1/evals/releases") {
      const ds = dataset(query.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const at = double.states.indexOf("visible");
      const visible = [...double.versions.values()].filter(
        (version) =>
          version.dataset === ds.record.id && at >= 0 && version.reads > at,
      );
      const limit = Number(query.limit ?? 50);
      return answer(200, {
        object: "release_list",
        dataset: ds.record.id,
        data: visible.slice(0, limit).map((version) => ({
          id: version.id,
          name: version.request.name,
          as_of_commit_seq: double.commit,
          profile_rev: 1,
          digest: GOLDEN_ROOT.digest,
          by_split: GOLDEN_ROOT.counts.by_split,
          previous: null,
        })),
      });
    }
    if (method === "GET" && path === "/v1/evals/releases/get") {
      const ds = dataset(query.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const version = double.versions.get(query.release ?? "");
      if (!version) return error(404, "not_found", "no such dataset version");
      return answer(200, versionAnswer(version, state(version)));
    }
    if (method === "GET" && path === "/v1/evals/releases/pages") {
      return answer(200, {
        object: "release_page",
        dataset: query.dataset,
        release: query.release,
        page: 0,
        pages: 1,
        rows: [],
        next_cursor: null,
      });
    }

    // ---- rights
    if (method === "POST" && path === "/v1/evals/rights/draft") {
      const ds = dataset(body.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const id = `pol_${hex([ds.record.id, key ?? body], 24)}`;
      const applied = body.effect === "prohibit";
      const made = {
        object: "rights_draft",
        id,
        dataset: ds.record.id,
        state: applied ? "applied" : "draft",
        nodes: applied ? [body.node ?? "dataset"] : [],
        effect: body.effect,
        action: body.action,
        constraints: body.constraints ?? [],
        evidence: body.evidence ?? null,
        by: "key:k1",
        commit_seq: ++double.commit,
      };
      double.drafts.set(id, made);
      return answer(200, made);
    }
    if (method === "GET" && path === "/v1/evals/rights/draft") {
      const found = double.drafts.get(query.id ?? "");
      return found ? answer(200, found) : error(404, "not_found", "no draft");
    }
    if (method === "GET" && path === "/v1/evals/rights/check") {
      if (!dataset(query.dataset))
        return error(404, "not_found", "no such dataset");
      return answer(200, double.check(query));
    }

    // ---- upload URL and import
    if (method === "POST" && path === "/v1/files/upload-url") {
      double.uploads.push(body);
      return answer(200, {
        object: "file_upload_url",
        url: `http://h/v1/files/upload?token=${UPLOAD_TOKEN}`,
        method: "PUT",
        expires_at: "2026-12-12T12:15:00Z",
        expires_in: 900,
        name: body.name,
        bytes: body.bytes,
        sha256: body.sha256,
        media: body.media,
        batch: body.batch === true,
      });
    }
    if (method === "POST" && path === "/v1/evals/examples/import") {
      const ds = dataset(body.dataset);
      if (!ds) return error(404, "not_found", "no such dataset");
      const imported = double.importAnswer(body);
      if (body.dry_run !== true) double.imports.push(body);
      return answer(200, imported);
    }
    return error(404, "not_found", `the double has no route ${method} ${path}`);
  };
  return double;
}
