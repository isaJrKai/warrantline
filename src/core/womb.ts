import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { LedgerEvent } from './schemas.js';

const SAFE_RELATIVE_PATH = /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]+$/;
const RULE_PATH = /^[A-Za-z_][A-Za-z0-9_-]*(?:\[\d+\]|\.[A-Za-z_][A-Za-z0-9_-]*|\[\d+\])*$/;

const RuleSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  path: z.string().regex(RULE_PATH),
  op: z.enum(['exists', 'equals', 'type', 'min', 'max', 'non_empty', 'one_of']),
  expected: z.unknown().optional(),
}).strict().superRefine((rule, ctx) => {
  const pathSegments = rule.path.replace(/\[(\d+)\]/g, '.$1').split('.');
  if (pathSegments.some(segment => ['__proto__', 'prototype', 'constructor'].includes(segment))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'prototype-related path segments are forbidden' });
  }
  if (rule.op !== 'exists' && rule.op !== 'non_empty' && rule.expected === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'operator ' + rule.op + ' requires expected' });
  }
  if ((rule.op === 'min' || rule.op === 'max') &&
      (typeof rule.expected !== 'number' || !Number.isFinite(rule.expected))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: rule.op + ' expected must be finite' });
  }
  if (rule.op === 'type' && !['null', 'string', 'number', 'integer', 'boolean', 'array', 'object'].includes(String(rule.expected))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'unsupported JSON type assertion' });
  }
  if (rule.op === 'one_of' && (!Array.isArray(rule.expected) || rule.expected.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'one_of expected must be a non-empty array' });
  }
});

export const WombContractSchema = z.object({
  ir_version: z.literal('womb-ir/0.1'),
  contract_id: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  child_id: z.string().regex(/^CH-\d{4}$/),
  name: z.string().trim().min(1).max(100),
  purpose: z.string().trim().min(1).max(1000),
  implementation: z.object({
    language: z.enum(['python', 'typescript', 'javascript', 'rust', 'go', 'other']),
    entrypoint: z.string().regex(SAFE_RELATIVE_PATH),
    source_commit: z.string().regex(/^[0-9a-f]{7,40}$/).optional(),
  }).strict(),
  interface: z.object({
    input: z.object({ media_type: z.literal('application/json') }).strict(),
    output: z.object({ media_type: z.literal('application/json') }).strict(),
  }).strict(),
  contracts: z.object({
    requires: z.array(RuleSchema).default([]),
    ensures: z.array(RuleSchema).default([]),
    invariants: z.array(RuleSchema).default([]),
  }).strict(),
  resource_budget: z.object({
    cpu_ms: z.number().int().min(1).max(300000),
    memory_mb: z.number().int().min(1).max(4096),
    network: z.enum(['none', 'restricted', 'enabled']),
  }).strict().optional(),
}).strict().superRefine((contract, ctx) => {
  for (const [section, rules] of Object.entries(contract.contracts)) {
    const ids = new Set<string>();
    for (const rule of rules) {
      if (ids.has(rule.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate rule id in ' + section + ': ' + rule.id });
      }
      ids.add(rule.id);
    }
  }
});

export type WombContract = z.infer<typeof WombContractSchema>;
export type WombContractRegistration = {
  childId: string;
  contractId: string;
  version: string;
  file: string;
  sha256: string;
  language: string;
  entrypoint: string;
  entrypointSha256: string;
  registeredAt: string;
};
export type WombRuleResult = {
  id: string;
  phase: 'requires' | 'ensures' | 'invariants.input' | 'invariants.output';
  passed: boolean;
  reason: string;
};

export function sha256(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function parseWombContract(value: unknown): WombContract {
  return WombContractSchema.parse(value);
}

export function isSafeRepoPath(value: string): boolean {
  return SAFE_RELATIVE_PATH.test(value)
    && !value.split('/').some(part => part === '' || part === '.' || part === '..');
}

export async function resolveRepoFile(repoRoot: string, relativePath: string, maxBytes: number): Promise<{
  absolutePath: string;
  normalizedPath: string;
  bytes: Buffer;
}> {
  if (!isSafeRepoPath(relativePath)) {
    throw new Error('path must be safe POSIX repo-relative syntax without traversal or backslashes');
  }
  const root = await realpath(repoRoot);
  const actual = await realpath(path.resolve(root, ...relativePath.split('/')));
  const rel = path.relative(root, actual);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('path resolves outside the repository');
  }
  const info = await stat(actual);
  if (!info.isFile()) throw new Error('path must identify a regular file');
  if (info.size > maxBytes) throw new Error('file exceeds ' + maxBytes + ' byte limit');
  return {
    absolutePath: actual,
    normalizedPath: rel.split(path.sep).join('/'),
    bytes: await readFile(actual),
  };
}

export async function loadWombContract(repoRoot: string, file: string): Promise<{
  contract: WombContract;
  file: string;
  sha256: string;
  entrypointFile: string;
  entrypointSha256: string;
}> {
  const loaded = await resolveRepoFile(repoRoot, file, 256 * 1024);
  let raw: unknown;
  try {
    raw = JSON.parse(loaded.bytes.toString('utf8'));
  } catch (error) {
    throw new Error('contract file is not valid JSON: ' + (error as Error).message);
  }
  const contract = parseWombContract(raw);
  const entrypoint = await resolveRepoFile(repoRoot, contract.implementation.entrypoint, 20 * 1024 * 1024);
  return {
    contract,
    file: loaded.normalizedPath,
    sha256: sha256(loaded.bytes),
    entrypointFile: entrypoint.normalizedPath,
    entrypointSha256: sha256(entrypoint.bytes),
  };
}

async function loadJsonObject(repoRoot: string, file: string): Promise<{
  value: Record<string, unknown>;
  sha256: string;
}> {
  const loaded = await resolveRepoFile(repoRoot, file, 1024 * 1024);
  let value: unknown;
  try {
    value = JSON.parse(loaded.bytes.toString('utf8'));
  } catch (error) {
    throw new Error(file + ' is not valid JSON: ' + (error as Error).message);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(file + ' must contain a JSON object at its root');
  }
  return { value: value as Record<string, unknown>, sha256: sha256(loaded.bytes) };
}

type Lookup = { found: boolean; value?: unknown };

function lookupPath(root: Record<string, unknown>, expression: string): Lookup {
  const tokens = expression.replace(/\[(\d+)\]/g, '.$1').split('.');
  let current: unknown = root;
  for (const token of tokens) {
    if (current === null || typeof current !== 'object') return { found: false };
    if (/^\d+$/.test(token)) {
      if (!Array.isArray(current)) return { found: false };
      const index = Number(token);
      if (index >= current.length || !Object.prototype.hasOwnProperty.call(current, index)) return { found: false };
      current = current[index];
    } else {
      if (token === '__proto__' || token === 'prototype' || token === 'constructor') return { found: false };
      if (Array.isArray(current) || !Object.prototype.hasOwnProperty.call(current, token)) return { found: false };
      current = (current as Record<string, unknown>)[token];
    }
  }
  return { found: true, value: current };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) sorted[key] = canonical((value as Record<string, unknown>)[key]);
    return sorted;
  }
  return value;
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

