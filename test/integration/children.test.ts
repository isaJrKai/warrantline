import { afterEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { createRepo, runTorchpass } from '../helpers.js';

const repos: string[] = [];

afterEach(async () => {
  for (const repo of repos.splice(0)) {
    await rm(repo, { recursive: true, force: true });
  }
});

async function freshRepo(): Promise<string> {
  const repo = await createRepo('warrantline-child-');
  repos.push(repo);
  return repo;
}

describe('child registry CLI', () => {
  it('registers, lists and shows a child using the event ledger', async () => {
    const repo = await freshRepo();
    const created = runTorchpass([
      'child', 'register', 'Scratch',
      '--kind', 'procedural-learner',
      '--description', 'First computational child',
    ], repo);

    expect(created.code, created.stderr).toBe(0);
    expect(created.stdout).toContain('CH-0001');

    const listed = runTorchpass(['child', 'list'], repo);
    expect(listed.code, listed.stderr).toBe(0);
    expect(listed.stdout).toContain('Scratch');
    expect(listed.stdout).toContain('registered');

    const shown = runTorchpass(['child', 'show', 'CH-0001'], repo);
    expect(shown.code, shown.stderr).toBe(0);
    expect(shown.stdout).toContain('procedural-learner');
    expect(shown.stdout).toContain('First computational child');
  });

  it('enforces valid lifecycle transitions and makes archived children terminal', async () => {
    const repo = await freshRepo();
    const created = runTorchpass(['child', 'register', 'Scratch', '--kind', 'procedural-learner'], repo);
    expect(created.code, created.stderr).toBe(0);

    const active = runTorchpass([
      'child', 'status', 'CH-0001', 'active', '--reason', 'Nursery checks passed',
    ], repo);
    expect(active.code, active.stderr).toBe(0);
    expect(active.stdout).toContain('active');

    const suspended = runTorchpass([
      'child', 'status', 'CH-0001', 'suspended', '--reason', 'Paused for inspection',
    ], repo);
    expect(suspended.code, suspended.stderr).toBe(0);

    const resumed = runTorchpass([
      'child', 'status', 'CH-0001', 'active', '--reason', 'Inspection completed',
    ], repo);
    expect(resumed.code, resumed.stderr).toBe(0);

    const archived = runTorchpass([
      'child', 'status', 'CH-0001', 'archived', '--reason', 'Lifecycle closed',
    ], repo);
    expect(archived.code, archived.stderr).toBe(0);

    const forbidden = runTorchpass([
      'child', 'status', 'CH-0001', 'active', '--reason', 'Attempt to reactivate',
    ], repo);
    expect(forbidden.code).not.toBe(0);
    expect(forbidden.stderr).toContain('archived children are terminal');
  });

  it('rejects unknown children and invalid kinds', async () => {
    const repo = await freshRepo();
    const unknown = runTorchpass(['child', 'show', 'CH-9999'], repo);
    expect(unknown.code).not.toBe(0);

    const invalid = runTorchpass(['child', 'register', 'Broken', '--kind', '../escape'], repo);
    expect(invalid.code).not.toBe(0);
  });
});
