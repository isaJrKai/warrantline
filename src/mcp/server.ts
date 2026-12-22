// wrrntline mcp — Stage 5 (Reach): Model Context Protocol server.
// Spec §5/§15: the MCP server consumes the same ledger, schemas, and CLI core.
// Transport: stdio, newline-delimited JSON-RPC 2.0 (per MCP spec). No SDK dependency.
//
// The MCP surface is inspection-only. Packet issuance and lease mutations remain
// available through the trusted local CLI, not model-facing MCP. Verify is absent
// because it executes untrusted worker code and must stay with a trusted operator.
// Every response is text content; errors are reported as isError text, never thrown.
import * as readline from 'node:readline';
import { Transform } from 'node:stream';
import { identifyMcpClient, recordMcpClientDenied, recordMcpClientSeen, withMcpClientAdmission, type McpClientIdentity } from '../commands/connections.js';
import { taskList, taskShow } from '../commands/task.js';
import { status, formatStatusOutput } from '../commands/status.js';
import { stale, formatStaleTable } from '../commands/stale.js';
import { conflicts, formatConflictsTable } from '../commands/conflicts.js';
import { doctor, formatDoctorOutput } from '../commands/doctor.js';
import { search, searchFiles } from '../commands/search.js';
import { next } from '../commands/next.js';
import { done } from '../commands/done.js';
import { workers } from '../commands/workers.js';
import { leaseList } from '../commands/lease.js';
import { computeGrowth, formatGrowthText } from '../commands/growth.js';
import { gate } from '../commands/gate.js';
import { getCognitionSnapshot, formatCognitionSnapshot } from '../cognition/facade.js';
import { readCognitiveEvents } from '../cognition/store.js';
import { recallMemories } from '../memory/episodic.js';
import type { CognitiveMemoryType } from '../cognition/schema.js';
import { WARRANTLINE_VERSION } from '../version.js';

const SERVER_VERSION = WARRANTLINE_VERSION;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

const MAX_PENDING_MCP_REQUESTS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  if (!isRecord(value) || value.jsonrpc !== '2.0') return false;
  if (typeof value.method !== 'string' || value.method.length < 1 || value.method.length > 128) return false;
  if (Object.prototype.hasOwnProperty.call(value, 'id')) {
    const id = value.id;
    if (typeof id === 'string') {
      if (id.length > 128) return false;
    } else if (typeof id !== 'number' || !Number.isFinite(id)) {
      return false;
    }
  }
  if (Object.prototype.hasOwnProperty.call(value, 'params') && !isRecord(value.params)) return false;
  return true;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, repoRoot: string) => Promise<string>;
}

