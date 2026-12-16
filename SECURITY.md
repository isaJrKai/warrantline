# Security Policy

Warrantline is a verification tool for AI-generated work. Its entire value is
trustworthiness, so security reports are treated as highest-priority work.

## Supported versions

| Version | Supported          |
| ------- | ------------------ |
| 1.8.x   | Yes                |
| 1.7.x   | Security fixes only |
| 1.6.x   | No                 |
| < 1.6   | No                 |

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Report privately through GitHub's **Private vulnerability reporting** on this
repository (Security tab → Report a vulnerability). This is the only supported
channel; it reaches the maintainer directly without exposing details.

Include, where possible:

1. Affected version (commit SHA or npm version).
2. The command sequence that triggers the problem.
3. What an attacker could plausibly gain (the impact you see).
4. Whether it reproduces on a clean checkout.

## What counts as in-scope

- Anything that breaks the core invariant: **worker self-reports are never
  trusted; verdicts come only from checks run locally on real code.**
  (e.g. a report that inflates its own changed_files and passes `report check`.)
- Ledger integrity: any way to append to, rewrite, or reorder
  `project-memory/ledger.jsonl` outside the sanctioned commands.
- Fenced-path bypass: worker commits to `test/`, `project-memory/tasks`,
  `project-memory/decisions`, `.baton/`, `.github/` that verify treats as
  passing.
- Secret leakage through packets, reports, or generated artifacts
  (`status.html`, `growth.html`, `dashboard.html`).
- Network access from `src/` (the zero-network invariant enforced by
  `scripts/guard-network.js` and CI).

## What is out of scope

- Compromise of the host machine, git remote, or CI runner (documented trust
  boundary — see `docs/security-model.md`).
- Vulnerabilities in dependencies that `npm audit` / Dependabot / CodeQL
  already track; still welcome as private reports if they have Warrantline-
  specific impact.

## Response targets (best effort, no SLA contract)

- Acknowledgement: within 72 hours.
- Assessment and severity call: within 7 days.
- Fix or mitigation for High/Critical: within 30 days, or an explicit
  documented exception.

## Release integrity

- Every release is tagged; tags point at commits that passed the full suite
  twice (see CONTRIBUTING.md "The double-test rule").
- CI produces an SPDX SBOM for every main-branch commit.
- `npm publish --provenance` is the required publishing path. A successful
  staging workflow is not proof of public publication; verify the published
  version independently on npm before announcing a release.
