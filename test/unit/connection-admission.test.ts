import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  approveMcpConnection,
  enrollMcpClient,
  formatConnectionInventory,
  identifyMcpClient,
  loadConnectionInventory,
  mcpClientAdmission,
  withMcpClientAdmission,
  readMcpClientCredential,
  recordMcpClientSeen,
  recordMcpClientDenied,
  revokeMcpConnection,
} from '../../src/commands/connections.js';
import { generateLedgerKey, trustLedgerPublicKeyFile } from '../../src/io/ledger-signing.js';
import { appendLedger, nextEventId } from '../../src/services/ledger.js';
import { LedgerEventSchema } from '../../src/core/schemas.js';

const roots: string[] = [];
const previousConfig = process.env.WRRNTLINE_CONFIG_DIR;

async function fixture() {
  const repo = await mkdtemp(path.join(tmpdir(), 'wrrntline-connections-'));
  const config = await mkdtemp(path.join(tmpdir(), 'wrrntline-config-'));
  roots.push(repo, config);
  await mkdir(path.join(repo, '.baton'), { recursive: true });
  await mkdir(path.join(repo, 'project-memory'), { recursive: true });
  await writeFile(path.join(repo, 'project-memory/ledger.jsonl'), '');
  process.env.WRRNTLINE_CONFIG_DIR = config;
  const ownerKey = await generateLedgerKey();
  const identity = identifyMcpClient({ name: 'Unit Test MCP', version: '1.2.3' }, '2025-06-18');
  return { repo, config, identity, ownerKey };
}

