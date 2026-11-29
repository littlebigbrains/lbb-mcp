---
name: lbb-remote
description: Work with the user's Little Big Brain graph. Use when the user asks a question about data in a Little Big Brain graph, wants to search it by meaning, add or correct facts, import RDF or OWL, design or revise an ontology, check data against SHACL shapes, read the data as it was at an earlier commit, or see the evidence behind an answer.
---

# Working with a Little Big Brain graph

Use the connected Little Big Brain tools. The first call asks the user to
sign in. Read [concepts](../../reference/concepts.md) when snapshot
visibility, temporal records, or provenance matters. The query surface is
SPARQL, plus search by meaning (`lbb_query mode=search`).

## Discover the graph

Start with `lbb_inspect action=guide` in the intended graph. A missing
graph returns bootstrap guidance; `action=graphs` lists available scopes.
`action=ontology` and `action=schema` inspect native metadata. Follow every
returned `next` object to completion; `detail=full` alone does not mean the
entire ontology fit on one page. For `entry_fragment`, concatenate its
`serialized_json` chunks by `char_offset`, then parse the complete JSON entry.
Do not equate native metadata with the RDF axioms stored in the graph.

## Model for the requested purpose

Before publishing a model, derive competency questions from the user's intended
work and available source data. Reuse supplied ontologies and explicit choices.
For a CRM, questions might concern employment, company structure, contact roles,
interactions, or opportunities; model those only where the task needs them.
Represent source-backed facts separately from hypotheses and recommendations.
Keep evidence, confidence, and dates where they change the interpretation.

Choose the write workflow before the first data write:

- Native typed facts: `lbb_configure action=define_ontology` with a friendly
  spec, including `super_types`; then `lbb_commit mode=facts`. Definitions are
  additive. Use `evolve_ontology` for explicit edits and `add_super_types` for
  hierarchy changes. `lbb_json` is an internal serialized ontology, not the
  friendly spec format.
- Complete RDF/OWL: `lbb_rdf action=import` accepts Turtle, N-Triples, N-Quads,
  or TriG unchanged, preserving lists, annotations, and external IRIs. Native
  ontology definition extracts metadata and does not store the complete OWL
  document. A first RDF write selects RDF-native storage, which refuses later
  property-graph commits. Existing property graphs can also accept RDF facts.

The published RDF tier serves only the default RDF graph. Do not use `GRAPH`
or named quads. `lbb_rdf action=update` currently supports only `INSERT DATA`. DELETE, WHERE,
and graph replacement are refused without mutation. For a revised document
that removes axioms, use a new versioned LBB graph and explicitly switch the
consumer after verification; never delete the original as an implicit workaround. Import is additive, so re-importing a changed file does not remove
obsolete axioms. Submit RDF and update text without rewriting external IRIs.

## Preview, apply, and verify

Use `dry_run=true` on `lbb_configure` define/evolve/publish and `lbb_commit`
facts before applying unfamiliar changes. Inspect all warnings and conflicts.
Unknown spec fields are errors; descriptions are reported as unstored metadata.
Repair data conflicts before a restrictive evolution; `allow_data_conflicts`
is deprecated and does not bypass them.

`publish_schema` activates SHACL shapes and mode against an unchanged native
ontology. Its preview checks syntax/compatibility without writes; it does not
audit all existing data. For restrictive shapes, publish `warn`, inspect strong
conformance, repair violations, then switch to `reject`.

After applying, inspect `action=publication` and use `lbb_query` with
`consistency=strong` or the write's `min_indexed_seq`. Handle retryable publication
pending responses. Background maintenance publishes indexes automatically.

Verify both the asserted model and its useful consequences:

- Read native definitions using paginated ontology/schema inspection.
- Query asserted RDF axioms with `entailment=none`, an ordered SELECT, and
  cursor paging in the default graph.
- Run the competency questions with an explicit supported entailment profile:
  `none` (default), `subclass`, `rdfs`, or `owl`. Check expected positive and
  negative answers. Successful upload or a class count alone proves neither
  that the complete ontology was stored nor that inference works.

Query cursors retain scope, commit snapshot, entailment, and consistency. Pass
back `next`; restart if changing the query or read controls. Inspect
`action=why`/`history` for provenance and cite evidence when answering.

## Search by meaning

`lbb_query mode=search` finds instances by meaning over the searchable classes.
Plan it before you run it:

1. `lbb_embeddings action=list` gives the searchable classes, the facts each
   text is made from, and the graph's model.
2. `lbb_query mode=sparql` shows the relationships of a class, on a sample:

```sparql
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?p (COUNT(DISTINCT ?s) AS ?n) (SAMPLE(?l) AS ?example) WHERE {
  { SELECT ?s WHERE { ?s a <CLASS> } LIMIT 500 }
  ?s ?p ?o .
  FILTER(isIRI(?o) && ?p != rdf:type)
  OPTIONAL { ?o rdfs:label ?l }
} GROUP BY ?p ORDER BY DESC(?n)
```

   Write `?o ?p ?s` for the links into the class. `?c rdfs:subClassOf* <CLASS>`
   lists its subclasses.
3. Search with `filter` (`[{"class": …}, {"via": …, "to": …}]`) and
   `explain=true`. Check the resolved relationship and entities, the allowed
   count, and the mode. Then run the search without `explain`.
4. For a question in words, `rerank=true` lets the rerank model (Jev) put
   first the hits that answer it. Each hit then carries `relevance` (0 to 1).
   It adds about 0.3 s. Without `rerank` the graph's search setting decides.
   In SPARQL, add `search:rerank true ; search:relevance ?r` to the search
   triples and `ORDER BY DESC(?r)`. A SPARQL search reranks only then.

A name in `to` resolves against labels, and a small typo still resolves. An
unknown relationship or name answers with the options. Cite hits by their IRI
and class.

## Questions in plain words

When a user asks a question and you do not know the graph's classes and
properties, call `lbb_query mode=question` with the `question`. The server
describes the graph, picks the route (lookup, aggregate, search, history,
schema, unanswerable), writes one checked `SELECT` or `ASK` query, and runs it
(`run` is true by default). Read the rows before you answer, and cite the
query and the commit. When the rows look wrong or empty, call again with a
`context` note on what the data means. An `unanswerable` route means the graph
does not hold the data; say so. When you already know the schema, write the
SPARQL yourself with `mode=sparql`.

## Writes and retries

`lbb_commit` and `lbb_rdf` derive content-based idempotency keys unless an
explicit `idempotency_key` is supplied. Reuse the same key for a retry. An
intentional repetition after intervening edits needs a new key. Keep updates scoped to the requested LBB graph and ontology IRIs.

Other tools cover files (`lbb_files`), review items (`lbb_reviews`), workflows
(`lbb_workflows`), sandboxes (`lbb_sandboxes`), and model choice and evaluation
(`lbb_model_choice`, `lbb_models`, `lbb_evals`). Use them when the task names
that area.

If the Little Big Brain tools are not connected, ask the user to connect the
connector and sign in. In Claude Code, run `/mcp`. The HTTP API for use outside
Claude is documented at https://docs.littlebigbrain.com/. Do not guess an
endpoint URL.
