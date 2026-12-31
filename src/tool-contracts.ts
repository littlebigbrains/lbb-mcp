import type { Schemas } from "@littlebigbrain/client";
import { z } from "zod";

export type Detail = "compact" | "standard" | "full";
export type NamedCount = { name: string; count: number };
export type ChartPoint = { label: string; value: number };
export type RowPage = Schemas["RowPage"];
export type GraphMetadataResponse = Schemas["GraphMetadataResponse"];
export type QueryCursor = {
  v: 1;
  mode: "sparql" | "structured";
  graph?: string;
  detail: Detail;
  row_limit: number;
  offset: number;
  query?: string;
  body?: Record<string, unknown>;
  as_of?: string;
  as_of_commit_seq?: number;
  entailment?: "none" | "subclass" | "rdfs" | "owl";
  consistency?: "eventual" | "strong";
  min_indexed_seq?: number;
};

export const DEFAULT_DETAIL: Detail = "compact";
export const HARD_OUTPUT_CHARS = 80_000;
export const MAX_QUERY_ROW_LIMIT = 5_000;
/** The most rows each query of `POST /v1/query/ask` returns. */
export const QUESTION_MAX_ROWS = 1_000;
/** Entity IRIs one question may anchor, and the characters of one. */
export const QUESTION_MAX_ANCHORS = 10;
export const QUESTION_MAX_ANCHOR_CHARS = 2_000;
/** Dated points one question's timeline may carry, and the characters of a label. */
export const QUESTION_MAX_TIMELINE = 200;
export const QUESTION_MAX_TIMELINE_LABEL_CHARS = 200;
/**
 * The human title of each tool. MCP clients show it in place of the name, and
 * the Claude directory requires one on every tool. The tool host sets it at
 * registration, so a new tool without an entry fails the contract test.
 */
export const TOOL_TITLES: Readonly<Record<string, string>> = {
  lbb_inspect: "Inspect graph",
  lbb_query: "Query graph",
  lbb_commit: "Write graph facts",
  lbb_configure: "Configure schema",
  lbb_rdf: "Import RDF",
  lbb_files: "Read files",
  lbb_models: "Read model activity",
  lbb_embeddings: "Read embeddings",
  lbb_embeddings_manage: "Manage embeddings",
  lbb_embeddings_delete: "Delete embedding",
  lbb_fit_sources: "Read fit sources",
  lbb_fit_sources_manage: "Manage fit sources",
  lbb_fit_sources_delete: "Delete fit source",
  lbb_workflows: "Read workflows",
  lbb_workflows_manage: "Manage workflows",
  lbb_workflows_delete: "Delete workflow",
  lbb_model_choice: "Read model choices",
  lbb_model_choice_manage: "Manage model choices",
  lbb_evals: "Read evals",
  lbb_evals_manage: "Manage evals",
  lbb_evals_delete: "Delete eval dataset",
  lbb_datasets: "Read datasets",
  lbb_datasets_manage: "Manage datasets",
  lbb_datasets_delete: "Delete dataset",
  lbb_reviews: "Read reviews",
  lbb_reviews_manage: "Manage reviews",
  lbb_sandboxes: "Read sandboxes",
  lbb_sandboxes_manage: "Manage sandboxes",
  lbb_sandboxes_delete: "Delete sandbox",
};

export const READ_ONLY = { readOnlyHint: true } as const;
/**
 * A tool that changes state. The Claude directory reads a tool as read only
 * (readOnlyHint) or as one that changes data (destructiveHint), and asks the
 * person before each call of the second kind. Every write tool says so.
 */
export const MUTATING = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;
export const DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const detailSchema = z
  .enum(["compact", "standard", "full"])
  .optional()
  .describe("Response detail level. Defaults to compact.");
export const rowLimitSchema = z
  .number()
  .int()
  .positive()
  .max(MAX_QUERY_ROW_LIMIT)
  .optional()
  .describe(
    "Maximum query rows to return in this page. Defaults by detail: compact=20, standard=100, full=1000.",
  );
export const cursorSchema = z
  .string()
  .optional()
  .describe(
    "Opaque cursor from a previous lbb_query row page; reruns the original query at the next offset.",
  );

export const graphScope = {
  graph: z
    .string()
    .optional()
    .describe("Graph to target; defaults to the connection's graph"),
};

export const namespaceSchema = z
  .string()
  .max(1_100)
  .optional()
  .describe(
    "Catalog namespace: a path such as acme/projects, root, or an ns_ id. Defaults to root, the whole environment.",
  );

export const jsonObjectSchema = z.record(z.string(), z.unknown());
export const jsonObjectArraySchema = z.array(jsonObjectSchema);
/** A month, `yyyy-mm` (UTC), as the model activity and model checks read it. */
export const yearMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const readScope = { detail: detailSchema, ...graphScope };
export const metadataPageSchema = {
  page_size: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Maximum complete metadata entries per page; defaults to 50. Nested fields are never truncated; an oversized single entry returns serialized_json fragments to concatenate and parse.",
    ),
  cursor: z
    .string()
    .optional()
    .describe(
      "Opaque lbb_inspect continuation. Repeat action and pass the returned next arguments; rejects changed metadata.",
    ),
  section: z
    .string()
    .optional()
    .describe(
      "Optional top-level array to inspect, e.g. entity_type_defs, relation_defs, property_defs, classes, or relations. Omit to page through all sections.",
    ),
};
const queryConsistencySchema = {
  consistency: z
    .enum(["eventual", "strong"])
    .optional()
    .describe(
      "Read consistency. strong requires publication through head; a pending response is retryable.",
    ),
  min_indexed_seq: z
    .number()
    .int()
    .nonnegative()
    .safe()
    .optional()
    .describe(
      "Read-after-write publication floor. Preserved across cursor pages.",
    ),
};

export const entitySelectorSchema = z
  .object({
    entity_type: z
      .string()
      .optional()
      .describe("Entity type name (with `name`, names a fixed entity)"),
    name: z
      .string()
      .optional()
      .describe("Entity name (paired with `entity_type`)"),
    entity_id: z
      .string()
      .optional()
      .describe("Entity id (hex), as an alternative to type+name"),
  })
  .passthrough();
