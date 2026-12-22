# WARRANTLINE

**Repo-native continuity and verification kit for AI-assisted development.**

Warrantline lets you hand coding work to AI workers with a simple contract: **reports are claims, checks decide truth.** A worker model saying "all tests pass" means nothing; a test run decides everything.

```
             ┌────────────────────────────────────────────────┐
             │  wrrntline task new → ready → packet               │
             │  (scope, checks, context brief, trusted header)│
             └───────────────────────┬────────────────────────┘
                                     │ paste packet / MCP
                              ┌──────▼──────┐
                              │  AI worker  │  Claude / GPT / Cursor / ...
                              │ own branch  │
                              └──────┬──────┘
             ┌───────────────────────▼────────────────────────┐
             │  wrrntline report check → verify → accept / reject │
             │  (tests run, diff scope, greps, secrets, ledger)│
             └────────────────────────────────────────────────┘
```

## Why

Handing a task to an AI model today works like this: you paste a long briefing, the model edits files, and it tells you it is done. Sometimes it is lying — the Stage 0 trial caught a worker claiming "All tests pass" when 2 of 6 tests failed. Warrantline replaces that trust with mechanics:

1. **Packets** — the task compiles into a short structured brief (250–1100 tokens vs 2000–3000 freeform) with a trusted header, constraints, decisions, and an explicit `Omitted:` footer for everything cut.
2. **Checks** — every task carries mechanical checks: `cmd` (run tests), `diff_scope` (only allowed files may change), `grep` (must / must-not match), `file_exists`, `contract`, `no_secrets`, `report_matches`.
3. **Ledger** — every event (packet issued, claim made, check result, accept/reject) is an append-only line in `project-memory/ledger.jsonl`, replayable for audit. The ledger is hash-chained; run `wrrntline ledger keygen` to sign subsequent events with Ed25519. Private keys stay in the user's OS config directory, public keys must be explicitly trusted by collaborators, and `wrrntline doctor` verifies signatures. Legacy entries remain readable but are not retroactively signed.
4. **Memory** — `project-memory/` carries state (STATE.md), doctrine (`decisions/`), evidence (claims + ledger), and provenance (git history). Freshness decays: when anchor files change, verified claims go `stale`.

## Quickstart

Install the CLI from npm only after confirming that the version is publicly available:

```bash
npm view wrrntline@1.8.1 version
npm install -g wrrntline@1.8.1
wrrntline init                      # scaffold project-memory/, .baton/policy.yml, pointer blocks
# Optional trust upgrade: enable signed events before starting a new ledger history.
wrrntline ledger keygen              # private key stays outside this repository

wrrntline decide "Globs use picomatch with dot:true" --key core.globs --areas "src/core/**"
wrrntline decide accept D-0001

wrrntline task new "Implement src/core/globs.ts" --touches "src/core/globs.ts,test/globs.test.ts"
# edit project-memory/tasks/T-0001.md — objective, checks, reads
git add project-memory/tasks/T-0001.md && git commit -m "task T-0001"
wrrntline task ready T-0001         # locks the task (hash + base commit recorded)

wrrntline packet T-0001             # prints/writes the worker brief
# hand the packet to any AI worker; it works on its own branch and writes
# project-memory/reports/R-XXXX.md with its claims

wrrntline report check project-memory/reports/R-0001.md
wrrntline verify T-0001             # runs the checks; prints the verdict table
wrrntline accept T-0001             # or: wrrntline reject T-0001 --reason "..." --follow-up "..."
```

Warrantline never merges. Accept records the verdict; merge through your normal PR process.

## Commands

