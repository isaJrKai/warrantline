// Stage 5 (Reach): MCP server tests.
// Protocol: initialize → tools/list → tools/call over stdio newline-delimited JSON-RPC.
// Also verifies unknown methods return -32601 and in-flight calls complete before exit.
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { generateLedgerKey } from '../../src/io/ledger-signing.js';
import {
  approveMcpConnection,
  enrollMcpClient,
  identifyMcpClient,
  readMcpClientCredential,
  recordMcpClientSeen,
} from '../../src/commands/connections.js';
import { cliRunner, cliRunnerArgv, runTorchpass } from '../helpers.js';
const previousConfig = process.env.WRRNTLINE_CONFIG_DIR;
let configDir = '';
let launcherCredential: string | undefined;
let launcherCommand: string | undefined;
const CLI_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

interface McpResponse {
  jsonrpc: '2.0';
  id?: number | string | null;
  result?: { serverInfo?: { name: string; version: string }; protocolVersion?: string; tools?: { name: string; description?: string; annotations?: { readOnlyHint?: boolean } }[]; content?: { type: string; text: string }[]; isError?: boolean };
  error?: { code: number; message: string };
}

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'wrrntline-mcp-'));
  execSync('git init -b main', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.email test@wrrntline.local', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.name "Warrantline Test"', { cwd: dir, stdio: 'pipe' });
  await writeFile(path.join(dir, 'README.md'), '# test\n');
  execSync('git add -A && git commit -m "init"', { cwd: dir, stdio: 'pipe' });
  return dir;
}

async function mcpExchange(repoDir: string, requests: object[], secretToCheck?: string): Promise<McpResponse[]> {
  return new Promise((resolve, reject) => {
    const runnerArgv = cliRunnerArgv();
    const child = launcherCommand
      ? spawn(launcherCommand, [], { cwd: repoDir, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 })
      : spawn(runnerArgv[0]!, [...runnerArgv.slice(1), 'mcp'], {
          cwd: repoDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 60000,
          env: launcherCredential
            ? { ...process.env, WRRNTLINE_MCP_TOKEN: launcherCredential }
            : { ...process.env },
        });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', d => { stdout += d.toString(); });
    child.stderr?.on('data', d => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', () => {
      if (secretToCheck) {
        expect(stdout).not.toContain(secretToCheck);
        expect(stderr).not.toContain(secretToCheck);
      }
      const lines = stdout.trim().split('\n').filter(l => l.length > 0);
      for (const line of lines) {
        expect(Buffer.byteLength(line, 'utf8') + 1).toBeLessThanOrEqual(256 * 1024);
      }
      resolve(lines.map(l => JSON.parse(l) as McpResponse));
    });
    child.stdin?.end(requests.map(r => JSON.stringify(r)).join('\n') + '\n');
  });
}

async function approvedClientInitialize(repoDir: string): Promise<object> {
  const clientInfo = { name: 'Warrantline Integration Client', version: '1.0.0' };
  const identity = identifyMcpClient(clientInfo, '2025-06-18');
  await recordMcpClientSeen(repoDir, identity);
  const runnerArgv = cliRunnerArgv();
  let cliEntrypoint = runnerArgv[0] === 'node' && runnerArgv[1] ? runnerArgv[1] : undefined;
  if (!cliEntrypoint && process.platform !== 'win32') {
    // Source-mode CI runs through tsx. Give the production launcher an installed
    // Node entrypoint which delegates to that exact source CLI for this test.
    const tsxEntrypoint = path.join(CLI_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const sourceCli = path.join(CLI_DIR, 'src', 'cli.ts');
    const bridgeEntrypoint = path.join(configDir, 'mcp-test-cli.cjs');
    const bridge = [
      "const { spawnSync } = require('node:child_process');",
      `const result = spawnSync(process.execPath, [${JSON.stringify(tsxEntrypoint)}, ${JSON.stringify(sourceCli)}, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });`,
      'process.exit(result.status ?? 1);',
      '',
    ].join(String.fromCharCode(10));
    await writeFile(bridgeEntrypoint, bridge, { encoding: 'utf8', mode: 0o600 });
    cliEntrypoint = bridgeEntrypoint;
  }
  const enrollment = await enrollMcpClient(
    repoDir,
    identity.connectionId,
    'Integration test client enrollment',
    { ...(cliEntrypoint ? { cliEntrypoint } : {}), requireLauncher: process.platform !== 'win32' },
  );
  launcherCommand = enrollment.launcherPath;
  await approveMcpConnection(repoDir, identity.connectionId, 'Integration test read-only approval', 1);
  launcherCredential = await readMcpClientCredential(repoDir, identity);
  if (!launcherCredential) throw new Error('test MCP launcher credential was not enrolled');
  if (launcherCommand) {
    const launcherText = await readFile(launcherCommand, 'utf8');
    expect(launcherText).not.toContain(launcherCredential);
    expect(launcherText).toContain('WRRNTLINE_MCP_TOKEN');
    expect(path.relative(repoDir, launcherCommand).startsWith('..')).toBe(true);
    const launcherInfo = await lstat(launcherCommand);
    expect(launcherInfo.isFile()).toBe(true);
    expect(launcherInfo.isSymbolicLink()).toBe(false);
    expect(launcherInfo.mode & 0o077).toBe(0);
  }
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', clientInfo },
  };
}

