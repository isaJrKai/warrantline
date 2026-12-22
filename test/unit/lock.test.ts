import { afterEach, describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withLock } from '../../src/io/lock.js';

const roots: string[] = [];

async function freshRepo(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'torchpass-lock-'));
  await mkdir(path.join(root, '.baton'), { recursive: true });
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe('repository lock ownership', () => {
  it('keeps the file lock until the outermost nested transaction exits', async () => {
    const root = await freshRepo();
    const lockPath = path.join(root, '.baton', 'lock');

    await withLock(root, async () => {
      await withLock(root, async () => undefined);
      await expect(access(lockPath)).resolves.toBeUndefined();
    });

    await expect(access(lockPath)).rejects.toThrow();
  });

  it('serializes independent concurrent transactions in the same process', async () => {
    const root = await freshRepo();
    const order: string[] = [];
    let signalFirstStarted!: () => void;
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>(resolve => { signalFirstStarted = resolve; });
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });

    const first = withLock(root, async () => {
      order.push('first:start');
      signalFirstStarted();
      await firstGate;
      order.push('first:end');
    });

    await firstStarted;
    let secondEntered = false;
    const second = withLock(root, async () => {
      secondEntered = true;
      order.push('second');
    });

    await new Promise<void>(resolve => setImmediate(resolve));
    expect(secondEntered).toBe(false);
    expect(order).toEqual(['first:start']);

    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(['first:start', 'first:end', 'second']);
  });

  it('serializes sibling nested transactions under one outer owner', async () => {
    const root = await freshRepo();
    const order: string[] = [];
    let signalFirstStarted!: () => void;
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>(resolve => { signalFirstStarted = resolve; });
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });

    await withLock(root, async () => {
      const first = withLock(root, async () => {
        order.push('nested:first:start');
        signalFirstStarted();
        await firstGate;
        order.push('nested:first:end');
      });

      await firstStarted;
      const second = withLock(root, async () => {
        order.push('nested:second');
      });

      await new Promise<void>(resolve => setImmediate(resolve));
      expect(order).toEqual(['nested:first:start']);

      releaseFirst();
      await Promise.all([first, second]);
      expect(order).toEqual(['nested:first:start', 'nested:first:end', 'nested:second']);
    });
  });

  it('keeps the outer lock until already-started nested work drains', async () => {
    const root = await freshRepo();
    const lockPath = path.join(root, '.baton', 'lock');
    let signalNestedStarted!: () => void;
    let releaseNested!: () => void;
    let outerFinished = false;
    const nestedStarted = new Promise<void>(resolve => { signalNestedStarted = resolve; });
    const nestedGate = new Promise<void>(resolve => { releaseNested = resolve; });

    const outer = withLock(root, async () => {
      void withLock(root, async () => {
        signalNestedStarted();
        await nestedGate;
      });
    }).then(() => { outerFinished = true; });

    await nestedStarted;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(outerFinished).toBe(false);
    await expect(access(lockPath)).resolves.toBeUndefined();

    releaseNested();
    await outer;
    expect(outerFinished).toBe(true);
    await expect(access(lockPath)).rejects.toThrow();
  });

  it('reclaims an aged, well-formed lock only when its same-host owner PID is gone', async () => {
    const root = await freshRepo();
    const lockPath = path.join(root, '.baton', 'lock');
    const owner = {
      version: 1,
      pid: 99_999_999,
      host: os.hostname(),
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      nonce: 'a'.repeat(32),
    };
    await writeFile(lockPath, JSON.stringify(owner) + '\n');

    await expect(withLock(root, async () => 'recovered')).resolves.toBe('recovered');
    await expect(access(lockPath)).rejects.toThrow();
  });

  it('does not reclaim an aged lock while its same-host owner process is alive', async () => {
    const root = await freshRepo();
    const lockPath = path.join(root, '.baton', 'lock');
    const owner = {
      version: 1,
      pid: process.pid,
      host: os.hostname(),
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      nonce: 'b'.repeat(32),
    };
    await writeFile(lockPath, JSON.stringify(owner) + '\n');

    let entered = false;
    const waiting = withLock(root, async () => { entered = true; });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(entered).toBe(false);
    expect(JSON.parse(await readFile(lockPath, 'utf8')).pid).toBe(process.pid);

    await unlink(lockPath);
    await waiting;
    expect(entered).toBe(true);
  });

  it('waits while another process owns the filesystem lock', async () => {
    const root = await freshRepo();
    const lockPath = path.join(root, '.baton', 'lock');
    await writeFile(lockPath, 'external-owner\n');

    let entered = false;
    const waiting = withLock(root, async () => { entered = true; });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(entered).toBe(false);

    await unlink(lockPath);
    await waiting;
    expect(entered).toBe(true);
  });

  it('releases both lock layers when the protected operation throws', async () => {
    const root = await freshRepo();
    const lockPath = path.join(root, '.baton', 'lock');

    await expect(withLock(root, async () => {
      throw new Error('transaction failed');
    })).rejects.toThrow('transaction failed');

    await expect(access(lockPath)).rejects.toThrow();
    await expect(withLock(root, async () => 'recovered')).resolves.toBe('recovered');
  });
});
