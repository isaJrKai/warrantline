// MCP admission tests: default-deny, signed credential enrollment, scope restriction and revocation.
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { generateLedgerKey } from '../../src/io/ledger-signing.js';
import {
  approveMcpConnection,
  enrollMcpClient,
  identifyMcpClient,
  recordMcpClientSeen,
  revokeMcpConnection,
} from '../../src/commands/connections.js';
import { cliRunner, cliRunnerArgv } from '../helpers.js';

const CLI_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const CLIENT_INFO = { name: 'Torchpass Integration Test Client', version: '1.0.0' };
const PROTOCOL_VERSION = '2025-06-18';

interface McpResponse {
  jsonrpc: '2.0';
  id?: number | string | null;
  result?: {
    serverInfo?: { name: string; version: string };
    protocolVersion?: string;
    tools?: { name: string; description?: string; annotations?: { readOnlyHint?: boolean } }[];
    content?: { type: string; text: string }[];
    isError?: boolean;
    _meta?: Record<string, unknown>;
  };
  error?: { code: number; message: string };
}

const initializeRequest = (id = 1) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: CLIENT_INFO,
  },
});

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'torchpass-mcp-'));
  execSync('git init -b main', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.email test@torchpass.local', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.name "Torchpass Test"', { cwd: dir, stdio: 'pipe' });
  await writeFile(path.join(dir, 'README.md'), '# test\n');
  execSync('git add -A && git commit -m "init"', { cwd: dir, stdio: 'pipe' });
  return dir;
}

async function prepareApprovedClient(repoDir: string): Promise<{ env: NodeJS.ProcessEnv; configDir: string; identity: ReturnType<typeof identifyMcpClient> }> {
  const configDir = await mkdtemp(path.join(tmpdir(), 'torchpass-mcp-config-'));
  const oldConfig = process.env.TORCHPASS_CONFIG_DIR;
  process.env.TORCHPASS_CONFIG_DIR = configDir;
  try {
    await generateLedgerKey();
    const identity = identifyMcpClient(CLIENT_INFO, PROTOCOL_VERSION);
    await recordMcpClientSeen(repoDir, identity);
    const enrolled = await enrollMcpClient(repoDir, identity.connectionId, 'Integration test client enrollment');
    await approveMcpConnection(repoDir, identity.connectionId, 'Integration test read-only approval', 8);
    return {
      env: { TORCHPASS_CONFIG_DIR: configDir, TORCHPASS_CONNECTION_TOKEN: enrolled.token },
      configDir,
      identity,
    };
  } finally {
    if (oldConfig === undefined) delete process.env.TORCHPASS_CONFIG_DIR;
    else process.env.TORCHPASS_CONFIG_DIR = oldConfig;
  }
}

async function mcpExchange(repoDir: string, requests: object[], env: NodeJS.ProcessEnv = {}): Promise<McpResponse[]> {
  return new Promise((resolve, reject) => {
    const runnerArgv = cliRunnerArgv();
    const child = spawn(runnerArgv[0]!, [...runnerArgv.slice(1), 'mcp'], {
      cwd: repoDir,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', d => { stdout += d.toString(); });
    child.stderr?.on('data', d => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        reject(new Error(`MCP process exited ${String(code)}: ${stderr}`));
        return;
      }
      const lines = stdout.trim().split('\n').filter(l => l.length > 0);
      try { resolve(lines.map(l => JSON.parse(l) as McpResponse)); }
      catch (err) { reject(new Error(`invalid MCP JSON response: ${String(err)}\n${stdout}\n${stderr}`)); }
    });
    for (const r of requests) child.stdin?.write(JSON.stringify(r) + '\n');
    child.stdin?.end();
  });
}

