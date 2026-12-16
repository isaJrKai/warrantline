# Warrantline Security Model

Audience: engineering teams (and agent platforms) deciding whether AI-written
code can be merged based on Warrantline verdicts. This document states what
Warrantline trusts, what it refuses to trust, and where every control is
enforced in code. It is a claim about the codebase, not an aspiration — every
control below names the file that implements it.

## 1. The one-sentence trust position

**Worker self-reports are never trusted; verdicts come only from checks run
locally, on a real checkout, under fences.**

A worker model (Claude, GPT, Cursor, anything) that says "all tests pass"
produces zero evidence. `wrrntline verify` runs the task's locked checks on a
real checkout and records the outcome. Nothing a worker writes can move a
verdict.

## 2. Principals and trust boundaries

| Principal | Trust level | Why |
| --------- | ----------- | --- |
| AI worker (branch + diff + report) | **Untrusted** | LLM output; the entire threat model starts here |
| Report contents (`changed_files`, claims) | **Untrusted** | Cross-checked against the actual diff (`report check`), gaps flagged as honesty gaps |
| Locked checks (defined at `task ready`) | **Trusted** | Frozen when the task is marked ready; workers cannot amend them in-flight |
| `wrrntline verify` process | **Trusted** | Runs on the operator's machine against the real repository |
| `project-memory/ledger.jsonl` | **Evidence** | Append-only, hash-chained; post-keygen events are Ed25519-signed and verified against locally trusted public keys |
| Host OS, git remote, CI runner | **Assumed** | Out of scope (§7); a compromised host defeats everything, as it defeats git itself |

## 3. Threat model

| # | Threat | Vector | Control | Enforced in |
| - | ------ | ------ | ------- | ----------- |
| T1 | Worker lies about passing tests | "tests pass" in the report | Verdict is computed from check runs, never parsed from prose | `src/commands/verify.ts`, `src/core/verdicts.ts` |
| T2 | Worker touches referee territory (tests, task specs, ledger) | Edit `test/`, `project-memory/tasks/**`, `project-memory/decisions/**`, `project-memory/ledger.jsonl`, `.baton/**` | Fenced paths auto-fail the verify unless explicitly named in the task scope | `src/core/check-engine.ts` (always-denied list) |
| T3 | Report inflates its own footprint | `changed_files` omits or adds files | Diff-scope comparison; missing/extra files are flagged (honesty gaps) and surfaced in `growth` as `report_gaps` | `src/commands/report-check.ts`, `src/commands/growth.ts` |
| T4 | Ledger forgery / history rewrite | Direct edit of `ledger.jsonl` | Hash chain plus Ed25519 signatures; `doctor` verifies event signatures against explicit local trust anchors, detects unknown/invalid signers and refuses unsigned downgrade after signing starts | `src/io/ledger-file.ts`, `src/io/ledger-signing.ts`, `src/commands/doctor.ts` |
| T5 | Ledger writes from wrong branch | Appending from a feature branch mid-review | Branch guard: ledger-writing commands refuse off the base branch (override: `--allow-branch`) | `src/io/branch-guard.ts` |
| T6 | Arbitrary command execution via checks | Malicious check command in packet | Command allowlist plus mandatory Docker isolation for every worker-controlled command check; there is no policy override for host execution. Docker disables network, makes rootfs read-only, drops capabilities, blocks privilege escalation, limits resources, uses ephemeral tmpfs and mounts only the worker worktree | `src/core/check-engine.ts` |
| T7 | Secret exfiltration | Credentials in packets, reports, diffs, HTML artifacts, or inherited process environment | Secret scanning and masking, plus a deny-before-passthrough rule that prevents secret-like environment variables from reaching worker-controlled checks even when explicitly named in `env_passthrough` | `src/core/secrets.ts`, `src/io/run-process.ts` |
| T8 | Worker code phones home | Network I/O in `src/` | Zero-network invariant: no http/https/net/dns/tls/fetch in source; static guard + CI gate + CodeQL | `scripts/guard-network.js`, CI |
| T9 | Import cycles rot the architecture | Tangled dependencies as the code grows | Zero-dependency cycle guard, deterministic order, CI-gated | `scripts/guard-cycles.js` |
| T10 | Unknown or unapproved MCP client invokes project tools | Peer sends `tools/list` or `tools/call` over stdio | Default-deny signed per-client credential enrollment and time-bounded `mcp.read-only` approval; operator-gated enroll/approve/revoke; authorization rechecked under the repository lock; Windows MCP tool access and authority changes fail closed. Fixed read-only allowlist remains the only exposed capability. | `src/commands/connections.ts`, `src/mcp/server.ts`, `src/cli.ts` |
| T11 | Orchestrator acts on vibes instead of signals | Humans/agents polling status informally | Machine-actionable exits: `done` exits 0 only when all gates pass; gates/stale/conflicts have dedicated exit codes (flag 4, lease 5, verify-fail 6, gate 7, done 1) | `src/commands/{done,gate,verify}.ts` |
| T12 | Growth metrics gamed by re-running commands | Re-derived numbers drifting from evidence | `growth` derives everything from the ledger only; `--snapshot` sections anchor to the ledger head event id | `src/commands/growth.ts` |

