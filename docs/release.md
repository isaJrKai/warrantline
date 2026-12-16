# Warrantline release and npm deployment

Warrantline is distributed as a local-first CLI. The dashboard is generated on the user's machine from that repository's own ledger; it is not uploaded as a hosted dashboard and no workspace data is sent to npm.

## Current publication status

The repository contains the `v1.8.1` tag and its GitHub Actions staging workflow completed successfully. Staging is not proof that the package is publicly installable. Before announcing or relying on the npm package, verify the public registry from a machine with registry access:

```bash
npm view wrrntline@1.8.1 version
```

The expected output is `1.8.1`. If npm reports that the version is unavailable, inspect the staged package in the maintainer's npm account and complete the required publication approval with npm 2FA. Do not claim public publication based only on a successful GitHub staging job.

## Release path

1. Confirm that the unscoped npm name `wrrntline` is available and that npm will accept it (including its punctuation-similarity rules). Do not publish until this is confirmed.
2. For the initial public version, use a reviewed release checkout and the maintainer's npm account. Run the full preflight and build, then publish interactively:
   ```bash
   npm install --global "npm@^11.15.0"
   npm login
   npm ci
   npm run preflight
   npm publish --access public
   ```
   Complete the npm 2FA challenge when prompted. Do not put an npm write token in GitHub Actions.
3. In npm package settings for `wrrntline`, configure a GitHub Actions trusted publisher:
   - npm package: `wrrntline`
   - GitHub owner/user: `isaJrKai`
   - Repository: `warrantline`
   - Workflow filename: `publish.yml`
   - Environment: leave blank (the workflow does not use a GitHub environment).
   - Permit staged publishing. Do not grant direct publishing unless there is a separate reason to bypass the staging review.
4. For every subsequent release, increment the package version and changelog, merge the explicitly marked release commit to `main`, then create and push the matching tag (for example, `v1.8.2`) from a commit reachable from `main`.
5. GitHub Actions validates the tag/version, ancestry, lockfile install, full preflight, package contents and an installed CLI smoke test. It then runs `npm stage publish` using short-lived OIDC credentials.
6. Review the staged package and approve it with npm 2FA. The staged workflow intentionally does not make a public release without that maintainer approval.

The workflow requires npm CLI 11.15.0+ for staged publishing (trusted publishing itself requires 11.5.1+) and Node 22.14.0+; it uses Node 24. No long-lived npm write token is stored in GitHub Actions.

## Install after public availability is confirmed

```bash
npm install --global wrrntline
wrrntline --version
wrrntline dashboard
```

To test unreleased `main` changes before the next staged npm release is approved:

```bash
git clone https://github.com/isaJrKai/warrantline.git
cd warrantline
npm ci
npm link
```

## Rollout boundary

`wrrntline dashboard` writes `.baton/dashboard.html` locally. It is a read-only snapshot and must be regenerated after project changes. It is intentionally excluded from Git because it can reveal workspace task names, worker identities and activity metadata.

A hosted, multi-user dashboard is a separate product surface. It needs an authenticated connector/agent and an explicit data-sharing model; do not publish a user's generated `.baton/dashboard.html` as a public static site or expose the local stdio MCP server to the network.