describe('Torchpass MCP connection admission', () => {
  let repoDir: string;
  const extraDirs: string[] = [];

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    execSync(`${cliRunner()} init`, { cwd: repoDir, stdio: 'pipe' });
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
    await Promise.all(extraDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
  });

  it('initializes only with an explicit, well-formed MCP client identity', async () => {
    const [init] = await mcpExchange(repoDir, [initializeRequest()]);
    expect(init.id).toBe(1);
    expect(init.result?.serverInfo?.name).toBe('torchpass');
    const manifest = JSON.parse(await readFile(path.join(CLI_DIR, 'package.json'), 'utf8')) as { version: string };
    expect(init.result?.serverInfo?.version).toBe(manifest.version);
    expect(init.result?.protocolVersion).toBeTruthy();

    const invalid = await mcpExchange(repoDir, [{
      jsonrpc: '2.0', id: 2, method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, clientInfo: { name: 'missing version' } },
    }]);
    expect(invalid[0]?.error?.code).toBe(-32603);
  });

  it('rejects oversized JSON-RPC lines before parsing them', async () => {
    const oversized = {
      jsonrpc: '2.0',
      id: 99,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'Oversized Client', version: '1.0.0' },
        unused: 'x'.repeat(1024 * 1024 + 64),
      },
    };
    const responses = await mcpExchange(repoDir, [oversized]);
    expect(responses).toHaveLength(1);
    expect(responses[0]?.error?.code).toBe(-32700);
  });

  it('denies unknown clients by default, including direct tools/call requests', async () => {
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ]);
    const list = responses.find(r => r.id === 2);
    expect(list?.result?.tools).toEqual([]);
    expect(JSON.stringify(list?.result?._meta ?? {})).toContain('UNVERIFIED');
    const call = responses.find(r => r.id === 3);
    expect(call?.result?.isError).toBe(true);
    expect(call?.result?.content?.[0]?.text).toContain('blocked by Torchpass connection admission');
    const ledger = (await readFile(path.join(repoDir, 'project-memory/ledger.jsonl'), 'utf8'))
      .split('\n').filter(Boolean).map(line => JSON.parse(line) as { type?: string; method?: string; reason?: string });
    const denials = ledger.filter(event => event.type === 'connection_denied');
    expect(denials.some(event => event.method === 'tools/list')).toBe(true);
    expect(denials.some(event => event.method === 'tools/call')).toBe(true);
    expect(JSON.stringify(denials)).not.toContain('TORCHPASS_CONNECTION_TOKEN');
  });

  it('deduplicates denial audit by request class rather than caller-supplied tool name', async () => {
    const calls = Array.from({ length: 40 }, (_, index) => ({
      jsonrpc: '2.0',
      id: index + 2,
      method: 'tools/call',
      params: { name: 'attacker-chosen-tool-' + index, arguments: {} },
    }));
    await mcpExchange(repoDir, [initializeRequest(), ...calls], { TORCHPASS_CONNECTION_TOKEN: '' });
    const ledger = (await readFile(path.join(repoDir, 'project-memory/ledger.jsonl'), 'utf8'))
      .split('\n').filter(Boolean).map(line => JSON.parse(line) as { type?: string; tool_name?: string });
    const denials = ledger.filter(event => event.type === 'connection_denied' && event.tool_name !== undefined);
    expect(denials).toHaveLength(1);
    expect(denials[0]?.tool_name).toBe('attacker-chosen-tool-0');
  });

  it('exposes only the fixed read-only allowlist after signed credential enrollment and approval', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ], approved.env);
    const listed = responses.find(r => r.id === 2)?.result?.tools ?? [];
    const expected = [
      'list_tasks', 'get_task', 'status', 'stale', 'conflicts', 'doctor',
      'search_events', 'search_files', 'next_task', 'project_done', 'list_workers',
      'lease_list', 'gate', 'growth_summary',
    ];
    expect(listed.map(t => t.name).sort()).toEqual([...expected].sort());
    expect(listed.every(t => t.annotations?.readOnlyHint === true)).toBe(true);
    for (const name of ['get_packet', 'lease_take', 'lease_release', 'verify']) {
      expect(listed.some(t => t.name === name)).toBe(false);
    }
  });

  it('blocks mutation tools even when an enrolled client is approved', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lease_take', arguments: { task_id: 'T-0001' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_packet', arguments: { task_id: 'T-0001' } } },
    ], approved.env);
    for (const id of [2, 3]) {
      const result = responses.find(r => r.id === id)?.result;
      expect(result?.isError).toBe(true);
      expect(result?.content?.[0]?.text).toContain('fixed read-only allowlist');
    }
  });

  it('answers queued read-only calls before process exit', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_tasks', arguments: {} } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search_events', arguments: { limit: 5 } } },
    ], approved.env);
    expect(responses.length).toBe(4);
    const byId = new Map(responses.map(r => [r.id, r]));
    expect(byId.get(3)?.result?.content?.[0]?.text).toContain('No tasks');
    expect(byId.get(4)?.result?.content?.[0]?.text).toContain('No tasks found.');
    expect(byId.get(5)?.result?.content?.[0]?.text).toContain('total: 3');
  });

  it('serves read-only orchestrator and retrieval tools', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'next_task', arguments: {} } },
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'project_done', arguments: {} } },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'search_files', arguments: { query: 'test readme' } } },
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'list_workers', arguments: {} } },
    ], approved.env);
    const byId = new Map(responses.map(r => [r.id, r]));
    expect(byId.get(10)?.result?.content?.[0]?.text).toContain('No eligible task');
    expect(byId.get(11)?.result?.content?.[0]?.text).toContain('TORCHPASS: NOT DONE');
    expect(byId.get(12)?.result?.content?.[0]?.text).toContain('README.md');
    expect(byId.get(13)?.result?.content?.[0]?.text).toContain('No worker reputation');
  });

  it('revocation takes effect for an already configured client on its next session request', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const previousConfig = process.env.TORCHPASS_CONFIG_DIR;
    process.env.TORCHPASS_CONFIG_DIR = approved.configDir;
    try {
      await revokeMcpConnection(repoDir, approved.identity.connectionId, 'Integration test emergency revoke');
    } finally {
      if (previousConfig === undefined) delete process.env.TORCHPASS_CONFIG_DIR;
      else process.env.TORCHPASS_CONFIG_DIR = previousConfig;
    }
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ], approved.env);
    expect(responses.find(r => r.id === 2)?.result?.tools).toEqual([]);
    expect(responses.find(r => r.id === 3)?.result?.isError).toBe(true);
  });

  it('rejects path traversal and out-of-range MCP tool arguments', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'get_task', arguments: { task_id: '../../README' } } },
      { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'search_files', arguments: { query: 'test', top: 10000 } } },
      { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'list_tasks', arguments: { unexpected: true } } },
    ], approved.env);
    for (const id of [20, 21, 22]) {
      expect(responses.find(r => r.id === id)?.result?.isError).toBe(true);
    }
    expect(responses.find(r => r.id === 20)?.result?.content?.[0]?.text).toContain('invalid format');
    expect(responses.find(r => r.id === 21)?.result?.content?.[0]?.text).toContain('exceeds its maximum');
    expect(responses.find(r => r.id === 22)?.result?.content?.[0]?.text).toContain('unknown argument');
  });

  it('keeps the status MCP tool read-only', async () => {
    const approved = await prepareApprovedClient(repoDir);
    extraDirs.push(approved.configDir);
    const statePath = path.join(repoDir, 'project-memory/STATE.md');
    const sentinel = ['# Operator-owned state', '', '<!-- baton:generated -->', 'old generated section', '<!-- /baton:generated -->', ''].join(String.fromCharCode(10));
    await writeFile(statePath, sentinel, 'utf8');
    const responses = await mcpExchange(repoDir, [
      initializeRequest(),
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ], approved.env);
    expect(responses.find(r => r.id === 30)?.result?.isError).not.toBe(true);
    expect(await readFile(statePath, 'utf8')).toBe(sentinel);
  });

  it('returns -32601 for unknown methods and -32700 for malformed JSON', async () => {
    const runnerArgv = cliRunnerArgv();
    const child = spawn(runnerArgv[0]!, [...runnerArgv.slice(1), 'mcp'], {
      cwd: repoDir, env: process.env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout?.on('data', d => { stdout += d.toString(); });
    child.stdin?.write(JSON.stringify(initializeRequest()) + '\n');
    child.stdin?.write('this is not json\n');
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'no/such/method' }) + '\n');
    child.stdin?.end();
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new Error(`MCP process exit ${code}`)));
    });

    const responses = stdout.trim().split('\n').filter(l => l.length > 0).map(l => JSON.parse(l) as McpResponse);
    expect(responses.find(r => r.id === null)?.error?.code).toBe(-32700);
    expect(responses.find(r => r.id === 9)?.error?.code).toBe(-32601);
  });
});