### MCP client admission boundary

The local stdio MCP server now defaults to deny. `initialize` may record a client observation, but neither initialization nor the peer's claimed name/version grants tool access. Each `tools/list` and `tools/call` request must match a locally enrolled 256-bit bearer credential and a signed, unexpired approval whose scope is exactly `mcp.read-only`. The signed ledger stores only a SHA-256 credential fingerprint. The plaintext credential is stored outside the repository in a per-user configuration directory with owner-only permissions on POSIX; a configured directory that resolves inside the worktree is rejected. It is not printed, logged, or included in ledger events. Credential files are scoped to the resolved repository path and connection ID. Connection IDs are stable profile keys derived from peer-asserted name/version/protocol, not unique process IDs; same-user instances with identical metadata share admission.

Authority-changing CLI commands must be run in a trusted local terminal (not an AI-controlled terminal) and require fresh OS password authentication plus exact typed confirmation. The Linux/macOS provider uses system `/usr/bin/sudo` and immediately clears the sudo timestamp after authentication; the mutation itself runs unprivileged; Windows and other unsupported platforms remain default-deny for MCP tool access and operator authority changes until native user-presence and protected-secret providers are reviewed. There is deliberately no prompt-only fallback. Revocation and credential rotation serialize with protected operations under the same repository lock, so a newly starting tool read cannot pass using stale approval after revocation commits.

Unauthenticated identity observations are discovery metadata only: maximum 64 identities, 64 KiB total, one-hour TTL. Denial summaries are rate-limited and do not append untrusted traffic to the signed evidence ledger. A full/corrupt observation cache cannot prevent a previously signed and approved identity from reconnecting; cache integrity is preflighted before credential enrollment mutates the ledger. The MCP transport also bounds JSON-RPC lines to 1 MiB, responses to 256 KiB, and pending requests to 64, returning a retryable overload error on saturation.

`clientInfo` is self-asserted by the peer. Connection IDs are stable profile keys derived from asserted name/version/protocol, not unique process IDs; same-user instances with identical metadata share admission. A matching credential proves possession of the enrolled secret, not the vendor, model, publisher, source code, executable, or binary identity. The observation cache never grants authority. The fixed read-only allowlist remains enforced both when listing and dispatching tools. On unsupported platforms the server can initialize and record a bounded observation, but tool discovery and calls are denied even if a credential file is copied from another OS. Local stdio still runs under the launching OS identity and is not a sandbox; do not expose it through an unauthenticated network bridge.

### Docker sandbox boundary

