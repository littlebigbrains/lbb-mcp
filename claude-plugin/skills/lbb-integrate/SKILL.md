---
name: lbb-integrate
description: Add Little Big Brain to an application as its memory, search, or retrieval layer, with the TypeScript or Python client. Use when the user is writing code that should store facts in Little Big Brain or read them back, asks which SDK to use, how to model their data as facts, how to write without duplicates on retry, or how to read a write at once.
---

# Adding Little Big Brain to an app

This skill is for code that talks to Little Big Brain. To work with a graph
from the conversation, use the connected tools and the `lbb-remote` skill.

An app reaches Little Big Brain over HTTP. It sends an environment API key as a
bearer token. The key comes from **Connect** in the
[console](https://cloud.littlebigbrain.com). Use a generated client instead of
hand-written requests. Read [concepts](../../reference/concepts.md) for the data
model and the consistency rules.

## Pick the client

- **TypeScript**: `npm i @littlebigbrain/client`

  ```ts
  import { LbbClient } from "@littlebigbrain/client";
  const lbb = new LbbClient({ baseUrl, apiKey, graph: "main" });
  ```

- **Python**: `pip install littlebigbrain`. The package imports as `lbb`. It has
  a sync `LbbClient` and an async `AsyncLbbClient`.

  ```python
  from lbb import LbbClient
  with LbbClient(base_url, api_key=api_key, graph="main") as lbb:
      ...
  ```

Both clients wrap the same generated types, so request and response shapes
match the [API contract](https://github.com/littlebigbrains/lbb-typescript/blob/main/contracts/openapi.json).
A client instance is scoped to one graph. The client docs are at
https://docs.littlebigbrain.com/sdks/typescript/ and
https://docs.littlebigbrain.com/sdks/python/.

## Model the domain

Store durable facts about stable things:

- **Entities**: users, services, tickets, documents, customers, incidents,
  repositories, features. Each has a stable IRI and a label.
- **Relations**: typed links between entities, such as `dependsOn`, `writesTo`,
  or `authoredBy`.
- **Evidence**: the text or source that supports a fact. Keep it. It makes
  results explainable.

Map the isolation of your app to Little Big Brain scope. A customer or workspace
maps to an environment. A product, memory, or docs collection maps to a graph.

## The integration loop

1. Extract entities, relations, confidence, and evidence from events or
   documents.
2. Write the facts with a stable idempotency key. A retry with the same key
   does not duplicate facts.
3. For read-after-write, pass the commit sequence of the write as
   `min_indexed_seq`. A SPARQL read with that floor and no `consistency` is
   strong, so it sees the commit at once. With `eventual`, it returns
   `read_your_writes_pending` until publication reaches the floor.
4. Retrieve with SPARQL or search by meaning. Pass only bounded,
   evidence-backed results to the model.
5. Store decisions and memories that the user approves as new facts.

## Rules

- Keep the API key out of source control, logs, and prompts. Load it from your
  secret store.
- Use separate environments or graphs for test and production data.
- Search hits are candidates. Your app makes the final authorization decision.
  Keep snapshot visibility and filters in force.
- Reuse the HTTP connection for throughput. The clients do this by default.
- Test latency and recovery for your workload before you rely on it.
