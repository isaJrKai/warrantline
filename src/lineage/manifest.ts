// Offline, signed lineage manifests for Warrantline-governed AI artifacts.
// This is provenance and bounded delegation, not a model-safety verdict or runtime admission.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { sha256Sync } from '../io/hash.js';

const SIGNING_DOMAIN = 'WARRANTLINE:AI-LINEAGE:MANIFEST:v1\0';
const KEY_FILE_LIMIT = 16 * 1024;
const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const KEY_ID_PATTERN = /^[a-f0-9]{64}$/;

const AgentIdSchema = z.string().regex(
  /^agent_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
);
const DigestSchema = z.string().regex(DIGEST_PATTERN);
const DateTimeSchema = z.string().datetime({ offset: true });
const CapabilitySchema = z.string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9]*(?:[.:/_-][a-z0-9]+)*$/);
const ParentSchema = z.object({
  child_id: z.string().regex(/^CH-\d{4}$/),
  agent_id: AgentIdSchema,
  artifact_digest: DigestSchema,
  relation: z.enum(['created', 'fine_tuned_from', 'distilled_from', 'merged_from', 'derived_from']),
}).strict();

const DraftFields = {
  schema_version: z.literal(1),
  child_id: z.string().regex(/^CH-\d{4}$/),
  agent_id: AgentIdSchema.optional(),
  artifact_digest: DigestSchema,
  parents: z.array(ParentSchema).max(32),
  created_by: z.object({
    authority_id: z.string().min(1).max(128),
  }).strict(),
  // null means the portable manifest has not yet been anchored to a ledger event.
  creation_event_id: z.string().min(1).max(128).nullable(),
  capabilities: z.array(CapabilitySchema).max(128),
  issued_at: DateTimeSchema,
  not_before: DateTimeSchema,
  expires_at: DateTimeSchema,
  policy_digest: DigestSchema,
};

export const LineageManifestDraftSchema = z.object(DraftFields).strict().superRefine((value, ctx) => {
  const parentIds = new Set<string>();
  for (const parent of value.parents) {
    if (parentIds.has(parent.agent_id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a parent agent may appear only once', path: ['parents'] });
    }
    parentIds.add(parent.agent_id);
  }

  const capabilitySet = new Set<string>();
  for (const capability of value.capabilities) {
    if (capabilitySet.has(capability)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'capabilities must be unique', path: ['capabilities'] });
    }
    capabilitySet.add(capability);
  }

  const issued = Date.parse(value.issued_at);
  const notBefore = Date.parse(value.not_before);
  const expires = Date.parse(value.expires_at);
  if (!(issued < expires)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'expires_at must be after issued_at', path: ['expires_at'] });
  }
  if (!(notBefore < expires)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'expires_at must be after not_before', path: ['expires_at'] });
  }
  if (notBefore < issued) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'not_before cannot precede issued_at', path: ['not_before'] });
  }
});

const UnsignedManifestSchema = z.object({
  schema_version: z.literal(1),
  child_id: z.string().regex(/^CH-\d{4}$/),
  agent_id: AgentIdSchema,
  artifact_digest: DigestSchema,
  parents: z.array(ParentSchema).max(32),
  created_by: z.object({
    authority_id: z.string().min(1).max(128),
    key_id: z.string().regex(KEY_ID_PATTERN),
  }).strict(),
  creation_event_id: z.string().min(1).max(128).nullable(),
  capabilities: z.array(CapabilitySchema).max(128),
  issued_at: DateTimeSchema,
  not_before: DateTimeSchema,
  expires_at: DateTimeSchema,
  policy_digest: DigestSchema,
}).strict();

export const LineageManifestSchema = z.object({
  ...UnsignedManifestSchema.shape,
  signature: z.object({
    algorithm: z.literal('Ed25519'),
    key_id: z.string().regex(KEY_ID_PATTERN),
    value: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }).strict(),
}).strict().superRefine((value, ctx) => {
  const parentIds = new Set<string>();
  for (const parent of value.parents) {
    if (parentIds.has(parent.agent_id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a parent agent may appear only once', path: ['parents'] });
    }
    parentIds.add(parent.agent_id);
  }
  const capabilitySet = new Set<string>();
  for (const capability of value.capabilities) {
    if (capabilitySet.has(capability)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'capabilities must be unique', path: ['capabilities'] });
    }
    capabilitySet.add(capability);
  }
  const issued = Date.parse(value.issued_at);
  const notBefore = Date.parse(value.not_before);
  const expires = Date.parse(value.expires_at);
  if (!(issued < expires)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'expires_at must be after issued_at', path: ['expires_at'] });
  }
  if (!(notBefore < expires)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'expires_at must be after not_before', path: ['expires_at'] });
  }
  if (notBefore < issued) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'not_before cannot precede issued_at', path: ['not_before'] });
  }
});

