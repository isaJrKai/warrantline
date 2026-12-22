// Ed25519 signatures for the local-first Warrantline event ledger.
// Private keys stay outside repositories in the user's Warrantline config directory.
// Public keys are trusted explicitly; a key ID alone is never treated as trust.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sha256Sync } from './hash.js';
import type { LedgerEvent } from '../core/schemas.js';

export interface LedgerSignature {
  algorithm: 'Ed25519';
  key_id: string;
  value: string;
}

export interface LedgerSignatureIssue {
  code: 'E_LEDGER_SIGNATURE_INVALID' | 'E_LEDGER_UNTRUSTED_KEY' | 'E_LEDGER_UNSIGNED_AFTER_SIGNING';
  eventId: string;
  message: string;
}

export interface LedgerSignatureReport {
  signedEvents: number;
  unsignedLegacyEvents: number;
  issues: LedgerSignatureIssue[];
}

export interface GeneratedLedgerKey {
  keyId: string;
  privateKeyPath: string;
  publicKeyPath: string;
}

interface ActiveSigner {
  keyId: string;
  privateKey: KeyObject;
}

function configRoot(): string {
  const direct = process.env.WRRNTLINE_CONFIG_DIR || process.env.TORCHPASS_CONFIG_DIR;
  if (direct) return path.resolve(direct);
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const current = path.join(roaming, 'Wrrntline');
    const legacy = path.join(roaming, 'Torchpass');
    return existsSync(current) || !existsSync(legacy) ? current : legacy;
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const current = path.join(xdg, 'wrrntline');
  const legacy = path.join(xdg, 'torchpass');
  return existsSync(current) || !existsSync(legacy) ? current : legacy;
}

function keyPaths(): { keys: string; trusted: string; privateKey: string } {
  const root = configRoot();
  const keys = path.join(root, 'keys');
  return {
    keys,
    trusted: path.join(root, 'trusted-keys'),
    privateKey: path.join(keys, 'ledger-ed25519-private.pem'),
  };
}

async function secureDirectory(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(dir, 0o700);
}

function publicKeyId(publicKey: KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return sha256Sync(Buffer.from(der));
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
}

function signaturePayload(event: LedgerEvent): Buffer {
  const record = event as LedgerEvent & { signature?: LedgerSignature };
  const { signature: _signature, ...payload } = record;
  return Buffer.from(canonicalJson(payload), 'utf8');
}

async function activeSigner(): Promise<ActiveSigner | null> {
  const paths = keyPaths();
  let pem: string;
  try {
    // Open once, refuse symlinks on POSIX, then inspect and read through the
    // same descriptor to avoid a check-then-open filesystem race.
    const flags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW);
    const handle = await open(paths.privateKey, flags);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('active ledger private key must be a regular file, not a symlink');
      if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
        throw new Error('active ledger private key permissions are too broad; run chmod 600 on ' + paths.privateKey);
      }
      if (info.size > 16 * 1024) throw new Error('active ledger private key file is unexpectedly large');
      pem = await handle.readFile('utf8');
      if (Buffer.byteLength(pem) > 16 * 1024) throw new Error('active ledger private key file is unexpectedly large');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }

  const privateKey = createPrivateKey(pem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('active ledger private key is not an Ed25519 key');
  }
  const publicKey = createPublicKey(privateKey);
  const keyId = publicKeyId(publicKey);
  if (!(await trustedPublicKey(keyId))) {
    throw new Error('active signing key has no matching locally trusted public key; restore its public key or run wrrntline ledger keygen with a new key');
  }
  return { keyId, privateKey };
}

