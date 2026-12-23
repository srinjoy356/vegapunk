import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  FileOmegaNegativeLearningStore,
  negativeLearningKey,
  type OmegaNegativeLearningEntry,
} from "@future-agi/omega-core";

export interface RuleMetricRecord {
  projectKey: string;
  rule: string;
  attempts: number;
  mergedCount: number;
  rejectedCount: number;
  totalCostUsd: number;
  avgCostUsd: number;
  lastUpdatedAt: string;
}

export interface RuleOutcomeObservation {
  projectKey: string;
  rule: string;
  merged: boolean;
  costUsd: number;
  now?: Date;
}

export interface RuleConflictInput {
  projectKey: string;
  rule: string;
  baseModel: string;
  reason: string;
  issueKey: string;
  costUsd: number;
  recordedAt?: string;
}

export interface MemoryOptions {
  /** Minimum recent conflict count before a rule is skipped (default 2). */
  conflictThreshold?: number;
  /** Number of days before recorded conflicts decay and expire (default 7). */
  decayDays?: number;
}

/**
 * Persistent Omega negative-learning & measured per-rule cost store.
 * Uses `@future-agi/omega-core`'s `FileOmegaNegativeLearningStore` with a threshold +
 * time-decay TTL (so single failures don't ban rules forever) and records actual ledger
 * spend per rule (ranking unseen rules neutrally without hardcoded price assumptions).
 */
export class VegapunkOmegaMemory {
  readonly filePath: string;
  readonly metricsPath: string;
  readonly conflictThreshold: number;
  readonly decayMs: number;
  private readonly store: FileOmegaNegativeLearningStore;

  constructor(
    negativeLearningPath: string,
    metricsPath?: string,
    options: MemoryOptions = {}
  ) {
    this.filePath = negativeLearningPath;
    this.metricsPath =
      metricsPath ?? join(dirname(negativeLearningPath), "rule-metrics.json");
    this.conflictThreshold = Math.max(1, options.conflictThreshold ?? 2);
    this.decayMs = Math.max(60_000, (options.decayDays ?? 7) * 86_400_000);
    mkdirSync(dirname(this.filePath), { recursive: true });
    this.store = new FileOmegaNegativeLearningStore(this.filePath);
  }

  static forStateDir(stateDir: string, options: MemoryOptions = {}): VegapunkOmegaMemory {
    const memoryDir = join(dirname(stateDir), "memory");
    return new VegapunkOmegaMemory(
      join(memoryDir, "negative-learning.json"),
      join(memoryDir, "rule-metrics.json"),
      options
    );
  }

  static fingerprint(projectKey: string, rule: string): string {
    return `${projectKey.trim()}::${rule.trim()}`;
  }

  /**
   * Identifies deterministic toolchain/repository conflicts worth tracking in Omega Memory
   * (e.g. ESLint `no-void` colliding with Sonar's suggested fix, or exhausted test-regression retries).
   */
  static isSystemicConflictReason(reason: string, attemptsExhausted: boolean): boolean {
    const lower = reason.toLowerCase();
    if (
      lower.includes("no-void") ||
      lower.includes("eslint") ||
      lower.includes("conflicts with")
    ) {
      return true;
    }
    return attemptsExhausted && (lower.includes("tests_green") || lower.includes("unterminated"));
  }

  async recordRuleConflict(input: RuleConflictInput): Promise<OmegaNegativeLearningEntry> {
    return this.store.record({
      cohortFingerprint: VegapunkOmegaMemory.fingerprint(input.projectKey, input.rule),
      baseModel: input.baseModel,
      candidateModelId: input.issueKey,
      trainer: "vegapunk-pythagoras",
      gateDecision: "reject",
      regressionReasons: [input.reason.slice(0, 300)],
      recordedAt: input.recordedAt,
      metadata: {
        projectKey: input.projectKey,
        rule: input.rule,
        issueKey: input.issueKey,
        costUsd: Number(input.costUsd.toFixed(6)),
      },
    });
  }

