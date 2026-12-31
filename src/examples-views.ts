// How the examples tools show what the server answers, by detail level
// (design 9.1 rule 8, M14):
//
// - `compact`: no gold geometry, no id of a rater's judgment.
// - `standard`: adds the selector types (`polyline`, `point`, `box`).
// - `full`: adds geometry, judgment ids and `derived_from`.
//
// Every function here is pure: it takes the server's answer and a detail and
// returns the part of `data` the tool sends. The fields in `NEVER_CUT_FIELDS`
// are never shortened, whatever the detail.
import type {
  EvalExampleAdjudication,
  EvalExampleAnnotation,
  EvalExampleRead,
  EvalExampleSummary,
  EvalExampleWrite,
  EvalExamplesAgreement,
  EvalExamplesCounts,
  EvalExamplesLabel,
  EvalExamplesQueues,
  EvalExamplesDataset,
} from "@littlebigbrain/client";
import type { Detail } from "./examples-answer.js";

/** The ordinary or synthetic items as they would be saved. */
export function importSample(
  sample: EvalExampleWrite[] | undefined,
  detail: Detail,
) {
  return (sample ?? []).map((item) => {
    if (detail === "full") return item;
    const labels = [
      ...new Set(
        (item.annotations ?? [])
          .map((annotation) =>
            annotation.body.kind === "label"
              ? annotation.body.label
              : undefined,
          )
          .filter((label): label is string => label !== undefined),
      ),
    ];
    return {
      key: item.key,
      status: item.status,
      slots: (item.slots ?? []).length,
      annotations: (item.annotations ?? []).length,
      ...(detail === "standard"
        ? { labels, ...(item.group ? { group: item.group } : {}) }
        : {}),
    };
  });
}

/** The profile as stored: the tool reads what it shows and ignores the rest. */
export interface ProfileJson {
  v?: number;
  slots?: {
    name: string;
    type?: string;
    required?: boolean;
    media?: string[];
  }[];
  labels?: {
    name: string;
    code?: number;
    selectors?: string[];
    slot?: string;
  }[];
  properties?: unknown[];
  links?: unknown[];
  contexts?: unknown[];
  calculators?: unknown[];
  raters?: {
    count?: number;
    blind?: boolean;
    adjudication?: string;
    judges_count?: boolean;
  };
  independence?: string;
  /** The measurements the profile declares (`measurements` reads them). */
  measurements?: { id: string; quantity: string; group_by?: string[] }[];
  tasks?: {
    id: string;
    projection?: string;
    given?: unknown[];
    target?: unknown;
    private?: unknown[];
    scorers?: { id: string }[];
    derive?: string;
  }[];
}

export function profileOf(dataset: EvalExamplesDataset): ProfileJson {
  return (dataset.profile ?? {}) as ProfileJson;
}

/** The labels of a profile as the report lists them, for `data.labels` (never cut). */
export function labelRows(labels: EvalExamplesLabel[], detail: Detail) {
  return labels.map((label) =>
    detail === "compact"
      ? { name: label.name, code: label.code }
      : { name: label.name, code: label.code, selectors: label.selectors },
  );
}

/** The tasks of a profile: what a model is given and scored on. */
function taskRows(profile: ProfileJson, detail: Detail) {
  return (profile.tasks ?? []).map((task) => ({
    id: task.id,
    projection: task.projection,
    scorers: (task.scorers ?? []).map((scorer) => scorer.id),
    ...(detail === "compact"
      ? {}
      : {
          given: task.given,
          target: task.target,
          private: task.private,
          ...(task.derive ? { derive: task.derive } : {}),
        }),
  }));
}

/**
 * The profile without its labels (the labels are `data.labels`): its revision,
 * the slots as `name:type`, the tasks; at `standard` and `full` the properties,
 * links, contexts, calculators and the independence rule.
 */
export function profileSummary(
  profile: ProfileJson,
  rev: number | undefined,
  detail: Detail,
) {
  return {
    rev,
    slots: (profile.slots ?? []).map(
      (slot) => `${slot.name}:${slot.type ?? "file"}`,
    ),
    tasks: taskRows(profile, detail),
    ...(detail === "compact"
      ? {}
      : {
          properties: profile.properties ?? [],
          links: profile.links ?? [],
          contexts: profile.contexts ?? [],
          calculators: profile.calculators ?? [],
          independence: profile.independence,
        }),
  };
}

export function ratersView(profile: ProfileJson) {
  const raters = profile.raters;
  return {
    count: raters?.count ?? 1,
    blind: raters?.blind ?? false,
    adjudication: raters?.adjudication ?? "none",
  };
}