const TOOLS: ToolDef[] = [
  {
    name: 'list_tasks',
    description: 'List Warrantline tasks with their derived status. Optional filter by status (draft, ready, assigned, in_review, needs_work, blocked, done, rejected).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'filter by task status' },
      },
    },
    handler: async (args, repoRoot) => {
      const tasks = await taskList(repoRoot, args.status as string | undefined);
      if (tasks.length === 0) return 'No tasks found.';
      return tasks.map(t => `${t.id}  ${t.status.padEnd(12)}  ${t.title}`).join('\n');
    },
  },
  {
    name: 'get_task',
    description: 'Read the full Markdown source of a task file (front matter + body) by ID, e.g. T-0001.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'task ID, e.g. T-0001' },
      },
      required: ['task_id'],
    },
    handler: async (args, repoRoot) => taskShow(repoRoot, String(args.task_id)),
  },
  {
    name: 'status',
    description: 'Project status summary: task counts by status, stale claims, items needing attention, base commit.',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      // MCP inspection must not refresh or rewrite operator-owned project state.
      const result = await status(repoRoot, { writeState: false });
      return formatStatusOutput(result, true);
    },
  },
  {
    name: 'stale',
    description: 'Report verified claims whose anchor files changed since verification (dry-run: writes nothing to the ledger).',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      const result = await stale(repoRoot, { dryRun: true });
      return formatStaleTable(result);
    },
  },
  {
    name: 'conflicts',
    description: 'List decision and claim conflicts (overlapping areas/touches, superseded decisions).',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      const result = await conflicts(repoRoot, {});
      return formatConflictsTable(result);
    },
  },
  {
    name: 'doctor',
    description: 'Structural integrity report: unparseable files, duplicate IDs, ledger problems, hash mismatches, orphan reports, stale worktrees.',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      const result = await doctor(repoRoot);
      return formatDoctorOutput(result);
    },
  },
  {
    name: 'search_events',
    description: 'Search the ledger event log. Filters: task ID, event type; pagination via last/limit/offset. Returns JSON lines.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'filter by task ID' },
        type: { type: 'string', description: 'filter by event type' },
        last: { type: 'number', description: 'only the most recent N matches' },
        limit: { type: 'number', description: 'page size' },
        offset: { type: 'number', description: 'page offset' },
      },
    },
    handler: async (args, repoRoot) => {
      const { matches, total } = await search(repoRoot, {
        task: args.task as string | undefined,
        type: args.type as string | undefined,
        last: typeof args.last === 'number' ? args.last : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        offset: typeof args.offset === 'number' ? args.offset : undefined,
      });
      const body = matches.map(e => JSON.stringify(e)).join('\n');
      return `total: ${total}\n${body}`;
    },
  },
  {
    name: 'search_files',
    description: 'BM25 keyword retrieval over repo files (never_include + secret-scan respected). Returns ranked paths with scores and one-line snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'free-text query' },
        top: { type: 'number', description: 'max hits (default 8)' },
      },
      required: ['query'],
    },
    handler: async (args, repoRoot) => {
      const { hits } = await searchFiles(repoRoot, String(args.query), {
        top: typeof args.top === 'number' ? args.top : undefined,
      });
      if (hits.length === 0) return 'No files match the query.';
      return hits.map(h => `${h.score.toFixed(3)}  ${h.path}\n          ${h.snippet}`).join('\n');
    },
  },
  {
    name: 'next_task',
    description: 'Deterministic scheduler: the next eligible task (dependencies done, touches do not overlap any in-flight task). Returns pick + queue + blockers.',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      const r = await next(repoRoot);
      if (!r.pick) {
        const reasons = [
          r.inFlight.length > 0 ? `in flight: ${r.inFlight.map(f => f.id).join(', ')}` : '',
          r.blockedByDeps.length > 0 ? `waiting on deps: ${r.blockedByDeps.map(b => `${b.id}(needs ${b.unmet.join(',')})`).join(', ')}` : '',
          r.blockedByConflict.length > 0 ? `area conflicts: ${r.blockedByConflict.map(b => b.id).join(', ')}` : '',
        ].filter(Boolean).join('; ');
        return reasons ? `No eligible task right now. ${reasons}` : 'No eligible task right now. No tasks are ready — run: wrrntline task ready <T-id>';
      }
      return `NEXT: ${r.pick.id}  ${r.pick.title}\ntouches: ${r.pick.touches.join(', ')}\n\nIssue packet: wrrntline packet ${r.pick.id}`;
    },
  },
  {
    name: 'project_done',
    description: 'Definition of Done check: reports whether all tasks are accepted, doctor is clean, and no claim conflicts remain. Read-only.',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      const r = await done(repoRoot);
      if (r.done) return 'WARRANTLINE: DONE. All gates passed.';
      const failed = r.gates.filter(g => !g.pass);
      return 'WARRANTLINE: NOT DONE.\n' + failed.map(g => `FAIL ${g.id} ${g.label}: ${g.detail}`).join('\n');
    },
  },
  {
    name: 'list_workers',
    description: 'Worker reputation table derived from report front matter (worker:) joined with ledger outcomes (accepted/rejected/verify failures).',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, repoRoot) => {
      const { workers: list } = await workers(repoRoot);
      if (list.length === 0) return 'No worker reputation yet (no reports with worker: front matter).';
      return list.map(w => `${w.worker}: score ${w.score} (accepted ${w.accepted}, rejected ${w.rejected}, failed_tasks ${w.verifyFailedTasks}, failed_runs ${w.verifyFailedRuns})`).join('\n');
    },
  },
  {
    name: 'lease_list',
    description: 'List active (unexpired, unreleased) area leases. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, repoRoot) => {
      const leases = await leaseList(repoRoot);
      if (leases.length === 0) return 'No active leases.';
      return JSON.stringify(leases, null, 2);
    },
  },
  {
    name: 'gate',
    description: 'CI health gate (read-only): doctor + stale dry-run + unacknowledged conflicts + task flow. Returns pass/fail per check.',
    inputSchema: {
      type: 'object',
      properties: {
        strict_done: { type: 'boolean', description: 'also require all wrrntline done gates to pass' },
      },
      additionalProperties: false,
    },
    handler: async (args, repoRoot) => {
      const result = await gate(repoRoot, { strictDone: args.strict_done === true });
      return result.checks.map(c => `${c.pass ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`).join('\n') + (result.pass ? '\nGATE: PASS' : '\nGATE: FAIL');
    },
  },
  {
    name: 'growth_summary',
    description: 'Verified-work growth metrics derived from the ledger: task outcomes, first-pass rate, rework depth (failed verify runs), weekly cadence, and lease-attributed worker stats. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, repoRoot) => {
      const g = await computeGrowth(repoRoot);
      return formatGrowthText(g);
    },
  },
  {
    name: 'cognition_status',
    description: 'Verify and summarize Warrantline cognitive event and memory integrity. This is a read-only view; it does not invoke a model or change memory.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, repoRoot) => {
      const snapshot = await getCognitionSnapshot(repoRoot);
      return formatCognitionSnapshot(snapshot);
    },
  },
  {
    name: 'cognition_history',
    description: 'Inspect recent structured cognitive event summaries and evidence references. Hidden model reasoning and raw memory details are not exposed.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', maxLength: 128 },
        agent_id: { type: 'string', maxLength: 128 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    handler: async (args, repoRoot) => {
      if (args.session_id !== undefined && typeof args.session_id !== 'string') {
        throw new Error('session_id must be a string');
      }
      if (args.agent_id !== undefined && typeof args.agent_id !== 'string') {
        throw new Error('agent_id must be a string');
      }
      const limit = args.limit === undefined ? 20 : args.limit;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new Error('limit must be an integer between 1 and 200');
      }
      const events = (await readCognitiveEvents(repoRoot))
        .filter(event => args.session_id === undefined || event.session_id === args.session_id)
        .filter(event => args.agent_id === undefined || event.agent_id === args.agent_id)
        .slice(-limit);
      if (events.length === 0) return 'No cognitive events found.';
      return events.map(event => [
        event.sequence + '  ' + event.occurred_at + '  ' + event.kind,
        'agent: ' + event.agent_id + '  session: ' + event.session_id,
        event.summary,
        event.source_ledger_event_id ? 'source ledger event: ' + event.source_ledger_event_id : '',
        event.evidence_refs.length > 0 ? 'evidence: ' + event.evidence_refs.join(', ') : '',
        'event hash: ' + event.hash,
      ].filter(Boolean).join('\n')).join('\n\n');
    },
  },
  {
    name: 'cognition_recall',
    description: 'Retrieve active cognitive memories using deterministic lexical matching. Returns concise summaries and evidence references only.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 2000 },
        agent_id: { type: 'string', maxLength: 128 },
        memory_type: { type: 'string', enum: ['episodic', 'semantic', 'procedural'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    handler: async (args, repoRoot) => {
      if (typeof args.query !== 'string') throw new Error('query must be a string');
      if (args.agent_id !== undefined && typeof args.agent_id !== 'string') {
        throw new Error('agent_id must be a string');
      }
      if (args.memory_type !== undefined && typeof args.memory_type !== 'string') {
        throw new Error('memory_type must be a string');
      }
      const limit = args.limit === undefined ? 8 : args.limit;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new Error('limit must be an integer between 1 and 50');
      }
      const matches = await recallMemories(repoRoot, args.query, {
        agentId: args.agent_id as string | undefined,
        type: args.memory_type as CognitiveMemoryType | undefined,
        limit,
      });
      if (matches.length === 0) return 'No active cognitive memories matched the query.';
      return matches.map(match => [
        '[' + match.memory.memoryId + '] ' + match.memory.type + ' score=' + match.score,
        match.memory.summary,
        match.memory.evidenceRefs.length > 0 ? 'evidence: ' + match.memory.evidenceRefs.join(', ') : '',
      ].filter(Boolean).join('\n')).join('\n\n');
    },
  },
];

 // Read-only is an explicit allowlist: any newly added tool is non-read-only