export const searchFeedbackTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("entity"),
      entity: entitySelectorSchema,
    })
    .passthrough(),
  z
    .object({
      kind: z.literal("assertion"),
      edge_event_id: z.string(),
    })
    .passthrough(),
  z
    .object({
      kind: z.literal("observation"),
      observation_id: z.string(),
    })
    .passthrough(),
  z
    .object({
      kind: z.literal("concept"),
      concept_id: z.string().optional(),
      name: z.string().optional(),
    })
    .passthrough(),
]);
export const searchFeedbackSchema = z
  .object({
    query: z.string().min(1),
    search_id: z.string().optional(),
    snapshot: z.record(z.string(), z.unknown()).optional(),
    profile: z
      .enum(["baseline", "scored_atom_v1", "graph_aware_v1", "ndcg_v1"])
      .nullish(),
    model_id: z.string().optional(),
    labeler_id: z.string().optional(),
    labels: z
      .array(
        z
          .object({
            target: searchFeedbackTargetSchema,
            rank: z.number().int().positive().optional(),
            score: z.number().optional(),
            grade: z.number().int().min(0).max(3),
            reason: z.string().optional(),
            split: z.enum(["train", "eval", "unspecified"]).optional(),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();
export const ontologyFormatSchema = z.enum([
  "auto",
  "turtle",
  "json_ld",
  "rdf_xml",
  "csv",
  "tsv",
  "lbb_json",
  "spec",
]);
export const shapeFormatSchema = z.enum([
  "auto",
  "turtle",
  "n_triples",
  "n_quads",
  "trig",
]);
export const ontologySourceSchema = z
  .object({
    source: z.string().describe("Ontology source text"),
    format: ontologyFormatSchema.optional(),
  })
  .strict();
export const shapeSourceSchema = z
  .object({
    source: z.string().describe("SHACL/RDF shape source text"),
    format: shapeFormatSchema.optional(),
  })
  .strict();
export const schemaModeSchema = z.enum(["off", "warn", "reject"]);
export const ontologyEvolveOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add_super_types"),
      entity_type: z.string(),
      super_types: z.array(z.string()).min(1),
    })
    .strict(),
  z
    .object({
      op: z.literal("widen_relation"),
      relation: z
        .string()
        .describe("Relation to widen, by name (case-insensitive)"),
      add_domain: z
        .array(z.string())
        .optional()
        .describe(
          "Entity-type names to add to the relation's domain (source types)",
        ),
      add_range: z
        .array(z.string())
        .optional()
        .describe(
          "Entity-type names to add to the relation's range (target types)",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("add_entity_type"),
      name: z
        .string()
        .describe(
          "Display name of the new entity type (idempotent if it exists)",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("add_relation"),
      name: z
        .string()
        .describe("Display name of the new relation, e.g. HAS_PHASE"),
      domain: z
        .array(z.string())
        .optional()
        .describe(
          "Entity-type names allowed as the source (domain); must already exist",
        ),
      range: z
        .array(z.string())
        .optional()
        .describe(
          "Entity-type names allowed as the target (range); must already exist",
        ),
      cardinality: z
        .enum(["one_to_one", "one_to_many", "many_to_one", "many_to_many"])
        .optional()
        .describe("Defaults to many_to_many"),
      temporal_semantics: z
        .enum(["atemporal", "valid_time", "commit_time", "bitemporal"])
        .optional()
        .describe("Defaults to bitemporal"),
      reducer: z
        .string()
        .optional()
        .describe(
          "State-reducer token, e.g. append_only (default), latest_wins",
        ),
      inverse_name: z
        .string()
        .optional()
        .describe(
          "Optional inverse-relation display name, e.g. PHASE_OF (enables one-hop reverse traversal)",
        ),
      transitive: z.boolean().optional(),
      symmetric: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("add_property"),
      name: z
        .string()
        .describe(
          "Display name of the new scalar property field, e.g. status (idempotent if it exists)",
        ),
      value_type: z
        .enum(["bool", "i64", "f64", "date_time", "keyword", "text", "bytes"])
        .optional()
        .describe(
          "Scalar type; defaults to text. Lets a later lbb_commit set entity_properties[].field",
        ),
      required: z
        .boolean()
        .optional()
        .describe("Advisory required flag (not enforced on commit)"),
      unit: z
        .string()
        .optional()
        .describe(
          "Unit of an i64 or f64 field, e.g. mm, cm, kg, m2 or h. Writers that read text, such as values.extract, convert numbers to it",
        ),
      allowed_values: z
        .array(z.string())
        .optional()
        .describe(
          "Enforced allowed values (sh:in): a commit with another value for the field is refused. For keyword, text, i64 and bool fields only",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("set_property_unit"),
      property: z.string().describe("An existing i64 or f64 field, by name"),
      unit: z
        .string()
        .optional()
        .describe(
          "The unit's symbol, as add_property takes it; omit it to clear the unit. Stored values are not converted",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("set_property_constraint"),
      property: z.string().describe("An existing field, by name"),
      allowed_values: z
        .array(z.string())
        .optional()
        .describe(
          "The allowed values that later commits are checked against; empty or absent clears the constraint. Stored values are not checked again",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("rename_entity_type"),
      from: z.string().describe("Current entity-type name"),
      to: z
        .string()
        .describe(
          "New display name (stable id stays frozen; records keep resolving)",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("rename_relation"),
      from: z.string().describe("Current relation name"),
      to: z
        .string()
        .describe(
          "New display name (stable id stays frozen; edges keep resolving)",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("set_relation_inverse"),
      relation: z.string().describe("Relation to set the inverse on, by name"),
      inverse_name: z
        .string()
        .describe(
          "Inverse-relation display name, e.g. PHASE_OF (enables one-hop reverse traversal)",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("set_relation_cardinality"),
      relation: z.string().describe("Relation to change, by name"),
      cardinality: z.enum([
        "one_to_one",
        "one_to_many",
        "many_to_one",
        "many_to_many",
      ]),
    })
    .strict(),
  z
    .object({
      op: z.literal("narrow_relation"),
      relation: z.string().describe("Relation to narrow, by name"),
      remove_domain: z
        .array(z.string())
        .optional()
        .describe(
          "Entity-type names to remove from the relation's domain (subtractive)",
        ),
      remove_range: z
        .array(z.string())
        .optional()
        .describe(
          "Entity-type names to remove from the relation's range (subtractive)",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("remove_entity_type"),
      name: z
        .string()
        .describe(
          "Entity type to tombstone — kept readable for old records, rejected for new commits",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("remove_relation"),
      name: z
        .string()
        .describe(
          "Relation to tombstone — old edges stay readable, rejected for new commits",
        ),
    })
    .strict(),
]);

// The inputs below are as loose as the server: an optional field takes
// null, and a field the server does not know passes through (the server
// ignores it). 0.15 callers send `source_id: null` and `key: null`.

/** A box on a page: 0-based page, coordinates normalized to the page (0 to 1). */
export const regionSchema = z
  .object({
    page: z.number().int().nonnegative(),
    x0: z.number().min(0).max(1),
    y0: z.number().min(0).max(1),
    x1: z.number().min(0).max(1),
    y1: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
  })
  .passthrough();

/** Why a link holds: a string, or the text with its source and page box. */
export const evidenceSchema = z.union([
  z.string(),
  z
    .object({
      text: z.string().nullish(),
      source_id: z.string().nullish(),
      region: regionSchema.nullish(),
      observation_id: z.string().nullish(),
    })
    .passthrough(),
]);

/** A vector you computed for one record. */
export const entityEmbeddingSchema = z
  .object({
    type: z.string(),
    name: z.string(),
    key: z.string().nullish(),
    entity_id: z.string().nullish(),
    model_id: z.string(),
    vector: z.array(z.number()),
    metric: z.enum(["cosine", "dot", "l2"]).nullish(),
  })
  .passthrough();

export const namedEntityInputSchema = z
  .object({
    type: z.string(),
    name: z.string(),
    key: z
      .string()
      .nullish()
      .describe("The record's external key, when it has one"),
  })
  .passthrough();

/** Graph facts a review item proposes; accepting commits them. */
export const suggestedFactsSchema = z
  .object({
    triplets: z
      .array(
        z
          .object({
            source: namedEntityInputSchema,
            relation: z.string(),
            target: namedEntityInputSchema,
            confidence: z.number().min(0).max(1).optional(),
            evidence: evidenceSchema
              .nullish()
              .describe(
                "Why the link holds: a string, or { text, source_id } as lbb_commit takes it",
              ),
          })
          .passthrough(),
      )
      .max(200)
      .optional()
      .describe("Links to commit, as lbb_commit takes triplets"),
    entity_properties: z
      .array(jsonObjectSchema)
      .max(200)
      .optional()
      .describe(
        "Fields to commit, each { type, name, properties: { field: value } } as lbb_commit takes them",
      ),
    replace_owned: z
      .object({
        subjects: z
          .array(namedEntityInputSchema)
          .max(1000)
          .describe("The records this write is for"),
        relations: z
          .array(z.string())
          .max(64)
          .optional()
          .describe(
            "Owned relations: their current out-edges of the subjects that the facts do not write again are removed",
          ),
        properties: z
          .array(z.string())
          .max(64)
          .optional()
          .describe(
            "Owned fields: the ones the facts do not set on a subject are removed",
          ),
        retract_entities: z
          .array(namedEntityInputSchema)
          .max(1000)
          .optional()
          .describe("Records the producer made and no longer makes"),
      })
      .strict()
      .optional()
      .describe(
        "Replace the producer's owned edges and fields on its subjects in the same commit",
      ),
    summary: z
      .string()
      .max(500)
      .optional()
      .describe("One line about the facts for the reviewer"),
  })
  .strict()
  .describe(
    "Graph facts a person confirms: accepting commits them after the change (at most 200 triplets and property rows together). Records graphs only",
  );

/** The facts as the API takes them. */
export function suggestedFactsBody(
  facts: z.infer<typeof suggestedFactsSchema>,
): Schemas["SuggestedFacts"] {
  return {
    ...facts,
    // Rows pass through as lbb_commit takes them; the server coerces each
    // value to its field's declared type.
    entity_properties: facts.entity_properties as
      Schemas["EntityPropertiesInput"][] | undefined,
  };
}

/** A person's answer to a review item, or to one value of a workflow test. */
export const reviewAnswerSchema = z
  .object({
    decision: z
      .enum(["accept", "reject", "correct", "choose", "cant_tell"])
      .describe(
        "accept, reject, correct (with value), choose (with option) or cant_tell",
      ),
    value: z
      .union([z.number(), z.string(), z.boolean()])
      .optional()
      .describe(
        "correct: the right value, in the property's type. A number may name its unit, e.g. 450 mm",
      ),
    option: z
      .string()
      .optional()
      .describe("choose: the id of the chosen option or grade"),
    note: z
      .string()
      .max(1000)
      .optional()
      .describe(
        "Why, in a few words; for an answer item, the answer text. At most 1,000 characters",
      ),
  })
  .strict();

/** A workflow to test before it exists: the create request of a values.extract workflow. */
export const testInstallSchema = z
  .object({
    starter: z.string().describe("The starter workflow, values.extract"),
    name: z
      .string()
      .optional()
      .describe(
        "The name the workflow would get; default the class's local name",
      ),
    watch: z
      .object({
        class: z.string().describe("The class whose instances it reads"),
        fields: z
          .array(z.string())
          .optional()
          .describe("The fields that hold the text, as embedding paths"),
        exclude: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    params: jsonObjectSchema
      .optional()
      .describe(
        "The starter workflow's settings, as its catalog entry lists them (the properties to fill, the context)",
      ),
    gate: z
      .object({
        below: z
          .number()
          .min(0)
          .max(1)
          .describe("Values below this support go to review"),
      })
      .strict()
      .optional(),
  })
  .strict();

/** One label of `lbb_evals action=label`: a result and whether it answers the request. */
export const evalLabelItemSchema = z
  .object({
    id: z.string(),
    valid: z.boolean(),
    note: z.string().optional(),
  })
  .strict();

/** A value a correct run writes, or, in leave_out, one it must not write. */
const evalExpectedValueSchema = z
  .object({
    property: z.string(),
    value: z
      .union([z.number(), z.string(), z.boolean(), z.null()])
      .describe(
        "Numbers compare as numbers, text in lower case. In leave_out, null means no value at all",
      ),
    accept: z
      .array(z.string())
      .optional()
      .describe("Other spellings a text value may take, lower case"),
    stated: z
      .string()
      .optional()
      .describe("The number and unit as the text states them, e.g. 450 mm"),
    quote: z
      .string()
      .optional()
      .describe("Words of the text that state the value"),
    reason: z.string().optional().describe("Why a value is left out"),
    source: z
      .object({
        kind: z.enum(["test", "review"]),
        id: z.string(),
        at: z.string(),
      })
      .strict()
      .optional()
      .describe(
        "Who gave the label and when: a person's answer on a test (wtest_…) or a review item (rev_…). Send it back as read, or leave it out",
      ),
  })
  .strict();

/** One example of a values dataset. */
export const evalDatasetItemSchema = z
  .object({
    name: z
      .string()
      .describe(
        "The input's name, unique in the dataset; the same name replaces",
      ),
    text: z
      .string()
      .max(40_000)
      .optional()
      .describe("The input text, at most 40,000 characters"),
    values: z.array(evalExpectedValueSchema).optional(),
    leave_out: z.array(evalExpectedValueSchema).optional(),
    iri: z.string().optional().describe("The instance the input came from"),
    case: z
      .string()
      .optional()
      .describe("What the example shows, in one sentence"),
    source: z
      .object({
        kind: z.enum(["test", "review", "answer_key"]),
        id: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** What B changes in A in an experiment: the model of one use, or a revision. */
export const experimentArmSchema = z
  .object({
    model: z
      .object({
        use: z
          .enum(["extract", "decide"])
          .describe("The use whose model B changes"),
        model: z
          .object({
            provider: z
              .string()
              .describe(
                "anthropic, google, google-ai-studio, typesafe or mock",
              ),
            model: z.string().describe("A model of the use's options"),
            effort: z
              .string()
              .optional()
              .describe("The effort of a Claude model"),
          })
          .strict(),
      })
      .strict()
      .optional(),
    revision: z
      .string()
      .optional()
      .describe("A kept settings revision of the workflow (wrev_…)"),
  })
  .strict();

/** One arm of a box experiment: a model's predictions file and its settings. */
export const boxArmSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(100)
      .describe("The arm's name, unique in the experiment"),
    predictions: z
      .string()
      .min(1)
      .describe(
        "The SHA-256 of a file of the graph that holds the predictions (64 lowercase hex characters). On an MCP server you run on your machine, a local file path also works: the server uploads it first.",
      ),
    format: z
      .enum(["coco_results", "jsonl"])
      .optional()
      .describe(
        "coco_results or jsonl. Default for a local path: from its extension (.jsonl or .ndjson: jsonl; .json: coco_results). Required with a SHA-256.",
      ),
    model: z
      .string()
      .max(200)
      .optional()
      .describe("The model and its checkpoint, free text"),
    params: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        "The settings the predictions were made with: at most 50 entries",
      ),
  })
  .strict();

/** The run of an arm: a model on a rented GPU, with its limits. */
export const boxRunSchema = z
  .object({
    model: z.string().min(1).describe("A model of run_models (its id)"),
    gpu: z.string().min(1).describe("A GPU type of gpus (its id)"),
    region: z
      .string()
      .min(1)
      .describe("A region of that GPU, from gpus (its id)"),
    max_eur: z
      .number()
      .gt(0)
      .max(1000)
      .optional()
      .describe(
        "The most the run can charge, in the currency of the account's prepaid balance (EUR with VAT, or USD before tax), two decimals (default 10). The run holds what it can charge from the prepaid balance.",
      ),
    max_minutes: z
      .number()
      .int()
      .min(1)
      .max(720)
      .optional()
      .describe("The longest the GPU is held, in minutes (default 120)"),
  })
  .strict();

/** Data that is not in LBB, described so that models can name it. It is found or made by its name and version. */
export const describedDatasetSchema = z
  .object({
    name: z.string().min(1).max(200).describe("What the data is called"),
    version: z
      .string()
      .min(1)
      .max(100)
      .describe(
        "Its version (a date, a tag, a release name). Other content is another version.",
      ),
    url: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("Where the data can be found"),
    rows: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("How many rows it holds"),
    digest: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("A digest of the data, as <algorithm>:<hex> (sha256:ab12…)"),
    notes: z.string().max(2_000).optional().describe("A note on the data"),
  })
  .strict();

/** A dataset of a training run, and what it is for. A model that ran outside LBB may name data outside LBB instead. */
export const modelDatasetSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .optional()
      .describe(
        "model_estimate, model_train: a boxes dataset (ds_…) for a boxes recipe, or a frozen examples version (rel_…) for an examples recipe. Pass the version as id, not release. model_start: any dataset of the graph. Give id or described, not both.",
      ),
    described: describedDatasetSchema
      .optional()
      .describe(
        "model_start only: data outside LBB, found or made by its name and version. LBB never trains on it. Give id or described, not both.",
      ),
    role: z
      .enum(["train", "val"])
      .describe(
        "train: the run trains on its items. val: the recipe validates on them. At least one dataset is train. For an examples recipe the role selects the frozen split: list the same rel_ id twice to use its train and val splits. Decision calibration needs exactly one val entry.",
      ),
    weight: z
      .number()
      .gt(0)
      .optional()
      .describe(
        "The dataset's share of the training mix, more than 0 (default 1). Only a train dataset has one; the shares are relative to each other.",
      ),
    release: z
      .string()
      .min(1)
      .optional()
      .describe(
        "model_start only: the frozen version of the dataset the run used (rel_…). Only with id.",
      ),
    rows: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("model_start only: the rows of the dataset the run used."),
  })
  .strict()
  .refine(
    (dataset) =>
      (dataset.id === undefined) !== (dataset.described === undefined),
    {
      message:
        "A dataset names either id (a dataset in LBB) or described (data outside LBB): give one of them, not both and not neither",
    },
  )
  .refine(
    (dataset) => dataset.release === undefined || dataset.id !== undefined,
    {
      message:
        "release goes only with id (a dataset in LBB), not with described",
      path: ["release"],
    },
  );

/** A dataset the model is evaluated on in the same pod, and where the result goes. */
export const modelEvaluateSchema = z
  .object({
    dataset: z
      .string()
      .min(1)
      .describe(
        "A dataset of kind boxes that shares no image with the training datasets (train_eval_overlap)",
      ),
    experiment: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "A box experiment (exp_…) on that dataset that gets an arm of the model's predictions. Default: a new experiment.",
      ),
  })
  .strict();

/** The base of a model that ran outside LBB. */
export const modelBaseSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .describe("The name of the base weights (Qwen/Qwen3-VL-8B-Instruct)"),
    revision: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("A commit of the weights repository, or a version"),
    family: z.string().min(1).max(100).optional().describe("qwen3-vl"),
    params: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("The parameter count of the base"),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe("The SHA-256 of the base weights, when known"),
  })
  .strict();

/** The model a model that ran outside LBB started from or resumed. */
export const modelParentSchema = z
  .object({
    model: z
      .string()
      .min(1)
      .describe("The parent's id (mdl_…) or its name, in this graph"),
    relation: z
      .enum(["finetuned_from", "continued_from"])
      .optional()
      .describe("Default finetuned_from"),
  })
  .strict();

/** One reward function of a reinforcement-learning model. */
export const modelRewardSchema = z
  .object({
    kind: z.enum(["scorer", "verifier", "judge", "code"]),
    ref: z
      .string()
      .min(1)
      .max(500)
      .describe(
        "What it refers to: id#version of a scorer, verifier:<digest>, judge:<provider/model>@<rubric digest> or code:<digest>",
      ),
    weight: z
      .number()
      .optional()
      .describe("Its weight in the sum of the rewards (default 1)"),
    params: z.record(z.string(), z.string()).optional(),
  })
  .strict();

/** The code that made a model: LBB keeps these facts, not the code. */
export const modelCodeSchema = z
  .object({
    commit: z.string().min(1).optional().describe("The commit"),
    dirty: z
      .boolean()
      .optional()
      .describe("The working tree had changes the commit does not hold"),
    command: z.string().min(1).max(2_000).optional().describe("The command"),
    diff_digest: z
      .string()
      .min(1)
      .optional()
      .describe("The digest of the diff of a dirty tree"),
    digest: z
      .string()
      .min(1)
      .optional()
      .describe("The digest of the code tree, when there is no git"),
  })
  .strict();

/** Where a model that ran outside LBB was trained. */
export const modelComputeSchema = z
  .object({
    supplier: z.string().min(1).optional().describe("runpod, local, …"),
    gpu: z.string().min(1).optional(),
    count: z.number().int().positive().optional().describe("How many GPUs"),
    region: z.string().min(1).optional(),
  })
  .strict();

/** The figures of the training of a model that ran outside LBB; a figure not known is left out. */
export const modelFiguresSchema = z
  .object({
    steps_done: z.number().int().nonnegative().optional(),
    steps_planned: z.number().int().nonnegative().optional(),
    epochs: z.number().nonnegative().optional(),
    images_seen: z.number().int().nonnegative().optional(),
    train_seconds: z.number().int().nonnegative().optional(),
  })
  .strict();

/** What the training of a model that ran outside LBB cost, as the caller reports it. */
export const modelCostSchema = z
  .object({
    amount: z
      .number()
      .nonnegative()
      .describe("In whole units of the currency, not cents"),
    currency: z.enum(["eur", "usd"]),
    source: z
      .enum(["reported", "unknown"])
      .optional()
      .describe("reported (default) or unknown"),
  })
  .strict();

/** An output of a model that ran outside LBB: a file of the graph by SHA-256, or an object outside LBB with its uri. */
export const modelOutputSchema = z
  .object({
    kind: z.enum([
      "weights",
      "adapter",
      "config",
      "metrics",
      "log",
      "samples",
      "rewards",
      "code",
      "other",
    ]),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe("The SHA-256 of the file (64 lowercase hex characters)"),
    uri: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe(
        "Where an object outside LBB is (s3://…, https://…), when the file is not a file of the graph",
      ),
  })
  .strict();

/** The most metric points one model_log sends. */
export const METRIC_POINTS_BATCH_MAX = 1_000;

/** One metric point of a model that ran outside LBB. */
export const metricPointSchema = z
  .object({
    step: z.number().int().nonnegative(),
    name: z
      .string()
      .regex(/^[a-z0-9_./-]{1,100}$/)
      .describe("[a-z0-9_./-], 1 to 100 characters (train/loss)"),
    value: z.number(),
    at: z
      .number()
      .int()
      .optional()
      .describe("When it was logged, in milliseconds since the Unix epoch"),
    context: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        "What the point is about (split, release): at most 8 pairs. A point is one per step, name and context.",
      ),
  })
  .strict();

/** The most reported results one model_results sends. A model holds at most 500. */
export const REPORTED_RESULTS_BATCH_MAX = 200;
/** The most one models_import sends: described datasets, models and results. */
export const IMPORT_DATASETS_MAX = 200;
export const IMPORT_MODELS_MAX = 100;
export const IMPORT_RESULTS_MAX = 2_000;

/** A stated interval: [low, high] of two numbers, low not above high. */
const intervalSchema = z
  .array(z.number())
  .length(2)
  .refine(([low, high]) => low <= high, {
    message: "An interval is [low, high], low not above high",
  });

/** The test a reported number was got on: it needs a name, a release, a dataset or a described dataset. */
export const reportedTestSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("What you call the test set (clean-set-160)"),
    release: z
      .string()
      .min(1)
      .optional()
      .describe("The frozen version (rel_…) of a dataset in LBB"),
    dataset: z
      .string()
      .min(1)
      .optional()
      .describe(
        "A dataset of the graph (ds_…): one in LBB, or a described one",
      ),
    described: describedDatasetSchema
      .optional()
      .describe(
        "A test set outside LBB, found or made by its name and version",
      ),
    reference: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "The version of the reference the test is scored against (v2b). A number on another reference is another result.",
      ),
    examples: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("How many examples the test has"),
    gold: z
      .record(z.string(), z.number().int().nonnegative())
      .refine((gold) => Object.keys(gold).length <= 64, {
        message: "gold holds at most 64 labels",
      })
      .optional()
      .describe("How many gold items each label has (at most 64 labels)"),
  })
  .strict()
  .refine(
    (test) =>
      test.name !== undefined ||
      test.release !== undefined ||
      test.dataset !== undefined ||
      test.described !== undefined,
    {
      message:
        "A test needs at least one of name, release, dataset or described",
    },
  );

/** One number a caller states of a model on a test that ran outside LBB. LBB did not score it. */
export const reportedResultSchema = z
  .object({
    test: reportedTestSchema.describe("The test the number was got on"),
    scorer: z
      .object({
        name: z.string().min(1).max(200).describe("metrics.py"),
        version: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Its version (metrics.py@a396bdeef). Another version is another result.",
          ),
      })
      .strict()
      .describe(
        "What made the number, as you name it. It is not an LBB scorer.",
      ),
    label: z
      .string()
      .min(1)
      .max(100)
      .describe("What the number measures: a label of the test (dims), or all"),
    value: z.number().describe("The number"),
    ci: intervalSchema.optional().describe("Its stated interval, [low, high]"),
    n_unit: z
      .string()
      .min(1)
      .max(50)
      .optional()
      .describe("What examples counts (image, group)"),
    vs: z
      .object({
        model: z
          .string()
          .min(1)
          .max(200)
          .describe("Another model of the graph, by id (mdl_…) or by name"),
        delta: z
          .number()
          .optional()
          .describe("The difference you state: value minus its value"),
        ci: intervalSchema
          .optional()
          .describe("The interval you state of the difference"),
      })
      .strict()
      .optional()
      .describe(
        "What the number is stated against. LBB does not compute the difference.",
      ),
    test_settings: z
      .record(z.string(), z.string().max(200))
      .refine(
        (settings) =>
          Object.keys(settings).length <= 20 &&
          Object.keys(settings).every((key) => key.length <= 100),
        {
          message:
            "test_settings holds at most 20 settings, a key of at most 100 characters",
        },
      )
      .optional()
      .describe(
        "How the test was run when that changes the number (zoom: 2), as strings, at most 20. Another setting is another result.",
      ),
    source: z
      .object({
        file: z
          .string()
          .regex(/^(sha256:)?[0-9a-f]{64}$/)
          .optional()
          .describe(
            "A file of the graph by its SHA-256 (64 lowercase hex characters)",
          ),
        location: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Where in it: a heading, a line, a page"),
      })
      .strict()
      .optional()
      .describe("Where the number is written down"),
    notes: z
      .string()
      .max(2_000)
      .optional()
      .describe("A note, at most 2,000 characters"),
  })
  .strict();

/** The factor families a model's author may declare as changed. */
const FACTOR_FAMILIES = [
  "data",
  "base",
  "method",
  "params",
  "seed",
  "code",
  "compute",
] as const;

/**
 * A model of an import: what a model_start states, with the facts of a training that ended. A dataset is named by id,
 * as in model_start.
 */
export const importModelSchema = z
  .object({
    name: z.string().min(1).describe("The model's name: one name is one model"),
    status: z
      .enum(["done", "failed", "stopped"])
      .optional()
      .describe("How the training ended: done (default), failed or stopped"),
    group: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("A series the model belongs to"),
    tags: z
      .array(z.string().min(1).max(50))
      .max(20)
      .optional()
      .describe("Keywords of the model (at most 20)"),
    base: modelBaseSchema.optional().describe("The weights it started from"),
    architecture: z.string().min(1).max(200).optional(),
    method: z.string().min(1).max(100).optional().describe("lower case"),
    parent: modelParentSchema
      .optional()
      .describe(
        "The model it started from or resumed: a model of the graph or of this import, by id or by name",
      ),
    control: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The model it is meant to differ from: a model of the graph or of this import, by id or by name",
      ),
    factor_declared: z
      .array(z.enum(FACTOR_FAMILIES))
      .optional()
      .describe("The factor families the author means to change"),
    hypothesis: z.string().max(2_000).optional(),
    notes: z.string().max(10_000).optional(),
    datasets: z
      .array(modelDatasetSchema)
      .max(50)
      .optional()
      .describe(
        "The datasets it used, each {id or described, role, weight?, release?, rows?} as in model_start",
      ),
    reward: z.array(modelRewardSchema).max(20).optional(),
    params: z.record(z.string(), z.string()).optional(),
    non_semantic: z
      .array(z.string().min(1))
      .optional()
      .describe("The keys of params that do not change what the model is"),
    seed: z.number().int().optional(),
    code: modelCodeSchema.optional(),
    compute: modelComputeSchema.optional(),
    figures: modelFiguresSchema.optional(),
    cost: modelCostSchema
      .optional()
      .describe("What the training cost, as the source states it"),
    outputs: z.array(modelOutputSchema).max(100).optional(),
    outputs_deleted: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The date its outputs were deleted (RFC 3339 or YYYY-MM-DD): a delete is a date, not silence",
      ),
    decision: z.enum(["keep", "drop", "park"]).optional(),
    decision_note: z.string().max(2_000).optional(),
    started: z
      .string()
      .min(1)
      .optional()
      .describe("When the training started (RFC 3339 or YYYY-MM-DD)"),
    ended: z
      .string()
      .min(1)
      .optional()
      .describe("When it ended (RFC 3339 or YYYY-MM-DD)"),
    unknown: z
      .array(z.string().min(1))
      .max(100)
      .optional()
      .describe(
        "Fields of the record that the source does not state. Never guess one.",
      ),
    field_sources: z
      .record(z.string(), z.string().max(500))
      .optional()
      .describe(
        "Where each stated field came from, by field (base: ABLATIONS.md, run table)",
      ),
  })
  .strict();

/** A reported result of an import: the model it is about and the result. */
export const importResultSchema = z
  .object({
    model: z
      .string()
      .min(1)
      .describe("A model of the graph or of this import, by id or by name"),
    result: reportedResultSchema,
  })
  .strict();

/** The matching rule of a box experiment; a field left out keeps its default. */
export const boxMatchingSchema = z
  .object({
    iou: z
      .number()
      .gt(0)
      .max(1)
      .optional()
      .describe("A match needs this IoU or more (default 0.3)"),
    centre_scale: z
      .number()
      .min(0)
      .max(10)
      .optional()
      .describe(
        "A prediction also matches a reference whose box, scaled by this, holds its centre (default 1.5; 0 turns it off)",
      ),
    confidence: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe(
        "Predictions below this confidence are not counted (default 0.5)",
      ),
  })
  .strict();

export const inspectInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("guide"), ...readScope }).strict(),
  z
    .object({
      action: z.literal("ontology"),
      ...metadataPageSchema,
      ...readScope,
    })
    .strict(),
  z
    .object({ action: z.literal("ontology_conformance"), ...readScope })
    .strict(),
  z
    .object({
      action: z.literal("schema"),
      ...metadataPageSchema,
      ...readScope,
    })
    .strict(),
  z.object({ action: z.literal("graphs"), ...readScope }).strict(),
  z
    .object({
      action: z.literal("namespaces"),
      namespace: namespaceSchema,
      detail: detailSchema,
    })
    .strict(),
  z.object({ action: z.literal("publication"), ...readScope }).strict(),
  z
    .object({
      action: z.literal("ontology_search"),
      query: z
        .string()
        .describe("Ontology concept, term, or relation to search"),
      top_k: z.number().int().positive().optional(),
      ...readScope,
    })
    .strict(),
  z.object({ action: z.literal("metadata"), ...readScope }).strict(),
  z
    .object({
      action: z.literal("ontology_suggestions"),
      status: z
        .enum(["open", "accepted", "dismissed", "superseded"])
        .optional()
        .describe("Only suggestions in this state; default all"),
      limit: z.number().int().min(1).max(500).optional(),
      ...readScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("entity"),
      version: z.literal("records/1").optional(),
      iri: z
        .string()
        .optional()
        .describe(
          "Authoritative full RDF IRI; selects the lossless records/1 read.",
        ),
      key: z
        .string()
        .optional()
        .describe(
          "Stable key with entity_type, resolved from the activated schema at the read snapshot.",
        ),
      schema_revision: z
        .string()
        .optional()
        .describe("Expected opaque schema revision for a records/1 read."),
      consistency: z.enum(["strong", "eventual"]).optional(),
      limits: z
        .object({
          properties: z.number().int().positive().max(10_000).optional(),
          outgoing: z.number().int().positive().max(10_000).optional(),
          incoming: z.number().int().positive().max(10_000).optional(),
          assertions: z.number().int().positive().max(100).optional(),
          assertion_statements: z
            .number()
            .int()
            .positive()
            .max(10_000)
            .optional(),
        })
        .strict()
        .optional()
        .describe(
          "Lossless records/1 section bounds. Exceeding a bound refuses the read instead of truncating it.",
        ),
      entity_id: z
        .string()
        .optional()
        .describe("Entity id (hex); alternative to entity_type+name"),
      entity_type: z.string().optional(),
      name: z.string().optional(),
      // Kept for an actionable error when an older connector sends this field.
      as_of: z
        .string()
        .optional()
        .describe(
          "Unsupported for entity; use as_of_commit_seq for a retained commit snapshot.",
        ),
      as_of_commit_seq: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          "Snapshot pin: reproduce the node's attributes and relationships as of this commit_seq.",
        ),
      ...readScope,
    })
    .strict(),
]);

