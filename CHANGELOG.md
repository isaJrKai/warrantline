# Changelog

## 1.9.0 — Mother System, Womb IR and signed AI lineage

**Child identities:** Adds an event-sourced child registry with stable `CH-xxxx` identities, auditable lifecycle transitions, and capability evidence bound to accepted Warrantline tasks and exact commits.

**Signed AI artifact lineage:** Adds separate per-artifact `agent_<uuid>` identities mapped to child records, Ed25519-signed canonical manifests, exact SHA-256 artifact binding, multi-parent ancestry, capability/expiry attenuation, explicit public-key trust, ledger-backed manifest registration, and append-only revocation. `doctor` validates lineage registration and revocation history.

**Womb IR 0.1:** Adds language-neutral JSON child contracts for Python, TypeScript, JavaScript, Rust, Go and other implementations. The checker evaluates explicit preconditions, postconditions and invariants without evaluating untrusted expressions or executing child code.

**Traceable verification:** Contract and implementation entrypoint SHA-256 hashes are registered in Warrantline's append-only ledger. Verification attempts bind input/output hashes, checker version, pass/fail verdicts and failed rule IDs. `doctor` detects invalid histories and changes to registered contract or entrypoint bytes.

**Guarantee boundary:** This release provides signed provenance, bounded delegation and declarative JSON I/O contract checks. It does not yet provide authenticated runtime admission, process isolation, formal proofs, or model safety/alignment guarantees.

**Child lineage:** Adds event-sourced child identities and lifecycle transitions, with capability records bound to accepted Warrantline tasks and their exact commits.

**Womb IR 0.1:** Adds language-neutral JSON child contracts for Python, TypeScript, JavaScript, Rust, Go and other implementations. The checker evaluates explicit preconditions, postconditions and invariants without evaluating untrusted expressions or executing child code.

**Traceable verification:** Contract and implementation entrypoint SHA-256 hashes are registered in Warrantline's append-only ledger. Verification attempts bind input/output hashes, checker version, pass/fail verdicts and failed rule IDs. `doctor` detects invalid histories and changes to registered contract or entrypoint bytes.

**Guarantee boundary:** This release provides declarative JSON I/O contract checks and tamper detection, not formal proofs or sandboxed child execution. Resource budgets remain descriptive until the execution adapter enforces them.

## 1.8.1 — Warrantline rebrand

Renamed the distributable package and executable to `wrrntline`, updated CLI and MCP product identity, and aligned repository/release documentation. Existing `.baton/` project data remains unchanged for backward compatibility.


## 1.8.0 — Enterprise trust-boundary hardening

**Concurrency and ledger integrity:** Lease acquisition is atomic under the repository lock, releases are bound to exact lease IDs, verification run IDs are reserved durably before work begins, and signed-ledger divergence fails closed with a manual reconciliation path.

**Git and worktree safety:** Git subprocesses are bounded and non-interactive, refs are strictly validated, filenames are parsed with NUL delimiters, and worktree cleanup requires a matching ownership manifest plus stale-process checks. Doctor verifies the locked task hash against the exact base-ref bytes.

**Verification and accountability:** Completion gates report explicit PASS / FAIL / SKIP states and required flags. Worker metrics distinguish failed verification tasks from failed runs, and scores subtract failed runs. MCP worker summaries use the same split metrics.

**Architecture and evidence:** Git and ledger operations use service facades guarded by an import-boundary check. Concurrency regressions and the audit evidence package are included.

## 1.7.0 — Local control centre and release packaging

**Dashboard:** Added `torchpass dashboard`, a responsive, self-contained, read-only control-centre snapshot derived from the local ledger and task state. It surfaces task flow, execution activity, scheduler readiness, verification integrity and operator attention without opening a network listener or adding dependencies. Dashboard output is ignored by Git because it can contain workspace-specific task and worker information.

**Distribution:** Prepared a tag-driven npm staged-publishing workflow using GitHub Actions OIDC. Publishing is staged for maintainer review and 2FA approval; it is not automatically made public by CI. The release workflow verifies the tag/version match, main-branch ancestry, package contents, preflight checks and an installed CLI smoke test.

**GitHub Action:** Fixed the installer to consume its declared `torchpass-*` inputs (rather than obsolete `baton-*` names), validated the source selector, and passed inputs through environment variables instead of interpolating them into shell code.

## 1.6.3 — CI truth-telling: own the lint tooling; flake diagnostics

CI run #20 proved the Windows fix (10 error annotations down to 2, all
VERIFY_DIAG verify failures gone) and caught two real defects:

