import { randomUUID } from 'node:crypto';
import { appendCognitiveEvents, readCognitiveEvents } from '../cognition/store.js';
import { CognitiveMemoryTypeSchema } from '../cognition/schema.js';
import type { CognitiveEvent, CognitiveMemoryType } from '../cognition/schema.js';

export interface MemoryRecord {
  memoryId: string;
  type: CognitiveMemoryType;
  agentId: string;
  sessionId: string;
  createdAt: string;
  summary: string;
  details?: string;
  tags: string[];
  evidenceRefs: string[];
  confidence?: number;
  status: 'active' | 'superseded';
  supersededBy?: string;
}

export interface RememberInput {
  summary: string;
  sessionId: string;
  agentId?: string;
  type?: CognitiveMemoryType;
  details?: string;
  tags?: string[];
  evidenceRefs?: string[];
  confidence?: number;
  occurredAt?: string;
}

function toMemory(event: CognitiveEvent): MemoryRecord {
  if (event.kind !== 'memory_written' || !event.memory_id || !event.memory_type) {
    throw new Error('event is not a complete memory record');
  }
  return {
    memoryId: event.memory_id,
    type: event.memory_type,
    agentId: event.agent_id,
    sessionId: event.session_id,
    createdAt: event.occurred_at,
    summary: event.summary,
    ...(event.details !== undefined ? { details: event.details } : {}),
    tags: event.tags,
    evidenceRefs: event.evidence_refs,
    ...(event.confidence !== undefined ? { confidence: event.confidence } : {}),
    status: 'active',
  };
}

/** Rebuild memory state from the cognitive event stream; no mutable memory index is authoritative. */
export function replayMemories(events: CognitiveEvent[]): MemoryRecord[] {
  const memories = new Map<string, MemoryRecord>();

  for (const event of events) {
    if (event.kind !== 'memory_written') continue;
    const memory = toMemory(event);
    if (memories.has(memory.memoryId)) {
      throw new Error('duplicate cognitive memory ID: ' + memory.memoryId);
    }

    if (event.supersedes_memory_id) {
      const prior = memories.get(event.supersedes_memory_id);
      if (!prior) {
        throw new Error('memory correction references an unknown prior memory: ' + event.supersedes_memory_id);
      }
      if (prior.status !== 'active') {
        throw new Error('memory correction references an already superseded memory: ' + event.supersedes_memory_id);
      }
      if (prior.agentId !== memory.agentId) {
        throw new Error('memory correction cannot change another agent\'s memory');
      }
      prior.status = 'superseded';
      prior.supersededBy = memory.memoryId;
    }

    memories.set(memory.memoryId, memory);
  }

  return [...memories.values()].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt) || a.memoryId.localeCompare(b.memoryId),
  );
}

export async function rememberMemory(repoRoot: string, input: RememberInput): Promise<MemoryRecord> {
  const memoryId = randomUUID();
  const agentId = input.agentId ?? 'warrantline_mother';
  const [event] = await appendCognitiveEvents(repoRoot, [{
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    session_id: input.sessionId,
    agent_id: agentId,
    kind: 'memory_written',
    summary: input.summary,
    ...(input.details !== undefined ? { details: input.details } : {}),
    tags: input.tags ?? [],
    evidence_refs: input.evidenceRefs ?? [],
    memory_id: memoryId,
    memory_type: input.type ?? 'episodic',
    ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
  }], events => {
    replayMemories(events);
  });

  if (!event) throw new Error('memory was not written');
  return toMemory(event);
}

export async function correctMemory(
  repoRoot: string,
  memoryId: string,
  input: { summary: string; details?: string; tags?: string[]; evidenceRefs?: string[]; sessionId?: string },
): Promise<MemoryRecord> {
  const current = replayMemories(await readCognitiveEvents(repoRoot));
  const prior = current.find(memory => memory.memoryId === memoryId && memory.status === 'active');
  if (!prior) throw new Error('active cognitive memory not found: ' + memoryId);

  const replacementId = randomUUID();
  const [event] = await appendCognitiveEvents(repoRoot, [{
    occurred_at: new Date().toISOString(),
    session_id: input.sessionId ?? prior.sessionId,
    agent_id: prior.agentId,
    kind: 'memory_written',
    summary: input.summary,
    ...(input.details !== undefined ? { details: input.details } : {}),
    tags: input.tags ?? prior.tags,
    evidence_refs: input.evidenceRefs ?? prior.evidenceRefs,
    memory_id: replacementId,
    memory_type: prior.type,
    ...(prior.confidence !== undefined ? { confidence: prior.confidence } : {}),
    supersedes_memory_id: memoryId,
  }], events => {
    replayMemories(events);
  });

  if (!event) throw new Error('memory correction was not written');
  return toMemory(event);
}

export interface RecallOptions {
  agentId?: string;
  type?: CognitiveMemoryType;
  limit?: number;
}

export interface MemoryMatch {
  memory: MemoryRecord;
  score: number;
}

function tokens(value: string): Set<string> {
  return new Set((value.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) ?? [])
    .filter(token => token.length > 1));
}

/** Deterministic lexical retrieval for Phase 0; intentionally no embeddings or network calls. */
export async function recallMemories(
  repoRoot: string,
  query: string,
  options: RecallOptions = {},
): Promise<MemoryMatch[]> {
  if (options.type !== undefined) CognitiveMemoryTypeSchema.parse(options.type);
  const queryText = query.trim().toLowerCase();
  const queryTokens = tokens(queryText);
  if (queryTokens.size === 0) throw new Error('recall query must contain at least one searchable term');

  const limit = options.limit ?? 8;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('recall limit must be an integer between 1 and 50');
  }

  const memories = replayMemories(await readCognitiveEvents(repoRoot))
    .filter(memory => memory.status === 'active')
    .filter(memory => options.agentId === undefined || memory.agentId === options.agentId)
    .filter(memory => options.type === undefined || memory.type === options.type);

  const matches: MemoryMatch[] = [];
  for (const memory of memories) {
    const summaryTokens = tokens(memory.summary);
    const detailTokens = tokens(memory.details ?? '');
    const tagTokens = tokens(memory.tags.join(' '));
    let score = 0;
    for (const token of queryTokens) {
      if (summaryTokens.has(token)) score += 3;
      if (tagTokens.has(token)) score += 2;
      if (detailTokens.has(token)) score += 1;
    }
    const haystack = [memory.summary, memory.details ?? '', ...memory.tags].join(' ').toLowerCase();
    if (haystack.includes(queryText)) score += 2;
    if (score > 0) matches.push({ memory, score });
  }

  return matches.sort((a, b) =>
    b.score - a.score ||
    b.memory.createdAt.localeCompare(a.memory.createdAt) ||
    a.memory.memoryId.localeCompare(b.memory.memoryId),
  ).slice(0, limit);
}

export async function listMemories(
  repoRoot: string,
  options: { agentId?: string; includeSuperseded?: boolean } = {},
): Promise<MemoryRecord[]> {
  return replayMemories(await readCognitiveEvents(repoRoot))
    .filter(memory => options.agentId === undefined || memory.agentId === options.agentId)
    .filter(memory => options.includeSuperseded === true || memory.status === 'active');
}
