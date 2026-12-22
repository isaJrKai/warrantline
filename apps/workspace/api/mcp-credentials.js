import { randomBytes } from "node:crypto";
import {
  PATHS,
  blobRead,
  blobWrite,
  hashMcpToken,
  json,
  listPrivate,
  methodNotAllowed,
  readBody,
  requireSameOrigin,
  requireSession,
  signRecord,
  verifyRecord
} from "./_lib/intelligence.js";

const tokenPath = (hash) => PATHS.MCP_CLIENT_PREFIX + hash + ".json";

export default async function handler(req, res) {
  if (!requireSession(req, res)) return;

  if (req.method === "GET") {
    try {
      const blobs = await listPrivate(PATHS.MCP_CLIENT_PREFIX, 100);
      const clients = [];
      for (const item of blobs) {
        try {
          const record = await blobRead(item.pathname);
          if (!verifyRecord(record)) continue;
          clients.push({
            id: record.id,
            label: record.label,
            scopes: record.scopes,
            status: record.status,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
            revokedAt: record.revokedAt || null
          });
        } catch { /* invalid records are omitted, never repaired */ }
      }
      return json(res, 200, { clients: clients.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
    } catch {
      return json(res, 503, { error: "Private MCP credential storage is unavailable." });
    }
  }

  if (!requireSameOrigin(req)) return json(res, 403, { error: "Same-origin request required." });

  if (req.method === "POST") {
    try {
      const body = readBody(req, 2048);
      const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) : "";
      if (!label) throw new Error("Give this MCP client a name.");
      const existingClients = await listPrivate(PATHS.MCP_CLIENT_PREFIX, 100);
      let activeCount = 0;
      for (const item of existingClients) {
        const current = await blobRead(item.pathname);
        if (verifyRecord(current) && current.status === "active" && Date.parse(current.expiresAt) > Date.now()) activeCount++;
      }
      if (activeCount >= 10) throw new Error("This workspace already has 10 active MCP clients. Revoke an unused client before creating another.");
      const token = "wlmcp_" + randomBytes(32).toString("base64url");
      const tokenHash = hashMcpToken(token);
      const now = new Date();
      const record = signRecord({
        schemaVersion: 1,
        id: randomBytes(12).toString("hex"),
        tokenHash,
        label,
        scopes: ["workspace:read"],
        status: "active",
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString()
      });
      await blobWrite(tokenPath(tokenHash), record, false);
      return json(res, 201, {
        client: { id: record.id, label: record.label, scopes: record.scopes, status: record.status, createdAt: record.createdAt, expiresAt: record.expiresAt, revokedAt: null },
        token,
        warning: "Copy this token now. It is shown only once and grants read-only workspace MCP access for 90 days."
      });
    } catch (error) {
      return json(res, 400, { error: (error?.message || "Could not create an MCP client token.").slice(0, 200) });
    }
  }

  if (req.method === "DELETE") {
    try {
      const body = readBody(req, 2048);
      const clientId = typeof body.clientId === "string" ? body.clientId : "";
      if (!/^[a-f0-9]{24}$/.test(clientId)) throw new Error("Invalid MCP credential reference.");
      const blobs = await listPrivate(PATHS.MCP_CLIENT_PREFIX, 100);
      let pathname = "";
      let existing = null;
      for (const item of blobs) {
        const candidate = await blobRead(item.pathname);
        if (verifyRecord(candidate) && candidate.id === clientId) {
          pathname = item.pathname;
          existing = candidate;
          break;
        }
      }
      if (!existing || !pathname) throw new Error("MCP credential not found or failed integrity verification.");
      const { hash, signature, ...unsigned } = existing;
      const revoked = signRecord({ ...unsigned, status: "revoked", revokedAt: new Date().toISOString() });
      await blobWrite(pathname, revoked, true);
      return json(res, 200, { revoked: true, clientId: existing.id });
    } catch (error) {
      return json(res, 400, { error: (error?.message || "Could not revoke the MCP credential.").slice(0, 200) });
    }
  }

  return methodNotAllowed(res, ["GET", "POST", "DELETE"]);
}
