// Check engine. Spec §6.5 / TABLE 4. Runs each check type in a worktree.
// P0-7: report_matches missing = fail (not skip)
// P0-9: worktree path includes task ID and PID
// P0-13: strength classification surfaces in verdict output
// v1.2 §6.7: run logs persisted to .baton/runs/<run>/<check>.log, {path,sha256} in check_result
// v1.2 §6.7: last 20 lines of failing check printed, sanitized (G18)
// v1.2 G22: killed as a process tree on timeout
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Check, Policy } from './schemas.js';
import { scan } from './secrets.js';
import { isMatch } from './globs.js';
import { run } from '../io/run-process.js';
import { diffNameStatus, diffNameOnly, readFileAtRef } from '../io/git.js';
import { sha256Sync } from '../io/hash.js';

export type CheckResult = {
  id: string;
  type: string;
  description?: string;
  result: 'pass' | 'fail' | 'skip';
  reason?: string;
  anchor?: { commit: string; watch: string[] };
  log?: { path: string; sha256: string };  // v1.2 §6.7: run log metadata
};

export interface CheckContext {
  repoRoot: string;
  worktreePath: string;      // .baton/tmp/wt-<taskId>-<runId>-<pid>
  baseCommit: string;        // v1.2 §6.4: merge-base(base, head) — used for diffs
  baseTip?: string;          // base branch tip — used for verify_run event only
  headCommit: string;
  taskTouches: string[];
  policy: Policy;
  report?: {
    changed_files: string[];
    head_commit: string;
  } | null;
  runId: string;
  taskId: string;
}

// diff_scope always-deny list per spec TABLE 4 row 2.
// Build artifacts (node_modules, dist, .vite) are ALSO always-denied: they are
// not referee files, but changes to them are violations unless the task's
// diff_scope allow list names them explicitly (v1.3.2 decision — the old
// comment claimed they "should never trip scope", which the code never did).
// Note dist/ is committed in this very repo, so wrrntline-on-wrrntline tasks touching
// dist/** need an explicit allow entry.
const ALWAYS_DENIED = [
  '.baton/**',
  'project-memory/tasks/**',
  'project-memory/decisions/**',
  'project-memory/ledger.jsonl',
  '.github/workflows/**',
  // Build artifacts — not source code, should never trip scope
  'node_modules/**',
  'dist/**',
  '.vite/**',
  '**/.vite/**',
];

// Check if a path is allowed by any of the allow globs
function pathAllowed(p: string, allow: string[]): boolean {
  return allow.some(g => isMatch(p, g));
}

async function runDiffScope(ctx: CheckContext, check: Extract<Check, { type: 'diff_scope' }>): Promise<CheckResult> {
  try {
    const changes = await diffNameStatus(ctx.repoRoot, ctx.baseCommit, ctx.headCommit);
    const violations: string[] = [];
    for (const change of changes) {
      // Report file is always allowed
      if (change.path.match(/^project-memory\/reports\/R-\d+\.md$/)) continue;
      // Always-denied paths need explicit allow
      const isDenied = ALWAYS_DENIED.some(g => isMatch(change.path, g));
      if (isDenied) {
        // Only allowed if explicitly in allow list
        if (!pathAllowed(change.path, check.allow)) {
          violations.push(`${change.path} (${change.status}) [denied path not in allow]`);
        }
      } else {
        // Normal path: must be in allow
        if (!pathAllowed(change.path, check.allow)) {
          violations.push(`${change.path} (${change.status}) [outside scope]`);
        }
      }
    }
    if (violations.length > 0) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail',
        reason: `${violations.length} file(s) outside allow: ${violations.slice(0, 5).join(', ')}${violations.length > 5 ? '...' : ''}`,
      };
    }
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'pass',
      anchor: { commit: ctx.headCommit, watch: ctx.taskTouches },
    };
  } catch (err) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail', reason: `diff_scope error: ${(err as Error).message}`,
    };
  }
}

