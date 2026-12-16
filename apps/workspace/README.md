# Warrantline Workspace

**Experimental hosted workspace surface for Warrantline.** The core Warrantline product remains a local-first CLI and local read-only dashboard. This separate web surface does not upload or display a user's `.baton/` or `project-memory/` directory.

## What this build actually does

- Lets a visitor create a plain-language request draft in the current browser tab. The draft is not sent to a worker or stored on a server.
- Shows explicit empty states for projects, work, approvals, evidence and settings. Those integrations are not yet implemented.
- Offers an operator-only developer view with six fixed checks against the Warrantline repository's `main` branch.
- Runs an approved check in a fresh, disposable Vercel Sandbox. It installs repository dependencies while outbound access is limited to the npm registry, disables sandbox networking before the selected command runs, and stops the sandbox afterwards.
- Does not accept shell input, read user repositories, dispatch AI agents, modify files, create pull requests, merge code or deploy customer projects.

## Run locally

Use Node.js 22.22.3 or a compatible Node 22 release. From this directory:

```bash
npm install --no-audit --no-fund
npm start
```

## Developer check access

The Vercel project provides the sensitive environment variable `WARRANTLINE_CONSOLE_TOKEN` to Production only. Preview deployments do not receive the operator credential, so the private runner remains unavailable on previews. The token is a shared operator credential, not per-user authentication. It is entered into the developer view and held in tab memory only; the UI does not write it to browser storage.

The API uses constant-time token comparison, rejects arbitrary operations and branches, applies a small request-body limit, and creates a fresh Vercel Sandbox for every accepted check. It never passes the operator token into the sandbox. The server also has a best-effort per-instance concurrency and short-window rate limiter. **That limiter is not distributed across Vercel instances and is not a substitute for a platform-level firewall/rate-limit policy.**

The public `/api/health` endpoint reports only whether the private check runner is configured. It never returns the secret or a user identity.

## Security boundary and known limitations

- There is no GitHub OAuth, GitHub App installation or per-user account identity in this build.
- There is no durable database, user workspace, project memory, chat history, AI routing, task dispatch, approval ledger or evidence store in this web app.
- The request form is a local browser draft only.
- Developer checks are fixed, read-only checks of Warrantline's own `main` branch. They are not Warrantline verification claims and are not written to its ledger.
- The UI is public. The operator check endpoint requires the shared bearer token. Keep the token private and rotate it immediately if it is exposed.
- Frontend validation is defence-in-depth. The server validates every runner request independently.
- The sandbox is disposable and no-network during the approved check. Dependency installation is separately restricted to the npm registry. The sandbox and host platform remain trusted.
- Per-instance throttling is best-effort. A deployment-wide rate limit should be configured at the Vercel Firewall layer before handing operator access to a wider group.

## Approved operations

| Operation | Server-side command |
|---|---|
| TypeScript typecheck | `npm run typecheck` |
| Source lint | `npm run lint` |
| Network boundary guard | `npm run guard:network` |
| Architecture boundary guard | `npm run guard:architecture` |
| Import-cycle guard | `npm run guard:cycles` |
| Language tests | `npx vitest run test/unit/lang` |

Only the `main` branch is available. There is no custom command or arbitrary argument field.

## Deployment

Vercel's project root is `apps/workspace`. The Angular application and serverless API deploy together. The `WARRANTLINE_CONSOLE_TOKEN` must be configured as a sensitive Production-only variable in the Vercel project; never commit it to the repository. Preview deployments intentionally do not receive this credential.

This remains an experimental hosted surface. The local CLI, local dashboard, signed event ledger and their security controls remain the authoritative Warrantline product.
