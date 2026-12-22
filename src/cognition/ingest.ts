import { readLedger } from '../io/ledger-file.js';
import { withLock } from '../io/lock.js';
import type { LedgerEvent } from '../core/schemas.js';
import { appendCognitiveEvents, readCognitiveEvents } from './store.js';
import type { CognitiveEventDraft } from './schema.js';

export interface CognitiveIngestResult {
  ledgerEventsScanned: number;
  supportedEvents: number;
  importedEvents: number;
  alreadyImportedEvents: number;
}

function observationFor(event: LedgerEvent): CognitiveEventDraft | null {
  let summary: string;
  switch (event.type) {
    case 'task_locked':
      summary = 'Task ' + event.task + ' was locked for verified work.';
      break;
    case 'verify_run':
      summary = 'Task ' + event.task + ' verification completed with verdict: ' + event.verdict + '.';
      break;
    case 'accepted':
      summary = 'Task ' + event.task + ' was accepted at commit ' + event.commit.slice(0, 12) + '.';
      break;
    case 'rejected':
      summary = 'Task ' + event.task + ' was rejected.';
      break;
    case 'claim_status':
      summary = 'Claim ' + event.claim_id + ' changed to ' + event.status + '.';
      break;
    case 'decision_status':
      summary = 'Decision ' + event.decision + ' changed from ' + event.from + ' to ' + event.to + '.';
      break;
    case 'child_registered':
      summary = 'Child ' + event.child_id + ' (' + event.kind + ') was registered in the Mother System.';
      break;
    case 'child_status_changed':
      summary = 'Child ' + event.child_id + ' changed from ' + event.from + ' to ' + event.to + '.';
      break;
    case 'child_capability_recorded':
      summary = 'Child ' + event.child_id + ' received accepted capability evidence for ' + event.capability + ' from task ' + event.task + '.';
      break;
    case 'lineage_manifest_registered':
      summary = 'Artifact lineage ' + event.agent_id + ' was registered for child ' + event.child_id + '.';
      break;
    case 'lineage_manifest_revoked':
      summary = 'Artifact lineage ' + event.agent_id + ' was revoked.';
      break;
    case 'womb_contract_verified':
      summary = 'Womb contract ' + event.contract_id + ' v' + event.version + ' verification ' + (event.passed && event.integrity_ok ? 'passed' : 'failed') + '.';
      break;
    default:
      return null;
  }

  const occurred = new Date(event.ts);
  if (!Number.isFinite(occurred.getTime())) {
    throw new Error('governance event has an invalid timestamp: ' + event.id);
  }

  return {
    occurred_at: occurred.toISOString(),
    session_id: 'warrantline-governance-ledger',
    agent_id: 'warrantline_mother',
    kind: 'observation',
    summary,
    tags: ['source:governance-ledger', 'ledger-type:' + event.type],
    evidence_refs: [event.id],
    source_ledger_event_id: event.id,
  };
}

/**
 * Project a conservative allowlist of authoritative governance events into
 * Mother's separate cognitive stream. The ledger is never modified and remains
 * authoritative. All selection and append work runs under the shared repo lock,
 * so repeated or concurrent ingests cannot duplicate source event references.
 */
export async function ingestGovernanceEvents(repoRoot: string): Promise<CognitiveIngestResult> {
  return withLock(repoRoot, async () => {
    const ledger = await readLedger(repoRoot);
    if (ledger.malformed.length > 0) {
      throw new Error('cannot ingest governance history while ledger contains malformed line ' + ledger.malformed[0]!.line);
    }

    const existing = await readCognitiveEvents(repoRoot);
    const alreadyImported = new Set(existing
      .map(event => event.source_ledger_event_id)
      .filter((value): value is string => value !== undefined));
    const supported = ledger.events.flatMap(event => {
      const draft = observationFor(event);
      return draft ? [{ event, draft }] : [];
    });
    const pending = supported.filter(item => !alreadyImported.has(item.event.id));

    const appended = pending.length === 0 ? [] : await appendCognitiveEvents(
      repoRoot,
      pending.map(item => item.draft),
      combined => {
        const seen = new Set<string>();
        for (const event of combined) {
          const sourceId = event.source_ledger_event_id;
          if (!sourceId) continue;
          if (seen.has(sourceId)) {
            throw new Error('duplicate governance source reference in cognitive history: ' + sourceId);
          }
          seen.add(sourceId);
        }
      },
    );

    return {
      ledgerEventsScanned: ledger.events.length,
      supportedEvents: supported.length,
      importedEvents: appended.length,
      alreadyImportedEvents: supported.length - pending.length,
    };
  });
}