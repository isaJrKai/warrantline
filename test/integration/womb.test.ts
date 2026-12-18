import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRepo, runTorchpass } from '../helpers.js';

const repos: string[] = [];

afterEach(async () => {
  for (const repo of repos.splice(0)) await rm(repo, { recursive: true, force: true });
});

async function freshRepo(): Promise<string> {
  const repo = await createRepo('warrantline-womb-');
  repos.push(repo);
  return repo;
}

async function prepareContractRepo(repo: string) {
  await mkdir(path.join(repo, '.womb', 'contracts'), { recursive: true });
  await writeFile(path.join(repo, 'scratch.py'), 'def transform(x): return x * 2\\n');
  await writeFile(path.join(repo, '.womb', 'contracts', 'scratch.json'), JSON.stringify({
    ir_version: 'womb-ir/0.1',
    contract_id: 'scratch-transform',
    version: '0.1.0',
    child_id: 'CH-0001',
    name: 'Scratch transform',
    purpose: 'Check a deterministic integer transform at its JSON boundary.',
    implementation: { language: 'python', entrypoint: 'scratch.py' },
    interface: { input: { media_type: 'application/json' }, output: { media_type: 'application/json' } },
    contracts: {
      requires: [{ id: 'input-integer', path: 'x', op: 'type', expected: 'integer' }],
      ensures: [{ id: 'output-integer', path: 'result', op: 'type', expected: 'integer' },
                { id: 'output-minimum', path: 'result', op: 'min', expected: 0 }],
      invariants: [],
    },
  }, null, 2));
  await writeFile(path.join(repo, 'input.json'), JSON.stringify({ x: 2 }));
  await writeFile(path.join(repo, 'output.json'), JSON.stringify({ result: 4 }));
  const child = runTorchpass(['child', 'register', 'Scratch', '--kind', 'procedural-learner'], repo);
  expect(child.code, child.stderr).toBe(0);
  const active = runTorchpass(['child', 'status', 'CH-0001', 'active', '--reason', 'Initial nursery checks passed'], repo);
  expect(active.code, active.stderr).toBe(0);
}

describe('Womb IR contract commands', () => {
  it('checks and registers a contract, then records passing and failing verification attempts', async () => {
    const repo = await freshRepo();
    await prepareContractRepo(repo);

    const check = runTorchpass(['womb', 'contract', 'check', '.womb/contracts/scratch.json'], repo);
    expect(check.code, check.stderr).toBe(0);
    expect(check.stdout).toContain('Womb IR contract valid');

    const registered = runTorchpass(['womb', 'contract', 'register', 'CH-0001', '.womb/contracts/scratch.json'], repo);
    expect(registered.code, registered.stderr).toBe(0);
    expect(registered.stdout).toContain('Contract registered');

    const verified = runTorchpass(['womb', 'verify', 'CH-0001', '--contract', 'scratch-transform',
      '--input', 'input.json', '--output', 'output.json'], repo);
    expect(verified.code, verified.stderr).toBe(0);
    expect(verified.stdout).toContain('Womb contract PASS');
    expect(verified.stdout).toContain('ledger: verification attempt recorded');

    await writeFile(path.join(repo, 'output.json'), JSON.stringify({ result: -3 }));
    const failed = runTorchpass(['womb', 'verify', 'CH-0001', '--contract', 'scratch-transform',
      '--input', 'input.json', '--output', 'output.json'], repo);
    expect(failed.code).not.toBe(0);
    expect(failed.stdout).toContain('Womb contract FAIL');
    expect(failed.stdout).toContain('ensures:output-minimum');

    const ledgerText = await readFile(path.join(repo, 'project-memory', 'ledger.jsonl'), 'utf8');
    const events = ledgerText.trim().split('\\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.type === 'womb_contract_verified')).toHaveLength(2);
    expect(events.at(-1).passed).toBe(false);
  });

  it('records contract tampering as a failed integrity verification', async () => {
    const repo = await freshRepo();
    await prepareContractRepo(repo);
    const registered = runTorchpass(['womb', 'contract', 'register', 'CH-0001', '.womb/contracts/scratch.json'], repo);
    expect(registered.code, registered.stderr).toBe(0);

    await writeFile(path.join(repo, '.womb', 'contracts', 'scratch.json'), JSON.stringify({
      ir_version: 'womb-ir/0.1', contract_id: 'scratch-transform', version: '0.1.0',
      child_id: 'CH-0001', name: 'Changed contract', purpose: 'Tampered after registration.',
      implementation: { language: 'python', entrypoint: 'scratch.py' },
      interface: { input: { media_type: 'application/json' }, output: { media_type: 'application/json' } },
      contracts: { requires: [], ensures: [], invariants: [] },
    }));
    const verified = runTorchpass(['womb', 'verify', 'CH-0001', '--contract', 'scratch-transform',
      '--input', 'input.json', '--output', 'output.json'], repo);
    expect(verified.code).not.toBe(0);
    expect(verified.stdout).toContain('contract-integrity');
  });

  it('rejects paths that escape the repository or reference a different child', async () => {
    const repo = await freshRepo();
    await prepareContractRepo(repo);
    const traversal = runTorchpass(['womb', 'contract', 'check', '../outside.json'], repo);
    expect(traversal.code).not.toBe(0);
    expect(traversal.stderr + traversal.stdout).toContain('repo-relative');

    await writeFile(path.join(repo, '.womb', 'contracts', 'wrong-child.json'), JSON.stringify({
      ir_version: 'womb-ir/0.1', contract_id: 'wrong-child', version: '0.1.0',
      child_id: 'CH-9999', name: 'Wrong child', purpose: 'Wrong child contract.',
      implementation: { language: 'python', entrypoint: 'scratch.py' },
      interface: { input: { media_type: 'application/json' }, output: { media_type: 'application/json' } },
      contracts: { requires: [], ensures: [], invariants: [] },
    }));
    const wrong = runTorchpass(['womb', 'contract', 'register', 'CH-0001', '.womb/contracts/wrong-child.json'], repo);
    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain('does not match');
  });
});
