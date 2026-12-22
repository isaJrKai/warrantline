import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { correctMemory, listMemories, recallMemories, rememberMemory } from '../../src/memory/episodic.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'warrantline-memory-'));
  roots.push(root);
  return root;
}

describe('persistent episodic memory', () => {
  it('stores and retrieves an experience using deterministic lexical search', async () => {
    const root = await freshRoot();
    const saved = await rememberMemory(root, {
      summary: 'Verification failed because required evidence was missing',
      details: 'The Mother should request reproducible evidence before accepting a proposal.',
      sessionId: 'session-001',
      tags: ['verification', 'evidence'],
    });

    const matches = await recallMemories(root, 'missing verification evidence', {
      agentId: 'warrantline_mother',
    });
    expect(matches[0]?.memory.memoryId).toBe(saved.memoryId);
    expect(matches[0]?.score).toBeGreaterThan(0);
  });

  it('preserves a correction as a new memory and supersedes the old record', async () => {
    const root = await freshRoot();
    const original = await rememberMemory(root, {
      summary: 'The first experiment used ten examples',
      sessionId: 'session-001',
    });
    const corrected = await correctMemory(root, original.memoryId, {
      summary: 'The corrected experiment used twelve examples',
      details: 'The original count was a transcription error.',
    });

    const all = await listMemories(root, { includeSuperseded: true });
    expect(all).toHaveLength(2);
    expect(all.find(memory => memory.memoryId === original.memoryId)?.status).toBe('superseded');
    expect(all.find(memory => memory.memoryId === original.memoryId)?.supersededBy).toBe(corrected.memoryId);
    expect(all.find(memory => memory.memoryId === corrected.memoryId)?.status).toBe('active');

    const active = await recallMemories(root, 'twelve examples');
    expect(active).toHaveLength(1);
    expect(active[0]?.memory.memoryId).toBe(corrected.memoryId);
  });

  it('does not allow a memory to be superseded twice', async () => {
    const root = await freshRoot();
    const original = await rememberMemory(root, {
      summary: 'An initial memory',
      sessionId: 'session-001',
    });
    await correctMemory(root, original.memoryId, { summary: 'A corrected memory' });
    await expect(correctMemory(root, original.memoryId, {
      summary: 'An unauthorized second replacement',
    })).rejects.toThrow(/active cognitive memory not found/);
  });
});
