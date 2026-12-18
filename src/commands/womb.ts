import { ChildIdSchema } from '../core/schemas.js';
import {
  checkRegisteredWombContractFiles, evaluateWombContract, loadWombContract,
  readWombVerificationDocuments, replayWombContracts, resolveRepoFile, sha256,
} from '../core/womb.js';
import { replayChildren } from '../core/children.js';
import { assertOnBaseBranch } from '../io/branch-guard.js';
import { withLock } from '../io/lock.js';
import { appendLedger, nextEventId, readLedger } from '../services/ledger.js';

function nowIso(): string { return new Date().toISOString(); }

function findActiveChild(events: Awaited<ReturnType<typeof readLedger>>['events'], childId: string) {
  const child = replayChildren(events).find(item => item.childId === childId);
  if (!child) throw new Error('child not found: ' + childId);
  if (child.status !== 'active') throw new Error('Womb operations require an active child');
  return child;
}

export async function checkWombContract(repoRoot: string, file: string) {
  const loaded = await loadWombContract(repoRoot, file);
  return {
    contract: loaded.contract, file: loaded.file, sha256: loaded.sha256,
    entrypointSha256: loaded.entrypointSha256,
    rule_count: loaded.contract.contracts.requires.length
      + loaded.contract.contracts.ensures.length
      + loaded.contract.contracts.invariants.length,
  };
}

export async function registerWombContract(
  repoRoot: string, childIdInput: string, file: string,
  options: { allowBranch?: boolean; baseBranch?: string } = {},
) {
  const childId = ChildIdSchema.parse(childIdInput);
  const loaded = await loadWombContract(repoRoot, file);
  if (loaded.contract.child_id !== childId) {
    throw new Error('contract child_id ' + loaded.contract.child_id + ' does not match ' + childId);
  }
  await assertOnBaseBranch(repoRoot, options.baseBranch ?? 'main', { allowBranch: options.allowBranch });
  return withLock(repoRoot, async () => {
    const { events, malformed } = await readLedger(repoRoot);
    if (malformed.length > 0) throw new Error('cannot register a Womb contract while the ledger is malformed');
    findActiveChild(events, childId);
    const existing = replayWombContracts(events);
    if (existing.some(item => item.childId === childId
        && item.contractId === loaded.contract.contract_id && item.version === loaded.contract.version)) {
      throw new Error('Womb contract version is already registered: '
        + loaded.contract.contract_id + '@' + loaded.contract.version);
    }
    const ruleCount = loaded.contract.contracts.requires.length
      + loaded.contract.contracts.ensures.length
      + loaded.contract.contracts.invariants.length;
    const ts = nowIso();
    await appendLedger(repoRoot, {
      v: 1, id: await nextEventId(repoRoot), ts, type: 'womb_contract_registered',
      child_id: childId, contract_id: loaded.contract.contract_id, version: loaded.contract.version,
      file: loaded.file, contract_sha256: loaded.sha256,
      language: loaded.contract.implementation.language,
      entrypoint: loaded.contract.implementation.entrypoint,
      entrypoint_sha256: loaded.entrypointSha256, rules: ruleCount,
    });
    return {
      childId, contractId: loaded.contract.contract_id, version: loaded.contract.version,
      file: loaded.file, sha256: loaded.sha256, entrypointSha256: loaded.entrypointSha256,
      rules: ruleCount, registeredAt: ts,
    };
  });
}