// Native records use a conventional projection; imported RDF keeps its exact IRIs.
// Explain both so agents do not remint or normalize arbitrary vocabulary.
export const SPARQL_IRI_GUIDE =
  'Imported RDF retains its exact, case-sensitive IRIs. Use returned IRIs unchanged; lbb_inspect action=entity iri=<full IRI> reads any subject with records/1. The following convention applies only to native records: relations are <https://littlebigbrain.com/r/NAME> (NAME lowercased, e.g. writes_to; reverse a relation with the ^ path operator, no stored inverse triple). Types are <https://littlebigbrain.com/class/NAME> (lowercased), matched as `?x a <…/class/NAME>` with explicit entailment=subclass, rdfs, or owl for inference (default none). Property fields are <https://littlebigbrain.com/p/NAME> (lowercased). The local name is ALWAYS lowercase — an uppercase one (e.g. <…/r/FOR_CLIENT>) is a different, non-existent IRI that silently matches nothing; this tool auto-lowercases the local name of /r/, /class/, and /p/ IRIs for you and adds a `notes` entry when it does, so a stray uppercase still resolves. (Structured mode\'s `predicate` is case-insensitive on its own.) Entities are content-addressed <https://littlebigbrain.com/e/HASH> — never build an entity IRI from a name; anchor a named entity by its label instead: `?e <http://www.w3.org/2000/01/rdf-schema#label> "Acme"`. Discover the exact relation and type names with lbb_inspect action=ontology. SELECT and ASK only (CONSTRUCT/DESCRIBE are rejected).';

