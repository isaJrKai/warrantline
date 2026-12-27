---
baton_version: 1
id: T-0001
title: Verify one inventory reservation from authoritative evidence
touches:
  - examples/inventory-reservation/**
reads:
  - examples/inventory-reservation/evidence-packet.json
checks:
  - id: inventory-evidence-tests
    type: cmd
    description: replay inventory evidence fixtures against the independent verifier
    run: [npm, test, --, --run, test/unit/inventory-reservation.test.ts]
    covers: [reservation.outcome, inventory.idempotency, inventory.reconciliation]
  - id: scope
    type: diff_scope
    allow: [examples/inventory-reservation/**]
---

## Objective

Establish whether one synthetic reservation changed inventory exactly once using only authoritative system-of-record evidence. Do not use worker execution logs or worker assertions as evidence.

## Definition of done

- One matching reservation and one committed movement reconcile from 10 to 9.
- A repeated request with the same idempotency key cannot create a second stock movement.
- Missing authoritative evidence produces Warrantline's `incomplete` verdict (indeterminate), not success.
- Contradictory authoritative evidence produces `has_failures`.
- A second reviewer can replay the same packet and obtain the same checks and verdict.
