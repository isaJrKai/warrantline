import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  digestArtifact,
  generateLineageAuthorityKey,
  generateLineageKeyPair,
  getTrustedLineagePublicKeys,
  signLineageManifest,
  signWithLineageAuthority,
  verifyLineageBundle,
  type LineageManifest,
} from '../../src/lineage/manifest.js';

const NOW = new Date('2026-12-22T12:00:00.000Z');

function draft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    artifact_digest: digestArtifact('model weights v1'),
    parents: [],
    created_by: { authority_id: 'warrantline-root' },
    creation_event_id: null,
    capabilities: ['model.infer'],
    issued_at: '2026-12-22T10:00:00.000Z',
    not_before: '2026-12-22T10:00:00.000Z',
    expires_at: '2027-01-01T00:00:00.000Z',
    policy_digest: 'sha256:' + 'a'.repeat(64),
    ...overrides,
  };
}

function sign(input: unknown, pair: ReturnType<typeof generateLineageKeyPair>): LineageManifest {
  return signLineageManifest(input, pair.privateKeyPem);
}

describe('Warrantline AI lineage manifests', () => {
  let configDir: string;
  const previousWrrntlineConfig = process.env.WRRNTLINE_CONFIG_DIR;
  const previousTorchpassConfig = process.env.TORCHPASS_CONFIG_DIR;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(tmpdir(), 'wrrntline-lineage-'));
    process.env.WRRNTLINE_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (previousWrrntlineConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
    else process.env.WRRNTLINE_CONFIG_DIR = previousWrrntlineConfig;
    if (previousTorchpassConfig === undefined) delete process.env.TORCHPASS_CONFIG_DIR;
    else process.env.TORCHPASS_CONFIG_DIR = previousTorchpassConfig;
    await rm(configDir, { recursive: true, force: true });
  });

  it('generates a distinct lineage authority key outside the project and protects the private key', async () => {
    const generated = await generateLineageAuthorityKey();
    expect(generated.keyId).toMatch(/^[a-f0-9]{64}$/);
    expect(generated.privateKeyPath).toContain(configDir);
    expect(generated.privateKeyPath).not.toContain(path.join(configDir, 'repository'));
    const info = await stat(generated.privateKeyPath);
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(0o600);
    expect(generated.privateKeyPath).not.toContain('ledger-ed25519-private.pem');
    await expect(generateLineageAuthorityKey()).rejects.toThrow('already exists');
  });

  it('signs and verifies a root manifest offline using an explicitly trusted key', () => {
    const pair = generateLineageKeyPair();
    const manifest = sign(draft(), pair);
    const report = verifyLineageBundle([manifest], [pair.publicKeyPem], NOW);
    expect(report.valid).toBe(true);
    expect(report.manifestCount).toBe(1);
    expect(report.activeAgentIds).toEqual([manifest.agent_id]);
    expect(manifest.agent_id).toMatch(/^agent_/);
    expect(manifest.created_by.key_id).toBe(manifest.signature.key_id);
  });

  it('rejects artifact tampering after signing', () => {
    const pair = generateLineageKeyPair();
    const manifest = sign(draft(), pair);
    const tampered = { ...manifest, artifact_digest: digestArtifact('replaced weights') };
    const report = verifyLineageBundle([tampered], [pair.publicKeyPem], NOW);
    expect(report.valid).toBe(false);
    expect(report.issues.some(issue => issue.includes('signature is invalid'))).toBe(true);
  });

  it('does not trust a key merely because its identifier is present in the manifest', () => {
    const pair = generateLineageKeyPair();
    const report = verifyLineageBundle([sign(draft(), pair)], [], NOW);
    expect(report.valid).toBe(false);
    expect(report.issues.some(issue => issue.includes('explicit trust anchors'))).toBe(true);
  });

  it('rejects malformed schemas, unsupported versions, and malformed digests', () => {
    const pair = generateLineageKeyPair();
    const valid = sign(draft(), pair);
    const unsupported = { ...valid, schema_version: 2 };
    const report = verifyLineageBundle([unsupported], [pair.publicKeyPem], NOW);
    expect(report.valid).toBe(false);
    expect(report.issues.length).toBeGreaterThan(0);

    expect(() => sign(draft({ artifact_digest: 'not-a-digest' }), pair)).toThrow();
  });

  it('rejects duplicate parent references before signing', () => {
    const pair = generateLineageKeyPair();
    const parentId = 'agent_00000000-0000-4000-8000-000000000001';
    const parent = { agent_id: parentId, artifact_digest: digestArtifact('parent'), relation: 'derived_from' };
    expect(() => sign(draft({ parents: [parent, parent] }), pair)).toThrow();
  });

  it('rejects a missing parent and a parent artifact digest mismatch', () => {
    const pair = generateLineageKeyPair();
    const parentId = 'agent_00000000-0000-4000-8000-000000000002';
    const child = sign(draft({
      parents: [{
        agent_id: parentId,
        artifact_digest: digestArtifact('expected parent'),
        relation: 'fine_tuned_from',
      }],
    }), pair);
    const missing = verifyLineageBundle([child], [pair.publicKeyPem], NOW);
    expect(missing.valid).toBe(false);
    expect(missing.issues.some(issue => issue.includes('missing parent manifest'))).toBe(true);

    const parent = sign(draft({
      agent_id: parentId,
      artifact_digest: digestArtifact('actual parent'),
    }), pair);
    const mismatch = verifyLineageBundle([parent, child], [pair.publicKeyPem], NOW);
    expect(mismatch.valid).toBe(false);
    expect(mismatch.issues.some(issue => issue.includes('parent artifact digest mismatch'))).toBe(true);
  });

  it('rejects capability escalation and grants that outlive their parent', () => {
    const pair = generateLineageKeyPair();
    const parent = sign(draft({ capabilities: ['model.infer'] }), pair);
    const child = sign(draft({
      parents: [{
        agent_id: parent.agent_id,
        artifact_digest: parent.artifact_digest,
        relation: 'fine_tuned_from',
      }],
      capabilities: ['model.infer', 'model.train'],
      issued_at: '2026-12-22T10:05:00.000Z',
      not_before: '2026-12-22T10:05:00.000Z',
      expires_at: '2027-01-02T00:00:00.000Z',
    }), pair);
    const report = verifyLineageBundle([parent, child], [pair.publicKeyPem], NOW);
    expect(report.valid).toBe(false);
    expect(report.issues.some(issue => issue.includes('capability escalation'))).toBe(true);
    expect(report.issues.some(issue => issue.includes('child expiry exceeds parent'))).toBe(true);
  });

  it('supports a multi-parent graph but intersects capabilities across every parent', () => {
    const pair = generateLineageKeyPair();
    const first = sign(draft({ capabilities: ['model.infer', 'model.evaluate'] }), pair);
    const second = sign(draft({
      artifact_digest: digestArtifact('second parent'),
      capabilities: ['model.infer'],
    }), pair);
    const childDraft = draft({
      artifact_digest: digestArtifact('merged child'),
      parents: [
        { agent_id: first.agent_id, artifact_digest: first.artifact_digest, relation: 'merged_from' },
        { agent_id: second.agent_id, artifact_digest: second.artifact_digest, relation: 'merged_from' },
      ],
      capabilities: ['model.infer'],
      issued_at: '2026-12-22T10:05:00.000Z',
      not_before: '2026-12-22T10:05:00.000Z',
      expires_at: '2026-12-30T00:00:00.000Z',
    });
    const child = sign(childDraft, pair);
    const valid = verifyLineageBundle([first, second, child], [pair.publicKeyPem], NOW);
    expect(valid.valid).toBe(true);

    const escalatedChild = sign({ ...childDraft, capabilities: ['model.infer', 'model.evaluate'] }, pair);
    const invalid = verifyLineageBundle([first, second, escalatedChild], [pair.publicKeyPem], NOW);
    expect(invalid.valid).toBe(false);
    expect(invalid.issues.some(issue => issue.includes('capability escalation'))).toBe(true);
  });

  it('detects cycles in a signed lineage graph', () => {
    const pair = generateLineageKeyPair();
    const firstId = 'agent_00000000-0000-4000-8000-000000000010';
    const secondId = 'agent_00000000-0000-4000-8000-000000000011';
    const firstDigest = digestArtifact('cycle-a');
    const secondDigest = digestArtifact('cycle-b');
    const first = sign(draft({
      agent_id: firstId,
      artifact_digest: firstDigest,
      parents: [{ agent_id: secondId, artifact_digest: secondDigest, relation: 'derived_from' }],
    }), pair);
    const second = sign(draft({
      agent_id: secondId,
      artifact_digest: secondDigest,
      parents: [{ agent_id: firstId, artifact_digest: firstDigest, relation: 'derived_from' }],
    }), pair);
    const report = verifyLineageBundle([first, second], [pair.publicKeyPem], NOW);
    expect(report.valid).toBe(false);
    expect(report.issues.some(issue => issue.includes('contains a cycle'))).toBe(true);
  });

  it('preserves expired manifests as verifiable history but marks them inactive', () => {
    const pair = generateLineageKeyPair();
    const manifest = sign(draft({
      issued_at: '2026-12-01T10:00:00.000Z',
      not_before: '2026-12-01T10:00:00.000Z',
      expires_at: '2026-12-10T00:00:00.000Z',
    }), pair);
    const report = verifyLineageBundle([manifest], [pair.publicKeyPem], NOW);
    expect(report.valid).toBe(true);
    expect(report.activeAgentIds).toHaveLength(0);
    expect(report.inactiveAgentIds).toEqual([manifest.agent_id]);
  });

  it('uses a dedicated local lineage key store and signs with its trusted key', async () => {
    const generated = await generateLineageAuthorityKey();
    const manifest = await signWithLineageAuthority(draft());
    const trust = await getTrustedLineagePublicKeys();
    const report = verifyLineageBundle([manifest], trust, NOW);
    expect(generated.keyId).toBe(manifest.signature.key_id);
    expect(report.valid).toBe(true);
  });
});