  async shouldSkipRule(params: {
    projectKey: string;
    rule: string;
    baseModel: string;
    now?: Date;
  }): Promise<{ skip: boolean; activeConflictCount: number }> {
    const key = negativeLearningKey({
      cohortFingerprint: VegapunkOmegaMemory.fingerprint(params.projectKey, params.rule),
      baseModel: params.baseModel,
    });
    const entries = await this.store.list({ key });
    const nowMs = (params.now ?? new Date()).getTime();
    const activeEntries = entries.filter((entry) => {
      const recordedMs = Date.parse(entry.recordedAt);
      return Number.isFinite(recordedMs) && nowMs - recordedMs <= this.decayMs;
    });
    return {
      skip: activeEntries.length >= this.conflictThreshold,
      activeConflictCount: activeEntries.length,
    };
  }

  /** Returns recent unique conflict descriptions for a rule so Edison avoids past mistakes. */
  async getRecentConflictLessons(params: {
    projectKey: string;
    rule: string;
    baseModel: string;
    now?: Date;
    limit?: number;
  }): Promise<string[]> {
    const key = negativeLearningKey({
      cohortFingerprint: VegapunkOmegaMemory.fingerprint(params.projectKey, params.rule),
      baseModel: params.baseModel,
    });
    const entries = await this.store.list({ key });
    const nowMs = (params.now ?? new Date()).getTime();
    const limit = Math.max(1, params.limit ?? 3);
    const seen = new Set<string>();
    const lessons: string[] = [];

    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]!;
      const recordedMs = Date.parse(entry.recordedAt);
      if (!Number.isFinite(recordedMs) || nowMs - recordedMs > this.decayMs) {
        continue;
      }
      for (const reason of entry.regressionReasons) {
        const clean = reason.trim();
        if (!clean || seen.has(clean)) {
          continue;
        }
        seen.add(clean);
        lessons.push(clean);
        if (lessons.length >= limit) {
          return lessons;
        }
      }
    }
    return lessons;
  }

  async listConflicts(limit = 50): Promise<OmegaNegativeLearningEntry[]> {
    return this.store.list({ limit });
  }

  loadRuleMetrics(): Record<string, RuleMetricRecord> {
    if (!existsSync(this.metricsPath)) {
      return {};
    }
    try {
      const parsed = JSON.parse(readFileSync(this.metricsPath, "utf8")) as Record<
        string,
        RuleMetricRecord
      >;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  recordRuleOutcome(obs: RuleOutcomeObservation): RuleMetricRecord {
    const all = this.loadRuleMetrics();
    const fp = VegapunkOmegaMemory.fingerprint(obs.projectKey, obs.rule);
    const prev = all[fp] ?? {
      projectKey: obs.projectKey,
      rule: obs.rule,
      attempts: 0,
      mergedCount: 0,
      rejectedCount: 0,
      totalCostUsd: 0,
      avgCostUsd: 0,
      lastUpdatedAt: new Date(0).toISOString(),
    };

    const attempts = prev.attempts + 1;
    const mergedCount = prev.mergedCount + (obs.merged ? 1 : 0);
    const rejectedCount = prev.rejectedCount + (obs.merged ? 0 : 1);
    const totalCostUsd = Number((prev.totalCostUsd + Math.max(0, obs.costUsd)).toFixed(6));
    const avgCostUsd = Number((totalCostUsd / attempts).toFixed(6));
    const updated: RuleMetricRecord = {
      projectKey: obs.projectKey,
      rule: obs.rule,
      attempts,
      mergedCount,
      rejectedCount,
      totalCostUsd,
      avgCostUsd,
      lastUpdatedAt: (obs.now ?? new Date()).toISOString(),
    };

    all[fp] = updated;
    mkdirSync(dirname(this.metricsPath), { recursive: true });
    const tmp = `${this.metricsPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), "utf8");
    renameSync(tmp, this.metricsPath);
    return updated;
  }

  /** Returns active measured cost metrics mapped by `rule` for a given `projectKey`. */
  getMeasuredStatsForProject(projectKey: string): Record<string, RuleMetricRecord> {
    const all = this.loadRuleMetrics();
    const byRule: Record<string, RuleMetricRecord> = {};
    for (const rec of Object.values(all)) {
      if (rec.projectKey === projectKey) {
        byRule[rec.rule] = rec;
      }
    }
    return byRule;
  }
}
