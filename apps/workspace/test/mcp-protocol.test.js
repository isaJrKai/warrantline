import test from "node:test";
import assert from "node:assert/strict";
import { inspectMcpRequestProtocol, SUPPORTED_PROTOCOLS } from "../api/mcp.js";

const modernMeta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "Protocol test", version: "1.0.0" }
};

function modernRequest(method, params = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method,
    params: { ...params, _meta: { ...modernMeta } }
  };
}

function modernHeaders(method, name) {
  return {
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    ...(name ? { "mcp-name": name } : {})
  };
}

test("advertises the current stateless MCP protocol and supported legacy revisions", () => {
  assert.deepEqual(SUPPORTED_PROTOCOLS, [
    "2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"
  ]);
});

test("accepts a correctly routed modern server discovery request", () => {
  const message = modernRequest("server/discover");
  const result = inspectMcpRequestProtocol({ headers: modernHeaders("server/discover") }, message);
  assert.deepEqual(result, { ok: true, modern: true, protocolVersion: "2026-07-28" });
});

test("rejects modern protocol header and body version mismatches", () => {
  const message = modernRequest("server/discover");
  const result = inspectMcpRequestProtocol({ headers: { "mcp-protocol-version": "2025-11-25", "mcp-method": "server/discover" } }, message);
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.response.error.code, -32020);
});

test("rejects a modern request without client capability metadata", () => {
  const message = modernRequest("server/discover");
  delete message.params._meta["io.modelcontextprotocol/clientCapabilities"];
  const result = inspectMcpRequestProtocol({ headers: modernHeaders("server/discover") }, message);
  assert.equal(result.ok, false);
  assert.equal(result.response.error.code, -32602);
});

test("requires the modern method routing header to match the JSON-RPC method", () => {
  const message = modernRequest("server/discover");
  const result = inspectMcpRequestProtocol({ headers: { ...modernHeaders("server/discover"), "mcp-method": "tools/list" } }, message);
  assert.equal(result.ok, false);
  assert.equal(result.response.error.code, -32020);
});

test("requires the modern tool name routing header to match params.name", () => {
  const message = modernRequest("tools/call", { name: "workspace_status", arguments: {} });
  const result = inspectMcpRequestProtocol({ headers: modernHeaders("tools/call", "list_contributions") }, message);
  assert.equal(result.ok, false);
  assert.equal(result.response.error.code, -32020);
});

test("accepts a matching modern tool call and does not treat clientInfo as identity authority", () => {
  const message = modernRequest("tools/call", { name: "workspace_status", arguments: {} });
  message.params._meta["io.modelcontextprotocol/clientInfo"] = { name: "Untrusted peer label", version: "0" };
  const result = inspectMcpRequestProtocol({ headers: modernHeaders("tools/call", "workspace_status") }, message);
  assert.equal(result.ok, true);
  assert.equal(result.modern, true);
});

test("rejects initialize on the stateless modern protocol", () => {
  const message = modernRequest("initialize", { protocolVersion: "2025-11-25" });
  const result = inspectMcpRequestProtocol({ headers: modernHeaders("initialize") }, message);
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.equal(result.response.error.code, -32601);
});

test("accepts the 2025-11-25 legacy initialize handshake", () => {
  const message = { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-11-25" } };
  const result = inspectMcpRequestProtocol({ headers: { "mcp-protocol-version": "2025-11-25" } }, message);
  assert.deepEqual(result, { ok: true, modern: false, protocolVersion: "2025-11-25" });
});

test("accepts headerless 2025-03-26 legacy requests for pre-header clients", () => {
  const message = { jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2025-03-26" } };
  const result = inspectMcpRequestProtocol({ headers: {} }, message);
  assert.deepEqual(result, { ok: true, modern: false, protocolVersion: "2025-03-26" });
});

test("accepts 2025-06-18 and rejects unsupported legacy versions with an advertised list", () => {
  const legacy = { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} };
  const accepted = inspectMcpRequestProtocol({ headers: { "mcp-protocol-version": "2025-06-18" } }, legacy);
  assert.deepEqual(accepted, { ok: true, modern: false, protocolVersion: "2025-06-18" });
  const rejected = inspectMcpRequestProtocol({ headers: { "mcp-protocol-version": "2024-11-05" } }, legacy);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.response.error.code, -32022);
  assert.deepEqual(rejected.response.error.data.supportedVersions, SUPPORTED_PROTOCOLS);
});

test("requires legacy initialize header and body versions to agree", () => {
  const message = { jsonrpc: "2.0", id: 5, method: "initialize", params: { protocolVersion: "2025-11-25" } };
  const result = inspectMcpRequestProtocol({ headers: { "mcp-protocol-version": "2025-06-18" } }, message);
  assert.equal(result.ok, false);
  assert.equal(result.response.error.code, -32020);
});

test("requires modern body version metadata when the current HTTP header is used", () => {
  const message = { jsonrpc: "2.0", id: 6, method: "server/discover", params: {} };
  const result = inspectMcpRequestProtocol({ headers: modernHeaders("server/discover") }, message);
  assert.equal(result.ok, false);
  assert.equal(result.response.error.code, -32020);
});
