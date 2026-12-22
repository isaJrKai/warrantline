import test from "node:test";
import assert from "node:assert/strict";
import {
  COGNITIVE_CHANNELS,
  buildCognitiveEventLog,
  verifyCognitiveEventLog,
  containsLikelySecret,
  encryptSecret,
  decryptSecret,
  issueSessionCookie,
  hasWorkspaceSession,
  validatePublicProviderUrl,
  validateProviderInput,
  isPublicProviderAddress,
  hashMcpToken,
  signRecord,
  verifyRecord,
  workspaceStoragePaths
} from "../api/_lib/intelligence.js";

process.env.WARRANTLINE_CONSOLE_TOKEN = "workspace-test-operator-token-0123456789";
process.env.WARRANTLINE_CONNECTIONS_ENCRYPTION_KEY = "unit-test-encryption-key-0123456789-abcdefghijklmnopqrstuvwxyz";
process.env.WARRANTLINE_COGNITION_SIGNING_KEY = "unit-test-cognition-signing-key-0123456789-abcdefghijklmnopqrstuvwxyz";

test("production, preview and development use isolated durable storage namespaces", () => {
  const production = workspaceStoragePaths("production");
  const preview = workspaceStoragePaths("preview");
  const development = workspaceStoragePaths("development");

  assert.equal(production.PROVIDER_PREFIX, "warrantline/providers/");
  assert.equal(preview.PROVIDER_PREFIX, "warrantline/preview/providers/");
  assert.equal(development.PROVIDER_PREFIX, "warrantline/development/providers/");
  assert.notEqual(preview.MEMORY_PREFIX, production.MEMORY_PREFIX);
  assert.notEqual(development.CONTRIBUTION_PREFIX, production.CONTRIBUTION_PREFIX);
});

test("cognitive event records form a verifiable per-run hash chain", () => {
  const events = buildCognitiveEventLog({
    sessionId: "123e4567-e89b-42d3-a456-426614174000",
    channelId: "research",
    channelLabel: "Research",
    providerType: "nvidia",
    modelId: "open-model",
    inputFingerprint: "a".repeat(64),
    responseFingerprint: "b".repeat(64),
    evidenceRefs: ["document:brief.md"],
    retrievedMemoryIds: ["memory-1"],
    evidenceAssessment: "Two source references were supplied.",
    confidence: 0.8,
    suggestedMemoryCount: 1
  });

  assert.equal(events.length, 7);
  assert.equal(events[0].previousHash, "");
  assert.equal(events[1].previousHash, events[0].hash);
  assert.equal(events[6].previousHash, events[5].hash);
  assert.equal(verifyCognitiveEventLog(events), true);
  const tampered = events.map((event) => ({ ...event }));
  tampered[2].summary = "A changed action.";
  assert.equal(verifyCognitiveEventLog(tampered), false);
});

test("model contribution input rejects common credential formats", () => {
  assert.equal(containsLikelySecret("Analyse this design proposal."), false);
  assert.equal(containsLikelySecret("OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz0123456789"), true);
  assert.equal(containsLikelySecret("NVIDIA_API_KEY=nvapi-abcdefghijklmnopqrstuvwxyz0123456789"), true);
  assert.equal(containsLikelySecret("HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz0123456789"), true);
  assert.equal(containsLikelySecret("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepayload123456"), true);
  assert.equal(containsLikelySecret("Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345"), true);
  assert.equal(containsLikelySecret("postgresql://alice:supersecretpassword@db.example.com/app"), true);
  assert.equal(containsLikelySecret("-----BEGIN PRIVATE KEY-----"), true);
});

test("provider API credentials round-trip through authenticated encryption", () => {
  const secret = "nvidia-test-api-key-0123456789";
  const encrypted = encryptSecret(secret);
  assert.notEqual(encrypted, secret);
  assert.equal(decryptSecret(encrypted), secret);
  assert.throws(() => decryptSecret(encrypted.slice(0, -2) + "xx"));
});

test("provider endpoint validation rejects plaintext, local and IP-literal endpoints", () => {
  assert.equal(validatePublicProviderUrl("https://integrate.api.nvidia.com/v1").hostname, "integrate.api.nvidia.com");
  assert.throws(() => validatePublicProviderUrl("http://example.com/v1"));
  assert.throws(() => validatePublicProviderUrl("https://localhost/v1"));
  assert.throws(() => validatePublicProviderUrl("https://127.0.0.1/v1"));
  assert.throws(() => validatePublicProviderUrl("https://169.254.169.254/latest"));
  assert.throws(() => validatePublicProviderUrl("https://example.com:8443/v1"));
});

test("provider DNS address screening rejects private, reserved and non-global ranges", () => {
  for (const address of [
    "10.0.0.8", "127.0.0.1", "169.254.169.254", "172.16.0.1",
    "192.168.1.1", "100.64.0.1", "198.18.0.1", "224.0.0.1",
    "::1", "::", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1"
  ]) {
    assert.equal(isPublicProviderAddress(address), false, address + " must be blocked");
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isPublicProviderAddress(address), true, address + " should be public");
  }
});

test("NVIDIA is the default provider and generic compatible endpoints stay available", () => {
  const nvidia = validateProviderInput({ providerType: "nvidia", model: "meta/llama-model" });
  assert.equal(nvidia.baseUrl, "https://integrate.api.nvidia.com/v1");
  const compatible = validateProviderInput({
    providerType: "compatible",
    baseUrl: "https://models.example.com/v1",
    model: "open-model"
  });
  assert.equal(compatible.baseUrl, "https://models.example.com/v1");
  assert.equal(COGNITIVE_CHANNELS.length, 6);
  assert.throws(() => validateProviderInput({ providerType: "unknown", model: "x" }));
});

test("operator session cookies are signed, scoped and tamper-evident", () => {
  const cookie = issueSessionCookie(process.env.WARRANTLINE_CONSOLE_TOKEN);
  const value = cookie.split(";")[0].split("=").slice(1).join("=");
  assert.equal(hasWorkspaceSession({ headers: { cookie: "warrantline_session=" + value } }), true);
  assert.equal(hasWorkspaceSession({ headers: { cookie: "warrantline_session=" + value + "x" } }), false);
});

test("remote MCP token hashing is deterministic and one-way scoped", () => {
  const token = "wlmcp_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
  const digest = hashMcpToken(token);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(hashMcpToken(token), digest);
  assert.notEqual(digest, token);
  assert.notEqual(hashMcpToken(token + "x"), digest);
});

test("contribution and memory records carry a verifiable application signature", () => {
  const record = signRecord({ id: "record-1", kind: "model_contribution", summary: "A bounded proposal." });
  assert.equal(verifyRecord(record), true);
  assert.equal(verifyRecord({ ...record, summary: "Tampered." }), false);

  const priorOperatorSecret = process.env.WARRANTLINE_CONSOLE_TOKEN;
  process.env.WARRANTLINE_CONSOLE_TOKEN = "rotated-operator-token-0123456789";
  assert.equal(verifyRecord(record), true, "record verification must not depend on operator session rotation");
  process.env.WARRANTLINE_CONSOLE_TOKEN = priorOperatorSecret;
});
