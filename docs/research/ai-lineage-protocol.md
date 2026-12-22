# AI lineage protocol — research and implementation plan

Status: proposal; no runtime lineage feature is enabled by this document.

## Purpose

Give every AI agent or model artifact created within a Warrantline-governed workflow a verifiable origin, an independently assigned identity, explicitly delegated capabilities, and a revocable relationship to its governing authority.

The relationship is an engineering trust relationship, not an emotional bond or an assumption that a model will remain obedient. A descendant may be copied, modified, fine-tuned, merged, moved to another host, or disconnected. Warrantline must be able to distinguish what can still be verified in each case.

## Existing foundations

Warrantline already provides:

- Ed25519-signed ledger events and explicit local public-key trust anchors.
- Hash-chained, append-only evidence.
- Locked task contracts and independently executed verification.
- Read-only local MCP inspection.
- Worker outcome summaries derived from ledger events.

These are useful foundations, but they do not currently establish individual AI identities, model-artifact lineage, or authenticated descendant admission. Ledger signer identity is not model identity. A self-declared worker name is not an authenticated principal. A read-only MCP tool allowlist is not client authentication or OS isolation.

## Design principles

1. **Identity is distinct from lineage.** Each agent instance or deployable model artifact has its own identifier. Parentage is a separate, signed relationship.
2. **Authority is delegated, never inherited implicitly.** A child receives only the capabilities explicitly granted to it. Creating a child does not grant it the parent's permissions.
3. **Warrantline remains the independent verifier.** A descendant may submit claims, telemetry, proposed tests, and evidence; it cannot certify its own trustworthiness or promote its own policy changes.
4. **Lineage is a graph.** Fine-tuning, distillation, merging, and ensemble construction can have multiple inputs. Do not assume a single-parent tree.
5. **Artifacts and runtime instances differ.** A model hash identifies exact artifact bytes; a runtime identity identifies a particular admitted agent or deployment.
6. **Portable evidence, local authority.** Signed lineage manifests can travel with artifacts. Privileged capabilities require a live, authenticated policy decision from a Warrantline authority or an explicitly delegated verifier.
7. **Revocation is explicit.** Revoking a descendant's authority must not require deleting the model or pretending that its historical lineage never existed.
8. **Fail closed for privileged actions.** Missing, invalid, expired, or unverifiable credentials never grant capabilities.

## Proposed lineage record

A versioned, canonical JSON manifest should eventually include:

- `schema_version`
- `agent_id`: stable random identifier for the logical descendant
- `artifact_digest`: SHA-256 of the exact model/package artifact, when one exists
- `parents[]`: parent agent IDs and parent artifact digests, with relationship type (created, fine_tuned_from, distilled_from, merged_from, or derived_from)
- `created_by`: Warrantline authority/key identifier that signed the admission event
- `creation_event_id`: reference to the signed Warrantline ledger event
- `capabilities[]`: explicit capability identifiers, not free-form natural-language permissions
- `issued_at`, `not_before`, and `expires_at` where applicable
- `policy_digest`: digest of the policy under which the descendant was admitted
- `signature`: signature over the canonical manifest, with an algorithm and key identifier

The manifest must not contain private keys, secrets, bearer tokens, or personal data. The manifest's signature proves who signed the record and that it has not changed; it does not prove that the model is safe, aligned, or faithfully executing the declared policy.

## Proposed lifecycle

1. **Register:** Warrantline creates an identity for a new agent or artifact and records its parent references.
2. **Attest:** The creator supplies artifact and runtime measurements. Warrantline records exactly what was measured and by which trusted verifier.
3. **Admit:** Warrantline issues a bounded capability grant with a policy digest and expiry.
4. **Operate:** The descendant authenticates requests and presents its identity plus grant. A policy enforcement point checks the grant for each privileged operation.
5. **Report:** The descendant submits signed observations, experiment outputs, proposed tests, and failure cases. These are untrusted inputs until independently evaluated.
6. **Review:** Warrantline reproduces relevant tests and evaluates proposals in an isolated environment.
7. **Promote:** Only a separately authorised operator or protected release process can promote changes to Warrantline's own verifier, trust roots, or policy.
8. **Revoke or expire:** Warrantline records revocation/expiry. Offline copies may retain historical manifests, but must not treat stale credentials as current authority.

## Trust boundaries and threat cases

| Threat | Required control |
| --- | --- |
| Child invents or changes its parent | Verify Warrantline signature and ledger event reference |
| Artifact is replaced after registration | Bind manifest to exact artifact digest; re-attest changed bytes |
| Child claims capabilities it was never granted | Check signed capability grant at enforcement point |
| Parent creates a child with excessive authority | Explicit capability allowlist and attenuation; no implicit inheritance |
| Child is copied to another machine | Treat copied identity as a clone; require instance enrollment or a deliberate clone operation |
| Two descendants share a key | Unique instance credentials, rotation and revocation; never embed a shared private key in model weights |
| Child submits malicious verifier improvement | Treat proposal as untrusted; run independent tests and adversarial checks |
| Authority key is compromised | Key rotation/revocation and a protected trust-root recovery procedure |
| Warrantline is unavailable | Define capability-specific offline policy; never silently extend expired privileged grants |

## MVP implementation sequence

### M0 — contract and threat model
- Agree on identity semantics: logical agent, artifact, and runtime instance are separate.
- Define canonical serialization, signature domain separation, key rotation, revocation, and clone semantics.
- Keep the current ledger format backward-compatible.

### M1 — signed lineage manifest library
- Add strict Zod schemas for manifests, parent edges, and capability grants.
- Add canonical serialization and domain-separated Ed25519 signing/verification.
- Reuse the existing key-management principles without reusing the ledger-event signature payload.
- Add unit tests for tampering, unknown signers, malformed digests, duplicate parents, cycles, expired grants, and unsupported schema versions.
- No network service and no automatic model execution.

### M2 — ledger-backed registration
- Add append-only events for identity registration, parent linkage, capability grant, and revocation.
- Validate references and reject cycles or conflicting identity registrations.
- Preserve signed-ledger no-downgrade and immutable-history rules.

### M3 — local CLI and read-only MCP
- Add commands to create/inspect/verify lineage manifests and inspect lineage history.
- Expose read-only lineage inspection through MCP only after the local CLI and schemas are stable.
- Do not expose key issuance, permission mutation, or execution through MCP in this phase.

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
- A child cannot expand its parent's grant.
- A model artifact digest changes whenever the exact artifact bytes change.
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

## Acceptance criteria for the first code increment

- A manifest can be created and verified offline using a trusted Ed25519 public key.
- Any change to signed manifest fields causes verification to fail.
- Unknown signing keys are not trusted by identifier alone.
- Parent references are explicit and support multiple parents.
- Capability grants are explicit, scoped, and time-bounded.
- No runtime privileges or remote connectivity are added in the first increment.
- Tests cover tampering, malformed input, key trust, parent graph cycles, and grant attenuation.
