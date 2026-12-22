import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRepo, runTorchpass } from '../helpers.js';

const repos: string[] = [];
let configDir: string | undefined;
const previousConfigDir = process.env.WRRNTLINE_CONFIG_DIR;

afterEach(async () => {
  for (const repo of repos.splice(0)) await rm(repo, { recursive: true, force: true });
  if (configDir) await rm(configDir, { recursive: true, force: true });
  if (previousConfigDir === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
  else process.env.WRRNTLINE_CONFIG_DIR = previousConfigDir;
});

describe('Warrantline signed AI lineage CLI', () => {
  it('binds a signed artifact to a child ledger identity and supports revocation', async () => {
    configDir = await mkdtemp(path.join(tmpdir(), 'wrrntline-lineage-config-'));
    process.env.WRRNTLINE_CONFIG_DIR = configDir;
    const repo = await createRepo('warrantline-lineage-');
    repos.push(repo);

    const keygen = runTorchpass(['lineage', 'keygen'], repo);
    expect(keygen.code, keygen.stderr).toBe(0);
    expect(keygen.stdout).toContain('Lineage authority key generated');

    const createChild = runTorchpass([
      'child', 'register', 'Scratch', '--kind', 'procedural-learner',
    ], repo);
    expect(createChild.code, createChild.stderr).toBe(0);
    expect(createChild.stdout).toContain('CH-0001');

    const activate = runTorchpass([
      'child', 'status', 'CH-0001', 'active', '--reason', 'Initial nursery checks passed',
    ], repo);
    expect(activate.code, activate.stderr).toBe(0);

    const artifactPath = path.join(repo, 'scratch-model.bin');
    await writeFile(artifactPath, Buffer.from([0, 1, 2, 3, 254, 255]));
    const draftPath = path.join(repo, 'lineage-draft.json');
    await writeFile(draftPath, JSON.stringify({
      schema_version: 1,
      child_id: 'CH-0001',
      artifact_digest: 'sha256:' + '0'.repeat(64),
      parents: [],
      created_by: { authority_id: 'warrantline-root' },
      creation_event_id: null,
      capabilities: ['model.infer'],
      issued_at: new Date(Date.now() - 1000).toISOString(),
      not_before: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      policy_digest: 'sha256:' + 'a'.repeat(64),
    }, null, 2));

    const bundlePath = path.join(repo, 'lineage-bundle.json');
    const signed = runTorchpass([
      'lineage', 'sign', 'lineage-draft.json',
      '--artifact', 'scratch-model.bin',
      '--out', 'lineage-bundle.json',
    ], repo);
    expect(signed.code, signed.stderr).toBe(0);
    expect(signed.stdout).toContain('Signed and ledger-registered');
    const bundle = JSON.parse(await readFile(bundlePath, 'utf8')) as {
      manifests: { agent_id: string; child_id: string; creation_event_id: string }[];
    };
    expect(bundle.manifests).toHaveLength(1);
    expect(bundle.manifests[0]?.child_id).toBe('CH-0001');
    expect(bundle.manifests[0]?.creation_event_id).toBeTruthy();

    const verified = runTorchpass(['lineage', 'verify', 'lineage-bundle.json'], repo);
    expect(verified.code, verified.stderr).toBe(0);
    expect(verified.stdout).toContain('verified against signatures and Warrantline ledger');

    const revoked = runTorchpass([
      'lineage', 'revoke', bundle.manifests[0]!.agent_id,
      '--reason', 'Signing authority compromise confirmed',
    ], repo);
    expect(revoked.code, revoked.stderr).toBe(0);
    expect(revoked.stdout).toContain('revoked in the append-only Warrantline ledger');

    const afterRevocation = runTorchpass(['lineage', 'verify', 'lineage-bundle.json'], repo);
    expect(afterRevocation.code).not.toBe(0);
    expect(afterRevocation.stderr).toContain('is revoked');

    const doctor = runTorchpass(['doctor'], repo);
    expect(doctor.code, doctor.stderr).toBe(0);
  });
});