export async function verifyWombContract(
  repoRoot: string, childIdInput: string, contractId: string, inputPath: string, outputPath: string,
  options: { allowBranch?: boolean; baseBranch?: string } = {},
) {
  const childId = ChildIdSchema.parse(childIdInput);
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(contractId)) {
    throw new Error('contract ID must be a lowercase kebab-case identifier');
  }
  await assertOnBaseBranch(repoRoot, options.baseBranch ?? 'main', { allowBranch: options.allowBranch });
  return withLock(repoRoot, async () => {
    const { events, malformed } = await readLedger(repoRoot);
    if (malformed.length > 0) throw new Error('cannot verify a Womb contract while the ledger is malformed');
    findActiveChild(events, childId);
    const registrations = replayWombContracts(events);
    const registration = [...registrations].reverse().find(item =>
      item.childId === childId && item.contractId === contractId);
    if (!registration) throw new Error('no registered Womb contract for ' + childId + ': ' + contractId);

    const [contractFile, entrypointFile, documents] = await Promise.all([
      resolveRepoFile(repoRoot, registration.file, 256 * 1024),
      resolveRepoFile(repoRoot, registration.entrypoint, 20 * 1024 * 1024),
      readWombVerificationDocuments(repoRoot, inputPath, outputPath),
    ]);
    const observedContractSha = sha256(contractFile.bytes);
    const observedEntrypointSha = sha256(entrypointFile.bytes);
    const integrityOk = observedContractSha === registration.sha256
      && observedEntrypointSha === registration.entrypointSha256;
    let checks: ReturnType<typeof evaluateWombContract> = [];
    if (integrityOk) {
      const loaded = await loadWombContract(repoRoot, registration.file);
      if (loaded.contract.child_id !== childId
          || loaded.contract.contract_id !== registration.contractId
          || loaded.contract.version !== registration.version) {
        throw new Error('registered contract identity does not match its ledger record');
      }
      checks = evaluateWombContract(loaded.contract, documents.input.value, documents.output.value);
    }
    const failedRules = [
      ...(observedContractSha !== registration.sha256 ? ['contract-integrity'] : []),
      ...(observedEntrypointSha !== registration.entrypointSha256 ? ['entrypoint-integrity'] : []),
      ...checks.filter(item => !item.passed).map(item => item.phase + ':' + item.id),
    ];
    const passed = integrityOk && failedRules.length === 0;
    const ts = nowIso();
    await appendLedger(repoRoot, {
      v: 1, id: await nextEventId(repoRoot), ts, type: 'womb_contract_verified',
      child_id: childId, contract_id: registration.contractId, version: registration.version,
      contract_sha256: registration.sha256, observed_contract_sha256: observedContractSha,
      observed_entrypoint_sha256: observedEntrypointSha,
      input_sha256: documents.input.sha256, output_sha256: documents.output.sha256,
      integrity_ok: integrityOk, passed, checks: checks.length, failed_rules: failedRules,
      checker_version: 'womb-ir-checker/0.1.0',
    });
    return {
      childId, contractId: registration.contractId, version: registration.version,
      passed, integrityOk, checks, failedRules, inputSha256: documents.input.sha256,
      outputSha256: documents.output.sha256, observedContractSha256: observedContractSha,
      observedEntrypointSha256: observedEntrypointSha, recordedAt: ts,
    };
  });
}

export function formatWombCheck(result: Awaited<ReturnType<typeof checkWombContract>>): string {
  return [
    'Womb IR contract valid: ' + result.contract.contract_id + '@' + result.contract.version,
    '  child: ' + result.contract.child_id,
    '  implementation: ' + result.contract.implementation.language + ' (' + result.contract.implementation.entrypoint + ')',
    '  SHA-256: ' + result.sha256,
    '  entrypoint SHA-256: ' + result.entrypointSha256,
    '  rules: ' + result.rule_count,
    '  mode: declarative JSON contract; no child code executed',
  ].join('\n');
}

export function formatWombVerification(result: Awaited<ReturnType<typeof verifyWombContract>>): string {
  const lines = [
    'Womb contract ' + (result.passed ? 'PASS' : 'FAIL') + ': ' + result.contractId + '@' + result.version,
    '  child: ' + result.childId,
    '  integrity: ' + (result.integrityOk ? 'verified' : 'FAILED'),
    '  checks: ' + result.checks.length,
    '  input SHA-256: ' + result.inputSha256,
    '  output SHA-256: ' + result.outputSha256,
  ];
  for (const check of result.checks) {
    lines.push('  ' + (check.passed ? 'PASS' : 'FAIL') + ' ' + check.phase + ':' + check.id + ' — ' + check.reason);
  }
  if (result.failedRules.length > 0) lines.push('  failed rules: ' + result.failedRules.join(', '));
  lines.push('  ledger: verification attempt recorded');
  lines.push('  guarantee: runtime I/O contract check, not a formal proof');
  return lines.join('\n');
}

export async function wombDoctorFindings(repoRoot: string, events: Awaited<ReturnType<typeof readLedger>>['events']) {
  const registrations = replayWombContracts(events);
  return checkRegisteredWombContractFiles(repoRoot, registrations);
}