// until reviewed and deliberately classified here.
const READ_ONLY_TOOLS = new Set([
  'list_tasks', 'get_task', 'status', 'stale', 'conflicts', 'doctor',
  'search_events', 'search_files', 'next_task', 'project_done', 'list_workers',
  'lease_list', 'gate', 'growth_summary', 'cognition_status', 'cognition_history', 'cognition_recall',
]);

function toolListResult() {
  return {
    tools: TOOLS.filter(t => READ_ONLY_TOOLS.has(t.name)).map(t => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: { readOnlyHint: true },
    })),
  };
}

function validateToolArguments(tool: ToolDef, raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('tool arguments must be a JSON object');
  }
  const args = raw as Record<string, unknown>;
  const schema = tool.inputSchema;
  if (schema.type !== 'object') throw new Error(`invalid server schema for ${tool.name}: expected object`);
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const required = Array.isArray(schema.required) ? schema.required.filter((v): v is string => typeof v === 'string') : [];

  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) throw new Error(`missing required argument: ${key}`);
  }
  for (const key of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(properties, key) && schema.additionalProperties !== true) {
      throw new Error(`unknown argument: ${key}`);
    }
  }

  for (const [key, value] of Object.entries(args)) {
    const rawProperty = properties[key];
    if (!rawProperty || typeof rawProperty !== 'object' || Array.isArray(rawProperty)) {
      if (schema.additionalProperties === true) continue;
      throw new Error(`invalid argument schema for: ${key}`);
    }
    const property = rawProperty as Record<string, unknown>;
    const expectedType = property.type;
    if (expectedType === 'string' && typeof value !== 'string') throw new Error(`${key} must be a string`);
    if (expectedType === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(`${key} must be a finite number`);
    if (expectedType === 'integer' && (typeof value !== 'number' || !Number.isSafeInteger(value))) throw new Error(`${key} must be a safe integer`);
    if (expectedType === 'boolean' && typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
    if (expectedType === 'string' && typeof value === 'string') {
      if (typeof property.minLength === 'number' && value.length < property.minLength) throw new Error(`${key} is too short`);
      if (typeof property.maxLength === 'number' && value.length > property.maxLength) throw new Error(`${key} is too long`);
      if (typeof property.pattern === 'string' && !new RegExp(property.pattern).test(value)) throw new Error(`${key} has an invalid format`);
    }
    if ((expectedType === 'number' || expectedType === 'integer') && typeof value === 'number') {
      if (typeof property.minimum === 'number' && value < property.minimum) throw new Error(`${key} is below its minimum`);
      if (typeof property.maximum === 'number' && value > property.maximum) throw new Error(`${key} exceeds its maximum`);
    }
    if (Array.isArray(property.enum) && !property.enum.some(option => option === value)) {
      throw new Error(`${key} is not an allowed value`);
    }
  }
  return args;
}

async function callTool(name: string, args: unknown, repoRoot: string) {
  if (!READ_ONLY_TOOLS.has(name)) {
    return { content: [{ type: 'text', text: `blocked by Warrantline MCP policy: ${name} is not in the fixed read-only allowlist` }], isError: true };
  }
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) {
    return { content: [{ type: 'text', text: `unknown tool: ${name}` }], isError: true };
  }
  try {
    const validatedArgs = validateToolArguments(tool, args);
    const output = await tool.handler(validatedArgs, repoRoot);
    const outputBytes = Buffer.from(output, 'utf8');
    const maxOutputBytes = 255 * 1024;
    const text = outputBytes.length > maxOutputBytes
      ? outputBytes.subarray(0, maxOutputBytes).toString('utf8') + String.fromCharCode(10, 10) + '[Warrantline: response truncated at 255 KiB]'
      : output;
    return { content: [{ type: 'text', text }] };
  } catch (err) {
    const e = err as Error & { exitCode?: number };
    return { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true };
  }
}

