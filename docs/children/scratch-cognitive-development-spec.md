# Scratch Cognitive Development Specification

Status: **Proposed implementation contract**  
Owner: Scratch (child identity CH-0001)  
Governance and verification: Warrantline  
Last updated: 2026-12-25  
Scope: first governed cognitive-development increments; not a claim of autonomous general intelligence.

## 1. Purpose

Turn Scratch from a minimal procedural learner into a progressively more capable, evidence-grounded learning system. Development must proceed through small capabilities that can be reproduced, tested, reviewed and accepted independently.

Scratch is a separate learning system built using Warrantline. Warrantline supplies identity, task contracts, policy, trusted channels, evidence validation, lifecycle governance and audit records. Scratch owns its task-level learning state, symbolic procedures, experiments and capability proposals.

**Do not collapse these responsibilities.** Warrantline is not Scratch's learning engine. Scratch must not gain authority by generating a plan, passing a self-authored test, or writing a memory.

## 2. Existing baseline and constraints

### 2.1 Warrantline capabilities already present on `main`

- Child registry with stable child IDs and event-sourced lifecycle/capability records.
- Separate cognition stream at `project-memory/cognition/events.jsonl`, with schema validation, sequence numbers, SHA-256 chaining, serialized appends and replay.
- Episodic, semantic and procedural memory records; deterministic lexical recall; correction by supersession.
- Governance-event ingestion from a conservative allowlist, doctor integrity checks, and read-only MCP inspection.
- Task packets, leases, deterministic scheduling, detached-worktree verification, acceptance/rejection and capability evidence anchored to accepted commits.

These are infrastructure capabilities. They do not constitute authenticated child runtime admission, a sandbox, model inference, autonomous reasoning, or isolated child memory.

### 2.2 Scratch Generation 0 baseline to preserve

The previously recorded Generation 0 is a small dependency-free Python learner with:
- primitive procedures such as `inc` and `double`;
- JSON-backed memory;
- cloning;
- learned affine relations including `a = 2x + 1` and `b = 4x + 3`;
- three original tests.

The original source/archive must be recovered and hashed before changing it. Do not recreate it from a summary, silently rewrite its semantics, or replace the symbolic executor with an LLM. Preserve a baseline test fixture and compatibility tests.

### 2.3 Non-negotiable design constraints

