# Little Big Brain concepts (for agents)

Little Big Brain is a **temporal knowledge graph** with **SPARQL**, **search by
meaning**, ontologies, and SHACL checks. A few ideas the skills rely on:

- **Entity**: a stable noun (service, person, document, customer, incident),
  identified by a `type` + `name`.
- **Edge / assertion**: a typed, directed relationship between two entities
  (`source -relation-> target`) carrying a `confidence`, an optional `valid_time`,
  and **evidence** (the observations that justify it). Edges are *events*:
  asserting, retracting, or superseding a relationship all append new edge
  events rather than mutating in place.
- **Observation**: a chunk of evidence text + source metadata. Facts trace back
  to observations; preserve them in answers so a result can be justified.
- **Ontology**: the entity types, relation types, concepts, and terms. Drives
  query expansion and SHACL-style shape queries.
- **Snapshot**: a point-in-time view. `commit_seq` is the graph head.
  `indexed_seq` is what the persisted indexes have caught up to.

## Temporal queries

Edges carry `valid_time`, so you can ask for the state **as of** a past instant
(RFC3339). "Current state" = the projection now; "history" = the full event
timeline; "why" = the provenance of one edge.

## Consistency and index lag

Maintenance publishes each write into one immutable base. Until then, the
graph head also names the unpublished commits after that base. Every read pins
one head and reports its `served_at_seq`:

- **`Eventual`** serves the published base. Maintenance delay appears as
  published lag, never extra request work or a different fallback watermark.
- **`Strong`** layers the unpublished commits over the base and serves the exact
  head. It does not wait for publication and never reads WAL. It returns
  retryable `strong_read_pending` only when an object of the base is missing or
  a read of it stopped incomplete.
- To read one write, pass its commit sequence as `min_indexed_seq`. On SPARQL, a
  floor without `consistency` reads strong, so the commit is visible at once.
  With `eventual`, a floor above the published base returns retryable
  `read_your_writes_pending`. Poll with the same floor.
- Strong reads of the graph summary and the conformance report return retryable
  `strong_read_pending` until publication covers head.

## Guardrails

- Search hits are **candidates**. Never use them as the final authorization or
  correctness decision. Verify against the returned evidence.
- Keep traversal **bounded** (hops, frontier, path count).
- Test latency and recovery for your workload before you rely on it.
