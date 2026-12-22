import type { LedgerEvent } from './schemas.js';

export interface LineageLedgerRecord {
  childId: string;
  creationEventId: string;
  agentId: string;
  artifactDigest: string;
  manifestSha256: string;
  signerKeyId: string;
  issuedAt: string;
  notBefore: string;
  expiresAt: string;
  parents: { agentId: string; childId: string; artifactDigest: string }[];
  registeredAt: string;
  revokedAt?: string;
  revocationReason?: string;
}

/**
 * Rebuild manifest registrations and revocations from the append-only ledger.
 * Parents must already be registered, which prevents dangling or forward links.
 */
export function replayLineageRegistrations(events: LedgerEvent[]): LineageLedgerRecord[] {
  const childStatuses = new Map<string, string>();
  const childRegistrationEvents = new Map<string, string>();
  const records = new Map<string, LineageLedgerRecord>();

  for (const event of events) {
    if (event.type === 'child_registered') {
      if (childStatuses.has(event.child_id)) {
        throw new Error('duplicate child registration: ' + event.child_id);
      }
      childStatuses.set(event.child_id, 'registered');
      childRegistrationEvents.set(event.child_id, event.id);
      continue;
    }

    if (event.type === 'child_status_changed') {
      const current = childStatuses.get(event.child_id);
      if (!current || current !== event.from) {
        throw new Error('lineage history has a stale child lifecycle reference: ' + event.child_id);
      }
      childStatuses.set(event.child_id, event.to);
      continue;
    }

    if (event.type === 'lineage_manifest_registered') {
      if (records.has(event.agent_id)) {
        throw new Error('duplicate lineage manifest registration: ' + event.agent_id);
      }
      if (childStatuses.get(event.child_id) !== 'active') {
        throw new Error('lineage manifest registered for a child that is not active: ' + event.child_id);
      }
      if (childRegistrationEvents.get(event.child_id) !== event.creation_event_id) {
        throw new Error('lineage manifest has an invalid child registration event reference: ' + event.child_id);
      }

      const seenParents = new Set<string>();
      for (const parent of event.parents) {
        if (seenParents.has(parent.agent_id)) {
          throw new Error('lineage registration repeats parent: ' + parent.agent_id);
        }
        seenParents.add(parent.agent_id);
        const parentRecord = records.get(parent.agent_id);
        if (!parentRecord || parentRecord.revokedAt) {
          throw new Error('lineage registration references an unknown or revoked parent: ' + parent.agent_id);
        }
        if (parentRecord.childId !== parent.child_id || parentRecord.artifactDigest !== parent.artifact_digest) {
          throw new Error('lineage registration parent binding mismatch: ' + parent.agent_id);
        }
        if (Date.parse(event.issued_at) < Date.parse(parentRecord.notBefore)
          || Date.parse(event.issued_at) >= Date.parse(parentRecord.expiresAt)) {
          throw new Error('lineage child issued outside parent validity: ' + parent.agent_id);
        }
        if (Date.parse(event.expires_at) > Date.parse(parentRecord.expiresAt)) {
          throw new Error('lineage child expiry exceeds parent grant: ' + parent.agent_id);
        }
      }

      records.set(event.agent_id, {
        childId: event.child_id,
        creationEventId: event.creation_event_id,
        agentId: event.agent_id,
        artifactDigest: event.artifact_digest,
        manifestSha256: event.manifest_sha256,
        signerKeyId: event.signer_key_id,
        issuedAt: event.issued_at,
        notBefore: event.not_before,
        expiresAt: event.expires_at,
        parents: event.parents.map(parent => ({
          agentId: parent.agent_id,
          childId: parent.child_id,
          artifactDigest: parent.artifact_digest,
        })),
        registeredAt: event.ts,
      });
      continue;
    }

    if (event.type === 'lineage_manifest_revoked') {
      const record = records.get(event.agent_id);
      if (!record) {
        throw new Error('lineage revocation precedes manifest registration: ' + event.agent_id);
      }
      if (record.revokedAt) {
        throw new Error('duplicate lineage revocation: ' + event.agent_id);
      }
      record.revokedAt = event.ts;
      record.revocationReason = event.reason;
    }
  }

  return [...records.values()].sort((a, b) => a.agentId.localeCompare(b.agentId));
}
