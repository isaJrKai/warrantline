import { z } from 'zod';

/**
 * These contracts validate shape at the UI boundary. They do not authorize
 * execution. A trusted execution service MUST repeat all validation and
 * authorization against authenticated identity and authoritative state.
 */

export const operationKindSchema = z.enum([
  'repository.inspect',
  'checks.run',
  'changes.propose',
  'changes.apply',
  'pull_request.create',
  'pull_request.merge',
  'deployment.start',
]);
export type OperationKind = z.infer<typeof operationKindSchema>;

export const requestIntentSchema = z.enum(['inspect', 'propose_change']);
export type RequestIntent = z.infer<typeof requestIntentSchema>;

export const workRequestDraftSchema = z.object({
  summary: z.string().trim().min(12).max(2000),
  intent: requestIntentSchema,
}).strict();
export type WorkRequestDraft = z.infer<typeof workRequestDraftSchema>;

const repositoryIdSchema = z.string().regex(/^[0-9]{1,20}$/);
const branchSchema = z.string().trim().min(1).max(255);
const digestSchema = z.string().regex(/^[a-fA-F0-9]{64}$/);
const timestampSchema = z.string().datetime();

export const repositorySelectionSchema = z.object({
  provider: z.literal('github'),
  repositoryId: repositoryIdSchema,
  fullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).max(200),
  defaultBranch: branchSchema,
}).strict();
export type RepositorySelection = z.infer<typeof repositorySelectionSchema>;

export const operationApprovalSchema = z.object({
  approvalId: z.string().uuid(),
  principalId: z.string().trim().min(1).max(128),
  repositoryId: repositoryIdSchema,
  branch: branchSchema,
  operation: operationKindSchema,
  planDigest: digestSchema,
  approvedAt: timestampSchema,
  expiresAt: timestampSchema,
}).strict();
export type OperationApproval = z.infer<typeof operationApprovalSchema>;

export const executionEnvelopeSchema = z.object({
  requestId: z.string().uuid(),
  repositoryId: repositoryIdSchema,
  branch: branchSchema,
  operation: operationKindSchema,
  planDigest: digestSchema,
  approval: operationApprovalSchema,
}).strict();
export type ExecutionEnvelope = z.infer<typeof executionEnvelopeSchema>;

export type AuthorizationResult =
  | { allowed: true; envelope: ExecutionEnvelope }
  | { allowed: false; reason: string };

/**
 * Defence-in-depth only. authenticatedPrincipalId must come from a trusted
 * host session, never from the request or worker. The execution service must
 * independently validate identity, approval state, repository access and
 * current policy before performing any operation.
 */
export function validateExecutionEnvelope(
  input: unknown,
  authenticatedPrincipalId: string,
  now: Date = new Date(),
): AuthorizationResult {
  const parsed = executionEnvelopeSchema.safeParse(input);

  if (!parsed.success) {
    return {
      allowed: false,
      reason: 'The operation request is malformed or contains unsupported fields.',
    };
  }

  if (!authenticatedPrincipalId || authenticatedPrincipalId.trim().length === 0) {
    return { allowed: false, reason: 'No authenticated principal is available.' };
  }

  const envelope = parsed.data;
  const approval = envelope.approval;

  if (approval.principalId !== authenticatedPrincipalId) {
    return { allowed: false, reason: 'The approval belongs to a different principal.' };
  }

  if (
    approval.repositoryId !== envelope.repositoryId ||
    approval.branch !== envelope.branch ||
    approval.operation !== envelope.operation ||
    approval.planDigest !== envelope.planDigest
  ) {
    return {
      allowed: false,
      reason: 'The approval does not match this exact operation, repository, branch and plan.',
    };
  }

  const approvedAt = Date.parse(approval.approvedAt);
  const expiresAt = Date.parse(approval.expiresAt);
  const nowMs = now.getTime();

  if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt)) {
    return { allowed: false, reason: 'The approval timestamps are invalid.' };
  }
  if (approvedAt > nowMs) {
    return { allowed: false, reason: 'The approval is dated in the future.' };
  }
  if (expiresAt <= nowMs || expiresAt <= approvedAt) {
    return { allowed: false, reason: 'The approval has expired or has an invalid lifetime.' };
  }

  return { allowed: true, envelope };
}
