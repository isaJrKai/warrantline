// E2E red-team finding: accept could close a task whose LATEST verify verdict
// was has_failures. The replay transition (v1.3.0) kept status 'in_review'
// when a verify_run has_failures arrived while the task was already in_review
// (e.g. an earlier verify passed, a later re-verify failed) — so accept's
// status gate saw in_review and bound the accepted event to the head of a
// FAILED verify run. Reproduced end-to-end: verify ALL_PASS, then a rework
// commit reintroduces a secret-pattern string, verify HAS_FAILURES, accept
// exits 0 and records the failing head.
//
// Contract after the fix:
//   - accept requires the LATEST verify_run verdict to be all_pass (exit 4
//     otherwise, message names the verdict and points to re-verify).
//   - replay: verify_run has_failures ALWAYS demotes the task to needs_work,
//     including from in_review (spec TABLE 3).
//   - honest flows unchanged: all_pass → in_review → accept works, including
//     the fix-then-re-verify loop after a failure.

import { describe, it, expect, afterEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';

import { createRepo, runTorchpass, gitSync, setupTask, writeReport } from '../helpers.js';

const repos: string[] = [];
async function freshRepo(): Promise<string> {
  const dir = await createRepo('torchpass-accept-after-fail-');
  repos.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of repos.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('accept refuses to bind a failed verify verdict', () => {
  it('FAILS to accept when the latest verify verdict is has_failures (task was in_review from an earlier pass)', async () => {
    const repoDir = await freshRepo();
    await setupTask(repoDir, 'T-0001', ['src/**'], [
      { id: 'scope', type: 'diff_scope', allow: ['src/**'] },
      { id: 'secrets', type: 'no_secrets' },
    ]);
    runTorchpass(['task', 'ready', 'T-0001'], repoDir);
    gitSync('git add -A && git commit -m "ready" --allow-empty', repoDir);

    // Pass 1: honest commit verifies ALL_PASS → status in_review.
    gitSync('git checkout -b torchpass/T-0001-test', repoDir);
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    await writeFile(path.join(repoDir, 'src/impl.ts'), 'export const impl = () => 1;\n');
    gitSync('git add -A && git commit -m "worker output"', repoDir);
    await writeReport(repoDir, 'T-0001', ['src/impl.ts']);
    gitSync('git checkout main', repoDir);
    const v1 = runTorchpass(['verify', 'T-0001'], repoDir);
    expect(v1.code, 'VERIFY_DIAG stdout<<' + v1.stdout + '>> stderr<<' + v1.stderr + '>>').toBe(0);
    expect(v1.stdout).toContain('ALL_PASS');
    gitSync('git add -A && git commit -m "ledger: verify pass" --allow-empty', repoDir);

    // Pass 2: the rework reintroduces a secret-pattern string → HAS_FAILURES.
    gitSync('git checkout torchpass/T-0001-test', repoDir);
    await writeFile(
      path.join(repoDir, 'src/impl.ts'),
      'export const impl = () => 1;\nexport const keyId = "AKIAQZ3V7N2KX9PQM4RT";\n',
    );
    gitSync('git add -A && git commit -m "rework (leaks a key)"', repoDir);
    await writeReport(repoDir, 'T-0001', ['src/impl.ts']);
    const failingHead = gitSync('git rev-parse HEAD', repoDir);
    gitSync('git checkout main', repoDir);
    const v2 = runTorchpass(['verify', 'T-0001'], repoDir);
    expect(v2.code).toBe(6);
    expect(v2.stdout).toContain('HAS_FAILURES');
    gitSync('git add -A && git commit -m "ledger: verify fail" --allow-empty', repoDir);

    // The exploit: accept still bound the failing head.
    const a = runTorchpass(['accept', 'T-0001'], repoDir);
    expect(a.code).toBe(4);
    // Honest refusal: the replay fix demotes to needs_work, so the status gate
    // fires (the verdict gate would also refuse, even under --override).
    expect(a.stderr).toMatch(/needs_work|has_failures/);

    // And the ledger must not carry an accepted event for the failing head.
    const ledgerText = await readFile(path.join(repoDir, 'project-memory/ledger.jsonl'), 'utf8');
    const events = ledgerText.split('\n').filter(l => l.length > 0).map(l => JSON.parse(l) as Record<string, unknown>);
    expect(events.find(e => e.type === 'accepted')).toBeUndefined();
    void failingHead;
  }, 60_000);

  it('accept works again after the fix is verified (all_pass)', async () => {
    const repoDir = await freshRepo();
    await setupTask(repoDir, 'T-0001', ['src/**'], [
      { id: 'scope', type: 'diff_scope', allow: ['src/**'] },
      { id: 'secrets', type: 'no_secrets' },
    ]);
    runTorchpass(['task', 'ready', 'T-0001'], repoDir);
    gitSync('git add -A && git commit -m "ready" --allow-empty', repoDir);

    gitSync('git checkout -b torchpass/T-0001-test', repoDir);
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    await writeFile(path.join(repoDir, 'src/impl.ts'), 'export const impl = () => 1;\n');
    gitSync('git add -A && git commit -m "worker output"', repoDir);
    await writeReport(repoDir, 'T-0001', ['src/impl.ts']);
    gitSync('git checkout main', repoDir);
    const v1 = runTorchpass(['verify', 'T-0001'], repoDir);
    expect(v1.code, 'VERIFY_DIAG stdout<<' + v1.stdout + '>> stderr<<' + v1.stderr + '>>').toBe(0);
    gitSync('git add -A && git commit -m "ledger: verify pass" --allow-empty', repoDir);

    // Break it: failing re-verify (needs_work after fix).
    gitSync('git checkout torchpass/T-0001-test', repoDir);
    await writeFile(
      path.join(repoDir, 'src/impl.ts'),
      'export const impl = () => 1;\nexport const keyId = "AKIAQZ3V7N2KX9PQM4RT";\n',
    );
    gitSync('git add -A && git commit -m "rework (leaks a key)"', repoDir);
    await writeReport(repoDir, 'T-0001', ['src/impl.ts']);
    gitSync('git checkout main', repoDir);
    const v2 = runTorchpass(['verify', 'T-0001'], repoDir);
    expect(v2.code).toBe(6);
    gitSync('git add -A && git commit -m "ledger: verify fail" --allow-empty', repoDir);

    // Refuses while the latest verdict is a failure...
    const a1 = runTorchpass(['accept', 'T-0001'], repoDir);
    expect(a1.code).toBe(4);

    // ...then the honest fix: remove the leak, re-verify ALL_PASS, accept.
    gitSync('git checkout torchpass/T-0001-test', repoDir);
    await writeFile(path.join(repoDir, 'src/impl.ts'), 'export const impl = () => 1;\n');
    gitSync('git add -A && git commit -m "rework: remove the leak"', repoDir);
    await writeReport(repoDir, 'T-0001', ['src/impl.ts']);
    const fixedHead = gitSync('git rev-parse HEAD', repoDir);
    gitSync('git checkout main', repoDir);
    const v3 = runTorchpass(['verify', 'T-0001'], repoDir);
    expect(v3.code).toBe(0);
    expect(v3.stdout).toContain('ALL_PASS');
    gitSync('git add -A && git commit -m "ledger: verify fixed" --allow-empty', repoDir);

    const a2 = runTorchpass(['accept', 'T-0001'], repoDir);
    expect(a2.code).toBe(0);
    expect(a2.stdout).toContain(fixedHead.slice(0, 12));
  }, 60_000);
});