| Command | Purpose |
| --- | --- |
| `wrrntline init` | Scaffold `project-memory/`, `.baton/policy.yml`, pointer blocks. `--rules-file <path>` also writes the pointer to `.cursorrules` etc. |
| `wrrntline decide` / `decide accept\|reject` | Record architectural decisions with `areas` (globs) |
| `wrrntline task new\|ready\|list\|show\|lint\|block\|unblock\|unlock` | Task lifecycle; `ready` locks with hash; `lint` shows check strength; `new --allow-protected` lets the task change test files |
| `wrrntline child register/list/show/status/capability` | Experimental child identity, lifecycle and evidence-backed capability registry |
| `wrrntline cognition ingest/status/trace/remember/recall/correct/history` | Governance observation ingestion, cognitive event integrity, persistent memory and versioned corrections |
| `wrrntline packet <T-id>` | Compile the worker brief under a token budget |
| `wrrntline report check <path>` | Validate a closeout report against the real diff |
| `wrrntline verify <T-id>` | Run all checks in a detached worktree; verdict table with check strength |
| `wrrntline accept / reject` | Close out a task; reject spawns follow-up tasks |
| `wrrntline stale` | Claims whose anchor files changed since verification |
| `wrrntline conflicts` | Decision and claim conflicts (`--ack` / `--unack`) |
| `wrrntline status` | Summary; `--html` single-file page; `--ci` Markdown table for PR comments |
| `wrrntline dashboard` | Generate a responsive, read-only control-centre snapshot at `.baton/dashboard.html` (`--out <path>` to choose another location) |
| `wrrntline doctor` | Structural integrity: governance ledger, signatures, child/lineage history, cognitive hash chain, memory supersession, duplicates and orphan worktrees. `--fix` never rewrites signed or cognitive history |
| `wrrntline ledger keygen / trust / export-public / verify` | Generate a local Ed25519 signer, import/export trusted public keys, and verify signed events |
| `wrrntline log` | Ledger history |
| `wrrntline search <query>` | v1.3: BM25 retrieval over repo files (`--top`, `--glob`, `--json`). Without a query: filtered ledger search (`--task`, `--type`, `--last`, `--limit`, `--offset`) |
| `wrrntline next` | v1.3: deterministic scheduler — next eligible task (deps done, no area conflict with in-flight work) |
| `wrrntline lease take\|release\|list` | v1.3: exclusive area leases with TTL (`lease_acquired` / `lease_released` events; expiry recomputed by replay) |
| `wrrntline done` | v1.3: computable Definition of Done — 7 gates (G1 all tasks done, G2 zero stale claims, G3 zero unack conflicts, G4 doctor clean, G5 no proposed decisions, G6 STATE.md ≤ 60 lines, G7 no escalated tasks). Exit 0 only when all pass |
| `wrrntline gate` | v1.3: CI health gate (doctor + stale + conflicts + task flow); exit 7 on fail; `--init` writes the workflow |
| `wrrntline harness enable\|init\|build\|diff\|report\|verify\|clean` | Phase H (flag `harness_adapter`, default OFF): one canonical harness in `.baton/harness/` compiled into Claude Code / Codex / Gemini CLI / Cursor / GLM files; import report, secret-scanned builds, conflict-safe, parity-verified (new targets start experimental) |
| `wrrntline workers` | v1.3: worker reputation from report front matter + ledger outcomes (score = 10·accepted − 5·rejected − 1·verify_fails) |
| `wrrntline mcp` | Local stdio MCP server with a fixed read-only inspection surface; it inherits the launching user's OS privileges and is not a sandbox |
| `wrrntline upgrade / migrate` | Reserved for v2 (exits 4) |

## Cognition (Phase 0)

Warrantline now has a small, local cognitive record and memory substrate. It records observations, goals, plans, actions, decisions and reflections in a separate hash-chained stream at `project-memory/cognition/events.jsonl`. It also stores episodic, semantic and procedural memories, retrieves them using deterministic lexical matching, and preserves corrections as new records that supersede (rather than erase) prior memories.

```bash
wrrntline cognition trace observation "Verification failed" --session session-001 --evidence e-000123
wrrntline cognition trace goal "Evaluate memory recall" --session session-001
wrrntline cognition remember "LongMemEval evaluates long-term memory" --session session-002 --type semantic --tags benchmark,memory
wrrntline cognition recall "long-term memory benchmark"
wrrntline cognition history --session session-002
wrrntline cognition correct <memory-id> "Corrected memory summary" --details "Reason for correction"
```

