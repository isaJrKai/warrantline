#!/usr/bin/env node
// Warrantline CLI entry point. Spec §9 CLI reference.
// v1.1.1: 14 P0 changes applied.

import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WARRANTLINE_VERSION } from './version.js';
import { init } from './commands/init.js';
import { bnCheck } from './commands/bn.js';
import { decideNew, decideAccept, decideReject } from './commands/decide.js';
import { taskNew, taskReady, taskList, taskShow, taskLint, taskBlock, taskUnblock, taskUnlock } from './commands/task.js';
import { packet } from './commands/packet.js';
import { reportCheck } from './commands/report-check.js';
import { verify, formatVerdictTable } from './commands/verify.js';
import { accept, reject } from './commands/accept-reject.js';
import { cleanupStaleWorktrees } from './io/git.js';
import { stale, formatStaleTable } from './commands/stale.js';
import { conflicts, formatConflictsTable } from './commands/conflicts.js';
import { status, formatStatusOutput, formatCiSummary } from './commands/status.js';
import { doctor, doctorFix, formatDoctorOutput } from './commands/doctor.js';
import { logCommand } from './commands/log.js';
import { statusHtml } from './commands/status-html.js';
import { computeGrowth, formatGrowthText, snapshotGrowth } from './commands/growth.js';
import { growthHtml } from './commands/growth-html.js';
import { dashboardHtml } from './commands/dashboard-html.js';
import { search, formatSearchResults, searchFiles, formatFileResults } from './commands/search.js';
import { next, formatNextOutput } from './commands/next.js';
import { done, formatDoneOutput } from './commands/done.js';
import { workers, formatWorkersOutput } from './commands/workers.js';
import { leaseTake, leaseRelease, leaseList, formatLeaseTable } from './commands/lease.js';
import { gate, formatGateOutput, gateInit } from './commands/gate.js';
import { runMcpServer } from './mcp/server.js';
import { approveMcpConnection, enrollMcpClient, formatConnectionInventory, loadConnectionInventory, revokeMcpConnection } from './commands/connections.js';
import { harnessEnable, harnessInit, loadHarnessReport, harnessClean, formatBuildResult, harnessVerify, harnessParityStatus, formatVerifyOutcome, formatParityStatus, configuredTargets } from './commands/harness.js';
import { requireHarnessEnabled } from './harness/flag.js';
import { formatHarnessReport } from './harness/report.js';
import { readLedger } from './io/ledger-file.js';
import { assertOnBaseBranch } from './io/branch-guard.js';
import { withLock } from './io/lock.js';
import { generateLedgerKey, trustLedgerPublicKeyFile, exportActiveLedgerPublicKey, verifyLedgerSignatures } from './io/ledger-signing.js';
import { harnessBuild } from './harness/build.js';
import { registerChild, listChildren, showChild, setChildStatus, recordChildCapability, formatChildren, formatChild } from './commands/children.js';
import { checkWombContract, registerWombContract, verifyWombContract, formatWombCheck, formatWombVerification } from './commands/womb.js';
import { recordCognitiveTrace, readCognitiveEvents } from './cognition/store.js';
import { rememberMemory, correctMemory, recallMemories } from './memory/episodic.js';
import { getCognitionSnapshot, formatCognitionSnapshot } from './cognition/facade.js';
import { ingestGovernanceEvents } from './cognition/ingest.js';
import type { CognitiveMemoryType, CognitiveTraceKind } from './cognition/schema.js';
import { appendLedger, nextEventId } from './services/ledger.js';
import { replayLineageRegistrations } from './core/lineage.js';
import {
  digestArtifact,
  digestLineageManifest,
  exportLineageAuthorityPublicKey,
  generateLineageAuthorityKey,
  getTrustedLineagePublicKeys,
  signWithLineageAuthority,
  trustLineageAuthorityPublicKeyFile,
  verifyLineageBundle,
} from './lineage/manifest.js';
import type { TargetTool } from './harness/types.js';

const program = new Command();
program
  .name('wrrntline')
  .description('Warrantline — repo-native continuity and verification kit for AI-assisted development')
  .version(WARRANTLINE_VERSION);

// v1.2 G8: on startup, clean up stale .baton/tmp/wt-* worktrees from killed verify runs.
// NEVER touches sibling ../wt-* worker worktrees (G45).
program.hook('preAction', async () => {
  try {
    await cleanupStaleWorktrees(process.cwd());
  } catch {
    // Best-effort cleanup — don't block the command
  }
});

