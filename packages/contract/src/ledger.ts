import { z } from "zod";

export const AGENT_NAMES = [
  "shaka",
  "edison",
  "pythagoras",
  "lilith",
  "york",
  "atlas",
  "system",
] as const;

export const AgentNameSchema = z.enum(AGENT_NAMES);
export type AgentName = z.infer<typeof AgentNameSchema>;

export const ISSUE_STATES = [
  "QUEUED",
  "CLAIMED",
  "FIXING",
  "FIXED_LOCAL",
  "VERIFIED",
  "PR_OPEN",
  "GATE_PASSED",
  "MERGED",
  "NEEDS_HUMAN",
  "REJECTED",
  "ROLLED_BACK",
] as const;

export const IssueStateSchema = z.enum(ISSUE_STATES);
export type IssueState = z.infer<typeof IssueStateSchema>;

export const EVENT_TYPES = [
  "shift_started",
  "shift_resumed",
  "crash_detected",
  "batch_selected",
  "issue_claimed",
  "step_started",
  "step_completed",
  "step_retried_after_crash",
  "fix_started",
  "fix_produced",
  "gate_result",
  "pr_opened",
  "pr_merged",
  "queued_for_human",
  "issue_rejected",
  "rollback",
  "budget_update",
  "patrol_tick",
  "report_written",
  "digest_sent",
  "shift_ended",
  "chaos_injected",
  "agent_handoff",
  "memory_updated",
] as const;

export const EventTypeSchema = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventTypeSchema>;

export const LedgerEvidenceSchema = z
  .object({
    branch: z.string().min(1).optional(),
    commitSha: z.string().min(1).optional(),
    prUrl: z.string().min(1).optional(),
    sonarUrl: z.string().min(1).optional(),
    testsBefore: z.string().min(1).optional(),
    testsAfter: z.string().min(1).optional(),
    debtMinutes: z.number().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
  })
  .strict();

export type LedgerEvidence = z.infer<typeof LedgerEvidenceSchema>;

export const LedgerEventSchema = z.object({
  v: z.literal(1),
  id: z.string().min(1),
  seq: z.number().int().positive(),
  ts: z.string().datetime({ offset: true }),
  shiftId: z.string().min(1),
  agent: AgentNameSchema,
  type: EventTypeSchema,
  issueKey: z.string().min(1).optional(),
  state: IssueStateSchema.optional(),
  message: z.string().min(1),
  data: z.record(z.unknown()).optional(),
  evidence: LedgerEvidenceSchema.optional(),
  synthetic: z.literal(true).optional(),
});

export type LedgerEvent = z.infer<typeof LedgerEventSchema>;

/** Format an idempotent ledger event ID: `<shiftId>:<subject>:<type>:<attempt>`. */
export function formatEventId(
  shiftId: string,
  subject: string,
  type: EventType,
  attempt: number | string = 1
): string {
  return `${shiftId}:${subject}:${type}:${attempt}`;
}

/** Parse and validate a ledger event, throwing on invalid input. */
export function parseLedgerEvent(input: unknown): LedgerEvent {
  return LedgerEventSchema.parse(input);
}

/** Safely validate a ledger event without throwing. */
export function safeParseLedgerEvent(input: unknown) {
  return LedgerEventSchema.safeParse(input);
}
