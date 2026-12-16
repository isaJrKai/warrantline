import { z } from 'zod';

export const RUNNER_BRANCHES = ['main'] as const;
export type RunnerBranch = (typeof RUNNER_BRANCHES)[number];

export const runnerBranchSchema = z.enum(RUNNER_BRANCHES);

export const RUNNER_OPERATIONS = [
  {
    id: 'checks.typecheck',
    label: 'TypeScript typecheck',
    description: 'Check TypeScript types without changing tracked project files.',
    commandLabel: 'npm run typecheck',
  },
  {
    id: 'checks.lint',
    label: 'Source lint',
    description: 'Run the repository lint rules and report violations.',
    commandLabel: 'npm run lint',
  },
  {
    id: 'checks.network',
    label: 'Network boundary guard',
    description: 'Check that the core source does not introduce network access.',
    commandLabel: 'npm run guard:network',
  },
  {
    id: 'checks.architecture',
    label: 'Architecture boundary guard',
    description: 'Check the repository import and module boundaries.',
    commandLabel: 'npm run guard:architecture',
  },
  {
    id: 'checks.cycles',
    label: 'Import-cycle guard',
    description: 'Check that source modules do not form dependency cycles.',
    commandLabel: 'npm run guard:cycles',
  },
  {
    id: 'tests.language',
    label: 'Language test suite',
    description: 'Run the focused parser and language tests.',
    commandLabel: 'npx vitest run test/unit/lang',
  },
] as const;

export const runnerOperationSchema = z.enum([
  'checks.typecheck',
  'checks.lint',
  'checks.network',
  'checks.architecture',
  'checks.cycles',
  'tests.language',
]);
export type RunnerOperationId = z.infer<typeof runnerOperationSchema>;

export const runnerRequestSchema = z.object({
  operation: runnerOperationSchema,
  branch: runnerBranchSchema,
}).strict();
export type RunnerRequest = z.infer<typeof runnerRequestSchema>;

export const runnerHealthSchema = z.object({
  available: z.boolean(),
  mode: z.literal('allowlisted-checks'),
}).strict();

export const runnerExecutionResultSchema = z.object({
  operation: runnerOperationSchema,
  branch: runnerBranchSchema,
  exitCode: z.number().int(),
  setupOutput: z.string().max(12000),
  stdout: z.string().max(12000),
  stderr: z.string().max(12000),
  networkDisabled: z.boolean(),
  sandboxDisposed: z.boolean(),
  completedAt: z.string().datetime(),
}).strict();
export type RunnerExecutionResult = z.infer<typeof runnerExecutionResultSchema>;
