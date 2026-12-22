import { describe, expect, it } from 'vitest';
import type { LedgerEvent } from '../../src/core/schemas.js';
import { replayLineageRegistrations } from '../../src/core/lineage.js';

const registered: LedgerEvent = {
  v: 1, id: 'e-000001', ts: '2026-12-22T10:00:00.000Z',
  type: 'child_registered', child_id: 'CH-0001', name: 'Scratch', kind: 'procedural-learner',
};
const active: LedgerEvent = {
  v: 1, id: 'e-000002', ts: '2026-12-22T10:01:00.000Z',
  type: 'child_status_changed', child_id: 'CH-0001',
  from: 'registered', to: 'active', reason: 'Nursery checks passed',
};
const rootManifest = {
  v: 1, id: 'e-000003', ts: '2026-12-22T10:02:00.000Z',
  type: 'lineage_manifest_registered',
  child_id: 'CH-0001', creation_event_id: 'e-000001',
  agent_id: 'agent_00000000-0000-4000-8000-000000000001',
  artifact_digest: 'sha256:' + 'a'.repeat(64),
  manifest_sha256: 'b'.repeat(64),
  signer_key_id: 'c'.repeat(64),
  issued_at: '2026-12-22T10:02:00.000Z',
  not_before: '2026-12-22T10:02:00.000Z',
  expires_at: '2027-01-01T00:00:00.000Z',
  parents: [],
} satisfies LedgerEvent;