When `execution.sandbox: docker` is selected, Warrantline disables container
networking, makes the container root filesystem read-only, drops Linux
capabilities, disables privilege escalation, caps PIDs/memory/CPU/open files,
and gives the process an ephemeral `/tmp` tmpfs. The only host bind mount is
the isolated worker worktree, which remains writable so checks can produce
build outputs. On POSIX hosts the container runs as the invoking UID/GID, so
dropped capabilities do not require loosening the private worktree permissions.
This is defence in depth, not a virtual machine: the host
kernel, Docker daemon and container runtime remain trusted. Docker remains an
explicit project policy setting for compatibility with non-Docker environments.
Every worker-controlled command check requires `execution.sandbox: docker`,
regardless of task risk classification. The configured Docker image must be an
immutable `name@sha256:<digest>` reference; mutable tags are rejected by both
the policy schema and the runtime wrapper. With `sandbox: none`, the check fails
before the worker-controlled process starts. There is no project-policy,
task-level, model, or CLI override for host command execution. This invariant
is enforced in the check engine, not entrusted to prompts or worker behavior.

## 4. What verify actually does (the integrity loop)

1. Resolves the worker branch (`wrrntline/<TASK_ID>-*`; legacy `torchpass/<TASK_ID>-*` and `baton/<TASK_ID>-*`
   from before v1.4.0 is auto-detected for in-flight repos).
2. Creates an isolated worktree (`.baton/tmp/wt-<taskId>-<runId>-<pid>`).
3. Runs the task's **locked** checks: command allowlist enforced, output
   persisted to `.baton/runs/<run>/<check>.log`, `{path, sha256}` recorded in
   the `check_result`.
4. Enforces fences and diff scope; scans for secrets.
5. Computes the verdict (`ALL_PASS` / `HAS_FAILURES` / `INCOMPLETE`) from the
   check results — and only appends the verdict to the ledger if the write
   happens on the base branch (T5).

## 5. The ledger (evidence, not a database)

- `project-memory/ledger.jsonl`, JSON lines, max 64 KiB per line.
- Append-only via sanctioned commands under a file lock held across
  read-write-fsync transactions (`src/io/lock.ts`).
- Every event: `prev_hash` (sha256 over the prior event's canonical JSON,
  excluding its own `prev_hash`), deterministic key order.
- `wrrntline ledger keygen` creates an Ed25519 keypair. The private key is
  stored outside the repository under the user's Warrantline OS config directory
  (or the explicit `WRRNTLINE_CONFIG_DIR` (legacy `TORCHPASS_CONFIG_DIR` remains supported) override) with mode 0600 on POSIX.
  The private key is never written to the repository or ledger.
- After key generation, all subsequent sanctioned writes are signed. Each
  signature covers the complete event, including its event ID, timestamp and
  `prev_hash`. Batch writes sign every event. The event hash includes the
  signature, so later links commit to the signed record.
- Public keys are trusted explicitly, not merely because a ledger names a key.
  Share only the public PEM using `wrrntline ledger export-public --out <path>`;
  collaborators import it with `wrrntline ledger trust <public-key-file>`.
  The SHA-256 fingerprint is the key ID. A verifier reports an unknown key as
  an error until it is imported and trusted out of band.
- Legacy unsigned events before the first signed event remain readable and are
  reported as a warning. A non-empty ledger with no signatures is also warned
  as not yet signing-enabled. An unsigned event after signing begins, an
  invalid signature, or an untrusted signer is an error. Appends verify
  existing history and refuse malformed lines, broken hash chains, invalid
  signatures, untrusted signers, or unsigned downgrade.
- Signed history is not silently rewritten by `doctor --fix`: automatic ID or
  reference remapping changes signed content, so repair refuses rather than
  invalidating signatures. Preserve the original signed history and reconcile
  such merges without rewriting those entries.
- Fork-tolerant hash-chain validation remains in place for normal ledger
  appends. Downstream consumers (`growth`, `status`, MCP tools) read only.
- This is local software-key signing, not hardware-backed signing, a trusted
  timestamp, or an external transparency anchor. A machine that can access the
  private key can sign events; truncation resistance still needs an external
  anchor and is a separate future capability.

## 6. Cross-model verification records

When the harness adapter is enabled, a high-risk task's verification record must
include `verified_commit`, the exact commit SHA independently reviewed.
`wrrntline accept` compares it with the latest successful `verify_run.head_commit`;
`wrrntline done` repeats the check at closeout. A review record for an earlier
commit cannot approve a later worker change.

Records created before this requirement are not accepted as proof for a
high-risk task; they must be recreated against the current verified commit.

