# Warrantline cognition — Phase 0

Status: **implemented as a local, deterministic cognitive trace and episodic-memory substrate**. This is not yet an inference engine or a self-directed reasoning system.

## Purpose

Give the Mother a first persistent cognitive record without coupling cognition to the security ledger or introducing a third-party agent framework.

Phase 0 provides:

- Structured events for observations, goals, plans, actions, decisions and reflections.
- A separate append-only cognitive log at `project-memory/cognition/events.jsonl`.
- A per-event SHA-256 chain that detects edits, truncation inside the stream, malformed records and reordering.
- Episodic, semantic and procedural memory records.
- Deterministic lexical retrieval with agent and memory-type filters.
- Correction by supersession: a new memory points to the prior memory; the prior record remains inspectable.
- A repository lock shared with other Warrantline writers, so concurrent local writes serialize.

## CLI

Record a cognitive trace:

```bash
wrrntline cognition trace observation "The verification run failed" --session session-001 --evidence e-000123
wrrntline cognition trace goal "Verify the memory retrieval experiment" --session session-001 --tags memory,benchmark
wrrntline cognition trace plan "Compare retrieval against a fixed question set" --session session-001
wrrntline cognition trace decision "Do not accept unsupported evidence" --session session-001
wrrntline cognition trace reflection "The plan needs a temporal-recall check" --session session-001
```

Store and retrieve an experience:

```bash
wrrntline cognition remember "LongMemEval tests long-term memory" --session session-002 --type semantic --tags benchmark,memory
wrrntline cognition recall "long-term memory benchmark"
wrrntline cognition history --session session-002
```

Correct a memory without erasing its history:

```bash
wrrntline cognition correct <memory-id> "The corrected result is ..." --details "Why the earlier record changed"
```

The default agent identity is `warrantline_mother`. Use `--agent <id>` when recording or recalling memory for another registered runtime identity. This Phase 0 identifier is a namespace, not authenticated runtime admission.

## Storage and integrity

Cognitive events are not appended to `project-memory/ledger.jsonl`. They live in a separate stream to keep memory volume and cognitive telemetry from changing the authoritative governance ledger. Each event includes a sequence, timestamp, session, agent identity, event kind, concise summary, optional details, tags, evidence references, previous hash and current hash.

The hash chain is tamper-evident, not an authenticated signature. It does not prove who authored an event. The security ledger remains the authority for child identity, accepted work, signing and revocation. Future runtime admission must authenticate the process before trusting its cognitive records.

The log intentionally stores structured observations, plans, decisions, evidence references and short rationale summaries. It is not a raw hidden chain-of-thought archive. Do not place secrets, credentials or unnecessary personal data in cognitive details.

Memory state is reconstructed from the event stream. A correction appends a new memory event with `supersedes_memory_id`; replay marks the old memory as superseded and retains both records. Retrieval currently uses deterministic token overlap. No embedding model, network call, external framework or additional runtime dependency is involved.

## Explicit limitations

- No LLM or local model is invoked; this layer records and retrieves cognitive artifacts supplied by an operator or future cognition engine.
- No autonomous perception, reasoning, planning or reflection is claimed. The event types provide a contract for those mechanisms to report their work.
- Lexical recall is a baseline, not semantic retrieval.
- The cognitive stream is local repository data. Cross-branch concurrent appends may need explicit reconciliation; unlike the governance ledger, Phase 0 does not implement fork-tolerant merges or doctor integration.
- MCP inspection, encrypted/private memory, retention controls, runtime credentials and isolated child workspaces remain future work.

## Next increments

1. Add replay/inspection commands and a benchmark harness using a small, licence-reviewed LongMemEval evaluation subset.
2. Add a working-memory context window and deterministic memory consolidation proposals.
3. Add a model adapter behind an explicit provider boundary; model output remains untrusted until checked.
4. Add authenticated runtime admission and per-agent memory boundaries before enabling children to write cognitive records.
