import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendCognitiveEvents, cognitiveLogPath, readCognitiveEvents, recordCognitiveTrace } from '../../src/cognition/store.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'warrantline-cognition-'));
  roots.push(root);
  return root;
}

describe('cognitive event store', () => {
  it('records structured traces in a separate, hash-chained stream', async () => {
    const root = await freshRoot();
    const first = await recordCognitiveTrace(root, {
      kind: 'observation',
      summary: 'A task produced a failed verification result',
      sessionId: 'session-001',
      evidenceRefs: ['event-12'],
    });
    const second = await recordCognitiveTrace(root, {
      kind: 'decision',
      summary: 'Do not accept work without passing evidence',
      sessionId: 'session-001',
      evidenceRefs: [first.event_id],
    });

    expect(first.sequence).toBe(1);
    expect(second.sequence).toBe(2);
    expect(second.previous_hash).toBe(first.hash);
    expect(await readCognitiveEvents(root)).toHaveLength(2);
    expect(cognitiveLogPath(root)).toContain(path.join('project-memory', 'cognition', 'events.jsonl'));
  });

  it('fails closed when an existing cognitive event has been modified', async () => {
    const root = await freshRoot();
    await recordCognitiveTrace(root, {
      kind: 'observation',
      summary: 'Original observation',
      sessionId: 'session-001',
    });

    const log = cognitiveLogPath(root);
    const contents = await readFile(log, 'utf8');
    await writeFile(log, contents.replace('Original observation', 'Changed observation'), 'utf8');

    await expect(readCognitiveEvents(root)).rejects.toThrow(/hash mismatch/);
    await expect(recordCognitiveTrace(root, {
      kind: 'reflection',
      summary: 'This append must not extend a corrupted stream',
      sessionId: 'session-001',
    })).rejects.toThrow(/hash mismatch/);
  });

  it('normalizes input before hashing so replay remains valid', async () => {
    const root = await freshRoot();
    const event = await recordCognitiveTrace(root, {
      kind: 'observation',
      summary: '  A whitespace-padded observation  ',
      sessionId: '  session-001  ',
      tags: ['  normalized-tag  '],
    });
    expect(event.summary).toBe('A whitespace-padded observation');
    expect(event.session_id).toBe('session-001');
    expect(event.tags).toEqual(['normalized-tag']);
    expect(await readCognitiveEvents(root)).toHaveLength(1);
  });

  it('validates appended event batches before writing them', async () => {
    const root = await freshRoot();
    await expect(appendCognitiveEvents(root, [{
      schema_version: 1,
      occurred_at: new Date().toISOString(),
      session_id: 'session-001',
      agent_id: 'warrantline_mother',
      kind: 'memory_written',
      summary: 'Missing required memory identity',
      tags: [],
      evidence_refs: [],
    } as never])).rejects.toThrow();
    expect(await readCognitiveEvents(root)).toHaveLength(0);
  });
});
