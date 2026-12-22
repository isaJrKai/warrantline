// Repository lock. Serializes same-process transactions and uses O_EXCL for
// cross-process exclusion. Re-entrancy is scoped to the owning async call chain.
import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const LOCK_FILE = 'lock';
const LOCK_ATTEMPTS = 50;
const LOCK_RETRY_MS = (attempt: number): number => Math.min(40 * (attempt + 1), 2000);
const STALE_LOCK_GRACE_MS = 30_000;

interface FileLockOwner {
  version: 1;
  pid: number;
  host: string;
  createdAt: string;
  nonce: string;
}

interface Owner {
  active: boolean;
  activeTokens: Set<symbol>;
  childQueues: Map<symbol, QueueState>;
}

interface LockScope {
  owner: Owner;
  token: symbol;
}

interface QueueState {
  tail: Promise<void>;
  pending: number;
}

const owners = new AsyncLocalStorage<Map<string, LockScope>>();
const localQueues = new Map<string, QueueState>();

/**
 * Acquire this process's FIFO mutex for a repository.
 * Separate async call chains must queue; nested calls in the same owner do not.
 */
async function acquireQueued<K>(queues: Map<K, QueueState>, key: K): Promise<() => void> {
  const previous = queues.get(key);
  let releaseTurn!: () => void;
  const turn = new Promise<void>(resolve => { releaseTurn = resolve; });
  const tail = previous ? previous.tail.then(() => turn) : turn;
  queues.set(key, { tail, pending: (previous?.pending ?? 0) + 1 });

  if (previous) await previous.tail;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseTurn();

    const current = queues.get(key);
    if (!current) return;
    const pending = current.pending - 1;
    if (pending <= 0) queues.delete(key);
    else queues.set(key, { tail: current.tail, pending });
  };
}

/** Same-process top-level mutex for a repository. */
async function acquireLocal(repoKey: string): Promise<() => void> {
  return acquireQueued(localQueues, repoKey);
}

/** Serialize sibling nested transactions while allowing deeper re-entrancy. */
async function acquireNested(owner: Owner, parentToken: symbol): Promise<() => void> {
  return acquireQueued(owner.childQueues, parentToken);
}

/** Wait for all child lock scopes started within this scope to finish. */
async function drainNested(owner: Owner, token: symbol): Promise<void> {
  // A queued sibling may append another turn while the current tail is being
  // awaited. Keep draining until the queue removes itself after its last turn.
  while (true) {
    const queue = owner.childQueues.get(token);
    if (!queue) return;
    await queue.tail;
  }
}

function parseFileLockOwner(raw: string): FileLockOwner | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (record.version !== 1
      || typeof record.pid !== 'number'
      || !Number.isSafeInteger(record.pid)
      || record.pid < 1
      || typeof record.host !== 'string'
      || !record.host
      || typeof record.createdAt !== 'string'
      || !Number.isFinite(Date.parse(record.createdAt))
      || typeof record.nonce !== 'string'
      || !/^[a-f0-9]{32}$/.test(record.nonce)) return null;
    return {
      version: 1,
      pid: record.pid,
      host: record.host,
      createdAt: record.createdAt,
      nonce: record.nonce,
    };
  } catch {
    return null;
  }
}

function processIsDefinitelyGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ESRCH';
  }
}

/**
 * Reclaim only a well-formed, same-host lock whose owner PID is definitely gone
 * and whose creation time is outside the grace window. Re-read the exact bytes
 * and inode immediately before unlinking. Unknown, remote, malformed or live
 * owners always fail closed and are left for an operator to inspect.
 */
async function removeStaleLock(lockPath: string): Promise<boolean> {
  let raw: string;
  let metadata: Awaited<ReturnType<typeof lstat>>;
  try {
    [raw, metadata] = await Promise.all([readFile(lockPath, 'utf8'), lstat(lockPath)]);
  } catch {
    return false;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) return false;
  const owner = parseFileLockOwner(raw);
  if (!owner || owner.host !== hostname()) return false;
  const age = Date.now() - Date.parse(owner.createdAt);
  if (age < STALE_LOCK_GRACE_MS || !processIsDefinitelyGone(owner.pid)) return false;

  try {
    const [confirmedRaw, confirmedMetadata] = await Promise.all([
      readFile(lockPath, 'utf8'),
      lstat(lockPath),
    ]);
    if (confirmedRaw !== raw
      || confirmedMetadata.dev !== metadata.dev
      || confirmedMetadata.ino !== metadata.ino
      || !confirmedMetadata.isFile()
      || confirmedMetadata.isSymbolicLink()) return false;
    await unlink(lockPath);
    return true;
  } catch {
    return false;
  }
}

