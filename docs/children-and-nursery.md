# Warrantline child registry (experimental)

This is the first small piece of Warrantline's Mother System: stable child identity and an auditable lifecycle.

It deliberately builds on existing Warrantline foundations rather than introducing another database or execution framework.

## What it provides

- Stable, automatically allocated child IDs (CH-0001, CH-0002, ...).
- A declared name, kind and optional description.
- Event-sourced lifecycle status: registered, active, suspended or archived.
- Ordered state transitions with required operator reasons.
- A read model reconstructed from the existing append-only, hash-chained ledger.
- doctor validation for impossible or conflicting child history.
- capability records anchored to a task that Warrantline has accepted, including the exact accepted commit.

## CLI

Register Scratch:

```bash
wrrntline child register Scratch --kind procedural-learner --description "First computational child"
wrrntline child list
wrrntline child show CH-0001
```

Activate, suspend, resume or archive a child:

```bash
wrrntline child status CH-0001 active --reason "Initial nursery checks passed"
wrrntline child status CH-0001 suspended --reason "Paused for inspection"
wrrntline child status CH-0001 active --reason "Inspection completed"
wrrntline child status CH-0001 archived --reason "Lifecycle closed"
```

Archived children are terminal and cannot be reactivated. Status changes require an explicit reason and are recorded in the ledger. Writes follow Warrantline's base-branch guard and repository lock.

Record a capability only after the child is active and the supporting Warrantline task has passed verification and been accepted:

```bash
wrrntline child capability CH-0001 compose-affine-transform --task T-0007 --note "Accepted implementation composes two affine procedures"
```

The capability record stores the accepted task ID and commit. Replay and `doctor` reject a capability event that appears before its supporting accepted commit, refers to an unknown child, is recorded for an inactive child, or duplicates a capability name. This is evidence bookkeeping, not proof of general intelligence: a human still chooses whether the accepted task meaningfully demonstrates the named capability.

## Trust model

The ledger is the source of truth. The child registry does not maintain a second mutable status file. Every status is derived by replaying child_registered and child_status_changed events.

The registry fails closed on malformed ledger lines, duplicate registrations, status events before registration, stale from-states and forbidden transitions. doctor validates child lifecycle integrity.

## Explicit non-goals of this first slice

This registry does **not** yet:

- execute child code or create a sandbox;
- allocate CPU, memory, GPU, storage or time budgets;
- define developmental profiles or curricula;
- automatically infer that a child has learned a capability;
- promote or distribute learned capabilities;
- provide child-to-mother RPC or MCP mutation tools;
- support parent-child inheritance or multi-child scheduling.

Those are separate capabilities. They must be built on top of child identity and the existing task, packet, lease, verification and ledger mechanisms. The next safe step is an isolated child workspace with a pinned execution image and a tested recovery boundary.

## Research references used as design inputs

- DreamCoder: reusable abstractions and program-library learning — https://arxiv.org/abs/2006.08381
- OpenHands Runtime: separate agent control from isolated execution workspaces — https://github.com/OpenHands/OpenHands
- Learn by Doing: staged challenges, tests and local progress records — https://github.com/zoubingwu/learn-by-doing-skill

These projects are references, not dependencies. No external code or runtime dependency is introduced by the registry.

## Signed artifact lineage

Every `CH-xxxx` identity can own one or more signed artifact identities. `wrrntline lineage sign` binds a model/artifact digest to the child ID and its exact `child_registered` event, then appends a `lineage_manifest_registered` event to the same ledger. Its `agent_<uuid>` is the artifact lineage node, not a replacement for the stable child ID.

```bash
wrrntline lineage keygen
wrrntline lineage sign scratch-lineage-draft.json --artifact scratch-model.bin --out scratch-lineage.json
wrrntline lineage verify scratch-lineage.json
wrrntline lineage revoke agent_<uuid> --reason "Compromised artifact or authority"
```

Descendants must reference previously registered parent artifacts. Warrantline verifies parent digests, explicit child mappings, capability attenuation, expiry bounds and revocation. `doctor` replays the lineage ledger and fails on invalid history. This is signed provenance and lifecycle governance; it is not yet runtime admission or a sandbox.


## Relationship to Warrantline cognition

Warrantline's cognition subsystem is a separate Mother-owned event stream at `project-memory/cognition/events.jsonl`. It records structured observations, goals, plans, actions, decisions, reflections and memory changes. The CLI can inspect and retrieve these records; `doctor` validates the cognitive hash chain and derived memory supersession graph; the MCP surface exposes read-only status, history and recall.

Mother cognition can explicitly ingest a conservative allowlist of governance events as observations. Each projected observation carries the originating ledger event ID, and repeat ingestion is idempotent. The governance ledger remains authoritative; the cognitive stream is a derived evidence view. This does not give a child direct access to the Mother's memory. Child-specific memory isolation and authenticated mother/child messaging remain future work. When introduced, each child must receive a separate memory namespace and runtime boundary. The Mother can send approved context through a schema-validated gateway, but must not silently rewrite a child's private memory or artifact. A child's proposed learning or memory update remains evidence for review, not an automatic change to Warrantline's authority or the child's trust level.

See [the cognition architecture](./cognition-architecture.md) for the planes, interfaces and remaining trust boundaries.
