import { describe, expect, it } from 'vitest';
import type { LedgerEvent } from '../../src/core/schemas.js';
import { evaluateWombContract, parseWombContract, replayWombContracts } from '../../src/core/womb.js';

const contract = parseWombContract({
  ir_version: 'womb-ir/0.1',
  contract_id: 'scratch-transform',
  version: '0.1.0',
  child_id: 'CH-0001',
  name: 'Scratch integer transform',
  purpose: 'Check the input and output contract for a deterministic Scratch procedure.',
  implementation: { language: 'python', entrypoint: 'scratch.py' },
  interface: {
    input: { media_type: 'application/json' },
    output: { media_type: 'application/json' },
  },
  contracts: {
    requires: [{ id: 'x-is-integer', path: 'x', op: 'type', expected: 'integer' }],
    ensures: [
      { id: 'result-is-integer', path: 'result', op: 'type', expected: 'integer' },
      { id: 'result-at-least-three', path: 'result', op: 'min', expected: 3 },
    ],
    invariants: [{ id: 'trace-present', path: 'trace', op: 'non_empty' }],
  },
});

describe('Womb IR 0.1', () => {
  it('validates language-neutral metadata and declarative input/output assertions', () => {
    const results = evaluateWombContract(contract, { x: 2, trace: ['double'] }, { result: 4, trace: ['double'] });
    expect(results).toHaveLength(5);
    expect(results.every(item => item.passed)).toBe(true);
  });

  it('reports failed preconditions, postconditions and invariants without evaluating code', () => {
    const results = evaluateWombContract(contract, { x: '2', trace: [] }, { result: 1 });
    expect(results.filter(item => !item.passed).map(item => item.phase + ':' + item.id)).toEqual([
      'requires:x-is-integer',
      'ensures:result-at-least-three',
      'invariants.input:trace-present',
      'invariants.output:trace-present',
    ]);
  });

  it('treats integer values as valid JSON numbers and ignores object key order', () => {
    const parsed = parseWombContract({
      ...contract,
      contracts: {
        requires: [{ id: 'payload-type', path: 'payload', op: 'type', expected: 'number' }],
        ensures: [{ id: 'payload-equal', path: 'payload', op: 'equals', expected: { b: 2, a: 1 } }],
        invariants: [],
      },
    });
    const results = evaluateWombContract(parsed, { payload: 4 }, { payload: { a: 1, b: 2 } });
    expect(results.every(item => item.passed)).toBe(true);
  });

  it('rejects unsafe property paths and unsupported contract extensions', () => {
    expect(() => parseWombContract({
      ...contract,
      contracts: { requires: [{ id: 'bad-path', path: '__proto__.x', op: 'exists' }], ensures: [], invariants: [] },
    })).toThrow();
    expect(() => parseWombContract({ ...contract, arbitrary_executor: 'eval' })).toThrow();
  });

  it('replays registered contracts and requires verifications to bind to a prior immutable hash', () => {
    const events: LedgerEvent[] = [
      { v: 1, id: 'e-000001', ts: '2026-12-18T10:00:00.000Z', type: 'child_registered', child_id: 'CH-0001', name: 'Scratch', kind: 'procedural-learner' },
      { v: 1, id: 'e-000002', ts: '2026-12-18T10:01:00.000Z', type: 'child_status_changed', child_id: 'CH-0001', from: 'registered', to: 'active', reason: 'Nursery checks passed' },
      {
        v: 1, id: 'e-000003', ts: '2026-12-18T10:02:00.000Z', type: 'womb_contract_registered',
        child_id: 'CH-0001', contract_id: 'scratch-transform', version: '0.1.0',
        file: '.womb/contracts/scratch.json', contract_sha256: 'a'.repeat(64), language: 'python',
        entrypoint: 'scratch.py', entrypoint_sha256: 'b'.repeat(64), rules: 5,
      },
      {
        v: 1, id: 'e-000004', ts: '2026-12-18T10:03:00.000Z', type: 'womb_contract_verified',
        child_id: 'CH-0001', contract_id: 'scratch-transform', version: '0.1.0',
        contract_sha256: 'a'.repeat(64), observed_contract_sha256: 'a'.repeat(64),
        observed_entrypoint_sha256: 'b'.repeat(64), input_sha256: 'c'.repeat(64),
        output_sha256: 'd'.repeat(64), integrity_ok: true, passed: true,
        checks: 5, failed_rules: [], checker_version: 'womb-ir-checker/0.1.0',
      },
    ];
    const registrations = replayWombContracts(events);
    expect(registrations).toHaveLength(1);
    expect(registrations[0]).toMatchObject({ contractId: 'scratch-transform', sha256: 'a'.repeat(64) });
    expect(() => replayWombContracts(events.slice(0, 3))).not.toThrow();
    const forged = events.map(event => event.type === 'womb_contract_verified'
      ? { ...event, passed: false } : event);
    expect(() => replayWombContracts(forged)).toThrow(/inconsistent pass\/fail verdict/);
  });

  it('rejects contract registration before a child is active', () => {
    const events: LedgerEvent[] = [
      { v: 1, id: 'e-000001', ts: '2026-12-18T10:00:00.000Z', type: 'child_registered', child_id: 'CH-0001', name: 'Scratch', kind: 'procedural-learner' },
      {
        v: 1, id: 'e-000002', ts: '2026-12-18T10:01:00.000Z', type: 'womb_contract_registered',
        child_id: 'CH-0001', contract_id: 'scratch-transform', version: '0.1.0',
        file: '.womb/contracts/scratch.json', contract_sha256: 'a'.repeat(64), language: 'python',
        entrypoint: 'scratch.py', entrypoint_sha256: 'b'.repeat(64), rules: 1,
      },
    ];
    expect(() => replayWombContracts(events)).toThrow(/inactive child/);
  });
});
