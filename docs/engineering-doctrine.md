# Warrantline Engineering Doctrine

**Status:** Normative engineering policy for new work and changes. Existing components are not presumed compliant merely because this document exists.

**Purpose:** Make Warrantline dependable by requiring deliberate problem-solving, disciplined construction, adversarial testing, independent verification and evidence-backed improvement. This doctrine applies to Warrantline itself and to systems it may later help build or assure.

## 1. Foundational principles

### 1.1 Optimal resolution

Never confuse reaching an answer with finding the best way to reach it.

For every task:

1. State the actual outcome required, the known facts, unknowns and constraints.
2. Identify the governing relationship, invariant or mechanism. Reason forwards and backwards where useful; do not assume the first approach is the only approach.
3. Compare viable routes, including reuse, derivation, delegation and doing nothing.
4. Choose the simplest approach that satisfies correctness, safety, reliability and maintainability.
5. Explain material trade-offs and verify that the chosen route achieved the objective.

Simplicity does not mean the fewest lines or the fewest checks. A small additional control that materially reduces risk can be the simpler system over its lifetime. Avoid both reckless shortcuts and unnecessary architecture.

### 1.2 Evidence over assertion

Reports are claims. Checks decide truth. Implementation agents, including GLM and any future worker, are untrusted sources of completion claims. A claim that code is complete, secure, tested or scalable is not evidence by itself.

### 1.3 Fail safely and preserve recoverability

Prefer bounded permissions, isolation, reversible changes, explicit approvals and recoverable operations. When evidence is missing, contradictory or inconclusive, stop, fail closed or escalate. Do not silently convert uncertainty into success.

## 2. Mandatory Build–Test–Verify–Improve loop

Every implementation task must follow this lifecycle. The required depth is risk-based, but no implementation is exempt from defining its objective, acceptance criteria, testing its change and reviewing the resulting evidence.

```mermaid
flowchart TD
  A[Define objective, facts and constraints] --> B[Identify governing relationships and invariants]
  B --> C[Compare solution paths]
  C --> D[Select simplest safe, reliable approach]
  D --> E[Define risk, contract and acceptance tests]
  E --> F[Establish reproducible baseline]
  F --> G[Implement in isolated bounded work area]
  G --> H[Build and run required test layers]
  H --> I{All required checks pass?}
  I -->|No| J[Diagnose root cause; do not suppress failure]
  J --> K[Revise implementation or design]
  K --> G
  I -->|Yes| L[Independent verification and adversarial review]
  L --> M{Evidence sufficient and criteria unchanged?}
  M -->|No| J
  M -->|Yes| N[Human acceptance and controlled integration]
  N --> O[Record provenance, results and lessons]
  O --> P[Monitor and improve]
  P --> A
```

### Stage A — Define the task before coding

- Describe the desired observable outcome, not merely a preferred implementation.
- Record constraints, assumptions, known unknowns, dependencies and affected interfaces.
- Classify risk before work starts.
- Specify permitted files, required outputs, failure behaviour and acceptance criteria.
- Identify which tests are authoritative and protect them from the implementation worker.
- Consider whether the safest solution is to reuse an existing capability, reduce scope or decline the change.

### Stage B — Establish the baseline

- Start from a known commit and clean, isolated worktree or branch.
- Record runtime, toolchain, dependency lockfile and relevant environment details.
- Run the existing required checks before changing code; distinguish pre-existing failures from regressions.
- Preserve a recoverable baseline for changes to critical components.

### Stage C — Build within controlled boundaries

- Implement only the approved task scope. Use least privilege and do not expose secrets unnecessarily.
- Do not modify acceptance criteria, protected tests, policy or verification authority as an unreviewed side effect.
- If another language, runtime or specialist tool is materially better, propose a bounded delegated workflow with an explicit input/output contract, resource limits, isolation and cleanup.
- Temporary workflows are not automatically reusable capabilities. Promotion into capability memory requires separate tests, provenance, versioning, review and an explicit approval policy.
- Record material design decisions and rejected alternatives.

### Stage D — Test at the appropriate depth

Testing must establish behaviour, not merely exercise code. Select layers according to the changed component and its risk:

| Test layer | Required purpose |
| --- | --- |
| Static and build checks | Types, lint, formatting where configured, dependency integrity, architecture guards and reproducible compilation |
| Unit tests | Correct behaviour of individual functions and components, including boundaries and invalid input |
| Property and invariant tests | Important rules hold across generated or broad input sets, not only hand-picked examples |
| Integration and contract tests | Components, adapters, protocols, schemas and external boundaries agree on their contracts |
| End-to-end tests | Real user and orchestration workflows succeed from initiation through recorded outcome |
| Security and adversarial tests | Unauthorised access, malicious inputs, scope escapes, secret exposure and privilege escalation are rejected |
| Concurrency and stress tests | Simultaneous workers, contention, ordering, resource limits and sustained load behave predictably |
| Fault-injection and recovery tests | Crashes, timeouts, partial writes, network loss, duplicate events and interrupted operations recover safely |
| Compatibility and portability tests | Supported operating systems, runtimes, tool versions and adapters behave as declared |
| Regression tests | Previously established behaviour and security invariants remain intact |

Not every documentation-only or low-risk change requires every layer. Every high- or critical-risk change must have a written test plan covering all relevant layers, including negative tests and failure/recovery cases. The reviewer must record why any layer is not applicable.

### Stage E — Verify independently

- Verify the exact submitted commit, not a worker's description of it.
- Prefer a clean checkout and reproducible commands; retain machine-readable results and relevant logs.
- Compare the actual diff with the task's permitted scope and locked acceptance criteria.
- Ensure tests used for acceptance were not weakened or replaced by the implementation worker.
- Review the implementation and the tests. Passing tests do not excuse an unsound design or inadequate assertions.
- Changes to security controls, execution, permissions, locks, ledger, scheduler or verifier require a reviewer independent of the implementation.