// Search by meaning runs inside SPARQL text as a pattern, so an agent can
// filter and join the hits in one query instead of a search then a lookup.
export const SPARQL_SEARCH_GUIDE =
  'Search by meaning inside the query (the graph needs an embedding; see lbb_embeddings action=list): PREFIX search: <https://littlebigbrain.com/search#> SELECT ?x ?score WHERE { ?x search:similarTo "card payments" ; search:score ?score . ?x <https://littlebigbrain.com/r/calls> ?y } ORDER BY DESC(?score) LIMIT 5. The other patterns filter and join the hits. One search:similarTo per query, with a variable subject, in the main group (not inside OPTIONAL, UNION, MINUS or a subquery). The object is text, an entity IRI (records like that one) or a vector literal. search:top N sets the hits (1 to 1000; default the query LIMIT, then 10) and search:embedding "name" searches one embedding. FILTER(?score > 0.8) keeps close hits. The result\'s search field reports the plan (nearest, filter_first or search_first), the hits and complete. For a question in words, add search:rerank true ; search:relevance ?r and ORDER BY DESC(?r): the rerank model (Jev) reads the best hits with the text, keeps the top that answer it and binds its answer (0 to 1); search.rerank reports the status. Only a text query reranks.';

/** One point of `lbb_query mode=compare`: a commit, a date or a moment. */
const comparePointSchema = z
  .object({
    as_of_commit_seq: z.number().int().min(0).optional(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    moment: z.string().optional(),
  })
  .strict();

export const queryInputSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("structured"),
      ...queryConsistencySchema,
      body: jsonObjectSchema
        .optional()
        .describe(
          'Structured SPARQL-subset request body. Shape: { patterns: [{ subject, predicate, object }], filters?, group_by?, group_keys?, aggregates?, having?, order_by?, select?, limit?, distinct? }. Each pattern term is { var: "x" } or a fixed { entity: { entity_type, name } }; `predicate` is a relation name and is case-insensitive here (FOR_CLIENT and for_client both resolve — unlike SPARQL text, which needs the lowercased IRI local name). ' +
            "FILTER — `filters` is a list of conditions, each of exact shape " +
            '{ "compare": { "op": <op>, "left": <term>, "right": <term> } } (or { "and": [<filter>…] }, { "or": [<filter>…] }, { "not": <filter> }). ' +
            "`op` is one of eq | ne | lt | le | gt | ge (NOT the symbols =,<,>). Each <term> is exactly one of " +
            '{ "var": "x" }, { "property": { "var": "x", "field": "amount" } } (a typed scalar attribute), or ' +
            '{ "value": <typed> } — and <typed> is exactly one wrapper: { "str": "…" }, { "i64": 5 }, { "f64": 0.9 }, { "bool": true }, { "date_time": "2026-01-01" } (RFC3339), or { "entity": { "entity_type": "T", "name": "N" } }. ' +
            'Complete runnable example — deals whose amount ≥ 1000000: { "patterns": [{ "subject": { "var": "d" }, "predicate": "for_client", "object": { "var": "c" } }], "filters": [{ "compare": { "op": "ge", "left": { "property": { "var": "d", "field": "amount" } }, "right": { "value": { "f64": 1000000 } } } }] }. ' +
            "Comparisons use the field's real declared type (numbers as numbers, datetimes as instants), so they run server-side. " +
            'GROUP BY supports both entity-identity keys (group_by: ["s"]) and typed scalar keys via group_keys: a property value ({ property: { var, field, as } }) or a calendar bucket of a datetime property ({ date_bucket: { var, field, granularity: year|month|week|day|hour, as } }). Scalar keys come back per group under value_keys[as] — so a per-area breakdown or a commits-per-month time series is one server-side query, no client-side bucketing. Worked example -- commits per area per month in one query: { "patterns": [{ "subject": { "var": "c" }, "predicate": "committed_to", "object": { "var": "repo" } }], "group_keys": [{ "date_bucket": { "var": "c", "field": "committed_at", "granularity": "month", "as": "m" } }, { "property": { "var": "c", "field": "area", "as": "area" } }], "aggregates": [{ "func": "count", "as": "n" }], "order_by": [{ "var": "m" }] } -- area and committed_at are typed entity attributes (set via entity_properties; readable flat under attributes, never a nested metadata blob), and each group returns value_keys.m + value_keys.area + aggregates.n. `having: [...]` takes the same filter shape over the aggregated groups (e.g. { "compare": { "op": "gt", "left": { "var": "n" }, "right": { "value": { "i64": 10 } } } }). A `combinators` key (UNION/OPTIONAL/MINUS/EXISTS) is rejected here; express those with SPARQL text under mode=sparql. Cheap aggregate count: pair an equality having (e.g. { "compare": { "op": "eq", "left": { "var": "n" }, "right": { "value": { "i64": 4 } } } }) with row_limit: 1 -- the response row_page.total reports how many groups match without materializing them all, so you read the count off row_page.total instead of paging every matching row. For snapshot pinning use the top-level `as_of_commit_seq` argument or the same body field. Valid-time `as_of` and `as_of_valid_time` selectors are unsupported and rejected before HTTP.',
        ),
      as_of: z
        .string()
        .optional()
        .describe(
          "Unsupported in structured and SPARQL text modes; use as_of_commit_seq for a retained commit snapshot.",
        ),
      as_of_commit_seq: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          "Snapshot pin: evaluate the body as of this commit_seq, hiding later commits. Errors if past head. Top-level alias for the body's `as_of_commit_seq` (either works for this one).",
        ),
      row_limit: rowLimitSchema,
      cursor: cursorSchema,
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("sparql"),
      ...queryConsistencySchema,
      entailment: z
        .enum(["none", "subclass", "rdfs", "owl"])
        .optional()
        .describe(
          "Reasoning over the pinned RDF generation. Defaults to none. owl includes RDFS, inverse relationships and the supported OWL profile.",
        ),
      query: z
        .string()
        .optional()
        .describe(
          `SPARQL 1.1 query text (SELECT or ASK). Valid-time as_of is unsupported; use as_of_commit_seq for a retained commit snapshot. ${SPARQL_IRI_GUIDE} Example: SELECT ?service ?db WHERE { ?service <https://littlebigbrain.com/r/writes_to> ?db } LIMIT 10. ${SPARQL_SEARCH_GUIDE} compare: the SELECT to run at both points; leave out LIMIT.`,
        ),
      // Kept for an actionable error when an older connector sends this field.
      as_of: z
        .string()
        .optional()
        .describe("Unsupported in SPARQL text mode; use as_of_commit_seq."),
      as_of_commit_seq: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          "Snapshot pin: run the query as of this commit_seq. Errors if past head.",
        ),
      request: z
        .string()
        .optional()
        .describe(
          "The user's own words behind this query (managed evals). When present the server records an eval trace and the result carries its trace_id; label the rows valid or not with lbb_evals action=label. Omit on continuation pages.",
        ),
      row_limit: rowLimitSchema,
      cursor: cursorSchema,
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("question"),
      question: z
        .string()
        .min(1)
        .describe(
          "question: the question in plain words (required), 1 to 4,000 characters. The server's model runs queries on this graph, reads their rows, and answers. describe: the question whose classes and properties to describe.",
        ),
      context: z
        .string()
        .optional()
        .describe(
          "question: notes for the model, at most 8,000 characters: what the data means, units, names to prefer.",
        ),
      route: z
        .enum([
          "lookup",
          "aggregate",
          "search",
          "history",
          "schema",
          "unanswerable",
        ])
        .optional()
        .describe(
          "question: the kind of question, when you know it. Omit it and the router model picks it.",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(QUESTION_MAX_ROWS)
        .optional()
        .describe(
          "question: rows each query of the server's loop returns, 1 to 1,000. Defaults by detail: compact=20, standard=100, full=1000. names: candidates per name, 1 to 10 (default 5). compare: entries of each list per page, 1 to 1,000 (defaults by detail: 20, 100, 500).",
        ),
      anchor: z
        .array(z.string().min(1).max(QUESTION_MAX_ANCHOR_CHARS))
        .max(QUESTION_MAX_ANCHORS)
        .optional()
        .describe(
          "question: entity IRIs the question is about, at most 10 (for example the record the user has open). The server reads each one, and its queries use these IRIs directly instead of matching their names.",
        ),
      timeline: z
        .array(
          z
            .object({
              date: z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .describe("YYYY-MM-DD."),
              as_of_commit_seq: z
                .number()
                .int()
                .min(0)
                .describe(
                  "The commit that holds the graph as it was on that date.",
                ),
              label: z
                .string()
                .max(QUESTION_MAX_TIMELINE_LABEL_CHARS)
                .optional()
                .describe("A name for the point, such as a milestone."),
            })
            .strict(),
        )
        .max(QUESTION_MAX_TIMELINE)
        .optional()
        .describe(
          "question: dated points that stand for the graph's commits, at most 200. A question about a date reads the commit of the latest point on or before it. Use it when the commits stand for other dates than the days they were written (a demo's milestones, an import of old records); without it the server reads the last commit written by the end of that day.",
        ),
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("search"),
      embedding: z
        .string()
        .optional()
        .describe(
          "One embedding by name (see lbb_embeddings action=list). Omit it to search every searchable class of the graph; each hit names its class.",
        ),
      text: z
        .string()
        .optional()
        .describe(
          "search: the query text (required); embedded with the graph's model. names: the question, or the names, to find (required).",
        ),
      top_k: z.number().int().positive().max(200).optional(),
      probe: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          "Clusters to read (default 4·√clusters, at least 8). More reads cost latency and find more.",
        ),
      include: z
        .array(z.enum(["text"]))
        .optional()
        .describe("text: return the embedded text of each hit."),
      filter: z
        .array(
          z
            .object({
              class: z
                .union([z.string(), z.array(z.string())])
                .optional()
                .describe(
                  "A class condition: one class IRI or a list (any of); subclasses too. One class condition per search.",
                ),
              via: z
                .string()
                .optional()
                .describe(
                  "A relationship condition: the relationship, a local name (calls), prefix:name, or <iri>.",
                ),
              to: z
                .union([z.string(), z.array(z.string())])
                .optional()
                .describe(
                  "With via: the entity, an IRI or a name (its label; a spelling slip resolves when one entity is clearly closest), or a list (any of).",
                ),
              direction: z
                .enum(["out", "in"])
                .optional()
                .describe(
                  "With via: out (default), the hit links to the entity; in, the entity links to the hit.",
                ),
            })
            .strict(),
        )
        .optional()
        .describe(
          'Conditions every hit must meet: {"class": …} or {"via": …, "to": …}. The response\'s filter shows how each condition resolved; an unknown relationship or name answers with the options.',
        ),
      explain: z
        .boolean()
        .optional()
        .describe(
          "Plan without running: the scope, the resolved filter, and the allowed count. No model call.",
        ),
      rerank: z
        .boolean()
        .optional()
        .describe(
          "true: the managed rerank model (Jev) orders the best hits by how well each answers the text, and each hit gets its relevance (0 to 1); adds about 0.3 s. false: the similarity order. Omit it to follow the graph's search setting.",
        ),
      request: z
        .string()
        .optional()
        .describe(
          "The user's own words (managed evals): records an eval trace; label it with lbb_evals action=label.",
        ),
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("analyze"),
      metric: z
        .enum(["entity_types", "relations", "overview", "sparql"])
        .optional(),
      chart: z.enum(["bar", "pie"]).optional(),
      top_k: z.number().int().positive().optional(),
      query: z.string().optional(),
      field: z.string().optional(),
      sparql: jsonObjectSchema.optional(),
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("namespace"),
      namespace: namespaceSchema,
      include_descendants: z
        .boolean()
        .optional()
        .describe(
          "Also query the graphs of child namespaces. Defaults to true; false queries only the graphs the namespace owns directly.",
        ),
      default_graph: z
        .enum(["union", "empty"])
        .optional()
        .describe(
          "union (default): patterns outside GRAPH match the RDF set union of every source graph. empty: only GRAPH patterns match.",
        ),
      query: z
        .string()
        .optional()
        .describe(
          "SPARQL 1.1 SELECT or ASK over asserted RDF. GRAPH ?g binds each source graph as urn:lbb:graph:<graph_id>, so SELECT ?g … WHERE { GRAPH ?g { … } } tells which project a row came from. Search, entailment, FROM, SERVICE and updates are refused.",
        ),
      row_limit: rowLimitSchema,
      cursor: cursorSchema,
      detail: detailSchema,
    })
    .strict(),
  z
    .object({
      mode: z.literal("names"),
      text: z
        .string()
        .min(1)
        .max(4_000)
        .describe("names: the question, or the names, to find (required)."),
      limit: z.number().int().min(1).max(10).optional(),
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("describe"),
      question: z.string().max(4_000).optional(),
      classes: z
        .array(z.string().min(1))
        .max(20)
        .optional()
        .describe("describe: class IRIs to describe, at most 20."),
      properties: z
        .array(z.string().min(1))
        .max(50)
        .optional()
        .describe("describe: property IRIs to describe, at most 50."),
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("commit_at"),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe(
          "commit_at: YYYY-MM-DD; the last commit written by the end of that day (UTC).",
        ),
      moment: z
        .string()
        .optional()
        .describe(
          "commit_at: RFC 3339, e.g. 2026-06-18T12:00:00Z; the last commit written at or before it.",
        ),
      ...readScope,
    })
    .strict(),
  z
    .object({
      mode: z.literal("compare"),
      query: z
        .string()
        .min(1)
        .describe(
          "compare: the SELECT to run at both points. Leave out LIMIT: the server reads up to max_rows rows a point, page by page.",
        ),
      before: comparePointSchema.describe(
        'compare: the earlier point (required): {"as_of_commit_seq": n}, {"date": "YYYY-MM-DD"} or {"moment": "RFC 3339"}.',
      ),
      after: comparePointSchema
        .optional()
        .describe("compare: the later point; defaults to the latest commit."),
      key: z
        .array(z.string().min(1))
        .max(8)
        .optional()
        .describe(
          'compare: the variables that identify a row\'s entity, e.g. ["contact"]. With a key the rows are paired: added and removed hold the entities at one point only, changed the entities whose values differ. Without one whole rows are compared.',
        ),
      entailment: z.enum(["none", "subclass", "rdfs", "owl"]).optional(),
      max_rows: z
        .number()
        .int()
        .min(1)
        .max(50_000)
        .optional()
        .describe(
          "compare: rows to read per point, 1 to 50,000 (default 20,000). Past it the result says truncated.",
        ),
      limit: z.number().int().min(1).max(1_000).optional(),
      compare_cursor: z
        .string()
        .optional()
        .describe(
          "compare: the cursor of the page before, from next; pass it with the same arguments.",
        ),
      ...readScope,
    })
    .strict(),
]);