**Lint gate exit 127.** `npm run lint` worked locally only because an eslint
binary AND flat config were resolved from a PARENT project's node_modules —
never declared in this repo. CI's `npm ci` builds the exact lockfile tree, so
`eslint` did not exist there. Owned now: `eslint`, `@eslint/js`, and
`typescript-eslint` are explicit devDependencies, and `eslint.config.mjs`
lives in the repo. Rule policy mirrors the permissive baseline the 412-test
suite was validated under, documented for incremental tightening.

**Windows Node 22 lane, exit 1 with no test annotation** (Node 20 and 24
passed the identical suite on the same OS). Consistent with a flaky timing
assertion or a crashed worker. The timeout/process-tree assertions now embed
verify stdout, elapsed-ms, and heartbeat values in their assertion messages,
so if it recurs the annotation names itself.

Diagnostics added in 1.6.1 stay in place until a fully green run lands.

## 1.6.2 — Windows CI fixed: canonicalAbs walk-up (the 18-red-runs root cause)

The Windows-lane failures that had made every GitHub Actions run red since
the repo's first push are fixed. Diagnosed with evidence from CI annotations
(verify stdout embedded in assertion messages in 1.6.1), not guesswork:

**Root cause.** GitHub's Windows runners hand out 8.3 short-name temp paths
(`C:\Users\RUNNER~1\...`) while `git rev-parse --show-toplevel` reports the
long form. `canonicalAbs` (the v1.3.x-era realpathSync.native fix) reconciled
the two spellings only when the target FILE existed on disk. When verify read
a report from a worker-branch ref while main was checked out, the report file
AND its `project-memory/reports/` parent were both absent from the working
tree — the whole missing tail kept the short-name spelling, `path.relative`
crossed spellings of the same directory, and the tree-ish argument became
garbage. `git cat-file -e` failed, so `fileExistsAtRef` reported the report
as missing, the implicit `report_matches` check failed, and verify exited 6
on every success-path verify that ran from main. diff_scope, cmd, and
no_secrets all passed — only report_matches was red, which is why earlier
Windows fixes (autocrlf, 8.3 file-level realpath, POSIX separators) never
cleared it.

**Fix.** `canonicalAbs` now walks UP from the path until an existing ancestor
realpaths, then re-appends the missing tail — correct for any depth of
missing chain, on any filesystem, POSIX and Windows alike. Behavior on
Linux/macOS is byte-identical (single spelling). Exported and pinned by four
new unit tests (`test/unit/canonical-abs.test.ts`), including the exact
missing-file-inside-missing-directory shape from CI.

Suite: 408/408 (+4 new unit tests = 412 test cases total).

## 1.6.1 — Security: zod 4.6.7 (GHSA-mrhx-c7xc-m3w5) + Windows CI diagnostics

**Security:** `npm audit --omit=dev --audit-level=high` (new in 1.6.0) flagged
zod < 4.6.6 — memory exhaustion while validating oversized constrained
collections (GHSA-mrhx-c7xc-m3w5, high). Upgraded zod 3.23.8 → 4.6.7 (major).
Three call sites adapted, each behavior-preserving and covered by the suite:

- `core/schemas.ts` — `.default({})` on an object schema must now be a full
  output value; the explicit default produces the identical runtime result
  zod 3 derived from inner defaults.
- `harness/types.ts` — `z.record(enum, …)` now infers a FULL record; switched
  to `z.partialRecord` for the "any subset of capabilities" semantics.