describe('Stage 5: wrrntline mcp (stdio JSON-RPC)', () => {
  let repoDir: string;

  beforeEach(async () => {
    launcherCredential = undefined;
    launcherCommand = undefined;
    repoDir = await makeTempRepo();
    configDir = await mkdtemp(path.join(tmpdir(), 'wrrntline-mcp-config-'));
    process.env.WRRNTLINE_CONFIG_DIR = configDir;
    await generateLedgerKey();
    execSync(`${cliRunner()} init`, { cwd: repoDir, stdio: 'pipe' });
  });

  afterEach(async () => {
    launcherCredential = undefined;
    launcherCommand = undefined;
    if (previousConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
    else process.env.WRRNTLINE_CONFIG_DIR = previousConfig;
    await Promise.all([
      rm(repoDir, { recursive: true, force: true }),
      rm(configDir, { recursive: true, force: true }),
    ]);
  });

  it('initializes with server info and protocol version', async () => {
    const initialize = await approvedClientInitialize(repoDir);
    const [init] = await mcpExchange(repoDir, [initialize]);
    expect(init.id).toBe(1);
    expect(init.result?.serverInfo?.name).toBe('wrrntline');
    const manifest = JSON.parse(await readFile(path.join(CLI_DIR, 'package.json'), 'utf8')) as { version: string };
    expect(init.result?.serverInfo?.version).toBe(manifest.version);
    expect(init.result?.protocolVersion).toBeTruthy();
  });

  it.skipIf(process.platform === 'win32')('advertises only the explicit read-only tool allowlist', async () => {
    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ]);
    const tools = responses.find(response => response.id === 2);
    const listed = tools?.result?.tools ?? [];
    const names = listed.map(t => t.name);
    const expectedReadOnly = [
      'list_tasks', 'get_task', 'status', 'stale', 'conflicts', 'doctor',
      'search_events', 'search_files', 'next_task', 'project_done', 'list_workers',
      'lease_list', 'gate', 'growth_summary', 'cognition_status', 'cognition_history', 'cognition_recall',
    ];
    expect(names.sort()).toEqual([...expectedReadOnly].sort());
    expect(listed.every(t => t.annotations?.readOnlyHint === true)).toBe(true);
    for (const name of ['get_packet', 'lease_take', 'lease_release', 'verify']) {
      expect(names).not.toContain(name);
    }
  });

  it.skipIf(process.platform === 'win32')('exposes cognitive status, history and recall through read-only MCP tools', async () => {
    const remember = runTorchpass([
      'cognition', 'remember', 'The Mother keeps durable episodic memories',
      '--session', 'mcp-session-001',
      '--evidence', 'test-evidence-001',
    ], repoDir);
    expect(remember.code, remember.stderr).toBe(0);

    const trace = runTorchpass([
      'cognition', 'trace', 'decision', 'Keep governance authority separate from cognition',
      '--session', 'mcp-session-001',
      '--evidence', 'architecture-decision-001',
    ], repoDir);
    expect(trace.code, trace.stderr).toBe(0);

    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name: 'cognition_status', arguments: {} } },
      { jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'cognition_history', arguments: { session_id: 'mcp-session-001' } } },
      { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'cognition_recall', arguments: { query: 'durable episodic memories' } } },
    ]);
    const byId = new Map(responses.map(response => [response.id, response]));
    expect(byId.get(40)?.result?.content?.[0]?.text).toContain('events: 2');
    expect(byId.get(40)?.result?.content?.[0]?.text).toContain('memories: 1 active / 1 total');
    expect(byId.get(41)?.result?.content?.[0]?.text).toContain('Keep governance authority separate from cognition');
    expect(byId.get(42)?.result?.content?.[0]?.text).toContain('The Mother keeps durable episodic memories');
    for (const response of responses) {
      expect(response.result?.isError).not.toBe(true);
    }
  });

  it.skipIf(process.platform === 'win32')('doctor reports cognitive hash-chain corruption as an integrity error', async () => {
    const remember = runTorchpass([
      'cognition', 'remember', 'Original cognitive memory',
      '--session', 'mcp-session-corruption',
    ], repoDir);
    expect(remember.code, remember.stderr).toBe(0);

    const logPath = path.join(repoDir, 'project-memory', 'cognition', 'events.jsonl');
    const original = await readFile(logPath, 'utf8');
    await writeFile(logPath, original.replace('Original cognitive memory', 'Tampered cognitive memory'), 'utf8');

    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 43, method: 'tools/call', params: { name: 'doctor', arguments: {} } },
    ]);
    const response = responses.find(item => item.id === 43);
    expect(response.result?.content?.[0]?.text).toContain('E_COGNITION_INTEGRITY');
    expect(response.result?.content?.[0]?.text).toContain('hash mismatch');
  });
  it.skipIf(process.platform === 'win32')('rejects direct calls to former state-changing MCP tools', async () => {
    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'get_packet', arguments: { task_id: 'T-0001' } } },
      { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'lease_take', arguments: { task_id: 'T-0001', worker: 'model' } } },
      { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'lease_release', arguments: { task_id: 'T-0001', reason: 'model request' } } },
    ]);
    expect(responses).toHaveLength(4);
    for (const id of [20, 21, 22]) {
      const response = responses.find(item => item.id === id);
      expect(response?.result?.isError).toBe(true);
      expect(response?.result?.content?.[0]?.text).toContain('fixed read-only allowlist');
    }
  });

  it.skipIf(process.platform === 'win32')('does not rewrite STATE.md during MCP status inspection', async () => {
    const statePath = path.join(repoDir, 'project-memory', 'STATE.md');
    const original = '<!-- baton:generated -->\noperator-owned snapshot marker\n<!-- /baton:generated -->\n';
    await writeFile(statePath, original);

    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ]);
    const response = responses.find(item => item.id === 30);
    expect(response?.result?.isError).not.toBe(true);
    expect(response?.result?.content?.[0]?.text).toContain('No tasks');
    expect(await readFile(statePath, 'utf8')).toBe(original);
  });

  it.skipIf(process.platform === 'win32')('answers async tool calls before exit and reports empty state', async () => {
    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_tasks', arguments: {} } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search_events', arguments: { limit: 5 } } },
    ]);
    expect(responses.length).toBe(4);
    const byId = new Map(responses.map(r => [r.id, r]));
    const status = byId.get(3);
    expect(status?.result?.content?.[0]?.text).toContain('No tasks');
    const tasks = byId.get(4);
    expect(tasks?.result?.content?.[0]?.text).toContain('No tasks found.');
    const search = byId.get(5);
    // The only ledger events in this otherwise empty repository are the three
    // signed MCP admission records created for this test client.
    expect(search?.result?.content?.[0]?.text).toContain('total: 3');
    expect(search?.result?.content?.[0]?.text).toContain('connection_seen');
    expect(search?.result?.content?.[0]?.text).toContain('connection_credential_set');
    expect(search?.result?.content?.[0]?.text).toContain('connection_approved');
  });

  it.skipIf(process.platform === 'win32')('v1.3 tools: next_task, project_done, search_files, list_workers respond', async () => {
    const initialize = await approvedClientInitialize(repoDir);
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'next_task', arguments: {} } },
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'project_done', arguments: {} } },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'search_files', arguments: { query: 'test readme' } } },
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'list_workers', arguments: {} } },
    ]);
    expect(responses.length).toBe(5);
    const byId = new Map(responses.map(r => [r.id, r]));
    const nextTask = byId.get(10);
    expect(nextTask?.result?.content?.[0]?.text).toContain('No eligible task');
    const projDone = byId.get(11);
    expect(projDone?.result?.content?.[0]?.text).toContain('WARRANTLINE: NOT DONE');
    const fileSearch = byId.get(12);
    expect(fileSearch?.result?.content?.[0]?.text).toContain('README.md');
    const workerList = byId.get(13);
    expect(workerList?.result?.content?.[0]?.text).toContain('No worker reputation');
  });

  it('denies tools/list and tools/call until an operator-approved client credential is present', async () => {
    const clientInfo = { name: 'Unapproved Integration Client', version: '1.0.0' };
    const responses = await mcpExchange(repoDir, [
      { jsonrpc: '2.0', id: 40, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo } },
      { jsonrpc: '2.0', id: 41, method: 'tools/list' },
      { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ]);
    expect(responses.find(response => response.id === 41)?.result?.tools).toEqual([]);
    expect(responses.find(response => response.id === 42)?.result?.isError).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('does not let peer-asserted clientInfo select a different enrolled client credential', async () => {
    const initialize = await approvedClientInitialize(repoDir);
    const otherInfo = { name: 'Second Approved MCP Client', version: '1.0.0' };
    const otherIdentity = identifyMcpClient(otherInfo, '2025-06-18');
    await recordMcpClientSeen(repoDir, otherIdentity);
    const runnerArgv = cliRunnerArgv();
    const launcherSetup = runnerArgv[0] === 'node' && runnerArgv[1]
      ? { cliEntrypoint: runnerArgv[1] }
      : {};
    await enrollMcpClient(repoDir, otherIdentity.connectionId, 'Second independent integration client', launcherSetup);
    await approveMcpConnection(repoDir, otherIdentity.connectionId, 'Second client read-only approval', 1);
    const request = initialize as {
      jsonrpc: '2.0';
      id: number;
      method: string;
      params: { protocolVersion: string; clientInfo: { name: string; version: string } };
    };
    const responses = await mcpExchange(repoDir, [
      { ...request, params: { ...request.params, clientInfo: otherInfo } },
      { jsonrpc: '2.0', id: 71, method: 'tools/list' },
    ]);
    expect(responses.find(response => response.id === 71)?.result?.tools).toEqual([]);
  });

  it('refuses non-interactive operator authority changes without ledger mutation', async () => {
    const identity = identifyMcpClient({ name: 'Operator Gate Test Client', version: '1.0.0' }, '2025-06-18');
    await recordMcpClientSeen(repoDir, identity);
    await enrollMcpClient(repoDir, identity.connectionId, 'Enroll operator gate integration test client');
    const ledgerPath = path.join(repoDir, 'project-memory/ledger.jsonl');
    const before = await readFile(ledgerPath, 'utf8');
    let stderr = '';
    try {
      execSync(`${cliRunner()} connections approve ${identity.connectionId} --reason "Noninteractive approval test"`, {
        cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      stderr = (error as { stderr?: string | Buffer }).stderr?.toString() ?? '';
    }
    expect(stderr).toContain(process.platform === 'win32'
      ? 'operator authentication is not implemented for this platform'
      : 'requires an interactive local terminal');
    expect(await readFile(ledgerPath, 'utf8')).toBe(before);
  });

  it('returns -32601 for unknown methods and -32700 for malformed JSON', async () => {
    const runnerArgv = cliRunnerArgv();
    const child = spawn(runnerArgv[0]!, [...runnerArgv.slice(1), 'mcp'], {
      cwd: repoDir, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000,
    });
    let stdout = '';
    child.stdout?.on('data', d => { stdout += d.toString(); });
    child.stdin?.write('this is not json\n');
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'no/such/method' }) + '\n');
    child.stdin?.end();
    await new Promise<void>(resolve => child.on('close', () => resolve()));

    const responses = stdout.trim().split('\n').filter(l => l.length > 0).map(l => JSON.parse(l) as McpResponse);
    const parseError = responses.find(r => r.id === null);
    expect(parseError?.error?.code).toBe(-32700);
    const notFound = responses.find(r => r.id === 9);
    expect(notFound?.error?.code).toBe(-32601);
  });
});
