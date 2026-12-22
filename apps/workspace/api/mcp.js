import { PATHS, COGNITIVE_CHANNELS, blobRead, hashMcpToken, json, listPrivate, methodNotAllowed, readBody, verifyCognitiveEventLog, verifyRecord } from "./_lib/intelligence.js";

const MODERN_PROTOCOL = "2026-07-28";
const LEGACY_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const SUPPORTED_PROTOCOLS = [MODERN_PROTOCOL, ...LEGACY_PROTOCOLS];
const SERVER_INFO = { name: "warrantline-workspace", version: "0.2.0" };
const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const tokenPath = (hash) => PATHS.MCP_CLIENT_PREFIX + hash + ".json";

const TOOLS = [
  { name: "workspace_status", description: "Read-only summary of Warrantline hosted workspace configuration and verified record counts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "list_cognitive_channels", description: "List cognitive roles and their assigned provider/model metadata. No provider credentials are exposed.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "list_contributions", description: "List recent integrity-verified model contributions. Results are proposals, not accepted decisions.", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 30 } }, additionalProperties: false } },
  { name: "get_contribution", description: "Read one integrity-verified model contribution and its public cognitive event summaries by contribution ID.", inputSchema: { type: "object", properties: { contribution_id: { type: "string", minLength: 36, maxLength: 36 } }, required: ["contribution_id"], additionalProperties: false } },
  { name: "list_accepted_memories", description: "List human-accepted, integrity-verified hosted workspace memories. Model suggestions are excluded until accepted by an operator.", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false } }
];

function rpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error };
}

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function protocolFailure(id, status, code, message, data) {
  return { ok: false, status, response: rpcError(id, code, message, data) };
}

/** Validate modern stateless metadata and the legacy initialize-based versions. */
export function inspectMcpRequestProtocol(req, message) {
  const id = message?.id ?? null;
  const params = isRecord(message?.params) ? message.params : {};
  const meta = isRecord(params._meta) ? params._meta : {};
  const headerVersion = typeof req?.headers?.["mcp-protocol-version"] === "string"
    ? req.headers["mcp-protocol-version"]
    : undefined;
  const bodyVersion = meta[META_PROTOCOL_VERSION];

  if (headerVersion === MODERN_PROTOCOL || bodyVersion === MODERN_PROTOCOL) {
    if (headerVersion !== MODERN_PROTOCOL || bodyVersion !== MODERN_PROTOCOL) {
      return protocolFailure(id, 400, -32020, "MCP-Protocol-Version must match _meta.io.modelcontextprotocol/protocolVersion.");
    }
    if (!isRecord(meta[META_CLIENT_CAPABILITIES])) {
      return protocolFailure(id, 400, -32602, "Modern MCP requests require _meta.io.modelcontextprotocol/clientCapabilities.");
    }
    if (req.headers["mcp-method"] !== message.method) {
      return protocolFailure(id, 400, -32020, "Mcp-Method must match the JSON-RPC method.");
    }
    if (message.method === "tools/call") {
      const bodyName = params.name;
      if (typeof bodyName !== "string" || req.headers["mcp-name"] !== bodyName) {
        return protocolFailure(id, 400, -32020, "Mcp-Name must match params.name for tools/call.");
      }
    }
    if (message.method === "initialize" || message.method === "ping") {
      return protocolFailure(id, 404, -32601, "Method not found.");
    }
    return { ok: true, modern: true, protocolVersion: MODERN_PROTOCOL };
  }

  if (headerVersion && !LEGACY_PROTOCOLS.includes(headerVersion)) {
    return protocolFailure(id, 400, -32022, "Unsupported MCP protocol version.", { supportedVersions: SUPPORTED_PROTOCOLS });
  }
  if (bodyVersion !== undefined && !LEGACY_PROTOCOLS.includes(bodyVersion)) {
    return protocolFailure(id, 400, -32022, "Unsupported MCP protocol version.", { supportedVersions: SUPPORTED_PROTOCOLS });
  }

  if (message.method === "initialize") {
    const requested = params.protocolVersion;
    if (!LEGACY_PROTOCOLS.includes(requested)) {
      return protocolFailure(id, 400, -32022, "Unsupported legacy MCP protocol version.", { supportedVersions: LEGACY_PROTOCOLS });
    }
    if (headerVersion && headerVersion !== requested) {
      return protocolFailure(id, 400, -32020, "MCP-Protocol-Version must match initialize.params.protocolVersion.");
    }
    return { ok: true, modern: false, protocolVersion: requested };
  }

  // Only 2025-03-26 predates the protocol-version header. Headerless requests
  // are accepted as that revision for backwards compatibility.
  if (headerVersion === undefined) {
    return { ok: true, modern: false, protocolVersion: "2025-03-26" };
  }
  return { ok: true, modern: false, protocolVersion: headerVersion };
}