export const configureInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("define_ontology"),
      dry_run: z
        .boolean()
        .optional()
        .describe(
          "Preview the exact definition without creating a graph or writing metadata.",
        ),
      graph: z.string().describe("Graph to create or redefine"),
      entity_types: z.array(z.union([z.string(), jsonObjectSchema])).optional(),
      relations: z.array(z.union([z.string(), jsonObjectSchema])).optional(),
      source: z.string().optional(),
      format: ontologyFormatSchema.optional(),
      merge_default: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("publish_schema"),
      dry_run: z
        .boolean()
        .optional()
        .describe(
          "Parse and check schema compatibility without activation or validation jobs. Does not audit all data.",
        ),
      ontology: ontologySourceSchema.optional(),
      shapes: shapeSourceSchema.optional(),
      desired_mode: schemaModeSchema.optional(),
      confirm_restrictive: z.boolean().optional(),
      ...graphScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("evolve_ontology"),
      dry_run: z
        .boolean()
        .optional()
        .describe(
          "Preview ordered changes and current-data conflicts without writing metadata.",
        ),
      ops: z
        .array(ontologyEvolveOpSchema)
        .min(1)
        .describe(
          "Ontology changes to apply in order (additive, in-place edits, or subtractive)",
        ),
      allow_data_conflicts: z
        .boolean()
        .optional()
        .describe(
          "Deprecated compatibility flag; does not bypass conflicts. Preview subtractive changes with dry_run=true, repair the reported conflicts, then apply.",
        ),
      ...graphScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("list_starters"),
      ...graphScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("apply_starter"),
      starter: z
        .string()
        .min(1)
        .describe(
          "Starter id: crm, documents or work (list_starters names them)",
        ),
      dry_run: z
        .boolean()
        .optional()
        .describe(
          "Answer the operations applying would run, and the resulting version, without writing",
        ),
      expected_ontology_version: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Refuse when the graph's ontology version differs"),
      ...graphScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("suggest_ontology_change"),
      title: z
        .string()
        .min(1)
        .max(200)
        .describe("Short imperative text, e.g. 'Add class Contractor'"),
      change: z
        .array(ontologyEvolveOpSchema)
        .max(128)
        .optional()
        .describe(
          "The ontology operations a person applies by accepting, in order (same shapes as evolve_ontology ops). Up to 128; may be empty or absent when facts is set",
        ),
      facts: suggestedFactsSchema.optional(),
      rationale: z
        .string()
        .max(4000)
        .optional()
        .describe("Why the ontology needs the change; cite what you saw"),
      anchor: z
        .object({
          kind: z.enum(["ontology", "class", "property", "relation"]),
          name: z.string().max(200).optional(),
        })
        .strict()
        .optional()
        .describe("The class, property or relation the change is about"),
      agent: z
        .string()
        .max(200)
        .optional()
        .describe("Your name as the producer, shown to reviewers"),
      key: z
        .string()
        .max(255)
        .optional()
        .describe(
          "Idempotency key ([A-Za-z0-9-_.:/]); filing again with the same key revises the suggestion",
        ),
      evidence: z
        .object({
          records: z.number().int().nonnegative().optional(),
          source_fields: z.array(z.string()).max(200).optional(),
          samples: z.array(jsonObjectSchema).max(20).optional(),
        })
        .strict()
        .optional()
        .describe(
          "What you saw: record count, fields, up to 20 sample records",
        ),
      ...graphScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("get_rewrite_profile"),
      ...graphScope,
    })
    .strict(),
  z
    .object({
      action: z.literal("set_rewrite_profile"),
      notes: z
        .string()
        .max(8000)
        .optional()
        .describe(
          "What the data means for questions: which property holds the current state, what 'me' or 'my' means, which records to leave out. At most 8,000 characters",
        ),
      examples: z
        .array(
          z
            .object({
              question: z.string().min(1).max(1000),
              sparql: z
                .string()
                .min(1)
                .max(4000)
                .describe(
                  "A SELECT or ASK query with its PREFIX lines; the server parses it",
                ),
              note: z.string().max(1000).optional(),
            })
            .strict(),
        )
        .max(20)
        .optional()
        .describe(
          "Up to 20 worked examples: a question and the query that answers it on this graph",
        ),
      expected_version: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          "The version get_rewrite_profile returned (0 for none): another stored version answers 409 conflict and stores nothing",
        ),
      dry_run: z
        .boolean()
        .optional()
        .describe(
          "Check the profile and answer what a write would store, without storing it",
        ),
      ...graphScope,
    })
    .strict(),
]);

