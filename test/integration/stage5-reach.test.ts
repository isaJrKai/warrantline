// v1.3.0 integration tests: search (BM25), lease, done, gate, MCP server.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateLedgerKey } from '../../src/io/ledger-signing.js';
import {
  approveMcpConnection,
  enrollMcpClient,
  identifyMcpClient,
  readMcpClientCredential,
  recordMcpClientSeen,
} from '../../src/commands/connections.js';

import { cliRunner, cliRunnerArgv } from '../helpers.js';
const previousConfig = process.env.WRRNTLINE_CONFIG_DIR;
let mcpConfigDir = '';
let mcpLauncherCredential = '';
let mcpInitializeLine = '';
const CLI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function runTorchpass(args: string[], cwd: string): { stdout: string; stderr: string; code: number } {
  // All v1.3.0 tests run on the base branch (main), so no --allow-branch is
  // appended automatically; tests that need special flags pass them explicitly.
  const quotedArgs = args.map(a => a.includes(' ') ? `"${a}"` : a);
  try {
    const stdout = execSync(`${cliRunner()} ${quotedArgs.join(' ')}`, {
      cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000,
    });
    return { stdout, stderr: '', code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', code: e.status ?? 1 };
  }
}

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'torchpass-v13-'));
  execSync('git init -b main', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.email test@torchpass.local', { cwd: dir, stdio: 'pipe' });
  execSync('git config user.name "Torchpass Test"', { cwd: dir, stdio: 'pipe' });
  await writeFile(path.join(dir, 'README.md'), '# test repo\n');
  execSync('git add -A && git commit -m "init"', { cwd: dir, stdio: 'pipe' });
  return dir;
}

// ---------- search ----------

describe('v1.3.0: torchpass search (BM25)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    runTorchpass(['init'], repoDir);
    await mkdir(path.join(repoDir, 'src/api'), { recursive: true });
    await mkdir(path.join(repoDir, 'src/config'), { recursive: true });
    await mkdir(path.join(repoDir, 'docs'), { recursive: true });
    await writeFile(path.join(repoDir, 'src/api/handlers.ts'),
      'export function handleUserLogin() {\n  // the user login handler validates credentials\n  return "user login handler";\n}\n');
    await writeFile(path.join(repoDir, 'docs/notes.md'),
      '# Notes\nThe login flow reuses the session middleware.\nNothing about quantum calendars here.\n');
    await writeFile(path.join(repoDir, 'src/config/settings.ts'),
      'export const settings = {\n  password = "hunter2hunter2secret",\n  retryLimit: 3,\n};\n');
    // never_include target: must never be indexed
    await writeFile(path.join(repoDir, '.env.local'), 'SUPERSECRETVALUE=zzzquantumcalendarzzz\n');
    execSync('git add -A && git commit -m "files"', { cwd: repoDir, stdio: 'pipe' });
  });

  afterEach(async () => { await rm(repoDir, { recursive: true, force: true }); });

  it('ranks the matching file first and returns a snippet', () => {
    const r = runTorchpass(['search', 'user login handler', '--json'], repoDir);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.stdout) as { path: string; score: number; snippet: string }[];
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed[0]?.path).toBe('src/api/handlers.ts');
    expect(parsed[0]?.snippet).toContain('login');
  });

  it('never indexes never_include files', () => {
    const r = runTorchpass(['search', 'zzzquantumcalendarzzz', '--json'], repoDir);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.stdout) as { path: string }[];
    expect(parsed.length).toBe(0);
  });

  it('excludes files containing secret patterns entirely', () => {
    const r = runTorchpass(['search', 'retryLimit settings', '--json'], repoDir);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.stdout) as { path: string; snippet: string }[];
    // settings.ts carries a secret-looking assignment — the whole file is
    // excluded from the corpus (stronger than snippet masking).
    for (const hit of parsed) {
      expect(hit.path).not.toBe('src/config/settings.ts');
      expect(hit.snippet).not.toContain('hunter2hunter2secret');
    }
  });

  it('formats human output with untrusted-content warning', () => {
    const r = runTorchpass(['search', 'login'], repoDir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('untrusted');
  });
});

// ---------- lease ----------