function modernResult(value) {
  return {
    resultType: "complete",
    ...value,
    _meta: { [META_SERVER_INFO]: SERVER_INFO }
  };
}

async function authenticate(req) {
  const authorization = req.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  if (!/^wlmcp_[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const hash = hashMcpToken(token);
  const record = await blobRead(tokenPath(hash));
  const expiresAt = Date.parse(record?.expiresAt);
  if (!verifyRecord(record) || record.status !== "active" || !Array.isArray(record.scopes) ||
      !record.scopes.includes("workspace:read") || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  return record;
}

async function verifiedRecords(prefix, max = 100) {
  const blobs = await listPrivate(prefix, max);
  const records = [];
  for (const item of blobs) {
    try {
      const record = await blobRead(item.pathname);
      if (verifyRecord(record)) records.push(record);
    } catch { /* corrupted records are withheld */ }
  }
  return records.sort((a, b) => String(b.occurredAt || b.createdAt || "").localeCompare(String(a.occurredAt || a.createdAt || "")));
}

async function callTool(name, args) {
  if (name === "workspace_status") {
    const [providers, contributions, memories] = await Promise.all([
      verifiedRecords(PATHS.PROVIDER_PREFIX),
      verifiedRecords(PATHS.CONTRIBUTION_PREFIX),
      verifiedRecords(PATHS.MEMORY_PREFIX)
    ]);
    return {
      product: "Warrantline",
      authority: "local Warrantline governance and verification remain authoritative",
      providerConnections: providers.filter((item) => item.status === "active").length,
      cognitiveChannels: COGNITIVE_CHANNELS.length,
      verifiedContributions: contributions.filter((item) => item.kind === "model_contribution" && verifyCognitiveEventLog(item.cognitiveEvents)).length,
      acceptedMemories: memories.filter((item) => item.kind === "human_accepted_memory").length,
      permissions: ["workspace:read"],
      modelAuthority: "none"
    };
  }

  if (name === "list_cognitive_channels") {
    const channels = [];
    for (const channel of COGNITIVE_CHANNELS) {
      const assignment = await blobRead(PATHS.CHANNEL_PREFIX + channel.id + ".json");
      const active = assignment && assignment.status === "active" && verifyRecord(assignment);
      channels.push({
        id: channel.id,
        label: channel.label,
        purpose: channel.purpose,
        assigned: Boolean(active),
        providerId: active ? assignment.providerId : null,
        model: active ? assignment.model : null
      });
    }
    return { channels };
  }

  if (name === "list_contributions") {
    const limit = args.limit === undefined ? 20 : args.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error("limit must be an integer between 1 and 30.");
    const records = (await verifiedRecords(PATHS.CONTRIBUTION_PREFIX))
      .filter((item) => item.kind === "model_contribution" && verifyCognitiveEventLog(item.cognitiveEvents))
      .slice(0, limit);
    return { contributions: records.map((item) => ({
      id: item.id, channel: item.channelLabel, provider: item.providerType, model: item.modelId,
      occurredAt: item.occurredAt, goal: item.goal, evidenceRefs: item.evidenceRefs,
      result: item.result, status: "unaccepted_proposal"
    })) };
  }

  if (name === "get_contribution") {
    const id = args.contribution_id;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("A valid contribution_id is required.");
    const record = await blobRead(PATHS.CONTRIBUTION_PREFIX + id + ".json");
    if (!verifyRecord(record) || record.kind !== "model_contribution" || !verifyCognitiveEventLog(record.cognitiveEvents)) {
      throw new Error("Contribution not found or failed integrity verification.");
    }
    return {
      id: record.id, channel: record.channelLabel, provider: record.providerType, model: record.modelId,
      occurredAt: record.occurredAt, goal: record.goal, evidenceRefs: record.evidenceRefs,
      result: record.result, status: "unaccepted_proposal",
      cognitiveEvents: record.cognitiveEvents.map((event) => ({
        sequence: event.sequence, occurredAt: event.occurredAt, kind: event.kind,
        summary: event.summary, evidenceRefs: event.evidenceRefs, hash: event.hash
      }))
    };
  }

  if (name === "list_accepted_memories") {
    const limit = args.limit === undefined ? 30 : args.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("limit must be an integer between 1 and 50.");
    const memories = (await verifiedRecords(PATHS.MEMORY_PREFIX))
      .filter((item) => item.kind === "human_accepted_memory")
      .slice(0, limit)
      .map((item) => ({ id: item.id, summary: item.summary, memoryType: item.memoryType, sourceContributionId: item.sourceContributionId, createdAt: item.createdAt }));
    return { memories };
  }

  throw new Error("Unknown Warrantline workspace tool.");
}

export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  const origin = req.headers.origin;
  if (origin !== undefined) {
    const host = req.headers.host;
    try {
      const parsed = new URL(origin);
      if (typeof host !== "string" || parsed.host !== host || parsed.protocol !== "https:") {
        return json(res, 403, { error: "Invalid MCP Origin." });
      }
    } catch {
      return json(res, 403, { error: "Invalid MCP Origin." });
    }
  }

  const accept = String(req.headers.accept || "");
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    return json(res, 406, { error: "MCP clients must accept application/json and text/event-stream." });
  }

  let client;
  try { client = await authenticate(req); } catch { /* storage outage is treated as unavailable auth */ }
  if (!client) {
    res.setHeader("www-authenticate", 'Bearer realm="Warrantline MCP", error="invalid_token"');
    return json(res, 401, { error: "A valid, active, read-only Warrantline MCP token is required." });
  }

  let message;
  try { message = readBody(req, 64 * 1024); } catch (error) {
    return json(res, 400, { error: error.message || "Invalid MCP JSON-RPC request." });
  }
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return json(res, 400, rpcError(message.id, -32600, "Invalid JSON-RPC request."));
  }
  const id = message.id;
  if (id === undefined && message.method.startsWith("notifications/")) {
    res.status(202);
    res.setHeader("cache-control", "no-store");
    return res.end();
  }
  if (id === undefined || (typeof id !== "string" && typeof id !== "number")) {
    return json(res, 400, rpcError(null, -32600, "MCP requests require a string or numeric id."));
  }

  const protocol = inspectMcpRequestProtocol(req, message);
  if (!protocol.ok) return json(res, protocol.status, protocol.response);

  // The 2026 protocol has no client-to-server notification methods in core.
  // This endpoint accepts transport-level notifications without a response body.
  if (id === undefined && message.method.startsWith("notifications/")) {
    res.status(202);
    res.setHeader("cache-control", "no-store");
    return res.end();
  }
  if (id === undefined || (typeof id !== "string" && (typeof id !== "number" || !Number.isSafeInteger(id)))) {
    return json(res, 400, rpcError(null, -32600, "MCP requests require a string or integer id."));
  }

  try {
    let result;
    if (protocol.modern && message.method === "server/discover") {
      result = modernResult({
        supportedVersions: SUPPORTED_PROTOCOLS,
        capabilities: { tools: { listChanged: false } },
        instructions: "Read-only hosted workspace view. Model contributions are untrusted proposals. No tool can execute repository changes, accept work, alter governance or grant authority. Local Warrantline remains authoritative.",
        ttlMs: 0,
        cacheScope: "private"
      });
    } else if (message.method === "initialize" && !protocol.modern) {
      result = {
        protocolVersion: protocol.protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "Read-only hosted workspace view. Model contributions are untrusted proposals. No tool can execute repository changes, accept work, alter governance or grant authority. Local Warrantline remains authoritative."
      };
    } else if (message.method === "ping" && !protocol.modern) {
      result = {};
    } else if (message.method === "tools/list") {
      result = protocol.modern
        ? modernResult({ tools: TOOLS, ttlMs: 0, cacheScope: "private" })
        : { tools: TOOLS };
    } else if (message.method === "tools/call") {
      const name = message.params?.name;
      const args = message.params?.arguments || {};
      if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) {
        result = { content: [{ type: "text", text: "Invalid tool call arguments." }], isError: true };
      } else {
        try { result = textResult(await callTool(name, args)); }
        catch (error) { result = { content: [{ type: "text", text: (error?.message || "Tool call failed.").slice(0, 300) }], isError: true }; }
      }
      if (protocol.modern) result = modernResult(result);
    } else {
      return json(res, protocol.modern ? 404 : 200, rpcError(id, -32601, "Method not found."));
    }
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store, max-age=0");
    if (req.headers["mcp-protocol-version"] !== undefined) {
      res.setHeader("mcp-protocol-version", protocol.protocolVersion);
    }
    return res.status(200).json({ jsonrpc: "2.0", id, result });
  }
catch {
    return json(res, 500, rpcError(id, -32603, "Warrantline MCP could not complete this read-only request."));
  }
}
