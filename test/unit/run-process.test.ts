// v1.3.2 P1: cmd checks execute worker-written code. Passing the real HOME
// through lets that code read ~/.ssh, ~/.npmrc, .aws/credentials etc. The
// runner must give every run a throwaway HOME/TMPDIR and never let the real
// user profile leak in — not even via env_passthrough.
import { describe, it, expect } from 'vitest';
import { run, killProcessTree } from '../../src/io/run-process.js';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PRINT_ENV = 'const e = { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, USERPROFILE: process.env.USERPROFILE }; process.stdout.write(JSON.stringify(e))';

describe('run() supervised cleanup hook', () => {
  it('awaits cleanup before resolving a process result', async () => {
    let cleanupFinished = false;
    const r = await run(['node', '-e', 'process.stdout.write("worker-done")'], {
      cwd: os.tmpdir(),
      timeoutMs: 15_000,
      afterExit: async () => {
        await Promise.resolve();
        cleanupFinished = true;
      },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('worker-done');
    expect(cleanupFinished).toBe(true);
    expect(r.cleanupError).toBeUndefined();
  });

  it('surfaces cleanup failure instead of silently reporting clean completion', async () => {
    const r = await run(['node', '-e', 'process.exit(0)'], {
      cwd: os.tmpdir(),
      timeoutMs: 15_000,
      afterExit: () => { throw new Error('supervisor unavailable'); },
    });
    expect(r.code).toBe(0);
    expect(r.cleanupError).toContain('supervisor unavailable');
  });

  it('records worker process duration before a delayed cleanup hook', async () => {
    const wallStart = Date.now();
    const r = await run(['node', '-e', 'process.stdout.write("worker-done")'], {
      cwd: os.tmpdir(),
      timeoutMs: 15_000,
      afterExit: () => new Promise(resolve => setTimeout(resolve, 300)),
    });
    const wallDuration = Date.now() - wallStart;
    expect(r.code).toBe(0);
    expect(r.durationMs).toBeGreaterThan(0);
    expect(wallDuration - r.durationMs).toBeGreaterThanOrEqual(250);
  });
});

describe('run() environment sandbox (v1.3.2 P1)', () => {
  it('HOME points at a per-run temp dir, not the real HOME', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(process.env.HOME)'], {
      cwd: os.tmpdir(), timeoutMs: 15000,
    });
    expect(r.code).toBe(0);
    const home = r.stdout.trim();
    expect(home).not.toBe(process.env.HOME);
    expect(home.startsWith(os.tmpdir())).toBe(true);
    expect(path.basename(home)).toMatch(/^wrrntline-run-/);
  });

  it('TMPDIR / TEMP / USERPROFILE all point at the same per-run dir', async () => {
    const r = await run(['node', '-e', PRINT_ENV], { cwd: os.tmpdir(), timeoutMs: 15000 });
    expect(r.code).toBe(0);
    const e = JSON.parse(r.stdout) as Record<string, string | undefined>;
    expect(e.HOME).not.toBe(process.env.HOME);
    expect(e.HOME).toBe(e.TMPDIR);
    expect(e.HOME).toBe(e.TEMP);
    expect(e.USERPROFILE).toBe(e.HOME);
  });

  it('env_passthrough cannot restore the real HOME', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(process.env.HOME)'], {
      cwd: os.tmpdir(), timeoutMs: 15000, envPassthrough: ['HOME'],
    });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).not.toBe(process.env.HOME);
  });

  it('opts.env cannot smuggle the real HOME in either', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(process.env.HOME)'], {
      cwd: os.tmpdir(), timeoutMs: 15000, env: { HOME: process.env.HOME },
    });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).not.toBe(process.env.HOME);
  });

  // v1.3.4 regression (CI-only failure): a bare opts.env used to REPLACE the
  // sanitized base environment, stripping PATH — on runners where node is not
  // on the execvp fallback path the child could not even spawn. The base
  // (PATH/LANG/LC_ALL/CI + passthrough, secret-like dropped) must always flow.
  it('opts.env keeps the sanitized PATH base — the child can still spawn', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(String(!!process.env.PATH))'], {
      cwd: os.tmpdir(), timeoutMs: 15000, env: { TORCHPASS_TEST_VAR: 'x' },
    });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('true');
  });

  it('opts.env entries reach the child (explicit caller vars are deliberate)', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(String(process.env.TORCHPASS_TEST_VAR))'], {
      cwd: os.tmpdir(), timeoutMs: 15000, env: { TORCHPASS_TEST_VAR: 'deliberate' },
    });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('deliberate');
  });

  it('env_passthrough cannot re-enable secret-like variables', async () => {
    const previous = process.env.TORCHPASS_TEST_SECRET;
    process.env.TORCHPASS_TEST_SECRET = 'must-not-reach-worker';
    try {
      const r = await run(['node', '-e', 'process.stdout.write(String(process.env.TORCHPASS_TEST_SECRET === undefined))'], {
        cwd: os.tmpdir(), timeoutMs: 15000, envPassthrough: ['TORCHPASS_TEST_SECRET'],
      });
      expect(r.code).toBe(0);
      expect(r.stdout.trim()).toBe('true');
    } finally {
      if (previous === undefined) delete process.env.TORCHPASS_TEST_SECRET;
      else process.env.TORCHPASS_TEST_SECRET = previous;
    }
  });

  it('secret-like vars are dropped even when passed via opts.env', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(String(process.env.TORCHPASS_TEST_SECRET === undefined))'], {
      cwd: os.tmpdir(), timeoutMs: 15000, env: { TORCHPASS_TEST_SECRET: 'nope' },
    });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('true');
  });

  it('the per-run home dir is cleaned up after the run', async () => {
    const r = await run(['node', '-e', 'process.stdout.write(process.env.HOME)'], {
      cwd: os.tmpdir(), timeoutMs: 15000,
    });
    const dir = r.stdout.trim();
    expect(dir.startsWith(os.tmpdir())).toBe(true);
    // Allow the cleanup tick to land
    await new Promise(res => setTimeout(res, 100));
    expect(existsSync(dir)).toBe(false);
  });

  it('secret-like env vars are still dropped (existing behavior)', async () => {
    process.env.TORCHPASS_TEST_TOKEN = 'supersecretvalue';
    try {
      const r = await run(['node', '-e', 'process.stdout.write(String(process.env.TORCHPASS_TEST_TOKEN))'], {
        cwd: os.tmpdir(), timeoutMs: 15000,
      });
      expect(r.stdout).not.toContain('supersecretvalue');
    } finally {
      delete process.env.TORCHPASS_TEST_TOKEN;
    }
  });
});

// v1.3.2 P3: process-tree kill is portable — process-group kill on POSIX,
// taskkill /T /F on Windows. The POSIX path is verified with a real child.
describe('killProcessTree (v1.3.2 P3)', () => {
  it('kills a spawned child process', async () => {
    const child = spawn('node', ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    await new Promise(res => setTimeout(res, 200));
    expect(child.pid).toBeDefined();
    let aliveBefore = true;
    try { process.kill(child.pid!, 0); } catch { aliveBefore = false; }
    killProcessTree(child.pid!);
    await new Promise(res => setTimeout(res, 300));
    let aliveAfter = true;
    try { process.kill(child.pid!, 0); } catch { aliveAfter = false; }
    expect(aliveBefore).toBe(true);
    expect(aliveAfter).toBe(false);
  });
});