describe('v1.3.0: torchpass lease (area leases)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    runTorchpass(['init'], repoDir);
    runTorchpass(['task', 'new', 'First task', '--touches', 'src/**'], repoDir);
    runTorchpass(['task', 'new', 'Second task', '--touches', 'src/**'], repoDir);
    runTorchpass(['task', 'new', 'Unrelated task', '--touches', 'docs/**'], repoDir);
  });

  afterEach(async () => { await rm(repoDir, { recursive: true, force: true }); });

  it('take -> list -> release roundtrip', () => {
    const take = runTorchpass(['lease', 'take', 'T-0001', '--worker', 'worker-a'], repoDir);
    expect(take.code).toBe(0);
    expect(take.stdout).toContain('Lease taken');

    const list = runTorchpass(['lease', 'list'], repoDir);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('T-0001');
    expect(list.stdout).toContain('worker-a');
    expect(list.stdout).toContain('src/**');

    const rel = runTorchpass(['lease', 'release', 'T-0001', '--reason', 'work complete'], repoDir);
    expect(rel.code).toBe(0);

    const list2 = runTorchpass(['lease', 'list'], repoDir);
    expect(list2.stdout).toContain('No active leases');
  });

  it('refuses overlapping lease on a different task (exit 5)', () => {
    const take1 = runTorchpass(['lease', 'take', 'T-0001', '--worker', 'worker-a'], repoDir);
    expect(take1.code).toBe(0);

    const take2 = runTorchpass(['lease', 'take', 'T-0002', '--worker', 'worker-b'], repoDir);
    expect(take2.code).toBe(5);
    expect(take2.stderr).toContain('overlapping active lease');

    // Re-take on the SAME task is also refused until release
    const retake = runTorchpass(['lease', 'take', 'T-0001', '--worker', 'worker-a'], repoDir);
    expect(retake.code).toBe(5);
    expect(retake.stderr).toContain('already holds an active lease');
  });

  it('allows non-overlapping leases concurrently', () => {
    const t1 = runTorchpass(['lease', 'take', 'T-0001', '--worker', 'worker-a'], repoDir);
    expect(t1.code).toBe(0);
    const t3 = runTorchpass(['lease', 'take', 'T-0003', '--worker', 'worker-c'], repoDir);
    expect(t3.code).toBe(0);

    const list = runTorchpass(['lease', 'list'], repoDir);
    expect(list.stdout).toContain('T-0001');
    expect(list.stdout).toContain('T-0003');
  });

  it('refuses lease for a missing task (exit 3)', () => {
    const r = runTorchpass(['lease', 'take', 'T-0099', '--worker', 'worker-a'], repoDir);
    expect(r.code).toBe(3);
  });
});

// ---------- done ----------

describe('v1.3.0: torchpass done (computable completion)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    runTorchpass(['init'], repoDir);
  });

  afterEach(async () => { await rm(repoDir, { recursive: true, force: true }); });

  it('reports NOT DONE on a fresh repo (zero tasks, exit 1)', () => {
    const r = runTorchpass(['done', '--json'], repoDir);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout) as { done: boolean; gates: { id: string; pass: boolean }[] };
    expect(parsed.done).toBe(false);
    const g1 = parsed.gates.find(g => g.id === 'G1');
    expect(g1?.pass).toBe(false);
    // G2/G3/G4 pass on a fresh repo
    const g2 = parsed.gates.find(g => g.id === 'G2');
    const g3 = parsed.gates.find(g => g.id === 'G3');
    const g4 = parsed.gates.find(g => g.id === 'G4');
    expect(g2?.pass).toBe(true);
    expect(g3?.pass).toBe(true);
    expect(g4?.pass).toBe(true);
  });

  it('flags a draft task as not done', () => {
    runTorchpass(['task', 'new', 'Half-finished work', '--touches', 'src/**'], repoDir);
    const r = runTorchpass(['done', '--json'], repoDir);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout) as { gates: { id: string; pass: boolean; detail: string }[] };
    const g1 = parsed.gates.find(g => g.id === 'G1');
    expect(g1?.pass).toBe(false);
    expect(g1?.detail).toContain('draft');
  });

  it('human output lists all seven gates', () => {
    const r = runTorchpass(['done'], repoDir);
    for (let i = 1; i <= 7; i++) {
      expect(r.stdout).toContain(`G${i}`);
    }
    expect(r.stdout).toContain('NOT DONE');
  });
});

// ---------- gate ----------