async function storeTrustedPublicKey(publicPem: string): Promise<{ keyId: string; publicKeyPath: string }> {
  if (!publicPem.includes('BEGIN PUBLIC KEY')) {
    throw new Error('expected an Ed25519 PUBLIC KEY PEM file; never import a private key');
  }
  const publicKey = createPublicKey(publicPem);
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('only Ed25519 public keys can be trusted for ledger signing');
  }
  const keyId = publicKeyId(publicKey);
  const paths = keyPaths();
  await secureDirectory(configRoot());
  await secureDirectory(paths.trusted);
  const publicKeyPath = path.join(paths.trusted, keyId + '.pem');
  try {
    const existing = await readFile(publicKeyPath, 'utf8');
    const existingKey = createPublicKey(existing);
    if (publicKeyId(existingKey) !== keyId) {
      throw new Error('trusted public-key file does not match its fingerprint: ' + publicKeyPath);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await writeFile(publicKeyPath, publicPem, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  }
  return { keyId, publicKeyPath };
}

export async function generateLedgerKey(): Promise<GeneratedLedgerKey> {
  const paths = keyPaths();
  await secureDirectory(configRoot());
  await secureDirectory(paths.keys);
  await secureDirectory(paths.trusted);
  try {
    await lstat(paths.privateKey);
    throw new Error('an active Warrantline ledger key already exists; this version does not support in-place key rotation');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const pair = generateKeyPairSync('ed25519');
  const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  await writeFile(paths.privateKey, privatePem, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  if (process.platform !== 'win32') await chmod(paths.privateKey, 0o600);
  try {
    const trusted = await storeTrustedPublicKey(publicPem);
    return { keyId: trusted.keyId, privateKeyPath: paths.privateKey, publicKeyPath: trusted.publicKeyPath };
  } catch (error) {
    await rm(paths.privateKey, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function trustLedgerPublicKeyFile(filePath: string): Promise<{ keyId: string; publicKeyPath: string }> {
  const pem = await readFile(path.resolve(filePath), 'utf8');
  return storeTrustedPublicKey(pem);
}

export async function exportActiveLedgerPublicKey(outputPath: string): Promise<{ keyId: string; outputPath: string }> {
  const signer = await activeSigner();
  if (!signer) throw new Error('no active ledger signing key; run: wrrntline ledger keygen');
  const publicKey = createPublicKey(signer.privateKey);
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const target = path.resolve(outputPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, pem, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  return { keyId: signer.keyId, outputPath: target };
}

export async function signLedgerEntry<T extends LedgerEvent>(entry: T): Promise<T> {
  const signer = await activeSigner();
  if (!signer) throw new Error('no active ledger signing key');
  if (Object.prototype.hasOwnProperty.call(entry, 'signature')) {
    throw new Error('ledger event signature is assigned by Warrantline and cannot be supplied by a caller');
  }
  const value = sign(null, signaturePayload(entry), signer.privateKey).toString('base64');
  return {
    ...entry,
    signature: { algorithm: 'Ed25519', key_id: signer.keyId, value },
  } as T;
}

async function trustedPublicKey(keyId: string): Promise<KeyObject | null> {
  if (!/^[a-f0-9]{64}$/.test(keyId)) return null;
  const publicKeyPath = path.join(keyPaths().trusted, keyId + '.pem');
  try {
    // Public keys are also read from one descriptor so verification never
    // checks one path target and parses a different one after a path swap.
    const flags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW);
    const handle = await open(publicKeyPath, flags);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 16 * 1024) return null;
      const pem = await handle.readFile('utf8');
      if (Buffer.byteLength(pem) > 16 * 1024) return null;
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== 'ed25519' || publicKeyId(key) !== keyId) return null;
      return key;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') return null;
    throw error;
  }
}

export async function verifyLedgerSignatures(events: LedgerEvent[]): Promise<LedgerSignatureReport> {
  const report: LedgerSignatureReport = { signedEvents: 0, unsignedLegacyEvents: 0, issues: [] };
  let signingStarted = false;
  const keyCache = new Map<string, KeyObject | null>();

  for (const event of events) {
    const record = event as LedgerEvent & { signature?: LedgerSignature };
    const hasSignatureField = Object.prototype.hasOwnProperty.call(record, 'signature');
    const signature = record.signature;
    if (!hasSignatureField) {
      if (signingStarted) {
        report.issues.push({
          code: 'E_LEDGER_UNSIGNED_AFTER_SIGNING',
          eventId: event.id,
          message: event.id + ' is unsigned after signed ledger entries; refusing a silent downgrade',
        });
      } else {
        report.unsignedLegacyEvents++;
      }
      continue;
    }

    signingStarted = true;
    report.signedEvents++;
    if (!signature || typeof signature !== 'object' || Array.isArray(signature) || signature.algorithm !== 'Ed25519' || typeof signature.key_id !== 'string' || typeof signature.value !== 'string') {
      report.issues.push({
        code: 'E_LEDGER_SIGNATURE_INVALID',
        eventId: event.id,
        message: event.id + ' has a malformed or unsupported ledger signature',
      });
      continue;
    }

    let publicKey = keyCache.get(signature.key_id);
    if (publicKey === undefined) {
      publicKey = await trustedPublicKey(signature.key_id);
      keyCache.set(signature.key_id, publicKey);
    }
    if (!publicKey) {
      report.issues.push({
        code: 'E_LEDGER_UNTRUSTED_KEY',
        eventId: event.id,
        message: event.id + ' was signed by untrusted key ' + signature.key_id + '; import its public key with wrrntline ledger trust',
      });
      continue;
    }

    try {
      const bytes = Buffer.from(signature.value, 'base64');
      const validBase64 = bytes.length > 0 && bytes.toString('base64') === signature.value;
      if (!validBase64 || !verify(null, signaturePayload(event), publicKey, bytes)) {
        report.issues.push({
          code: 'E_LEDGER_SIGNATURE_INVALID',
          eventId: event.id,
          message: event.id + ' has an invalid Ed25519 signature; event content or signed metadata was changed',
        });
      }
    } catch {
      report.issues.push({
        code: 'E_LEDGER_SIGNATURE_INVALID',
        eventId: event.id,
        message: event.id + ' has an unreadable Ed25519 signature',
      });
    }
  }

  return report;
}

export async function hasActiveLedgerKey(): Promise<boolean> {
  return (await activeSigner()) !== null;
}

/**
 * Return the public fingerprint of this installation's active local signer.
 * A trusted public key alone is not an authorization principal: MCP controls
 * must be issued by the private key owned by this Warrantline installation.
 */
export async function getActiveLedgerKeyId(): Promise<string | null> {
  const signer = await activeSigner();
  return signer?.keyId ?? null;
}