/** Agreement per judged answer (M6); compact keeps the headline figures. */
export function agreementView(
  agreement: EvalExamplesAgreement,
  detail: Detail,
) {
  const compact = {
    share: agreement.share_with_majority,
    judged: agreement.examples_judged,
    items: agreement.items,
    majority: agreement.with_majority,
    abstain: agreement.abstain,
    tie: agreement.tie,
  };
  if (detail === "compact") return compact;
  return {
    ...compact,
    items_all_majority: agreement.examples_all_items_with_majority,
    judgments: agreement.judgments,
    ...(agreement.kappa !== undefined ? { kappa: agreement.kappa } : {}),
  };
}

export function queuesView(queues: EvalExamplesQueues) {
  return { ...queues };
}

export function countsView(counts: EvalExamplesCounts | undefined) {
  return counts
    ? {
        total: counts.examples,
        status: counts.by_status,
        split: counts.by_split,
      }
    : undefined;
}

/** A dataset of the list, one row. A dataset of labelled items has its counts; the others are read only. */
export function datasetRow(
  dataset: EvalExamplesDataset,
  counts: EvalExamplesCounts | undefined,
  link: string,
) {
  const kind: string = dataset.kind;
  if (kind !== "examples")
    return {
      id: dataset.id,
      name: dataset.name,
      kind,
      items: dataset.item_count,
      read_only: true,
      console: link,
    };
  return {
    id: dataset.id,
    name: dataset.name,
    kind,
    origin: dataset.origin?.kind,
    profile_rev: dataset.profile_rev,
    items: countsView(counts),
    console: link,
  };
}

// ---- items ----------------------------------------------------------------------

export function itemRow(row: EvalExampleSummary) {
  return {
    id: row.id,
    key: row.key,
    status: row.status,
    ...(row.split ? { split: row.split } : {}),
    ...(row.group ? { group: row.group } : {}),
    annotations: row.annotations,
    ...(row.judgments > 0 ? { judgments: row.judgments } : {}),
    ...(row.uncertain ? { uncertain: true } : {}),
    ...(row.resolved !== undefined ? { resolved: row.resolved } : {}),
  };
}

/** What an annotation is called in a count: its label, its property or its kind. */
export function annotationName(annotation: EvalExampleAnnotation): string {
  const body = annotation.body;
  switch (body.kind) {
    case "label":
    case "exemplar":
      return body.label;
    case "value":
      return body.property;
    default:
      return body.kind;
  }
}

