import { readCognitiveEvents } from './store.js';
import { replayMemories } from '../memory/episodic.js';
import type { CognitiveEvent, CognitiveMemoryType } from './schema.js';

export interface CognitiveSnapshot {
  eventCount: number;
  eventKinds: Record<string, number>;
  memoryCount: number;
  activeMemoryCount: number;
  supersededMemoryCount: number;
  ingestedLedgerEventCount: number;
  memoryCounts: Record<CognitiveMemoryType, number>;
  latestEvent: Pick<CognitiveEvent, 'event_id' | 'occurred_at' | 'agent_id' | 'kind' | 'summary' | 'hash'> | null;
}

/**
 * Read the cognitive subsystem through its authoritative event stream.
 * Memory is a derived view; the append-only event log remains the source of truth.
 */
export async function getCognitionSnapshot(repoRoot: string): Promise<CognitiveSnapshot> {
  const events = await readCognitiveEvents(repoRoot);
  const memories = replayMemories(events);
  const eventKinds: Record<string, number> = {};
  const memoryCounts: Record<CognitiveMemoryType, number> = {
    episodic: 0,
    semantic: 0,
    procedural: 0,
  };

  for (const event of events) {
    eventKinds[event.kind] = (eventKinds[event.kind] ?? 0) + 1;
  }
  for (const memory of memories) {
    memoryCounts[memory.type]++;
  }

  const activeMemoryCount = memories.filter(memory => memory.status === 'active').length;
  const latest = events[events.length - 1];

  return {
    eventCount: events.length,
    eventKinds,
    memoryCount: memories.length,
    activeMemoryCount,
    supersededMemoryCount: memories.length - activeMemoryCount,
    ingestedLedgerEventCount: events.filter(event => event.source_ledger_event_id !== undefined).length,
    memoryCounts,
    latestEvent: latest
      ? {
          event_id: latest.event_id,
          occurred_at: latest.occurred_at,
          agent_id: latest.agent_id,
          kind: latest.kind,
          summary: latest.summary,
          hash: latest.hash,
        }
      : null,
  };
}

/** Shared, non-sensitive summary for the CLI and read-only MCP interface. */
export function formatCognitionSnapshot(snapshot: CognitiveSnapshot): string {
  const eventKinds = Object.entries(snapshot.eventKinds)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => kind + '=' + count)
    .join(', ') || 'none recorded';

  const memories = [
    'episodic=' + snapshot.memoryCounts.episodic,
    'semantic=' + snapshot.memoryCounts.semantic,
    'procedural=' + snapshot.memoryCounts.procedural,
  ].join(', ');

  const lines = [
    'COGNITION STORE: INTEGRITY OK',
    'events: ' + snapshot.eventCount,
    'event kinds: ' + eventKinds,
    'memories: ' + snapshot.activeMemoryCount + ' active / ' + snapshot.memoryCount + ' total (' + snapshot.supersededMemoryCount + ' superseded)',
    'memory types: ' + memories,
    'governance observations ingested: ' + snapshot.ingestedLedgerEventCount,
  ];

  if (snapshot.latestEvent) {
    lines.push(
      'latest: ' + snapshot.latestEvent.occurred_at + ' ' + snapshot.latestEvent.kind +
      ' [' + snapshot.latestEvent.agent_id + '] ' + snapshot.latestEvent.summary,
      'latest event hash: ' + snapshot.latestEvent.hash,
    );
  } else {
    lines.push('latest: none');
  }

  return lines.join('\n');
}
