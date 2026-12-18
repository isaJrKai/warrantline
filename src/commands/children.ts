import {
  ChildKindSchema,
  ChildNameSchema,
  ChildDescriptionSchema,
  ChildIdSchema,
  ChildStatusSchema,
} from '../core/schemas.js';
import { canTransitionChild, replayChildren, type ChildRecord } from '../core/children.js';
import { assertOnBaseBranch } from '../io/branch-guard.js';
import { withLock } from '../io/lock.js';
import { appendLedger, nextEventId, readLedger } from '../services/ledger.js';

function nowIso(): string {
  return new Date().toISOString();
}

async function readChildren(repoRoot: string): Promise<ChildRecord[]> {
  const { events, malformed } = await readLedger(repoRoot);
  if (malformed.length > 0) {
    throw new Error(
      'cannot read child registry while ledger contains malformed line ' +
      malformed[0]!.line + '; run wrrntline doctor and reconcile the ledger first',
    );
  }
  return replayChildren(events);
}

function nextChildId(children: ChildRecord[]): string {
  const highest = children.reduce((max, child) => {
    const value = Number.parseInt(child.childId.slice(3), 10);
    return Number.isFinite(value) ? Math.max(max, value) : max;
  }, 0);
  const next = highest + 1;
  if (next > 9999) throw new Error('child ID space exhausted (CH-9999)');
  return 'CH-' + String(next).padStart(4, '0');
}

export interface RegisterChildOptions {
  name: string;
  kind: string;
  description?: string;
  allowBranch?: boolean;
  baseBranch?: string;
}

export async function registerChild(
  repoRoot: string,
  options: RegisterChildOptions,
): Promise<ChildRecord> {
  const name = ChildNameSchema.parse(options.name);
  const kind = ChildKindSchema.parse(options.kind);
  const description = options.description === undefined
    ? undefined
    : ChildDescriptionSchema.parse(options.description);

  await assertOnBaseBranch(repoRoot, options.baseBranch ?? 'main', {
    allowBranch: options.allowBranch,
  });

  return withLock(repoRoot, async () => {
    const { events, malformed } = await readLedger(repoRoot);
    if (malformed.length > 0) {
      throw new Error('cannot register a child while the ledger is malformed; run wrrntline doctor first');
    }

    const children = replayChildren(events);
    const childId = nextChildId(children);
    const eventId = await nextEventId(repoRoot);
    const ts = nowIso();

    await appendLedger(repoRoot, {
      v: 1,
      id: eventId,
      ts,
      type: 'child_registered',
      child_id: childId,
      name,
      kind,
      ...(description ? { description } : {}),
    });

    return {
      childId,
      name,
      kind,
      ...(description ? { description } : {}),
      status: 'registered',
      registeredAt: ts,
      updatedAt: ts,
    };
  });
}

export async function listChildren(repoRoot: string): Promise<ChildRecord[]> {
  return readChildren(repoRoot);
}

export async function showChild(repoRoot: string, childIdInput: string): Promise<ChildRecord> {
  const childId = ChildIdSchema.parse(childIdInput);
  const child = (await readChildren(repoRoot)).find(item => item.childId === childId);
  if (!child) {
    const err = new Error('child not found: ' + childId);
    (err as Error & { exitCode?: number }).exitCode = 3;
    throw err;
  }
  return child;
}

export async function setChildStatus(
  repoRoot: string,
  childIdInput: string,
  statusInput: string,
  reasonInput: string,
  options: { allowBranch?: boolean; baseBranch?: string } = {},
): Promise<ChildRecord> {
  const childId = ChildIdSchema.parse(childIdInput);
  const to = ChildStatusSchema.parse(statusInput);
  const reason = reasonInput.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new Error('reason must contain between 5 and 500 characters');
  }

  await assertOnBaseBranch(repoRoot, options.baseBranch ?? 'main', {
    allowBranch: options.allowBranch,
  });

  return withLock(repoRoot, async () => {
    const { events, malformed } = await readLedger(repoRoot);
    if (malformed.length > 0) {
      throw new Error('cannot change child status while the ledger is malformed; run wrrntline doctor first');
    }

    const current = replayChildren(events).find(item => item.childId === childId);
    if (!current) {
      const err = new Error('child not found: ' + childId);
      (err as Error & { exitCode?: number }).exitCode = 3;
      throw err;
    }
    if (!canTransitionChild(current.status, to)) {
      throw new Error(
        'child status transition refused: ' + current.status + ' -> ' + to +
        (current.status === 'archived' ? ' (archived children are terminal)' : ''),
      );
    }

    const eventId = await nextEventId(repoRoot);
    const ts = nowIso();
    await appendLedger(repoRoot, {
      v: 1,
      id: eventId,
      ts,
      type: 'child_status_changed',
      child_id: childId,
      from: current.status,
      to,
      reason,
    });

    return {
      ...current,
      status: to,
      updatedAt: ts,
      statusReason: reason,
    };
  });
}

export function formatChildren(children: ChildRecord[]): string {
  if (children.length === 0) return 'No children registered.';
  const rows = children.map(child => ({
    id: child.childId,
    name: child.name,
    kind: child.kind,
    status: child.status,
  }));
  const widths = {
    id: Math.max(7, ...rows.map(row => row.id.length)),
    name: Math.max(4, ...rows.map(row => row.name.length)),
    kind: Math.max(4, ...rows.map(row => row.kind.length)),
  };
  return [
    'ID'.padEnd(widths.id) + '  ' +
      'NAME'.padEnd(widths.name) + '  ' +
      'KIND'.padEnd(widths.kind) + '  STATUS',
    ...rows.map(row =>
      row.id.padEnd(widths.id) + '  ' +
      row.name.padEnd(widths.name) + '  ' +
      row.kind.padEnd(widths.kind) + '  ' + row.status,
    ),
  ].join('\n');
}

export function formatChild(child: ChildRecord): string {
  return [
    child.childId + ' — ' + child.name,
    '  kind: ' + child.kind,
    '  status: ' + child.status,
    '  registered: ' + child.registeredAt,
    '  updated: ' + child.updatedAt,
    ...(child.description ? ['  description: ' + child.description] : []),
    ...(child.statusReason ? ['  latest status reason: ' + child.statusReason] : []),
  ].join('\n');
}