/**
 * MCP's `registerTool` advertises a JSON Schema for an input only when the
 * schema is a ZodObject (the SDK reads `.shape` via `normalizeObjectSchema`). A
 * `z.discriminatedUnion` has `.options`, not `.shape`, so the SDK silently falls
 * back to an empty `{ type: "object", properties: {} }` advertisement — and
 * clients then stringify every object-valued argument (for example, the
 * structured-query `body`), which the server
 * rejects as `Expected object, received string`.
 *
 * Flatten the union into a single ZodObject purely for advertisement and
 * transport: the discriminant becomes an enum, every variant field is merged in
 * as optional, and unknown keys pass through. Each handler still `safeParse`s the
 * raw args against the original strict union before dispatching, so per-variant
 * required/forbidden fields are enforced exactly as before.
 */
export function advertiseUnion(
  discriminator: string,
  union: z.ZodDiscriminatedUnion<readonly z.ZodObject[]>,
) {
  const merged: Record<string, z.ZodType> = {};
  const variants: string[] = [];
  for (const option of union.options) {
    for (const [key, field] of Object.entries(option.shape as z.ZodRawShape)) {
      const schema = field as z.ZodTypeAny;
      if (key === discriminator) {
        const value = (schema as z.ZodLiteral<string>).value;
        if (!variants.includes(value)) variants.push(value);
        continue;
      }
      if (!(key in merged))
        merged[key] = schema.isOptional() ? schema : schema.optional();
    }
  }
  return z
    .object({
      [discriminator]: z
        .enum(variants as [string, ...string[]])
        .describe(`Selects the variant (one of: ${variants.join(", ")}).`),
      ...merged,
    })
    .passthrough();
}

export const inspectWireSchema = advertiseUnion("action", inspectInputSchema);
export const queryWireSchema = advertiseUnion("mode", queryInputSchema);
export const configureWireSchema = advertiseUnion(
  "action",
  configureInputSchema,
);