// G18: strip control characters and ANSI escapes (keep newline and tab)
function sanitize(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')  // ANSI escapes
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')  // control chars except \t \n \r
    .replace(/\r/g, '');  // strip CR
}

// v1.2 §6.7: return last N lines of text, sanitized
function lastNLines(text: string, n: number): string {
  const lines = sanitize(text).split('\n').filter(l => l.length > 0);
  return lines.slice(-n).join('\n');
}

const TORCHPASS_CONTAINER_NAME = /^torchpass-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Hardened Docker invocation for check commands.
 *
 * The only host bind mount is the isolated worker worktree. The container
 * root filesystem is read-only; temporary state lives in an ephemeral tmpfs.
 * Network, Linux capabilities, privilege escalation and unbounded resource
 * consumption are restricted. This is defence in depth, not a VM boundary:
 * the host kernel and Docker daemon remain trusted.
 */
export function dockerWrap(argv: string[], worktree: string, image: string, containerName?: string): string[] {
  if (!/^[A-Za-z0-9][A-Za-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('Docker image must be pinned by an immutable sha256 digest');
  }
  if (containerName && !TORCHPASS_CONTAINER_NAME.test(containerName)) {
    throw new Error('Docker container name must use a Torchpass-generated UUID identity');
  }
  const args = [
    'docker', 'run', '--rm', '--init',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=256',
    '--memory=4g',
    '--cpus=2',
    '--ulimit', 'nofile=1024:1024',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m',
    '--env=HOME=/tmp',
    '--env=TMPDIR=/tmp',
    '--env=TEMP=/tmp',
    '--env=TMP=/tmp',
  ];

  // A unique name lets the trusted host supervisor remove a daemon-managed
  // container if the docker CLI is killed on timeout or loses its connection.
  if (containerName) args.push('--name', containerName, '--label', 'io.torchpass.managed=true');

  // With every capability dropped, container root cannot bypass host worktree
  // permissions. On POSIX hosts, run as the invoking owner instead of broadening
  // the worktree's permissions. Docker Desktop handles host identity mapping
  // on platforms where Node does not expose POSIX uid/gid.
  if (typeof process.getuid === 'function' && typeof process.getgid === 'function') {
    args.push('--user', `${process.getuid()}:${process.getgid()}`);
  }

  args.push(
    '-v', `${worktree}:${worktree}:rw`,
    '-w', worktree,
    image,
    ...argv,
  );
  return args;
}

/**
 * Remove only a Torchpass-generated container after the host-side Docker client
 * exits. Names are UUID-scoped and validated before passing them to the daemon.
 * Missing containers are already-clean; every other failure is surfaced.
 */
export async function removeDockerContainer(containerName: string, cwd: string): Promise<void> {
  if (!TORCHPASS_CONTAINER_NAME.test(containerName)) {
    throw new Error('refusing to remove a container without a Torchpass UUID identity');
  }
  const identity = await run([
    'docker', 'inspect', '--format={{ index .Config.Labels "io.torchpass.managed" }}', containerName,
  ], { cwd, timeoutMs: 5_000 });
  const identityOutput = `${identity.stdout}\\n${identity.stderr}`;
  if (identity.cleanupError) {
    throw new Error(`Docker identity check failed: ${identity.cleanupError}`);
  }
  if (identity.code !== 0) {
    if (/no such (container|object)/i.test(identityOutput)) return;
    throw new Error(`docker inspect exited ${String(identity.code)}: ${identityOutput.slice(-1000)}`);
  }
  if (identity.stdout.trim() !== 'true') {
    throw new Error('refusing to remove a container without the Torchpass management label');
  }

  const cleanup = await run(['docker', 'rm', '--force', containerName], {
    cwd,
    timeoutMs: 5_000,
  });
  const output = `${cleanup.stdout}\\n${cleanup.stderr}`;
  if (cleanup.cleanupError) {
    throw new Error(`Docker cleanup supervisor failed: ${cleanup.cleanupError}`);
  }
  if (cleanup.code !== 0 && !/no such container/i.test(output)) {
    throw new Error(`docker rm --force exited ${String(cleanup.code)}: ${output.slice(-1000)}`);
  }
}

/**
 * v1.3.2 P2: for package.json, only changes to the `scripts` block count as
 * protected — a worker may still add dependencies. Compares the parsed scripts
 * objects. Unparseable files fail closed (treated as changed).
 */
export function packageJsonScriptsChanged(baseText: string, headText: string): boolean {
  const parseScripts = (text: string): Record<string, string> | null => {
    try {
      const parsed = JSON.parse(text) as { scripts?: Record<string, string> };
      return parsed.scripts ?? null;
    } catch {
      return null;
    }
  };
  const baseScripts = parseScripts(baseText);
  const headScripts = parseScripts(headText);
  if (baseScripts === null && headScripts === null) return false;  // no scripts block on either side
  if (baseScripts === null || headScripts === null) return true;
  const baseKeys = Object.keys(baseScripts).sort();
  const headKeys = Object.keys(headScripts).sort();
  if (baseKeys.length !== headKeys.length) return true;
  for (let i = 0; i < baseKeys.length; i++) {
    const bk = baseKeys[i]!, hk = headKeys[i]!;
    if (bk !== hk) return true;
    if (baseScripts[bk] !== headScripts[hk]) return true;
  }
  return false;
}

/**
 * v1.3.2 P2: allowlist matching on argv TOKENS, not string prefixes.
 * For entries ending " *", the entry's tokens must equal the leading argv
 * tokens exactly; the wildcard covers only the remaining args. So with
 * allowlist "node *", `nodemon x` and `node_evil x` are denied. Non-wildcard
 * entries must equal the whole argv. Returns the matched entry or null.
 */
export function commandAllowed(argv: string[], allowed: string[]): string | null {
  const argvLine = argv.join(' ');
  for (const a of allowed) {
    if (a.endsWith(' *')) {
      const entryTokens = a.slice(0, -2).trim().split(/\s+/).filter(Boolean);
      if (entryTokens.length === 0) continue;
      if (argv.length >= entryTokens.length && entryTokens.every((t, i) => argv[i] === t)) {
        return a;
      }
    } else if (a === argvLine) {
      return a;
    }
  }
  return null;
}

/**
 * Worker-controlled command checks must never execute directly on the host.
 * There is deliberately no policy/configuration override for this invariant.
 */
export function commandSandboxRequirement(sandbox: 'none' | 'docker'): string | null {
  if (sandbox === 'docker') return null;
  return 'command checks require execution.sandbox: docker; host execution is prohibited.';
}

async function runCmd(ctx: CheckContext, check: Extract<Check, { type: 'cmd' }>): Promise<CheckResult> {
  // v1.3.2 P2: argv first — string form splits on whitespace, array form is
  // already tokens. All allowlist matching happens on tokens.
  const argv: string[] = Array.isArray(check.run) ? [...check.run] : check.run.split(/\s+/).filter(Boolean);
  const runLabel = Array.isArray(check.run) ? JSON.stringify(check.run) : check.run;

  // Fail closed before any worker-controlled process starts.
  const sandboxError = commandSandboxRequirement(ctx.policy.execution.sandbox);
  if (sandboxError) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail', reason: sandboxError,
    };
  }

  // Verify command is allowlisted
  const allowEntry = commandAllowed(argv, ctx.policy.allowed_commands);
  if (!allowEntry) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail',
      reason: `command not on allowlist: ${runLabel}. Add to .baton/policy.yml allowed_commands.`,
    };
  }
  // For " *" suffix on the string form, verify remaining args have no
  // forbidden chars (defense in depth; the schema already rejects them at the
  // task level). Array-form tokens are inert under shell: false.
  if (allowEntry.endsWith(' *') && !Array.isArray(check.run)) {
    const suffix = check.run.slice(allowEntry.length - 2);
    if (/[;&|<>`$()\n]/.test(suffix)) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail', reason: `command arguments contain forbidden characters`,
      };
    }
  }
  let execArgv = argv;
  let dockerContainerName: string | undefined;
  // Docker checks use the hardened container profile; only the isolated worktree is host-mounted.
  // Fail closed when the image is missing (fail loudly beats silent local run).
  if (ctx.policy.execution.sandbox === 'docker') {
    const image = ctx.policy.execution.docker_image;
    if (!image) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail',
        reason: 'execution.sandbox is docker but execution.docker_image is empty. Set docker_image in .baton/policy.yml.',
      };
    }
    dockerContainerName = `torchpass-${randomUUID()}`;
    execArgv = dockerWrap(argv, ctx.worktreePath, image, dockerContainerName);
  }
  // Run in worktree. If Docker's client exits or times out, explicitly remove
  // the named container through the trusted host daemon before this check settles.
  const result = await run(execArgv, {
    cwd: ctx.worktreePath,
    timeoutMs: ctx.policy.execution.timeout_seconds * 1000,
    envPassthrough: ctx.policy.env_passthrough,
    afterExit: dockerContainerName ? () => removeDockerContainer(dockerContainerName!, ctx.repoRoot) : undefined,
  });

  // v1.2 §6.7: persist output to .baton/runs/<run>/<check>.log
  const logDir = path.join(ctx.repoRoot, '.baton', 'runs', ctx.runId);
  await mkdir(logDir, { recursive: true });
  const logPath = path.join(logDir, `${check.id}.log`);
  const logContent = `=== CMD: ${runLabel} ===\n=== EXIT: ${result.code} ===\n=== TIMEOUT: ${result.timedOut} ===\n=== DURATION: ${result.durationMs}ms ===\n=== CLEANUP ERROR: ${result.cleanupError ?? 'none'} ===\n\n--- STDOUT ---\n${result.stdout}\n--- STDERR ---\n${result.stderr}\n`;
  await writeFile(logPath, logContent, 'utf8');
  const logSha = sha256Sync(logContent);
  const logMeta = { path: `.baton/runs/${ctx.runId}/${check.id}.log`, sha256: logSha };

  if (result.cleanupError) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail',
      reason: `Docker container cleanup failed; the worker may still be running: ${result.cleanupError}`,
      log: logMeta,
    };
  }
  if (result.timedOut) {
    // v1.2 §6.7: timeout says "timed out after Ns", not "exit null"
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail',
      reason: `timed out after ${result.timeoutSeconds}s. Last 20 lines:\n${lastNLines(result.stderr || result.stdout, 20)}`,
      log: logMeta,
    };
  }
  if (result.code !== 0) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail',
      reason: `exit ${result.code}. Last 20 lines:\n${lastNLines(result.stderr || result.stdout, 20)}`,
      log: logMeta,
    };
  }
  return {
    id: check.id, type: check.type, description: check.description,
    result: 'pass',
    anchor: check.watch ? { commit: ctx.headCommit, watch: check.watch } : undefined,
    log: logMeta,
  };
}

async function runGrep(ctx: CheckContext, check: Extract<Check, { type: 'grep' }>): Promise<CheckResult> {
  try {
    const filePath = path.join(ctx.worktreePath, check.file);
    const content = await readFile(filePath, 'utf8').catch(() => null);
    if (content === null) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail', reason: `file not found: ${check.file}`,
      };
    }
    if (content.length > 1_000_000) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail', reason: `file exceeds 1MB: ${check.file}`,
      };
    }
    const regex = new RegExp(check.pattern);
    const matches = regex.test(content);
    const mode = check.mode ?? 'must_match';
    const pass = mode === 'must_match' ? matches : !matches;
    return {
      id: check.id, type: check.type, description: check.description,
      result: pass ? 'pass' : 'fail',
      reason: pass ? undefined : `${mode} failed for pattern /${check.pattern}/ in ${check.file}`,
      anchor: check.watch ? { commit: ctx.headCommit, watch: check.watch } : undefined,
    };
  } catch (err) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail', reason: `grep error: ${(err as Error).message}`,
    };
  }
}

async function runFileExists(ctx: CheckContext, check: Extract<Check, { type: 'file_exists' }>): Promise<CheckResult> {
  try {
    const filePath = path.join(ctx.worktreePath, check.path);
    const exists = check.exists ?? true;
    let fileExists = false;
    try {
      await readFile(filePath);
      fileExists = true;
    } catch { /* not found */ }
    const pass = exists === fileExists;
    return {
      id: check.id, type: check.type, description: check.description,
      result: pass ? 'pass' : 'fail',
      reason: pass ? undefined : `expected ${check.path} to ${exists ? 'exist' : 'not exist'}`,
      anchor: check.watch ? { commit: ctx.headCommit, watch: check.watch } : undefined,
    };
  } catch (err) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail', reason: `file_exists error: ${(err as Error).message}`,
    };
  }
}

async function runContract(ctx: CheckContext, check: Extract<Check, { type: 'contract' }>): Promise<CheckResult> {
  try {
    const filePath = path.join(ctx.worktreePath, check.file);
    const content = await readFile(filePath, 'utf8').catch(() => null);
    if (content === null) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail', reason: `contract file not found: ${check.file}`,
      };
    }
    // Parse as JSON or YAML by extension
    const ext = path.extname(check.file).toLowerCase();
    try {
      if (ext === '.json') JSON.parse(content);
      else if (ext === '.yaml' || ext === '.yml') {
        // Lazy load yaml — keeps pure-core testable
        const yaml = await import('yaml');
        yaml.parse(content);
      }
    } catch (err) {
      return {
        id: check.id, type: check.type, description: check.description,
        result: 'fail', reason: `parse failed: ${(err as Error).message}`,
      };
    }
    // expect: changed | unchanged | either
    if (check.expect && check.expect !== 'either') {
      const changedFiles = await diffNameOnly(ctx.repoRoot, ctx.baseCommit, ctx.headCommit);
      const isChanged = changedFiles.includes(check.file);
      if (check.expect === 'changed' && !isChanged) {
        return {
          id: check.id, type: check.type, description: check.description,
          result: 'fail', reason: `expected ${check.file} to be changed but it wasn't`,
        };
      }
      if (check.expect === 'unchanged' && isChanged) {
        return {
          id: check.id, type: check.type, description: check.description,
          result: 'fail', reason: `expected ${check.file} to be unchanged but it was modified`,
        };
      }
    }
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'pass',
      anchor: check.watch ? { commit: ctx.headCommit, watch: check.watch } : undefined,
    };
  } catch (err) {
    return {
      id: check.id, type: check.type, description: check.description,
      result: 'fail', reason: `contract error: ${(err as Error).message}`,
    };
  }
}

