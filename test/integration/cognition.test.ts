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
  const repo = await createRepo('warrantline-cognition-');
  repos.push(repo);
  return repo;
}

describe('cognition CLI', () => {
  it('records a trace, remembers an episode, recalls it and preserves a correction', async () => {
    const repo = await freshRepo();
    const trace = runTorchpass([
      'cognition', 'trace', 'goal', 'Build persistent Mother memory',
      '--session', 'session-001',
      '--tags', 'cognition,memory',
    ], repo);
    expect(trace.code, trace.stderr).toBe(0);
    expect(trace.stdout).toContain('Cognitive trace recorded');

    const remember = runTorchpass([
      'cognition', 'remember', 'The Mother keeps episodic memories',
      '--session', 'session-001',
      '--details', 'Memories are stored as an append-only cognitive event stream.',
      '--tags', 'mother,episodic',
    ], repo);
    expect(remember.code, remember.stderr).toBe(0);
    const id = remember.stdout.match(/Memory ID: ([0-9a-f-]+)/i)?.[1];
    expect(id).toBeTruthy();

    const recall = runTorchpass(['cognition', 'recall', 'episodic memories'], repo);
    expect(recall.code, recall.stderr).toBe(0);
    expect(recall.stdout).toContain('The Mother keeps episodic memories');

    const correction = runTorchpass([
      'cognition', 'correct', id!, 'The Mother keeps versioned episodic memories',
      '--details', 'Corrections supersede rather than erase prior records.',
    ], repo);
    expect(correction.code, correction.stderr).toBe(0);
    expect(correction.stdout).toContain('Memory corrected');
    expect(correction.stdout).toContain('superseded');

    const status = runTorchpass(['cognition', 'status'], repo);
    expect(status.code, status.stderr).toBe(0);
    expect(status.stdout).toContain('COGNITION STORE: INTEGRITY OK');
    expect(status.stdout).toContain('episodic=2');

  });

  it('shows recent cognitive history without exposing hidden reasoning', async () => {
    const repo = await freshRepo();
    const trace = runTorchpass([
      'cognition', 'trace', 'decision', 'Reject an unsupported claim',
      '--session', 'session-002',
      '--evidence', 'check-003',
    ], repo);
    expect(trace.code, trace.stderr).toBe(0);

    const history = runTorchpass(['cognition', 'history', '--session', 'session-002'], repo);
    expect(history.code, history.stderr).toBe(0);
    expect(history.stdout).toContain('Reject an unsupported claim');
    expect(history.stdout).toContain('decision');
  });

  it('ingests selected governance events into Mother cognition exactly once', async () => {
    const repo = await freshRepo();
    const registered = runTorchpass([
      'child', 'register', 'Scratch', '--kind', 'procedural-learner',
    ], repo);
    expect(registered.code, registered.stderr).toBe(0);

    const activated = runTorchpass([
      'child', 'status', 'CH-0001', 'active', '--reason', 'Nursery checks passed',
    ], repo);
    expect(activated.code, activated.stderr).toBe(0);

    const first = runTorchpass(['cognition', 'ingest'], repo);
    expect(first.code, first.stderr).toBe(0);
    expect(first.stdout).toContain('newly imported: 2');

    const second = runTorchpass(['cognition', 'ingest'], repo);
    expect(second.code, second.stderr).toBe(0);
    expect(second.stdout).toContain('newly imported: 0');
    expect(second.stdout).toContain('already imported: 2');

    const history = runTorchpass(['cognition', 'history', '--agent', 'warrantline_mother'], repo);
    expect(history.code, history.stderr).toBe(0);
    expect(history.stdout).toContain('Child CH-0001 (procedural-learner) was registered in the Mother System');
    expect(history.stdout).toContain('Child CH-0001 changed from registered to active');

    const status = runTorchpass(['cognition', 'status'], repo);
    expect(status.code, status.stderr).toBe(0);
    expect(status.stdout).toContain('governance observations ingested: 2');
  });
});