export type LineageManifestDraft = z.infer<typeof LineageManifestDraftSchema>;
export type LineageManifest = z.infer<typeof LineageManifestSchema>;

export interface GeneratedLineageKeyPair {
  keyId: string;
  privateKeyPem: string;
  publicKeyPem: string;
}

export interface GeneratedLineageAuthorityKey {
  keyId: string;
  privateKeyPath: string;
  publicKeyPath: string;
}

export interface LineageVerificationReport {
  valid: boolean;
  manifestCount: number;
  activeAgentIds: string[];
  inactiveAgentIds: string[];
  issues: string[];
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
    trusted: path.join(root, 'trusted-lineage-keys'),
    privateKey: path.join(keys, 'lineage-authority-ed25519-private.pem'),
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
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
}

function signaturePayload(manifest: Omit<LineageManifest, 'signature'>): Buffer {
  return Buffer.concat([
    Buffer.from(SIGNING_DOMAIN, 'utf8'),
    Buffer.from(canonicalJson(manifest), 'utf8'),
  ]);
}

export function digestArtifact(bytes: Uint8Array | string): string {
  return 'sha256:' + sha256Sync(bytes);
}

/** Stable digest of the canonical signed manifest object. */
export function digestLineageManifest(manifest: LineageManifest): string {
  return sha256Sync(Buffer.from(canonicalJson(manifest), 'utf8'));
}

export function generateLineageKeyPair(): GeneratedLineageKeyPair {
  const pair = generateKeyPairSync('ed25519');
  const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { keyId: publicKeyId(pair.publicKey), privateKeyPem, publicKeyPem };
}

export function signLineageManifest(input: unknown, privateKeyPem: string): LineageManifest {
  const draft = LineageManifestDraftSchema.parse(input);
  const privateKey = createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('lineage manifest signing requires an Ed25519 private key');
  }

  const keyId = publicKeyId(createPublicKey(privateKey));
  const unsigned = UnsignedManifestSchema.parse({
    ...draft,
    agent_id: draft.agent_id ?? 'agent_' + randomUUID(),
    created_by: { ...draft.created_by, key_id: keyId },
  });
  const signature = cryptoSign(null, signaturePayload(unsigned), privateKey).toString('base64');
  return LineageManifestSchema.parse({
    ...unsigned,
    signature: { algorithm: 'Ed25519', key_id: keyId, value: signature },
  });
}

function extractManifestArray(input: unknown): unknown {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && 'manifests' in input) {
    return (input as { manifests: unknown }).manifests;
  }
  return input;
}

