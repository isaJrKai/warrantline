# Contributing to Warrantline

Warrantline is built to be consumed by AI coding agents and the humans who
audit them. The contributing rules exist to keep that trust model intact.
Read `docs/security-model.md` before your first change — it explains *why*
these rules look the way they do.

## Development setup

```bash
git clone https://github.com/isaJrKai/warrantline.git && cd warrantline
npm ci                # installs exact locked dependencies; prepare builds dist/
npm test             # typecheck + full test suite
npm run lint         # eslint, --max-warnings 0
npm run guard:network  # forbids network modules in src/
npm run guard:cycles   # forbids import cycles in src/
```

Node >= 20 (CI matrix: Ubuntu and Windows x Node 20/22/24; macOS coverage is currently deferred).

## Non-negotiable rules

1. **Zero new runtime dependencies.** The dependency list is
   `commander`, `picomatch`, `yaml`, `zod` — nothing else without a written
   justification in the CHANGELOG and maintainer approval. Dev dependencies
   are allowed (build, types, coverage tooling).
2. **No network in `src/`.** No `http`, `https`, `net`, `dns`, `tls`, `fetch`.
   Enforced by `scripts/guard-network.js` in CI and CodeQL.
3. **Source files stay under 300 lines.** Split before you grow past it.
4. **The double-test rule.** No upload without the full suite passing twice
   in a row. Run `npm run test:double`; CI runs the same command on all nine
   OS/Node combinations. A suite that passes once and fails once is a bug,
   not a fluke.
5. **Honest artifacts only.** Never edit `project-memory/ledger.jsonl` by
   hand; the ledger is append-only via sanctioned commands. Never rewrite
   history in docs, verdicts, or the changelog.
6. **Protected strings.** `.baton/` paths, `baton_version: 1`, and the
   `baton:generated|start|end|ci` markers are the on-disk format (frozen for
   compatibility across the v1.8.1 Warrantline rebrand). Do not rename them.

## Mandatory Build–Test–Verify–Improve lifecycle

Every task must start with a defined outcome, constraints, risk, permitted scope and measurable acceptance criteria. Establish a reproducible baseline, compare viable approaches, choose the simplest safe solution, and implement in an isolated work area.

Run the tests required by the risk: static/build, unit/invariant, integration/contract, end-to-end, security/adversarial, concurrency/stress, fault-injection/recovery, compatibility and regression tests where relevant. High- and critical-risk work needs a written test plan and negative tests proving unsafe actions are rejected.

A failed or inconclusive required check blocks acceptance. Preserve the failure, diagnose the root cause, correct the implementation or design, and rerun affected tests plus the required regression suite. Do not weaken tests to manufacture a green build. Passing tests do not replace review of the implementation and the tests themselves.

See [the full engineering doctrine](docs/engineering-doctrine.md) for the complete lifecycle, risk definitions, evidence requirements and self-development safeguards.

## The worker loop (how changes land)

Warrantline development dogfoods Warrantline:

```
wrrntline task new → task ready → wrrntline packet
  (hand the packet to an AI worker; worker branches, codes, reports)
wrrntline report check → wrrntline verify → wrrntline accept
  (verify runs the locked checks locally on a real checkout)
```

Warrantline records the verdict; it never merges. Merge accepted work through your normal GitHub pull-request process.

Human-authored changes are welcome too — but a change that alters verdicts,
fences, exit codes, or ledger semantics must land with a task ID and a
verified packet, because those are the parts other people (and other agents)
will trust.

## Coverage ratchet

`vitest.config.ts` pins coverage thresholds. Policy: **the numbers only move
up.** Measured in-process coverage (v1.6.0 baseline: 24.29% lines, 73.52%
branches, 38.81% functions) undercounts real coverage because integration
tests exercise the built CLI as subprocesses, which in-process instrumentation
cannot see. When you add code, add tests; when the measured number rises,
raise the ratchet in the same PR.

## Commits and releases

- Conventional-ish, imperative: `feature: …`, `fix: …`, `release: …`.
- Releases: version bump + CHANGELOG entry + tag `vX.Y.Z`, then push tag and
  branch. CHANGELOG documents what shipped and why, in plain language.
- CI must be green on the release commit (static gates, matrix, coverage
  ratchet, audit, SBOM, CodeQL).

## Where to discuss

- Bugs and features: GitHub Issues.
- Questions and design talk: GitHub Discussions.
- Security: **never** in public — see SECURITY.md.