- `lang/validate.ts` — zod 4 widened `issue.path` to `PropertyKey[]`;
  boundary widened to match. E_MISSING detection now also recognizes zod 4's
  "received undefined" wording (zod 3's "Required" still accepted).

Suite: 408/408 after the upgrade. Audit gate: 0 runtime vulnerabilities.

**Windows CI diagnostics (not a fix yet):** every GitHub Actions run since the
repo's first push shows red CI — root cause: ONLY the windows-latest lanes
fail; Ubuntu and macOS pass all 408 tests. Every failing test is a verify
that must return ALL_PASS (exit 0) on Windows but returns 6; all of them
include a `diff_scope` check (the one passing success-path verify has none).
Six failing assertions now carry the verify's full stdout/stderr in the
assertion message, so the next CI run's annotations name the failing check
and its reason directly. Fix lands in 1.6.2 once the evidence is in.

## 1.6.0 — Enterprise hardening: assurance, supply chain, governance

Quality release modeled on Bailo's (gchq/Bailo) engineering discipline —
Bailo's product is model governance; we took the process, not the product.
Zero CLI behavior changes; the four runtime dependencies are untouched.

**Assurance (you cannot gate what you do not measure):**
- Coverage is now measured and gated. `@vitest/coverage-v8` (dev-only) added;
  `vitest run --coverage` fails below the ratchet. Baseline measured at
  24.29% lines / 73.52% branches / 38.81% functions — honest number, with a
  documented caveat: the 408 integration tests exercise the built CLI as
  subprocesses, which in-process instrumentation cannot see, so real coverage
  is materially higher. Thresholds are a RATCHET: they only move up.
- `guard:cycles` — zero-dependency import-cycle detector for src/ (Bailo runs
  madge; we own the tooling). Current src: 64 files, no cycles. CI-gated.
- `npm run preflight` — one command runs the full local gauntlet: typecheck,
  lint, network guard, cycle guard, build, covered tests.

**CI (least privilege, lockfile-exact, multi-version):**
- ci.yml rebuilt: top-level `permissions: contents: read`, checkout with
  `persist-credentials: false`, `npm ci` everywhere (never `npm install`),
  matrix expanded to Ubuntu/macOS/Windows x Node 20/22/24, split into static
  gates, test matrix, coverage-ratchet, audit, and SBOM jobs.
- `npm audit --omit=dev --audit-level=high` gates CI on runtime-dep
  advisories; dev-dep advisories are visible but non-blocking.
- SPDX SBOM (`npm sbom`) generated per main-branch commit and uploaded as an
  artifact — consumers can pin and diff the bill of materials over time.
- CodeQL (`security-extended`, javascript-typescript) on push/PR plus a
  weekly schedule. Dependabot weekly for npm + GitHub Actions.
- verify.yml (the example workflow) also gets least-privilege permissions.

**Governance (the files an enterprise evaluator reads first):**
- SECURITY.md — private vulnerability reporting via GitHub, supported
  versions, in-scope/out-of-scope definitions, response targets, release
  integrity commitments.
- CONTRIBUTING.md — dev setup, the non-negotiable rules (zero new runtime
  deps, no network in src, <=300-line sources, double-test rule, protected
  on-disk format strings), the dogfooded worker loop, the coverage-ratchet
  policy.
- SUPPORT.md + CODE_OF_CONDUCT.md — where help lives; honesty rules elevated
  to conduct rules.
- docs/security-model.md — the trust document: principals and trust
  boundaries, 12-row threat model each mapped to its enforcing file, the
  verify integrity loop, ledger evidence model, 11 machine-checkable
  invariants, explicit non-goals (host/remote compromise is out of scope —
  the same boundary git draws), and the exit-code table for orchestrators.

**Packaging:**
- package.json: repository/bugs/homepage/author/keywords metadata; `files`
  now ships dist + docs + governance docs in the npm tarball; publishConfig
  sets `access: public` and `provenance: true` for attested publishing.
- .nvmrc (22) for reproducible local dev; .gitignore covers coverage/ and
  torchpass.spdx.json.

## 1.5.0 — Growth record: `torchpass growth`

Bailo-inspired lifecycle analytics, Torchpass-native: a verified-work growth
record derived entirely from the hash-chained ledger — outcomes per task
(accepted / rejected / escalated / open), first-pass rate, rework depth (failed
verify runs per accepted task), check pass/fail counts, claim verification
stats, report-honesty gaps (missing + extra vs changed files), weekly cadence,
and per-worker stats attributed via `lease_acquired`.

- `torchpass growth` — text record; zero state prints a clean empty record.
- `--json` — full machine-readable aggregation (tasks, weeks, workers).
- `--html` — single-file monitor `.baton/growth.html`: KPI cards, weekly SVG
  chart (accepted vs failed verifies), worker and task tables. Inline CSS, no
  JavaScript, HTML-escaped, deterministic.
- `--snapshot` — appends a dated section to `project-memory/GROWTH.md`
  (append-only) anchored to the ledger head event id, so tamper-evidence comes
  from the chain it points into. No second store, no schema change.
- MCP: read-only `growth_summary` tool (17 tools total).
- 7 new integration tests (growth.test.ts) pin the contract: zero state,
  first-pass accept, rework counting, rejected not inflating accepted,
  lease attribution, append-only snapshots, HTML monitor.
- Suite at 408 (from 401), typecheck + eslint clean.

Fixture note: tasks that commit referee-written ledger appends between verify
runs must explicitly allow `project-memory/ledger.jsonl` in diff_scope
(always-denied unless named) and list it in the report's changed_files.

## 1.4.0 — Renamed baton → torchpass

The npm name `baton` was already taken by an unrelated package, so the
published name and command are now `torchpass`. Shallow rename by design:

- npm package + `bin` + all user-facing strings, help text, worker prompts,
  docs, and the GitHub Action now say torchpass; CLI banners (`TORCHPASS:
  DONE`, `TORCHPASS GATE: PASS`) changed with tests kept in sync.
- Worker branch convention is now `torchpass/<TASK_ID>-<slug>`; legacy
  `baton/<TASK_ID>-*` branches are still auto-detected by verify.
- On-disk format is UNCHANGED for zero-migration compat: the `.baton/`
  directory, `baton_version: 1` manifests, and `baton:generated|start|end|ci`
  pointer markers keep their names.
- BN stays "Baton Notation" (language proper noun, like JSON); the `bn`
  command is unchanged.

Historical documents (spec v1.1 + addendum, stage-0 report, old CHANGELOG
entries, project-memory audit records) intentionally keep the old name.

## 1.3.4 — Fixes found during BN L1 (E2E + CI red-team pass)

### fix: `decide accept|reject --allow-branch` was silently ignored

Found during BN L1 setup: `baton decide accept D-0003 --allow-branch` on the
`lang/bn` feature branch refused with exit 4 even though the override flag was
passed. Root cause: commander parses parent-declared options BEFORE dispatching
to a subcommand, and the parent `decide` command also declares `--allow-branch`,
so the flag was consumed by the parent and the subcommand handler saw
`allowBranch: undefined`. The same collision existed on `decide reject`
(everywhere else — `task`, `lease` — parents declare no colliding options).
Fix: the accept/reject handlers now fall back to the parent command's parsed
option value. Guard is intact: without the flag on a non-base branch the
refusal still happens. 3 new integration tests (decide-branch-flag.test.ts)
reproduce the bug and pin the guard.

### fix: accept can no longer bind a failed verify verdict (E2E red-team finding)

Found by running the whole CLI end to end in a sandbox repo, not by the unit
suite: verify ALL_PASS (task → in_review), a rework commit then fails a
re-verify (HAS_FAILURES), and `baton accept` still exited 0 — the accepted
event recorded the head of the FAILED run. Root cause: the replay treated
verify_run `has_failures` as a no-op while the task was already `in_review`
(`if (t.status !== 'in_review')` guard, from v1.3.0), so the status gate saw
in_review. No test pinned that guard.

Fix (test-first, defense in depth): (1) replay — a `has_failures`/`incomplete`
verify_run ALWAYS demotes the task to `needs_work`, including from in_review
(spec TABLE 3); (2) accept — additionally refuses when the latest verify_run
verdict is not `all_pass`, even if replay state or `--override` would allow
the status through; the only honest escape is re-verify. 2 new integration
tests (accept-after-fail.test.ts) reproduce the exploit on the old binary and
pin both gates. Suite at 310 (from 308), typecheck + eslint clean.

### fix: run() environment base survives opts.env

CI-only failure caught on every matrix (run-process.test.ts > "opts.env cannot
smuggle the real HOME"): when `opts.env` was given, the sanitized environment
was built from `opts.env` alone, so the base (PATH, LANG, LC_ALL, CI, policy
passthrough) never reached the child — on runners where the interpreter is not
on the execvp fallback path, the child could not even spawn (exit 1). Passed
locally only where `node` sits on the fallback path; environment-dependent.

Fix (test-first): the filtered base ALWAYS flows from process.env; `opts.env`
layers the caller's explicit entries on top (secret-like vars are still dropped
in both layers); the HOME/USERPROFILE/TMPDIR/TEMP/TMP sandbox override applies
last and always wins — no real profile can be smuggled through either layer.
3 new regression tests; suite at 241 (from 238), typecheck + eslint clean.

## Phase H — Harness Adapter (H1–H6, behind `harness_adapter`, default OFF)

One canonical harness in `.baton/harness/`, compiled into Claude Code and Codex
files. Continuity formats untouched. Every sub-phase landed as its own commit
(one branch per sub-phase, H1→H5 stacked).

- **H1 canonical + import**: `baton harness enable` (owner bootstrap, creates
  `.baton/harness/enabled`); `baton harness init` imports an existing Claude
  Code setup (CLAUDE.md rules with `[#severity]` tags, skills, commands,
  agents, hooks, permissions, `.mcp.json`) and writes a translation report
  (portable / approximated / enforced-elsewhere / unsupported). Pointer-block-only
  CLAUDE.md is not treated as a source. MCP env literals are replaced by
  `${VAR}` references (values never carried); unmappable `allow` permissions
  downgrade to `ask` (T5). `baton harness report` re-renders the report.
- **H2 build/diff/clean**: pure emitters per target spec (paths live in
  `.baton/harness/targets/<tool>.yaml`, never in logic); rules files carry the
  T8 Start/Stop protocol with Baton's real handoff paths; T6 secret scan fails
  the build (exit 5, file+line, masked — `${VAR}` references are exempt);
  T7 conflicts write `<file>.proposed` and never touch the original;
  `.generated.json` manifest receipts; `clean` removes only manifest-tracked,
  unmodified files (H8); T9 trust steps printed, never auto-trusted.
- **H3 agents/permissions/hooks + severity gate**: helper agents →
  `.claude/agents/*.md` / `.codex/agents/*.toml` (capabilities only — model
  names stay in owner config, H9); claude hooks+permissions →
  `.claude/settings.json`; codex permissions → conservative approval_policy +
  sandbox_mode (network grants flagged, never widened to danger-full-access);
  codex hooks → approximated section in AGENTS.md. T4 gate: critical rules need
  `(enforced-by: ...)` or owner ack; critical hooks need native hooks,
  `repo_enforcement`, or `--ack-critical <id>` — otherwise build fails (exit 3).
  Every build prints the T3 ladder counts (H10).
- **H4 parity + verify**: `baton harness verify --target <t> --p1..p5
  pass|fail|skipped` records the five parity tasks with the canonical-state
  hash; `verified` only after all five pass (H7); any harness change flips the
  target back to `experimental` (stale); `--docs-verified <date>` stamps the
  target spec. Build output shows per-target status lines.
- **H5 risk routing + high-risk gate**: `baton task new --risk high|medium|low`;
  advisory tier routing on `task show` (v1 advisory for medium/low); HIGH-risk
  tasks require `project-memory/verifications/<T-id>.json` to accept — schema
  checked, >=1 passing test, no failing tests, reviewer model different from
  the working model (S7); `baton done` gains gate G8 (skipped honestly when
  the flag is off). Fixes a pre-existing bug the new tests exposed: `task new`
  failed on fresh clones (git does not track empty directories).
- **H6 extended targets (gemini, cursor, glm)**: the built target set widens
  to five; `harness init` scaffolds a spec per target, `build/diff/verify` and
  `--target` accept every tool. Per-target emission stays spec-driven (paths
  in `targets/<tool>.yaml`, never logic): gemini → GEMINI.md +
  `.gemini/commands/*.toml` + `.gemini/settings.json` (mcpServers);
  cursor → `.cursor/rules/baton.mdc` (alwaysApply) + `.cursor/commands/*.md`
  + `.cursor/mcp.json`; glm → AGENTS.md + `.agents/skills/` mirror + shared
  `.mcp.json`. Targets without native hooks carry checks as instructions
  (T3 step 2); targets without native subagents carry agent bodies as
  instructions — nothing is silently dropped (H10); canonical permissions are
  NOT mapped on the three new targets (nothing widened, H4) and the gap is
  reported. Cross-target path collisions are loud: identical content writes
  once; different content aborts the build before any write, naming both
  targets. New specs ship `docs_verified: "never"` → all three start
  **experimental**; `harness verify` display covers every `targets.yaml`
  entry. 7 new tests (suite at 305).

OWNER-DECISIONs shipped with stated defaults: flag is a marker file
(`.baton/harness/enabled`); `targets.yaml` defaults to `[claude, codex]`;
`models.yaml` tiers ship empty; target specs carry `docs_verified: "never"` so
targets start **experimental** until the owner checks vendor docs (H7/S8).
H6 landed on the owner's go-ahead; gemini/cursor/glm stay experimental until
parity passes and the specs are checked against the vendor docs on build day.

## 1.3.3 — Red-team findings: accept race + packet fence breakout

Independent red-team trial confirmed three findings. Two were mechanically
fixable; both landed test-first (15 new tests — suite at 238, ~54 s). The
third (check gaming) is inherent to test-based checking and is documented as
a known limit; the held-out-test design follows separately.

### accept binds to the exact verified commit (MEDIUM)
- Exploit: verify an honest commit (ALL_PASS), push a backdoor commit on top
  of the same branch — accept still said "accepted at <sha>" and never warned
  the branch had moved. A fast-forward passes the old on-branch
  `merge-base --is-ancestor` force-push check, and when accept ran from the
  base branch the old check never ran at all. The accepted event did record
  the verified SHA (merging that exact SHA was safe), but an operator merging
  the branch shipped unreviewed commits.
- Fix: accept resolves every `baton/<taskId>-*` branch and fails (exit 4)
  when any tip is NOT part of the verified head's history — catches both
  fast-forward movement and force-push rewrites, regardless of the checked-out
  branch. Remediation is re-verify at the new tip; accept then succeeds.
- `--allow-moved` is the explicit escape hatch: binds the accepted event to
  the verified commit and records `branch_moved: true` + `branch_tip` for the
  audit trail. Branch-behind-the-verified-head tips stay allowed (their
  content is a subset of the verified tree).

### packet fences cannot be broken from the inside (MEDIUM)
- Exploit: a file in `reads` containing the literal fence closer
  `--- END UNTRUSTED ---` closed the fence early; text after it (a fake
  "Task contract (TRUSTED)" block) appeared OUTSIDE the untrusted marker.
- Fix: all untrusted content — `reads`, `--include-files`, BM25 retrieval
  snippets, and worker-authored claim statements — is fence-escaped BEFORE
  the 8000-char cap. Any line that looks like a fence marker becomes a
  visible `[baton-escaped fence marker: ...]` line; mid-line dash+UNTRUSTED
  sequences are neutralized too, so the token sequence cannot survive anywhere
  in untrusted content and can neither close a block nor open a fake one.
  Honest content passes through byte-identical.
- The trusted packet header now documents the convention so a model reads
  escaped markers as file content, not trust boundaries.

### Known limitation (documented, not fixed here)
- Checks can be gamed: a worker can satisfy a weak check (hardcoded input,
  comment, empty file) while the goal is unmet — no check proves more than it
  asserts. Baton labels check strength (`behavior` vs `artifact`) honestly;
  the follow-up is a held-out test design, owned by the reviewer.

## 1.3.2 — Hardening the trust boundary

Second external review (tsc clean, 145/145 pass), verified gaps only. No new
features. Every item landed test-first; suite at 223 tests, ~53 s (was 253 s).

### P1 — secrets (`no_secrets`)
- New scanner patterns for real-world credentials that were verified MISSED:
  connection URLs with embedded credentials (`postgresql://user:pw@...`,
  quoted or unquoted), `sk-`-prefixed keys (OpenAI/Anthropic style), Google
  `AIza...` keys, JWTs (Supabase style), and unquoted `.env`-style assignments
  (`password = hunter2...`, case-insensitive).
- Obvious placeholders (`example`, `changeme`, `your_`, `xxxx`, `<...>`) are
  skipped per match, so example files stay clean.
- An ADDED `.env*` file fails `no_secrets` regardless of content — a committed
  env file is a leak waiting to happen even when today's values look innocent.

### P1 — execution sandbox (`cmd` checks run worker code)
- Every `cmd` run gets a throwaway `HOME`/`USERPROFILE`/`TMPDIR`/`TEMP`/`TMP`
  (created per run, deleted when it settles). Worker code can no longer read
  `~/.ssh`, `~/.npmrc`, `.aws/credentials`; `env_passthrough` cannot restore
  the real profile.
- `execution.sandbox: none | docker` in policy (default `none`). `docker`
  wraps checks in a container with no network and no mounted path except the
  worktree (requires `execution.docker_image`; missing image fails closed).
- `baton doctor` warns (`W_SANDBOX_NONE`) when commands are allowlisted but
  the sandbox is `none` outside CI.
- README gains a plain-language "Trust model" section recommending the CI gate
  on an ephemeral runner for untrusted code execution.

### P2 — check engine
- Allowlist matching is token-exact, not prefix-of-string: with
  `["node *","npm test *"]`, `nodemon x`, `node_evil x` and `npm testing-x`
  were all ALLOWED; now denied.
- Task YAML accepts `run` as an argv array (`run: [npm, test, --, -t, "a b"]`)
  so quoted arguments survive; the string form stays for simple commands.
  `shell: false` everywhere.
- `protected_paths` default now covers the files that define how tests run:
  `package.json` (scripts block only — dependency edits stay allowed),
  `vitest.config.*`, `jest.config.*`, `playwright.config.*`, `pytest.ini`,
  `conftest.py`, `tox.ini`, `tsconfig*.json`, `Makefile`.

### P3 — smaller items
- Ledger tamper-evidence: entries carry `prev_hash` (computed hash of the
  entry appended after; `''` for genesis). Verification is fork-tolerant — a
  `prev_hash` must match some earlier entry — so a union merge of two branches
  that both appended stays valid (each references the common fork-tail).
  `doctor` reports `E_LEDGER_CHAIN_BREAK`; `doctor --fix` rebuilds the chain.
  Legacy ledgers without `prev_hash` stay clean.
- Windows: process-tree kill uses `taskkill /pid <pid> /T /F` (POSIX keeps the
  process-group kill).
- `pathExplicitlyAllowed` dead code removed; the ALWAYS_DENIED comment now
  states the real semantics (build artifacts are deny-unless-explicitly-
  allowed — tested both ways; `dist/` is committed in this repo).
- `baton workers` output is labeled ADVISORY: worker names come from
  self-declared report front matter, not from leases or the ledger writer.
- Test speed: dist build + cached template git fixture → suite 253 s → ~53 s.
- `npm audit`: fixed at source (`yaml` 2.9.1 runtime; `source-map-js`;
  `tsx` 4.23.15; `vitest` 2.1.9). Remaining advisories are dev-only majors
  (vitest 5, vite 6, zod 4) — documented, not upgraded (breaking changes).

### Compatibility
- File format unchanged (`baton_version: 1`); new policy fields default.
- Ledger `prev_hash` is optional — old ledgers verify clean; appends start
  chaining from the existing tail.
- The referee boundary holds: `.baton/**` and `.github/workflows/**` remain
  always-denied, `shell: false`, process-group kill, empty default allowlist,
  test restore from merge-base, and the MCP server still exposes no
  accept/reject tools.

## 1.3.1 — Tightening: merge repair, locked tests, portability

Hardening from the first external review. No new features — fixes to make the
existing ones safe under real multi-branch use.

### Ledger survives union merges (`baton doctor --fix`)
- Two worker branches that both append ledger events allocate the same event
  IDs from the same base; the `merge=union` driver (.gitattributes) then
  concatenates both sides into a ledger with duplicate IDs and broken
  monotonicity. This is now a tested, detected, repaired state:
  - `baton doctor` reports `E_DUPLICATE_EVENT_ID` (new) and
    `E_NON_INCREASING_ID` with a repair hint.
  - `baton doctor --fix` renumbers events in file order, remaps colliding
    claim IDs (c-XXXX) and run IDs (r-XXXX) consistently (first occurrence
    keeps the ID; each collision is a distinct claim/run from the other
    branch; follow-up events follow the most recent), and appends a
    `ledger_repaired` event recording exactly what changed.
  - Refuses to run when the ledger has malformed lines — repair never guesses.
- Integration tests reproduce the merge end-to-end (packet on both branches,
  real `git merge`, detection, repair, continued ID allocation) plus a
  synthetic claim/run collision remap.

### Workers are judged by the locked tests (`protected_paths`)
- A worker can no longer weaken the tests it is judged by. If the worker
  modifies a file matching `protected_paths` (new policy key; default:
  `test/**`, `tests/**`, `**/*.test.*`, `**/*.spec.*`) and the task does not
  set `allow_protected`, verify restores the merge-base versions into the
  worktree before running any check and adds a failing `protected_paths` row.
- Tasks that legitimately change tests: `baton task new --allow-protected`
  (stored in front matter, covered by the lock hash). Verify then runs the
  worker's versions and shows a passing `protected_paths` row with a note.
- `baton init` scaffolds `protected_paths` in policy.yml; set it to `[]` to
  disable.

### Naming + portability
- One name everywhere: the package is `baton` (repo `isaJrKai/baton`, binary
  `baton`). Install with `npm install -g github:isaJrKai/baton`; the GitHub
  Action is `isaJrKai/baton@v1`.
- Integration tests resolve the CLI relative to the test file instead of a
  hardcoded path — the suite now runs from any checkout (and in CI).
- README no longer claims the ledger is hash-chained: hashes cover artifacts
  (task locks, reports, packets, run logs); the ledger itself is append-only
  JSONL with strictly increasing IDs, and `doctor --fix` is the documented
  post-merge reconciliation step.


## 1.3.0 — Stage 5 Reach + orchestrator core (merged line)

This release merges two sibling v1.3.0 lines (the MCP/CI-gate build and the
leases/gate build) into one. The union keeps every feature from both and
removes none.

### Reach
- `baton mcp` — MCP (Model Context Protocol) stdio server, JSON-RPC 2.0 over
  stdin/stdout. Tools: `list_tasks`, `get_task`, `get_packet`, `status`,
  `stale`, `conflicts`, `doctor`, `search_events`, `search_files`,
  `next_task`, `project_done`, `list_workers`, `lease_take`, `lease_list`,
  `lease_release`, `gate`. Read-dominant: workers pull truth and claim areas;
  verification stays in CLI/CI (verify is never exposed over MCP — G21).
  Tool calls are serialized so ledger-writing tools cannot race.
- `baton gate` — CI health gate: doctor + stale (dry-run) + unacknowledged
  conflicts + task flow. Exit 7 on failure. `--json` for machines,
  `--strict-done` to also require all `baton done` gates.
- `baton gate --init` — writes `.github/workflows/baton-gate.yml`; never
  overwrites an existing workflow.
- GitHub Action `action.yml` (Baton Verify) + repo CI workflows from the
  v1.2 line remain the PR verification path.

### Retrieval
- `baton search <query>` — deterministic BM25 (k1=1.5, b=0.75) over the repo
  corpus (`--top`, `--glob`, `--json`). `never_include` respected, binaries
  skipped, per-file secret scan (files with findings are excluded entirely),
  human output carries an untrusted-content warning.
- `baton search` without a query keeps the v1.2 ledger event filter
  (`--task`, `--type`, `--last`, `--limit`, `--offset`).
- Packet tier T5.5 *retrieved* is on by default (`retrieval_snippets`, 0
  disables): BM25 snippets under `BEGIN/END UNTRUSTED` markers, ordered below
  verified claims and above recent commits; files already listed as `reads`
  are excluded. Deterministic; no AI, no network.

### Orchestrator core
- `baton next` — deterministic scheduler: oldest `ready` task whose
  dependencies are all `done` and whose touches don't overlap any in-flight
  task (assigned / in_review / needs_work). Prints queue + blocker reasons;
  exit 1 when nothing is eligible.
- `baton lease take|release|list` — area leases for deterministic
  multi-worker dispatch. Overlap uses the same static-prefix glob semantics
  as decision areas. `lease_acquired`/`lease_released` events in the ledger;
  TTL expiry recomputed by replay (leases survive restarts; audit trail
  intact). Overlapping take => exit 5 naming the blocking worker and task.
- `baton reject` twice on a task appends an `escalated` event automatically;
  escalated tasks are excluded from auto-dispatch and reported by `done` G7.
- `baton workers` — worker reputation derived from evidence: report front
  matter (`worker:`) joined with ledger outcomes. Score = 10·accepted −
  5·rejected − 1·verify_failures. `--json` for orchestrators.
- `baton done` — computable definition of complete, seven gates: (G1) all
  tasks done with rejected tasks passing only via a done follow-up, (G2) zero
  stale claims, (G3) zero unacknowledged conflicts, (G4) doctor clean, (G5)
  no proposed decisions, (G6) STATE.md <= 60 lines, (G7) no escalated tasks
  awaiting human review. Exit 1 with a gate report when not done. `--json`
  for orchestrators.

### Internals
- Ledger schema: `escalated`, `lease_acquired`, `lease_released` events
  (backward compatible — all optional additions).
- ReplayState tracks leases + escalation; `activeLeases()` helper.
- Policy schema gains `retrieval_snippets` (default 6, 0 disables).
- Packet retrieved tier emits snippets inside `BEGIN/END UNTRUSTED` markers.
- MCP tool calls execute sequentially (ledger-write safety).
- Tests: 139 passing (was 109 at v1.2.0). Coverage spans search ranking,
  never_include exclusion, secret exclusion, packet retrieval tier + policy
  knob, lease roundtrip + overlap refusal, done gates G1–G7, gate, MCP
  lease/gate tools, scheduler, escalation, reputation, full accept flow.

### Compatibility
- File format unchanged (`baton_version: 1`); `upgrade`/`migrate` still
  reserved (exit 4).
- Existing `.baton/policy.yml` files parse unchanged; the new
  `retrieval_snippets` field defaults.
- v1.2 P1 surface intact: `--rules-file`, `status --events/--ci/--html`,
  force-push detection, POSIX glob validation at ready time, zero-commit
  repo detection (`--git-dir`).

## 1.2.0 — Stage 3 + 4 (freshness, view) + Stage 5 MCP start
- staleness decay for verified claims, conflicts, status/log/doctor,
  status --html, worktree orphan GC, run logs, MCP server, CI matrix fix.

## 1.1.1 — 14 P0 changes (spec v1.1 + addendum)
- deterministic prior_status restore, O_EXCL ledger lock + fsync, worktree
  path hygiene, check strength classification, extended never_include,
  missing report = fail, no `git config` in checks, decision_status hashes.