const MAX_MCP_RESPONSE_BYTES = 256 * 1024;

function serializeMessage(obj: unknown): string {
  let serialized = JSON.stringify(obj) ?? 'null';
  if (Buffer.byteLength(serialized, 'utf8') + 1 > MAX_MCP_RESPONSE_BYTES) {
    if (isRecord(obj) && isRecord(obj.result) && Array.isArray(obj.result.content)) {
      const firstText = obj.result.content.find(item => isRecord(item) && typeof item.text === 'string');
      if (isRecord(firstText) && typeof firstText.text === 'string') {
        const marker = String.fromCharCode(10, 10) + '[Warrantline: response truncated at 256 KiB]';
        const source = Buffer.from(firstText.text, 'utf8');
        let low = 0;
        let high = source.length;
        let best: string | undefined;
        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          const prefix = source.subarray(0, mid).toString('utf8');
          const candidate = JSON.stringify({
            ...obj,
            result: {
              ...obj.result,
              content: [{ ...firstText, text: prefix + marker }],
            },
          }) ?? 'null';
          if (Buffer.byteLength(candidate, 'utf8') + 1 <= MAX_MCP_RESPONSE_BYTES) {
            best = candidate;
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        if (best !== undefined) serialized = best;
      }
    }
    if (Buffer.byteLength(serialized, 'utf8') + 1 > MAX_MCP_RESPONSE_BYTES) {
      const responseId = isRecord(obj) && (typeof obj.id === 'string' || typeof obj.id === 'number' || obj.id === null)
        ? obj.id
        : null;
      serialized = JSON.stringify({
        jsonrpc: '2.0',
        id: responseId,
        error: { code: -32001, message: 'response exceeded the 256 KiB server limit' },
      }) ?? 'null';
    }
  }
  return serialized;
}


const MAX_MCP_LINE_BYTES = 1024 * 1024;
const OVERSIZED_MCP_LINE = Buffer.concat([Buffer.from('__WRRNTLINE_OVERSIZED_LINE__', 'utf8'), Buffer.from([0x0a])]);

class BoundedMcpInput extends Transform {
  private parts: Buffer[] = [];
  private byteLength = 0;
  private discarding = false;

  private addPiece(piece: Buffer): void {
    if (this.discarding) return;
    if (this.byteLength + piece.length > MAX_MCP_LINE_BYTES) {
      this.parts = [];
      this.byteLength = 0;
      this.discarding = true;
      return;
    }
    this.parts.push(Buffer.from(piece));
    this.byteLength += piece.length;
  }

  private finishLine(): void {
    if (this.discarding) this.push(OVERSIZED_MCP_LINE);
    else if (this.parts.length > 0) this.push(Buffer.concat(this.parts));
    this.parts = [];
    this.byteLength = 0;
    this.discarding = false;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    let offset = 0;
    for (let index = 0; index < chunk.length; index++) {
      if (chunk[index] === 0x0a) {
        this.addPiece(chunk.subarray(offset, index + 1));
        this.finishLine();
        offset = index + 1;
      }
    }
    if (offset < chunk.length) this.addPiece(chunk.subarray(offset));
    callback();
  }

  override _flush(callback: (error?: Error | null) => void): void {
    if (this.discarding) this.push(OVERSIZED_MCP_LINE);
    else if (this.parts.length > 0) this.push(Buffer.concat(this.parts));
    this.parts = [];
    this.byteLength = 0;
    this.discarding = false;
    callback();
  }
}

export async function runMcpServer(repoRoot: string): Promise<void> {
  // The token is injected by the operator-enrolled launcher, never selected by peer clientInfo.
  // Capture it for admission, then remove it from the environment before any
  // read-only tool can spawn a subprocess that might inherit process.env.
  const launcherToken = process.env.WRRNTLINE_MCP_TOKEN;
  delete process.env.WRRNTLINE_MCP_TOKEN;
  const boundedInput = new BoundedMcpInput();
  process.stdin.pipe(boundedInput);
  const rl = readline.createInterface({ input: boundedInput, terminal: false });
  let toolQueue: Promise<void> = Promise.resolve();
  let outputQueue: Promise<void> = Promise.resolve();
  let pending = 0;
  let closed = false;
  let exitScheduled = false;

  const sendMessage = (obj: unknown): Promise<void> => {
    const line = serializeMessage(obj) + String.fromCharCode(10);
    const nextOutput = outputQueue.then(async () => {
      if (!process.stdout.write(line)) {
        rl.pause();
        await new Promise<void>(resolve => process.stdout.once('drain', resolve));
        rl.resume();
      }
    });
    outputQueue = nextOutput.catch(error => {
      process.stderr.write('[Warrantline] MCP stdout write failed: ' + String((error as Error).message) + String.fromCharCode(10));
    });
    return outputQueue;
  };
  let clientIdentity: McpClientIdentity | null = null;
  const denialAuditCooldowns = new Map<string, number>();
  const denialAuditInFlight = new Set<string>();

  const maybeExit = () => {
    if (closed && pending === 0 && !exitScheduled) {
      exitScheduled = true;
      void outputQueue.then(() => process.exit(0));
    }
  };

  const enqueue = (id: number | string | null, work: () => Promise<void>) => {
    if (pending >= MAX_PENDING_MCP_REQUESTS) {
      // Notifications have no response by JSON-RPC convention. Requests receive
      // a retryable overload error rather than extending the promise queue.
      if (id !== null) {
        void sendMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'server busy: pending MCP request limit reached; retry later' },
        });
      }
      return;
    }
    pending++;
    toolQueue = toolQueue
      .then(work)
      .catch(err => sendMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: `internal error: ${(err as Error).message}` },
      }))
      .finally(() => {
        pending--;
        maybeExit();
      });
  };

  const auditDenial = async (method: 'tools/list' | 'tools/call', reason: string, toolName?: string) => {
    if (!clientIdentity) {
      process.stderr.write(`[Warrantline] denied MCP ${method}: no registered client identity\n`);
      return;
    }
    // Throttle repeated denials without suppressing future refreshes. Only a
    // successful cache write starts the cooldown; failed writes remain retryable.
    const key = `${clientIdentity.connectionId}:${method}:${reason}`;
    const now = Date.now();
    for (const [entry, timestamp] of denialAuditCooldowns) {
      if (now - timestamp >= 60_000) denialAuditCooldowns.delete(entry);
    }
    const last = denialAuditCooldowns.get(key);
    if ((last !== undefined && now - last < 30_000) || denialAuditInFlight.has(key)) return;
    denialAuditInFlight.add(key);
    try {
      await recordMcpClientDenied(repoRoot, clientIdentity, method, reason, toolName);
      denialAuditCooldowns.set(key, Date.now());
    } catch (err) {
      denialAuditCooldowns.delete(key);
      process.stderr.write(`[Warrantline] MCP denial audit failed: ${(err as Error).message}\n`);
    } finally {
      denialAuditInFlight.delete(key);
    }
  };

  rl.on('line', line => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      void sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (!isJsonRpcRequest(parsed)) {
      void sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }
    const req = parsed;

    const id = req.id ?? null;
    const isNotification = req.id === undefined || req.id === null;

    switch (req.method) {
      case 'initialize': {
        enqueue(id, async () => {
          const params = req.params ?? {};
          const identity = identifyMcpClient(params.clientInfo, params.protocolVersion);
          if (clientIdentity && clientIdentity.fingerprint !== identity.fingerprint) {
            throw new Error('client identity cannot change after MCP session initialization');
          }
          await recordMcpClientSeen(repoRoot, identity);
          clientIdentity = identity;
          await sendMessage({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: DEFAULT_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'wrrntline', version: SERVER_VERSION },
            },
          });
        });
        return;
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return;
      case 'ping':
        void sendMessage({ jsonrpc: '2.0', id, result: {} });
        return;
      case 'tools/list':
        enqueue(id, async () => {
          const supportedAdmissionPlatform = process.platform === 'linux' || process.platform === 'darwin';
          const guarded = clientIdentity && supportedAdmissionPlatform
            ? await withMcpClientAdmission(repoRoot, clientIdentity, launcherToken, async () => toolListResult())
            : { allowed: false as const, decision: { allowed: false, status: 'BLOCKED' as const, reason: supportedAdmissionPlatform ? 'MCP initialize with clientInfo is required' : 'MCP admission is unavailable on this platform; native operator approval and protected credential storage are not implemented' } };
          if (!guarded.allowed) {
            await auditDenial('tools/list', guarded.decision.reason);
            await sendMessage({
              jsonrpc: '2.0',
              id,
              result: { tools: [], _meta: { wrrntline: { status: guarded.decision.status, reason: guarded.decision.reason } } },
            });
            return;
          }
          await sendMessage({ jsonrpc: '2.0', id, result: guarded.value });
        });
        return;
      case 'tools/call': {
        const params = req.params ?? {};
        const name = typeof params.name === 'string' ? params.name.slice(0, 128) : '';
        const args = Object.prototype.hasOwnProperty.call(params, 'arguments')
          ? params.arguments
          : {};
        enqueue(id, async () => {
          const supportedAdmissionPlatform = process.platform === 'linux' || process.platform === 'darwin';
          const guarded = clientIdentity && supportedAdmissionPlatform
            ? await withMcpClientAdmission(repoRoot, clientIdentity, launcherToken, async () => {
                return callTool(name, args, repoRoot);
              })
            : { allowed: false as const, decision: { allowed: false, status: 'BLOCKED' as const, reason: supportedAdmissionPlatform ? 'MCP initialize with clientInfo is required' : 'MCP admission is unavailable on this platform; native operator approval and protected credential storage are not implemented' } };
          if (!guarded.allowed) {
            await auditDenial('tools/call', guarded.decision.reason, name);
            await sendMessage({
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: `blocked by Warrantline connection admission (${guarded.decision.status}): ${guarded.decision.reason}` }],
                isError: true,
              },
            });
            return;
          }
          if (!READ_ONLY_TOOLS.has(name)) {
            await auditDenial('tools/call', 'tool is not in the fixed read-only allowlist', name);
          }
          await sendMessage({ jsonrpc: '2.0', id, result: guarded.value });
        });
        return;
      }
      default:
        if (!isNotification) {
          void sendMessage({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `method not found: ${req.method}` },
          });
        }
        return;
    }
  });

  rl.on('close', () => {
    closed = true;
    maybeExit();
  });

  await new Promise<void>(() => { /* resolved by rl 'close' */ });
}
