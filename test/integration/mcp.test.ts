// Stage 5 (Reach): MCP server tests.
// Protocol: initialize → tools/list → tools/call over stdio newline-delimited JSON-RPC.
// Also verifies unknown methods return -32601 and in-flight calls complete before exit.
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { generateLedgerKey } from '../../src/io/ledger-signing.js';
import { approveMcpConnection, enrollMcpClient, identifyMcpClient, readMcpClientCredential, recordMcpClientSeen } from '../../src/commands/connections.js';
import { dashboardHtml } from '../../src/commands/dashboard-html.js';

import { cliRunner, cliRunnerArgv, setupTask } from '../helpers.js';
const previousConfig = process.env.WRRNTLINE_CONFIG_DIR;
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
      ? spawn(launcherCommand, [], {
          cwd: repoDir, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000,
        })
      : spawn(runnerArgv[0]!, [...runnerArgv.slice(1), 'mcp'], {
          cwd: repoDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 60000,
          // Source-mode test fallback models the wrapper's environment binding.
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
      for (const line of lines) expect(Buffer.byteLength(line, 'utf8') + 1).toBeLessThanOrEqual(256 * 1024);
      resolve(lines.map(l => JSON.parse(l) as McpResponse));
    });
    child.stdin?.end(requests.map(r => JSON.stringify(r)).join('\n') + '\n');
  });
}