The default agent namespace is `warrantline_mother`; it is not yet an authenticated runtime identity. Cognitive events are separate from the governance ledger. Their hash chain detects tampering but is not a cryptographic signature. Phase 0 records structured traces and concise rationales; it does not invoke an LLM, capture hidden chain-of-thought, or claim autonomous reasoning. See [the Phase 0 design and limitations](docs/cognition/phase-0.md).

## Child registry (experimental)

Warrantline can record computational child identities and lifecycle state in its existing append-only ledger. Child IDs are allocated as CH-0001, CH-0002, and so on. The registry is event-sourced: the ledger is the source of truth, not a second mutable status database.

```bash
wrrntline child register Scratch --kind procedural-learner --description "First computational child"
wrrntline child list
wrrntline child show CH-0001
wrrntline child status CH-0001 active --reason "Initial nursery checks passed"
wrrntline child status CH-0001 suspended --reason "Paused for inspection"
```

Lifecycle states are registered, active, suspended and terminal archived. Status changes require an operator reason and are checked against the previous state. See [the child registry design](docs/children-and-nursery.md).

Capability records require an active child and an accepted Warrantline task; they retain the exact accepted commit as evidence. They do not automatically infer learning or prove general intelligence. The registry still does not execute child code, create a sandbox or define curricula.

## MCP server

Any MCP client (Claude Desktop, Cursor, your own agent) can consume the project ledger:

```json
{
  "mcpServers": {
    "wrrntline": { "command": "wrrntline", "args": ["mcp"] }
  }
}
```

The current MCP implementation exposes a fixed read-only inspection allowlist: `list_tasks`, `get_task`, `status`, `stale`, `conflicts`, `doctor`, `search_events`, `search_files`, `next_task`, `project_done`, `list_workers`, `lease_list`, `gate`, and `growth_summary`. Packet issuance, lease mutation, and verification are not exposed through MCP.

