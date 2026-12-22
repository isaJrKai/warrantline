# Warrantline AI lineage protocol

Status: **signed manifests, child-registry binding, ledger registration, revocation and doctor replay are implemented**. Scratch auto-enrolment, MCP lineage inspection and authenticated runtime admission remain future increments.

## Identity model

Warrantline uses two deliberately separate identity layers:

- `child_id` (`CH-0001`, etc.) is the stable, event-sourced identity in the Mother System child registry. It owns the lifecycle state: registered, active, suspended or archived.
- `agent_id` (`agent_<uuid>`) identifies one exact AI artifact/agent lineage node. A single child can have multiple agent/artifact versions over time without replacing its child identity.

Each manifest stores the `child_id` and the exact `child_registered` event ID. The ledger then records the manifest digest, signer key ID, artifact digest, validity window and exact parent references. This binds portable cryptographic provenance to Warrantline's source-of-truth ledger.

## Manifest contract

A version-1 signed manifest contains:

- `schema_version`: 1.
- `child_id`: existing Warrantline child registry identity.
- `agent_id`: generated logical artifact/agent identity.
- `artifact_digest`: SHA-256 of exact artifact bytes, represented as `sha256:<hex>`.
- `parents[]`: exact parent agent IDs, child IDs, artifact digests and derivation relation (`created`, `fine_tuned_from`, `distilled_from`, `merged_from`, or `derived_from`).
- `created_by`: Warrantline authority ID and signing public-key fingerprint.
- `creation_event_id`: exact `child_registered` ledger event ID for the child.
- `capabilities[]`: unique, explicit capability grant identifiers.
- `issued_at`, `not_before`, `expires_at`, and `policy_digest`.
- `signature`: Ed25519 over sorted canonical JSON using a lineage-specific domain separator.

The manifest signature proves signer identity and integrity, not safety, alignment or truthful execution. The artifact digest binds exact bytes; changing the model file requires a new manifest.

## Authority and graph rules

1. The lineage authority uses its own Ed25519 key pair, separate from the ledger-event signing key.
2. Private keys remain outside the repository and are written with owner-only permissions on POSIX systems. A private key is never embedded in model weights, prompts, manifests or descendant artifacts.
3. A public key is trusted only when explicitly imported out-of-band. A key ID alone never creates trust.
4. Every parent manifest must already be registered in the Warrantline ledger, not revoked, and linked to its original child identity and exact artifact digest.
5. Each child is restricted to the intersection of its parents' capability grants. It cannot outlive any parent grant.
6. Parent graphs are explicit directed acyclic graphs, supporting fine-tuning, distillation and multi-parent merges.
7. Signing requires the target child and every parent child to be active. Verification also checks current child lifecycle and manifest expiry.
8. Revocation is append-only. Historical signed evidence remains inspectable, but a revoked manifest cannot serve as a parent or pass current verification.

## CLI

Create the child identity using the Mother System, then activate it after the appropriate checks:

```bash
wrrntline child register Scratch --kind procedural-learner
wrrntline child status CH-0001 active --reason "Nursery checks passed"
```

Create the dedicated lineage authority once:

```bash
wrrntline lineage keygen
wrrntline lineage export-public --out lineage-authority-public.pem
```

Prepare a draft JSON with `schema_version`, `child_id`, `artifact_digest`, `parents`, `created_by.authority_id`, `creation_event_id: null`, `capabilities`, `issued_at`, `not_before`, `expires_at` and `policy_digest`. Use the CLI to hash the real artifact, sign it, write the bundle and append the registration event:

```bash
wrrntline lineage sign scratch-lineage-draft.json --artifact scratch-model.bin --out scratch-lineage.json
wrrntline lineage verify scratch-lineage.json
wrrntline lineage revoke agent_<uuid> --reason "Signing authority compromise confirmed"
```

To sign a descendant, pass the already registered ancestors in `--parents <bundle.json>`. The signing command verifies the existing parent registrations and requires all parent identities to remain active and unrevoked. Parent manifests are included in the child output bundle for portable verification.

On another machine, import the authority public key explicitly before verifying. Its Warrantline ledger must also contain the corresponding child and manifest registration events; a detached bundle alone does not prove that the issuing system has registered it.

## Ledger and doctor

Two events extend the existing ledger:

- `lineage_manifest_registered` binds `child_id`, `creation_event_id`, `agent_id`, `artifact_digest`, canonical manifest digest, signer key ID, validity window and parent artifact references.
- `lineage_manifest_revoked` irreversibly revokes a registered `agent_id` with an operator reason.

`replayLineageRegistrations` reconstructs registration and revocation state from the append-only event sequence. It rejects duplicate identities, unregistered or revoked parents, mismatched child/artifact references, invalid child-registration pointers, non-active child registration, and grants that exceed parent validity. `wrrntline doctor` runs this replay and reports broken lineage history as an integrity error.

Child-level suspension or archival also blocks new descendant signing and current verification. Existing lineage history is not deleted.

## Relationship to Womb IR and Scratch

Womb IR describes and checks declarative JSON input/output contracts for a Warrantline child; it does not execute that child. Signed lineage adds cryptographic provenance for exact model/artifact bytes and ledger-linked derivation history. These are complementary: Womb checks declared behavior at its JSON boundary, while lineage checks who registered an artifact, what it derives from, what grant it carries and whether that grant is still current.

Scratch should request a Warrantline child identity before publishing a new descendant, then ask Warrantline to sign and register each artifact. Scratch may submit observations, traces, proposed tests and failures as untrusted evidence. It must not self-certify, alter Warrantline trust roots or promote its own verifier changes.

## Remaining trust boundary

This implementation does **not** yet authenticate a running process, prove that a particular model produced a claimed output, enforce runtime capabilities at an execution boundary, provide OS/container isolation, or expose authenticated remote admission. The `capabilities` list is a signed grant record; until a runtime enforcement point is built, it is not an operating-system permission or sandbox.

Future increments:

1. **Scratch enrolment:** use the child registry and signed manifest APIs directly in Scratch's creation workflow.
2. **Read-only MCP:** expose lineage status and evidence without key issuance or permission mutation.
3. **Runtime admission:** add per-instance credentials, challenge/response and policy enforcement at each privileged operation.
4. **Isolated execution:** pin execution images and bind runtime logs, inputs, outputs, exit status and artifact hashes to one independently verified trace.
5. **Verifier improvement loop:** let descendants submit candidate tests; Warrantline reproduces them in isolation, reviews them and promotes changes only through a protected release path.

NeuralSplice's engine selection, speculative decoding and KV-cache transfer can later provide execution telemetry. Such telemetry is useful for reproducibility and audit, but is not a cryptographic proof that a model is safe or that an output is correct.