The record still contains operator-supplied `model_used` and
`reviewer_model` values. Commit binding prevents stale review reuse, but does
not authenticate the external model identity or prove that a model actually
performed the review. This remains an explicit limitation until reviews are
captured through an authenticated provider integration. Closeout also requires
the latest Warrantline verification verdict to be `all_pass`; an old passing
review cannot mask a later failed verification.

## 7. Invariants (machine-checkable where possible)

| ID | Invariant | Checked by |
| -- | --------- | ---------- |
| I1 | Verdicts derive from check results, never from report prose | test suite + `verdicts.ts` |
| I2 | Ledger is append-only and hash-chained; signed events are authenticated against trusted Ed25519 keys | `doctor`, `ledger verify`, `E_LEDGER_CHAIN_BREAK`, `E_LEDGER_SIGNATURE_INVALID` |
| I3 | Fenced paths auto-fail worker diffs | `check-engine.ts` always-denied list |
| I4 | No network modules in `src/` | `guard:network` (CI) |
| I5 | No import cycles in `src/` | `guard:cycles` (CI) |
| I6 | MCP requires signed, expiring per-client read-only admission; only the fixed allowlist is exposed; status inspection performs no writes; no `verify` | Connection-admission + MCP integration tests; `connections.ts`, `mcp/server.ts`, `status.ts` |
| I7 | Ledger writes require base branch (or explicit override) | `branch-guard.ts` |
| I8 | Every worker-controlled command check requires Docker isolation and an allowlist entry; no configuration or model can authorize host execution | `check-engine.ts` + policy schema strictness |
| I9 | Secrets are detected/masked in outputs and secret-like process variables never reach worker checks through passthrough | `secrets.ts` + `run-process.ts` |
| I10 | Generated artifacts (status.html, growth.html) are deterministic, escaped, JS-free | `status-html.ts`, `growth-html.ts` |
| I11 | Coverage thresholds only ratchet upward | `vitest.config.ts` + CI coverage job |

## 8. Explicit non-goals (what this does NOT protect against)

- **Host compromise.** If the machine running verify is compromised, verdicts
  and the ledger are forgeries waiting to happen. This is the same boundary
  git itself draws.
- **Remote compromise.** A malicious git remote or CI runner can rewrite
  history. Mitigate with signed pushes and branch protection on your forge;
  Warrantline signatures (tags, provenance) are additive evidence.
- **Compromised locked checks.** If a malicious command is allowlisted in
  `.baton/policy.yml`, verify executes it. The allowlist is operator-owned;
  review it like you review CI config, because it is CI config.
- **Confidentiality.** Warrantline verifies local work; it does not transport
  or encrypt it. Packets are pasted (or sent via MCP) by you.

## 9. Supply chain (this repo's own hardening)

- Runtime dependencies: `commander`, `picomatch`, `yaml`, `zod` — four,
  deliberately. New runtime deps require written justification.
- CI (`.github/workflows/ci.yml`): least-privilege `permissions: contents:
  read`, `persist-credentials: false`, lockfile-exact `npm ci`, 3-OS ×
  Node 20/22/24 matrix, coverage ratchet, `npm audit --omit=dev
  --audit-level=high`, SPDX SBOM artifact per main-branch commit.
- CodeQL weekly (`security-extended`) on javascript-typescript.
- Dependabot weekly for npm and GitHub Actions.
- The release path is `npm publish --provenance` once public, so builds are
  attested to this repository.

## 10. Reading the exits (for orchestrators, human or machine)

| Exit | Meaning |
| ---- | ------- |
| 0 | The requested signal is trustworthy (verify passed, done gates passed) |
| 1 | `done` gates not satisfied — not ready |
| 3 | Ledger anomaly (duplicate event id, non-increasing id) — stop and investigate |
| 4 | Flagged / needs escalation (branch guard, upgrade stub, etc.) |
| 5 | Lease conflict — exclusive dispatch rights held elsewhere |
| 6 | Verify failed — the work is not good yet |
| 7 | Gate failed — CI health gate (doctor + stale + conflicts + flow) says no |

An orchestrator should treat exit 0 as the only "act on it" signal.
Everything else is information.
