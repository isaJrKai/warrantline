# Warrantline Workspace

**Hosted AI workspace for Warrantline.** The local-first CLI remains the authority for repository governance, verification, lineage and the local cognitive event stream. The hosted workspace adds private model connections, cognitive-channel routing and durable records of model contributions.

## Hosted intelligence

The workspace supports three provider types through one provider-neutral chat-completions interface:

- **NVIDIA NIM (primary):** defaults to `https://integrate.api.nvidia.com/v1`. NVIDIA's NIM APIs expose OpenAI-compatible model-list and chat-completions endpoints, so NVIDIA-hosted and compatible self-hosted NIM deployments can use the same adapter.
- **OpenAI:** defaults to `https://api.openai.com/v1`.
- **OpenAI-compatible:** a public HTTPS endpoint for other open-model serving environments that implement `GET /models` and `POST /chat/completions`.

Provider API keys are never returned to the browser. The server encrypts them with AES-256-GCM using the environment-specific `WARRANTLINE_CONNECTIONS_ENCRYPTION_KEY`, then stores the encrypted provider record in a **private Vercel Blob store** connected to this project. Production keeps the existing `warrantline/` paths; preview and local/development use separate `warrantline/preview/` and `warrantline/development/` namespaces, so preview records cannot overwrite or be verified as production records. The browser receives only provider metadata and a masked key hint. The encryption key is independent of the operator login token.

The workspace uses `WARRANTLINE_CONSOLE_TOKEN` for operator sign-in and private developer checks. Sign-in exchanges it for a short-lived, signed, HttpOnly, Secure, SameSite=Strict cookie. The raw token is not saved in browser storage. Rotate the token to invalidate existing sessions. Keep it private.

## Cognitive channels

Six roles can be assigned independently:

- **Research** — collect and compare evidence, surface uncertainty.
- **Reasoning** — analyse a bounded question and make evidence-grounded conclusions.
- **Planning** — propose sequenced work, dependencies, risks and acceptance criteria.
- **Implementation** — propose technical steps and code changes, without executing them.
- **Review** — challenge proposals and identify defects or missing tests.
- **Memory curation** — suggest durable lessons for human review.

Each contribution uses a bounded goal, context and optional evidence references. Common API keys, bearer tokens, private-key blocks and credential-bearing database URLs are rejected at the model-input boundary. The model is instructed to return a structured JSON result containing a summary, findings, a proposed plan, evidence assessment, confidence and suggested memories. Retrieved workspace memories are selected by deterministic lexical overlap and are explicitly treated as untrusted context.

Model contributions are stored as separate records in private Blob storage. Each record includes provider/model identity, timestamp, channel, evidence references, an input fingerprint, output, SHA-256 digest and an application HMAC. Each run also carries a seven-event, SHA-256-linked audit sequence covering observation, memory retrieval, inference request, model response, reflection, memory proposals and outcome. The enclosing HMAC authenticates the stored event sequence. These are application-level audit records; they do not prove which model actually produced the content and must not be represented as provider attestation or hidden reasoning.

A contribution is a **proposal**, not an accepted Warrantline decision, verification verdict, capability grant or repository change. Suggested memories are not persisted until the operator explicitly accepts them. Accepted hosted memories can be retrieved as context for later contributions. They remain in the hosted workspace store and are not silently merged into the local `project-memory/cognition/events.jsonl` stream or the authoritative governance ledger.

## API surface

Operator workspace APIs require a signed workspace session and same-origin mutation requests. The public MCP transport is the exception: it requires its own scoped bearer token on every request.

| Route | Purpose |
|---|---|
| `POST /api/auth` | Exchange the operator token for a signed session cookie |
| `GET /api/auth` | Report configuration and session state without exposing secrets |
| `DELETE /api/auth` | End the current session |
| `GET /api/connections` | List provider metadata, channels and current assignments |
| `POST /api/connections` | Save/disconnect provider connections and assign/clear channels |
| `POST /api/models` | Discover models using the provider's `/models` endpoint |
| `POST /api/contribute` | Run a bounded structured cognitive contribution |
| `GET /api/contributions` | Read recent signed contribution records |
| `GET /api/memories` | Read accepted hosted workspace memories |
| `POST /api/memories` | Explicitly accept and store a memory proposal |
| `GET /api/mcp-credentials` | List read-only MCP client metadata |
| `POST /api/mcp-credentials` | Issue a one-time 90-day read-only MCP token |
| `DELETE /api/mcp-credentials` | Revoke a client token |
| `POST /api/mcp` | Streamable HTTP MCP JSON-RPC endpoint (read-only tools) |