async function runNoSecrets(ctx: CheckContext): Promise<CheckResult> {
  try {
    // v1.3.2: an ADDED credential file fails regardless of content. A committed
    // .env is a leak waiting to happen even when the current placeholders look
    // innocent, and content scanners can never prove future values are safe.
    const nameStatus = await diffNameStatus(ctx.repoRoot, ctx.baseCommit, ctx.headCommit);
    const envFiles = nameStatus.filter(c =>
      (c.status === 'A' || c.status === 'R') && isMatch(path.posix.basename(c.path), '.env*'),
    );
    if (envFiles.length > 0) {
      const listed = envFiles.slice(0, 5).map(c => c.path).join(', ')
        + (envFiles.length > 5 ? ', ...' : '');
      return {
        id: 'no_secrets', type: 'no_secrets',
        result: 'fail',
        reason: `${envFiles.length} credential file(s) added: ${listed}. Environment files must never be committed — use .env.example-style templates outside the diff or a secret manager.`,
      };
    }
    // Get added lines only (git diff -U0 base..head)
    const { git } = await import('../io/git.js');
    const r = await git(['diff', '-U0', ctx.baseCommit, ctx.headCommit], { cwd: ctx.repoRoot });
    if (r.exitCode !== 0) {
      return {
        id: 'no_secrets', type: 'no_secrets',
        result: 'fail', reason: `git diff failed: ${r.stderr}`,
      };
    }
    // Extract added lines (starting with +, but not +++ )
    const addedLines = r.stdout.split('\n')
      .filter(l => l.startsWith('+') && !l.startsWith('+++'))
      .map(l => l.slice(1))
      .join('\n');
    const findings = scan(addedLines, ctx.policy.extra_secret_patterns);
    if (findings.length > 0) {
      const masked = findings.slice(0, 5).map(f => `${f.name}@${f.line}:${f.masked}`).join(', ');
      return {
        id: 'no_secrets', type: 'no_secrets',
        result: 'fail',
        reason: `${findings.length} secret(s) found: ${masked}${findings.length > 5 ? '...' : ''}`,
      };
    }
    return { id: 'no_secrets', type: 'no_secrets', result: 'pass' };
  } catch (err) {
    return {
      id: 'no_secrets', type: 'no_secrets',
      result: 'fail', reason: `no_secrets error: ${(err as Error).message}`,
    };
  }
}

