import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { get, list, put } from "@vercel/blob";

const SESSION_COOKIE = "warrantline_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;

export function workspaceStoragePaths(vercelEnv = process.env.VERCEL_ENV) {
  // Keep existing production records stable. Preview and local/development data
  // use distinct namespaces even though Vercel Blob credentials are project-wide.
  const scope = vercelEnv === "production" ? "" : vercelEnv === "preview" ? "preview/" : "development/";
  const root = "warrantline/" + scope;
  return {
    PROVIDER_PREFIX: root + "providers/",
    CHANNEL_PREFIX: root + "channels/",
    CONTRIBUTION_PREFIX: root + "contributions/",
    MEMORY_PREFIX: root + "memories/",
    MCP_CLIENT_PREFIX: root + "mcp-clients/"
  };
}

const { PROVIDER_PREFIX, CHANNEL_PREFIX, CONTRIBUTION_PREFIX, MEMORY_PREFIX, MCP_CLIENT_PREFIX } = workspaceStoragePaths();

export const PROVIDER_DEFAULTS = {
  nvidia: { label: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  compatible: { label: "OpenAI-compatible endpoint", baseUrl: "" },
};

export const COGNITIVE_CHANNELS = [
  { id: "research", label: "Research", purpose: "Gather and compare evidence; identify uncertainty and source gaps." },
  { id: "reasoning", label: "Reasoning", purpose: "Analyse a bounded question and produce evidence-grounded conclusions." },
  { id: "planning", label: "Planning", purpose: "Propose sequenced, dependency-aware plans with explicit risks and acceptance criteria." },
  { id: "implementation", label: "Implementation", purpose: "Propose technical implementation steps and bounded code changes; do not execute tools." },
  { id: "review", label: "Review", purpose: "Independently challenge a proposal, identify defects and test missing assumptions." },
  { id: "memory-curation", label: "Memory curation", purpose: "Identify durable lessons worth proposing for memory; never write memory automatically." }
];

export function json(res, status, payload) {
  res.status(status);
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store, max-age=0");
  res.setHeader("pragma", "no-cache");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
  res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
  res.end(JSON.stringify(payload));
}

export function methodNotAllowed(res, allowed) {
  res.setHeader("allow", allowed.join(", "));
  json(res, 405, { error: "Method not allowed." });
}

export function operatorSecret() {
  const value = process.env.WARRANTLINE_CONSOLE_TOKEN;
  if (typeof value !== "string" || value.length < 24) {
    throw new Error("Private workspace access is not configured.");
  }
  return value;
}

export function constantTimeEqual(candidate, expected) {
  if (typeof candidate !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function signSession(secret, issuedAt, nonce) {
  return createHmac("sha256", secret).update(issuedAt + "." + nonce).digest("base64url");
}

export function issueSessionCookie(secret) {
  const issuedAt = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(18).toString("base64url");
  const signature = signSession(secret, issuedAt, nonce);
  return SESSION_COOKIE + "=" + issuedAt + "." + nonce + "." + signature +
    "; Path=/; Max-Age=" + SESSION_TTL_SECONDS + "; HttpOnly; Secure; SameSite=Strict";
}

export function clearSessionCookie() {
  return SESSION_COOKIE + "=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict";
}

export function hasWorkspaceSession(req) {
  let cookie = "";
  const header = req.headers.cookie;
  if (typeof header !== "string") return false;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      cookie = rest.join("=");
      break;
    }
  }
  const [issuedAt, nonce, signature, extra] = cookie.split(".");
  if (!issuedAt || !nonce || !signature || extra !== undefined || !/^\d{10}$/.test(issuedAt)) return false;
  const issued = Number(issuedAt);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(issued) || issued > now + 60 || now - issued > SESSION_TTL_SECONDS) return false;
  try {
    return constantTimeEqual(signature, signSession(operatorSecret(), issuedAt, nonce));
  } catch {
    return false;
  }
}

export function requireSession(req, res) {
  if (!hasWorkspaceSession(req)) {
    json(res, 401, { error: "Workspace session expired. Sign in again." });
    return false;
  }
  return true;
}

