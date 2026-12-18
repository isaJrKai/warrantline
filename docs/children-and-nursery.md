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

## Trust model

The ledger is the source of truth. The child registry does not maintain a second mutable status file. Every status is derived by replaying child_registered and child_status_changed events.

The registry fails closed on malformed ledger lines, duplicate registrations, status events before registration, stale from-states and forbidden transitions. doctor validates child lifecycle integrity.

## Explicit non-goals of this first slice

This registry does **not** yet:

- execute child code or create a sandbox;
- allocate CPU, memory, GPU, storage or time budgets;
- define developmental profiles or curricula;
- promote or distribute learned capabilities;
- provide child-to-mother RPC or MCP mutation tools;
- support parent-child inheritance or multi-child scheduling.

Those are separate capabilities. They must be built on top of child identity and the existing task, packet, lease, verification and ledger mechanisms. The next safe step is an isolated child workspace with a pinned execution image and a tested recovery boundary.

## Research references used as design inputs

- DreamCoder: reusable abstractions and program-library learning — https://arxiv.org/abs/2006.08381
- OpenHands Runtime: separate agent control from isolated execution workspaces — https://github.com/OpenHands/OpenHands
- Learn by Doing: staged challenges, tests and local progress records — https://github.com/zoubingwu/learn-by-doing-skill

These projects are references, not dependencies. No external code or runtime dependency is introduced by the registry.
