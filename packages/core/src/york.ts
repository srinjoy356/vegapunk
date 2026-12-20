import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Policy } from "@vegapunk/contract";

export interface BudgetState {
  shiftId: string;
  startedAtMs: number;
  usdSpent: number;
  tirionRuns: number;
  stoppedReason?: string;
}

export interface BudgetSnapshot {
  shiftId: string;
  usdSpent: number;
  maxUsd: number;
  tirionRuns: number;
  maxTirionRuns: number;
  elapsedMs: number;
  maxWallClockMs: number;
  exhausted: boolean;
  stoppedReason?: string;
}

/**
 * York — deterministic budget, run-count, wall-clock, and kill-switch governor.
 * Plain TypeScript only; no LLM can override its caps.
 */
export class YorkGovernor {
  private readonly policy: Policy;
  private readonly statePath: string;
  private state: BudgetState;

  private constructor(policy: Policy, statePath: string, state: BudgetState) {
    this.policy = policy;
    this.statePath = statePath;
    this.state = state;
  }

  static open(
    stateDir: string,
    shiftId: string,
    policy: Policy,
    now: Date = new Date()
  ): YorkGovernor {
    const statePath = join(stateDir, "budget.json");
    let initial: BudgetState = {
      shiftId,
      startedAtMs: now.getTime(),
      usdSpent: 0,
      tirionRuns: 0,
    };

    if (existsSync(statePath)) {
      try {
        const loaded = JSON.parse(readFileSync(statePath, "utf8")) as BudgetState;
        if (loaded.shiftId === shiftId) {
          initial = loaded;
        }
      } catch {
        // Fall back to fresh budget state if corrupted
      }
    }

    const gov = new YorkGovernor(policy, statePath, initial);
    gov.persist();
    return gov;
  }

  private persist(): void {
    mkdirSync(dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8");
    renameSync(tmp, this.statePath);
  }

  private checkLimits(now: Date): string | undefined {
    if (this.state.stoppedReason) {
      return this.state.stoppedReason;
    }
    if (this.state.usdSpent >= this.policy.budget.maxUsd) {
      return `USD budget exhausted (${this.state.usdSpent.toFixed(2)} >= ${this.policy.budget.maxUsd})`;
    }
    if (this.state.tirionRuns >= this.policy.budget.maxTirionRuns) {
      return `Tirion run limit reached (${this.state.tirionRuns} >= ${this.policy.budget.maxTirionRuns})`;
    }
    const maxWallClockMs = this.policy.shiftHours * 3_600_000;
    const elapsed = now.getTime() - this.state.startedAtMs;
    if (elapsed >= maxWallClockMs) {
      return `Shift window ended (${Math.round(elapsed / 60_000)}m >= ${this.policy.shiftHours * 60}m)`;
    }
    return undefined;
  }

  canContinue(now: Date = new Date()): boolean {
    return this.checkLimits(now) === undefined;
  }

  canRunFixer(now: Date = new Date()): boolean {
    return this.checkLimits(now) === undefined;
  }

  recordFixerRun(costUsd = 0, now: Date = new Date()): BudgetSnapshot {
    this.state.tirionRuns += 1;
    this.state.usdSpent = Number((this.state.usdSpent + Math.max(0, costUsd)).toFixed(6));
    const reason = this.checkLimits(now);
    if (reason && !this.state.stoppedReason) {
      this.state.stoppedReason = reason;
    }
    this.persist();
    return this.snapshot(now);
  }

  /** Tracks auxiliary LLM agent spend (Shaka rationale, Pythagoras synthesis, Lilith review) without inflating tirionRuns. */
  recordLlmSpend(costUsd = 0, now: Date = new Date()): BudgetSnapshot {
    this.state.usdSpent = Number((this.state.usdSpent + Math.max(0, costUsd)).toFixed(6));
    const reason = this.checkLimits(now);
    if (reason && !this.state.stoppedReason) {
      this.state.stoppedReason = reason;
    }
    this.persist();
    return this.snapshot(now);
  }

  triggerKillSwitch(reason: string, now: Date = new Date()): BudgetSnapshot {
    this.state.stoppedReason = reason;
    this.persist();
    return this.snapshot(now);
  }

  snapshot(now: Date = new Date()): BudgetSnapshot {
    const maxWallClockMs = this.policy.shiftHours * 3_600_000;
    const elapsedMs = Math.max(0, now.getTime() - this.state.startedAtMs);
    const reason = this.checkLimits(now);
    return {
      shiftId: this.state.shiftId,
      usdSpent: this.state.usdSpent,
      maxUsd: this.policy.budget.maxUsd,
      tirionRuns: this.state.tirionRuns,
      maxTirionRuns: this.policy.budget.maxTirionRuns,
      elapsedMs,
      maxWallClockMs,
      exhausted: reason !== undefined,
      ...(reason !== undefined ? { stoppedReason: reason } : {}),
    };
  }
}
