# Hosted Workspace: scope and security boundary

The hosted Warrantline Workspace is a separate experimental interface. It must not be conflated with the local-first CLI or the user's generated local dashboard.

## Current deployed capabilities

- Browser-local request drafting; no server persistence and no AI request dispatch.
- Explicit empty states for project, work, approval, evidence and settings views.
- Operator-only execution of a fixed catalogue of checks against the Warrantline repository's `main` branch, using a disposable Vercel Sandbox.
- A public health endpoint that returns only whether the operator runner is configured.

## Not implemented

There is no GitHub OAuth or GitHub App installation, per-user identity, customer repository access, workspace database, persistent task queue, agent orchestration, approval service, evidence store, code editing, pull-request creation, merge or customer deployment.

A visible section or empty state is not evidence that the corresponding backend feature exists. The browser request form remains in tab memory only.

## Execution boundary

The developer API requires a shared bearer credential stored as a sensitive Vercel Production environment variable. It is never passed into the sandbox. The request body must match an exact allowlist of operations and the `main` branch. The API enforces a 2 KiB body limit and the following constraints:

1. Start a fresh Vercel Sandbox for every accepted check.
2. During dependency installation, outbound access is limited to the npm registry.
3. Disable sandbox networking before running the selected fixed command.
4. Bound the installation and check durations.
5. Clip command output before returning it.
6. Attempt network lockdown and sandbox disposal in a `finally` path.
7. Report incomplete results when sandbox cleanup or network lockdown is unconfirmed.

A best-effort concurrency and short-window limiter is maintained per warm serverless instance. It is not durable or shared across instances; it must not be described as a deployment-wide rate limiter. Configure platform-level rate controls before sharing operator access beyond the maintainer.

The Vercel project exposes the operator credential to Production only. Preview builds may validate the public UI and API structure, but must not receive production operator credentials.

## Data boundary

The hosted app does not read local files, local project memory, local ledgers, SSH keys, cloud credentials or a user's repositories. The developer runner clones only the Warrantline repository at the fixed `main` branch. The local CLI and dashboard remain the authoritative place for project-specific evidence and state.

## Deployment checks

Before promoting a new production build:

- Confirm the Vercel deployment is READY and built from the intended `main` commit.
- Confirm the public page returns HTTP 200.
- Confirm the health endpoint returns only the expected allowlisted mode and configured/unconfigured boolean.
- Verify browser security headers, including CSP with `frame-ancestors 'none'`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy`.
- Confirm the Production-only operator secret is present without retrieving or logging its value.
- Run the workspace typecheck, contract tests and production build, plus the repository CI/CodeQL checks.
- Do not announce GitHub, AI-worker, approval, ledger or customer-code execution features until they have been separately implemented and independently tested.