export function requireSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (typeof origin !== "string" || typeof host !== "string") return false;
  try {
    const url = new URL(origin);
    return url.host === host && (url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

const SENSITIVE_INPUT_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bnvapi-[A-Za-z0-9_-]{20,}\b/i,
  /\bhf_[A-Za-z0-9]{20,}\b/,
  /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s]+:[^@\s]+@/i,
  /\b(?:api[_-]?key|password|passwd|client[_-]?secret)\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{12,}/i
];

export function containsLikelySecret(value) {
  if (typeof value !== "string") return false;
  return SENSITIVE_INPUT_PATTERNS.some((pattern) => pattern.test(value));
}

export function readBody(req, maxBytes = 32 * 1024) {
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { throw new Error("Request body must be valid JSON."); }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Request body must be a JSON object.");
  const size = Buffer.byteLength(JSON.stringify(body), "utf8");
  if (size > maxBytes) throw new Error("Request body is too large.");
  return body;
}

function encryptionKey() {
  const secret = process.env.WARRANTLINE_CONNECTIONS_ENCRYPTION_KEY;
  if (typeof secret !== "string" || secret.length < 40) {
    throw new Error("Provider credential encryption is not configured on this deployment.");
  }
  return createHash("sha256").update("warrantline-provider-v1\0").update(secret).digest();
}

export function encryptSecret(plaintext) {
  if (typeof plaintext !== "string" || plaintext.length < 8 || plaintext.length > 8192) {
    throw new Error("Provider API key must contain between 8 and 8192 characters.");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptSecret(value) {
  if (typeof value !== "string") throw new Error("Provider credential is missing.");
  const [version, ivText, tagText, dataText, extra] = value.split(".");
  if (version !== "v1" || !ivText || !tagText || !dataText || extra !== undefined) {
    throw new Error("Stored provider credential has an unknown format.");
  }
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataText, "base64url")),
    decipher.final()
  ]).toString("utf8");
}

export function validateProviderInput(body) {
  const providerType = body.providerType;
  if (!Object.hasOwn(PROVIDER_DEFAULTS, providerType)) throw new Error("Choose NVIDIA, OpenAI or an OpenAI-compatible provider.");
  const defaults = PROVIDER_DEFAULTS[providerType];
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) : defaults.label;
  const baseUrl = typeof body.baseUrl === "string" && body.baseUrl.trim() ? body.baseUrl.trim() : defaults.baseUrl;
  const model = typeof body.model === "string" ? body.model.trim().slice(0, 200) : "";
  if (!label) throw new Error("Provider name is required.");
  if (!model) throw new Error("Enter a default model identifier.");
  const parsed = validatePublicProviderUrl(baseUrl);
  return { providerType, label, baseUrl: parsed.toString().replace(/\/$/, ""), defaultModel: model };
}

export function validatePublicProviderUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Provider endpoint must be a valid HTTPS URL."); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("Provider endpoint must use HTTPS on the standard port and contain no embedded credentials.");
  }
  if (isIP(host) || !host.includes(".") || host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".test") ||
      host === "metadata.google.internal" || host === "169.254.169.254") {
    throw new Error("Private, local and IP-literal provider endpoints are not allowed.");
  }
  if (url.search || url.hash) throw new Error("Provider endpoint must not contain a query string or fragment.");
  return url;
}


function ipv4Number(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return parts.reduce((value, part) => (value * 256 + part) >>> 0, 0) >>> 0;
}

function ipv4InCidr(address, network, prefix) {
  const ip = ipv4Number(address);
  const base = ipv4Number(network);
  if (ip === null || base === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) === (base & mask);
}

function ipv6Number(address) {
  let value = address.toLowerCase().split("%")[0];
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const v4 = ipv4Number(value.slice(lastColon + 1));
    if (v4 === null) return null;
    value = value.slice(0, lastColon + 1) + ((v4 >>> 16) & 0xffff).toString(16) + ":" + (v4 & 0xffff).toString(16);
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return groups.reduce((result, part) => (result << 16n) | BigInt("0x" + part), 0n);
}

