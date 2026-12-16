import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  executionEnvelopeSchema,
  validateExecutionEnvelope,
  workRequestDraftSchema,
} from '../src/app/core/workspace.contracts';

const FIXED_NOW = new Date('2026-12-12T08:00:00.000Z');
const PRINCIPAL_ID = 'user-123';
const digest = 'a'.repeat(64);

function validEnvelope(now: Date = FIXED_NOW): unknown {
  return {
    requestId: 'b7aee90d-57c5-482c-8e13-cc5ce0fdb17d',
    repositoryId: '123456',
    branch: 'main',
    operation: 'repository.inspect',
    planDigest: digest,
    approval: {
      approvalId: '8c8c7ca1-f63c-4f52-a59c-7e1c6e7e6e51',
      principalId: PRINCIPAL_ID,
      repositoryId: '123456',
      branch: 'main',
      operation: 'repository.inspect',
      planDigest: digest,
      approvedAt: new Date(now.getTime() - 60_000).toISOString(),
      expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    },
  };
}

describe('Warrantline workspace contracts', () => {
  it('accepts a bounded plain-language request draft', () => {
    const result = workRequestDraftSchema.safeParse({
      summary: 'Inspect my application for security problems.',
      intent: 'inspect',
    });
    assert.equal(result.success, true);
  });

  it('rejects empty or overlong requests', () => {
    assert.equal(workRequestDraftSchema.safeParse({
      summary: 'short',
      intent: 'inspect',
    }).success, false);

    assert.equal(workRequestDraftSchema.safeParse({
      summary: 'x'.repeat(2001),
      intent: 'inspect',
    }).success, false);
  });

  it('rejects fake command properties in a request draft', () => {
    assert.equal(workRequestDraftSchema.safeParse({
      summary: 'Inspect my application for security problems.',
      intent: 'inspect',
      command: 'Remove-Item -Recurse C:\\',
    }).success, false);
  });

  it('rejects unsupported operation names', () => {
    const input = validEnvelope() as Record<string, unknown>;
    input.operation = 'shell.execute';
    assert.equal(executionEnvelopeSchema.safeParse(input).success, false);
  });

  it('rejects shell command injection fields in an execution envelope', () => {
    const input = validEnvelope() as Record<string, unknown>;
    input.command = 'rm -rf /';
    assert.equal(executionEnvelopeSchema.safeParse(input).success, false);
  });

  it('allows an unexpired approval bound to the authenticated principal and exact plan', () => {
    const result = validateExecutionEnvelope(validEnvelope(), PRINCIPAL_ID, FIXED_NOW);
    assert.equal(result.allowed, true);
  });

  it('rejects an approval from a different principal', () => {
    const result = validateExecutionEnvelope(validEnvelope(), 'another-user', FIXED_NOW);
    assert.equal(result.allowed, false);
  });

  it('rejects an approval for a different branch', () => {
    const input = validEnvelope() as { approval: { branch: string } };
    input.approval.branch = 'release';
    const result = validateExecutionEnvelope(input, PRINCIPAL_ID, FIXED_NOW);
    assert.equal(result.allowed, false);
  });

  it('rejects an expired approval', () => {
    const input = validEnvelope() as { approval: { expiresAt: string } };
    input.approval.expiresAt = new Date(FIXED_NOW.getTime() - 1).toISOString();
    const result = validateExecutionEnvelope(input, PRINCIPAL_ID, FIXED_NOW);
    assert.equal(result.allowed, false);
  });

  it('rejects an approval bound to a different plan digest', () => {
    const input = validEnvelope() as { approval: { planDigest: string } };
    input.approval.planDigest = 'b'.repeat(64);
    const result = validateExecutionEnvelope(input, PRINCIPAL_ID, FIXED_NOW);
    assert.equal(result.allowed, false);
  });
});
