// wrrntline doctor command. Spec §7.3a.
// Structural integrity only — never stale or conflicts.
// Errors (exit 3): unparseable files, duplicate IDs, ledger parse failures,
//   truncated ledger line, non-increasing IDs, locked hash mismatch,
//   decision hash mismatch, invalid secret patterns, invalid policy,
//   orphan reports, stale worktrees.
// Warnings (exit 0): report whose task is done/rejected, several terminal events,
//   missing gitignore, STATE.md over 60 lines.
import { readLedger, rewriteLedger, eventHash } from '../services/ledger.js';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import * as yaml from 'yaml';
import { git } from '../services/git.js';
import { sha256Sync } from '../io/hash.js';
import { replay } from '../core/ledger-replay.js';
import { readFileAtRef } from '../services/git.js';
import { withLock } from '../io/lock.js';
import type { LedgerEvent } from '../core/schemas.js';
import { verifyLedgerSignatures } from '../io/ledger-signing.js';
import { replayChildren } from '../core/children.js';
import { replayLineageRegistrations } from '../core/lineage.js';
import { replayWombContracts, checkRegisteredWombContractFiles } from '../core/womb.js';
import { getCognitionSnapshot } from '../cognition/facade.js';

function parseFrontMatter(text: string): { frontMatter: Record<string, unknown>; body: string } | null {
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  try {
    return { frontMatter: yaml.parse(m[1] ?? '') as Record<string, unknown>, body: m[2] ?? '' };
  } catch {
    return null;
  }
}

interface DoctorFinding {
  level: 'error' | 'warning';
  code: string;
  message: string;
  fix?: string;
}

