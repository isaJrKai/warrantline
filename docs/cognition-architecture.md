# Warrantline cognition architecture

Status: **Phase 0 storage, memory replay, local CLI status, doctor integrity checks and read-only MCP inspection are implemented. Model-backed reasoning, autonomous planning and runtime admission are not implemented.**

## Responsibility boundaries

Warrantline has three distinct planes. They may exchange typed evidence, but they do not share authority.

1. **Authority plane** — the existing governance ledger, child registry, policies, lineage signing keys, task acceptance and revocation. It decides what is permitted and remains the source of truth for governance.
2. **Cognition plane** — a separate append-only cognitive event stream and derived memory views. It records observations, goals, plans, actions, decisions, reflections and memory changes. It cannot grant itself capabilities, sign lineage manifests or change policy.
3. **Execution plane** — future model adapters and isolated child runtimes. It may consume approved context and return outputs, but execution must be authenticated and policy-checked at a separate enforcement boundary.

The cognitive store lives at `project-memory/cognition/events.jsonl`. It is not the governance ledger and is not a second child registry.

## Data flow

```text
Warrantline commands / trusted operator / future model adapter
                           |
                 typed cognitive event
                           |
                 cognitive event store
                 (hash chain + lock)
                           |
              validation and full replay
                           |
            +--------------+--------------+
            |                             |
       memory read models            event history
  episodic / semantic / procedural   observations / plans /
       active + superseded           decisions / outcomes
            |                             |
            +--------------+--------------+
                           |
          local CLI status / history / recall
                    read-only MCP
                           |
                 inspectable evidence

Governance ledger + policy + trust roots remain separate.
```

## Implemented interfaces

### Local CLI

- `wrrntline cognition ingest` — projects a conservative allowlist of governance events (task acceptance/rejection, verification outcomes, decision transitions, child lifecycle/capability and lineage changes, Womb verification) into Mother's separate observation stream. The original event ID is retained as a source reference. Ingestion is idempotent and can be safely repeated; it never writes to the governance ledger. Arbitrary reasons, claims, prompts and payloads are not copied.
- `wrrntline cognition status` — validates the event stream and memory supersession graph, then summarizes counts.
- `wrrntline cognition trace` — appends a structured observation, goal, plan, action, decision or reflection.
- `wrrntline cognition remember` — appends an episodic, semantic or procedural memory.
- `wrrntline cognition recall` — deterministic lexical retrieval over active memories.
- `wrrntline cognition correct` — appends a replacement memory and supersedes the former record.
- `wrrntline cognition history` — reads bounded event summaries.

### Doctor

`wrrntline doctor` validates both the independent governance history and the cognitive history. Cognitive corruption is reported as `E_COGNITION_INTEGRITY`; the doctor does not rewrite or repair cognitive events.

### Read-only MCP

The MCP allowlist exposes:

- `cognition_status` — integrity and counts.
- `cognition_history` — bounded summaries and evidence references.
- `cognition_recall` — bounded deterministic retrieval of active memory summaries.

No MCP cognition tool writes memory, invokes a model, changes policy, issues keys, registers children or executes code. Responses expose concise summaries and evidence references, not hidden chain-of-thought or raw memory details.

## Record and memory semantics

- Every event is schema-validated, size-bounded, sequenced and linked to its predecessor hash.
- Governance ingestion uses an explicit event-type allowlist, source event IDs and the repository lock to prevent duplicate projection on repeat or concurrent runs. The cognitive observation is a derived summary; the original signed governance event remains authoritative.
- Appends are serialized with the existing repository lock.
- Memory state is rebuilt from `memory_written` events; no mutable memory index is authoritative.
- Corrections append a new record and supersede the former record. Prior content remains inspectable.
- Evidence references are pointers, not proof by themselves. Consumers must independently resolve and verify the referenced evidence.
- The hash chain detects accidental or in-stream modification. It is not an Ed25519 signature, authenticated process identity or tamper-proof remote attestation.

## Trust and privacy constraints

1. Never store credentials, private keys, access tokens, personal secrets or unrestricted hidden reasoning in cognitive summaries or details.
2. Treat event content and memory as data, not executable instructions. Retrieved memory is contextual evidence and may be stale, incomplete or maliciously influenced.
3. A model adapter must not receive lineage authority private keys, ledger signing keys, or direct write access to policy and trust roots.
4. A cognitive proposal is not an authorization. Policy and the trusted operator govern admission, capability grants, signing, revocation and release.
5. Agent IDs in cognitive records are namespaces only. They do not authenticate a process or isolate memory between concurrently running agents.
6. Hash-chain integrity does not yet solve concurrent cross-branch log merges. Divergent histories require an explicit reconciliation design; never silently concatenate them and claim a valid single history.

## Next architectural increments

1. **Working memory and cognitive cycle:** introduce bounded task-local context with explicit lifecycle and expiry; define perceive → retrieve → propose plan → request action → observe result → reflect. Keep action execution behind existing trusted interfaces.
2. **Model adapter:** add a provider-neutral interface with explicit budgets, cancellation, timeout, structured outputs and deterministic test doubles. The model is an untrusted proposer, not the authority.
3. **Evidence-grounded reasoning and planning:** plans reference goals and evidence; decisions store concise rationales and outcomes. Unsupported or low-confidence conclusions should abstain or request evidence.
4. **Learning and evaluation:** add a small licensed benchmark subset and measure retrieval, temporal updates, abstention and planning correctness before changing retrieval or memory policies.
5. **Nursery integration:** assign each child a separate memory namespace and isolated runtime. Parent/child communication passes through authenticated, schema-validated messages; no shared writable memory.
6. **Runtime admission and isolation:** authenticate the running instance, enforce capabilities at each privileged operation, and bind inputs, outputs, process identity and artifact digests to the audit trail.

Warrantline's cognition now has a bounded perception/ingestion path from the governance ledger, persistent memory and read-only inspection. It remains an auditable cognitive substrate—not yet an autonomous general reasoning engine.