function evaluateRule(rule: z.infer<typeof RuleSchema>, root: Record<string, unknown>,
                     phase: WombRuleResult['phase']): WombRuleResult {
  const found = lookupPath(root, rule.path);
  let passed = false;
  let reason = '';
  if (rule.op === 'exists') {
    passed = found.found;
    reason = passed ? 'path exists' : 'path not found: ' + rule.path;
  } else if (!found.found) {
    reason = 'path not found: ' + rule.path;
  } else if (rule.op === 'equals') {
    passed = jsonEqual(found.value, rule.expected);
    reason = passed ? 'value equals expected' : 'value differs from expected';
  } else if (rule.op === 'type') {
    const actual = jsonType(found.value);
    passed = rule.expected === 'number'
      ? typeof found.value === 'number' && Number.isFinite(found.value)
      : actual === rule.expected;
    reason = passed ? 'value has type ' + String(rule.expected)
      : 'expected type ' + String(rule.expected) + ', got ' + actual;
  } else if (rule.op === 'min' || rule.op === 'max') {
    if (typeof found.value === 'number' && Number.isFinite(found.value)) {
      passed = rule.op === 'min'
        ? found.value >= (rule.expected as number)
        : found.value <= (rule.expected as number);
      reason = passed ? rule.op + ' bound satisfied' : rule.op + ' bound violated';
    } else {
      reason = rule.op + ' requires a finite numeric value';
    }
  } else if (rule.op === 'non_empty') {
    passed = (typeof found.value === 'string' && found.value.trim().length > 0)
      || (Array.isArray(found.value) && found.value.length > 0)
      || (found.value !== null && typeof found.value === 'object' && !Array.isArray(found.value)
          && Object.keys(found.value).length > 0);
    reason = passed ? 'value is non-empty' : 'value is empty or not a supported container';
  } else if (rule.op === 'one_of') {
    passed = (rule.expected as unknown[]).some(item => jsonEqual(item, found.value));
    reason = passed ? 'value is an allowed member' : 'value is not in the allowed set';
  }
  return { id: rule.id, phase, passed, reason };
}