async function runReportMatches(ctx: CheckContext): Promise<CheckResult> {
  // P0-7: missing report = fail (not skip)
  if (!ctx.report) {
    return {
      id: 'report_matches', type: 'report_matches',
      result: 'fail',
      reason: 'no report at project-memory/reports/R-*.md on branch ' + ctx.headCommit.slice(0, 12) + ' — claims not recorded, questions not surfaced',
    };
  }
  // Verify head_commit matches verified head OR is an ancestor (report commit may be the latest,
  // with head_commit pointing to the worker-output commit before the report was added)
  const { git } = await import('../io/git.js');
  let headOk = ctx.report.head_commit === ctx.headCommit
    || ctx.headCommit.startsWith(ctx.report.head_commit);
  if (!headOk) {
    // Check ancestry: is report.head_commit an ancestor of ctx.headCommit?
    try {
      const r = await git(['merge-base', '--is-ancestor', ctx.report.head_commit, ctx.headCommit], { cwd: ctx.repoRoot });
      headOk = r.exitCode === 0;
    } catch {
      // fall through
    }
  }
  if (!headOk) {
    return {
      id: 'report_matches', type: 'report_matches',
      result: 'fail',
      reason: `head_commit in report (${ctx.report.head_commit.slice(0, 12)}) is not the verified head (${ctx.headCommit.slice(0, 12)}) or an ancestor`,
    };
  }
  // Empty claims = pass
  // Compare changed_files to diff path set
  try {
    const diffFiles = await diffNameOnly(ctx.repoRoot, ctx.baseCommit, ctx.headCommit);
    // Exclude report file from diff comparison
    const relevantDiff = diffFiles.filter(f => !f.match(/^project-memory\/reports\/R-\d+\.md$/));
    const reportSet = new Set(ctx.report.changed_files);
    const diffSet = new Set(relevantDiff);
    const missing = relevantDiff.filter(f => !reportSet.has(f));
    const extra = ctx.report.changed_files.filter(f => !diffSet.has(f));
    if (missing.length > 0 || extra.length > 0) {
      const parts: string[] = [];
      if (missing.length > 0) parts.push(`missing ${missing.length} in report (${missing.slice(0, 3).join(', ')})`);
      if (extra.length > 0) parts.push(`extra ${extra.length} in report (${extra.slice(0, 3).join(', ')})`);
      return {
        id: 'report_matches', type: 'report_matches',
        result: 'fail', reason: parts.join('; '),
      };
    }
    return { id: 'report_matches', type: 'report_matches', result: 'pass' };
  } catch (err) {
    return {
      id: 'report_matches', type: 'report_matches',
      result: 'fail', reason: `report_matches error: ${(err as Error).message}`,
    };
  }
}

