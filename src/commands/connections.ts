// Local MCP connection admission, credential enrollment and inventory.
// MCP clientInfo is peer-asserted. A separate one-time bearer credential proves
// possession of an operator-enrolled client secret, not the model vendor's identity.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendLedger, findLedgerChainBreak, nextEventId, readLedger } from '../services/ledger.js';
import { withLock } from '../io/lock.js';
import { getActiveLedgerKeyId, hasActiveLedgerKey, verifyLedgerSignatures } from '../io/ledger-signing.js';
import { sha256Sync } from '../io/hash.js';
import { LedgerEventSchema, type LedgerEvent } from '../core/schemas.js';


// Credentials live outside the repository in a per-user private config directory.
// The ledger stores only a SHA-256 fingerprint. The plaintext token is never
// returned to the CLI, written to stdout/stderr, or included in audit events.
function mcpCredentialDirectory(): string {
  const configured = process.env.WRRNTLINE_CONFIG_DIR || process.env.TORCHPASS_CONFIG_DIR;
  if (configured) return path.resolve(path.join(configured, 'mcp-clients'));
  if (process.platform === 'win32') {
    return path.resolve(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Wrrntline', 'mcp-clients');
  }
  return path.resolve(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'wrrntline', 'mcp-clients');
}

function isPathInside(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function assertCredentialStoreOutsideRepo(repoRoot: string, directory: string): Promise<void> {
  const repoPath = path.resolve(repoRoot);
  const directoryPath = path.resolve(directory);
  if (isPathInside(repoPath, directoryPath)) {
    throw new Error('MCP credentials must be stored outside the repository; configure WRRNTLINE_CONFIG_DIR outside the worktree');
  }
  const [repoReal, directoryReal] = await Promise.all([realpath(repoRoot), realpath(directory)]);
  if (isPathInside(repoReal, directoryReal)) {
    throw new Error('MCP credentials must resolve outside the repository; symlinked in-repository credential stores are not allowed');
  }
}

function mcpCredentialPath(repoRoot: string, connectionId: string): string {
  const scope = sha256Sync(path.resolve(repoRoot) + '\\0' + connectionId);
  return path.join(mcpCredentialDirectory(), scope + '.token');
}

function mcpLauncherPath(repoRoot: string, connectionId: string): string {
  return mcpCredentialPath(repoRoot, connectionId).replace(/\.token$/, '.sh');
}

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

async function createMcpClientLauncher(repoRoot: string, connectionId: string, cliEntrypoint?: string): Promise<string | undefined> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return undefined;

  // connections.ts is compiled to dist/commands/connections.js; the paired
  // installed CLI entry point is dist/cli.js. Source/test imports intentionally
  // have no launcher because they are not an installed MCP server executable.
  const candidate = cliEntrypoint
    ? path.resolve(cliEntrypoint)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../cli.js');
  let cliPath: string;
  try {
    // Inspect the supplied path before resolving it; lstat(realpath(path)) only
    // sees the target and would silently accept a symlinked launcher entrypoint.
    const candidateInfo = await lstat(candidate);
    if (!candidateInfo.isFile() || candidateInfo.isSymbolicLink()) return undefined;
    cliPath = await realpath(candidate);
    const resolvedInfo = await stat(cliPath);
    if (!resolvedInfo.isFile()) return undefined;
  } catch {
    return undefined;
  }

  const directory = mcpCredentialDirectory();
  const tokenPath = mcpCredentialPath(repoRoot, connectionId);
  const target = mcpLauncherPath(repoRoot, connectionId);
  await assertCredentialStoreOutsideRepo(repoRoot, directory);
  const script = [
    '#!/bin/sh',
    'set -eu',
    'umask 077',
    `TOKEN_FILE=${shellQuote(tokenPath)}`,
    `NODE_BIN=${shellQuote(process.execPath)}`,
    `CLI_ENTRY=${shellQuote(cliPath)}`,
    'if [ ! -f "$TOKEN_FILE" ]; then',
    '  echo "Warrantline MCP credential is unavailable; re-enroll this client." >&2',
    '  exit 1',
    'fi',
    'if ! IFS= read -r WRRNTLINE_MCP_TOKEN < "$TOKEN_FILE"; then',
    '  echo "Warrantline MCP credential could not be read." >&2',
    '  exit 1',
    'fi',
    'export WRRNTLINE_MCP_TOKEN',
    'exec "$NODE_BIN" "$CLI_ENTRY" mcp',
    '',
  ].join('\n');

  const temporary = target + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
  try {
    await writeFile(temporary, script, { encoding: 'utf8', mode: 0o700, flag: 'wx' });
    await chmod(temporary, 0o700);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  return target;
}

async function saveMcpClientCredential(repoRoot: string, connectionId: string, token: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('refusing to store a malformed MCP credential');
  const directory = mcpCredentialDirectory();
  const repoPath = path.resolve(repoRoot);
  if (isPathInside(repoPath, directory)) {
    throw new Error('MCP credentials must be stored outside the repository; configure WRRNTLINE_CONFIG_DIR outside the worktree');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error('local MCP credential directory is not a real directory');
  await assertCredentialStoreOutsideRepo(repoRoot, directory);
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && directoryInfo.uid !== process.getuid()) {
    throw new Error('local MCP credential directory is not owned by the current OS user');
  }
  if (process.platform !== 'win32') await chmod(directory, 0o700);
  const target = mcpCredentialPath(repoRoot, connectionId);
  const temporary = target + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
  try {
    await writeFile(temporary, token + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    if (process.platform !== 'win32') await chmod(temporary, 0o600);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function readMcpClientCredential(repoRoot: string, identity: McpClientIdentity): Promise<string | undefined> {
  const directory = mcpCredentialDirectory();
  let directoryInfo;
  try { directoryInfo = await lstat(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error('local MCP credential directory is not a real directory');
  await assertCredentialStoreOutsideRepo(repoRoot, directory);
  if (process.platform !== 'win32' && (directoryInfo.mode & 0o077) !== 0) {
    throw new Error('local MCP credential directory permissions are too broad; restrict it to owner-only access');
  }
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && directoryInfo.uid !== process.getuid()) {
    throw new Error('local MCP credential directory is not owned by the current OS user');
  }
  const target = mcpCredentialPath(repoRoot, identity.connectionId);
  let metadata;
  try { metadata = await lstat(target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) throw new Error('local MCP credential must be a regular, unlinked file');
  if (metadata.size > 128) throw new Error('local MCP credential file exceeds its safety bound');
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && metadata.uid !== process.getuid()) {
    throw new Error('local MCP credential is not owned by the current OS user');
  }
  if (process.platform !== 'win32' && (metadata.mode & 0o077) !== 0) {
    throw new Error('local MCP credential permissions are too broad; restrict the credential file to owner-only access');
  }
  const token = (await readFile(target, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('local MCP credential file is malformed');
  return token;
}

async function removeMcpClientCredential(repoRoot: string, connectionId: string): Promise<void> {
  await Promise.all([
    rm(mcpCredentialPath(repoRoot, connectionId), { force: true }),
    rm(mcpLauncherPath(repoRoot, connectionId), { force: true }),
  ]);
}

export interface McpClientIdentity {
  connectionId: string;
  fingerprint: string;
  name: string;
  version: string;
  protocolVersion: string;
}

export type ConnectionStatus = 'APPROVED' | 'EXPIRED' | 'REVOKED' | 'UNVERIFIED' | 'ENROLLED' | 'SUSPICIOUS';
const OBSERVATION_FILE = '.baton/cache/mcp-observations.json';
const MAX_UNVERIFIED_OBSERVATIONS = 64;
const MAX_OBSERVATION_STORE_BYTES = 64 * 1024;
const OBSERVATION_TTL_MS = 60 * 60 * 1000;
const OBSERVATION_REFRESH_MS = 30 * 1000;
const DENIAL_REFRESH_MS = 30 * 1000;

interface McpObservation {
  connectionId: string;
  fingerprint: string;
  name: string;
  version: string;
  protocolVersion: string;
  observedAt: string;
  lastDeniedAt?: string;
  lastDenialReason?: string;
  lastDeniedMethod?: 'tools/list' | 'tools/call';
  lastDeniedTool?: string;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isMcpObservation(value: unknown): value is McpObservation {
  if (!isObjectRecord(value)) return false;
  const record = value;
  if (typeof record.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(record.fingerprint)) return false;
  if (record.connectionId !== `mcp_${record.fingerprint}`) return false;
  if (typeof record.name !== 'string' || record.name.length < 1 || record.name.length > 128) return false;
  if (typeof record.version !== 'string' || record.version.length < 1 || record.version.length > 64) return false;
  if (typeof record.protocolVersion !== 'string' || record.protocolVersion.length < 1 || record.protocolVersion.length > 64) return false;
  if (typeof record.observedAt !== 'string' || !Number.isFinite(Date.parse(record.observedAt))) return false;
  if (record.lastDeniedAt !== undefined
    && (typeof record.lastDeniedAt !== 'string' || !Number.isFinite(Date.parse(record.lastDeniedAt)))) return false;
  if (record.lastDenialReason !== undefined
    && (typeof record.lastDenialReason !== 'string' || record.lastDenialReason.length > 300)) return false;
  if (record.lastDeniedMethod !== undefined
    && record.lastDeniedMethod !== 'tools/list' && record.lastDeniedMethod !== 'tools/call') return false;
  if (record.lastDeniedTool !== undefined
    && (typeof record.lastDeniedTool !== 'string' || record.lastDeniedTool.length > 128)) return false;
  return true;
}

/**
 * Unauthenticated, peer-asserted identities are kept in a bounded local
 * observation cache, never appended to the signed evidence ledger. Admission
 * authority continues to come exclusively from signed ledger events.
 */
async function ensureMcpObservationDirectory(repoRoot: string, create: boolean): Promise<string | null> {
  const root = path.resolve(repoRoot);
  const rootReal = await realpath(root);
  const batonDirectory = path.join(root, '.baton');
  const cacheDirectory = path.join(batonDirectory, 'cache');

  for (const directory of [batonDirectory, cacheDirectory]) {
    try {
      await lstat(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (!create) return null;
      await mkdir(directory, { mode: 0o700 }).catch(async (mkdirError: unknown) => {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
      });
    }
    const metadata = await lstat(directory);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error('MCP observation cache directories must be real directories, not symlinks');
    }
    const resolved = await realpath(directory);
    if (!isPathInside(rootReal, resolved)) {
      throw new Error('MCP observation cache directories must resolve inside the repository');
    }
  }
  return cacheDirectory;
}

async function readMcpObservationsUnlocked(repoRoot: string, nowMs = Date.now()): Promise<McpObservation[]> {
  const cacheDirectory = await ensureMcpObservationDirectory(repoRoot, false);
  if (!cacheDirectory) return [];
  const filePath = path.join(cacheDirectory, 'mcp-observations.json');
  let raw: string;
  try {
    const before = await lstat(filePath);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) {
      throw new Error('MCP observation cache must be a regular, unlinked file');
    }
    if (before.size > MAX_OBSERVATION_STORE_BYTES) {
      throw new Error('MCP observation cache exceeds its 64 KiB safety bound');
    }
    const handle = await open(filePath, 'r');
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1) {
        throw new Error('MCP observation cache changed while it was being opened');
      }
      raw = await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_OBSERVATION_STORE_BYTES) {
    throw new Error('MCP observation cache exceeds its 64 KiB safety bound');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('MCP observation cache is malformed; repair or remove .baton/cache/mcp-observations.json');
  }
  if (!isObjectRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.observations)
    || parsed.observations.length > MAX_UNVERIFIED_OBSERVATIONS
    || !parsed.observations.every(isMcpObservation)) {
    throw new Error('MCP observation cache has an invalid schema or exceeds its 64-client bound');
  }
  return parsed.observations.filter(observation => {
    const observedAt = Date.parse(observation.observedAt);
    return observedAt <= nowMs + 5 * 60 * 1000 && nowMs - observedAt <= OBSERVATION_TTL_MS;
  });
}

async function writeMcpObservationsUnlocked(repoRoot: string, observations: McpObservation[]): Promise<void> {
  if (observations.length > MAX_UNVERIFIED_OBSERVATIONS) {
    throw new Error('MCP observation cache is full; expire or remove old unverified observations first');
  }
  const directory = await ensureMcpObservationDirectory(repoRoot, true);
  if (!directory) throw new Error('MCP observation cache directory could not be created');
  const filePath = path.join(directory, 'mcp-observations.json');
  const serialized = JSON.stringify({ version: 1, observations }, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf8') > MAX_OBSERVATION_STORE_BYTES) {
    throw new Error('MCP observation cache would exceed its 64 KiB safety bound');
  }
  try {
    const existing = await lstat(filePath);
    if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1) {
      throw new Error('MCP observation cache must be a regular, unlinked file');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporaryPath = path.join(directory, `.mcp-observations-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temporaryPath, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

async function removeMcpObservationUnlocked(repoRoot: string, connectionId: string): Promise<void> {
  const observations = await readMcpObservationsUnlocked(repoRoot);
  const remaining = observations.filter(item => item.connectionId !== connectionId);
  if (remaining.length !== observations.length) await writeMcpObservationsUnlocked(repoRoot, remaining);
}


async function observeMcpClientUnlocked(
  repoRoot: string,
  identity: McpClientIdentity,
  allowSkipWhenFull = false,
): Promise<boolean> {
  const now = Date.now();
  const observations = await readMcpObservationsUnlocked(repoRoot, now);
  const index = observations.findIndex(item => item.connectionId === identity.connectionId);
  if (index < 0 && observations.length >= MAX_UNVERIFIED_OBSERVATIONS) {
    if (allowSkipWhenFull) return false;
    throw new Error('unverified MCP observation capacity reached (64 clients); no ledger event was written');
  }
  const previous = index >= 0 ? observations[index] : undefined;
  if (previous && now - Date.parse(previous.observedAt) < OBSERVATION_REFRESH_MS) return false;
  const next: McpObservation = {
    connectionId: identity.connectionId,
    fingerprint: identity.fingerprint,
    name: identity.name,
    version: identity.version,
    protocolVersion: identity.protocolVersion,
    observedAt: new Date(now).toISOString(),
    ...(previous?.lastDeniedAt ? {
      lastDeniedAt: previous.lastDeniedAt,
      lastDenialReason: previous.lastDenialReason,
      lastDeniedMethod: previous.lastDeniedMethod,
      lastDeniedTool: previous.lastDeniedTool,
    } : {}),
  };
  if (index >= 0) observations[index] = next;
  else observations.push(next);
  await writeMcpObservationsUnlocked(repoRoot, observations);
  return true;
}

async function recordMcpDenialUnlocked(
  repoRoot: string,
  identity: McpClientIdentity,
  method: 'tools/list' | 'tools/call',
  reason: string,
  toolName?: string,
): Promise<void> {
  const now = Date.now();
  const observations = await readMcpObservationsUnlocked(repoRoot, now);
  const index = observations.findIndex(item => item.connectionId === identity.connectionId);
  if (index < 0 && observations.length >= MAX_UNVERIFIED_OBSERVATIONS) return;
  const previous = index >= 0 ? observations[index] : undefined;
  if (previous?.lastDeniedAt && now - Date.parse(previous.lastDeniedAt) < DENIAL_REFRESH_MS) return;
  const next: McpObservation = {
    connectionId: identity.connectionId,
    fingerprint: identity.fingerprint,
    name: identity.name,
    version: identity.version,
    protocolVersion: identity.protocolVersion,
    observedAt: previous?.observedAt ?? new Date(now).toISOString(),
    lastDeniedAt: new Date(now).toISOString(),
    lastDenialReason: reason.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 300),
    lastDeniedMethod: method,
    ...(toolName ? { lastDeniedTool: toolName.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 128) } : {}),
  };
  if (index >= 0) observations[index] = next;
  else observations.push(next);
  await writeMcpObservationsUnlocked(repoRoot, observations);
}

export interface ConnectionInventoryRow {
  icon: string;
  connectionId: string;
  connectionType: 'mcp_client';
  fingerprint: string;
  clientName: string;
  clientVersion: string;
  protocolVersion: string;
  identitySource: 'peer_asserted_mcp_client_info';
  status: ConnectionStatus;
  lastSeen: string;
  credentialFingerprint?: string;
  approvedUntil?: string;
  reason?: string;
  warning?: string;
  lastDeniedAt?: string;
  lastDenialReason?: string;
  lastDeniedMethod?: 'tools/list' | 'tools/call';
  lastDeniedTool?: string;
}

export interface ConnectionInventory {
  rows: ConnectionInventoryRow[];
  integrityIssues: string[];
  observationWarnings?: string[];
  runtimeAccess: 'available' | 'blocked_unsupported_platform';
}

function cleanPart(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`MCP clientInfo.${field} must be a string`);
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  if (!cleaned || cleaned.length > max) {
    throw new Error(`MCP clientInfo.${field} must contain 1..${max} printable characters`);
  }
  return cleaned;
}

export function identifyMcpClient(clientInfo: unknown, protocolVersion: unknown): McpClientIdentity {
  if (!clientInfo || typeof clientInfo !== 'object' || Array.isArray(clientInfo)) {
    throw new Error('MCP initialize requires clientInfo { name, version }');
  }
  const info = clientInfo as Record<string, unknown>;
  const name = cleanPart(info.name, 'name', 128);
  const version = cleanPart(info.version, 'version', 64);
  const protocol = cleanPart(protocolVersion, 'protocolVersion', 64);
  const fingerprint = sha256Sync(JSON.stringify({
    connectionType: 'mcp_client', name, version, protocolVersion: protocol,
  }));
  return {
    connectionId: `mcp_${fingerprint}`,
    fingerprint, name, version, protocolVersion: protocol,
  };
}

function signaturePresent(event: LedgerEvent): boolean {
  return Object.prototype.hasOwnProperty.call(event, 'signature')
    && !!(event as LedgerEvent & { signature?: { value?: string } }).signature?.value;
}

async function checkedLedger(repoRoot: string): Promise<LedgerEvent[]> {
  const loaded = await readLedger(repoRoot);
  if (loaded.malformed.length > 0) {
    throw new Error(`connection admission blocked: malformed ledger line ${loaded.malformed[0]!.line}`);
  }
  for (let index = 0; index < loaded.events.length; index++) {
    const parsed = LedgerEventSchema.safeParse(loaded.events[index]);
    if (!parsed.success) throw new Error(`connection admission blocked: invalid ledger event at line ${index + 1}`);
  }
  const chainBreak = findLedgerChainBreak(loaded.events);
  if (chainBreak) throw new Error(`connection admission blocked: ledger hash chain breaks at ${chainBreak}`);
  const signatures = await verifyLedgerSignatures(loaded.events);
  if (signatures.issues.length > 0) {
    throw new Error(`connection admission blocked: ${signatures.issues[0]!.message}`);
  }
  return loaded.events;
}

// Caller must already hold the repository lock. This keeps the ledger
// integrity check, append, and post-append verification in one critical section.
async function appendConnectionEventUnlocked(repoRoot: string, fields: Record<string, unknown>): Promise<void> {
  await checkedLedger(repoRoot);
  const id = await nextEventId(repoRoot);
  await appendLedger(repoRoot, {
    v: 1,
    id,
    ts: new Date().toISOString(),
    ...fields,
  } as LedgerEvent);
  await checkedLedger(repoRoot);
}

export async function recordMcpClientSeen(repoRoot: string, identity: McpClientIdentity): Promise<void> {
  await withLock(repoRoot, async () => {
    const inventory = await loadConnectionInventoryUnlocked(repoRoot);
    if (inventory.integrityIssues.length > 0) {
      throw new Error(`cannot record MCP connection while ledger integrity is in doubt: ${inventory.integrityIssues[0]}`);
    }
    // Keep activity timestamps in the bounded local cache even for an
    // enrolled client. If an attacker has filled the observation cache, a
    // previously signed identity must still be able to initialize.
    const signedEvents = await readLedger(repoRoot);
    const isSignedIdentity = signedEvents.events.some(event =>
      event.type === 'connection_seen'
      && event.connection_id === identity.connectionId
      && event.fingerprint === identity.fingerprint,
    );
    try {
      await observeMcpClientUnlocked(repoRoot, identity, isSignedIdentity);
    } catch (error) {
      // The local cache is discovery metadata, never an admission authority.
      // Cache corruption/full capacity must not stop an already signed client
      // from initializing; loadConnectionInventory reports the warning.
      if (!isSignedIdentity) throw error;
    }
  });
}

async function loadConnectionInventoryUnlocked(repoRoot: string, nowMs = Date.now()): Promise<ConnectionInventory> {
  const loaded = await readLedger(repoRoot);
  const issues: string[] = [];
  if (loaded.malformed.length > 0) issues.push(`malformed ledger line(s): ${loaded.malformed.map(m => m.line).join(', ')}`);
  const invalidLines: number[] = [];
  for (let index = 0; index < loaded.events.length; index++) {
    if (!LedgerEventSchema.safeParse(loaded.events[index]).success) invalidLines.push(index + 1);
  }
  if (invalidLines.length > 0) issues.push(`invalid ledger event schema at line(s): ${invalidLines.join(', ')}`);
  const chainBreak = findLedgerChainBreak(loaded.events);
  if (chainBreak) issues.push(`ledger hash chain break at ${chainBreak}`);
  const signatureReport = await verifyLedgerSignatures(loaded.events);
  for (const issue of signatureReport.issues) issues.push(`${issue.code}: ${issue.message}`);
  const activeSignerKeyId = await getActiveLedgerKeyId();

  let observations: McpObservation[] = [];
  const observationWarnings: string[] = [];
  try {
    observations = await readMcpObservationsUnlocked(repoRoot, nowMs);
  } catch (error) {
    // This cache is only a discovery convenience, never an admission authority.
    // Its corruption must not disable clients already authorized by the signed ledger.
    observationWarnings.push(`MCP observation cache: ${(error as Error).message}`);
  }

  type Seen = Extract<LedgerEvent, { type: 'connection_seen' }>;
  type Credential = Extract<LedgerEvent, { type: 'connection_credential_set' }>;
  type Control = Extract<LedgerEvent, { type: 'connection_approved' | 'connection_revoked' }>;
  type Denied = Extract<LedgerEvent, { type: 'connection_denied' }>;
  const state = new Map<string, { seen: Seen; credential?: Credential; credentialOrder?: number; control?: Control; controlOrder?: number; denied?: Denied; inconsistent: boolean }>();

  for (const [eventOrder, event] of loaded.events.entries()) {
    if (event.type === 'connection_credential_set'
      || event.type === 'connection_approved'
      || event.type === 'connection_revoked') {
      const signerKeyId = (event as LedgerEvent & { signature?: { key_id?: string } }).signature?.key_id;
      if (!activeSignerKeyId || signerKeyId !== activeSignerKeyId) {
        issues.push(`E_MCP_CONTROL_SIGNER_UNAUTHORIZED: ${event.id} was not signed by this installation's active local ledger key`);
        continue;
      }
    }
    if (event.type === 'connection_seen') {
      const previous = state.get(event.connection_id);
      if (!previous) state.set(event.connection_id, { seen: event, inconsistent: false });
      else {
        if (previous.seen.fingerprint !== event.fingerprint) previous.inconsistent = true;
        previous.seen = event;
      }
    } else if (event.type === 'connection_credential_set') {
      const row = state.get(event.connection_id);
      if (row) {
        if (row.seen.fingerprint !== event.fingerprint) row.inconsistent = true;
        row.credential = event;
        row.credentialOrder = eventOrder;
      }
    } else if (event.type === 'connection_approved' || event.type === 'connection_revoked') {
      const row = state.get(event.connection_id);
      if (row) {
        if (row.seen.fingerprint !== event.fingerprint) row.inconsistent = true;
        row.control = event;
        row.controlOrder = eventOrder;
      }
    } else if (event.type === 'connection_denied') {
      const row = state.get(event.connection_id);
      if (row) {
        if (row.seen.fingerprint !== event.fingerprint) row.inconsistent = true;
        row.denied = event;
      }
    }
  }

  const rows: ConnectionInventoryRow[] = [];
  for (const [connectionId, row] of state) {
    const credential = row.credential;
    const control = row.control;
    let status: ConnectionStatus = 'UNVERIFIED';
    let reason: string | undefined;
    let approvedUntil: string | undefined;
    let warning: string | undefined;

    const credentialReenrolledAfterRevocation = control?.type === 'connection_revoked'
      && !!credential
      && (row.credentialOrder ?? -1) > (row.controlOrder ?? -1);
    if (issues.length > 0 || row.inconsistent) {
      status = 'SUSPICIOUS';
      warning = row.inconsistent ? 'connection ID observed with inconsistent identity fingerprints' : issues[0];
    } else if (control?.type === 'connection_revoked' && !credentialReenrolledAfterRevocation) {
      status = 'REVOKED';
      reason = control.reason;
    } else if (control?.type === 'connection_revoked' && credentialReenrolledAfterRevocation) {
      status = 'ENROLLED';
      reason = 'credential re-enrolled after revocation; a new read-only approval is required';
    } else if (!credential || !signaturePresent(credential)) {
      status = 'UNVERIFIED';
      reason = 'no signed client credential is enrolled';
    } else if (control?.type === 'connection_approved'
      && signaturePresent(control)
      && (control as LedgerEvent & { signature?: { key_id?: string } }).signature?.key_id === activeSignerKeyId
      && control.scope === 'mcp.read-only'
      && control.credential_fingerprint === credential.credential_fingerprint) {
      approvedUntil = control.expires_at;
      reason = control.reason;
      status = Date.parse(control.expires_at) > nowMs ? 'APPROVED' : 'EXPIRED';
    } else {
      status = 'ENROLLED';
      reason = control?.type === 'connection_approved'
        ? 'credential changed after approval; re-approval required'
        : 'credential enrolled; awaiting explicit read-only approval';
    }

    rows.push({
      icon: '🔌',
      connectionId,
      connectionType: 'mcp_client',
      fingerprint: row.seen.fingerprint,
      clientName: row.seen.client_name,
      clientVersion: row.seen.client_version,
      protocolVersion: row.seen.protocol_version,
      identitySource: 'peer_asserted_mcp_client_info',
      status,
      lastSeen: row.seen.ts,
      credentialFingerprint: credential?.credential_fingerprint,
      approvedUntil,
      reason,
      warning,
      lastDeniedAt: row.denied?.ts,
      lastDenialReason: row.denied?.reason,
      lastDeniedMethod: row.denied?.method,
      lastDeniedTool: row.denied?.tool_name,
    });
  }
  for (const observation of observations) {
    const existing = rows.find(row => row.connectionId === observation.connectionId);
    if (existing) {
      if (Date.parse(observation.observedAt) > Date.parse(existing.lastSeen)) {
        existing.lastSeen = observation.observedAt;
      }
      if (observation.lastDeniedAt
        && (!existing.lastDeniedAt || Date.parse(observation.lastDeniedAt) > Date.parse(existing.lastDeniedAt))) {
        existing.lastDeniedAt = observation.lastDeniedAt;
        existing.lastDenialReason = observation.lastDenialReason;
        existing.lastDeniedMethod = observation.lastDeniedMethod;
        existing.lastDeniedTool = observation.lastDeniedTool;
      }
      continue;
    }
    rows.push({
      icon: '🔌',
      connectionId: observation.connectionId,
      connectionType: 'mcp_client',
      fingerprint: observation.fingerprint,
      clientName: observation.name,
      clientVersion: observation.version,
      protocolVersion: observation.protocolVersion,
      identitySource: 'peer_asserted_mcp_client_info',
      status: 'UNVERIFIED',
      lastSeen: observation.observedAt,
      lastDeniedAt: observation.lastDeniedAt,
      lastDenialReason: observation.lastDenialReason,
      lastDeniedMethod: observation.lastDeniedMethod,
      lastDeniedTool: observation.lastDeniedTool,
      reason: 'identity is observed locally; operator enrollment and signed approval are still required',
    });
  }

  rows.sort((a, b) => a.clientName.localeCompare(b.clientName) || a.connectionId.localeCompare(b.connectionId));
  const runtimeAccess = process.platform === 'linux' || process.platform === 'darwin'
    ? 'available'
    : 'blocked_unsupported_platform';
  return { rows, integrityIssues: issues, observationWarnings, runtimeAccess };
}

export async function loadConnectionInventory(repoRoot: string, nowMs = Date.now()): Promise<ConnectionInventory> {
  return withLock(repoRoot, () => loadConnectionInventoryUnlocked(repoRoot, nowMs));
}

export async function recordMcpClientDenied(
  repoRoot: string,
  identity: McpClientIdentity,
  method: 'tools/list' | 'tools/call',
  reason: string,
  toolName?: string,
): Promise<void> {
  // Rejected and unauthenticated peers must never append to the signed ledger.
  // Keep one rate-limited denial summary per observed identity in the bounded cache.
  await withLock(repoRoot, () => recordMcpDenialUnlocked(repoRoot, identity, method, reason, toolName));
}

type AdmissionDecision = { allowed: boolean; status: ConnectionStatus | 'BLOCKED'; reason: string; approvedUntil?: string };

async function mcpClientAdmissionUnlocked(
  repoRoot: string,
  identity: McpClientIdentity,
  bearerToken: string | undefined,
  nowMs = Date.now(),
): Promise<AdmissionDecision> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    return { allowed: false, status: 'BLOCKED', reason: 'MCP admission is unavailable on this platform; native operator approval and protected credential storage are not implemented' };
  }
  const inventory = await loadConnectionInventoryUnlocked(repoRoot, nowMs);
  if (inventory.integrityIssues.length > 0) {
    return { allowed: false, status: 'SUSPICIOUS', reason: inventory.integrityIssues[0]! };
  }
  const row = inventory.rows.find(r => r.connectionId === identity.connectionId);
  if (!row || row.fingerprint !== identity.fingerprint) {
    return { allowed: false, status: 'UNVERIFIED', reason: 'connection identity is not registered' };
  }
  if (!bearerToken) return { allowed: false, status: row.status, reason: 'no launcher-bound client credential was supplied' };
  if (!/^[A-Za-z0-9_-]{43}$/.test(bearerToken)) {
    return { allowed: false, status: 'BLOCKED', reason: 'connection credential has invalid format' };
  }
  const suppliedFingerprint = Buffer.from(sha256Sync(bearerToken), 'hex');
  const enrolledFingerprint = row.credentialFingerprint ? Buffer.from(row.credentialFingerprint, 'hex') : Buffer.alloc(0);
  if (enrolledFingerprint.length !== suppliedFingerprint.length || !timingSafeEqual(suppliedFingerprint, enrolledFingerprint)) {
    return { allowed: false, status: 'BLOCKED', reason: 'connection credential does not match the enrolled client secret' };
  }
  if (row.status !== 'APPROVED' || !row.approvedUntil) {
    return { allowed: false, status: row.status, reason: row.reason ?? `connection state is ${row.status}` };
  }
  return {
    allowed: true,
    status: 'APPROVED',
    reason: 'signed, unexpired mcp.read-only approval and enrolled credential verified',
    approvedUntil: row.approvedUntil,
  };
}

export async function mcpClientAdmission(
  repoRoot: string,
  identity: McpClientIdentity,
  bearerToken: string | undefined,
  nowMs = Date.now(),
): Promise<AdmissionDecision> {
  return withLock(repoRoot, () => mcpClientAdmissionUnlocked(repoRoot, identity, bearerToken, nowMs));
}

/**
 * Linearize authorization with the protected read. Revocation/credential rotation
 * must acquire the same repository lock, so no stale authorization can start after
 * the control event has committed.
 */
export async function withMcpClientAdmission<T>(
  repoRoot: string,
  identity: McpClientIdentity,
  bearerToken: string | undefined,
  action: () => Promise<T>,
): Promise<{ allowed: false; decision: AdmissionDecision } | { allowed: true; value: T }> {
  return withLock(repoRoot, async () => {
    const decision = await mcpClientAdmissionUnlocked(repoRoot, identity, bearerToken);
    if (!decision.allowed) return { allowed: false, decision };
    // Ledger signature verification can take time. Expiry must still be valid
    // at the exact point the protected operation is about to start.
    if (!decision.approvedUntil || Date.parse(decision.approvedUntil) <= Date.now()) {
      return {
        allowed: false,
        decision: { allowed: false, status: 'EXPIRED', reason: 'read-only approval expired before the protected operation started' },
      };
    }
    return { allowed: true, value: await action() };
  });
}

export async function enrollMcpClient(
  repoRoot: string,
  connectionId: string,
  reason: string,
  options: { cliEntrypoint?: string; requireLauncher?: boolean } = {},
): Promise<{ credentialFingerprint: string; launcherPath?: string }> {
  if (!await hasActiveLedgerKey()) throw new Error('a trusted Ed25519 ledger key is required; run: wrrntline ledger keygen');
  if (reason.trim().length < 8 || reason.length > 500) throw new Error('reason must be 8..500 characters');
  return withLock(repoRoot, async () => {
    const inventory = await loadConnectionInventoryUnlocked(repoRoot);
    if (inventory.integrityIssues.length > 0) throw new Error(`cannot enroll while ledger integrity is in doubt: ${inventory.integrityIssues[0]}`);
    // Preflight cache integrity before even looking up an unverified cached identity.
    // A corrupt cache must not leave a partial credential or ledger mutation.
    await readMcpObservationsUnlocked(repoRoot);
    const row = inventory.rows.find(r => r.connectionId === connectionId);
    if (!row || row.status === 'SUSPICIOUS') throw new Error('connection must be observed and non-suspicious before enrollment');
    if (row.credentialFingerprint && row.status !== 'REVOKED') {
      throw new Error('client already has an enrolled credential; revoke it before re-enrolling');
    }
    // Keep the unverified observation until the signed identity and credential
    // records are durable. If enrollment fails before then, the client remains
    // visible for a safe retry and no partial authority is granted.
    const token = randomBytes(32).toString('base64url');
    const credentialFingerprint = sha256Sync(token);
    const signedEvents = await checkedLedger(repoRoot);
    const hasSignedObservation = signedEvents.some(event =>
      event.type === 'connection_seen'
      && event.connection_id === row.connectionId
      && event.fingerprint === row.fingerprint,
    );
    let launcherPath: string | undefined;
    try {
      // Persist the secret first in a private per-user file; if the signed ledger
      // write fails, remove it. No plaintext credential is returned to callers.
      await saveMcpClientCredential(repoRoot, row.connectionId, token);
      launcherPath = await createMcpClientLauncher(repoRoot, row.connectionId, options.cliEntrypoint);
      if (options.requireLauncher && process.platform !== 'win32' && !launcherPath) {
        throw new Error('could not create the private MCP launcher; use the installed Warrantline CLI or build the CLI before enrolling');
      }
      if (!hasSignedObservation) {
        await appendConnectionEventUnlocked(repoRoot, {
          type: 'connection_seen',
          connection_id: row.connectionId,
          fingerprint: row.fingerprint,
          connection_type: 'mcp_client',
          client_name: row.clientName,
          client_version: row.clientVersion,
          protocol_version: row.protocolVersion,
          identity_source: 'peer_asserted_mcp_client_info',
        });
      }
      await appendConnectionEventUnlocked(repoRoot, {
        type: 'connection_credential_set',
        connection_id: row.connectionId,
        fingerprint: row.fingerprint,
        credential_fingerprint: credentialFingerprint,
        reason: reason.trim(),
      });
    } catch (error) {
      await removeMcpClientCredential(repoRoot, row.connectionId).catch(() => undefined);
      throw error;
    }
    // The signed enrollment is already durable. Cache cleanup is best-effort:
    // a stale discovery record cannot grant authority and must not turn a
    // successful enrollment into an ambiguous failure.
    try {
      await removeMcpObservationUnlocked(repoRoot, row.connectionId);
    } catch (error) {
      process.stderr.write('[Warrantline] enrolled MCP client but could not clean its observation cache: ' + String((error as Error).message) + '\n');
    }
    return { credentialFingerprint, ...(launcherPath ? { launcherPath } : {}) };
  });
}

export async function approveMcpConnection(
  repoRoot: string,
  connectionId: string,
  reason: string,
  ttlHours = 8,
  expectedCredentialFingerprint?: string,
): Promise<{ expiresAt: string }> {
  if (!await hasActiveLedgerKey()) throw new Error('a trusted Ed25519 ledger key is required; run: wrrntline ledger keygen');
  if (reason.trim().length < 8 || reason.length > 500) throw new Error('reason must be 8..500 characters');
  if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 24) throw new Error('TTL must be an integer from 1 to 24 hours');
  return withLock(repoRoot, async () => {
    const inventory = await loadConnectionInventoryUnlocked(repoRoot);
    if (inventory.integrityIssues.length > 0) throw new Error(`cannot approve while ledger integrity is in doubt: ${inventory.integrityIssues[0]}`);
    const row = inventory.rows.find(r => r.connectionId === connectionId);
    if (!row || !row.credentialFingerprint || row.status === 'SUSPICIOUS' || row.status === 'REVOKED') {
      throw new Error('connection must be observed and credential-enrolled; revoked credentials must be re-enrolled before approval');
    }
    if (expectedCredentialFingerprint !== undefined
      && row.credentialFingerprint !== expectedCredentialFingerprint) {
      throw new Error('client credential changed after operator confirmation; review the connection again before approval');
    }
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString();
    await appendConnectionEventUnlocked(repoRoot, {
      type: 'connection_approved',
      connection_id: row.connectionId,
      fingerprint: row.fingerprint,
      scope: 'mcp.read-only',
      credential_fingerprint: row.credentialFingerprint,
      reason: reason.trim(),
      expires_at: expiresAt,
    });
    const after = await loadConnectionInventoryUnlocked(repoRoot);
    if (after.rows.find(r => r.connectionId === connectionId)?.status !== 'APPROVED') {
      throw new Error('approval did not verify as active; connection remains blocked');
    }
    return { expiresAt };
  });
}

export async function revokeMcpConnection(repoRoot: string, connectionId: string, reason: string): Promise<void> {
  if (!await hasActiveLedgerKey()) throw new Error('a trusted Ed25519 ledger key is required; run: wrrntline ledger keygen');
  if (reason.trim().length < 8 || reason.length > 500) throw new Error('reason must be 8..500 characters');
  await withLock(repoRoot, async () => {
    const inventory = await loadConnectionInventoryUnlocked(repoRoot);
    if (inventory.integrityIssues.length > 0) throw new Error(`cannot revoke while ledger integrity is in doubt: ${inventory.integrityIssues[0]}`);
    const row = inventory.rows.find(r => r.connectionId === connectionId);
    if (!row) throw new Error(`unknown MCP connection: ${connectionId}`);
    if (!row.credentialFingerprint || row.status === 'UNVERIFIED') {
      throw new Error('only a signed, credential-enrolled MCP client can be revoked; unverified cache observations are not authority');
    }
    await appendConnectionEventUnlocked(repoRoot, {
      type: 'connection_revoked',
      connection_id: row.connectionId,
      fingerprint: row.fingerprint,
      reason: reason.trim(),
    });
    const after = await loadConnectionInventoryUnlocked(repoRoot);
    if (after.rows.find(r => r.connectionId === connectionId)?.status !== 'REVOKED') {
      throw new Error('revocation did not verify as active');
    }
    await removeMcpClientCredential(repoRoot, connectionId);
  });
}

export function formatConnectionInventory(inventory: ConnectionInventory): string {
  const lines = ['ICON  STATUS       CONNECTION ID               CLIENT / VERSION'];
  if (inventory.runtimeAccess === 'blocked_unsupported_platform') {
    lines.push('RUNTIME ACCESS: BLOCKED — native operator approval and protected-secret storage are not implemented on this platform.');
  }
  for (const row of inventory.rows) {
    lines.push(`${row.icon}    ${row.status.padEnd(12)} ${row.connectionId.padEnd(28)} ${row.clientName}/${row.clientVersion}`);
    lines.push(`  Source: peer-asserted clientInfo (not vendor/model attestation); fingerprint ${row.fingerprint.slice(0, 16)}…`);
    lines.push(`  Last seen: ${row.lastSeen}`);
    if (row.credentialFingerprint) lines.push(`  Credential fingerprint: ${row.credentialFingerprint.slice(0, 16)}…`);
    if (row.approvedUntil) lines.push(`  Read-only approval expires: ${row.approvedUntil}`);
    if (row.reason) lines.push(`  Reason: ${row.reason}`);
    if (row.warning) lines.push(`  WARNING: ${row.warning}`);
    if (row.lastDeniedAt) lines.push(`  Last denied ${row.lastDeniedMethod}: ${row.lastDenialReason}${row.lastDeniedTool ? ` (tool: ${row.lastDeniedTool})` : ''} at ${row.lastDeniedAt}`);
  }
  if (inventory.rows.length === 0) lines.push('No MCP clients have been observed.');
  for (const issue of inventory.integrityIssues) lines.push(`INTEGRITY WARNING: ${issue}`);
  for (const warning of inventory.observationWarnings ?? []) lines.push(`OBSERVATION WARNING: ${warning}`);
  return lines.join('\n');
}