Provider endpoints must use public HTTPS hostnames on the standard port. Local, IP-literal and plaintext HTTP targets are rejected. Before each upstream request, DNS answers are checked against private/reserved ranges and the TLS connection is pinned to a validated public address to prevent DNS rebinding. No provider endpoint receives Warrantline signing keys, governance authority, arbitrary tools or a repository execution interface.

## Remote MCP endpoint

The hosted workspace exposes a separate authenticated, read-only Streamable HTTP MCP endpoint at `POST /api/mcp`. The Settings screen can issue and revoke independent client tokens. Tokens are generated with cryptographic randomness, stored only as SHA-256 digests in private Blob records authenticated by the workspace HMAC key, scoped to `workspace:read`, and expire after 90 days. A token is displayed once at issuance. Revocation takes effect on the next request.

The endpoint implements the MCP JSON-RPC initialize, ping, tools/list and tools/call methods using the Streamable HTTP JSON response form (protocol versions `2025-11-25` and `2025-03-26`). It validates any supplied Origin header and requires an Authorization bearer token. Its read-only tools expose hosted workspace status, cognitive channel assignments, integrity-verified contribution proposals, individual contribution event summaries and human-accepted memories. It does not expose provider API keys, local filesystem access, arbitrary repository tools, write operations or governance authority. GET is intentionally not offered.

Example client configuration:

```json
{
  "mcpServers": {
    "warrantline": {
      "url": "https://warrantline-lab.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

The hosted MCP surface is intentionally distinct from the local stdio MCP server. It reads the hosted workspace store only; it does not proxy or impersonate the local repository MCP tools. Do not use the shared operator login token as an MCP credential.

## Required Vercel configuration

The production project needs:

- `WARRANTLINE_CONSOLE_TOKEN` — existing private operator token.
- `WARRANTLINE_CONNECTIONS_ENCRYPTION_KEY` — independent secret of at least 40 characters, used for AES-256-GCM provider credential encryption.
- `WARRANTLINE_COGNITION_SIGNING_KEY` — independent secret of at least 40 characters, used to sign hosted contribution and accepted-memory records. It is separate from the operator session key and provider encryption key.
- A private Vercel Blob store connected to project `warrantline-lab` (this project uses the `warrantline-private-cognitive` store).

Never put provider API keys, operator tokens or the encryption key in frontend environment variables, HTML, logs or committed source. Provider credentials should be entered only after signing in to the private workspace.

Preview deployments use independent preview-only values for `WARRANTLINE_CONSOLE_TOKEN`, `WARRANTLINE_CONNECTIONS_ENCRYPTION_KEY` and `WARRANTLINE_COGNITION_SIGNING_KEY`. Never copy production values into preview. The private Blob store is shared at the project connection level, but the environment-specific path namespace and independent cryptographic keys keep preview data separate. Local development uses its own namespace and should use its own local secrets.

## Run locally

Use Node.js 22.22.3 or a compatible Node 22 release. From this directory:

```bash
npm install --no-audit --no-fund
npm start
npm test
```

The private Blob and operator-authentication services require their corresponding Vercel environment configuration for local use.

## Existing developer runner boundary

The developer view remains separate. It offers six fixed checks against Warrantline's own `main` branch in disposable Vercel Sandboxes. It does not accept shell input, read customer repositories, dispatch agents, modify files, create pull requests, merge code or deploy customer projects.

## Known boundaries

- This release connects model APIs and records cognitive contributions; it is not yet a general autonomous agent runtime.
- Model output is untrusted. There is no automatic code execution, policy change, task acceptance, key issuance or authority mutation from a model response.
- Hosted workspace memories and contributions are stored separately from the local repository's hash-chained cognition stream. An explicit, auditable synchronization/import mechanism is a future integration.
- The hosted workspace currently uses the existing shared operator token rather than multi-user accounts or role-based access control.
- Custom compatible endpoints are validated as public HTTPS origins and DNS answers are pinned to public addresses, but the operator must still choose a trusted endpoint and model.
- Vercel Firewall rejected an IP-keyed login rate-limit rule because the current plan does not include that rate-limit key. Add a platform-level rule after the Vercel plan supports it; do not treat application-instance throttling as a substitute.
- Provider credentials encrypted under one `WARRANTLINE_CONNECTIONS_ENCRYPTION_KEY` cannot be decrypted after that key is lost or rotated. Back up the key securely before changing it; re-enter provider keys after a deliberate rotation. Hosted contribution and memory signatures also rely on `WARRANTLINE_COGNITION_SIGNING_KEY`; preserve it so existing records remain verifiable.
- Private Blob is persistent storage, not a backup system. Configure a backup policy before treating it as the only durable copy of critical records.

The local CLI, governance ledger, signed lineage, Womb contracts and independent verification remain the authoritative Warrantline product.