export function verifyLineageBundle(
  input: unknown,
  trustedPublicKeyPems: readonly string[],
  now: Date = new Date(),
): LineageVerificationReport {
  const parsed = z.array(LineageManifestSchema).min(1).max(1024).safeParse(extractManifestArray(input));
  if (!parsed.success) {
    return {
      valid: false,
      manifestCount: 0,
      activeAgentIds: [],
      inactiveAgentIds: [],
      issues: parsed.error.issues.map(issue => {
        const location = issue.path.length > 0 ? issue.path.join('.') + ': ' : '';
        return location + issue.message;
      }),
    };
  }

  const manifests = parsed.data;
  const issues: string[] = [];
  const trustedKeys = new Map<string, KeyObject>();
  for (const pem of trustedPublicKeyPems) {
    try {
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== 'ed25519') {
        issues.push('a trust anchor is not an Ed25519 public key');
        continue;
      }
      trustedKeys.set(publicKeyId(key), key);
    } catch {
      issues.push('a trust anchor could not be parsed as a public key');
    }
  }
  if (trustedKeys.size === 0) issues.push('no usable public-key trust anchors were supplied');

  const byId = new Map<string, LineageManifest>();
  for (const manifest of manifests) {
    if (byId.has(manifest.agent_id)) {
      issues.push('duplicate agent_id in bundle: ' + manifest.agent_id);
    } else {
      byId.set(manifest.agent_id, manifest);
    }

    if (manifest.created_by.key_id !== manifest.signature.key_id) {
      issues.push(manifest.agent_id + ': created_by.key_id does not match signature.key_id');
    }
    const trustedKey = trustedKeys.get(manifest.signature.key_id);
    if (!trustedKey) {
      issues.push(manifest.agent_id + ': signer is not in the explicit trust anchors (' + manifest.signature.key_id + ')');
    } else {
      try {
        const bytes = Buffer.from(manifest.signature.value, 'base64');
        const { signature: _signature, ...unsignedFields } = manifest;
        const canonical = UnsignedManifestSchema.parse(unsignedFields);
        const validBase64 = bytes.length === 64 && bytes.toString('base64') === manifest.signature.value;
        if (!validBase64 || !cryptoVerify(null, signaturePayload(canonical), trustedKey, bytes)) {
          issues.push(manifest.agent_id + ': Ed25519 signature is invalid or the manifest was modified');
        }
      } catch {
        issues.push(manifest.agent_id + ': signature could not be verified');
      }
    }
  }

  for (const child of manifests) {
    for (const edge of child.parents) {
      const parent = byId.get(edge.agent_id);
      if (!parent) {
        issues.push(child.agent_id + ': missing parent manifest ' + edge.agent_id);
        continue;
      }
      if (parent.child_id !== edge.child_id) {
        issues.push(child.agent_id + ': parent child identity mismatch for ' + edge.agent_id);
      }
      if (parent.artifact_digest !== edge.artifact_digest) {
        issues.push(child.agent_id + ': parent artifact digest mismatch for ' + edge.agent_id);
      }
      const parentCapabilities = new Set(parent.capabilities);
      for (const capability of child.capabilities) {
        if (!parentCapabilities.has(capability)) {
          issues.push(child.agent_id + ': capability escalation (' + capability + ') beyond parent ' + edge.agent_id);
        }
      }
      if (Date.parse(child.issued_at) < Date.parse(parent.not_before)
        || Date.parse(child.issued_at) >= Date.parse(parent.expires_at)) {
        issues.push(child.agent_id + ': child was not issued while parent ' + edge.agent_id + ' was valid');
      }
      if (Date.parse(child.not_before) < Date.parse(parent.not_before)) {
        issues.push(child.agent_id + ': child not_before precedes parent ' + edge.agent_id);
      }
      if (Date.parse(child.expires_at) > Date.parse(parent.expires_at)) {
        issues.push(child.agent_id + ': child expiry exceeds parent ' + edge.agent_id);
      }
    }
  }

  const state = new Map<string, 'visiting' | 'visited'>();
  const visit = (agentId: string): void => {
    const current = state.get(agentId);
    if (current === 'visiting') {
      issues.push('lineage graph contains a cycle at ' + agentId);
      return;
    }
    if (current === 'visited') return;
    state.set(agentId, 'visiting');
    const manifest = byId.get(agentId);
    for (const edge of manifest?.parents ?? []) {
      if (byId.has(edge.agent_id)) visit(edge.agent_id);
    }
    state.set(agentId, 'visited');
  };
  for (const manifest of manifests) visit(manifest.agent_id);

  const nowMs = now.getTime();
  const activeAgentIds: string[] = [];
  const inactiveAgentIds: string[] = [];
  for (const manifest of manifests) {
    if (nowMs >= Date.parse(manifest.not_before) && nowMs < Date.parse(manifest.expires_at)) {
      activeAgentIds.push(manifest.agent_id);
    } else {
      inactiveAgentIds.push(manifest.agent_id);
    }
  }

  return {
    valid: issues.length === 0,
    manifestCount: manifests.length,
    activeAgentIds,
    inactiveAgentIds,
    issues: [...new Set(issues)],
  };
}

