import type { LedgerEvent } from './schemas.js';
import { ChildStatusSchema, type ChildStatus } from './schemas.js';

export interface ChildRecord {
  childId: string;
  name: string;
  kind: string;
  description?: string;
  status: ChildStatus;
  registeredAt: string;
  updatedAt: string;
  statusReason?: string;
}

const ALLOWED_TRANSITIONS: Record<ChildStatus, readonly ChildStatus[]> = {
  registered: ['active', 'suspended', 'archived'],
  active: ['suspended', 'archived'],
  suspended: ['active', 'archived'],
  archived: [],
};

export function canTransitionChild(from: ChildStatus, to: ChildStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * Rebuild the child registry from the append-only ledger.
 * The ledger is the source of truth; no mutable child-status database exists.
 * Invalid or conflicting lifecycle history fails closed.
 */
export function replayChildren(events: LedgerEvent[]): ChildRecord[] {
  const children = new Map<string, ChildRecord>();

  for (const event of events) {
    if (event.type === 'child_registered') {
      if (children.has(event.child_id)) {
        throw new Error('duplicate child registration in ledger: ' + event.child_id);
      }
      children.set(event.child_id, {
        childId: event.child_id,
        name: event.name,
        kind: event.kind,
        description: event.description,
        status: 'registered',
        registeredAt: event.ts,
        updatedAt: event.ts,
      });
      continue;
    }

    if (event.type === 'child_status_changed') {
      const child = children.get(event.child_id);
      if (!child) {
        throw new Error('child status event precedes registration: ' + event.child_id);
      }
      if (child.status !== event.from) {
        throw new Error(
          'child lifecycle history mismatch for ' + event.child_id +
          ': expected from=' + child.status + ', recorded from=' + event.from,
        );
      }
      if (!canTransitionChild(event.from, event.to)) {
        throw new Error(
          'invalid child lifecycle transition for ' + event.child_id +
          ': ' + event.from + ' -> ' + event.to,
        );
      }
      child.status = event.to;
      child.updatedAt = event.ts;
      child.statusReason = event.reason;
    }
  }

  return [...children.values()].sort((a, b) => a.childId.localeCompare(b.childId));
}
