import { z } from 'zod';

export const CognitiveTraceKindSchema = z.enum([
  'observation',
  'goal',
  'plan',
  'action',
  'decision',
  'reflection',
]);
export type CognitiveTraceKind = z.infer<typeof CognitiveTraceKindSchema>;

export const CognitiveMemoryTypeSchema = z.enum([
  'episodic',
  'semantic',
  'procedural',
]);
export type CognitiveMemoryType = z.infer<typeof CognitiveMemoryTypeSchema>;

export const CognitiveEventSchema = z.object({
  schema_version: z.literal(1),
  event_id: z.string().uuid(),
  sequence: z.number().int().positive(),
  occurred_at: z.string().datetime({ offset: true }),
  session_id: z.string().trim().min(1).max(128),
  agent_id: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
  kind: z.enum([
    'observation',
    'goal',
    'plan',
    'action',
    'decision',
    'reflection',
    'memory_written',
  ]),
  summary: z.string().trim().min(1).max(500),
  details: z.string().max(12000).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(32),
  evidence_refs: z.array(z.string().trim().min(1).max(128)).max(64),
  memory_id: z.string().uuid().optional(),
  memory_type: CognitiveMemoryTypeSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  supersedes_memory_id: z.string().uuid().optional(),
  source_ledger_event_id: z.string().regex(/^e-\d{6}$/).optional(),
  previous_hash: z.string().regex(/^(?:[a-f0-9]{64})?$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().superRefine((event, ctx) => {
  if (event.kind === 'memory_written') {
    if (!event.memory_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'memory_written requires memory_id', path: ['memory_id'] });
    }
    if (!event.memory_type) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'memory_written requires memory_type', path: ['memory_type'] });
    }
    if (event.supersedes_memory_id && event.supersedes_memory_id === event.memory_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a memory cannot supersede itself', path: ['supersedes_memory_id'] });
    }
  } else if (
    event.memory_id !== undefined ||
    event.memory_type !== undefined ||
    event.confidence !== undefined ||
    event.supersedes_memory_id !== undefined
  ) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'memory fields are only valid on memory_written events' });
  }
});

export type CognitiveEvent = z.infer<typeof CognitiveEventSchema>;
export type CognitiveEventDraft = Omit<
  CognitiveEvent,
  'schema_version' | 'event_id' | 'sequence' | 'previous_hash' | 'hash'
>;
