#!/usr/bin/env node
// Warrantline CLI entry point. Spec §9 CLI reference.
// v1.1.1: 14 P0 changes applied.

import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { approveMcpConnection, enrollMcpClient, formatConnectionInventory, loadConnectionInventory, revokeMcpConnection } from './commands/connections.js';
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
import { harnessEnable, harnessInit, loadHarnessReport, harnessClean, formatBuildResult, harnessVerify, harnessParityStatus, formatVerifyOutcome, formatParityStatus, configuredTargets } from './commands/harness.js';
import { requireHarnessEnabled } from './harness/flag.js';
import { formatHarnessReport } from './harness/report.js';
import { readLedger } from './io/ledger-file.js';
import { generateLedgerKey, trustLedgerPublicKeyFile, exportActiveLedgerPublicKey, verifyLedgerSignatures } from './io/ledger-signing.js';
import { harnessBuild } from './harness/build.js';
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
  // Do not resolve the authentication binary through PATH: a substituted `sudo`
  // executable would turn the approval check into a spoofable shell command.
  // Both supported platforms provide the system sudo at this fixed path.
  const sudoPath = '/usr/bin/sudo';
  // A model/client may control its own pseudo-terminal. Operators must run these
  // commands in a trusted local terminal; a typed phrase is not an independent
  // factor. Require a fresh OS sudo password prompt.
  // Unsupported platforms fail closed until a native user-presence provider exists.
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    throw new Error('operator authentication is not implemented for this platform; no connection authority change was made');
  }
  if (typeof process.getuid !== 'function' || process.getuid() === 0) {
    throw new Error('refusing connection authority changes from a root session; authenticate as a non-root operator');
  }

  const invalidate = spawnSync(sudoPath, ['-k'], {
    stdio: 'ignore',
    shell: false,
    timeout: 5_000,
    windowsHide: true,
  });
  if (invalidate.error || invalidate.status !== 0) {
    throw new Error('could not invalidate cached sudo credentials; connection authority change refused');
  }

  const passwordless = spawnSync(sudoPath, ['-n', '-v'], {
    stdio: 'ignore',
    shell: false,
    timeout: 5_000,
    windowsHide: true,
  });
  if (passwordless.status === 0) {
    throw new Error('passwordless sudo is not accepted for connection authority changes; configure password-required operator authentication');
  }

  const authenticate = spawnSync(sudoPath, ['-v'], {
    stdio: 'inherit',
    shell: false,
    timeout: 120_000,
    windowsHide: true,
  });
  if (authenticate.error || authenticate.status !== 0) {
    throw new Error('fresh OS operator authentication failed; no connection authority change was made');
  }

  // sudo -v leaves a timestamp usable by other same-user processes. Clear it
  // immediately: the password check is the approval proof, not an elevation grant.
  const clearTimestamp = spawnSync(sudoPath, ['-k'], {
    stdio: 'ignore',
    shell: false,
    timeout: 5_000,
    windowsHide: true,
  });
  if (clearTimestamp.error || clearTimestamp.status !== 0) {
    throw new Error('fresh authentication succeeded but its sudo timestamp could not be cleared; no connection authority change was made');
  }
}

async function requireConnectionConfirmation(action: 'ENROLL' | 'APPROVE' | 'REVOKE', connectionId: string): Promise<void> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    throw new Error('operator authentication is not implemented for this platform; no connection authority change was made');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('this authority-changing action requires an interactive local terminal; no non-interactive approval is available');
  }
  requireFreshOperatorAuthentication();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!/^mcp_[a-f0-9]{64}$/.test(connectionId)) throw new Error('invalid MCP connection ID');
    const required = `${action} ${connectionId}`;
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
  .description('create a one-time MCP client credential; requires a local signing key and typed confirmation')
  .requiredOption('--reason <reason>', 'why this exact MCP client is being enrolled')
  .action(async (connectionId: string, opts: { reason: string }) => {
    try {
      await requireConnectionConfirmation('ENROLL', connectionId);
      const result = await enrollMcpClient(process.cwd(), connectionId, opts.reason);
      console.log('Credential enrolled and stored in the owner-only local Warrantline configuration directory.');
      console.log('  Credential fingerprint: ' + result.credentialFingerprint);
      if (result.launcherPath) {
        console.log('  MCP server command: ' + result.launcherPath);
        console.log('Configure your MCP host to run this exact command with no arguments, using the repository as its working directory.');
      } else {
        console.log('No installed CLI launcher could be resolved from this process. Re-run enrollment through the installed wrrntline command.');
      }
      console.log('The plaintext credential is never displayed or written to project files.');
    } catch (err) {
      console.error('ERROR connections enroll: ' + (err as Error).message);
      process.exit(1);
    }
  });

connections
  .command('approve <connection-id>')
  .description('approve only the fixed MCP read-only tool set for a bounded period')
  .requiredOption('--reason <reason>', 'why this exact MCP client needs read-only access')
  .option('--ttl-hours <hours>', 'approval lifetime, integer 1..24 (default 8)', '8')
  .action(async (connectionId: string, opts: { reason: string; ttlHours: string }) => {
    try {
      await requireConnectionConfirmation('APPROVE', connectionId);
      const ttlHours = Number(opts.ttlHours);
      const result = await approveMcpConnection(process.cwd(), connectionId, opts.reason, ttlHours);
      console.log(`MCP read-only approval active for ${connectionId} until ${result.expiresAt}`);
    } catch (err) {
      console.error('ERROR connections approve: ' + (err as Error).message);
      process.exit(1);
    }
  });

connections
  .command('revoke <connection-id>')
  .description('revoke an MCP client immediately')
  .requiredOption('--reason <reason>', 'why this MCP client is being revoked')
  .action(async (connectionId: string, opts: { reason: string }) => {
    try {
      await requireConnectionConfirmation('REVOKE', connectionId);
      await revokeMcpConnection(process.cwd(), connectionId, opts.reason);
      console.log(`MCP connection revoked: ${connectionId}`);
    } catch (err) {
      console.error('ERROR connections revoke: ' + (err as Error).message);
      process.exit(1);
    }
  });

// wrrntline mcp — Stage 5 (Reach): Model Context Protocol server (stdio, read-only tools)
program
  .command('mcp')
  .description('run the local stdio MCP server; clients must be enrolled and approved for the fixed read-only tool surface')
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

program.parse(process.argv);