export function evaluateWombContract(contract: WombContract,
                                     input: Record<string, unknown>,
                                     output: Record<string, unknown>): WombRuleResult[] {
  const results: WombRuleResult[] = [];
  for (const rule of contract.contracts.requires) results.push(evaluateRule(rule, input, 'requires'));
  for (const rule of contract.contracts.ensures) results.push(evaluateRule(rule, output, 'ensures'));
  for (const rule of contract.contracts.invariants) {
    results.push(evaluateRule(rule, input, 'invariants.input'));
    results.push(evaluateRule(rule, output, 'invariants.output'));
  }
  return results;
}

export function replayWombContracts(events: LedgerEvent[]): WombContractRegistration[] {
  const childStatuses = new Map<string, string>();
  const registrations: WombContractRegistration[] = [];
  for (const event of events) {
    if (event.type === 'child_registered') {
      childStatuses.set(event.child_id, 'registered');
    } else if (event.type === 'child_status_changed') {
      const current = childStatuses.get(event.child_id);
      if (!current || current !== event.from) {
        throw new Error('Womb history has a stale child lifecycle reference: ' + event.child_id);
      }
      childStatuses.set(event.child_id, event.to);
    } else if (event.type === 'womb_contract_registered') {
      if (childStatuses.get(event.child_id) !== 'active') {
        throw new Error('Womb contract registered for an inactive child: ' + event.child_id);
      }
      if (registrations.some(item => item.childId === event.child_id
          && item.contractId === event.contract_id && item.version === event.version)) {
        throw new Error('duplicate Womb contract version: ' + event.contract_id + '@' + event.version);
      }
      registrations.push({
        childId: event.child_id, contractId: event.contract_id, version: event.version,
        file: event.file, sha256: event.contract_sha256, language: event.language,
        entrypoint: event.entrypoint, entrypointSha256: event.entrypoint_sha256,
        registeredAt: event.ts,
      });
    } else if (event.type === 'womb_contract_verified') {
      if (childStatuses.get(event.child_id) !== 'active') {
        throw new Error('Womb verification recorded for an inactive child: ' + event.child_id);
      }
      const registered = [...registrations].reverse().find(item =>
        item.childId === event.child_id && item.contractId === event.contract_id
        && item.version === event.version && item.sha256 === event.contract_sha256);
      if (!registered) {
        throw new Error('Womb verification has no preceding registered contract: ' + event.contract_id + '@' + event.version);
      }
      const actualIntegrity = event.observed_contract_sha256 === event.contract_sha256
        && event.observed_entrypoint_sha256 === registered.entrypointSha256;
      if (event.integrity_ok !== actualIntegrity) {
        throw new Error('Womb verification has an inconsistent integrity verdict: ' + event.contract_id);
      }
      if (event.passed !== (event.integrity_ok && event.failed_rules.length === 0)) {
        throw new Error('Womb verification has an inconsistent pass/fail verdict: ' + event.contract_id);
      }
    }
  }
  return registrations;
}

export async function readWombVerificationDocuments(repoRoot: string, inputPath: string, outputPath: string) {
  const [input, output] = await Promise.all([
    loadJsonObject(repoRoot, inputPath), loadJsonObject(repoRoot, outputPath),
  ]);
  return { input, output };
}

export async function checkRegisteredWombContractFiles(
  repoRoot: string, registrations: WombContractRegistration[],
): Promise<string[]> {
  const issues: string[] = [];
  for (const item of registrations) {
    try {
      const [contractFile, entrypointFile] = await Promise.all([
        resolveRepoFile(repoRoot, item.file, 256 * 1024),
        resolveRepoFile(repoRoot, item.entrypoint, 20 * 1024 * 1024),
      ]);
      if (sha256(contractFile.bytes) !== item.sha256) {
        issues.push(item.contractId + '@' + item.version + ': contract file hash differs from registered hash');
      }
      if (sha256(entrypointFile.bytes) !== item.entrypointSha256) {
        issues.push(item.contractId + '@' + item.version + ': implementation entrypoint hash differs from registered hash');
      }
    } catch (error) {
      issues.push(item.contractId + '@' + item.version + ': ' + (error as Error).message);
    }
  }
  return issues;
}
