# Synthetic inventory reservation verification

This experiment exercises Warrantline's existing claim → protected-check → independent-verification → ledger/replay model against a synthetic merchant inventory operation. It adds no new core subsystem and contains no merchant/customer data.

## Scenario

A worker is asked to reserve one unit of `DEMO-RICE-5KG` with idempotency key `reserve:RSV-DEMO-1042`. Its response is lost and it retries. The question is not what the worker says happened; it is what the merchant system of record establishes.

The sample packet deliberately omits worker traces, prompts, tool-call logs and completion claims. It contains only synthetic system-of-record records: reservation, committed stock movement and inventory snapshots.

## Evidence authority

| Record | Establishes | Trust boundary |
| --- | --- | --- |
| Reservation row | Reservation identity, SKU, status and idempotency key | Inventory service/database |
| Stock movement | Committed quantity delta and before/after quantities | Transactional inventory ledger |
| Inventory snapshots | Reconciled quantity for the SKU | Inventory projection/system of record |
| Worker trace | What the worker attempted or believes | Excluded |

The movement must be committed atomically with the reservation and protected by a uniqueness constraint on the operation/idempotency key. A retry with the same key returns the original result; it must not decrement stock again. The fixture is static synthetic evidence, not a live Mudaala database connection.

## Verdict mapping

The evaluator returns Warrantline's existing check contract (`pass | fail | skip`) and calls `src/core/verdicts.ts`'s existing `verdict()` function.

| Evidence outcome | Check state | Warrantline verdict | Meaning |
| --- | --- | --- | --- |
| Reservation, exactly one committed movement and final quantity agree | All pass | `all_pass` | VERIFIED |
| Contradiction, duplicate movement, wrong delta or wrong final quantity | At least one fail | `has_failures` | FAILED |
| Required authoritative record absent | One or more skip, no fail | `incomplete` | INDETERMINATE |

Missing evidence is not proof of failure, but it is never success.

## Replay tests

From the repository root:

```sh
npm test -- --run test/unit/inventory-reservation.test.ts
```

Tests cover the successful 10 → 9 reservation, duplicate movements under one idempotency key, missing movement, missing final snapshot, contradictory final quantity, deterministic second-reviewer replay, and ignoring worker trace/self-report fields.

## Warrantline task packet

`examples/inventory-reservation/warrantline-task.md` uses the existing task schema. In a disposable checkout/fixture repository, place it at `project-memory/tasks/T-0001.md`, configure the allowed test command in `.baton/policy.yml`, commit it, then follow the normal lifecycle:

```sh
wrrntline task ready T-0001
wrrntline packet T-0001
# Worker works in its separate branch/worktree.
wrrntline report-check project-memory/reports/R-0001.md
wrrntline verify T-0001 --branch wrrntline/T-0001-inventory-demo --yes
wrrntline log
wrrntline status
```

The task is locked before packet issuance. Warrantline restores protected test/check definitions from the locked base before verification. The worker report is a claim; Warrantline executes the locked checks and records check results and run verdict in its existing append-only ledger.

## Independent reviewer replay

A reviewer receives this revision, the evidence packet and the rules. The evaluator reads no clock, network, worker log or external service. Identical packet bytes and rules produce identical check rows and verdict.

## Limits

This proves evaluator behavior against a synthetic fixture, not correctness of a production merchant database. Production evidence authenticity depends on transactional guarantees, access controls, immutable movement history and export provenance. A JSON file is not itself proof that a real database committed a transaction.