describe('v1.3.0: wrrntline gate (CI gate)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    runTorchpass(['init'], repoDir);
  });

  afterEach(async () => { await rm(repoDir, { recursive: true, force: true }); });

  it('passes on a clean fresh repo', () => {
    const r = runTorchpass(['gate'], repoDir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('WARRANTLINE GATE: PASS');
    expect(r.stdout).toContain('doctor');
    expect(r.stdout).toContain('stale');
    expect(r.stdout).toContain('conflicts');
    expect(r.stdout).toContain('tasks');
  });

  it('--init writes the GitHub workflow and never overwrites', async () => {
    const r = runTorchpass(['gate', '--init'], repoDir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Wrote .github/workflows/wrrntline-gate.yml');

    const workflow = await import('node:fs/promises').then(fs =>
      fs.readFile(path.join(repoDir, '.github/workflows/wrrntline-gate.yml'), 'utf8'));
    expect(workflow).toContain('Warrantline Gate');
    expect(workflow).toContain('wrrntline gate');

    // Second run must not overwrite (simulate user edit)
    await import('node:fs/promises').then(fs =>
      fs.writeFile(path.join(repoDir, '.github/workflows/wrrntline-gate.yml'), '# user edit\n'));
    const r2 = runTorchpass(['gate', '--init'], repoDir);
    expect(r2.stdout).toContain('already exists');
    const after = await import('node:fs/promises').then(fs =>
      fs.readFile(path.join(repoDir, '.github/workflows/wrrntline-gate.yml'), 'utf8'));
    expect(after).toBe('# user edit\n');
  });

  it('json output is machine-parseable', () => {
    const r = runTorchpass(['gate', '--json'], repoDir);
    const parsed = JSON.parse(r.stdout) as { pass: boolean; checks: { name: string }[] };
    expect(parsed.pass).toBe(true);
    expect(parsed.checks.length).toBe(4);
  });
});

// ---------- MCP server ----------

describe('v1.3.0: torchpass mcp (lease/gate tools over stdio)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    mcpConfigDir = await mkdtemp(path.join(tmpdir(), 'wrrntline-stage5-mcp-config-'));
    process.env.WRRNTLINE_CONFIG_DIR = mcpConfigDir;
    await generateLedgerKey();
    runTorchpass(['init'], repoDir);
    runTorchpass(['task', 'new', 'Mcp visible task', '--touches', 'src/**'], repoDir);

    const clientInfo = { name: 'Stage 5 MCP Integration Client', version: '1.0.0' };
    const identity = identifyMcpClient(clientInfo, '2025-06-18');
    await recordMcpClientSeen(repoDir, identity);
    await enrollMcpClient(repoDir, identity.connectionId, 'Enroll Stage 5 MCP integration client');
    mcpLauncherCredential = (await readMcpClientCredential(repoDir, identity)) ?? '';
    if (!mcpLauncherCredential) throw new Error('Stage 5 MCP test credential was not created');
    await approveMcpConnection(repoDir, identity.connectionId, 'Approve Stage 5 MCP read-only integration client', 1);
    mcpInitializeLine = JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo },
    });
  });

  afterEach(async () => {
    mcpLauncherCredential = '';
    mcpInitializeLine = '';
    if (previousConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
    else process.env.WRRNTLINE_CONFIG_DIR = previousConfig;
    await Promise.all([
      rm(repoDir, { recursive: true, force: true }),
      rm(mcpConfigDir, { recursive: true, force: true }),
    ]);
  });

  function callMcp(input: string, cwd: string): { stdout: string; code: number } {
    // cliRunnerArgv (node + dist/cli.js) — spawning bare `npx` needs a shell on
    // Windows (npx.cmd), which produced an empty stdout and JSON parse errors.
    const argv = cliRunnerArgv();
    const res = spawnSync(argv[0]!, [...argv.slice(1), 'mcp'], {
      cwd,
      input: mcpInitializeLine + '\n' + input,
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, WRRNTLINE_MCP_TOKEN: mcpLauncherCredential },
    });
    return { stdout: res.stdout ?? '', code: res.status ?? 1 };
  }

  it.skipIf(process.platform === 'win32')('tools/list exposes only read-only inspection tools', () => {
    const res = callMcp(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n',
      repoDir,
    );
    const lines = res.stdout.trim().split('\n').filter(line => line.length > 0);
    const resp = lines.map(line => JSON.parse(line) as { id?: number; result?: { tools?: { name: string; annotations?: { readOnlyHint?: boolean } }[] } })
      .find(item => item.id === 2);
    const listed = resp?.result?.tools ?? [];
    const names = listed.map(t => t.name);
    expect(names).toHaveLength(17);
    expect(names).toEqual(expect.arrayContaining([
      'list_tasks', 'get_task', 'status', 'stale', 'conflicts', 'doctor',
      'search_events', 'search_files', 'next_task', 'project_done', 'list_workers',
      'lease_list', 'gate', 'growth_summary',
      'cognition_status', 'cognition_history', 'cognition_recall',
    ]));
    expect(listed.every(t => t.annotations?.readOnlyHint === true)).toBe(true);
    for (const name of ['get_packet', 'lease_take', 'lease_release', 'verify']) {
      expect(names).not.toContain(name);
    }
  });

  it.skipIf(process.platform === 'win32')('rejects direct MCP calls to packet and lease mutation tools', () => {
    const res = callMcp(
      [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_packet', arguments: { task_id: 'T-0001' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lease_take', arguments: { task_id: 'T-0001', worker: 'agent-1' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'lease_release', arguments: { task_id: 'T-0001', reason: 'not allowed over MCP' } } }),
      ].join('\n') + '\n',
      repoDir,
    );
    const lines = res.stdout.trim().split('\n').filter(line => line.length > 0);
    const responses = lines.map(line => JSON.parse(line) as { result?: { isError?: boolean; content?: { text: string }[] } });
    expect(responses).toHaveLength(4);
    for (const response of responses.filter(item => item.id !== 0)) {
      expect(response.result?.isError).toBe(true);
      expect(response.result?.content?.[0]?.text).toContain('fixed read-only allowlist');
    }
  });

  it.skipIf(process.platform === 'win32')('still serves read-only lease listing and gate inspection', () => {
    const res = callMcp(
      [
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lease_list', arguments: {} } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'gate', arguments: {} } }),
      ].join('\n') + '\n',
      repoDir,
    );
    const lines = res.stdout.trim().split('\n').filter(line => line.length > 0);
    const byId = new Map(lines.map(line => {
      const response = JSON.parse(line) as { id: number; result?: { content?: { text: string }[] } };
      return [response.id, response];
    }));
    expect(byId.get(2)?.result?.content?.[0]?.text).toContain('No active leases');
    expect(byId.get(3)?.result?.content?.[0]?.text).toContain('doctor');
  });
});