describe('ledger-backed AI lineage', () => {
  it('replays a registered root manifest bound to a child registration event', () => {
    const [record] = replayLineageRegistrations([registered, active, rootManifest]);
    expect(record).toMatchObject({
      childId: 'CH-0001',
      creationEventId: 'e-000001',
      agentId: rootManifest.agent_id,
      artifactDigest: rootManifest.artifact_digest,
      manifestSha256: rootManifest.manifest_sha256,
    });
    expect(record?.revokedAt).toBeUndefined();
  });

  it('requires an active registered child and the exact child_registered event', () => {
    expect(() => replayLineageRegistrations([registered, rootManifest]))
      .toThrow(/not active/);
    const wrongEvent = { ...rootManifest, creation_event_id: 'e-000009' } satisfies LedgerEvent;
    expect(() => replayLineageRegistrations([registered, active, wrongEvent]))
      .toThrow(/invalid child registration event/);
  });

  it('rejects duplicate artifact identities', () => {
    expect(() => replayLineageRegistrations([
      registered, active, rootManifest,
      { ...rootManifest, id: 'e-000004' },
    ])).toThrow(/duplicate lineage manifest registration/);
  });

  it('requires parent artifacts to be registered and exact', () => {
    const childRegistered: LedgerEvent = {
      v: 1, id: 'e-000004', ts: '2026-12-22T10:03:00.000Z',
      type: 'child_registered', child_id: 'CH-0002', name: 'Scratch child', kind: 'procedural-learner',
    };
    const childActive: LedgerEvent = {
      v: 1, id: 'e-000005', ts: '2026-12-22T10:04:00.000Z',
      type: 'child_status_changed', child_id: 'CH-0002',
      from: 'registered', to: 'active', reason: 'Child checks passed',
    };
    const childManifest = {
      ...rootManifest,
      id: 'e-000006',
      ts: '2026-12-22T10:05:00.000Z',
      child_id: 'CH-0002',
      creation_event_id: 'e-000004',
      agent_id: 'agent_00000000-0000-4000-8000-000000000002',
      artifact_digest: 'sha256:' + 'd'.repeat(64),
      parents: [{
        agent_id: rootManifest.agent_id,
        child_id: 'CH-0001',
        artifact_digest: rootManifest.artifact_digest,
      }],
    } satisfies LedgerEvent;
    const history = [registered, active, rootManifest, childRegistered, childActive, childManifest];
    const child = replayLineageRegistrations(history).find(record => record.agentId === childManifest.agent_id);
    expect(child?.parents).toEqual([{
      agentId: rootManifest.agent_id,
      childId: 'CH-0001',
      artifactDigest: rootManifest.artifact_digest,
    }]);

    const badParent = {
      ...childManifest,
      id: 'e-000006',
      parents: [{ ...childManifest.parents[0]!, artifact_digest: 'sha256:' + 'e'.repeat(64) }],
    } satisfies LedgerEvent;
    expect(() => replayLineageRegistrations([
      registered, active, rootManifest, childRegistered, childActive, badParent,
    ])).toThrow(/parent binding mismatch/);
  });

  it('rejects missing and revoked parents', () => {
    const childRegistered: LedgerEvent = {
      v: 1, id: 'e-000004', ts: '2026-12-22T10:03:00.000Z',
      type: 'child_registered', child_id: 'CH-0002', name: 'Scratch child', kind: 'procedural-learner',
    };
    const childActive: LedgerEvent = {
      v: 1, id: 'e-000005', ts: '2026-12-22T10:04:00.000Z',
      type: 'child_status_changed', child_id: 'CH-0002',
      from: 'registered', to: 'active', reason: 'Child checks passed',
    };
    const childManifest: LedgerEvent = {
      ...rootManifest,
      id: 'e-000006',
      ts: '2026-12-22T10:05:00.000Z',
      child_id: 'CH-0002',
      creation_event_id: 'e-000004',
      agent_id: 'agent_00000000-0000-4000-8000-000000000002',
      parents: [{
        agent_id: rootManifest.agent_id,
        child_id: 'CH-0001',
        artifact_digest: rootManifest.artifact_digest,
      }],
    } satisfies LedgerEvent;
    expect(() => replayLineageRegistrations([
      registered, active, childRegistered, childActive, childManifest,
    ])).toThrow(/unknown or revoked parent/);

    const revoked: LedgerEvent = {
      v: 1, id: 'e-000004', ts: '2026-12-22T10:03:00.000Z',
      type: 'lineage_manifest_revoked', agent_id: rootManifest.agent_id, reason: 'Parent compromised',
    };
    expect(() => replayLineageRegistrations([
      registered, active, rootManifest, revoked, childRegistered, childActive, childManifest,
    ])).toThrow(/unknown or revoked parent/);
  });

  it('records revocation as immutable history and refuses duplicate or premature revocations', () => {
    const revoked: LedgerEvent = {
      v: 1, id: 'e-000004', ts: '2026-12-22T10:03:00.000Z',
      type: 'lineage_manifest_revoked', agent_id: rootManifest.agent_id, reason: 'Key compromise reported',
    };
    const [record] = replayLineageRegistrations([registered, active, rootManifest, revoked]);
    expect(record?.revokedAt).toBe(revoked.ts);
    expect(record?.revocationReason).toBe('Key compromise reported');
    expect(() => replayLineageRegistrations([registered, active, revoked])).toThrow(/precedes manifest registration/);
    expect(() => replayLineageRegistrations([registered, active, rootManifest, revoked, {
      ...revoked, id: 'e-000005',
    }])).toThrow(/duplicate lineage revocation/);
  });

  it('refuses manifests issued after their parent expiry or extending parent expiry', () => {
    const parent = {
      ...rootManifest,
      expires_at: '2026-12-22T10:06:00.000Z',
    } satisfies LedgerEvent;
    const childRegistered: LedgerEvent = {
      v: 1, id: 'e-000004', ts: '2026-12-22T10:03:00.000Z',
      type: 'child_registered', child_id: 'CH-0002', name: 'Scratch child', kind: 'procedural-learner',
    };
    const childActive: LedgerEvent = {
      v: 1, id: 'e-000005', ts: '2026-12-22T10:04:00.000Z',
      type: 'child_status_changed', child_id: 'CH-0002',
      from: 'registered', to: 'active', reason: 'Child checks passed',
    };
    const child: LedgerEvent = {
      ...rootManifest,
      id: 'e-000006',
      child_id: 'CH-0002',
      creation_event_id: 'e-000004',
      agent_id: 'agent_00000000-0000-4000-8000-000000000002',
      parents: [{
        agent_id: rootManifest.agent_id,
        child_id: 'CH-0001',
        artifact_digest: rootManifest.artifact_digest,
      }],
      issued_at: '2026-12-22T10:05:00.000Z',
      not_before: '2026-12-22T10:05:00.000Z',
      expires_at: '2026-12-22T10:07:00.000Z',
    } satisfies LedgerEvent;
    expect(() => replayLineageRegistrations([
      registered, active, parent, childRegistered, childActive, child,
    ])).toThrow(/expiry exceeds parent grant/);
  });
});
