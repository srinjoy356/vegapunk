import { z } from "zod";
import type { SonarIssue } from "./ports.js";

export type GateStatus = "pass" | "fail" | "inconclusive";

export interface GateResult {
  gateId: string;
  status: GateStatus;
  reason: string;
  evidence: Record<string, unknown>;
}

export interface GateContext {
  issue: SonarIssue;
  worktree: string;
  prNumber?: number;
  policy: Policy;
}

export interface Gate {
  id: string;
  run(ctx: GateContext): Promise<GateResult>;
}

export type Decision = "MERGE" | "NEEDS_HUMAN" | "REJECT";

export interface DecisionOutcome {
  decision: Decision;
  reasons: string[];
}

export const PolicySchema = z.object({
  version: z.literal(1),
  shiftHours: z.number().positive(),
  maxIssues: z.number().int().positive(),
  concurrency: z.number().int().positive(),
  autoMerge: z.boolean(),
  maxChangedLines: z.number().int().positive(),
  maxFixAttempts: z.number().int().min(1).max(10).optional(),
  maxPrCiRetries: z.number().int().min(0).max(5).optional(),
  retryRejectedInPatrol: z.boolean().optional(),
  maxPatrolRetries: z.number().int().min(0).max(3).optional(),
  skipTestPaths: z.boolean().optional(),
  allowedFileExtensions: z.array(z.string().min(1)).optional(),
  blockedRules: z.array(z.string().min(1)).optional(),
  minRoiDebtPerUsd: z.number().nonnegative().optional(),
  negativeMemoryThreshold: z.number().int().min(1).max(10).optional(),
  negativeMemoryDecayDays: z.number().positive().optional(),
  neverAutoMerge: z.array(z.string().min(1)),
  budget: z.object({
    maxUsd: z.number().positive(),
    maxTirionRuns: z.number().int().positive(),
    tirionTimeoutMs: z.number().int().positive(),
  }),
  patrol: z.object({
    pollMs: z.number().int().positive(),
  }),
});

export type Policy = z.infer<typeof PolicySchema>;

/** Parse and validate a policy configuration object. */
export function parsePolicy(input: unknown): Policy {
  return PolicySchema.parse(input);
}

/**
 * Pure deterministic merge decision function.
 * LLMs propose fixes; only this code disposes.
 */
export function decide(
  results: readonly GateResult[],
  policy: Policy,
  issue: Pick<SonarIssue, "key" | "type">
): DecisionOutcome {
  if (results.length === 0) {
    return {
      decision: "NEEDS_HUMAN",
      reasons: ["No gate evidence was collected."],
    };
  }

  const failures = results.filter((r) => r.status === "fail");
  if (failures.length > 0) {
    return {
      decision: "REJECT",
      reasons: failures.map((f) => `${f.gateId}: ${f.reason}`),
    };
  }

  const inconclusives = results.filter((r) => r.status === "inconclusive");
  if (inconclusives.length > 0) {
    return {
      decision: "NEEDS_HUMAN",
      reasons: inconclusives.map((i) => `${i.gateId}: ${i.reason}`),
    };
  }

  const normalizedType = issue.type.toUpperCase();
  const neverMergeSet = new Set(
    policy.neverAutoMerge.map((t) => t.toUpperCase())
  );
  if (neverMergeSet.has(normalizedType)) {
    return {
      decision: "NEEDS_HUMAN",
      reasons: [
        `Issue type '${issue.type}' is in policy.neverAutoMerge; requires human approval.`,
      ],
    };
  }

  if (!policy.autoMerge) {
    return {
      decision: "NEEDS_HUMAN",
      reasons: ["policy.autoMerge is disabled; queuing for human approval."],
    };
  }

  return {
    decision: "MERGE",
    reasons: results.map((r) => `${r.gateId}: ${r.reason}`),
  };
}