// ---------- packet retrieval tier ----------

describe('v1.3.0: packet retrieval tier (auto, policy-gated)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
    runTorchpass(['init'], repoDir);
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    await writeFile(path.join(repoDir, 'src/session.ts'),
      'export const SESSION_TIMEOUT_MS = 30_000;\n// session middleware used by login\n');
    execSync('git add -A && git commit -m "session helper"', { cwd: repoDir, stdio: 'pipe' });
    runTorchpass(['task', 'new', 'Session middleware hardening', '--touches', 'src/**'], repoDir);
    execSync('git add -A && git commit -m "task file"', { cwd: repoDir, stdio: 'pipe' });
    // Weak-check override keeps this test focused on the retrieval tier
    runTorchpass(['task', 'ready', 'T-0001', '--allow-weak', 'test override'], repoDir);
  });

  afterEach(async () => { await rm(repoDir, { recursive: true, force: true }); });

  it('packet includes the retrieved tier with UNTRUSTED markers by default', () => {
    const r = runTorchpass(['packet', 'T-0001'], repoDir);
    expect(r.code).toBe(0);
    const text = execSync('cat project-memory/packets/T-0001.md', { cwd: repoDir, encoding: 'utf8' });
    expect(text).toContain('Retrieved context (BM25');
    expect(text).toContain('BEGIN UNTRUSTED: src/session.ts');
    expect(text).toContain('END UNTRUSTED');
    expect(text).toContain('Omitted:');
  });

  it('retrieval_snippets: 0 in policy disables the tier', async () => {
    const { readFile: rf, writeFile: wf } = await import('node:fs/promises');
    const policyPath = path.join(repoDir, '.baton/policy.yml');
    const policy = await rf(policyPath, 'utf8');
    await wf(policyPath, policy + 'retrieval_snippets: 0\n');
    const r = runTorchpass(['packet', 'T-0001'], repoDir);
    expect(r.code).toBe(0);
    const text = execSync('cat project-memory/packets/T-0001.md', { cwd: repoDir, encoding: 'utf8' });
    expect(text).not.toContain('BEGIN UNTRUSTED: src/session.ts');
  });
});