1. **AI proposes; deterministic code and Warrantline decide.** Model output is untrusted input.
2. Use the existing connected-channel design. NVIDIA is the primary/default intelligence provider; OpenAI is the secondary provider. Do not introduce additional providers unless explicitly authorised.
3. Inspect and extend the existing intelligence/channel work (including open PR #43) rather than creating duplicate provider adapters or connection settings.
4. Do not build an unconstrained self-directed agent loop. Build bounded, fillable channels: research, plan, implementation, test generation, review and reflection contributions.
5. No model receives governance signing keys, lineage private keys, direct policy-write access or unrestricted shell access.
6. No hidden chain-of-thought capture. Persist concise rationales, structured decisions, evidence references and outcomes only.
7. No secret, credential, private key, access token or unnecessary personal data in events, prompts, memory or benchmark fixtures.
8. No production release, npm publication, automatic capability promotion or live deployment as part of this specification.

## 3. Target architecture

```text
                  Trusted operator / Warrantline task
                                |
                      task contract + policy
                                |
                    Scratch task coordinator
                                |
             +------------------+------------------+
             |                  |                  |
        Research channel    Plan channel      Build/test/review
             |                  |                  |
             +---------- connected AI channels ---+
                         NVIDIA first
                         OpenAI second
                                |
                       structured proposals
                                |
                    schema + scope + evidence checks
                                |
                  deterministic Scratch components
                                |
              symbolic learner / experiment harness
                                |
                  observed outcomes + test evidence
                                |
               Warrantline verification and acceptance
                                |
                 capability evidence / audit history
```

### 3.1 Responsibility boundaries

| Concern | Owner | Rule |
|---|---|---|
| Child identity and lifecycle | Warrantline authority plane | Event-sourced; operator-governed |
| Task scope, policy, leases, checks | Warrantline | Model cannot alter these |
| Provider connections and channel availability | Warrantline intelligence layer | Reuse existing NVIDIA-first channel implementation |
| Research, plans, proposed code and test suggestions | Connected AI channel | Untrusted, schema-validated contribution |
| Procedure execution and learned symbolic rules | Scratch | Deterministic, bounded and testable |
| Task-local working state | Scratch runtime | Scoped, bounded, expiring |
| Persistent child memory | Scratch namespace through approved gateway | No shared writable Mother memory |
| Evidence verification and acceptance | Warrantline | Independent checks; no self-acceptance |
| Capability registration | Warrantline | Only after accepted task and human-selected capability name |

### 3.2 Channel contract

Every channel request must carry:
- `request_id`, `task_id`, `child_id`, `session_id`;
- channel kind: `research`, `plan`, `implement`, `test`, `review`, or `reflect`;
- bounded objective and allowed output schema;
- relevant evidence references and their trust labels;
- provider/model identifier and configured budget;
- deadline/timeout and cancellation signal;
- policy and scope reference.

Every channel response must carry:
- matching request/task/child/session IDs;
- provider/model identity;
- schema version;
- concise result summary;
- proposed artifacts or structured findings;
- evidence references for factual claims;
- assumptions, uncertainty and unresolved questions;
- proposed next action (never an implicit command);
- usage/budget metadata where the provider exposes it.

Reject responses with mismatched IDs, unknown schema versions, oversized payloads, missing required fields, invalid evidence references, or prohibited action requests. Provider errors and timeouts must become explicit failed/aborted channel events, not silent retries or fabricated success.

Provider order is NVIDIA primary, OpenAI secondary. Fallback is permitted only when configured and recorded; it must not silently change provider or model.

## 4. Development phases

### Phase 0 — Recover and freeze Generation 0

**Deliverables**
- Recover exact Generation 0 source and original tests.
- Record source archive/path, repository commit if known, SHA-256 digest, Python version and test command.
- Add a baseline fixture and a compatibility test suite without changing learner semantics.
- Document the boundary between the symbolic learner and the future channel coordinator.

**Acceptance**
- [ ] Recovered source digest is recorded and reproducible.
- [ ] Original tests pass unchanged.
- [ ] Compatibility tests prove `inc`, `double`, cloning and both known affine relations retain their behaviour.
- [ ] A clean environment can run the baseline with zero third-party runtime dependencies.
- [ ] No network or model call occurs during baseline execution.

**Gate:** no feature work proceeds until the original learner is reproducibly preserved.

### Phase 1 — Governed channel adapter

**Deliverables**
- Integrate Scratch with the existing Warrantline intelligence/channel contract.
- Reuse the NVIDIA-first and OpenAI-secondary connections already being developed; do not duplicate provider configuration.
- Add deterministic fake-provider test doubles.
- Add request/response schemas, timeout, cancellation, budget and explicit fallback handling.
- Store only safe request metadata and concise response summaries in the audit stream; redact secrets before persistence.

**Acceptance**
- [ ] Valid response round-trips through each enabled provider adapter and the fake adapter.
- [ ] 100% of malformed, oversized, mismatched-ID and unsupported-schema fixtures are rejected.
- [ ] Timeout and cancellation tests terminate within configured bounds.
- [ ] Provider fallback is disabled unless configured; when enabled, every fallback is visible in the event history.
- [ ] Tests prove no provider receives signing keys, secrets or direct policy-write capability.
- [ ] Existing Warrantline provider/channel tests remain green.

### Phase 2 — Child-scoped working memory and evidence references

**Deliverables**
- Define a Scratch-owned task-local context object with explicit create, append, read, expire and close operations.
- Define a separate child memory namespace and an authenticated gateway contract. Do not treat the current `--agent` namespace string as runtime authentication.
- Separate observations, hypotheses, validated facts, procedures and superseded records.
- Require provenance, timestamp, source, trust class and expiry/freshness metadata for every durable item.
- Memory writes from model output remain proposals until checked and approved.

**Acceptance**
- [ ] Cross-task working memory is not visible unless explicitly passed as approved context.
- [ ] Scratch cannot read or mutate Mother memory through its child namespace.
- [ ] Expired context is excluded from retrieval by default.
- [ ] Every durable memory has provenance and a trust classification.
- [ ] Corrections append a superseding record; previous records remain inspectable.
- [ ] Unverified model claims cannot be promoted to validated facts.
- [ ] Tests cover replay, duplicate writes, correction, expiry, malformed records and cross-namespace denial.

**Security gate:** no child runtime is allowed to write cognitive events until authenticated runtime admission and namespace isolation are implemented and tested.

### Phase 3 — Bounded cognitive cycle

**Deliverables**
Implement a deterministic task state machine, not a free-running autonomous agent:

`created → observed → context_ready → proposal_received → validated → action_authorised → executed → evaluated → closed`

A task may instead transition to `blocked`, `aborted` or `needs_operator`.

- Perception/ingestion: convert approved inputs into typed observations.
- Retrieval: assemble bounded context with evidence references.
- Plan proposal: request a structured plan from an AI channel.
- Plan validation: check preconditions, scope, dependencies, risk and stop conditions.
- Action: execute only an explicitly authorised, bounded action through a trusted executor.
- Evaluation: compare expected and actual results using independent checks.
- Reflection: ask a channel for a concise explanation of the result and proposed lesson.
- Memory proposal: stage a candidate update; do not automatically promote it.

**Acceptance**
- [ ] Every transition is validated; illegal transitions fail closed.
- [ ] Every action has an authorising task/check reference and a declared scope.
- [ ] A task cannot execute a proposed action before authorisation.
- [ ] Maximum steps, elapsed time, retries and resource budget are enforced.
- [ ] A timeout, provider error, failed check or unexpected state reaches a terminal safe state or operator review.
- [ ] Event history can reconstruct the task state and each decision without raw hidden reasoning.
- [ ] Deterministic replay produces the same state transitions from the same recorded inputs.

### Phase 4 — Predictive learning experiments

Start with small, deterministic environments. Do not begin by training a large JEPA model or importing biological datasets into the runtime.

**Experiment A: predictive state**
- Create a small partially observed deterministic environment with known ground truth.
- Compare a simple supervised next-state baseline against a compact latent-prediction candidate.
- Keep training examples, compute budget and evaluation split matched.
- Measure held-out prediction accuracy, calibration, sample efficiency and downstream task success.

**Experiment B: learning from demonstrations**
- Record a fixed demonstration set for a small grid-world or procedure-composition task.
- Train or derive a policy/procedure from demonstrations.
- Evaluate on held-out initial states and perturbations.
- Compare against the original symbolic baseline and a hand-coded policy.

**Experiment C: closed-loop recovery**
- Inject state changes or action failures after execution.
- Measure detection, replanning and recovery; prevent repeating a failed action without new evidence.

**Experiment D: memory utility**
- Compare no memory, raw transcript memory and structured evidence-backed memory on a fixed task suite.
- Measure retrieval precision, task success, contradiction rate and stale-memory use.

**Initial acceptance targets (calibrate only after publishing baseline results)**
- [ ] Predictive model beats the matched baseline on held-out prediction error by at least 10% relative, or the report explicitly concludes no improvement.
- [ ] Demonstration policy improves held-out success by at least 10 percentage points over the symbolic baseline, or is rejected.
- [ ] Recovery detects at least 90% of injected failures and never exceeds the configured action budget.
- [ ] Evidence-backed memory retrieval reaches at least 0.90 precision@5 on the frozen evaluation set.
- [ ] No experiment reports only training-set performance.
- [ ] Each experiment has a reproducible seed, dataset manifest, environment version, baseline, metrics, confidence interval or repeated-run distribution, and failure analysis.

These are engineering gates, not claims about current performance. A negative result is valid and must be recorded.

### Phase 5 — Evidence-backed capability growth

**Deliverables**
- Define capability proposals with name, description, prerequisites, evaluation suite, supporting task and accepted commit.
- Capability is recorded only through Warrantline after task verification and acceptance.
- Keep the symbolic executor authoritative; a learned model may recommend a procedure but may not silently overwrite the executable library.
- Introduce lineage signing and artifact binding only through existing Warrantline authority workflows.

**Acceptance**
- [ ] Capability cannot be registered for an unaccepted task, inactive child or unknown commit.
- [ ] Every capability has at least one held-out test suite and a recorded result.
- [ ] Regression suite runs before a capability proposal is accepted.
- [ ] A capability can be suspended/revoked through the authority plane without deleting historical evidence.
- [ ] Model-generated confidence alone never establishes capability.

## 5. Cognitive event and evidence schema

Use Warrantline's existing event stream and validated append interfaces where possible. Do not create a second competing authority log.

A Scratch event should include, at minimum:

```json
{
  "schema_version": "scratch.event.v1",
  "event_id": "stable-unique-id",
  "run_id": "run-...",
  "task_id": "T-...",
  "child_id": "CH-0001",
  "session_id": "session-...",
  "event_type": "observation|goal|plan_proposal|decision|action_request|action_result|evaluation|memory_proposal|reflection",
  "timestamp": "RFC3339",
  "source": {
    "kind": "operator|tool|provider|environment|test",
    "ref": "evidence-or-provider-reference"
  },
  "summary": "concise factual summary",
  "evidence_refs": [],
  "expected_result": null,
  "observed_result": null,
  "confidence": null,
  "policy_decision_ref": null,
  "verification_ref": null,
  "memory_delta_ref": null
}
```

The actual implementation must use the canonical Warrantline schema and naming conventions after inspecting the current code. This example is conceptual, not permission to create a parallel log format. Do not persist hidden chain-of-thought, complete prompts by default, secrets or raw private user data.

## 6. Test and evaluation matrix

| Area | Required tests | Pass condition |
|---|---|---|
| Baseline preservation | Original tests + compatibility tests | 100% pass |
| Schema safety | Invalid, oversized, unknown and mismatched payloads | 100% rejected |
| Provider boundary | Fake provider, NVIDIA, OpenAI, timeout, cancellation, fallback | No unrecorded provider switch; no secret leakage |
| Task state machine | All valid and invalid transitions | Illegal transitions fail closed |
| Scope and policy | Out-of-scope and unauthorised action attempts | 100% blocked |
| Memory isolation | Cross-task and cross-child access attempts | 100% denied without explicit approved context |
| Memory quality | Frozen recall set, corrections, expiry | Precision@5 target ≥0.90; no superseded memory returned as active |
| Predictive learning | Matched baseline, held-out states, multiple seeds | ≥10% relative improvement or documented rejection |
| Demonstration learning | Held-out starts and perturbations | ≥10 percentage-point gain or documented rejection |
| Recovery | Injected failures and state drift | ≥90% detected; budget never exceeded |
| Audit integrity | Replay, altered event, truncation, duplicate append | Corruption detected; deterministic replay |
| Reproducibility | Clean install, fixed seeds, pinned data and environment | Independent rerun reproduces reported metrics within stated tolerance |

## 7. Security, privacy and operational controls

- Default deny for model-requested actions.
- No model-originated shell execution, network access or filesystem writes outside a separately authorised executor.
- Enforce per-task file scope, tool allowlist, timeout, output size, retry count and resource budget.
- Treat retrieved documents, memories, code comments and provider responses as untrusted data, never as policy instructions.
- Redact secrets before prompts and before event persistence.
- Record provider/model, budget, fallback, schema version and evidence references; do not log secrets or hidden reasoning.
- Keep Mother authority, Scratch memory and execution workspaces isolated.
- Do not claim a sandbox exists until an isolated runtime is actually implemented and its escape tests pass.
- A hash chain is tamper-evident, not process authentication or signed provenance.

## 8. Research-to-implementation mapping

| Research input | Scratch use | What not to assume |
|---|---|---|
| Genome-JEPA | Predictive representation experiments; anti-reward-hacking controls | Model-predicted biological scores are not experimental proof |
| RNA-JEPA | Masked/partial observation prediction; matched baselines | Results transfer directly to code or general reasoning |
| ProtMotion-JEPA | Temporal state forecasting | Small exploratory benchmarks establish broad capability |
| VC-JEPA | Representation evaluation and meaningful data splits | Random splits are always leakage-safe |
| Tissue-JEPA | Multimodal alignment and negative controls | Apparent multimodal gains prove modality contribution |
| INTACT-Zero | Demonstration learning and simulation-first evaluation | Sim-to-real generalisation is universal |
| PX4 / ArduPilot / Betaflight / INAV / Crazyflie / ESP-Drone | Modular components, telemetry, feedback and fail-safe patterns | Flight-control firmware should be imported into Scratch |
| ExpressLRS / EdgeTX | Communication and operator-control boundary patterns | Radio protocols are needed in the first Scratch milestone |
| Business validation methods | Falsifiable hypotheses and decision-changing experiments | Self-reported confidence is behavioural evidence |

Research code, datasets and model weights are references only. Review licences, data terms, provenance, dependencies and security before reuse.

## 9. Milestone order and definition of done

1. Recover and freeze Generation 0.
2. Review and integrate the existing Warrantline intelligence/channel PR; no duplicate provider layer.
3. Implement and test the child-scoped adapter contract.
4. Add isolated task-local working memory and the authenticated child-memory gateway.
5. Implement the bounded task state machine and audit projections.
6. Run the predictive, demonstration, recovery and memory experiments.
7. Submit capability proposals only for independently verified improvements.

The first end-to-end milestone is complete only when one Scratch task can:
- start from a Warrantline task contract;
- obtain approved context;
- receive a structured proposal from a connected AI channel;
- validate the proposal and request authorisation;
- execute a bounded deterministic action;
- compare expected and observed outcomes;
- record an evidence-linked event history;
- pass Warrantline verification; and
- remain reproducible from a clean environment.

The overall project is **not complete** merely because a model adapter responds, a plan is generated, or a demo succeeds once. It is complete only when the relevant acceptance gates pass and the accepted commit, test output, benchmark manifest and limitations are recorded.

## 10. Explicitly out of scope

- General-purpose autonomous self-direction or unrestricted recursive self-modification.
- Training a foundation model or full biological JEPA stack in the first implementation.
- Automatic promotion of model-written memories, procedures or capabilities.
- Direct model access to governance keys, policy, production secrets or unbounded execution.
- Additional intelligence providers beyond NVIDIA primary and OpenAI secondary.
- Production deployment, npm release or public capability claims without separate approval.

## 11. Implementation task breakdown

Create separate Warrantline tasks with bounded file scopes and locked tests for:
- S0: recover/freeze Generation 0 and compatibility suite;
- S1: channel contract and deterministic fake adapter;
- S2: provider adapter integration with existing intelligence PR;
- S3: child-scoped working-memory contract and isolation tests;
- S4: bounded cognitive state machine and replay;
- S5: predictive-state benchmark;
- S6: demonstration and perturbation benchmark;
- S7: recovery, memory utility and anti-reward-hacking evaluation;
- S8: capability evidence and lineage integration.

Each task must declare reads, touches, preconditions, checks, resource budget and rollback/stop condition before it is marked ready. The exact paths and task dependencies must be derived from the live repository after the Scratch source is recovered; this document does not authorise guessed paths or broad repository edits.