/** Acquire the filesystem lock used to coordinate separate processes. */
async function acquireFile(lockPath: string): Promise<string> {
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    const nonce = randomBytes(16).toString('hex');
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(lockPath, 'wx', 0o600);
      const owner: FileLockOwner = {
        version: 1,
        pid: process.pid,
        host: hostname(),
        createdAt: new Date().toISOString(),
        nonce,
      };
      await handle.writeFile(JSON.stringify(owner) + '\n', 'utf8');
      await handle.sync();
      await handle.close();
      return nonce;
    } catch (error: unknown) {
      if (handle) {
        await handle.close().catch(() => undefined);
        // Never unlink by pathname after a failed write: another process could
        // have replaced the path between this open and cleanup. Leave a malformed
        // owner record in place and fail closed for operator inspection.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (await removeStaleLock(lockPath)) continue;
      await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_MS(attempt)));
    }
  }
  throw new Error(`could not acquire .baton/lock after ${LOCK_ATTEMPTS} attempts (file: ${lockPath}); inspect the owner metadata before removing it manually`);
}

async function releaseFile(lockPath: string, nonce: string): Promise<void> {
  try {
    const [raw, before] = await Promise.all([readFile(lockPath, 'utf8'), lstat(lockPath)]);
    const owner = parseFileLockOwner(raw);
    if (!owner || owner.nonce !== nonce || owner.pid !== process.pid || owner.host !== hostname()) return;
    const [confirmedRaw, after] = await Promise.all([readFile(lockPath, 'utf8'), lstat(lockPath)]);
    if (confirmedRaw !== raw || before.dev !== after.dev || before.ino !== after.ino) return;
    await unlink(lockPath);
  } catch {
    // A missing or replaced lock is not ours to remove.
  }
}

/**
 * Run a function while holding .baton/lock.
 *
 * - Nested calls in the same active async call chain are re-entrant.
 * - Independent calls in this process are FIFO-serialized.
 * - Separate processes coordinate through the O_EXCL lock file.
 * - The lock is released on success or failure.
 */
export async function withLock<T>(repoRoot: string, fn: () => Promise<T>): Promise<T> {
  const repoKey = path.resolve(repoRoot);
  const inheritedScope = owners.getStore()?.get(repoKey);

  if (inheritedScope?.owner.active && inheritedScope.owner.activeTokens.has(inheritedScope.token)) {
    // A lock scope owns one child slot. Sibling nested calls must queue; the
    // child gets a fresh token so deeper nesting remains re-entrant.
    const releaseNested = await acquireNested(inheritedScope.owner, inheritedScope.token);
    const nestedToken = Symbol('nested-lock-scope');
    inheritedScope.owner.activeTokens.add(nestedToken);
    const nestedContext = new Map(owners.getStore() ?? []);
    nestedContext.set(repoKey, {
      owner: inheritedScope.owner,
      token: nestedToken,
    });
    try {
      return await owners.run(nestedContext, fn);
    } finally {
      // A child may have started nested work without awaiting it. Drain that
      // work before releasing this scope's queue slot.
      await drainNested(inheritedScope.owner, nestedToken);
      inheritedScope.owner.activeTokens.delete(nestedToken);
      releaseNested();
    }
  }

  const releaseLocal = await acquireLocal(repoKey);
  const lockPath = path.join(repoKey, '.baton', LOCK_FILE);
  let fileOwnerNonce: string | undefined;
  const rootToken = Symbol('root-lock-scope');
  const owner: Owner = { active: true, activeTokens: new Set([rootToken]), childQueues: new Map() };
  const context = new Map(owners.getStore() ?? []);
  context.set(repoKey, { owner, token: rootToken });

  try {
    fileOwnerNonce = await acquireFile(lockPath);
    return await owners.run(context, fn);
  } finally {
    // Hold the cross-process lock until every nested scope that was already
    // started in this owner has drained, even if its caller forgot to await it.
    await drainNested(owner, rootToken);
    owner.activeTokens.delete(rootToken);
    owner.active = false;
    if (fileOwnerNonce) {
      await releaseFile(lockPath, fileOwnerNonce);
    }
    releaseLocal();
  }
}
