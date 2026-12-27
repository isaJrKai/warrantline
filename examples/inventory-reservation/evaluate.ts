import { verdict, type Verdict } from '../../src/core/verdicts.js';

export interface InventoryEvidencePacket {
  schema_version: 1;
  packet_id: string;
  issued_at: string;
  subject: { sku: string; reservation_id: string; idempotency_key: string; expected_quantity_before: number; expected_quantity_after: number };
  system_of_record: {
    reservation: { reservation_id: string; sku: string; idempotency_key: string; status: 'reserved' | 'cancelled' } | null;
    movements: Array<{ movement_id: string; reservation_id: string; sku: string; idempotency_key: string; quantity_delta: number; quantity_before: number; quantity_after: number; committed: boolean }>;
    snapshots: Array<{ snapshot_id: string; observed_at: string; sku: string; quantity: number; source: 'inventory_projection' }>;
  };
}
export interface EvidenceCheck { id: string; result: 'pass' | 'fail' | 'skip'; reason: string }
export interface InventoryVerdict { verdict: Verdict; checks: EvidenceCheck[]; evidence_packet_id: string }

export function evaluateEvidence(packet: InventoryEvidencePacket): InventoryVerdict {
  const { subject, system_of_record: records } = packet;
  const checks: EvidenceCheck[] = [];
  const reservation = records.reservation;
  checks.push(reservation && reservation.reservation_id === subject.reservation_id && reservation.sku === subject.sku &&
    reservation.idempotency_key === subject.idempotency_key && reservation.status === 'reserved'
    ? { id: 'reservation_committed', result: 'pass', reason: 'Authoritative reservation record matches the requested operation.' }
    : { id: 'reservation_committed', result: reservation ? 'fail' : 'skip', reason: reservation ? 'Reservation record contradicts the requested operation.' : 'No authoritative reservation record is available.' });

  const movements = records.movements.filter(m => m.reservation_id === subject.reservation_id || m.idempotency_key === subject.idempotency_key);
  if (movements.length === 0) {
    checks.push({ id: 'single_stock_movement', result: 'skip', reason: 'No committed stock movement is available; the effect cannot be established.' });
    checks.push({ id: 'quantity_reconciles', result: 'skip', reason: 'Quantity reconciliation requires an authoritative movement record.' });
  } else if (movements.length > 1) {
    checks.push({ id: 'single_stock_movement', result: 'fail', reason: `Expected one movement for the idempotency key; found ${movements.length}.` });
    checks.push({ id: 'quantity_reconciles', result: 'fail', reason: 'Multiple movements exist for one reservation operation.' });
  } else {
    const movement = movements[0]!;
    const matches = movement.committed && movement.sku === subject.sku && movement.reservation_id === subject.reservation_id &&
      movement.idempotency_key === subject.idempotency_key && movement.quantity_delta === -1 &&
      movement.quantity_before === subject.expected_quantity_before && movement.quantity_after === subject.expected_quantity_after;
    checks.push(matches
      ? { id: 'single_stock_movement', result: 'pass', reason: 'Exactly one committed movement records the expected one-unit decrement.' }
      : { id: 'single_stock_movement', result: 'fail', reason: 'The movement is uncommitted or does not match the expected operation.' });
    const finalSnapshot = records.snapshots.filter(s => s.sku === subject.sku).sort((a, b) => a.observed_at.localeCompare(b.observed_at)).at(-1);
    if (!finalSnapshot) checks.push({ id: 'quantity_reconciles', result: 'skip', reason: 'No authoritative final inventory snapshot is available.' });
    else checks.push(finalSnapshot.quantity === subject.expected_quantity_after && movement.quantity_after === finalSnapshot.quantity
      ? { id: 'quantity_reconciles', result: 'pass', reason: 'Final inventory snapshot agrees with the committed movement.' }
      : { id: 'quantity_reconciles', result: 'fail', reason: `Expected final quantity ${subject.expected_quantity_after}; authoritative snapshot reports ${finalSnapshot.quantity}.` });
  }
  return { verdict: verdict(checks), checks, evidence_packet_id: packet.packet_id };
}