export function isPublicProviderAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const blocked = [
      ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
      ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
      ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
      ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]
    ];
    return !blocked.some(([network, prefix]) => ipv4InCidr(address, network, prefix));
  }
  if (family === 6) {
    const value = ipv6Number(address);
    if (value === null) return false;
    const globalUnicast = (value >> 125n) === 1n; // 2000::/3
    const documentation = (value >> 96n) === 0x20010db8n; // 2001:db8::/32
    return globalUnicast && !documentation;
  }
  return false;
}

async function resolvePublicProviderAddress(hostname) {
  const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(addresses) || addresses.length === 0 ||
      addresses.some((entry) => !isPublicProviderAddress(entry.address))) {
    throw new Error("Provider endpoint resolves to a private, reserved or otherwise non-public network address.");
  }
  // Pin the actual TLS connection to an address from this DNS answer. This
  // prevents a second DNS lookup (and DNS-rebinding between validation/connect).
  return addresses[0];
}

export async function requestProviderJson(endpoint, options = {}) {
  const url = endpoint instanceof URL ? endpoint : new URL(endpoint);
  const validated = validatePublicProviderUrl(url.toString());
  const resolved = await resolvePublicProviderAddress(validated.hostname);
  const timeoutMs = Number.isInteger(options.timeoutMs) ? Math.min(Math.max(options.timeoutMs, 1000), 60000) : 15000;
  const maxBytes = Number.isInteger(options.maxBytes) ? Math.min(Math.max(options.maxBytes, 1024), 4 * 1024 * 1024) : 1024 * 1024;
  return await new Promise((resolve, reject) => {
    const request = httpsRequest({
      protocol: "https:",
      hostname: validated.hostname,
      port: 443,
      servername: validated.hostname,
      path: validated.pathname + validated.search,
      method: options.method || "GET",
      headers: options.headers || { accept: "application/json" },
      lookup: (_hostname, _lookupOptions, callback) => callback(null, resolved.address, resolved.family)
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          request.destroy(new Error("Provider response exceeded the allowed size."));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        const status = response.statusCode || 502;
        if (status < 200 || status >= 300) {
          resolve({ ok: false, status, payload: null });
          return;
        }
        try {
          resolve({ ok: true, status, payload: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        } catch {
          reject(new Error("Provider returned invalid JSON."));
        }
      });
      response.on("error", reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("Provider request timed out.")));
    request.on("error", reject);
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });
}

export async function blobRead(pathname) {
  const result = await get(pathname, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const text = await new Response(result.stream).text();
  return JSON.parse(text);
}

export async function blobWrite(pathname, value, allowOverwrite = true) {
  return put(pathname, JSON.stringify(value), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite,
    contentType: "application/json; charset=utf-8",
    cacheControlMaxAge: 60
  });
}

export async function listPrivate(prefix, limit = 100) {
  const result = await list({ prefix, limit });
  return Array.isArray(result.blobs) ? result.blobs : [];
}

export async function getProviderRecord(providerId) {
  if (typeof providerId !== "string" || !/^[a-z0-9][a-z0-9_-]{7,80}$/.test(providerId)) {
    throw new Error("Invalid provider identifier.");
  }
  const record = await blobRead(PROVIDER_PREFIX + providerId + ".json");
  if (!record || record.status !== "active" || !verifyRecord(record)) {
    throw new Error("Provider connection was not found, disconnected or failed its integrity check.");
  }
  return record;
}

export async function getProvider(providerId) {
  const record = await getProviderRecord(providerId);
  return { ...record, apiKey: decryptSecret(record.encryptedApiKey) };
}

export function providerSummary(record) {
  return {
    id: record.id,
    providerType: record.providerType,
    label: record.label,
    baseUrl: record.baseUrl,
    defaultModel: record.defaultModel,
    keyHint: record.keyHint,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    status: record.status
  };
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const object = value;
    return "{" + Object.keys(object).sort().map(key => JSON.stringify(key) + ":" + canonicalJson(object[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function cognitionSigningSecret() {
  const value = process.env.WARRANTLINE_COGNITION_SIGNING_KEY;
  if (typeof value !== "string" || value.length < 40) {
    throw new Error("Hosted cognition record signing is not configured.");
  }
  return value;
}

export function hashMcpToken(token) {
  return createHash("sha256").update("warrantline-mcp-client-v1\\0").update(token).digest("hex");
}

export function signRecord(value) {
  const hash = createHash("sha256").update(canonicalJson(value)).digest("hex");
  const signature = createHmac("sha256", cognitionSigningSecret()).update("warrantline-record-v1:" + hash).digest("hex");
  return { ...value, hash, signature };
}

export function verifyRecord(value) {
  if (!value || typeof value !== "object" || typeof value.hash !== "string" || typeof value.signature !== "string") return false;
  const { hash, signature, ...unsigned } = value;
  const expectedHash = createHash("sha256").update(canonicalJson(unsigned)).digest("hex");
  const expectedSignature = createHmac("sha256", cognitionSigningSecret()).update("warrantline-record-v1:" + expectedHash).digest("hex");
  return constantTimeEqual(hash, expectedHash) && constantTimeEqual(signature, expectedSignature);
}

export function buildCognitiveEventLog(input) {
  const drafts = [
    {
      kind: "observation",
      summary: "A bounded goal and context were submitted to the " + input.channelLabel + " channel.",
      evidenceRefs: input.evidenceRefs,
      data: { channelId: input.channelId, inputFingerprint: input.inputFingerprint }
    },
    {
      kind: "memory_retrieval",
      summary: input.retrievedMemoryIds.length + " accepted workspace memories were retrieved as untrusted context.",
      evidenceRefs: input.retrievedMemoryIds,
      data: { retrievedCount: input.retrievedMemoryIds.length, retrieval: "deterministic_lexical" }
    },
    {
      kind: "action",
      summary: "An inference request was sent to the configured provider and model.",
      evidenceRefs: [],
      data: { providerType: input.providerType, modelId: input.modelId, operation: "chat_completion" }
    },
    {
      kind: "observation",
      summary: "The provider returned a structured model response.",
      evidenceRefs: input.evidenceRefs,
      data: { responseFingerprint: input.responseFingerprint }
    },
    {
      kind: "reflection",
      summary: input.evidenceAssessment || "The model did not provide an evidence assessment.",
      evidenceRefs: input.evidenceRefs,
      data: { confidence: input.confidence }
    },
    {
      kind: "memory_proposal",
      summary: input.suggestedMemoryCount + " memory suggestions were produced; none were saved automatically.",
      evidenceRefs: [],
      data: { suggestedCount: input.suggestedMemoryCount, acceptedAutomatically: false }
    },
    {
      kind: "outcome",
      summary: "The contribution was stored as an unaccepted proposal. No tools, repository changes, policy changes or authority mutations were executed.",
      evidenceRefs: input.evidenceRefs,
      data: { accepted: false, toolsExecuted: 0, repositoryWrites: 0 }
    }
  ];

  let previousHash = "";
  return drafts.map((draft, index) => {
    const unsigned = {
      schemaVersion: 1,
      eventId: randomUUID(),
      sessionId: input.sessionId,
      sequence: index + 1,
      occurredAt: new Date().toISOString(),
      agentId: input.providerType + "/" + input.modelId,
      kind: draft.kind,
      summary: draft.summary.slice(0, 2000),
      evidenceRefs: draft.evidenceRefs.slice(0, 20),
      data: draft.data,
      previousHash
    };
    const hash = createHash("sha256").update(canonicalJson(unsigned)).digest("hex");
    const event = { ...unsigned, hash };
    previousHash = hash;
    return event;
  });
}

export function verifyCognitiveEventLog(events) {
  if (!Array.isArray(events) || events.length === 0 || events.length > 32) return false;
  let previousHash = "";
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (!event || event.sequence !== index + 1 || event.previousHash !== previousHash) return false;
    const { hash, ...unsigned } = event;
    const expected = createHash("sha256").update(canonicalJson(unsigned)).digest("hex");
    if (typeof hash !== "string" || hash !== expected) return false;
    previousHash = hash;
  }
  return true;
}

export const PATHS = { PROVIDER_PREFIX, CHANNEL_PREFIX, CONTRIBUTION_PREFIX, MEMORY_PREFIX, MCP_CLIENT_PREFIX };
