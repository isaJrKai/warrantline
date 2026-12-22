import { randomUUID } from 'node:crypto';
import { open, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { sha256Sync } from '../io/hash.js';
import { withLock } from '../io/lock.js';
import { CognitiveEventSchema, CognitiveTraceKindSchema } from './schema.js';
import type { CognitiveEvent, CognitiveEventDraft, CognitiveTraceKind } from './schema.js';

const COGNITION_LOG = path.join('project-memory', 'cognition', 'events.jsonl');
const MAX_LINE_BYTES = 64 * 1024;

export function cognitiveLogPath(repoRoot: string): string {
  return path.join(repoRoot, COGNITION_LOG);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
}

function hashEvent(event: Omit<CognitiveEvent, 'hash'>): string {
  return sha256Sync(canonicalJson(event));
}

export async function readCognitiveEvents(repoRoot: string): Promise<CognitiveEvent[]> {
  let contents: string;
  try {
    contents = await readFile(cognitiveLogPath(repoRoot), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const lines = contents.split('\n').filter(line => line.length > 0);
  const events: CognitiveEvent[] = [];
  let previousHash = '';

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
      throw new Error('cognitive log line exceeds 64KB at line ' + (index + 1));
    }

    let raw: unknown;
    try {
      raw = JSON.parse(line) as unknown;
    } catch {
      throw new Error('cognitive log contains malformed JSON at line ' + (index + 1));
    }

    const parsed = CognitiveEventSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error('cognitive log schema error at line ' + (index + 1) + ': ' + parsed.error.issues[0]!.message);
    }

    const event = parsed.data;
    if (event.sequence !== index + 1) {
      throw new Error('cognitive log sequence mismatch at line ' + (index + 1));
    }
    if (event.previous_hash !== previousHash) {
      throw new Error('cognitive log hash chain is broken at event ' + event.event_id);
    }
    const { hash, ...unsigned } = event;
    if (hashEvent(unsigned) !== hash) {
      throw new Error('cognitive log hash mismatch at event ' + event.event_id);
    }

    events.push(event);
    previousHash = event.hash;
  }

  return events;
}

export async function appendCognitiveEvents(
  repoRoot: string,
  drafts: CognitiveEventDraft[],
  validate?: (events: CognitiveEvent[]) => void,
): Promise<CognitiveEvent[]> {
  if (drafts.length === 0) return [];

  const logPath = cognitiveLogPath(repoRoot);
  await mkdir(path.dirname(logPath), { recursive: true });
  // withLock coordinates with other Warrantline writers through the existing
  // repository lock. Ensure its parent exists even in a minimally initialized repo.
  await mkdir(path.join(repoRoot, '.baton'), { recursive: true });

  return withLock(repoRoot, async () => {
    const current = await readCognitiveEvents(repoRoot);
    let previousHash = current[current.length - 1]?.hash ?? '';
    const created: CognitiveEvent[] = [];

    for (const draft of drafts) {
      const base = {
        ...draft,
        schema_version: 1 as const,
        event_id: randomUUID(),
        sequence: current.length + created.length + 1,
        previous_hash: previousHash,
      };
      // Normalize through the schema before hashing: trim transforms must be
      // identical when the event is later read and replayed.
      const normalized = CognitiveEventSchema.parse({
        ...base,
        hash: '0'.repeat(64),
      });
      const { hash: placeholderHash, ...unsigned } = normalized;
      void placeholderHash;
      const event = CognitiveEventSchema.parse({
        ...unsigned,
        hash: hashEvent(unsigned),
      });
      const line = JSON.stringify(event);
      if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
        throw new Error('cognitive event exceeds the 64KB line limit');
      }
      created.push(event);
      previousHash = event.hash;
    }

    const combined = [...current, ...created];
    validate?.(combined);

    const handle = await open(logPath, 'a');
    try {
      await handle.writeFile(created.map(event => JSON.stringify(event)).join('\n') + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }

    return created;
  });
}

export interface CognitiveTraceInput {
  kind: CognitiveTraceKind;
  summary: string;
  sessionId: string;
  agentId?: string;
  details?: string;
  tags?: string[];
  evidenceRefs?: string[];
  occurredAt?: string;
}

export async function recordCognitiveTrace(
  repoRoot: string,
  input: CognitiveTraceInput,
): Promise<CognitiveEvent> {
  const kind = CognitiveTraceKindSchema.parse(input.kind);
  const [event] = await appendCognitiveEvents(repoRoot, [{
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    session_id: input.sessionId,
    agent_id: input.agentId ?? 'warrantline_mother',
    kind,
    summary: input.summary,
    ...(input.details !== undefined ? { details: input.details } : {}),
    tags: input.tags ?? [],
    evidence_refs: input.evidenceRefs ?? [],
  }]);
  if (!event) throw new Error('cognitive trace was not written');
  return event;
}