async function readPrivateKey(): Promise<string> {
  const paths = keyPaths();
  const flags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW);
  const handle = await open(paths.privateKey, flags);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('lineage authority private key must be a regular file');
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
      throw new Error('lineage authority private key permissions are too broad; run chmod 600 on ' + paths.privateKey);
    }
    if (info.size > KEY_FILE_LIMIT) throw new Error('lineage authority private key file is unexpectedly large');
    const pem = await handle.readFile('utf8');
    if (Buffer.byteLength(pem) > KEY_FILE_LIMIT) throw new Error('lineage authority private key file is unexpectedly large');
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== 'ed25519') {
      throw new Error('active lineage authority key is not Ed25519');
    }
    const keyId = publicKeyId(createPublicKey(privateKey));
    if (!(await readTrustedPublicKey(keyId))) {
      throw new Error('active lineage authority key has no matching trusted public key; run wrrntline lineage keygen');
    }
    return pem;
  } finally {
    await handle.close();
  }
}

async function readTrustedPublicKey(keyId: string): Promise<KeyObject | null> {
  if (!KEY_ID_PATTERN.test(keyId)) return null;
  const publicKeyPath = path.join(keyPaths().trusted, keyId + '.pem');
  const flags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW);
  try {
    const handle = await open(publicKeyPath, flags);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > KEY_FILE_LIMIT) return null;
      const pem = await handle.readFile('utf8');
      if (Buffer.byteLength(pem) > KEY_FILE_LIMIT) return null;
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== 'ed25519' || publicKeyId(key) !== keyId) return null;
      return key;
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP') return null;
    throw error;
  }
}

async function storeTrustedPublicKey(publicPem: string): Promise<{ keyId: string; publicKeyPath: string }> {
  if (!publicPem.includes('BEGIN PUBLIC KEY')) {
    throw new Error('expected an Ed25519 PUBLIC KEY PEM file; never import a private key');
  }
  const key = createPublicKey(publicPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('only Ed25519 public keys can be trusted for lineage signing');
  }
  const keyId = publicKeyId(key);
  const paths = keyPaths();
  await secureDirectory(configRoot());
  await secureDirectory(paths.trusted);
  const publicKeyPath = path.join(paths.trusted, keyId + '.pem');
  const existing = await readTrustedPublicKey(keyId);
  if (existing) return { keyId, publicKeyPath };
  await writeFile(publicKeyPath, publicPem, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  return { keyId, publicKeyPath };
}

export async function generateLineageAuthorityKey(): Promise<GeneratedLineageAuthorityKey> {
  const paths = keyPaths();
  await secureDirectory(configRoot());
  await secureDirectory(paths.keys);
  await secureDirectory(paths.trusted);
  const pair = generateLineageKeyPair();
  try {
    await writeFile(paths.privateKey, pair.privateKeyPem, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('a lineage authority key already exists; key rotation is not supported by this command');
    }
    throw error;
  }
  if (process.platform !== 'win32') await chmod(paths.privateKey, 0o600);
  try {
    const trusted = await storeTrustedPublicKey(pair.publicKeyPem);
    return {
      keyId: trusted.keyId,
      privateKeyPath: paths.privateKey,
      publicKeyPath: trusted.publicKeyPath,
    };
  } catch (error) {
    await rm(paths.privateKey, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function trustLineageAuthorityPublicKeyFile(
  filePath: string,
): Promise<{ keyId: string; publicKeyPath: string }> {
  const pem = await readFile(path.resolve(filePath), 'utf8');
  return storeTrustedPublicKey(pem);
}

export async function exportLineageAuthorityPublicKey(
  outputPath: string,
): Promise<{ keyId: string; outputPath: string }> {
  const pem = await readPrivateKey();
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(privateKey);
  const target = path.resolve(outputPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, publicKey.export({ type: 'spki', format: 'pem' }).toString(), {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o644,
  });
  return { keyId: publicKeyId(publicKey), outputPath: target };
}

export async function signWithLineageAuthority(input: unknown): Promise<LineageManifest> {
  return signLineageManifest(input, await readPrivateKey());
}

export async function getTrustedLineagePublicKeys(): Promise<string[]> {
  const trustedDir = keyPaths().trusted;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(trustedDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const keys: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.pem')) continue;
    const keyId = entry.name.slice(0, -4);
    if (!KEY_ID_PATTERN.test(keyId)) continue;
    const key = await readTrustedPublicKey(keyId);
    if (key) keys.push(key.export({ type: 'spki', format: 'pem' }).toString());
  }
  return keys;
}