**Important security boundary:** this is a local stdio server, not a sandbox or a remote service. Connected MCP clients inherit the privileges of the OS user running Warrantline. The current implementation enforces a read-only tool surface, but does not yet implement operator-enrolled client credentials, per-client approval, expiry, or revocation. Do not expose it through an unauthenticated network bridge. See [the security model](docs/security-model.md) and the tracked [MCP connection-admission work](https://github.com/isaJrKai/warrantline/issues/29) for the remaining boundary.

## Retrieval (v1.3)

Packets now carry a **retrieved-context tier**: BM25 over the repo (k1 = 1.5, b = 0.75) ranks files against the task title + touches and adds scored one-line snippets. Same security bar as packet file inclusion — `never_include` globs and per-file secret scans apply, files already present as `reads` are excluded, and `retrieval_snippets: 0` in `.baton/policy.yml` disables the tier. `wrrntline search "query"` exposes the same engine on the CLI. Deterministic, no AI call, no network.

## Growth record (v1.5.0)

`wrrntline growth` turns the ledger into a **verified-work growth record**: outcomes per task (accepted / rejected / escalated / open), first-pass rate, rework depth (failed verify runs per accepted task), check pass/fail counts, claim verification stats, report-honesty gaps, weekly cadence, and per-worker stats attributed via leases. Bailo-style lifecycle monitoring, Warrantline-native: every number is derived from the hash chain of verified work — never self-reported, no second store. `--json` for machines, `--html` writes a single-file monitor (`.baton/growth.html`, inline CSS + SVG, no JavaScript), and `--snapshot` appends a dated, ledger-anchored section to `project-memory/GROWTH.md` (append-only; tamper-evidence comes from the head event id it cites). The MCP server exposes the same summary as `growth_summary`.

## Dashboard

`wrrntline dashboard` generates a self-contained, responsive control-centre snapshot from the current repository. The main view prioritizes the task queue, execution activity, scheduler recommendation, verification integrity and items needing attention; worker outcome attribution stays secondary. The dashboard is intentionally read-only: state-changing operations remain in the CLI and keep their existing verification and policy gates. It uses no network access, external assets, JavaScript or additional dependencies. Regenerate the file after repository state changes. This is a local snapshot, not a hosted live service.

## Orchestrator core (v1.3)

The orchestrator is deterministic tooling around the same ledger — no AI in the loop for scheduling or termination:

- `wrrntline next` — picks the oldest `ready` task whose dependencies are all `done` and whose `touches` don't overlap any in-flight (assigned / in_review / needs_work) task. Prints the queue and why the rest are blocked.
- `wrrntline lease take <T-id> --worker <name> [--ttl 120]` — exclusive dispatch rights over a task's touch areas. Overlapping active lease => exit 5. Leases survive restarts (expiry is recomputed from ledger timestamps) and use the same static-prefix overlap semantics as decisions.
- `wrrntline reject` twice on a task → an `escalated` event is appended automatically; escalated tasks are excluded from auto-dispatch until a human decides (`wrrntline done` gate G7 reports them).
- `wrrntline workers` — reputation derived from evidence: report front matter (`worker:`) joined with ledger outcomes.
- `wrrntline done` — the computable Definition of Done. Seven gates, all mechanical:

  - **G1** every task ends `done` (rejected tasks pass only via a done follow-up)
  - **G2** zero stale verified claims
  - **G3** zero unacknowledged conflicts
  - **G4** `doctor` reports no errors
  - **G5** no decisions left `proposed`
  - **G6** `STATE.md` present and <= 60 lines
  - **G7** no escalated tasks awaiting human review

  `wrrntline done` exits 0 only when all gates pass. This is the signal an orchestrator (human or machine) should act on — not a vibes check.
- `wrrntline gate` — CI-facing health gate (doctor + stale dry-run + conflicts + task flow). `wrrntline gate --init` writes `.github/workflows/wrrntline-gate.yml` so the repo self-instruments its own CI.

## Locked tests (v1.3.1)

`diff_scope` stops edits outside the allowed files — but when test files are *inside* scope, a worker could rewrite the very tests it is judged by. Verify closes that hole:

- `protected_paths` in `.baton/policy.yml` (default: `test/**`, `tests/**`, `**/*.test.*`, `**/*.spec.*`) lists the files workers are judged by.
- If a worker modifies a protected file and the task does not set `allow_protected`, verify **restores the merge-base versions into the worktree before running any check** — so cmd/grep/file_exists checks always judge the locked tests, never the worker's edits — and adds a failing `protected_paths` row to the verdict.
- A task that legitimately changes tests says so up front: `wrrntline task new "..." --allow-protected`. Verify then judges with the worker's versions and shows a passing `protected_paths` row with a note. The flag lives in the task front matter, inside the lock hash.

## Merging diverged branches (v1.3.1)

Worker branches append ledger events, and `project-memory/ledger.jsonl` carries `merge=union` in `.gitattributes` so merges auto-resolve. Two branches allocating from the same base produce duplicate event IDs after the merge — that is expected, detected, and repaired, never silent:

```bash
git merge worker-a --no-edit
wrrntline doctor        # exit 3: E_DUPLICATE_EVENT_ID / E_NON_INCREASING_ID
wrrntline doctor --fix  # repair unsigned legacy merges; signed history is never rewritten
                    # append a ledger_repaired audit event
wrrntline doctor        # clean; ID allocation continues from the repaired tail
```

`--fix` refuses to run when the ledger has malformed (unparseable) lines — repair never guesses.

## Multi-model validation

The real-client parity protocol, model identity, evidence requirements and adversarial scenarios are documented in [docs/model-validation.md](docs/model-validation.md). A target's parity status is tracked per exact provider/model-version, with a hashed sanitized evidence artifact; the harness does not launch or authenticate external models.

## Stage history

| Version | Stage | Contents |
|---|---|---|
| 1.0.x | 0 | manual trial run (T-0001 accepted; T-0002 rejected for scope creep; T-0003 rejected: worker claimed 6/6 tests, verify showed 2/6) |
| 1.1.x | 1–2 | packets + verify with the 14 P0 fixes |
| 1.2.0 | 3–4 | staleness, conflicts, status/log/doctor, worktree orphan GC |
| 1.3.0 | 5 | **MCP server, CI gate (`wrrntline gate`), BM25 retrieval tier, `wrrntline search`, area leases, scheduler (`wrrntline next`), reputation (`wrrntline workers`), escalation, computable DoD (`wrrntline done`)** |
| 1.3.1 | tighten | no new features: union-merge repair (`doctor --fix`), locked tests (`protected_paths` + `--allow-protected`), one name (`wrrntline`), portable tests |
| 1.3.2–1.8.1 | hardening + release | See [CHANGELOG.md](CHANGELOG.md) for the complete release history, including trust-boundary hardening, dashboard packaging and the Warrantline rebrand |

## GitHub Action

`.github/workflows/verify.yml` (this repo) is a working example. In another repo:

```yaml
- uses: isaJrKai/warrantline@v1.8.1
  with:
    task-id: T-0001
    wrrntline-source: npm
    wrrntline-repo: isaJrKai/warrantline
    wrrntline-ref: v1.8.1
```

It runs `wrrntline doctor`, then `wrrntline verify` for the task at the PR head, and appends a `warrantline:ci` Markdown summary to the step summary. A failing check fails the job — verified claims, not vibes, gate the PR.

## Trust model

Warrantline runs on your machine, so it is honest about what runs there:

- `cmd` checks **execute worker-written code**. A worker (an AI agent) wrote
  that code. Warrantline checks the command against the project allowlist and
  runs it only in a detached worker worktree with a sanitized environment.
  This is scoped execution, not a claim that the host is untrusted-proof.
- Every worker-controlled `cmd` check **requires Docker isolation**. The check
  fails before starting the command unless `execution.sandbox: docker` is set;
  there is no policy, task, model, or CLI override for host execution. The
  configured image must be pinned as `name@sha256:<64 lowercase hex>`; mutable
  tags are rejected.
- The Docker profile disables networking, makes the root filesystem read-only,
  drops capabilities, blocks privilege escalation, limits PIDs/memory/CPU,
  provides temporary `/tmp`, and mounts only the worker worktree. On POSIX
  hosts the container runs as the invoking UID/GID. The Docker daemon, runtime
  and host kernel remain trusted; this is defence in depth, not a VM.
- Each run gets a throwaway `HOME`/`TMPDIR` (removed when it settles), so
  worker code cannot read the operator's normal `~/.ssh`, `~/.npmrc` or cloud
  profile. Secret-like environment variables are denied before passthrough
  evaluation; `env_passthrough` cannot re-enable them or restore the real
  profile.
- Configure `execution.sandbox: docker` and a trusted digest-pinned
  `execution.docker_image` in `.baton/policy.yml` before using tasks with
  `cmd` checks. With the default `sandbox: none`, those checks fail closed.
- **Recommendation:** keep the CI verification gate on an ephemeral runner as
  an additional assurance layer (see the GitHub Action below). Docker still
  relies on the host kernel and Docker daemon, so CI isolation and least
  privilege remain important.
- **Known limit:** checks decide only what they assert. A weak check can be
  satisfied without the goal being met (a hardcoded input, a comment, an empty
  file). Warrantline labels every check's strength (`behavior` vs `artifact`) so
  weak-only tasks are visible; it cannot prove more than the checks say.

## Security model

The full trust document lives in [docs/security-model.md](docs/security-model.md):
principals and trust boundaries, a 12-row threat model each mapped to its
enforcing file, the ledger evidence model, machine-checkable invariants, and
explicit non-goals. Highlights:

- All git access goes through one wrapper allowlisting read-only subcommands plus `worktree add --detach / remove / list`; `git config` is explicitly forbidden (G6/G7).
- Verification runs only in temporary detached worktrees under `.baton/tmp/`, never your working directory (G8). Orphaned worktrees from killed runs are cleaned by PID on startup.
- Workers are judged by the locked tests: `protected_paths` (test globs by default) are restored from the merge-base before checks run, and a worker's edit to them fails `protected_paths` unless the task was created with `--allow-protected`.
- Worker code execution is explicit: `cmd` checks require an allowlisted command and `--yes` acknowledgment (G21).
- `accept` binds to the exact verified commit: if the worker branch moved after
  verify (a commit pushed on top, or a rewrite), accept refuses with a
  re-verify hint — no matter which branch you run it from. `--allow-moved`
  accepts the verified commit only and records `branch_moved` + `branch_tip`
  in the ledger (v1.3.3, red-team finding).
- Packet fences cannot be broken from the inside: untrusted content (reads,
  `--include-files`, BM25 snippets, worker claim statements) containing fence
  markers is escaped into visible `[wrrntline-escaped fence marker: ...]` lines,
  so text can never escape an UNTRUSTED block or forge a trusted section
  (v1.3.3, red-team finding).
- Secrets are scanned from diffs with pattern masking; credential files (`**/.npmrc`, `**/.aws/credentials`, …) are excluded from packet inclusion by `never_include`.
- Packets separate the trusted header from untrusted context — injection through task text cannot alter the contract.

## Project memory layout

```
project-memory/
  STATE.md            # essence — regenerated region is marked baton:generated
  CONSTRAINTS.md      # hard rules every worker must respect
  decisions/          # D-XXXX.md — doctrine, one decision per area key
  tasks/              # T-XXXX.md — scope (touches), checks, objective
  reports/            # R-XXXX.md — worker closeout reports (claims)
  packets/            # compiled packets (gitignored)
  sessions/           # handoff sessions (gitignored)
  ledger.jsonl        # append-only event log (merge=union in .gitattributes)
```

## Documentation

- [Security model](docs/security-model.md) — trust boundaries, threat model, invariants, non-goals. Read this before trusting a verdict in automation.
- [Build Specification v1.1](docs/spec-v1.1.md) — revision-marked spec: 12 P0 changes, legacy ledger compatibility, stage impact, manual acceptance steps.
- [Build Specification v1.1.1 Addendum](docs/addendum-v1.1.1.md) — 14-item P0 list, salvage catalog (ADOPT/FIX/DISCARD) of a third-party partial implementation, rejected features.
- [Stage 0 Trial Report](docs/stage0-trial-report.md) — three real handoffs done by hand; two real defects caught by checks; gate questions answered honestly, limitations included.
- [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Support](SUPPORT.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Release and npm deployment](docs/release.md)

## Hosted workspace preview

The separate [Warrantline Workspace](https://warrantline-lab.vercel.app/) is an experimental hosted surface, not a replacement for the local-first CLI.

The current hosted build supports browser-local request drafts and an operator-only panel for a fixed set of checks against Warrantline's own `main` branch. GitHub OAuth, user accounts, customer repository access, AI dispatch, persistent workspaces, task approvals, evidence storage, code changes and customer deployments are not implemented. Empty sections are intentionally shown as empty; no activity is fabricated.

The hosted interface does not ingest or publish a user's `.baton/` or `project-memory/` data. The CLI, signed event ledger and generated local dashboard remain the authoritative Warrantline product. See [workspace scope and security boundary](docs/workspace.md).

## Local MCP client admission (Linux and macOS)

The local stdio MCP server is read-only. It does not grant access merely because a client claims a name in MCP `clientInfo`. A local operator must enroll a separate random client credential, install the generated private launcher in the MCP host configuration, and approve the exact enrolled credential for a bounded read-only period.

1. On a trusted local installation, generate or confirm the installation's Ed25519 ledger key and start the MCP client once with the normal CLI command so its peer-asserted identity is recorded as an unverified observation:

   ```bash
   wrrntline ledger keygen
   ```

   Configure the MCP host temporarily to run `wrrntline mcp` from the repository root. The initial connection receives no tools until enrolled and approved.

2. From the repository root on `main`, inspect the observed clients:

   ```bash
   wrrntline connections list
   ```

   Review the client name, version, identity fingerprint and connection ID. These identity fields are peer-asserted metadata, not proof of vendor or model identity.

3. Enroll only the client you intend to authorize. This action requires a fresh OS operator authentication prompt and an exact interactive confirmation:

   ```bash
   wrrntline connections enroll mcp_<64-hex-character-id> --reason "Authorize my local read-only MCP client"
   ```

   Enrollment writes a one-time random credential to the owner-private configuration directory outside the repository (normally `~/.config/wrrntline/mcp-clients`). It stores only the credential fingerprint in the signed ledger and creates a private launcher that reads the credential at runtime. The plaintext credential is never printed or committed.

4. Change the MCP host to execute the exact launcher path printed by the enrollment command, with no additional arguments and with the repository root as its working directory. Restart the MCP client using that launcher.

5. Approve the exact credential fingerprint shown by the inventory:

   ```bash
   wrrntline connections approve mcp_<64-hex-character-id> --reason "Approve read-only repository inspection" --ttl-hours 8
   ```

   The approval is limited to the fixed read-only tool allowlist and expires after 1–24 hours. If the credential changes while confirmation is pending, approval is refused and must be reconfirmed.

6. Review or revoke access:

   ```bash
   wrrntline connections list
   wrrntline connections revoke mcp_<64-hex-character-id> --reason "Remove this MCP client's access"
   ```

   Revocation removes the private launcher and credential file and blocks the client on its next protected request. Authority-changing commands are refused away from `main` unless the operator explicitly supplies `--allow-branch`.

Local MCP admission is currently enabled on Linux and macOS only. Windows clients are deliberately denied until equivalent native operator authentication and protected credential storage are implemented. Never place the private MCP credential in project files, prompts, chat messages, or source control.

## Womb IR contracts

The Womb IR v0.1 contract checker is available in the CLI. It validates language-neutral JSON contracts, binds registered contracts and implementation entrypoints to SHA-256 hashes in the append-only ledger, checks supplied input/output artifacts, and records pass/fail evidence. See [Womb IR 0.1](docs/womb-ir.md) for the contract format and guarantee boundary. These checks are not formal proofs and do not execute child code.

## Development

```bash
npm ci
npm run preflight    # typecheck + lint + guards + build + covered tests
npm test             # typecheck + vitest (integration tests build real git repos)
npm run guard:network # G24: no network imports in src/
npm run guard:cycles  # no import cycles in src/ (zero-dep tooling)
npm run sbom          # SPDX bill of materials -> wrrntline.spdx.json
```

Coverage is measured and gated by a ratchet (thresholds only move up); see
CONTRIBUTING.md. CI runs the same gates plus `npm audit`, an SPDX SBOM
artifact, CodeQL, and a 2-OS (Ubuntu/Windows) x Node 20/22/24 matrix; macOS coverage is currently deferred.

Status: Stages 1–5 (Packets, Verify, Freshness, View, and Reach) are implemented. v1.3 added retrieval and the orchestrator core; v1.3.1 locked the tests workers are judged by; v1.3.2–1.8.0 hardened trust boundaries, concurrency, supply-chain controls and release packaging; v1.8.1 established the Warrantline package and CLI identity. Check [release status and npm installation instructions](docs/release.md) before treating a version as publicly available. Feature-frozen until the tool has 10 real handoffs behind it. Node >= 20.

## License

MIT — see [LICENSE](LICENSE).

## Signed AI artifact lineage

The Mother System's `CH-xxxx` child identity is the stable ledger-governed identity. Each signed model or agent artifact gets a separate `agent_<uuid>` identity so one child can evolve through multiple artifacts without replacing its historical identity.

```bash
wrrntline child register Scratch --kind procedural-learner
wrrntline child status CH-0001 active --reason "Nursery checks passed"
wrrntline lineage keygen
wrrntline lineage sign scratch-lineage-draft.json --artifact scratch-model.bin --out scratch-lineage.json
wrrntline lineage verify scratch-lineage.json
wrrntline lineage revoke agent_<uuid> --reason "Signing authority compromise confirmed"
```

Each signed manifest binds exact artifact bytes by SHA-256, explicit parents, delegated capabilities, a validity window, the Warrantline child ID and the exact `child_registered` ledger event. Registration and revocation are appended to the same tamper-evident ledger used by child and Womb lifecycle history. Parent artifacts must already be registered, unrevoked, active and within their grant window; a child cannot exceed any parent's capabilities or expiry.

The lineage authority uses its own Ed25519 key, separate from the ledger-event key. Public keys must be trusted explicitly. Keep the private key outside the repository and never embed it in model weights or prompts.

This provides signed provenance and ledger-governed revocation. It does **not** yet authenticate a running process, isolate model execution, or make a safety/alignment determination. See `docs/research/ai-lineage-protocol.md`.
