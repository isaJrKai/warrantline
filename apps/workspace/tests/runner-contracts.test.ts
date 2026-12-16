import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RUNNER_BRANCHES,
  RUNNER_OPERATIONS,
  runnerExecutionResultSchema,
  runnerHealthSchema,
  runnerRequestSchema,
} from '../src/app/core/runner-contracts';

describe('Warrantline private runner contracts', () => {
  it('offers only a fixed catalogue of approved checks', () => {
    assert.deepEqual(
      RUNNER_OPERATIONS.map((operation) => operation.id),
      [
        'checks.typecheck',
        'checks.lint',
        'checks.network',
        'checks.architecture',
        'checks.cycles',
        'tests.language',
      ],
    );
  });

  it('accepts a known check on an available branch', () => {
    assert.equal(runnerRequestSchema.safeParse({
      operation: 'checks.typecheck',
      branch: 'main',
    }).success, true);
  });

  it('rejects arbitrary shell commands and unexpected fields', () => {
    assert.equal(runnerRequestSchema.safeParse({
      operation: 'checks.typecheck',
      branch: 'main',
      command: 'Remove-Item -Recurse C:\\',
    }).success, false);
  });

  it('rejects an unknown shell operation', () => {
    assert.equal(runnerRequestSchema.safeParse({
      operation: 'shell.execute',
      branch: 'main',
    }).success, false);
  });

  it('rejects branches outside the explicit branch list', () => {
    assert.equal(RUNNER_BRANCHES.includes('main'), true);
    assert.equal(runnerRequestSchema.safeParse({
      operation: 'checks.lint',
      branch: 'main; rm -rf /',
    }).success, false);
  });

  it('accepts only a well-formed runner health response', () => {
    assert.equal(runnerHealthSchema.safeParse({
      available: true,
      mode: 'allowlisted-checks',
    }).success, true);
    assert.equal(runnerHealthSchema.safeParse({
      available: true,
      mode: 'shell',
    }).success, false);
  });

  it('retains an incomplete result when network lockdown was not confirmed', () => {
    assert.equal(runnerExecutionResultSchema.safeParse({
      operation: 'checks.typecheck',
      branch: 'main',
      exitCode: 0,
      setupOutput: '',
      stdout: 'passed',
      stderr: '',
      networkDisabled: false,
      sandboxDisposed: true,
      completedAt: '2026-12-12T08:00:00.000Z',
    }).success, true);
  });

  it('rejects arbitrary properties in a runner result', () => {
    assert.equal(runnerExecutionResultSchema.safeParse({
      operation: 'checks.typecheck',
      branch: 'main',
      exitCode: 0,
      setupOutput: '',
      stdout: 'passed',
      stderr: '',
      networkDisabled: true,
      sandboxDisposed: true,
      completedAt: '2026-12-12T08:00:00.000Z',
      command: 'forged',
    }).success, false);
  });
});
