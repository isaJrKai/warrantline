# AI lineage protocol — research and implementation plan

Status: **offline signed-manifest library and local CLI implemented**. Ledger registration, revocation, Scratch enrollment, MCP lineage inspection, and runtime admission are not yet enabled.

## Purpose

Give every AI agent or model artifact created within a Warrantline-governed workflow a verifiable origin, an independently assigned identity, explicitly delegated capabilities, and a revocable relationship to its governing authority.

The relationship is an engineering trust relationship, not an emotional bond or an assumption that a model will remain obedient. A descendant may be copied, modified, fine-tuned, merged, moved to another host, or disconnected. Warrantline must be able to distinguish what can still be verified in each case.

## Implemented M1 — signed lineage manifest library

The offline library is in `src/lineage/manifest.ts`. A version-1 manifest contains:

- `agent_id`: generated UUID-based logical identity, separate from the artifact digest.
- `artifact_digest`: SHA-256 of exact artifact bytes, encoded as `sha256:<hex>`; the CLI can calculate this directly with `--artifact <path>`.
- `parents[]`: explicit parent agent IDs, artifact digests, and derivation relation types.
- `created_by`: Warrantline authority ID and signing public-key fingerprint.
- `creation_event_id`: optional future ledger-event reference; it is not reconciled against the ledger in this increment.
- `capabilities[]`: unique, explicit capability identifiers.
- `issued_at`, `not_before`, and `expires_at`.
- `policy_digest`.
- `signature`: Ed25519 over sorted canonical JSON with a lineage-specific domain separator.

The lineage authority has its own local private key and trust directory. It does not reuse the ledger-event private key or ledger signature payload. Private keys are kept outside the repository under the Warrantline user config directory and written with owner-only permissions on POSIX systems. Trust is based on explicitly imported public-key PEMs, not on a key ID by itself.

`verifyLineageBundle` verifies signatures and validates parent references, exact parent artifact digests, multi-parent capability attenuation, parent-bounded grant validity, and graph acyclicity. It reports current activity separately from cryptographic validity: an expired manifest remains verifiable as historical provenance but is not reported as active.

## Local CLI

- `wrrntline lineage keygen`
- `wrrntline lineage trust <public-key-file>`
- `wrrntline lineage export-public --out <public-key-file>`
- `wrrntline lineage sign <draft.json> --out <bundle.json> --artifact <artifact-file> [--parents <parent-bundle.json>]`
- `wrrntline lineage verify <bundle.json>`

A draft contains the manifest fields except `signature` and `created_by.key_id`. It must include `created_by.authority_id`. Supplying `--artifact` makes the CLI hash those exact file bytes and replace the draft's artifact digest. Parent manifests and all ancestors must be included in the `--parents` bundle. Every signing key must be explicitly trusted on the verifying machine. Signing refuses to write a bundle that fails verification.

These commands create portable signed provenance only. They do not record ledger events, establish live revocation, authenticate a running model, or admit it to privileged operations. A valid signature is not a model safety or alignment verdict.

## Remaining implementation sequence

### M2 — ledger-backed registration and revocation

- Add append-only events for identity registration, parent linkage, capability grant, and revocation.
- Validate references and reject cycles or conflicting identity registrations.
- Preserve signed-ledger no-downgrade and immutable-history rules.
- Bind `creation_event_id` to an exact signed registration event; `null` must never mean admitted.

### M3 — read-only MCP lineage inspection

- Add read-only lineage inspection after local CLI and schemas are stable.
- Do not expose key issuance, permission mutation, or execution through MCP.

### M4 — Scratch integration

- Scratch requests a child identity from Warrantline before publishing a descendant.
- Warrantline issues a manifest and attenuated capability grant.
- Scratch can submit evidence and proposed verifier tests, but cannot alter Warrantline trust roots or promote its own proposals.

### M5 — runtime admission

- Design authenticated, per-instance credentials and a policy enforcement point.
- This is a separate security project; local stdio MCP must not be mistaken for remote authentication or sandboxing.

## Required invariants

- No private signing key is embedded in a model, prompt, manifest, repository, or descendant artifact.
- A valid lineage signature is not a safety verdict.
- No capability is inferred from parentage.
- A child cannot expand any parent's grant; for multi-parent derivation its grant is bounded by every parent.
- A model artifact digest changes whenever exact artifact bytes change.
- A clone is not silently treated as the same runtime instance.
- Descendant-provided evidence never directly changes verifier code, trust roots, or production policy.
- Revocation and expiry are checked at the authority boundary for privileged actions.
- Existing ledger events remain readable; new event types must not invalidate legacy histories.

## Research questions

1. What is the correct identity boundary for a model that is copied, quantized, fine-tuned, merged, or served by multiple engines?
2. Which runtime properties can be attested portably, and which require a trusted host?
3. How should offline descendants behave when they cannot reach the authority?
4. How can a grant be attenuated across multiple generations without capability escalation?
5. What evidence from NeuralSplice's engine selection, speculative decoding, KV-cache transfer, and rollback mechanisms is useful for admission or audit, without treating performance telemetry as a security proof?
6. How can descendant discoveries improve Warrantline's test corpus while keeping policy promotion independent?
