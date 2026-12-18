import { describe, expect, it } from 'vitest';
import type { LedgerEvent } from '../../src/core/schemas.js';
import { canTransitionChild, replayChildren } from '../../src/core/children.js';

const registered = {
  v: 1,
  id: 'e-000001',
  ts: '2026-12-18T10:00:00.000Z',
  type: 'child_registered',
  child_id: 'CH-0001',
  name: 'Scratch',
  kind: 'procedural-learner',
} satisfies LedgerEvent;

describe('child lifecycle replay', () => {
  it('creates a registered child from the ledger', () => {
    const [child] = replayChildren([registered]);
    expect(child).toMatchObject({
      childId: 'CH-0001',
      name: 'Scratch',
      kind: 'procedural-learner',
      status: 'registered',
    });
  });

  it('replays valid status changes in order', () => {
    const events: LedgerEvent[] = [
      registered,
      {
        v: 1, id: 'e-000002', ts: '2026-12-18T10:01:00.000Z',
        type: 'child_status_changed', child_id: 'CH-0001',
        from: 'registered', to: 'active', reason: 'Initial nursery checks passed',
      },
      {
        v: 1, id: 'e-000003', ts: '2026-12-18T10:02:00.000Z',
        type: 'child_status_changed', child_id: 'CH-0001',
        from: 'active', to: 'suspended', reason: 'Paused for review',
      },
    ];
    const [child] = replayChildren(events);
    expect(child?.status).toBe('suspended');
    expect(child?.statusReason).toBe('Paused for review');
  });

  it('rejects duplicate child registrations', () => {
    expect(() => replayChildren([registered, { ...registered, id: 'e-000002' }]))
      .toThrow(/duplicate child registration/);
  });

  it('rejects status changes before registration', () => {
    const event = {
      v: 1, id: 'e-000001', ts: '2026-12-18T10:00:00.000Z',
      type: 'child_status_changed', child_id: 'CH-0001',
      from: 'registered', to: 'active', reason: 'Initial checks passed',
    } satisfies LedgerEvent;
    expect(() => replayChildren([event])).toThrow(/precedes registration/);
  });

  it('rejects a forged or stale from-state', () => {
    const event = {
      v: 1, id: 'e-000002', ts: '2026-12-18T10:01:00.000Z',
      type: 'child_status_changed', child_id: 'CH-0001',
      from: 'active', to: 'suspended', reason: 'Pause for review',
    } satisfies LedgerEvent;
    expect(() => replayChildren([registered, event])).toThrow(/history mismatch/);
  });

  it('requires accepted task evidence before replaying a capability', () => {
    const active: LedgerEvent = {
      v: 1, id: 'e-000002', ts: '2026-12-18T10:01:00.000Z',
      type: 'child_status_changed', child_id: 'CH-0001',
      from: 'registered', to: 'active', reason: 'Nursery checks passed',
    };
    const capability: LedgerEvent = {
      v: 1, id: 'e-000004', ts: '2026-12-18T10:03:00.000Z',
      type: 'child_capability_recorded', child_id: 'CH-0001',
      capability: 'compose-affine-transform', task: 'T-0001',
      commit: 'abcdef1234567', note: 'Accepted composition implementation',
    };
    expect(() => replayChildren([registered, active, capability]))
      .toThrow(/lacks a preceding accepted task commit/);
    const accepted: LedgerEvent = {
      v: 1, id: 'e-000003', ts: '2026-12-18T10:02:00.000Z',
      type: 'accepted', task: 'T-0001', commit: 'abcdef1234567',
    };
    const [child] = replayChildren([registered, active, accepted, capability]);
    expect(child?.capabilities).toEqual([{
      capability: 'compose-affine-transform',
      taskId: 'T-0001',
      commit: 'abcdef1234567',
      note: 'Accepted composition implementation',
      recordedAt: '2026-12-18T10:03:00.000Z',
    }]);
  });

  it('makes archived terminal', () => {
    expect(canTransitionChild('active', 'archived')).toBe(true);
    expect(canTransitionChild('archived', 'active')).toBe(false);
    expect(canTransitionChild('archived', 'suspended')).toBe(false);
  });
});