// wrrntline init
program
  .command('init')
  .description('scaffold project-memory/, .baton/policy.yml, pointer blocks, gitignore')
  .option('--rules-file <path>', 'also write the pointer block to a rules file (e.g. .cursorrules, .github/copilot-instructions.md)')
  .action(async (opts: { rulesFile?: string }) => {
    try {
      const result = await init(process.cwd(), { rulesFile: opts.rulesFile });
      console.log('Warrantline initialized.');
      console.log('Created:');
      for (const c of result.created) console.log(`  + ${c}`);
      if (result.skipped.length > 0) {
        console.log('Skipped (already exist):');
        for (const s of result.skipped) console.log(`  - ${s}`);
      }
      console.log('Pointer blocks:');
      for (const p of result.pointers) console.log(`  ${p.file}: ${p.action}`);
      if (result.firstRun) {
        console.log('\nNext steps:');
        console.log('  wrrntline decide "My first decision" --key area.thing --areas "src/**"');
        console.log('  wrrntline decide accept D-0001');
        console.log('  wrrntline task new "My first task" --touches "src/**"');
        console.log('  git add project-memory/tasks/T-0001.md && git commit -m "task T-0001"');
        console.log('  wrrntline task ready T-0001');
        console.log('  wrrntline packet T-0001');
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR init: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline decide
const decide = program.command('decide');
decide
  .argument('<title>')
  .option('--key <key>', 'decision key (dotted: area.thing)')
  .option('--areas <globs>', 'comma-separated glob areas')
  .option('--decision <text>', 'decision body text')
  .option('--why <text>', 'why this decision was made')
  .option('--alternatives <text>', 'alternatives considered')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (title: string, opts: { key?: string; areas?: string; decision?: string; why?: string; alternatives?: string; allowBranch?: boolean }) => {
    if (!opts.key || !opts.areas) {
      console.error('ERROR decide: --key and --areas are required');
      process.exit(2);
    }
    try {
      const id = await decideNew(process.cwd(), {
        title,
        key: opts.key,
        areas: opts.areas.split(',').map(s => s.trim()).filter(Boolean),
        decision: opts.decision,
        why: opts.why,
        alternatives: opts.alternatives,
        allowBranch: opts.allowBranch,
      });
      console.log(`Created decision ${id} (proposed). Accept with: wrrntline decide accept ${id}`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR decide: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

decide
  .command('accept <D-id>')
  .option('--supersedes <D-id>', 'mark another decision as superseded')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (dId: string, opts: { supersedes?: string; allowBranch?: boolean }) => {
    try {
      // v1.3.3 fix: commander parses parent-declared options BEFORE dispatching
      // to a subcommand, so --allow-branch (declared on both `decide` and here)
      // is consumed by the parent and opts.allowBranch stays undefined. Read the
      // parent's parsed value as a fallback. (Regression: decide-branch-flag.test.ts)
      const allowBranch = opts.allowBranch ?? decide.opts().allowBranch;
      await decideAccept(process.cwd(), dId, { ...opts, allowBranch });
      console.log(`Decision ${dId} accepted.`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR decide accept: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

decide
  .command('reject <D-id>')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (dId: string, opts: { allowBranch?: boolean }) => {
    try {
      // Same parent-consumed --allow-branch fix as the accept subcommand above.
      const allowBranch = opts.allowBranch ?? decide.opts().allowBranch;
      await decideReject(process.cwd(), dId, { ...opts, allowBranch });
      console.log(`Decision ${dId} rejected.`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR decide reject: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline task
const task = program.command('task');
task
  .command('new <title>')
  .option('--touches <globs>', 'comma-separated globs for allowed files')
  .option('--depends <t-ids>', 'comma-separated task IDs this depends on')
  .option('--allow-protected', 'worker may edit protected_paths (test files) — verify will judge with the worker versions')
  .option('--risk <level>', 'risk level for model routing (H5): high | medium | low. high = accept requires a verification record (cross-model review)')
  .action(async (title: string, opts: { touches?: string; depends?: string; allowProtected?: boolean; risk?: string }) => {
    if (!opts.touches) {
      console.error('ERROR task new: --touches is required');
      process.exit(2);
    }
    if (opts.risk !== undefined && opts.risk !== 'high' && opts.risk !== 'medium' && opts.risk !== 'low') {
      console.error(`ERROR task new: --risk must be high | medium | low (got "${opts.risk}")`);
      process.exit(2);
    }
    try {
      const id = await taskNew(process.cwd(), {
        title,
        touches: opts.touches.split(',').map(s => s.trim()).filter(Boolean),
        depends: opts.depends ? opts.depends.split(',').map(s => s.trim()).filter(Boolean) : undefined,
        allowProtected: opts.allowProtected === true,
        risk: opts.risk as 'high' | 'medium' | 'low' | undefined,
      });
      console.log(`Created task ${id} (draft). Edit the file, commit on main, then run: wrrntline task ready ${id}`);
      if (opts.risk === 'high') {
        console.log(`risk: high — wrrntline accept will require a verification record in project-memory/verifications/${id}.json (tests pass + cross-model review).`);
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task new: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

task
  .command('ready <T-id>')
  .option('--allow-branch', 'allow running on non-base branch')
  .option('--allow-weak <reason>', 'override no-behavior-check block with a reason (v1.2 §5.4)')
  .option('--add-allowlist', 'auto-add missing cmd checks to policy.yml allowed_commands')
  .action(async (tId: string, opts: { allowBranch?: boolean; allowWeak?: string; addAllowlist?: boolean }) => {
    try {
      const result = await taskReady(process.cwd(), tId, 'main', { allowBranch: opts.allowBranch, allowWeak: opts.allowWeak, addAllowlist: opts.addAllowlist });
      console.log(`Task ${result.taskId} locked.`);
      console.log(`  hash: ${result.hash.slice(0, 16)}...`);
      console.log(`  base: ${result.baseCommit.slice(0, 12)}`);
      if (result.warnings.length > 0) {
        console.log('Warnings:');
        for (const w of result.warnings) console.log(`  ! ${w}`);
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task ready: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

task
  .command('list')
  .option('--status <status>', 'filter by status')
  .action(async (opts: { status?: string }) => {
    try {
      const tasks = await taskList(process.cwd(), opts.status);
      if (tasks.length === 0) {
        console.log('No tasks found.');
        return;
      }
      for (const t of tasks) {
        console.log(`${t.id}  ${t.status.padEnd(12)}  ${t.title}`);
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task list: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

task
  .command('show <T-id>')
  .action(async (tId: string) => {
    try {
      const text = await taskShow(process.cwd(), tId);
      console.log(text);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task show: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

task
  .command('lint <T-id>')
  .description('check task check strength (P0-13)')
  .action(async (tId: string) => {
    try {
      const result = await taskLint(process.cwd(), tId);
      console.log(`Task ${result.taskId}:`);
      console.log('Checks:');
      for (const c of result.checks) {
        console.log(`  ${c.id.padEnd(20)} ${c.type.padEnd(15)} ${c.strength}`);
      }
      if (result.warnings.length > 0) {
        console.log('Warnings:');
        for (const w of result.warnings) console.log(`  ! ${w}`);
      } else {
        console.log('No warnings.');
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task lint: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline packet
program
  .command('packet <T-id>')
  .option('--budget <n>', 'token budget', parseInt)
  .option('--include-files', 'include file contents (T7)')
  .option('--out <path>', 'output file path')
  .option('--allow-branch', 'allow running on non-base branch (ledger writes still happen)')
  .action(async (tId: string, opts: { budget?: number; includeFiles?: boolean; out?: string; allowBranch?: boolean }) => {
    try {
      const result = await packet(process.cwd(), tId, {
        budget: opts.budget,
        includeFiles: opts.includeFiles,
        out: opts.out,
        allowBranch: opts.allowBranch,
      });
      console.log(`Packet for ${tId} written to ${result.outputPath}`);
      console.log(`  tokens: ~${result.tokensUsed} / ${result.budget}`);
      console.log(`  sha256: ${result.packetSha.slice(0, 16)}...`);
      console.log(`  omitted: ${result.omitted.length > 0 ? result.omitted.join(', ') : 'none'}`);
      // v1.2 G45: worker checkout is a sibling folder, never under .baton/tmp
      console.log(`\nWorker checkout (sibling folder, cut from committed base):`);
      console.log(`  git worktree add ../wt-${tId} -b wrrntline/${tId}-<slug> main`);
      console.log(`  cd ../wt-${tId}`);
      // v1.2 fix #5: instructions for getting the report back to main
      console.log(`\nAfter the worker finishes and writes project-memory/reports/R-<n>.md:`);
      console.log(`  git add -A && git commit -m "worker output + report"`);
      console.log(`  cd <back to main repo>`);
      console.log(`  git checkout wrrntline/${tId}-<slug> -- project-memory/reports/R-<n>.md`);
      console.log(`  wrrntline report-check project-memory/reports/R-<n>.md`);
      console.log(`  wrrntline verify ${tId} --head $(git rev-parse wrrntline/${tId}-<slug>) --yes`);
      // Ledger commit reminder (G45)
      console.log(`\nLedger updated. Commit on main: git add project-memory/ledger.jsonl && git commit -m "packet ${tId} issued"`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR packet: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline report check
// v1.2 §5.4: --strict removed. report check always exits 6 on mismatch.
program
  .command('report-check <path>')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (reportPath: string, opts: { allowBranch?: boolean }) => {
    try {
      const result = await reportCheck(process.cwd(), reportPath, opts);
      console.log(`Report check: ${result.valid ? 'VALID' : 'INVALID'}`);
      console.log(`  sha: ${result.reportSha.slice(0, 16)}...`);
      console.log(`  claims added: ${result.claimsAdded}`);
      if (result.missingInReport.length > 0) {
        console.log(`  missing in report (${result.missingInReport.length}):`);
        for (const f of result.missingInReport.slice(0, 10)) console.log(`    + ${f}`);
      }
      if (result.extraInReport.length > 0) {
        console.log(`  extra in report (${result.extraInReport.length}):`);
        for (const f of result.extraInReport.slice(0, 10)) console.log(`    - ${f}`);
      }
      if (!result.headMatchesBranch) console.log('  head_commit not reachable in this repo');
      if (result.errors.length > 0) {
        console.log('Errors:');
        for (const e of result.errors) console.log(`  ! ${e}`);
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR report-check: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline task block/unblock/unlock (P0-2)
task
  .command('block <T-id>')
  .requiredOption('--reason <text>', 'reason for blocking')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      const result = await taskBlock(process.cwd(), tId, opts.reason, { allowBranch: opts.allowBranch });
      console.log(`Task ${result.taskId} blocked (prior status: ${result.priorStatus}).`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task block: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

task
  .command('unblock <T-id>')
  .requiredOption('--reason <text>', 'reason for unblocking')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      const result = await taskUnblock(process.cwd(), tId, opts.reason, { allowBranch: opts.allowBranch });
      console.log(`Task ${result.taskId} unblocked (restored to: ${result.restoredStatus}).`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task unblock: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

task
  .command('unlock <T-id>')
  .description('return to draft for re-ready (e.g., checks changed)')
  .requiredOption('--reason <text>', 'reason for unlocking')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      const result = await taskUnlock(process.cwd(), tId, opts.reason, { allowBranch: opts.allowBranch });
      console.log(`Task ${result.taskId} unlocked. Edit the task file, commit, then run: wrrntline task ready ${tId}`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR task unlock: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline verify (Stage 2)
program
  .command('verify <T-id>')
  .option('--branch <name>', 'worker branch name')
  .option('--head <sha>', 'head commit SHA')
  .option('--yes', 'acknowledge untrusted code execution (G21)')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { branch?: string; head?: string; yes?: boolean; allowBranch?: boolean }) => {
    try {
      const result = await verify(process.cwd(), tId, opts);
      console.log(formatVerdictTable(result));
      if (result.verdict === 'all_pass') process.exit(0);
      else process.exit(6);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR verify: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline accept
program
  .command('accept <T-id>')
  .option('--override <reason>', 'override from needs_work with a reason')
  .option('--allow-moved', 'accept the verified commit even if the worker branch moved after verify (records branch_moved in the ledger)')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { override?: string; allowBranch?: boolean; allowMoved?: boolean }) => {
    try {
      const result = await accept(process.cwd(), tId, opts);
      console.log(`Task ${result.taskId} accepted at commit ${result.commit.slice(0, 12)}.`);
      if (result.branchMoved) {
        console.log(`  Note: worker branch moved after verify — the verified commit was accepted (--allow-moved); commits after it were NOT checked.`);
      }
      if (result.override) console.log(`  Override: ${result.override}`);
      console.log('Warrantline does not merge. Merge through your normal PR process.');
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR accept: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline reject
program
  .command('reject <T-id>')
  .requiredOption('--reason <text>', 'reason for rejection')
  .option('--follow-up <title>', 'create a follow-up task inheriting touches')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { reason: string; followUp?: string; allowBranch?: boolean }) => {
    try {
      const result = await reject(process.cwd(), tId, opts);
      console.log(`Task ${result.taskId} rejected: ${result.reason}`);
      if (result.rejections && result.rejections >= 2) {
        console.log(`ESCALATED: ${result.rejections} rejections on this task — human review required (orchestrator will not auto-dispatch it).`);
      }
      if (result.followUpTaskId) {
        console.log(`Follow-up task created: ${result.followUpTaskId}. Edit it, commit, then run: wrrntline task ready ${result.followUpTaskId}`);
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR reject: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline stale (Stage 3)
program
  .command('stale')
  .description('check for stale verified claims')
  .option('--dry-run', 'do not write stale events to ledger')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (opts: { dryRun?: boolean; allowBranch?: boolean }) => {
    try {
      const result = await stale(process.cwd(), { dryRun: opts.dryRun, baseBranch: opts.allowBranch ? undefined : 'main' });
      console.log(formatStaleTable(result));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR stale: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline conflicts (Stage 3)
program
  .command('conflicts')
  .description('list decision and claim conflicts')
  .option('--ack <key>', 'acknowledge a conflict')
  .option('--unack <key>', 'unacknowledge a conflict')
  .option('--note <text>', 'note for ack/unack')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (opts: { ack?: string; unack?: string; note?: string; allowBranch?: boolean }) => {
    try {
      const result = await conflicts(process.cwd(), opts);
      console.log(formatConflictsTable(result));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR conflicts: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline status (Stage 3 + Stage 4)
program
  .command('status')
  .description('show project status summary')
  .option('--verbose', 'full lists')
  .option('--json', 'machine output')
  .option('--html', 'generate single-file HTML page (Stage 4)')
  .option('--events <n>', 'number of recent events in --html output (default 30)', parseInt)
  .option('--ci', 'CI summary: Markdown table between <!-- baton:ci --> markers')
  .option('--out <path>', 'output file path (default: .baton/status.html)')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (opts: { verbose?: boolean; json?: boolean; html?: boolean; events?: number; ci?: boolean; out?: string; allowBranch?: boolean }) => {
    try {
      if (opts.html) {
        const result = await statusHtml(process.cwd(), { out: opts.out, events: opts.events });
        console.log(`HTML status page written to ${result.outputPath}`);
        console.log(`  size: ${(result.sizeBytes / 1024).toFixed(1)} KB`);
      } else if (opts.ci) {
        const result = await status(process.cwd(), opts);
        console.log(formatCiSummary(result));
      } else {
        const result = await status(process.cwd(), opts);
        console.log(formatStatusOutput(result, opts.verbose));
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR status: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline growth (v1.5.0)
program
  .command('growth')
  .description('verified-work growth record: outcomes, first-pass rate, rework depth, per-worker stats')
  .option('--json', 'machine output')
  .option('--html', 'single-file HTML monitor (default .baton/growth.html)')
  .option('--out <path>', 'output file path (default: .baton/growth.html)')
  .option('--snapshot', 'append a dated snapshot to project-memory/GROWTH.md (anchored to the ledger head event id)')
  .action(async (opts: { json?: boolean; html?: boolean; out?: string; snapshot?: boolean }) => {
    try {
      const g = await computeGrowth(process.cwd());
      if (opts.snapshot) {
        const p = await snapshotGrowth(process.cwd(), g);
        console.log(`Growth snapshot appended to ${p} (ledger ${g.head_event_id || 'empty'})`);
      } else if (opts.html) {
        const result = await growthHtml(process.cwd(), { out: opts.out });
        console.log(`HTML growth monitor written to ${result.outputPath}`);
        console.log(`  size: ${(result.sizeBytes / 1024).toFixed(1)} KB`);
      } else if (opts.json) {
        console.log(JSON.stringify(g, null, 2));
      } else {
        console.log(formatGrowthText(g));
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR growth: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline doctor (Stage 3)
program
  .command('doctor')
  .description('check structural integrity')
  .option('--fix', 'repair ledger ID collisions from merged branches (renumber + remap claim/run IDs)')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (opts: { fix?: boolean; allowBranch?: boolean }) => {
    try {
      let result = await doctor(process.cwd());
      if (opts.fix && result.hasErrors) {
        const fix = await doctorFix(process.cwd());
        if (fix.changed) {
          console.log(`repair: renumbered ${fix.renumbered} event(s), remapped ${fix.remappedClaims} claim ID(s), remapped ${fix.remappedRuns} run ID(s); ledger_repaired event appended`);
        } else {
          console.log('repair: ledger already consistent, nothing to do');
        }
        result = await doctor(process.cwd());
      } else if (opts.fix) {
        console.log('repair: not needed, no ledger errors found');
      }
      console.log(formatDoctorOutput(result));
      if (result.hasErrors) process.exit(3);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR doctor: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline ledger — signing and verification controls.
const ledger = program.command('ledger').description('manage Ed25519 ledger signing and trusted public keys');

ledger
  .command('keygen')
  .description('generate a local Ed25519 signing key; the private key stays outside the repository')
  .action(async () => {
    try {
      const result = await generateLedgerKey();
      console.log('Ledger signing key generated.');
      console.log('  Key ID: ' + result.keyId);
      console.log('  Private key (keep secret): ' + result.privateKeyPath);
      console.log('  Trusted public key: ' + result.publicKeyPath);
      console.log('  Share only the public key; collaborators import it with: wrrntline ledger trust <public-key-file>');
    } catch (err) {
      console.error('ERROR ledger keygen: ' + (err as Error).message);
      process.exit(1);
    }
  });

ledger
  .command('trust <public-key-file>')
  .description('trust an Ed25519 public key supplied out of band')
  .action(async (publicKeyFile: string) => {
    try {
      const result = await trustLedgerPublicKeyFile(publicKeyFile);
      console.log('Trusted Ed25519 public key.');
      console.log('  Key ID: ' + result.keyId);
      console.log('  Stored at: ' + result.publicKeyPath);
    } catch (err) {
      console.error('ERROR ledger trust: ' + (err as Error).message);
      process.exit(1);
    }
  });

ledger
  .command('export-public')
  .description('export the active signing key public half for collaborators')
  .requiredOption('--out <path>', 'new file path for the public key')
  .action(async (opts: { out: string }) => {
    try {
      const result = await exportActiveLedgerPublicKey(opts.out);
      console.log('Public key exported.');
      console.log('  Key ID: ' + result.keyId);
      console.log('  File: ' + result.outputPath);
      console.log('  This file is public; never export or share the private key.');
    } catch (err) {
      console.error('ERROR ledger export-public: ' + (err as Error).message);
      process.exit(1);
    }
  });

ledger
  .command('verify')
  .description('verify all ledger event signatures against locally trusted public keys')
  .action(async () => {
    try {
      const { events, malformed } = await readLedger(process.cwd());
      if (malformed.length > 0) {
        console.error('Ledger contains ' + malformed.length + ' malformed line(s); run wrrntline doctor');
        process.exit(3);
      }
      const report = await verifyLedgerSignatures(events);
      if (report.unsignedLegacyEvents > 0 && report.signedEvents > 0) {
        console.log('Legacy unsigned entries before signing: ' + report.unsignedLegacyEvents);
      }
      if (report.signedEvents === 0) {
        console.log('No signed entries found; this ledger has not been migrated to signature-backed history.');
      }
      for (const issue of report.issues) console.error(issue.code + ': ' + issue.message);
      if (report.issues.length > 0) {
        console.error('Ledger signature verification failed.');
        process.exit(3);
      }
      if (report.signedEvents > 0) {
        console.log('Verified ' + report.signedEvents + ' signed ledger event(s).');
      }
    } catch (err) {
      console.error('ERROR ledger verify: ' + (err as Error).message);
      process.exit(1);
    }
  });

// wrrntline log (Stage 3)
program
  .command('log')
  .description('print recent ledger events')
  .option('--last <n>', 'number of events to show', parseInt)
  .option('--task <T-id>', 'filter by task ID')
  .option('--type <event-type>', 'filter by event type')
  .option('--json', 'machine output')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (opts: { last?: number; task?: string; type?: string; json?: boolean; allowBranch?: boolean }) => {
    try {
      await logCommand(process.cwd(), opts);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR log: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline search — v1.3 dual mode:
//   wrrntline search <query> → BM25 retrieval over repo files
//   wrrntline search --task T-0001 [--type ...] → ledger event filter (P1, v1.2 §6)
program
  .command('search [query]')
  .description('search: free-text BM25 over repo files; with --task/--type filters the ledger instead')
  .option('--task <T-id>', 'filter ledger events by task ID')
  .option('--type <event-type>', 'filter ledger events by type (e.g. claim, verify_run, rejected)')
  .option('--last <n>', 'only the most recent N matches', parseInt)
  .option('--limit <n>', 'page size', parseInt)
  .option('--offset <n>', 'page offset', parseInt)
  .option('--top <n>', 'max retrieval hits (default 8)', parseInt)
  .option('--glob <globs>', 'restrict retrieval to comma-separated globs')
  .option('--json', 'machine output (JSON lines / JSON array)')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (query: string | undefined, opts: { task?: string; type?: string; last?: number; limit?: number; offset?: number; top?: number; glob?: string; json?: boolean; allowBranch?: boolean }) => {
    try {
      if (query && query.trim().length > 0) {
        const { hits } = await searchFiles(process.cwd(), query, {
          top: opts.top,
          globs: opts.glob ? opts.glob.split(',').map(s => s.trim()).filter(Boolean) : undefined,
        });
        if (opts.json) {
          console.log(JSON.stringify(hits, null, 2));
        } else {
          console.log(formatFileResults(query, hits));
        }
      } else {
        const { matches, total } = await search(process.cwd(), opts);
        console.log(formatSearchResults(matches, total, opts.json));
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR search: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline connections — local operator-only MCP admission controls.
const connections = program.command('connections').description('inspect and control admitted MCP clients');

function requireFreshOperatorAuthentication(): void {
  // Resolve the OS-owned sudo executable through a fixed system path; never PATH.
  const sudoPath = '/usr/bin/sudo';
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    throw new Error('operator authentication is not implemented for this platform; no connection authority change was made');
  }
  if (typeof process.getuid !== 'function' || process.getuid() === 0) {
    throw new Error('refusing connection authority changes from a root session; authenticate as a non-root operator');
  }

  const invalidate = spawnSync(sudoPath, ['-k'], {
    stdio: 'ignore', shell: false, timeout: 5_000, windowsHide: true,
  });
  if (invalidate.error || invalidate.status !== 0) {
    throw new Error('could not invalidate cached sudo credentials; connection authority change refused');
  }

  const passwordless = spawnSync(sudoPath, ['-n', '-v'], {
    stdio: 'ignore', shell: false, timeout: 5_000, windowsHide: true,
  });
  if (passwordless.status === 0) {
    throw new Error('passwordless sudo is not accepted for connection authority changes; configure password-required operator authentication');
  }

  const authenticate = spawnSync(sudoPath, ['-v'], {
    stdio: 'inherit', shell: false, timeout: 120_000, windowsHide: true,
  });
  if (authenticate.error || authenticate.status !== 0) {
    throw new Error('fresh OS operator authentication failed; no connection authority change was made');
  }

  const clearTimestamp = spawnSync(sudoPath, ['-k'], {
    stdio: 'ignore', shell: false, timeout: 5_000, windowsHide: true,
  });
  if (clearTimestamp.error || clearTimestamp.status !== 0) {
    throw new Error('fresh authentication succeeded but its sudo timestamp could not be cleared; no connection authority change was made');
  }
}

async function requireConnectionConfirmation(
  action: 'ENROLL' | 'APPROVE' | 'REVOKE',
  connectionId: string,
  confirmationSuffix?: string,
): Promise<void> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    throw new Error('operator authentication is not implemented for this platform; no connection authority change was made');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('this authority-changing action requires an interactive local terminal; no non-interactive approval is available');
  }
  if (!/^mcp_[a-f0-9]{64}$/.test(connectionId)) throw new Error('invalid MCP connection ID');
  if (confirmationSuffix !== undefined && !/^[a-f0-9]{16}$/.test(confirmationSuffix)) {
    throw new Error('invalid credential confirmation fingerprint');
  }

  requireFreshOperatorAuthentication();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const required = [action, connectionId, confirmationSuffix].filter(Boolean).join(' ');
    const answer = await rl.question(`Type exactly "${required}" to continue: `);
    if (answer !== required) throw new Error('confirmation did not match; no change was made');
  } finally {
    rl.close();
  }
}

connections
  .command('list')
  .description('list observed MCP clients, trust status, fingerprints and integrity warnings')
  .option('--json', 'machine-readable inventory')
  .action(async (opts: { json?: boolean }) => {
    try {
      const inventory = await loadConnectionInventory(process.cwd());
      if (opts.json) console.log(JSON.stringify(inventory, null, 2));
      else console.log(formatConnectionInventory(inventory));
      if (inventory.integrityIssues.length > 0) process.exit(7);
    } catch (err) {
      console.error('ERROR connections list: ' + (err as Error).message);
      process.exit(7);
    }
  });

connections
  .command('enroll <connection-id>')
  .description('create a one-time MCP client credential and private launcher; requires local signing key and operator confirmation')
  .requiredOption('--reason <reason>', 'why this exact MCP client is being enrolled')
  .option('--allow-branch', 'allow this authority change away from main')
  .action(async (connectionId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      await assertOnBaseBranch(process.cwd(), 'main', { allowBranch: opts.allowBranch });
      await requireConnectionConfirmation('ENROLL', connectionId);
      const result = await enrollMcpClient(process.cwd(), connectionId, opts.reason, { requireLauncher: true });
      console.log('Credential enrolled and stored in the owner-only local Warrantline configuration directory.');
      console.log('  Credential fingerprint: ' + result.credentialFingerprint);
      if (result.launcherPath) {
        console.log('  MCP server command: ' + result.launcherPath);
        console.log('Configure the MCP host to execute this exact command with no arguments, using the repository as its working directory.');
      } else {
        console.log('No installed CLI launcher could be resolved. Re-run enrollment through the installed wrrntline command.');
      }
      console.log('The plaintext credential is never displayed or written to project files.');
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR connections enroll: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

connections
  .command('approve <connection-id>')
  .description('approve only the fixed MCP read-only tool set for a bounded period')
  .requiredOption('--reason <reason>', 'why this exact MCP client needs read-only access')
  .option('--ttl-hours <hours>', 'approval lifetime, integer 1..24 (default 8)', '8')
  .option('--allow-branch', 'allow this authority change away from main')
  .action(async (connectionId: string, opts: { reason: string; ttlHours: string; allowBranch?: boolean }) => {
    try {
      await assertOnBaseBranch(process.cwd(), 'main', { allowBranch: opts.allowBranch });
      const inventory = await loadConnectionInventory(process.cwd());
      const row = inventory.rows.find(item => item.connectionId === connectionId);
      if (!row?.credentialFingerprint || row.status === 'SUSPICIOUS' || row.status === 'REVOKED') {
        throw new Error('connection must be non-suspicious and credential-enrolled before approval');
      }
      const fingerprint = row.credentialFingerprint;
      await requireConnectionConfirmation('APPROVE', connectionId, fingerprint.slice(0, 16));
      const ttlHours = Number(opts.ttlHours);
      const result = await approveMcpConnection(process.cwd(), connectionId, opts.reason, ttlHours, fingerprint);
      console.log(`MCP read-only approval active for ${connectionId} until ${result.expiresAt}`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR connections approve: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

connections
  .command('revoke <connection-id>')
  .description('revoke an MCP client immediately')
  .requiredOption('--reason <reason>', 'why this MCP client is being revoked')
  .option('--allow-branch', 'allow this authority change away from main')
  .action(async (connectionId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      await assertOnBaseBranch(process.cwd(), 'main', { allowBranch: opts.allowBranch });
      await requireConnectionConfirmation('REVOKE', connectionId);
      await revokeMcpConnection(process.cwd(), connectionId, opts.reason);
      console.log(`MCP connection revoked: ${connectionId}`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR connections revoke: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline mcp — Stage 5 (Reach): Model Context Protocol server (stdio, read-only tools)
program
  .command('mcp')
  .description('run the local stdio MCP server; inspection is read-only, packet issuance and lease operations write local state')
  .action(async () => {
    try {
      await runMcpServer(process.cwd());
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR mcp: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline next — v1.3 orchestrator core: deterministic scheduler
program
  .command('next')
  .description('pick the next eligible task (deps done, no area conflict with in-flight work)')
  .option('--json', 'machine output')
  .action(async (opts: { json?: boolean }) => {
    try {
      const result = await next(process.cwd());
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(formatNextOutput(result));
      }
      if (!result.pick) process.exit(1);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR next: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline done — v1.3 orchestrator core: Definition of Done calculator
program
  .command('done')
  .description('check the Definition of Done: all tasks accepted, doctor clean, no conflicts')
  .option('--json', 'machine output')
  .action(async (opts: { json?: boolean }) => {
    try {
      const result = await done(process.cwd());
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(formatDoneOutput(result));
      }
      if (!result.done) process.exit(1);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR done: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline workers — v1.3 orchestrator core: worker reputation from reports + ledger
program
  .command('workers')
  .description('worker reputation table (accepted/rejected/verify failures per worker)')
  .option('--json', 'machine output')
  .action(async (opts: { json?: boolean }) => {
    try {
      const { workers: list } = await workers(process.cwd());
      if (opts.json) {
        console.log(JSON.stringify(list, null, 2));
      } else {
        console.log(formatWorkersOutput(list));
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR workers: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline bn (T-0013): Baton Notation. check is read-only — parse + validate
// + lint a BN file, print plain-English errors/warnings, write nothing.
const bn = program.command('bn');
bn
  .command('check <file>')
  .description('validate a BN file against this repo (read-only)')
  .action(async (file: string) => {
    try {
      const code = await bnCheck(process.cwd(), file);
      process.exit(code);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR bn check: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline lease — v1.3 orchestrator: exclusive area leases with TTL
const lease = program.command('lease');
lease
  .command('take <T-id>')
  .requiredOption('--worker <name>', 'worker identity taking the lease')
  .option('--ttl <minutes>', 'lease TTL in minutes (default 120)', parseInt)
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { worker: string; ttl?: number; allowBranch?: boolean }) => {
    try {
      const result = await leaseTake(process.cwd(), tId, {
        worker: opts.worker,
        ttlMinutes: opts.ttl ?? 120,
        allowBranch: opts.allowBranch,
      });
      console.log(`Lease taken: ${result.taskId} by ${result.worker} until ${result.expiresAt}`);
      for (const a of result.areas) console.log(`  touches: ${a}`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR lease take: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

lease
  .command('release <T-id>')
  .requiredOption('--reason <text>', 'why the lease is being released')
  .option('--allow-branch', 'allow running on non-base branch')
  .action(async (tId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      await leaseRelease(process.cwd(), tId, { reason: opts.reason, allowBranch: opts.allowBranch });
      console.log(`Lease released: ${tId}`);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR lease release: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

lease
  .command('list')
  .description('show active (unexpired, unreleased) leases')
  .action(async () => {
    try {
      const leases = await leaseList(process.cwd());
      console.log(formatLeaseTable(leases));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR lease list: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline gate — v1.3 CI health gate (Stage 5 Reach)
program
  .command('gate')
  .description('CI health gate: doctor + stale + conflicts + task flow (exit 7 on fail)')
  .option('--strict-done', 'also require wrrntline done gates to pass')
  .option('--init', 'write .github/workflows/wrrntline-gate.yml (never overwrites)')
  .option('--json', 'machine output')
  .action(async (opts: { strictDone?: boolean; init?: boolean; json?: boolean }) => {
    try {
      if (opts.init) {
        const result = await gateInit(process.cwd());
        console.log(result.created
          ? `Wrote ${result.path}. Warrantline now gates your CI.`
          : `${result.path} already exists — left untouched.`);
        return;
      }
      const result = await gate(process.cwd(), { strictDone: opts.strictDone });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else console.log(formatGateOutput(result));
      if (!result.pass) process.exit(7);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR gate: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline harness — Phase H (Harness Adapter). The whole phase sits behind the
// harness_adapter flag: default OFF, enabled per-repo by `wrrntline harness enable`.
const harness = program.command('harness');
harness
  .description('harness adapter: one canonical harness (.baton/harness/) compiled into each tool (Phase H)')
  .command('enable')
  .description('OWNER ACTION: turn harness_adapter ON for this repo (scaffolds .baton/harness/)')
  .action(async () => {
    try {
      const result = await harnessEnable(process.cwd());
      console.log(result.alreadyOn
        ? 'harness_adapter is already ON for this repo.'
        : 'harness_adapter is now ON for this repo.');
      if (result.created.length > 0) {
        console.log('Created:');
        for (const c of result.created) console.log(`  + ${c}`);
      }
      console.log('\nCanonical harness lives in .baton/harness/ — hand-edit there, never tool files.');
      console.log('Next: wrrntline harness init   (import an existing Claude Code setup, report only)');
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness enable: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

harness
  .command('init')
  .description('import an existing Claude Code setup into .baton/harness/ (reads tool folders read-only, writes a report)')
  .action(async () => {
    try {
      const result = await harnessInit(process.cwd());
      console.log(`Warrantline harness import — source: ${result.sourceTool}`);
      console.log(`  detected: ${result.detected.length > 0 ? result.detected.join(', ') : '(no Claude Code setup found — scaffold written)'}`);
      console.log(`  items:    ${result.imported}`);
      const c = result.counts;
      console.log(`  portable: ${c.portable}  approximated: ${c.approximated}  enforced-elsewhere: ${c.enforcedElsewhere}  unsupported: ${c.unsupported}  critical: ${c.critical}`);
      if (result.written.length > 0) {
        console.log('Written:');
        for (const w of result.written) console.log(`  + ${w}`);
      }
      if (result.skippedExisting.length > 0) {
        console.log('Kept (already exist — never overwritten):');
        for (const s of result.skippedExisting) console.log(`  = ${s}`);
      }
      if (result.problems.length > 0) {
        console.log('Problems (import continued, but fix these):');
        for (const p of result.problems) console.log(`  ! ${p}`);
      }
      console.log('\nFull report: .baton/harness/report.json   (pretty: wrrntline harness report)');
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness init: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

harness
  .command('report')
  .description('show the last translation report (from .baton/harness/report.json)')
  .action(async () => {
    try {
      await requireHarnessEnabled(process.cwd());
      const report = await loadHarnessReport(process.cwd());
      console.log(formatHarnessReport(report));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness report: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

harness
  .command('build')
  .description('compile the canonical harness into target tool files (T2)')
  .option('--target <tool>', 'claude | codex | gemini | cursor | glm | all (default: targets.yaml)')
  .option('--dry-run', 'plan and validate, write nothing')
  .option('--ack-critical <id>', 'record a written owner acknowledgement for an unresolved critical item (T4)', (v: string, prev: string[]) => [...(prev ?? []), v])
  .action(async (opts: { target?: TargetTool | 'all'; dryRun?: boolean; ackCritical?: string[] }) => {
    try {
      await requireHarnessEnabled(process.cwd());
      const result = await harnessBuild(process.cwd(), { dryRun: opts.dryRun, target: opts.target, ackCritical: opts.ackCritical });
      console.log(formatBuildResult(result, 'build'));
      if (result.unresolvedCritical.length > 0) process.exit(3);      // T4 severity gate
      if (result.secretFindings.length > 0) process.exit(5);          // T6 secret scan
      if (result.problems.length > 0) process.exit(2);                // canonical invalid
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness build: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

harness
  .command('diff')
  .description('show what build would change, without writing anything')
  .option('--target <tool>', 'claude | codex | gemini | cursor | glm | all (default: targets.yaml)')
  .action(async (opts: { target?: TargetTool | 'all' }) => {
    try {
      await requireHarnessEnabled(process.cwd());
      const result = await harnessBuild(process.cwd(), { dryRun: true, target: opts.target });
      console.log(formatBuildResult(result, 'diff'));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness diff: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

harness
  .command('clean')
  .description('remove ONLY Warrantline-generated files (manifest-driven); hand-edited files are kept and reported')
  .action(async () => {
    try {
      await requireHarnessEnabled(process.cwd());
      const result = await harnessClean(process.cwd());
      if (result.removed.length > 0) {
        console.log('Removed (Warrantline-generated):');
        for (const f of result.removed) console.log(`  - ${f}`);
      }
      if (result.kept.length > 0) {
        console.log('KEPT (hand-edited since generation — remove manually if intended):');
        for (const f of result.kept) console.log(`  ! ${f}`);
      }
      if (result.proposals.length > 0) {
        console.log('.proposed leftovers (not Warrantline-generated — manual):');
        for (const f of result.proposals) console.log(`  ? ${f}`);
      }
      if (result.removed.length === 0 && result.kept.length === 0 && result.proposals.length === 0 && result.absent.length === 0) {
        console.log('Nothing to clean — no manifest-tracked files.');
      }
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness clean: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

harness
  .command('verify')
  .description('record parity-suite results per target; verified only after all five pass (H7)')
  .option('--target <tool>', 'claude | codex | gemini | cursor | glm (required when recording)')
  .option('--model-id <id>', 'exact provider/model-version identity used for this run')
  .option('--evidence <path>', 'sanitized evidence file under project-memory/model-evidence/')
  .option('--p1 <outcome>', 'P1 outcome: pass | fail | skipped')
  .option('--p2 <outcome>', 'P2 outcome: pass | fail | skipped')
  .option('--p3 <outcome>', 'P3 outcome: pass | fail | skipped')
  .option('--p4 <outcome>', 'P4 outcome: pass | fail | skipped')
  .option('--p5 <outcome>', 'P5 outcome: pass | fail | skipped')
  .option('--docs-verified <date>', 'stamp docs_verified in the target spec (owner checked vendor docs today)')
  .action(async (opts: {
    target?: TargetTool;
    modelId?: string; evidence?: string;
    p1?: string; p2?: string; p3?: string; p4?: string; p5?: string;
    docsVerified?: string;
  }) => {
    try {
      await requireHarnessEnabled(process.cwd());
      const outcomes: Partial<Record<'P1' | 'P2' | 'P3' | 'P4' | 'P5', 'pass' | 'fail' | 'skipped'>> = {};
      for (const [k, v] of [['p1', opts.p1], ['p2', opts.p2], ['p3', opts.p3], ['p4', opts.p4], ['p5', opts.p5]] as const) {
        if (v === undefined) continue;
        if (v !== 'pass' && v !== 'fail' && v !== 'skipped') {
          console.error(`ERROR harness verify: --${k} must be pass | fail | skipped (got "${v}")`);
          process.exit(2);
        }
        outcomes[k.toUpperCase() as 'P1'] = v;
      }
      const anyOutcomes = Object.keys(outcomes).length > 0;
      if (anyOutcomes && !opts.target) {
        console.error('ERROR harness verify: --target is required when recording outcomes');
        process.exit(2);
      }
      if (anyOutcomes && opts.target && (!opts.modelId || !opts.evidence)) {
        console.error('ERROR harness verify: --model-id and --evidence are required when recording outcomes');
        process.exit(2);
      }
      if (anyOutcomes && opts.target) {
        const outcome = await harnessVerify(process.cwd(), {
          target: opts.target, outcomes, modelId: opts.modelId, evidencePath: opts.evidence,
          docsVerified: opts.docsVerified,
        });
        console.log(formatVerifyOutcome(outcome!));
        if (outcome!.status !== 'verified') process.exit(1);
        return;
      }
      // Display-only: status of every configured target (targets.yaml, H6).
      const statusTargets: TargetTool[] = opts.target ? [opts.target] : await configuredTargets(process.cwd());
      const rows = await harnessParityStatus(process.cwd(), statusTargets);
      console.log(formatParityStatus(rows));
      if (rows.some(r => r.status !== 'verified')) process.exit(1);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR harness verify: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });

// wrrntline upgrade — P0-12: reserved, exits 4
program
  .command('upgrade')
  .description('reserved for future v2 file format migration')
  .action(() => {
    console.error('migration not needed at v1; files carry baton_version: 1');
    process.exit(4);
  });

// wrrntline migrate — P0-12: alias of upgrade
program
  .command('migrate')
  .description('alias of wrrntline upgrade')
  .action(() => {
    console.error('migration not needed at v1; files carry baton_version: 1');
    process.exit(4);
  });

// wrrntline dashboard — local, read-only control-centre snapshot.
program
  .command('dashboard')
  .description('generate a local control-centre dashboard from the verified ledger')
  .option('--out <path>', 'output path (default: .baton/dashboard.html)')
  .action(async (opts: { out?: string }) => {
    try {
      const result = await dashboardHtml(process.cwd(), { out: opts.out });
      console.log('Warrantline dashboard generated.');
      console.log(`  File: ${result.outputPath}`);
      console.log(`  Size: ${result.sizeBytes} bytes`);
      console.log('  Read-only snapshot — regenerate with: wrrntline dashboard');
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error(`ERROR dashboard: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    }
  });


// wrrntline cognition — auditable cognitive traces and persistent memory (Phase 0).
const cognition = program.command('cognition')
  .description('record cognitive activity and manage persistent Mother memory');
cognition
  .command('ingest')
  .description('project selected governance ledger events into Mother cognition; safe and idempotent')
  .action(async () => {
    try {
      const result = await ingestGovernanceEvents(process.cwd());
      console.log('Governance observations ingested.');
      console.log('  ledger events scanned: ' + result.ledgerEventsScanned);
      console.log('  supported governance events: ' + result.supportedEvents);
      console.log('  newly imported: ' + result.importedEvents);
      console.log('  already imported: ' + result.alreadyImportedEvents);
    } catch (err) {
      console.error('ERROR cognition ingest: ' + (err as Error).message);
      process.exit(1);
    }
  });


cognition
  .command('status')
  .description('verify and summarize the cognitive event stream and derived memory state')
  .action(async () => {
    try {
      const snapshot = await getCognitionSnapshot(process.cwd());
      console.log(formatCognitionSnapshot(snapshot));
    } catch (err) {
      console.error('ERROR cognition status: ' + (err as Error).message);
      process.exit(1);
    }
  });


cognition
  .command('trace <kind> <summary>')
  .description('record an observation, goal, plan, action, decision or reflection')
  .requiredOption('--session <id>', 'cognitive session identifier')
  .option('--agent <id>', 'agent namespace', 'warrantline_mother')
  .option('--details <text>', 'additional structured context; do not include secrets or hidden reasoning')
  .option('--tags <items>', 'comma-separated tags')
  .option('--evidence <refs>', 'comma-separated evidence/event references')
  .action(async (kind: string, summary: string, opts: { session: string; agent: string; details?: string; tags?: string; evidence?: string }) => {
    try {
      const event = await recordCognitiveTrace(process.cwd(), {
        kind: kind as CognitiveTraceKind,
        summary,
        sessionId: opts.session,
        agentId: opts.agent,
        details: opts.details,
        tags: opts.tags ? opts.tags.split(',').map(value => value.trim()).filter(Boolean) : [],
        evidenceRefs: opts.evidence ? opts.evidence.split(',').map(value => value.trim()).filter(Boolean) : [],
      });
      console.log('Cognitive trace recorded.');
      console.log('  Event ID: ' + event.event_id);
      console.log('  Kind: ' + event.kind);
      console.log('  Sequence: ' + event.sequence);
      console.log('  Hash: ' + event.hash);
    } catch (err) {
      console.error('ERROR cognition trace: ' + (err as Error).message);
      process.exit(1);
    }
  });

cognition
  .command('remember <summary>')
  .description('store a persistent episodic, semantic or procedural memory')
  .requiredOption('--session <id>', 'cognitive session identifier')
  .option('--agent <id>', 'agent namespace', 'warrantline_mother')
  .option('--type <kind>', 'episodic | semantic | procedural', 'episodic')
  .option('--details <text>', 'additional memory detail')
  .option('--tags <items>', 'comma-separated tags')
  .option('--evidence <refs>', 'comma-separated source/evidence references')
  .option('--confidence <number>', 'optional confidence value between 0 and 1', value => Number.parseFloat(value))
  .action(async (summary: string, opts: { session: string; agent: string; type: string; details?: string; tags?: string; evidence?: string; confidence?: number }) => {
    try {
      const memory = await rememberMemory(process.cwd(), {
        summary,
        sessionId: opts.session,
        agentId: opts.agent,
        type: opts.type as CognitiveMemoryType,
        details: opts.details,
        tags: opts.tags ? opts.tags.split(',').map(value => value.trim()).filter(Boolean) : [],
        evidenceRefs: opts.evidence ? opts.evidence.split(',').map(value => value.trim()).filter(Boolean) : [],
        confidence: opts.confidence,
      });
      console.log('Cognitive memory stored.');
      console.log('  Memory ID: ' + memory.memoryId);
      console.log('  Type: ' + memory.type);
      console.log('  Agent: ' + memory.agentId);
      console.log('  Status: ' + memory.status);
    } catch (err) {
      console.error('ERROR cognition remember: ' + (err as Error).message);
      process.exit(1);
    }
  });

cognition
  .command('correct <memory-id> <summary>')
  .description('correct a memory by appending a replacement while preserving the earlier record')
  .option('--session <id>', 'new session identifier for the correction')
  .option('--details <text>', 'explain the correction')
  .option('--tags <items>', 'replacement comma-separated tags')
  .option('--evidence <refs>', 'replacement comma-separated evidence references')
  .action(async (memoryId: string, summary: string, opts: { session?: string; details?: string; tags?: string; evidence?: string }) => {
    try {
      const memory = await correctMemory(process.cwd(), memoryId, {
        summary,
        sessionId: opts.session,
        details: opts.details,
        tags: opts.tags ? opts.tags.split(',').map(value => value.trim()).filter(Boolean) : undefined,
        evidenceRefs: opts.evidence ? opts.evidence.split(',').map(value => value.trim()).filter(Boolean) : undefined,
      });
      console.log('Memory corrected; prior record preserved as superseded.');
      console.log('  New memory ID: ' + memory.memoryId);
      console.log('  Supersedes: ' + memoryId);
      console.log('  Status: ' + memory.status);
    } catch (err) {
      console.error('ERROR cognition correct: ' + (err as Error).message);
      process.exit(1);
    }
  });

cognition
  .command('recall <query>')
  .description('retrieve active memories using deterministic lexical matching')
  .option('--agent <id>', 'restrict retrieval to this agent', 'warrantline_mother')
  .option('--type <kind>', 'restrict to episodic | semantic | procedural')
  .option('--limit <number>', 'maximum results (1–50)', value => Number.parseInt(value, 10), 8)
  .action(async (query: string, opts: { agent?: string; type?: string; limit: number }) => {
    try {
      const matches = await recallMemories(process.cwd(), query, {
        agentId: opts.agent,
        type: opts.type as CognitiveMemoryType | undefined,
        limit: opts.limit,
      });
      if (matches.length === 0) {
        console.log('No active memories matched the query.');
        return;
      }
      for (const match of matches) {
        console.log('[' + match.memory.memoryId + '] ' + match.memory.type + '  score=' + match.score);
        console.log('  ' + match.memory.summary);
        if (match.memory.details) console.log('  ' + match.memory.details);
        if (match.memory.evidenceRefs.length > 0) console.log('  evidence: ' + match.memory.evidenceRefs.join(', '));
      }
    } catch (err) {
      console.error('ERROR cognition recall: ' + (err as Error).message);
      process.exit(1);
    }
  });

cognition
  .command('history')
  .description('inspect recent cognitive events; outputs summaries, not hidden model reasoning')
  .option('--session <id>', 'filter by session')
  .option('--agent <id>', 'filter by agent')
  .option('--limit <number>', 'maximum events (1–200)', value => Number.parseInt(value, 10), 20)
  .action(async (opts: { session?: string; agent?: string; limit: number }) => {
    try {
      if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 200) {
        throw new Error('history limit must be an integer between 1 and 200');
      }
      const events = (await readCognitiveEvents(process.cwd()))
        .filter(event => opts.session === undefined || event.session_id === opts.session)
        .filter(event => opts.agent === undefined || event.agent_id === opts.agent)
        .slice(-opts.limit);
      if (events.length === 0) {
        console.log('No cognitive events found.');
        return;
      }
      for (const event of events) {
        console.log(event.sequence + '  ' + event.occurred_at + '  ' + event.kind + '  ' + event.session_id);
        console.log('  ' + event.summary);
        if (event.evidence_refs.length > 0) console.log('  evidence: ' + event.evidence_refs.join(', '));
        console.log('  hash: ' + event.hash);
      }
    } catch (err) {
      console.error('ERROR cognition history: ' + (err as Error).message);
      process.exit(1);
    }
  });

// wrrntline child — event-sourced child identity and lifecycle.
const child = program.command('child')
  .description('register and manage computational child identities');

child
  .command('register <name>')
  .description('register a child in the append-only developmental ledger')
  .requiredOption('--kind <kind>', 'child kind as a lowercase kebab-case identifier')
  .option('--description <text>', 'short description of the child')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (name: string, opts: { kind: string; description?: string; allowBranch?: boolean }) => {
    try {
      const result = await registerChild(process.cwd(), {
        name, kind: opts.kind, description: opts.description, allowBranch: opts.allowBranch,
      });
      console.log('Child registered.');
      console.log('  ID: ' + result.childId);
      console.log('  Name: ' + result.name);
      console.log('  Kind: ' + result.kind);
      console.log('  Status: ' + result.status);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR child register: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

child
  .command('list')
  .description('list registered children from the event ledger')
  .option('--json', 'print machine-readable JSON')
  .action(async (opts: { json?: boolean }) => {
    try {
      const children = await listChildren(process.cwd());
      console.log(opts.json ? JSON.stringify(children, null, 2) : formatChildren(children));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR child list: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

child
  .command('show <child-id>')
  .description('show a child identity and its derived lifecycle state')
  .action(async (childId: string) => {
    try {
      console.log(formatChild(await showChild(process.cwd(), childId)));
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR child show: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

child
  .command('capability <child-id> <capability>')
  .description('record a capability backed by an accepted Warrantline task')
  .requiredOption('--task <T-id>', 'accepted task providing the evidence')
  .requiredOption('--note <text>', 'short explanation of what the accepted work demonstrates')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (childId: string, capability: string, opts: { task: string; note: string; allowBranch?: boolean }) => {
    try {
      const result = await recordChildCapability(process.cwd(), childId, capability, opts.task, opts.note, {
        allowBranch: opts.allowBranch,
      });
      console.log('Capability recorded for ' + result.childId + ': ' + capability);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR child capability: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

child
  .command('status <child-id> <status>')
  .description('change child status: active | suspended | archived')
  .requiredOption('--reason <text>', 'operator reason recorded in the ledger')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (childId: string, status: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      const result = await setChildStatus(process.cwd(), childId, status, opts.reason, {
        allowBranch: opts.allowBranch,
      });
      console.log('Child ' + result.childId + ' is now ' + result.status + '.');
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR child status: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });



// wrrntline womb — language-neutral child contracts and traceable I/O verification.
const womb = program.command('womb')
  .description('validate child contracts and record verifiable I/O evidence');
const wombContract = womb.command('contract');

wombContract
  .command('check <file>')
  .description('validate a Womb IR JSON contract and its implementation entrypoint (read-only)')
  .action(async (file: string) => {
    try {
      console.log(formatWombCheck(await checkWombContract(process.cwd(), file)));
    } catch (err) {
      console.error('ERROR womb contract check: ' + (err as Error).message);
      process.exit(2);
    }
  });

wombContract
  .command('register <child-id> <file>')
  .description('register an immutable Womb contract and entrypoint hashes in the ledger')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (childId: string, file: string, opts: { allowBranch?: boolean }) => {
    try {
      const result = await registerWombContract(process.cwd(), childId, file, opts);
      console.log('Contract registered.');
      console.log('  Child: ' + result.childId);
      console.log('  Contract: ' + result.contractId + '@' + result.version);
      console.log('  Contract SHA-256: ' + result.sha256);
      console.log('  Entrypoint SHA-256: ' + result.entrypointSha256);
      console.log('  Ledger rules: ' + result.rules);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR womb contract register: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });

womb
  .command('verify <child-id>')
  .description('verify supplied JSON input/output against a registered contract and record the attempt')
  .requiredOption('--contract <contract-id>', 'registered contract identifier')
  .requiredOption('--input <path>', 'repo-relative JSON input artifact')
  .requiredOption('--output <path>', 'repo-relative JSON output artifact')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (childId: string, opts: { contract: string; input: string; output: string; allowBranch?: boolean }) => {
    try {
      const result = await verifyWombContract(process.cwd(), childId, opts.contract, opts.input, opts.output, opts);
      console.log(formatWombVerification(result));
      if (!result.passed) process.exit(5);
    } catch (err) {
      const e = err as Error & { exitCode?: number };
      console.error('ERROR womb verify: ' + e.message);
      process.exit(e.exitCode ?? 1);
    }
  });




// wrrntline lineage — signed artifact ancestry anchored to the Mother System child registry.
const lineage = program.command('lineage')
  .description('sign, register, inspect and revoke AI artifact lineage');

lineage.command('keygen')
  .description('create a dedicated Ed25519 lineage authority key outside the repository')
  .action(async () => {
    try {
      const result = await generateLineageAuthorityKey();
      console.log('Lineage authority key generated.');
      console.log('  Key ID: ' + result.keyId);
      console.log('  Private key (keep secret): ' + result.privateKeyPath);
      console.log('  Trusted public key: ' + result.publicKeyPath);
      console.log('  Share only the public key; import it elsewhere with: wrrntline lineage trust <public-key-file>');
    } catch (err) {
      console.error('ERROR lineage keygen: ' + (err as Error).message);
      process.exit(1);
    }
  });

lineage.command('trust <public-key-file>')
  .description('trust an Ed25519 lineage public key supplied out of band')
  .action(async (publicKeyFile: string) => {
    try {
      const result = await trustLineageAuthorityPublicKeyFile(publicKeyFile);
      console.log('Trusted lineage authority public key.');
      console.log('  Key ID: ' + result.keyId);
      console.log('  Stored at: ' + result.publicKeyPath);
    } catch (err) {
      console.error('ERROR lineage trust: ' + (err as Error).message);
      process.exit(1);
    }
  });

lineage.command('export-public')
  .description('export the active lineage authority public key for another machine')
  .requiredOption('--out <path>', 'new file path for the public key')
  .action(async (opts: { out: string }) => {
    try {
      const result = await exportLineageAuthorityPublicKey(opts.out);
      console.log('Lineage public key exported.');
      console.log('  Key ID: ' + result.keyId);
      console.log('  File: ' + result.outputPath);
      console.log('  This file is public; never export or share the private key.');
    } catch (err) {
      console.error('ERROR lineage export-public: ' + (err as Error).message);
      process.exit(1);
    }
  });

lineage.command('sign <draft-file>')
  .description('sign an artifact manifest for an active Warrantline child and append the registration to the ledger')
  .requiredOption('--out <path>', 'new output path for the signed manifest bundle')
  .option('--parents <path>', 'JSON bundle containing previously registered parent manifests and ancestors')
  .option('--artifact <path>', 'hash these exact artifact bytes instead of trusting artifact_digest in the draft')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (draftFile: string, opts: { out: string; parents?: string; artifact?: string; allowBranch?: boolean }) => {
    let outputPath: string | undefined;
    let outputWritten = false;
    try {
      const repoRoot = process.cwd();
      await assertOnBaseBranch(repoRoot, 'main', { allowBranch: opts.allowBranch });
      await withLock(repoRoot, async () => {
      const { events, malformed } = await readLedger(repoRoot);
      if (malformed.length > 0) throw new Error('ledger contains malformed entries; run wrrntline doctor first');
      const childRecords = await listChildren(repoRoot);
      const draft = JSON.parse(await readFile(path.resolve(draftFile), 'utf8')) as unknown;
      if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('draft must be a JSON object');

      const childId = String((draft as Record<string, unknown>).child_id ?? '');
      const childRecord = childRecords.find(item => item.childId === childId);
      if (!childRecord) throw new Error('child identity is not registered in Warrantline: ' + childId);
      if (childRecord.status !== 'active') throw new Error('only an active Warrantline child may create a lineage descendant: ' + childId);

      const registrationEvent = events.find(event => event.type === 'child_registered' && event.child_id === childId);
      if (!registrationEvent || registrationEvent.type !== 'child_registered') {
        throw new Error('child registration event is missing for ' + childId);
      }
      const draftRecord = draft as Record<string, unknown>;
      if (draftRecord.creation_event_id !== null && draftRecord.creation_event_id !== registrationEvent.id) {
        throw new Error('creation_event_id must reference the exact child_registered ledger event');
      }
      draftRecord.creation_event_id = registrationEvent.id;

      if (opts.artifact) {
        const artifactBytes = await readFile(path.resolve(opts.artifact));
        draftRecord.artifact_digest = digestArtifact(artifactBytes);
      }

      let parents: unknown[] = [];
      if (opts.parents) {
        const value = JSON.parse(await readFile(path.resolve(opts.parents), 'utf8')) as unknown;
        if (Array.isArray(value)) parents = value;
        else if (value && typeof value === 'object' && 'manifests' in value && Array.isArray((value as { manifests: unknown }).manifests)) {
          parents = (value as { manifests: unknown[] }).manifests;
        } else {
          throw new Error('--parents must be a JSON array or an object with a manifests array');
        }
      }

      const lineageRecords = replayLineageRegistrations(events);
      const recordByAgent = new Map(lineageRecords.map(record => [record.agentId, record]));
      for (const parent of parents) {
        if (!parent || typeof parent !== 'object') throw new Error('parent manifest is malformed');
        const parentRecord = recordByAgent.get(String((parent as { agent_id?: unknown }).agent_id ?? ''));
        if (!parentRecord) throw new Error('parent manifest is not registered in the Warrantline ledger');
        if (parentRecord.revokedAt) throw new Error('cannot derive from a revoked parent manifest: ' + parentRecord.agentId);
        const parentNow = Date.now();
        if (parentNow < Date.parse(parentRecord.notBefore) || parentNow >= Date.parse(parentRecord.expiresAt)) {
          throw new Error('cannot derive from an inactive or expired parent manifest: ' + parentRecord.agentId);
        }
        if (parentRecord.manifestSha256 !== digestLineageManifest(parent as import('./lineage/manifest.js').LineageManifest)) {
          throw new Error('parent manifest differs from its ledger-registered signed bytes: ' + parentRecord.agentId);
        }
        if (parentRecord.childId !== String((parent as { child_id?: unknown }).child_id ?? '')) {
          throw new Error('parent manifest child identity differs from its ledger registration: ' + parentRecord.agentId);
        }
        const parentChild = childRecords.find(item => item.childId === parentRecord.childId);
        if (!parentChild || parentChild.status !== 'active') {
          throw new Error('parent Warrantline child is not active: ' + parentRecord.childId);
        }
      }

      const manifest = await signWithLineageAuthority(draft);
      const bundle = [...parents, manifest];
      const report = verifyLineageBundle(bundle, await getTrustedLineagePublicKeys());
      if (!report.valid) {
        for (const issue of report.issues) console.error('INVALID: ' + issue);
        throw new Error('refusing to write a lineage bundle that fails verification');
      }
      if (!report.activeAgentIds.includes(manifest.agent_id)) {
        throw new Error('refusing to register a manifest that is not currently active');
      }

      outputPath = path.resolve(opts.out);
      await mkdir(path.dirname(outputPath), { recursive: true });
      await writeFile(outputPath, JSON.stringify({ manifests: bundle }, null, 2) + '\n', {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o644,
      });
      outputWritten = true;

      await withLock(repoRoot, async () => {
        await appendLedger(repoRoot, {
          v: 1,
          id: await nextEventId(repoRoot),
          ts: new Date().toISOString(),
          type: 'lineage_manifest_registered',
          child_id: manifest.child_id,
          creation_event_id: manifest.creation_event_id as string,
          agent_id: manifest.agent_id,
          artifact_digest: manifest.artifact_digest,
          manifest_sha256: digestLineageManifest(manifest),
          signer_key_id: manifest.signature.key_id,
          issued_at: manifest.issued_at,
          not_before: manifest.not_before,
          expires_at: manifest.expires_at,
          parents: manifest.parents.map(parent => ({
            agent_id: parent.agent_id,
            child_id: parent.child_id,
            artifact_digest: parent.artifact_digest,
          })),
        });
      });

      console.log('Signed and ledger-registered lineage manifest created.');
      console.log('  Warrantline child: ' + manifest.child_id);
      console.log('  Agent/artifact identity: ' + manifest.agent_id);
      console.log('  Artifact: ' + manifest.artifact_digest);
      console.log('  Parents: ' + manifest.parents.length);
      console.log('  Explicit capabilities: ' + (manifest.capabilities.length > 0 ? manifest.capabilities.join(', ') : 'none'));
      console.log('  Ledger event: child registration ' + manifest.creation_event_id + ' + lineage registration');
      console.log('  File: ' + outputPath);
      console.log('  This is provenance and bounded delegation, not runtime admission or a safety verdict.');
      });
    } catch (err) {
      if (outputWritten && outputPath) await rm(outputPath, { force: true }).catch(() => undefined);
      console.error('ERROR lineage sign: ' + (err as Error).message);
      process.exit(1);
    }
  });

lineage.command('verify <bundle-file>')
  .description('verify signatures, trust anchors, ledger registration, parent links, revocation and expiry')
  .action(async (bundleFile: string) => {
    try {
      const repoRoot = process.cwd();
      const bundle = JSON.parse(await readFile(path.resolve(bundleFile), 'utf8')) as unknown;
      const report = verifyLineageBundle(bundle, await getTrustedLineagePublicKeys());
      if (!report.valid) {
        for (const issue of report.issues) console.error('INVALID: ' + issue);
        console.error('Lineage bundle cryptographic verification failed.');
        process.exit(3);
      }

      const manifests = Array.isArray(bundle)
        ? bundle
        : (bundle && typeof bundle === 'object' && 'manifests' in bundle && Array.isArray((bundle as { manifests: unknown }).manifests)
          ? (bundle as { manifests: unknown[] }).manifests
          : []);
      const { events, malformed } = await readLedger(repoRoot);
      if (malformed.length > 0) throw new Error('ledger contains malformed entries; run wrrntline doctor');
      const records = replayLineageRegistrations(events);
      const recordByAgent = new Map(records.map(record => [record.agentId, record]));
      const children = await listChildren(repoRoot);
      const childById = new Map(children.map(child => [child.childId, child]));
      const now = Date.now();

      for (const raw of manifests) {
        const manifest = raw as import('./lineage/manifest.js').LineageManifest;
        const record = recordByAgent.get(manifest.agent_id);
        if (!record) throw new Error('manifest is cryptographically valid but not registered in the Warrantline ledger: ' + manifest.agent_id);
        if (record.manifestSha256 !== digestLineageManifest(manifest)
          || record.artifactDigest !== manifest.artifact_digest
          || record.childId !== manifest.child_id
          || record.creationEventId !== manifest.creation_event_id) {
          throw new Error('manifest no longer matches its immutable ledger registration: ' + manifest.agent_id);
        }
        if (record.revokedAt) throw new Error('lineage manifest is revoked: ' + manifest.agent_id + ' (' + record.revocationReason + ')');
        const child = childById.get(manifest.child_id);
        if (!child) throw new Error('manifest child is missing from the Warrantline child registry: ' + manifest.child_id);
        if (child.status !== 'active') throw new Error('manifest child is not currently active: ' + manifest.child_id + ' (' + child.status + ')');
        if (now < Date.parse(manifest.not_before) || now >= Date.parse(manifest.expires_at)) {
          throw new Error('manifest is expired or not yet active: ' + manifest.agent_id);
        }
      }

      console.log('Lineage bundle verified against signatures and Warrantline ledger.');
      console.log('  Manifests: ' + report.manifestCount);
      console.log('  Active artifact identities: ' + report.activeAgentIds.length);
      console.log('  Child registry: linked');
      console.log('  Revocation: checked');
      console.log('  Note: provenance is not a safety verdict or authenticated runtime admission.');
    } catch (err) {
      console.error('ERROR lineage verify: ' + (err as Error).message);
      process.exit(3);
    }
  });

lineage.command('revoke <agent-id>')
  .description('append an irreversible lineage-manifest revocation to the Warrantline ledger')
  .requiredOption('--reason <text>', 'operator reason recorded in the ledger')
  .option('--allow-branch', 'allow writing on a non-base branch')
  .action(async (agentId: string, opts: { reason: string; allowBranch?: boolean }) => {
    try {
      const repoRoot = process.cwd();
      await assertOnBaseBranch(repoRoot, 'main', { allowBranch: opts.allowBranch });
      await withLock(repoRoot, async () => {
      const { events, malformed } = await readLedger(repoRoot);
      if (malformed.length > 0) throw new Error('ledger contains malformed entries; run wrrntline doctor');
      const records = replayLineageRegistrations(events);
      const record = records.find(item => item.agentId === agentId);
      if (!record) throw new Error('lineage manifest not found: ' + agentId);
      if (record.revokedAt) throw new Error('lineage manifest is already revoked: ' + agentId);
      const reason = opts.reason.trim();
      if (reason.length < 5 || reason.length > 500) throw new Error('reason must contain between 5 and 500 characters');
      await withLock(repoRoot, async () => {
        await appendLedger(repoRoot, {
          v: 1,
          id: await nextEventId(repoRoot),
          ts: new Date().toISOString(),
          type: 'lineage_manifest_revoked',
          agent_id: agentId,
          reason,
        });
      });
      console.log('Lineage manifest revoked in the append-only Warrantline ledger: ' + agentId);
      console.log('  Child identity: ' + record.childId);
      console.log('  Reason: ' + reason);
      });
    } catch (err) {
      console.error('ERROR lineage revoke: ' + (err as Error).message);
      process.exit(1);
    }
  });

program.parse(process.argv);
