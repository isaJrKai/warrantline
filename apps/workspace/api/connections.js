import { randomUUID } from "node:crypto";
import {
  COGNITIVE_CHANNELS,
  PATHS,
  blobRead,
  blobWrite,
  decryptSecret,
  encryptSecret,
  getProvider,
  getProviderRecord,
  json,
  listPrivate,
  methodNotAllowed,
  providerSummary,
  readBody,
  requireSameOrigin,
  requireSession,
  signRecord,
  verifyRecord,
  validateProviderInput
} from "./_lib/intelligence.js";

const providerPath = (id) => PATHS.PROVIDER_PREFIX + id + ".json";
const channelPath = (id) => PATHS.CHANNEL_PREFIX + id + ".json";

async function readProviderSummaries() {
  const blobs = await listPrivate(PATHS.PROVIDER_PREFIX, 100);
  const records = [];
  for (const item of blobs) {
    if (!item.pathname.endsWith(".json")) continue;
    try {
      const record = await blobRead(item.pathname);
      if (record && record.status === "active" && verifyRecord(record)) records.push(providerSummary(record));
    } catch {
      // A corrupt record is omitted from the UI; it is not silently repaired.
    }
  }
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function readChannelAssignments() {
  const result = {};
  for (const channel of COGNITIVE_CHANNELS) {
    const record = await blobRead(channelPath(channel.id));
    if (record && record.status === "active" && verifyRecord(record)) result[channel.id] = record;
  }
  return result;
}

export default async function handler(req, res) {
  if (!requireSession(req, res)) return;

  if (req.method === "GET") {
    try {
      const [providers, assignments] = await Promise.all([readProviderSummaries(), readChannelAssignments()]);
      return json(res, 200, { providers, channels: COGNITIVE_CHANNELS, assignments });
    } catch {
      return json(res, 503, { error: "Private connection storage is unavailable." });
    }
  }

  if (req.method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);
  if (!requireSameOrigin(req)) return json(res, 403, { error: "Same-origin request required." });

  try {
    const body = readBody(req);
    if (body.action === "save-provider") {
      const normalized = validateProviderInput(body);
      const existingId = typeof body.providerId === "string" ? body.providerId : "";
      let existing = null;
      if (existingId) {
        existing = await getProvider(existingId);
        if (existing.providerType !== normalized.providerType) throw new Error("A saved connection cannot change provider type.");
      }
      const suppliedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      if (!suppliedKey && !existing) throw new Error("An API key is required for a new provider connection.");
      const apiKey = suppliedKey || existing.apiKey;
      const id = existingId || (normalized.providerType + "-" + randomUUID());
      if (!/^[a-z0-9][a-z0-9_-]{7,80}$/.test(id)) throw new Error("Invalid provider identifier.");
      const record = signRecord({
        schemaVersion: 1,
        id,
        providerType: normalized.providerType,
        label: normalized.label,
        baseUrl: normalized.baseUrl,
        defaultModel: normalized.defaultModel,
        encryptedApiKey: suppliedKey ? encryptSecret(apiKey) : existing.encryptedApiKey,
        keyHint: "••••" + apiKey.slice(-4),
        status: "active",
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      await blobWrite(providerPath(id), record, true);
      return json(res, 200, { provider: providerSummary(record) });
    }

    if (body.action === "disconnect-provider") {
      const provider = await getProviderRecord(String(body.providerId || ""));
      const { hash: priorHash, signature: priorSignature, ...providerData } = provider;
      void priorHash;
      void priorSignature;
      const disconnected = signRecord({
        ...providerData,
        status: "disconnected",
        encryptedApiKey: "",
        keyHint: "",
        updatedAt: new Date().toISOString()
      });
      await blobWrite(providerPath(provider.id), disconnected, true);
      for (const channel of COGNITIVE_CHANNELS) {
        const assignment = await blobRead(channelPath(channel.id));
        if (assignment?.providerId === provider.id && verifyRecord(assignment)) {
          await blobWrite(channelPath(channel.id), signRecord({ schemaVersion: 1, channelId: channel.id, status: "disconnected", updatedAt: new Date().toISOString() }), true);
        }
      }
      return json(res, 200, { disconnected: true, providerId: provider.id });
    }

    if (body.action === "assign-channel") {
      const channelId = String(body.channelId || "");
      const channel = COGNITIVE_CHANNELS.find((item) => item.id === channelId);
      if (!channel) throw new Error("Unknown cognitive channel.");
      const providerId = String(body.providerId || "");
      const model = String(body.model || "").trim().slice(0, 200);
      if (!providerId || !model) throw new Error("Choose a provider connection and model.");
      await getProvider(providerId);
      await blobWrite(channelPath(channelId), signRecord({
        schemaVersion: 1,
        channelId,
        providerId,
        model,
        status: "active",
        updatedAt: new Date().toISOString()
      }), true);
      return json(res, 200, { assigned: true, channelId, providerId, model });
    }

    if (body.action === "clear-channel") {
      const channelId = String(body.channelId || "");
      if (!COGNITIVE_CHANNELS.some((item) => item.id === channelId)) throw new Error("Unknown cognitive channel.");
      await blobWrite(channelPath(channelId), signRecord({ schemaVersion: 1, channelId, status: "disconnected", updatedAt: new Date().toISOString() }), true);
      return json(res, 200, { assigned: false, channelId });
    }

    return json(res, 400, { error: "Unknown connection action." });
  } catch (error) {
    const message = typeof error?.message === "string" ? error.message : "The connection change could not be saved.";
    return json(res, 400, { error: message.slice(0, 300) });
  }
}