afterEach(async () => {
  if (previousConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
  else process.env.WRRNTLINE_CONFIG_DIR = previousConfig;
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('MCP client identity and admission', () => {
  it('accepts ordinary verify_started ledger records with numeric run and task IDs', () => {
    const parsed = LedgerEventSchema.safeParse({
      v: 1,
      id: 'e-000001',
      ts: new Date().toISOString(),
      type: 'verify_started',
      run_id: 'r-0001',
      task: 'T-0001',
      base_commit: 'a'.repeat(40),
      head_commit: 'b'.repeat(40),
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects missing, malformed and oversized self-asserted client identity', () => {
    expect(() => identifyMcpClient(null, '2025-06-18')).toThrow(/clientInfo/);
    expect(() => identifyMcpClient({ name: 'client' }, '2025-06-18')).toThrow(/version/);
    expect(() => identifyMcpClient({ name: 'x'.repeat(129), version: '1' }, '2025-06-18')).toThrow(/printable characters/);
  });

  it('normalizes control characters but binds fingerprint to all claimed identity fields', () => {
    const a = identifyMcpClient({ name: 'Client\u0000One', version: '1.0' }, '2025-06-18');
    const b = identifyMcpClient({ name: 'ClientOne', version: '1.0' }, '2025-06-18');
    const bidi = identifyMcpClient({ name: 'Client\u202eOne', version: '1.0' }, '2025-06-18');
    const c = identifyMcpClient({ name: 'ClientOne', version: '2.0' }, '2025-06-18');
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(bidi.name).toBe('ClientOne');
    expect(bidi.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(c.fingerprint);
    expect(a.connectionId).toMatch(/^mcp_[a-f0-9]{64}$/);
  });

  it('denies by default, enrolls a one-time token, grants only bounded read-only access, then revokes', async () => {
    const { repo, config, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);

    const beforeEnrollment = await mcpClientAdmission(repo, identity, undefined);
    expect(beforeEnrollment.allowed).toBe(false);
    await recordMcpClientDenied(repo, identity, 'tools/call', 'missing credential', 'status');
    const attempted = await loadConnectionInventory(repo);
    expect(attempted.rows[0]?.lastDenialReason).toBe('missing credential');
    expect(attempted.rows[0]?.lastDeniedTool).toBe('status');

    const enrollment = await enrollMcpClient(repo, identity.connectionId, 'Enrolled for controlled integration testing');
    expect(enrollment).not.toHaveProperty('token');
    const storedToken = await readMcpClientCredential(repo, identity);
    const originalToken = storedToken;
    expect(storedToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await readFile(path.join(repo, 'project-memory/ledger.jsonl'), 'utf8')).not.toContain(storedToken);
    expect(formatConnectionInventory(await loadConnectionInventory(repo))).not.toContain(storedToken);
    const credentialDirectory = path.join(config, 'mcp-clients');
    const credentialFiles = await readdir(credentialDirectory);
    expect(credentialFiles).toHaveLength(1);
    if (process.platform !== 'win32') {
      expect((await stat(credentialDirectory)).mode & 0o077).toBe(0);
      expect((await stat(path.join(credentialDirectory, credentialFiles[0]!))).mode & 0o077).toBe(0);
    }

    const beforeApproval = await mcpClientAdmission(repo, identity, await readMcpClientCredential(repo, identity));
    expect(beforeApproval.allowed).toBe(false);

    const suppliedWrongToken = 'A'.repeat(43);
    const wrongToken = await mcpClientAdmission(repo, identity, suppliedWrongToken);
    expect(wrongToken.allowed).toBe(false);
    expect(wrongToken.reason).not.toContain(suppliedWrongToken);
    const malformedToken = await mcpClientAdmission(repo, identity, 'not-a-token');
    expect(malformedToken.allowed).toBe(false);
    const otherIdentity = identifyMcpClient({ name: 'Different MCP Client', version: '1.2.3' }, '2025-06-18');
    const replayedToOtherClient = await mcpClientAdmission(repo, otherIdentity, await readMcpClientCredential(repo, identity));
    expect(replayedToOtherClient.allowed).toBe(false);

    const approval = await approveMcpConnection(repo, identity.connectionId, 'Read-only project inspection only', 1);
    expect(Date.parse(approval.expiresAt)).toBeGreaterThan(Date.now());

    const admitted = await mcpClientAdmission(repo, identity, await readMcpClientCredential(repo, identity));
    expect(admitted.allowed).toBe(process.platform === 'linux' || process.platform === 'darwin');
    expect(admitted.status).toBe(process.platform === 'linux' || process.platform === 'darwin' ? 'APPROVED' : 'BLOCKED');

    const future = Date.now() + 2 * 60 * 60 * 1000;
    const expired = await loadConnectionInventory(repo, future);
    expect(expired.rows[0]?.status).toBe('EXPIRED');
    const expiredAdmission = await mcpClientAdmission(repo, identity, await readMcpClientCredential(repo, identity), future);
    expect(expiredAdmission.allowed).toBe(false);
    expect(expiredAdmission.status).toBe(process.platform === 'linux' || process.platform === 'darwin' ? 'EXPIRED' : 'BLOCKED');

    await revokeMcpConnection(repo, identity.connectionId, 'Unit test revokes client access');
    const revoked = await mcpClientAdmission(repo, identity, originalToken);
    expect(revoked.allowed).toBe(false);
    expect(revoked.status).toBe(process.platform === 'linux' || process.platform === 'darwin' ? 'REVOKED' : 'BLOCKED');
    await expect(approveMcpConnection(repo, identity.connectionId, 'Attempt to revive a revoked credential', 1))
      .rejects.toThrow(/re-enrolled before approval/);
    await enrollMcpClient(repo, identity.connectionId, 'Rotate credential after explicit revocation');
    const rotatedToken = await readMcpClientCredential(repo, identity);
    expect(rotatedToken).toBeDefined();
    expect(rotatedToken).not.toBe(originalToken);
    expect((await loadConnectionInventory(repo)).rows[0]?.status).toBe('ENROLLED');
    await approveMcpConnection(repo, identity.connectionId, 'Approve newly rotated credential', 1);
    const oldTokenAdmission = await mcpClientAdmission(repo, identity, originalToken);
    expect(oldTokenAdmission.allowed).toBe(false);
    const newTokenAdmission = await mcpClientAdmission(repo, identity, rotatedToken);
    expect(newTokenAdmission.allowed).toBe(process.platform === 'linux' || process.platform === 'darwin');
  });

  it('rejects approval when the enrolled credential changes after operator confirmation', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    const first = await enrollMcpClient(repo, identity.connectionId, 'Initial enrollment for approval race test');
    await revokeMcpConnection(repo, identity.connectionId, 'Rotate credential during approval race test');
    const second = await enrollMcpClient(repo, identity.connectionId, 'Replacement enrollment for approval race test');
    expect(second.credentialFingerprint).not.toBe(first.credentialFingerprint);

    await expect(approveMcpConnection(
      repo,
      identity.connectionId,
      'Reject stale approval confirmation after credential rotation',
      1,
      first.credentialFingerprint,
    )).rejects.toThrow(/credential changed after operator confirmation/);
    expect((await loadConnectionInventory(repo)).rows[0]?.status).toBe('ENROLLED');

    await approveMcpConnection(
      repo,
      identity.connectionId,
      'Approve only the replacement credential after fresh confirmation',
      1,
      second.credentialFingerprint,
    );
    expect((await loadConnectionInventory(repo)).rows[0]?.status).toBe('APPROVED');
  });

  it('preserves an unverified observation when credential enrollment fails', async () => {
    const { repo, config, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);

    process.env.WRRNTLINE_CONFIG_DIR = path.join(repo, '.baton', 'operator-config');
    await generateLedgerKey();
    await expect(enrollMcpClient(
      repo,
      identity.connectionId,
      'Enrollment deliberately blocked by repository-local credential storage',
    )).rejects.toThrow(/outside the repository/);
    process.env.WRRNTLINE_CONFIG_DIR = config;

    const inventory = await loadConnectionInventory(repo);
    expect(inventory.integrityIssues).toEqual([]);
    expect(inventory.rows).toHaveLength(1);
    expect(inventory.rows[0]?.status).toBe('UNVERIFIED');
  });

  it.skipIf(process.platform === 'win32')('rolls back credentials and preserves the observation when a required launcher cannot be created', async () => {
    const { repo, config, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);

    await expect(enrollMcpClient(
      repo,
      identity.connectionId,
      'Require launcher creation during enrollment',
      { cliEntrypoint: path.join(config, 'missing-cli-entrypoint.js'), requireLauncher: true },
    )).rejects.toThrow(/could not create the private MCP launcher/);

    expect(await readMcpClientCredential(repo, identity)).toBeUndefined();
    const inventory = await loadConnectionInventory(repo);
    expect(inventory.rows).toHaveLength(1);
    expect(inventory.rows[0]?.status).toBe('UNVERIFIED');
    expect(inventory.integrityIssues).toEqual([]);
  });

  it('does not append a revocation for a cache-only unverified observation', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);

    await expect(revokeMcpConnection(
      repo,
      identity.connectionId,
      'Attempted revoke of an observation without a signed enrollment',
    )).rejects.toThrow(/credential-enrolled/);

    const inventory = await loadConnectionInventory(repo);
    expect(inventory.rows[0]?.status).toBe('UNVERIFIED');
    const ledger = await readFile(path.join(repo, 'project-memory/ledger.jsonl'), 'utf8');
    expect(ledger).not.toContain('"type":"connection_revoked"');
  });

  it('refreshes denial observations after the cache rate limit interval', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    await recordMcpClientDenied(repo, identity, 'tools/call', 'first denial');
    const first = (await loadConnectionInventory(repo)).rows[0]?.lastDeniedAt;
    expect(first).toBeTruthy();

    const mockNow = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(first!) + 31_000);
    try {
      await recordMcpClientDenied(repo, identity, 'tools/call', 'refreshed denial');
    } finally {
      mockNow.mockRestore();
    }

    const refreshed = (await loadConnectionInventory(repo)).rows[0];
    expect(refreshed?.lastDenialReason).toBe('refreshed denial');
    expect(refreshed?.lastDeniedAt).not.toBe(first);
  });

  it.skipIf(process.platform === 'win32')('rechecks approval expiry after ledger verification and before starting a protected operation', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    const enrollment = await enrollMcpClient(repo, identity.connectionId, 'Enroll client for approval expiry test');
    const approval = await approveMcpConnection(repo, identity.connectionId, 'Approve client for bounded expiry test', 1);
    const expiry = Date.parse(approval.expiresAt);
    const token = await readMcpClientCredential(repo, identity);
    expect(token).toBeTruthy();

    let actionStarted = false;
    let clockCalls = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
      clockCalls += 1;
      return clockCalls === 1 ? expiry - 1 : expiry + 1;
    });
    try {
      const result = await withMcpClientAdmission(repo, identity, token, async () => {
        actionStarted = true;
        return 'operation ran';
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) expect(result.decision.status).toBe('EXPIRED');
    } finally {
      clock.mockRestore();
    }
    expect(actionStarted).toBe(false);
    expect(enrollment.credentialFingerprint).toBeTruthy();
  });

  it('does not accept MCP control records signed by a trusted but non-active collaborator key', async () => {
    const { repo, config, identity, ownerKey } = await fixture();
    await recordMcpClientSeen(repo, identity);
    const enrollment = await enrollMcpClient(repo, identity.connectionId, 'Enroll for collaborator signer rejection');

    const collaboratorConfig = await mkdtemp(path.join(tmpdir(), 'wrrntline-collaborator-config-'));
    roots.push(collaboratorConfig);
    const originalConfig = process.env.WRRNTLINE_CONFIG_DIR;
    let collaboratorKey: Awaited<ReturnType<typeof generateLedgerKey>>;
    try {
      process.env.WRRNTLINE_CONFIG_DIR = collaboratorConfig;
      collaboratorKey = await generateLedgerKey();
      await trustLedgerPublicKeyFile(ownerKey.publicKeyPath);
      const eventId = await nextEventId(repo);
      await appendLedger(repo, {
        v: 1,
        id: eventId,
        ts: new Date().toISOString(),
        type: 'connection_approved',
        connection_id: identity.connectionId,
        fingerprint: identity.fingerprint,
        scope: 'mcp.read-only',
        credential_fingerprint: enrollment.credentialFingerprint,
        reason: 'Collaborator key attempts to grant MCP access',
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
    } finally {
      if (originalConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
      else process.env.WRRNTLINE_CONFIG_DIR = originalConfig;
    }

    await trustLedgerPublicKeyFile(collaboratorKey!.publicKeyPath);
    const inventory = await loadConnectionInventory(repo);
    expect(inventory.integrityIssues.some(issue => issue.includes('E_MCP_CONTROL_SIGNER_UNAUTHORIZED'))).toBe(true);
    expect(inventory.rows.find(row => row.connectionId === identity.connectionId)?.status).toBe('SUSPICIOUS');
    const token = await readMcpClientCredential(repo, identity);
    const admission = await mcpClientAdmission(repo, identity, token);
    expect(admission.allowed).toBe(false);
    expect(admission.status).toBe(process.platform === 'win32' ? 'BLOCKED' : 'SUSPICIOUS');
    expect(config).toBe(process.env.WRRNTLINE_CONFIG_DIR);
  });

  it.skipIf(process.platform === 'win32')('rejects a symlinked CLI entrypoint when creating an operator launcher', async () => {
    const { repo, config, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    const linkedCli = path.join(config, 'linked-cli.js');
    await symlink(process.execPath, linkedCli);

    await expect(enrollMcpClient(
      repo,
      identity.connectionId,
      'Reject symlinked MCP launcher entrypoint',
      { cliEntrypoint: linkedCli, requireLauncher: true },
    )).rejects.toThrow(/could not create the private MCP launcher/);

    expect(await readMcpClientCredential(repo, identity)).toBeUndefined();
    const inventory = await loadConnectionInventory(repo);
    expect(inventory.rows[0]?.status).toBe('UNVERIFIED');
  });

  it('refuses a credential store configured inside the repository', async () => {
    const { repo, identity } = await fixture();
    const previousConfig = process.env.WRRNTLINE_CONFIG_DIR;
    const inRepoConfig = path.join(repo, '.baton');
    await mkdir(path.join(inRepoConfig, 'mcp-clients'), { recursive: true });
    process.env.WRRNTLINE_CONFIG_DIR = inRepoConfig;
    try {
      await expect(readMcpClientCredential(repo, identity)).rejects.toThrow(/outside the repository/);
    } finally {
      if (previousConfig === undefined) delete process.env.WRRNTLINE_CONFIG_DIR;
      else process.env.WRRNTLINE_CONFIG_DIR = previousConfig;
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a symlinked local MCP credential file', async () => {
    const { repo, config, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    await enrollMcpClient(repo, identity.connectionId, 'Symlink rejection test enrollment');
    const credentialDirectory = path.join(config, 'mcp-clients');
    const [credentialName] = await readdir(credentialDirectory);
    const credentialPath = path.join(credentialDirectory, credentialName!);
    const externalPath = path.join(config, 'external-secret');
    const token = await readMcpClientCredential(repo, identity);
    await writeFile(externalPath, token ?? '', { mode: 0o600 });
    await rm(credentialPath);
    await symlink(externalPath, credentialPath);
    await expect(readMcpClientCredential(repo, identity)).rejects.toThrow(/regular, unlinked file/);
  });

  it('rate-limits repeated handshakes for the same unverified identity', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    const observationPath = path.join(repo, '.baton', 'cache', 'mcp-observations.json');
    const original = await readFile(observationPath, 'utf8');
    for (let index = 0; index < 100; index++) await recordMcpClientSeen(repo, identity);
    expect(await readFile(observationPath, 'utf8')).toBe(original);
    expect(await readFile(path.join(repo, 'project-memory/ledger.jsonl'), 'utf8')).toBe('');
  });

  it('bounds unauthenticated identity observations without appending to the signed ledger', async () => {
    const { repo } = await fixture();
    const ledgerPath = path.join(repo, 'project-memory/ledger.jsonl');
    const observationPath = path.join(repo, '.baton', 'cache', 'mcp-observations.json');
    const ledgerBefore = await readFile(ledgerPath, 'utf8');

    for (let index = 0; index < 64; index++) {
      const identity = identifyMcpClient(
        { name: `Untrusted Client ${index}`, version: '1.0.0' },
        '2025-06-18',
      );
      await recordMcpClientSeen(repo, identity);
      await recordMcpClientDenied(repo, identity, 'tools/call', 'missing credential', 'status');
    }

    const ledgerAfter = await readFile(ledgerPath, 'utf8');
    expect(ledgerAfter).toBe(ledgerBefore);
    const store = JSON.parse(await readFile(observationPath, 'utf8')) as {
      version: number;
      observations: unknown[];
    };
    expect(store.version).toBe(1);
    expect(store.observations).toHaveLength(64);
    expect((await loadConnectionInventory(repo)).rows).toHaveLength(64);

    const overflow = identifyMcpClient({ name: 'Untrusted Client overflow', version: '1.0.0' }, '2025-06-18');
    await expect(recordMcpClientSeen(repo, overflow)).rejects.toThrow(/64 clients/);
    expect(await readFile(ledgerPath, 'utf8')).toBe(ledgerBefore);
    expect(JSON.parse(await readFile(observationPath, 'utf8')).observations).toHaveLength(64);
  });

  it('does not let a full unverified cache block a previously approved client reconnecting', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    await enrollMcpClient(repo, identity.connectionId, 'Enroll client before observation flood');
    await approveMcpConnection(repo, identity.connectionId, 'Approve client before observation flood', 1);
    const ledgerBefore = await readFile(path.join(repo, 'project-memory/ledger.jsonl'), 'utf8');

    for (let index = 0; index < 64; index++) {
      const untrusted = identifyMcpClient(
        { name: `Flood Client ${index}`, version: '1.0.0' },
        '2025-06-18',
      );
      await recordMcpClientSeen(repo, untrusted);
    }

    await expect(recordMcpClientSeen(repo, identity)).resolves.toBeUndefined();
    expect(await readFile(path.join(repo, 'project-memory/ledger.jsonl'), 'utf8')).toBe(ledgerBefore);
    const admission = await mcpClientAdmission(repo, identity, await readMcpClientCredential(repo, identity));
    if (process.platform === 'linux' || process.platform === 'darwin') {
      expect(admission.allowed).toBe(true);
      expect(admission.status).toBe('APPROVED');
    } else {
      expect(admission.allowed).toBe(false);
      expect(admission.status).toBe('BLOCKED');
    }
  });

  it('expires stale unauthenticated observations from the operator inventory', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    expect((await loadConnectionInventory(repo)).rows).toHaveLength(1);
    const expired = await loadConnectionInventory(repo, Date.now() + 25 * 60 * 60 * 1000);
    expect(expired.rows).toHaveLength(0);
  });

  it('keeps signed admission working when the non-authoritative observation cache is corrupt', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    await enrollMcpClient(repo, identity.connectionId, 'Enroll client for cache corruption test');
    await approveMcpConnection(repo, identity.connectionId, 'Approve client for cache corruption test', 1);

    const observationPath = path.join(repo, '.baton', 'cache', 'mcp-observations.json');
    await writeFile(observationPath, '{not-json', 'utf8');

    const inventory = await loadConnectionInventory(repo);
    expect(inventory.integrityIssues).toHaveLength(0);
    expect(inventory.observationWarnings).toHaveLength(1);
    await expect(recordMcpClientSeen(repo, identity)).resolves.toBeUndefined();
    const admission = await mcpClientAdmission(repo, identity, await readMcpClientCredential(repo, identity));
    expect(admission.allowed).toBe(process.platform === 'linux' || process.platform === 'darwin');
    expect(admission.status).toBe(process.platform === 'linux' || process.platform === 'darwin' ? 'APPROVED' : 'BLOCKED');
  });

  it('bounds concurrent unauthenticated handshakes without ledger growth', async () => {
    const { repo } = await fixture();
    const identities = Array.from({ length: 80 }, (_, index) =>
      identifyMcpClient({ name: `Concurrent Untrusted ${index}`, version: '1.0.0' }, '2025-06-18'),
    );
    const results = await Promise.allSettled(identities.map(identity => recordMcpClientSeen(repo, identity)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(64);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(16);
    const cache = JSON.parse(await readFile(path.join(repo, '.baton', 'cache', 'mcp-observations.json'), 'utf8')) as { observations: unknown[] };
    expect(cache.observations).toHaveLength(64);
    expect((await readFile(path.join(repo, 'project-memory/ledger.jsonl'), 'utf8'))).toBe('');
  });

  it('fails closed at the admission API on unsupported platforms', async () => {
    if (process.platform === 'linux' || process.platform === 'darwin') return;
    const { repo, identity } = await fixture();
    const decision = await mcpClientAdmission(repo, identity, 'A'.repeat(43));
    expect(decision.allowed).toBe(false);
    expect(decision.status).toBe('BLOCKED');
    expect(decision.reason).toContain('unavailable on this platform');
    expect((await loadConnectionInventory(repo)).runtimeAccess).toBe('blocked_unsupported_platform');
  });

  it('preflights a corrupt observation cache before writing any credential event', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    const observationPath = path.join(repo, '.baton', 'cache', 'mcp-observations.json');
    await writeFile(observationPath, '{broken-cache', 'utf8');
    const ledgerPath = path.join(repo, 'project-memory/ledger.jsonl');
    const ledgerBefore = await readFile(ledgerPath, 'utf8');

    await expect(enrollMcpClient(repo, identity.connectionId, 'Cache corruption recovery test')).rejects.toThrow(/observation cache is malformed/);
    expect(await readFile(ledgerPath, 'utf8')).toBe(ledgerBefore);
    expect(await readMcpClientCredential(repo, identity)).toBeUndefined();
  });

  it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('fails closed when the signed ledger is modified', async () => {
    const { repo, identity } = await fixture();
    await recordMcpClientSeen(repo, identity);
    await enrollMcpClient(repo, identity.connectionId, 'Enrolled for integrity test');
    await approveMcpConnection(repo, identity.connectionId, 'Read-only integrity test access', 1);

    const ledgerPath = path.join(repo, 'project-memory/ledger.jsonl');
    const original = await readFile(ledgerPath, 'utf8');
    const tampered = original.replace('Read-only integrity test access', 'Read-only altered integrity test');
    expect(tampered).not.toBe(original);
    await writeFile(ledgerPath, tampered);

    const admission = await mcpClientAdmission(repo, identity, await readMcpClientCredential(repo, identity));
    expect(admission.allowed).toBe(false);
    expect(admission.status).toBe('SUSPICIOUS');
  });
});