function tally<T>(
  items: T[],
  key: (item: T) => string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const name = key(item);
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

/** The selector's type, never its geometry. */
export function selectorType(
  annotation: EvalExampleAnnotation,
): string | undefined {
  return annotation.selector?.t;
}

/** One annotation as a row. Geometry, `derived_from` and the writer come with `full` (M14). */
export function annotationRow(
  annotation: EvalExampleAnnotation,
  detail: Detail,
) {
  const row: Record<string, unknown> = {
    id: annotation.id,
    kind: annotation.body.kind,
    name: annotationName(annotation),
    stance: annotation.stance,
    ...(annotation.selector ? { selector: selectorType(annotation) } : {}),
    ...(annotation.via ? { via: annotation.via } : {}),
    ...(annotation.uncertain ? { uncertain: true } : {}),
  };
  if (detail !== "full") return row;
  return {
    ...row,
    selector: annotation.selector ?? undefined,
    target: annotation.target,
    body: annotation.body,
    properties: annotation.properties,
    links: annotation.links,
    agent: annotation.agent,
    proposed_by: annotation.proposed_by ?? undefined,
    derived_from: annotation.derived_from,
    adjudication: annotation.adjudication ?? undefined,
    confidence: annotation.confidence ?? undefined,
  };
}

/** A rater's judgment as a row: no id until `full` (M14). */
export function judgmentRow(judgment: EvalExampleAnnotation, detail: Detail) {
  const row: Record<string, unknown> = {
    rater: judgment.agent,
    name: annotationName(judgment),
    ...(judgment.selector ? { selector: selectorType(judgment) } : {}),
    ...(judgment.body.kind === "preference"
      ? { outcome: judgment.body.outcome }
      : {}),
  };
  if (detail !== "full") return row;
  return {
    ...row,
    id: judgment.id,
    selector: judgment.selector ?? undefined,
    body: judgment.body,
    properties: judgment.properties,
  };
}

/** The adjudication of an item: where each judged answer stands. Judgment ids come with `full`. */
export function adjudicationView(
  adjudication: EvalExampleAdjudication,
  detail: Detail,
) {
  return {
    mode: adjudication.mode,
    raters: adjudication.raters,
    resolved: adjudication.resolved,
    items: adjudication.items.map((item) => ({
      result: item.result,
      ...(item.label ? { label: item.label } : {}),
      ...(item.gold ? { gold: item.gold } : {}),
      ...(detail === "full" ? { judgments: item.judgments } : {}),
    })),
  };
}

/** The slots of an item: Files as names and sizes (design 9.2). */
export function slotRows(read: EvalExampleRead, detail: Detail) {
  const files = new Map((read.files ?? []).map((file) => [file.sha256, file]));
  return (read.example.slots ?? []).map((slot) => {
    const file = slot.file ? files.get(slot.file) : undefined;
    return {
      name: slot.name,
      kind: slot.file ? "file" : slot.entity ? "entity" : "text",
      ...(slot.media ? { media: slot.media } : {}),
      ...(slot.width ? { width: slot.width, height: slot.height } : {}),
      ...(file?.name ? { file: file.name } : {}),
      ...(file?.bytes !== undefined ? { bytes: file.bytes } : {}),
      ...(slot.text !== undefined && slot.text !== null
        ? {
            text:
              detail === "full" || slot.text.length <= 80
                ? slot.text
                : `${slot.text.slice(0, 80)}...`,
          }
        : {}),
      ...(slot.candidate_id ? { candidate: slot.candidate_id } : {}),
      ...(detail !== "compact" && slot.file ? { sha256: slot.file } : {}),
      ...(slot.entity ? { entity: slot.entity } : {}),
    };
  });
}

/**
 * The item as `data`: its slots, an annotation tally at `compact`, annotation
 * rows at `standard` and `full` (a page of them, from `offset`), the judgments,
 * and the adjudication. Returns the rows left out as `more`.
 */
export function itemData(
  read: EvalExampleRead,
  detail: Detail,
  page: { offset: number; size: number },
) {
  const example = read.example;
  const annotations = example.annotations ?? [];
  const judgments = example.judgments ?? [];
  const rows =
    detail === "compact"
      ? []
      : annotations
          .slice(page.offset, page.offset + page.size)
          .map((annotation) => annotationRow(annotation, detail));
  const shown = page.offset + rows.length;
  const judgmentRows =
    detail === "compact"
      ? []
      : judgments
          .slice(0, page.size)
          .map((judgment) => judgmentRow(judgment, detail));
  return {
    data: {
      id: read.id,
      key: example.key,
      dataset: read.dataset,
      status: example.status,
      ...(example.name ? { name: example.name } : {}),
      ...(example.split ? { split: example.split } : {}),
      ...(example.group ? { group: example.group } : {}),
      ...(example.independence ? { independence: example.independence } : {}),
      ...(example.labelled_for?.length
        ? { labelled_for: example.labelled_for }
        : {}),
      ...(example.properties && Object.keys(example.properties).length > 0
        ? { properties: example.properties }
        : {}),
      rev: read.rev,
      ...(read.commit_seq !== undefined ? { commit_seq: read.commit_seq } : {}),
      // A save in parts that is open: a write to this item waits for it.
      ...(read.saving ? { saving: read.saving } : {}),
      slots: slotRows(read, detail),
      annotations:
        detail === "compact"
          ? {
              total: annotations.length,
              by_name: tally(annotations, annotationName),
              by_stance: tally(annotations, (a) => a.stance),
              ...(annotations.some((a) => a.via === "mcp")
                ? { via_mcp: annotations.filter((a) => a.via === "mcp").length }
                : {}),
              ...(annotations.some((a) => a.uncertain)
                ? { uncertain: annotations.filter((a) => a.uncertain).length }
                : {}),
            }
          : rows,
      ...(judgments.length > 0
        ? {
            judgments:
              detail === "compact"
                ? {
                    total: judgments.length,
                    raters: new Set(judgments.map((j) => j.agent)).size,
                  }
                : judgmentRows,
          }
        : {}),
      ...(read.adjudication
        ? { adjudication: adjudicationView(read.adjudication, detail) }
        : {}),
    },
    total: annotations.length,
    shown: detail === "compact" ? 0 : shown,
    more: detail === "compact" ? 0 : Math.max(0, annotations.length - shown),
    judgmentsCut:
      detail === "compact" ? 0 : Math.max(0, judgments.length - page.size),
  };
}
