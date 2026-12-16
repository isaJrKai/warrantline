// Phase H (H5) — integration: risk tagging, routing advisory, verification
// records, and the high-risk accept gate (S7).
//
// The whole mechanism sits behind harness_adapter: with the flag OFF, accept
// behaves exactly as before (regression guarantee).

import { describe, it, expect } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRepo, runTorchpass, gitSync, setupTask, writeReport } from '../helpers.js';
async function flagOn(repo: string): Promise<void> {
  runTorchpass(['harness', 'enable'], repo);
}

function validRecord(
  taskId: string,
  verifiedCommit: string,
  opts: { model?: string; reviewer?: string; testResult?: 'pass' | 'fail' } = {},
): string {
  return JSON.stringify({
    task: taskId,
    verified_commit: verifiedCommit,
    model_used: opts.model ?? 'cheap-model',
    reviewer_model: opts.reviewer ?? 'strong-model',
    tests: [{ name: 'suite', result: opts.testResult ?? 'pass' }],
    date: '2025-01-01T00:00:00.000Z',
    open_concerns: '',
  }, null, 2) + '\n';
}

/** Standard worker flow up to (but not including) accept. */
async function flowToReview(repo: string, taskId: string, risk?: 'high'): Promise<void> {
  await setupTask(repo, taskId, ['src/**'], [{ id: 'scope', type: 'diff_scope', allow: ['src/**'] }]);
  if (risk) {
    // add risk to the task frontmatter (task new --risk equivalent)
    const p = path.join(repo, 'project-memory/tasks', `${taskId}.md`);
    const text = await import('node:fs/promises').then(fs => fs.readFile(p, 'utf8'));
    const withRisk = text.replace('touches:', `risk: ${risk}\ntouches:`);
    await import('node:fs/promises').then(fs => fs.writeFile(p, withRisk));
    gitSync('git add -A && git commit -qm "risk tag"', repo);
  }
  runTorchpass(['task', 'ready', taskId], repo);
  // Commit the ledger changes from task ready BEFORE branching — otherwise
  // project-memory/ledger.jsonl lands in the worker diff and breaks diff_scope.
  gitSync('git add -A && git commit -qm "task ready"', repo);
  const branch = `torchpass/${taskId}-w1`;
  gitSync(`git checkout -qb ${branch}`, repo);
  await mkdir(path.join(repo, 'src'), { recursive: true });
  await writeFile(path.join(repo, 'src', 'feature.ts'), 'export const x = 1;\n', 'utf8');
  gitSync('git add -A && git commit -qm work', repo);
  await writeReport(repo, taskId, ['src/feature.ts'], { branch });
  runTorchpass(['verify', taskId], repo);
}

describe('risk tagging + routing advisory (advisory only)', () => {
  it('task new --risk writes the risk field; show appends the routing advisory when the flag is on', async () => {
    const repo = await createRepo('h5-risk-');
    const r = runTorchpass(['task', 'new', 'Payments flow', '--touches', 'src/pay/**', '--risk', 'high'], repo);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('verification record');
    const taskText = await import('node:fs/promises').then(fs => fs.readFile(path.join(repo, 'project-memory/tasks/T-0001.md'), 'utf8'));
    expect(taskText).toContain('risk: high');

    // flag off → no advisory block
    const off = runTorchpass(['task', 'show', 'T-0001'], repo);
    expect(off.stdout).not.toContain('wrrntline routing advisory');

    await flagOn(repo);
    const on = runTorchpass(['task', 'show', 'T-0001'], repo);
    expect(on.stdout).toContain('wrrntline routing advisory');
    expect(on.stdout).toContain('route to a tier: high model');
    expect(on.stdout).toContain('OWNER-DECISION: fill models.yaml tiers');
  });

  it('invalid --risk values are rejected', async () => {
    const repo = await createRepo('h5-badrisk-');
    const r = runTorchpass(['task', 'new', 'X', '--touches', 'src/**', '--risk', 'extreme'], repo);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--risk must be high | medium | low');
  });
});