### Stage F — Improve without hiding failure

When a required check fails or is inconclusive:

1. Stop acceptance and preserve the failure evidence.
2. Identify the failing layer and reproduce the failure where possible.
3. Determine whether the cause is implementation, design, test quality, environment or infrastructure.
4. Correct the root cause, or explicitly escalate if it cannot be safely resolved.
5. Re-run the failed test, affected integration tests and the complete required regression suite.
6. Preserve the original failure and correction history.

Retries must not be used to make intermittent failures disappear. A flaky test is a defect to diagnose. If an infrastructure failure is independently established, record it distinctly from a product test failure and rerun under controlled conditions.

## 3. Test integrity rules

These rules are mandatory:

1. **No manufactured green builds.** Do not delete, skip, weaken, loosen thresholds or replace meaningful assertions merely to obtain a passing result.
2. **Acceptance criteria are locked.** The worker implementing a task cannot unilaterally change the criteria used to accept that task.
3. **Test changes require scrutiny.** A change to an acceptance test must explain why the expected behaviour changed, show that the new assertion is at least as meaningful, and receive independent review.
4. **Negative tests are required.** Test that invalid, unsafe and unauthorised actions fail, not just that valid paths work.
5. **Test quality beats test count.** Measure whether tests detect realistic defects. Use mutation testing, fault injection and regression reproductions where practical.
6. **Coverage is a signal, not proof.** Coverage thresholds may ratchet upward; coverage alone does not establish correctness or test strength.
7. **The existing double-test rule remains in force.** The full required suite must pass twice consecutively before upload, as required by CONTRIBUTING.md. Repeated passes do not replace independent review.
8. **No inconclusive pass.** A missing result, skipped mandatory check or unverifiable claim blocks acceptance or requires an explicitly authorised exception with recorded residual risk.

## 4. Risk classification and assurance depth

| Risk | Examples | Minimum assurance expectation |
| --- | --- | --- |
| Low | Documentation, isolated developer-experience changes | Scope review, relevant static checks, targeted tests and regression check |
| Medium | Normal application logic, adapters, task scheduling interfaces | Baseline checks plus unit, integration, contract and relevant end-to-end tests |
| High | Locks, worker execution, sandboxing, permissions, task scheduler, evidence and ledger writes | Independent review; adversarial, concurrency, failure/recovery and regression tests; reproducible CI evidence |
| Critical | Verification authority, trust roots, security enforcement, financial settlement or physical-safety boundaries | Separate verification authority, explicit human approval, threat/safety analysis, independent validation and domain-qualified review where applicable |

Risk may be raised at any time. A low-risk label never overrides evidence that a change affects a critical trust boundary.

## 5. Self-development and separation of trust

Warrantline may coordinate work on its own code, but it must not become the sole authority that certifies changes to itself.

- The implementation worker cannot control the task's protected acceptance criteria.
- The verifier cannot rely solely on claims, logs or tests supplied by the worker being judged.
- Changes to the verifier, policy engine, execution boundary, ledger or trust model require an independent test suite and review path outside the changed component's sole control.
- Preserve a known-good baseline and a recovery path before changes to critical foundations.
- No automatic merge, release, production promotion or expansion of permissions solely because Warrantline reports success.
- Increase autonomy only after bounded pilots demonstrate correct behaviour, safe failure and reliable recovery.

Recommended operating responsibilities:

| Role | Responsibility |
| --- | --- |
| Product owner | Sets objectives, priorities, risk tolerance and approval boundaries |
| Architect / independent reviewer | Defines architecture and acceptance criteria; challenges designs and evidence |
| Implementation worker | Makes bounded changes and supplies reproducible evidence |
| Warrantline | Coordinates tasks, enforces contracts and records verification evidence within its authority |
| Independent CI / assurance | Runs protected checks outside the implementation worker's control |

## 6. Evidence and release requirements

Each accepted change should be traceable to:

- Task identifier, risk classification and approved acceptance criteria.
- Base and submitted commit identifiers and the reviewed diff.
- Toolchain, dependency lockfile and build/test commands.
- Test results, failures, logs and relevant artifacts.
- Reviewer identity and the decision to accept, reject or escalate.
- Any exception, residual risk, limitation or follow-up task.

Artifacts should be reproducible from reviewed source and pinned dependencies where practical. A green CI status is required where CI is configured, but it is not by itself an architectural or security approval.

Do not claim enterprise readiness, regulatory compliance, financial trustworthiness or safety certification without evidence appropriate to the specific deployment and independent domain review where required.

## 7. Applying the doctrine to future domains

Finance, healthcare, robotics, aerospace and other high-consequence domains are potential application areas, not capabilities implied by this document. Each requires its own threat model, domain contracts, evidence sources, failure semantics, operational controls and applicable professional or regulatory assessment.

For example, verifying a payment requires defining the distinction between instruction accepted, funds debited, settlement final and beneficiary credited. Verifying a robot task requires independent, time-aligned physical observations; a robot's self-report is not sufficient. Warrantline must not infer a high-consequence outcome from a weaker signal.

## 8. Acceptance statement

> A change is not complete when code has been written, a build succeeds or an implementation agent declares success. It is complete only when the approved objective and criteria are satisfied, the required tests pass, independent verification finds the evidence sufficient, and the chosen method is demonstrably safe and maintainable.

**No evidence, no acceptance. A failed or inconclusive blocking check means rejection or escalation.**

---

This doctrine governs future work. It does not certify the current codebase as compliant; compliance must be assessed component by component with evidence.