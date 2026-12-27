import { describe, expect, it } from 'vitest';
import sample from '../../examples/inventory-reservation/evidence-packet.json';
import { evaluateEvidence, type InventoryEvidencePacket } from '../../examples/inventory-reservation/evaluate.js';

function packet(): InventoryEvidencePacket { return structuredClone(sample) as InventoryEvidencePacket; }

describe('synthetic inventory reservation evidence', () => {
  it('verifies one committed unit decrement from authoritative records', () => {
    const result = evaluateEvidence(packet());
    expect(result.verdict).toBe('all_pass');
    expect(result.checks.every(check => check.result === 'pass')).toBe(true);
  });
  it('fails when one idempotency key has duplicate stock movements', () => {
    const evidence = packet();
    evidence.system_of_record.movements.push({ ...evidence.system_of_record.movements[0]!, movement_id: 'MOV-DEMO-9002' });
    const result = evaluateEvidence(evidence);
    expect(result.verdict).toBe('has_failures');
    expect(result.checks.find(check => check.id === 'single_stock_movement')?.result).toBe('fail');
  });
  it('returns incomplete when the committed movement is missing', () => {
    const evidence = packet(); evidence.system_of_record.movements = [];
    const result = evaluateEvidence(evidence);
    expect(result.verdict).toBe('incomplete');
    expect(result.checks.find(check => check.id === 'single_stock_movement')?.result).toBe('skip');
  });
  it('returns incomplete when the final inventory snapshot is missing', () => {
    const evidence = packet(); evidence.system_of_record.snapshots = [];
    const result = evaluateEvidence(evidence);
    expect(result.verdict).toBe('incomplete');
    expect(result.checks.find(check => check.id === 'quantity_reconciles')?.result).toBe('skip');
  });
  it('fails when final quantity contradicts the committed movement', () => {
    const evidence = packet(); evidence.system_of_record.snapshots[1]!.quantity = 8;
    expect(evaluateEvidence(evidence).verdict).toBe('has_failures');
  });
  it('selects the latest snapshot by observation time, not array order', () => {\n    const evidence = packet();\n    evidence.system_of_record.snapshots.reverse();\n    expect(evaluateEvidence(evidence).verdict).toBe('all_pass');\n  });\n  it('replays deterministically for an independent second reviewer', () => {
    const evidence = packet();
    expect(evaluateEvidence(structuredClone(evidence))).toEqual(evaluateEvidence(evidence));
  });
  it('does not use worker trace or self-reported success as evidence', () => {
    const evidence = packet() as InventoryEvidencePacket & { worker_trace?: unknown; worker_claim?: string };
    evidence.worker_trace = { says: 'success' }; evidence.worker_claim = 'reservation succeeded';
    expect(evaluateEvidence(evidence).verdict).toBe('all_pass');
  });
}