describe('high-risk accept gate (S7)', () => {
  it('flag OFF: high-risk task accepts as before (no verification record needed)', async () => {
    const repo = await createRepo('h5-off-');
    await flowToReview(repo, 'T-0001', 'high');
    const r = runTorchpass(['accept', 'T-0001'], repo);
    expect(r.code).toBe(0); // gate skipped — harness_adapter is off
  });

  it('flag ON: accept refuses without a verification record; wrong-task/self-reviewed/failing records rejected; valid record passes', async () => {
    const repo = await createRepo('h5-gate-');
    await flagOn(repo);
    await flowToReview(repo, 'T-0001', 'high');
    const verifiedCommit = gitSync('git rev-parse HEAD', repo);

    // 1) no record → refuse
    const blocked = runTorchpass(['accept', 'T-0001'], repo);
    expect(blocked.code).toBe(4);
    expect(blocked.stderr).toContain('high-risk gate');
    expect(blocked.stderr).toContain('no verification record');

    // 2) record file named for T-0001 but containing another task's record → refuse
    await mkdir(path.join(repo, 'project-memory/verifications'), { recursive: true });
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'), validRecord('T-0002', verifiedCommit));
    const wrongTask = runTorchpass(['accept', 'T-0001'], repo);
    expect(wrongTask.code).toBe(4);
    expect(wrongTask.stderr).toContain('is for T-0002, not T-0001');

    // 3) self-review (reviewer == model) → refuse
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'),
      validRecord('T-0001', verifiedCommit, { model: 'same-model', reviewer: 'same-model' }));
    const selfReview = runTorchpass(['accept', 'T-0001'], repo);
    expect(selfReview.code).toBe(4);
    expect(selfReview.stderr).toContain('cross-model review violated');

    // 4) no passing test → refuse
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'),
      validRecord('T-0001', verifiedCommit, { testResult: 'fail' }));
    const failing = runTorchpass(['accept', 'T-0001'], repo);
    expect(failing.code).toBe(4);
    expect(failing.stderr).toContain('verification record');

    // 5) a record for a different commit cannot approve this worker diff
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'),
      validRecord('T-0001', 'f'.repeat(40)));
    const staleReview = runTorchpass(['accept', 'T-0001'], repo);
    expect(staleReview.code).toBe(4);
    expect(staleReview.stderr).toContain('latest verified commit');

    // 6) valid record (different reviewer, passing tests) → accept succeeds
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'), validRecord('T-0001', verifiedCommit));
    const ok = runTorchpass(['accept', 'T-0001'], repo);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toMatch(/accepted/i);
  }, 30_000);

  it('fails closed when the harness marker path is damaged (ENOTDIR)', async () => {
    const repo = await createRepo('h5-flag-io-');
    await flagOn(repo);
    await flowToReview(repo, 'T-0001', 'high');

    // Simulate filesystem corruption after enablement. Windows can report a
    // child lookup under a regular file as ENOENT, not ENOTDIR; checking each
    // parent directory explicitly must reject it on every supported OS.
    await rm(path.join(repo, '.baton/harness'), { recursive: true, force: true });
    await writeFile(path.join(repo, '.baton/harness'), 'not a directory');

    const result = runTorchpass(['accept', 'T-0001'], repo);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('harness marker path parent is not a directory');
    expect(result.stdout).not.toMatch(/accepted/i);
  }, 30_000);

  it('medium-risk tasks are NOT gated (advisory routing only)', async () => {
    const repo = await createRepo('h5-medium-');
    await flagOn(repo);
    await flowToReview(repo, 'T-0001');
    const r = runTorchpass(['accept', 'T-0001'], repo);
    expect(r.code).toBe(0);
  });
});

describe('torchpass done G8 — high-risk verification records at closeout', () => {
  it('flag ON: done reports G8 fail for a high-risk task without a record; passes with one', async () => {
    const repo = await createRepo('h5-g8-');
    await flagOn(repo);
    await flowToReview(repo, 'T-0001', 'high');
    const verifiedCommit = gitSync('git rev-parse HEAD', repo);
    runTorchpass(['accept', 'T-0001', '--override', 'test'], repo); // needs override? T-0001 is in_review → plain accept works... but no record → blocked
    // accept was blocked (no record) — put the task through with a record
    await mkdir(path.join(repo, 'project-memory/verifications'), { recursive: true });
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'), validRecord('T-0001', verifiedCommit));
    const accepted = runTorchpass(['accept', 'T-0001'], repo);
    expect(accepted.code).toBe(0);

    // now remove the record → G8 must fail
    await import('node:fs/promises').then(fs => fs.rm(path.join(repo, 'project-memory/verifications/T-0001.json')));
    gitSync('git add -A && git commit -qm "remove record"', repo);
    const d1 = runTorchpass(['done', '--json'], repo);
    expect(d1.stdout).toContain('"id": "G8"');
    expect(d1.stdout).toContain('"pass": false');

    // A review record for a different commit must still fail closeout.
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'),
      validRecord('T-0001', 'e'.repeat(40)));
    const stale = runTorchpass(['done', '--json'], repo);
    expect(stale.stdout).toContain('latest verified commit');

    // Restore evidence for the exact verified commit → G8 passes.
    await writeFile(path.join(repo, 'project-memory/verifications/T-0001.json'), validRecord('T-0001', verifiedCommit));
    const d2 = runTorchpass(['done', '--json'], repo);
    expect(d2.stdout).toContain('"id": "G8"');
    expect(d2.stdout).toContain('all verified');
  }, 60_000);

  it('flag OFF: G8 reports the gate as skipped, not failed', async () => {
    const repo = await createRepo('h5-g8off-');
    await flowToReview(repo, 'T-0001', 'high');
    runTorchpass(['accept', 'T-0001'], repo);
    const d = runTorchpass(['done', '--json'], repo);
    expect(d.stdout).toContain('harness_adapter OFF');
  });
});