describe('Stage 5: wrrntline mcp (stdio JSON-RPC)', () => {
  let repoDir: string;
  let configDir: string;

  async function approvedClientInitialize(): Promise<object> {
    const clientInfo = { name: 'Warrantline Integration Client', version: '1.0.0' };
    const identity = identifyMcpClient(clientInfo, '2025-06-18');
    await recordMcpClientSeen(repoDir, identity);
    const runnerArgv = cliRunnerArgv();
    const launcherSetup = runnerArgv[0] === 'node' && runnerArgv[1]
      ? { cliEntrypoint: runnerArgv[1] }
      : {};
    const enrollment = await enrollMcpClient(repoDir, identity.connectionId, 'Integration test client enrollment', launcherSetup);
    launcherCommand = enrollment.launcherPath;
    await approveMcpConnection(repoDir, identity.connectionId, 'Integration test read-only approval', 1);
    launcherCredential = await readMcpClientCredential(repoDir, identity);
    if (!launcherCredential) throw new Error('test MCP launcher credential was not enrolled');
    return { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo } };
  }

  beforeEach(async () => {
    launcherCredential = undefined;
    launcherCommand = undefined;
    repoDir = await makeTempRepo();
    configDir = await mkdtemp(path.join(tmpdir(), 'wrrntline-config-'));
    process.env.WRRNTLINE_CONFIG_DIR = configDir;
    await generateLedgerKey();
    execSync(`${cliRunner()} init`, { cwd: repoDir, stdio: 'pipe' });
  });

  afterEach(async () => {
    launcherCredential = undefined;
    launcherCommand = undefined;
    if (previousConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
    else process.env.WRRNTLINE_CONFIG_DIR = previousConfig;
    await Promise.all([rm(repoDir, { recursive: true, force: true }), rm(configDir, { recursive: true, force: true })]);
  });

  it('initializes with server info and protocol version', async () => {
    const [init] = await mcpExchange(repoDir, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'Test Client', version: '1.0' } } },
    ]);
    expect(init.id).toBe(1);
    expect(init.result?.serverInfo?.name).toBe('wrrntline');
    const manifest = JSON.parse(await readFile(path.join(CLI_DIR, 'package.json'), 'utf8')) as { version: string };
    expect(init.result?.serverInfo?.version).toBe(manifest.version);
    expect(init.result?.protocolVersion).toBeTruthy();
  });

  it.skipIf(process.platform === 'win32')('advertises only the explicit read-only tool allowlist', async () => {
    const initialize = await approvedClientInitialize();
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ]);
    const tools = responses.find(r => r.id === 2);
    const listed = tools?.result?.tools ?? [];
    const names = listed.map(t => t.name);
    const expectedReadOnly = [
      'list_tasks', 'get_task', 'status', 'stale', 'conflicts', 'doctor',
      'search_events', 'search_files', 'next_task', 'project_done', 'list_workers',
      'lease_list', 'gate', 'growth_summary',
    ];
    expect(names.sort()).toEqual([...expectedReadOnly].sort());
    expect(listed.every(t => t.annotations?.readOnlyHint === true)).toBe(true);
    for (const name of ['get_packet', 'lease_take', 'lease_release', 'verify']) {
      expect(names).not.toContain(name);
    }
  });

  it.skipIf(process.platform === 'win32')('rejects direct calls to former state-changing MCP tools', async () => {
    const initialize = await approvedClientInitialize();
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'get_packet', arguments: { task_id: 'T-0001' } } },
      { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'lease_take', arguments: { task_id: 'T-0001', worker: 'model' } } },
      { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'lease_release', arguments: { task_id: 'T-0001', reason: 'model request' } } },
    ]);
    expect(responses).toHaveLength(4);
    for (const id of [20, 21, 22]) {
      const response = responses.find(r => r.id === id);
      expect(response?.result?.isError).toBe(true);
      expect(response?.result?.content?.[0]?.text).toContain('fixed read-only allowlist');
    }
  });

  it.skipIf(process.platform === 'win32')('does not rewrite STATE.md during MCP status inspection', async () => {
    const statePath = path.join(repoDir, 'project-memory', 'STATE.md');
    const original = '<!-- baton:generated -->\noperator-owned snapshot marker\n<!-- /baton:generated -->\n';
    await writeFile(statePath, original);

    const initialize = await approvedClientInitialize();
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ]);
    const response = responses.find(r => r.id === 30);
    expect(response?.result?.isError).not.toBe(true);
    expect(response?.result?.content?.[0]?.text).toContain('No tasks');
    expect(await readFile(statePath, 'utf8')).toBe(original);
  });

  it.skipIf(process.platform === 'win32')('answers async tool calls before exit and reports empty state', async () => {
    const initialize = await approvedClientInitialize();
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
    expect(search?.result?.content?.[0]?.text).toContain('total: 3');
  });

  it.skipIf(process.platform === 'win32')('v1.3 tools: next_task, project_done, search_files, list_workers respond', async () => {
    const initialize = await approvedClientInitialize();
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

  it('refuses non-interactive or unsupported-platform authority changes without ledger mutation', async () => {
    const identity = identifyMcpClient({ name: 'Operator Gate Test Client', version: '1.0.0' }, '2025-06-18');
    await recordMcpClientSeen(repoDir, identity);
    const ledgerPath = path.join(repoDir, 'project-memory/ledger.jsonl');
    const before = await readFile(ledgerPath, 'utf8');
    let stderr = '';
    try {
      execSync(`${cliRunner()} connections approve ${identity.connectionId} --reason "Noninteractive approval test"`, {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      stderr = (error as { stderr?: string | Buffer }).stderr?.toString() ?? '';
    }
    expect(stderr).toContain(process.platform === 'win32'
      ? 'operator authentication is not implemented for this platform'
      : 'requires an interactive local terminal');
    expect(await readFile(ledgerPath, 'utf8')).toBe(before);
  });

  it('does not let peer-asserted clientInfo select another enrolled client credential', async () => {
    const initialize = await approvedClientInitialize();
    const otherInfo = { name: 'Second Approved MCP Client', version: '1.0.0' };
    const otherIdentity = identifyMcpClient(otherInfo, '2025-06-18');
    await recordMcpClientSeen(repoDir, otherIdentity);
    await enrollMcpClient(repoDir, otherIdentity.connectionId, 'Second independently approved client');
    await approveMcpConnection(repoDir, otherIdentity.connectionId, 'Second client read-only approval', 1);

    const request = initialize as {
      jsonrpc: '2.0';
      id: number;
      method: string;
      params: { protocolVersion: string; clientInfo: { name: string; version: string } };
    };
    const spoofedInitialize = {
      ...request,
      params: { ...request.params, clientInfo: otherInfo },
    };
    const responses = await mcpExchange(repoDir, [
      spoofedInitialize,
      { jsonrpc: '2.0', id: 72, method: 'tools/list' },
    ]);
    expect(responses.find(response => response.id === 72)?.result?.tools).toEqual([]);
  });

  it('keeps the local bearer secret out of CLI output, dashboard HTML and packets', async () => {
    const initialize = await approvedClientInitialize();
    const identity = identifyMcpClient({ name: 'Warrantline Integration Client', version: '1.0.0' }, '2025-06-18');
    const token = await readMcpClientCredential(repoDir, identity);
    expect(token).toBeDefined();
    expect(launcherCommand).toBeDefined();
    const launcherText = await readFile(launcherCommand!, 'utf8');
    expect(launcherText).not.toContain(token!);
    expect(launcherText).toContain('WRRNTLINE_MCP_TOKEN');

    await mcpExchange(repoDir, [initialize, { jsonrpc: '2.0', id: 70, method: 'tools/list' }], token!);
    const connectionsOutput = execSync(`${cliRunner()} connections list`, { cwd: repoDir, encoding: 'utf8' });
    expect(connectionsOutput).not.toContain(token!);
    expect(execSync('git check-ignore .baton/mcp-observations.json', { cwd: repoDir, encoding: 'utf8' })).toContain('.baton/mcp-observations.json');

    const dashboard = await dashboardHtml(repoDir, { out: path.join(repoDir, '.baton', 'dashboard.html') });
    const dashboardHtmlText = await readFile(dashboard.outputPath, 'utf8');
    expect(dashboardHtmlText).not.toContain(token!);

    await setupTask(repoDir, 'T-0001', ['src/**'], [
      { id: 'scope', type: 'diff_scope', allow: ['src/**'] },
      { id: 'contract', type: 'contract', file: 'README.md', expect: 'either' },
      { id: 'secrets', type: 'no_secrets' },
    ]);
    execSync(`${cliRunner()} task ready T-0001`, { cwd: repoDir, stdio: 'pipe' });
    const packetOutput = execSync(`${cliRunner()} packet T-0001`, { cwd: repoDir, encoding: 'utf8' });
    expect(packetOutput).not.toContain(token!);
    const generatedPacket = await readFile(path.join(repoDir, 'project-memory', 'packets', 'T-0001.md'), 'utf8');
    expect(generatedPacket).not.toContain(token!);
  });

  it('denies tool discovery and calls before operator enrollment and approval', async () => {
    const responses = await mcpExchange(repoDir, [
      { jsonrpc: '2.0', id: 40, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'Unapproved Client', version: '1.0' } } },
      { jsonrpc: '2.0', id: 41, method: 'tools/list' },
      { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ]);
    const list = responses.find(r => r.id === 41);
    expect(list?.result?.tools).toEqual([]);
    const call = responses.find(r => r.id === 42);
    expect(call?.result?.isError).toBe(true);
    expect(call?.result?.content?.[0]?.text).toContain('admission');
  });

  it.skipIf(process.platform !== 'win32')('does not accept even copied signed credentials on Windows', async () => {
    const initialize = await approvedClientInitialize();
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 61, method: 'tools/list' },
      { jsonrpc: '2.0', id: 62, method: 'tools/call', params: { name: 'status', arguments: {} } },
    ]);
    expect(responses.find(response => response.id === 61)?.result?.tools).toEqual([]);
    const call = responses.find(response => response.id === 62);
    expect(call?.result?.isError).toBe(true);
    expect(call?.result?.content?.[0]?.text).toContain('unavailable on this platform');
  });

  it('rejects oversized JSON-RPC lines before parsing them', async () => {
    const oversized = {
      jsonrpc: '2.0',
      id: 99,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        clientInfo: { name: 'Oversized Client', version: '1.0.0' },
        unused: 'x'.repeat(1024 * 1024 + 64),
      },
    };
    const responses = await mcpExchange(repoDir, [oversized]);
    expect(responses).toHaveLength(1);
    expect(responses[0]?.error?.code).toBe(-32700);
  });

  it.skipIf(process.platform === 'win32')('rejects null JSON-RPC IDs and unknown tool arguments', async () => {
    const initialize = await approvedClientInitialize();
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: null, method: 'ping' },
      { jsonrpc: '2.0', id: 52, method: 'tools/call', params: { name: 'status', arguments: { unexpected: true } } },
    ]);
    expect(responses.some(response => response.error?.code === -32600)).toBe(true);
    const invalidArgs = responses.find(response => response.id === 52);
    expect(invalidArgs?.result?.isError).toBe(true);
    expect(invalidArgs?.result?.content?.[0]?.text).toContain('unknown argument');
  });

  it.skipIf(process.platform === 'win32')('caps complete JSON-RPC response lines, including serialization overhead', async () => {
    execSync(`${cliRunner()} task new "Large MCP response task" --touches "src/**"`, { cwd: repoDir, stdio: 'pipe' });
    await appendFile(path.join(repoDir, 'project-memory/tasks/T-0001.md'), String.fromCharCode(10) + 'x'.repeat(300 * 1024), 'utf8');
    const initialize = await approvedClientInitialize();
    const responses = await mcpExchange(repoDir, [
      initialize,
      { jsonrpc: '2.0', id: 51, method: 'tools/call', params: { name: 'get_task', arguments: { task_id: 'T-0001' } } },
    ]);
    const response = responses.find(r => r.id === 51);
    expect(response?.result?.content?.[0]?.text).toContain('response truncated');
  });

  it('bounds pending MCP work and returns retryable overload errors', async () => {
    const calls = Array.from({ length: 80 }, (_, index) => ({
      jsonrpc: '2.0' as const,
      id: index + 2,
      method: 'tools/list',
    }));
    const responses = await mcpExchange(repoDir, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'Queue Pressure Client', version: '1.0' } } },
      ...calls,
    ]);
    expect(responses).toHaveLength(81);
    expect(responses.some(response => response.error?.code === -32000)).toBe(true);
    expect(responses.filter(response => response.result?.tools !== undefined).length).toBeLessThan(80);
  });

  it('returns -32601 for unknown methods and -32700 for malformed JSON', async () => {
    const runnerArgv = cliRunnerArgv();
    const child = spawn(runnerArgv[0]!, [...runnerArgv.slice(1), 'mcp'], {
      cwd: repoDir, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000,
    });
    let stdout = '';
    child.stdout?.on('data', d => { stdout += d.toString(); });
    child.stdin?.write('this is not json\n');
    child.stdin?.write('[]' + String.fromCharCode(10));
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'no/such/method' }) + '\n');
    child.stdin?.end();
    await new Promise<void>(resolve => child.on('close', () => resolve()));

    const responses = stdout.trim().split('\n').filter(l => l.length > 0).map(l => JSON.parse(l) as McpResponse);
    const parseError = responses.find(r => r.id === null);
    expect(parseError?.error?.code).toBe(-32700);
    expect(responses.some(r => r.error?.code === -32600)).toBe(true);
    const notFound = responses.find(r => r.id === 9);
    expect(notFound?.error?.code).toBe(-32601);
  });
});