export async function doctor(repoRoot: string): Promise<{ findings: DoctorFinding[]; hasErrors: boolean }> {
  const findings: DoctorFinding[] = [];

  // 1. Check ledger parseability
  const { events, malformed } = await readLedger(repoRoot);
  const hasSignedHistory = events.some(e => Object.prototype.hasOwnProperty.call(e, 'signature'));
  const ledgerRepairHint = hasSignedHistory
    ? 'Signed ledger history cannot be rewritten by doctor --fix; restore authentic signed events or reconcile the merge without rewriting signed entries'
    : 'Run: wrrntline doctor --fix (renumbers events, remaps claim/run IDs, and rebuilds the hash chain)';
  if (malformed.length > 0) {
    for (const m of malformed) {
      findings.push({
        level: 'error',
        code: 'E_LEDGER_MALFORMED',
        message: `ledger.jsonl:${m.line}: malformed JSON`,
        fix: 'Edit or remove the malformed line. Run: wrrntline doctor --fix (not implemented)',
      });
    }
  }

  // 2. Check non-increasing ledger IDs
  let lastId = 0;
  for (const e of events) {
    const num = parseInt(e.id.split('-')[1] ?? '0', 10);
    if (num <= lastId && lastId > 0) {
      findings.push({
        level: 'error',
        code: 'E_NON_INCREASING_ID',
        message: `ledger.jsonl: non-increasing ID ${e.id} after e-${String(lastId).padStart(6, '0')}`,
        fix: ledgerRepairHint,
      });
    }
    lastId = Math.max(lastId, num);
  }

  // 2b. Check duplicate event IDs. v1.3.1: two branches that both appended
  // ledger events (each allocating from the same base) collide when their
  // branches are union-merged (.gitattributes: ledger.jsonl merge=union).
  const seenIds = new Set<string>();
  for (const e of events) {
    if (seenIds.has(e.id)) {
      findings.push({
        level: 'error',
        code: hasSignedHistory ? 'E_SIGNED_LEDGER_DIVERGENCE' : 'E_DUPLICATE_EVENT_ID',
        message: hasSignedHistory
          ? `ledger.jsonl: signed history diverged at duplicate event ID ${e.id}; signatures and event identities are immutable`
          : `ledger.jsonl: duplicate event ID ${e.id} (union merge of diverged branches?)`,
        fix: hasSignedHistory
          ? 'Do not run doctor --fix. Preserve each original signed ledger and reconcile the branch histories manually without renumbering or rewriting signed events.'
          : ledgerRepairHint,
      });
    }
    seenIds.add(e.id);
  }

  // 2c. v1.3.2 P3: hash chain verification. Every non-empty prev_hash must
  // equal the computed hash of SOME earlier entry. Fork-tolerant: a union
  // merge of two branches that both appended keeps both sides' references
  // valid (each references the common fork-tail, still earlier in the file).
  // Entries without prev_hash (legacy ledgers) are not checked.
  {
    const seenHashes = new Set<string>();
    for (const e of events) {
      const prev = (e as { prev_hash?: unknown }).prev_hash;
      const invalidType = prev !== undefined && typeof prev !== 'string';
      const missingParent = typeof prev === 'string' && prev.length > 0 && !seenHashes.has(prev);
      if (invalidType || missingParent) {
        const detail = typeof prev === 'string'
          ? `references prev_hash ${prev.slice(0, 12)}... which is not any earlier entry — the referenced entry was tampered with or reordered`
          : 'has a non-string prev_hash value';
        findings.push({
          level: 'error',
          code: 'E_LEDGER_CHAIN_BREAK',
          message: `ledger.jsonl: ${e.id} ${detail}`,
          fix: ledgerRepairHint,
        });
      }
      seenHashes.add(eventHash(e));
    }
  }

  // 2d. Verify Ed25519 ledger signatures against locally trusted public keys.
  // Legacy entries before the first signed entry remain readable, but unsigned
  // entries after signing begins are an integrity error (no silent downgrade).
  const signatureReport = await verifyLedgerSignatures(events);
  for (const issue of signatureReport.issues) {
    findings.push({
      level: 'error',
      code: issue.code,
      message: issue.message,
      fix: issue.code === 'E_LEDGER_UNTRUSTED_KEY'
        ? 'Obtain the signer public key out of band, then run: wrrntline ledger trust <public-key-file>'
        : 'Do not edit signed ledger history; restore the authentic event or recover the trusted signing key',
    });
  }
  if (signatureReport.signedEvents === 0 && events.length > 0) {
    findings.push({
      level: 'warning',
      code: 'W_LEDGER_UNSIGNED',
      message: 'ledger has no Ed25519 signatures; run wrrntline ledger keygen to sign future events (existing history will remain unsigned)',
    });
  }
  if (signatureReport.signedEvents > 0 && signatureReport.unsignedLegacyEvents > 0) {
    findings.push({
      level: 'warning',
      code: 'W_LEDGER_UNSIGNED_LEGACY',
      message: signatureReport.unsignedLegacyEvents + ' legacy event(s) before the first signature are hash-chained but not cryptographically signed',
    });
  }

  // 2e. Child lifecycle is ledger-derived; impossible transitions are integrity errors.
  try {
    replayChildren(events);
  } catch (err) {
    findings.push({
      level: 'error',
      code: 'E_CHILD_LIFECYCLE',
      message: 'child registry history is invalid: ' + (err as Error).message,
      fix: 'Preserve the original ledger and reconcile the conflicting child lifecycle events; do not rewrite signed history.',
    });
  }

  // Signed AI lineage manifests are anchored to child identities and immutable ledger history.
  try {
    replayLineageRegistrations(events);
  } catch (err) {
    findings.push({
      level: 'error',
      code: 'E_LINEAGE_HISTORY',
      message: 'AI lineage history is invalid: ' + (err as Error).message,
      fix: 'Preserve the original ledger and reconcile lineage registration/revocation events without rewriting signed history.',
    });
  }

  // Womb contracts are append-only registrations bound to both contract and entrypoint bytes.
  try {
    const registrations = replayWombContracts(events);
    const wombIssues = await checkRegisteredWombContractFiles(repoRoot, registrations);
    for (const issue of wombIssues) {
      findings.push({
        level: 'error',
        code: 'E_WOMB_CONTRACT_INTEGRITY',
        message: issue,
        fix: 'Registered contract and entrypoint snapshots are immutable. Restore the registered bytes or register a new contract version with new paths.',
      });
    }
  } catch (err) {
    findings.push({
      level: 'error',
      code: 'E_WOMB_CONTRACT_HISTORY',
      message: 'Womb contract history is invalid: ' + (err as Error).message,
      fix: 'Preserve the original ledger and reconcile the contract registration/verification events; do not rewrite accepted history.',
    });
  }

  // Cognitive history is independent from the governance ledger, but its own
  // hash chain and memory supersession graph must remain structurally valid.
  try {
    await getCognitionSnapshot(repoRoot);
  } catch (err) {
    findings.push({
      level: 'error',
      code: 'E_COGNITION_INTEGRITY',
      message: 'cognitive history is invalid: ' + (err as Error).message,
      fix: 'Preserve the original cognitive log for investigation. Do not rewrite hash-chained events; restore an authentic copy or reconcile the log explicitly.',
    });
  }

  // 3. Check task files
  const tasksDir = path.join(repoRoot, 'project-memory/tasks');
  let taskFiles: string[];
  try { taskFiles = await readdir(tasksDir); } catch { taskFiles = []; }
  const taskIds = new Set<string>();
  for (const f of taskFiles) {
    if (!f.endsWith('.md')) continue;
    const taskId = f.replace(/\.md$/, '');
    if (taskIds.has(taskId)) {
      findings.push({ level: 'error', code: 'E_DUPLICATE_TASK_ID', message: `duplicate task ID: ${taskId}` });
    }
    taskIds.add(taskId);

    const text = await readFile(path.join(tasksDir, f), 'utf8').catch(() => '');
    const parsed = parseFrontMatter(text);
    if (!parsed) {
      findings.push({ level: 'error', code: 'E_UNPARSEABLE', message: `${f}: front matter parse failed` });
    }
  }

  // 4. Check decision files
  const decisionsDir = path.join(repoRoot, 'project-memory/decisions');
  let decisionFiles: string[];
  try { decisionFiles = await readdir(decisionsDir); } catch { decisionFiles = []; }
  const decisionIds = new Set<string>();
  for (const f of decisionFiles) {
    if (!f.endsWith('.md')) continue;
    const decisionId = f.replace(/\.md$/, '');
    if (decisionIds.has(decisionId)) {
      findings.push({ level: 'error', code: 'E_DUPLICATE_DECISION_ID', message: `duplicate decision ID: ${decisionId}` });
    }
    decisionIds.add(decisionId);

    const text = await readFile(path.join(decisionsDir, f), 'utf8').catch(() => '');
    const parsed = parseFrontMatter(text);
    if (!parsed) {
      findings.push({ level: 'error', code: 'E_UNPARSEABLE', message: `${f}: front matter parse failed` });
    }
  }

  // 5. Check locked task hashes match base branch
  const state = replay(events);
  let baseBranch = 'main';
  let policyRaw: { default_branch?: string; allowed_commands?: string[]; execution?: { sandbox?: string } } | null = null;
  try {
    const policyText = await readFile(path.join(repoRoot, '.baton/policy.yml'), 'utf8');
    policyRaw = yaml.parse(policyText) as { default_branch?: string; allowed_commands?: string[]; execution?: { sandbox?: string } } | null;
    if (policyRaw?.default_branch) baseBranch = policyRaw.default_branch;
  } catch { /* use default */ }

  // 5b. v1.3.2 P1: unsandboxed cmd execution outside CI is a trust-boundary
  // warning. cmd checks run worker-written code; with allowed_commands set and
  // sandbox none, that code runs directly on this machine.
  const allowedCommands = policyRaw?.allowed_commands ?? [];
  const sandboxMode = policyRaw?.execution?.sandbox ?? 'none';
  if (allowedCommands.length > 0 && sandboxMode !== 'docker' && !process.env.CI) {
    findings.push({
      level: 'warning',
      code: 'W_SANDBOX_NONE',
      message: 'cmd checks execute worker-written code directly on this machine (execution.sandbox: none). Set execution.sandbox: docker (no network, worktree-only mount), or run verify only inside CI on an ephemeral runner.',
    });
  }

  for (const [taskId, t] of state.tasks) {
    if (!t.lockedHash) continue;
    const taskPath = `project-memory/tasks/${taskId}.md`;
    try {
      // Hash the exact bytes returned by the base ref. Do not normalize
      // newlines: CRLF/LF changes are real content changes to the lock.
      const taskText = await readFileAtRef(repoRoot, baseBranch, taskPath);
      const currentHash = sha256Sync(Buffer.from(taskText, 'utf8'));
      if (currentHash !== t.lockedHash) {
        findings.push({
          level: 'error',
          code: 'E_LOCK_HASH_MISMATCH',
          message: `task ${taskId}: locked hash ${t.lockedHash.slice(0, 12)} does not match ${baseBranch} content ${currentHash.slice(0, 12)}`,
          fix: `wrrntline task unlock ${taskId} --reason "locked task content changed"`,
        });
      }
    } catch {
      findings.push({
        level: 'error',
        code: 'E_LOCK_HASH_MISMATCH',
        message: `task ${taskId}: locked but not found or unreadable on ${baseBranch}`,
        fix: `wrrntline task unlock ${taskId} --reason "not on base"`,
      });
    }
  }

  // 6. Check Warrantline-owned worktrees. A manifest with a recent timestamp
  // or live creator PID is active; old/dead or unowned worktrees are reported.
  // Startup cleanup has already removed eligible stale entries where safe.
  try {
    const wtResult = await git(['worktree', 'list', '--porcelain'], { cwd: repoRoot });
    if (wtResult.exitCode === 0) {
      const repo = path.resolve(repoRoot);
      const ownedRoot = path.join(repo, '.baton', 'tmp', 'worktrees');
      const manifestRoot = path.join(repo, '.baton', 'tmp', 'worktree-manifests');
      let manifestFiles: string[] = [];
      try { manifestFiles = await readdir(manifestRoot); } catch { /* no manifests yet */ }
      const blocks = wtResult.stdout.split(/\r?\n\r?\n/);
      for (const block of blocks) {
        const lines = block.split(/\r?\n/).filter(line => line.length > 0);
        const wtLine = lines.find(line => line.startsWith('worktree '));
        if (!wtLine) continue;
        const wtPath = path.resolve(wtLine.slice('worktree '.length));
        const relative = path.relative(ownedRoot, wtPath);
        const insideOwnedRoot = relative !== '' && relative !== '..' &&
          !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) &&
          path.basename(wtPath).startsWith('wt-');
        if (!insideOwnedRoot) continue;

        let activeManifestFound = false;
        for (const file of manifestFiles.filter(name => name.endsWith('.json'))) {
          try {
            const manifest = JSON.parse(await readFile(path.join(manifestRoot, file), 'utf8')) as Record<string, unknown>;
            if (
              manifest.version !== 1 || manifest.state !== 'active' ||
              manifest.repoRoot !== repo ||
              typeof manifest.worktreePath !== 'string' || path.resolve(manifest.worktreePath) !== wtPath ||
              typeof manifest.pid !== 'number' || !Number.isSafeInteger(manifest.pid) || manifest.pid <= 0 ||
              typeof manifest.createdAt !== 'string'
            ) continue;
            const createdAt = Date.parse(manifest.createdAt);
            const withinGracePeriod = Number.isFinite(createdAt) && Date.now() - createdAt < 60 * 60 * 1000;
            let pidAlive = true;
            try { process.kill(manifest.pid, 0); }
            catch (error) { pidAlive = (error as NodeJS.ErrnoException).code === 'EPERM'; }
            activeManifestFound = withinGracePeriod || pidAlive;
            break;
          } catch { /* malformed manifests cannot establish ownership */ }
        }

        if (!activeManifestFound) {
          findings.push({
            level: 'error',
            code: 'E_STALE_WORKTREE',
            message: `stale or unowned Warrantline worktree: ${wtPath}`,
            fix: 'inspect the ownership manifest, then remove with: git worktree remove --force ' + wtPath,
          });
        }
      }
    }
  } catch { /* ignore */ }

  // 7. Check STATE.md line count
  try {
    const stateText = await readFile(path.join(repoRoot, 'project-memory/STATE.md'), 'utf8');
    const lineCount = stateText.split('\n').length;
    if (lineCount > 60) {
      findings.push({
        level: 'warning',
        code: 'W_STATE_TOO_LONG',
        message: `STATE.md is ${lineCount} lines (guidance: 60)`,
      });
    }
  } catch { /* ignore */ }

  // 8. Check gitignore entries
  try {
    const gitignore = await readFile(path.join(repoRoot, '.gitignore'), 'utf8');
    const required = ['project-memory/packets/', 'project-memory/sessions/', '.baton/'];
    for (const r of required) {
      if (!gitignore.includes(r)) {
        findings.push({ level: 'warning', code: 'W_MISSING_GITIGNORE', message: `.gitignore missing: ${r}` });
      }
    }
  } catch { /* ignore */ }

  const hasErrors = findings.some(f => f.level === 'error');
  return { findings, hasErrors };
}