/**
 * v1.3.1: enforce protected paths (the files the worker is judged by).
 *
 * If the worker modified a protected file (policy.protected_paths) and the task
 * does not set allow_protected, the merge-base versions are restored into the
 * worktree BEFORE any check runs — so cmd/grep/file_exists/contract checks are
 * always judged by the locked tests, never the worker's edits — and a failing
 * `protected_paths` row is returned for the verdict table.
 *
 * With allow_protected=true the worker's versions are used (the task is
 * legitimately about updating tests), surfaced as a passing row with a note.
 *
 * Returns { row: null } when the worker did not touch any protected path.
 */
export async function enforceProtectedPaths(
  ctx: CheckContext,
  allowProtected: boolean,
): Promise<{ row: CheckResult | null; restored: string[] }> {
  const globs = ctx.policy.protected_paths ?? [];
  if (globs.length === 0) return { row: null, restored: [] };
  const changed = await diffNameOnly(ctx.repoRoot, ctx.baseCommit, ctx.headCommit);
  let hits = changed.filter(p => globs.some(g => isMatch(p, g)));

  // v1.3.2 P2: package.json special case — only changes to the `scripts`
  // block count as protected, so dependency edits stay allowed. Compare the
  // base (merge-base) and head versions; drop the hit when scripts match.
  const pkgHits = hits.filter(p => path.posix.basename(p) === 'package.json');
  if (pkgHits.length > 0) {
    const stillChanged: string[] = [];
    for (const p of pkgHits) {
      let scriptsChanged = true;  // fail closed
      try {
        const baseText = await readFileAtRef(ctx.repoRoot, ctx.baseCommit, p);
        const headText = await readFileAtRef(ctx.repoRoot, ctx.headCommit, p);
        scriptsChanged = packageJsonScriptsChanged(baseText, headText);
      } catch {
        // missing at either ref (added or deleted) → fail closed
      }
      if (scriptsChanged) stillChanged.push(p);
    }
    hits = hits.filter(p => !(pkgHits.includes(p)) || stillChanged.includes(p));
  }

  if (hits.length === 0) return { row: null, restored: [] };

  const listed = hits.slice(0, 5).join(', ') + (hits.length > 5 ? ', ...' : '');

  if (allowProtected) {
    return {
      row: {
        id: 'protected_paths', type: 'protected_paths',
        result: 'pass',
        reason: `worker modified protected files with explicit allow_protected — judged by worker versions: ${listed}`,
      },
      restored: [],
    };
  }

  // Restore merge-base versions into the worktree so checks run against the
  // locked tests. Files added by the worker (absent at the merge-base) are
  // removed from the worktree.
  const restored: string[] = [];
  for (const p of hits) {
    const abs = path.join(ctx.worktreePath, p);
    try {
      const baseContent = await readFileAtRef(ctx.repoRoot, ctx.baseCommit, p);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, baseContent, 'utf8');
    } catch {
      // Not present at merge-base — the worker added this file. Remove it so
      // checks see the base state.
      await rm(abs, { force: true }).catch(() => {});
    }
    restored.push(p);
  }

  return {
    row: {
      id: 'protected_paths', type: 'protected_paths',
      result: 'fail',
      reason: `worker modified protected files (${listed}); checks ran against the locked merge-base versions. If the task legitimately changes tests, create it with --allow-protected.`,
    },
    restored,
  };
}

/**
 * Run all checks for a task. Returns results in declaration order,
 * with implicit report_matches appended at the end.
 */
export async function runAllChecks(ctx: CheckContext, checks: Check[]): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    const checkId = check.id;
    const checkType = check.type;
    const checkDescription: string | undefined = 'description' in check ? check.description : undefined;
    let result: CheckResult;
    switch (check.type) {
      case 'diff_scope':   result = await runDiffScope(ctx, check); break;
      case 'cmd':          result = await runCmd(ctx, check); break;
      case 'grep':         result = await runGrep(ctx, check); break;
      case 'file_exists':  result = await runFileExists(ctx, check); break;
      case 'contract':     result = await runContract(ctx, check); break;
      case 'no_secrets':   result = await runNoSecrets(ctx); break;
      default:
        // Exhaustiveness check — should never reach here
        result = {
          id: checkId, type: checkType, description: checkDescription,
          result: 'fail', reason: `unknown check type: ${checkType}`,
        };
    }
    results.push(result);
  }
  // Implicit report_matches
  results.push(await runReportMatches(ctx));
  return results;
}