/**
 * v1.3.1: repair a ledger corrupted by a union merge of two branches that both
 * appended events. The ledger is append-only JSONL with strictly increasing
 * event IDs (e-000001…); two branches allocating from the same base produce
 * duplicate IDs and broken monotonicity when merged.
 *
 * Repair, in file order (never reordered — git's union output is kept):
 *   1. Renumber event IDs to a strictly increasing e-000001… sequence.
 *   2. Remap claim IDs (c-0001…) by first appearance — two branches can each
 *      have allocated c-0001 for different claims; claim_status references are
 *      remapped consistently.
 *   3. Remap run IDs (r-0001…) the same way (verify_run / check_result /
 *      claim_status references).
 *   4. Append a `ledger_repaired` event recording what changed.
 *
 * Refuses to run when the ledger has malformed (unparseable) lines — repair
 * must not guess. Returns what was changed so the CLI can print a summary.
 */
export interface DoctorFixResult {
  changed: boolean;
  renumbered: number;
  remappedClaims: number;
  remappedRuns: number;
}

export async function doctorFix(repoRoot: string): Promise<DoctorFixResult> {
  const { events, malformed } = await readLedger(repoRoot);
  if (malformed.length > 0) {
    throw new Error(
      `cannot --fix: ledger has ${malformed.length} malformed line(s) at ` +
      malformed.map(m => m.line).join(', ') + ' — repair those manually first',
    );
  }

  let changed = false;
  let renumbered = 0;
  let remappedClaims = 0;
  let remappedRuns = 0;
  // old claim/run id -> latest new id. A collision (second branch allocated the
  // same id) allocates a FRESH id and becomes the latest — follow-up events
  // (claim_status / check_result) that appear after it remap to it. This mirrors
  // git's union merge layout: ours first, then theirs, sequentially in file order.
  const claimMap = new Map<string, string>();
  const runMap = new Map<string, string>();
  const reservedRunMappings = new Map<string, string[]>();
  const seenCompletedRuns = new Set<string>();
  let claimNum = 0;
  let runNum = 0;
  const out: LedgerEvent[] = [];

  const nextClaimId = (): string => `c-${String(++claimNum).padStart(4, '0')}`;
  const nextRunId = (): string => `r-${String(++runNum).padStart(4, '0')}`;

  for (let i = 0; i < events.length; i++) {
    const src = events[i] as LedgerEvent & Record<string, unknown>;
    const e = { ...src } as LedgerEvent & Record<string, unknown>;

    // 1. Renumber event IDs in file order
    const expected = `e-${String(i + 1).padStart(6, '0')}`;
    if (e.id !== expected) {
      renumbered++;
      changed = true;
    }
    e.id = expected;

    // 2. Remap claim IDs. Each `claim` event is a distinct claim (ids are
    // allocated uniquely per branch); the first occurrence keeps its id,
    // every later occurrence with the same id is the other branch's claim
    // and gets a fresh id. claim_status follows the most recent claim.
    if (e.type === 'claim' && typeof e.claim_id === 'string') {
      const old = e.claim_id;
      const mapped = nextClaimId();
      claimMap.set(old, mapped);
      if (mapped !== old) {
        e.claim_id = mapped;
        remappedClaims++;
        changed = true;
      }
    } else if (e.type === 'claim_status' && typeof e.claim_id === 'string') {
      const mapped = claimMap.get(e.claim_id);
      if (mapped && mapped !== e.claim_id) {
        e.claim_id = mapped;
        remappedClaims++;
        changed = true;
      }
    }

    // 3. Remap reserved runs first. verify_run completes the same reservation
    // and must reuse its mapped identity; legacy verify_run-only ledgers still
    // receive the original first-appearance remapping behavior.
    if (e.type === 'verify_started' && typeof e.run_id === 'string') {
      const old = e.run_id;
      const mapped = nextRunId();
      runMap.set(old, mapped);
      const reservations = reservedRunMappings.get(old) ?? [];
      reservations.push(mapped);
      reservedRunMappings.set(old, reservations);
      if (mapped !== old) {
        e.run_id = mapped;
        remappedRuns++;
        changed = true;
      }
    } else if (e.type === 'verify_run' && typeof e.run_id === 'string') {
      const old = e.run_id;
      const reservations = reservedRunMappings.get(old);
      const reserved = reservations?.shift();
      if (reservations && reservations.length === 0) reservedRunMappings.delete(old);
      const existing = runMap.get(old);
      // Newer ledgers reserve identities with verify_started; consume that
      // reservation. Legacy ledgers lack it, so repeated verify_run IDs are
      // separate branch runs and must receive distinct IDs.
      const mapped = reserved ?? (existing && !seenCompletedRuns.has(old) ? existing : nextRunId());
      runMap.set(old, mapped);
      seenCompletedRuns.add(old);
      if (mapped !== old) {
        e.run_id = mapped;
        remappedRuns++;
        changed = true;
      }
    } else if ((e.type === 'check_result' || e.type === 'claim_status') && typeof e.run_id === 'string') {
      const mapped = runMap.get(e.run_id);
      if (mapped && mapped !== e.run_id) {
        e.run_id = mapped;
        remappedRuns++;
        changed = true;
      }
    }

    out.push(e as unknown as LedgerEvent);
  }

  if (!changed) {
    return { changed: false, renumbered: 0, remappedClaims: 0, remappedRuns: 0 };
  }

  // Re-numbering or remapping changes signed event fields and their chain
  // metadata. Never silently invalidate signatures during automatic repair.
  if (events.some(e => Object.prototype.hasOwnProperty.call(e, 'signature'))) {
    throw new Error('cannot --fix a signed ledger: repair would rewrite signed event IDs or references and invalidate signatures; preserve the original ledger and reconcile the merge without rewriting signed history');
  }

  // 4. Append the audit marker
  const repaired: LedgerEvent = {
    v: 1,
    id: `e-${String(out.length + 1).padStart(6, '0')}`,
    ts: new Date().toISOString(),
    type: 'ledger_repaired',
    renumbered_events: renumbered,
    remapped_claims: remappedClaims,
    remapped_runs: remappedRuns,
    reason: 'post-merge ID repair: union merge of diverged branches (wrrntline doctor --fix)',
  };
  out.push(repaired);

  await withLock(repoRoot, async () => {
    await rewriteLedger(repoRoot, out);
  });

  return { changed: true, renumbered, remappedClaims, remappedRuns };
}

export function formatDoctorOutput(result: { findings: DoctorFinding[]; hasErrors: boolean }): string {
  const lines: string[] = [];
  const errors = result.findings.filter(f => f.level === 'error');
  const warnings = result.findings.filter(f => f.level === 'warning');

  if (errors.length > 0) {
    lines.push(`ERRORS (${errors.length})`);
    for (const e of errors) {
      lines.push(`  ${e.code}: ${e.message}`);
      if (e.fix) lines.push(`    fix: ${e.fix}`);
    }
  }
  if (warnings.length > 0) {
    lines.push(`WARNINGS (${warnings.length})`);
    for (const w of warnings) {
      lines.push(`  ${w.code}: ${w.message}`);
    }
  }
  if (errors.length === 0 && warnings.length === 0) {
    lines.push('No issues found. All clear.');
  }
  return lines.join('\n');
}
