import { join } from "node:path";
import {
  assertNoFakes,
  assertTransition,
  type Gate,
  type IssueState,
  type Policy,
  type PortBundle,
  type SonarIssue,
} from "@vegapunk/contract";
import {
  LedgerWriter,
  formatIsoWithOffset,
  readLedger,
  writeHeartbeat,
} from "@vegapunk/ledger";
import { listCheckpoints } from "./checkpoint.js";
import { VegapunkSatelliteRuntime } from "./crew-specs.js";
import {
  runOrResumeIssueWorkflow,
  type IssueWorkflowOutcome,
  type ShakaExplainerOutput,
} from "./issue-workflow.js";
import { VegapunkOmegaMemory } from "./memory.js";
import {
  buildPastMistakeFeedback,
  reconstructIssueFromLedger,
} from "./past-mistakes.js";
import { acquirePidLock, releasePidLock } from "./pid-lock.js";
import { selectBatchWithReport } from "./shaka.js";
import { YorkGovernor } from "./york.js";

export interface ShiftDaemonOptions {
  shiftId: string;
  shiftDir: string;
  stateDir: string;
  baseRef?: string;
  policy: Policy;
  ports: PortBundle;
  synthetic?: boolean;
  localScopeGate?: Gate;
  extraGates?: readonly Gate[];
  gatePollIntervalMs?: number;
  gatePollMaxAttempts?: number;
  heartbeatIntervalMs?: number;
  stepDelayMs?: number;
  memory?: VegapunkOmegaMemory;
  projectKey?: string;
  fixerModelId?: string;
  /** Optional stale-session sweep callback (e.g. TirionFixerAdapter.sweepStaleSessions). */
  onBootSweep?: () => Promise<void>;
  /** Optional patrol cycles after queue empties (0 = exit once queue drains, Infinity = run until budget/window or stop()). */
  patrolTicks?: number;
  /** Optional Pythagoras LLM failure-synthesis hook (`tools: []`). */
  pythagorasFeedbackSynthesizer?: (params: {
    issue: SonarIssue;
    failureSummary: string;
  }) => Promise<{ hint: string | null; costUsd: number }>;
  /** Optional Shaka LLM decision explanation hook (must hold zero SCM tools). */
  shakaExplainer?: (params: {
    issue: SonarIssue;
    gateResults: readonly import("@vegapunk/contract").GateResult[];
    decision: import("@vegapunk/contract").DecisionOutcome;
  }) => Promise<ShakaExplainerOutput>;
  /** Register SIGINT/SIGTERM graceful stop handlers during `run()` (default true). */
  handleSignals?: boolean;
  /** Optional hook called at shift end to generate report artifacts. */
  onShiftEnd?: (summary: ShiftRunSummary) => Promise<{
    reportPaths?: string[];
    reportHashes?: Record<string, string>;
    sanitizedSatellites?: string[];
  } | void>;
}

export interface ShiftRunSummary {
  shiftId: string;
  shiftDir: string;
  resumed: boolean;
  crashDetected: boolean;
  outcomes: IssueWorkflowOutcome[];
  rolledBackPrNumbers: number[];
  budget: ReturnType<YorkGovernor["snapshot"]>;
}

interface MergedPrRecord {
  issueKey: string;
  prNumber: number;
  rolledBack: boolean;
}

/**
 * Vegapunk Shift Daemon — owns the outer loop, PID lock, crash reconciliation,
 * heartbeat, concurrent issue workers, York budget enforcement, and Atlas patrol.
 */
export class VegapunkDaemon {
  private readonly options: ShiftDaemonOptions;
  private readonly ledger: LedgerWriter;
  private readonly york: YorkGovernor;
  private readonly mergedPrs: MergedPrRecord[] = [];
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private stopping = false;

  constructor(options: ShiftDaemonOptions) {
    this.options = options;
    if (!options.synthetic) {
      assertNoFakes(options.ports);
      if ((options.stepDelayMs ?? 0) > 0) {
        throw new Error(
          "--step-delay-ms is prohibited in real shifts (only allowed when synthetic=true / --fake)."
        );
      }
    }
    this.ledger = LedgerWriter.open({
      shiftDir: options.shiftDir,
      shiftId: options.shiftId,
      synthetic: options.synthetic ?? false,
      now: () => options.ports.clock.now(),
    });
    this.york = YorkGovernor.open(
      options.stateDir,
      options.shiftId,
      options.policy,
      options.ports.clock.now()
    );
  }

  private emitHeartbeat(): void {
    writeHeartbeat(join(this.options.stateDir, "heartbeat.json"), {
      pid: process.pid,
      ts: formatIsoWithOffset(this.options.ports.clock.now()),
      shiftId: this.options.shiftId,
    });
  }

  private startHeartbeat(): void {
    this.emitHeartbeat();
    const intervalMs = this.options.heartbeatIntervalMs ?? 5_000;
    if (intervalMs > 0) {
      this.heartbeatTimer = setInterval(() => this.emitHeartbeat(), intervalMs);
      this.heartbeatTimer.unref?.();
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  /** Requests a graceful stop after the currently executing workflow step completes. */
  stop(): void {
    this.stopping = true;
  }

  private recordMergedPr(issueKey: string, prNumber: number, rolledBack = false): void {
    const existing = this.mergedPrs.find((m) => m.prNumber === prNumber);
    if (existing) {
      if (rolledBack) {
        existing.rolledBack = true;
      }
      return;
    }
    this.mergedPrs.push({ issueKey, prNumber, rolledBack });
  }

  private shouldContinue(): boolean {
    return !this.stopping && this.york.canContinue(this.options.ports.clock.now());
  }

  /** Reconciles worktrees and incomplete checkpoints against real SCM state on boot. */
  private async reconcileOnBoot(
    crashDetected: boolean
  ): Promise<{ resumedIssues: SonarIssue[] }> {
    if (this.options.onBootSweep) {
      await this.options.onBootSweep();
    }

    const checkpoints = listCheckpoints(this.options.stateDir);
    const resumedIssues: SonarIssue[] = [];

    for (const cp of checkpoints) {
      if (cp.shiftId !== this.options.shiftId) {
        continue;
      }
      if (cp.checkpoint.phase === "finished") {
        continue;
      }
      const savedInput = (cp.checkpoint.state as { input?: { issue?: SonarIssue } }).input;
      const issue = savedInput?.issue ?? (await this.options.ports.issueSource.getIssue(cp.issueKey));
      if (!issue) {
        continue;
      }
      const completed = new Set(cp.checkpoint.completedNodeIds);
      if (completed.has("prepare_wt") && !completed.has("fix")) {
        await this.options.ports.worktree.reset(issue.key);
      }
      const existingPr = await this.options.ports.scm.findPullRequest(`vegapunk/${issue.key}`);
      if (existingPr?.state === "merged") {
        this.recordMergedPr(issue.key, existingPr.number);
      }
      resumedIssues.push(issue);
    }

    if (crashDetected && checkpoints.length === 0) {
      this.ledger.append({
        subject: `boot-${this.ledger.currentSeq() + 1}`,
        agent: "system",
        type: "shift_resumed",
        message: "Shift resumed cleanly after crash lock recovery",
      });
    }

    return { resumedIssues };
  }

  /** Atlas post-merge patrol: reverts merged Vegapunk PRs if main goes red. */
  async runPatrolTick(tickNumber: number): Promise<number[]> {
    const main = await this.options.ports.scm.mainStatus();
    const rolledBack: number[] = [];

    this.ledger.append({
      subject: `patrol-${tickNumber}`,
      attempt: tickNumber,
      agent: "atlas",
      type: "patrol_tick",
      message: `Atlas patrol #${tickNumber}: main ciGreen=${main.ciGreen}, sonarGateOk=${main.sonarGateOk}`,
      data: { ...main, tickNumber },
    });

    if (!main.ciGreen || !main.sonarGateOk) {
      const target = [...this.mergedPrs].reverse().find((m) => !m.rolledBack);
      if (target) {
        assertTransition("MERGED", "ROLLED_BACK", "atlas");
        const revertPr = await this.options.ports.scm.revertMerged(target.prNumber);
        target.rolledBack = true;
        rolledBack.push(target.prNumber);
        this.ledger.append({
          subject: target.issueKey,
          attempt: tickNumber,
          agent: "atlas",
          type: "rollback",
          issueKey: target.issueKey,
          state: "ROLLED_BACK",
          message: `Atlas reverted PR #${target.prNumber} for ${target.issueKey} via PR #${revertPr.number} after main turned red`,
          evidence: { prUrl: revertPr.url, branch: revertPr.headBranch },
        });
      }
    }

    return rolledBack;
  }

  /** Runs the full night shift (boot -> resume/triage -> concurrent workers -> patrol -> end). */
  async run(): Promise<ShiftRunSummary> {
    const lockPath = join(this.options.stateDir, "shift.pid.lock");
    const lock = acquirePidLock(
      lockPath,
      this.options.shiftId,
      this.options.ports.clock.now()
    );
    const existingEvents = readLedger(this.ledger.ledgerPath);
    const isRestart = existingEvents.length > 0 || lock.recoveredFromCrash;
    const crewContracts = new VegapunkSatelliteRuntime(this.options.fixerModelId).summarizeContracts();
    const memory =
      this.options.memory ??
      (this.options.projectKey
        ? VegapunkOmegaMemory.forStateDir(this.options.stateDir, {
            conflictThreshold: this.options.policy.negativeMemoryThreshold,
            decayDays: this.options.policy.negativeMemoryDecayDays,
          })
        : undefined);

    this.startHeartbeat();
    const signalStop = () => this.stop();
    const bindSignals = this.options.handleSignals !== false;
    if (bindSignals) {
      process.once("SIGINT", signalStop);
      process.once("SIGTERM", signalStop);
    }

    try {
      if (lock.recoveredFromCrash) {
        this.ledger.append({
          subject: `crash-${this.ledger.currentSeq() + 1}`,
          agent: "system",
          type: "crash_detected",
          message: `Detected stale PID lock (previous PID ${lock.previousPid ?? "unknown"}); recovering shift`,
          data: { previousPid: lock.previousPid },
        });
      }

      if (isRestart) {
        this.ledger.append({
          subject: `resume-${this.ledger.currentSeq() + 1}`,
          agent: "system",
          type: "shift_resumed",
          message: `Vegapunk shift ${this.options.shiftId} resumed`,
          data: { pid: process.pid, crewContracts },
        });
      } else {
        this.ledger.append({
          agent: "system",
          type: "shift_started",
          message: `Vegapunk shift ${this.options.shiftId} started`,
          data: { pid: process.pid, crewContracts },
        });
      }

      const { resumedIssues } = await this.reconcileOnBoot(lock.recoveredFromCrash);
      const latestStateByIssue = new Map<string, IssueState>();
      const patrolRetriesByIssue = new Map<string, number>();

      for (const e of existingEvents) {
        if (e.issueKey && e.state) {
          const prev = latestStateByIssue.get(e.issueKey);
          if (prev === "REJECTED" && e.state === "CLAIMED") {
            patrolRetriesByIssue.set(
              e.issueKey,
              (patrolRetriesByIssue.get(e.issueKey) ?? 0) + 1
            );
          }
          latestStateByIssue.set(e.issueKey, e.state);
        }
        if (e.type === "pr_merged" && e.issueKey && e.evidence?.prUrl) {
          const match = /\/pull\/(\d+)$/.exec(e.evidence.prUrl);
          if (match?.[1]) {
            this.recordMergedPr(e.issueKey, Number(match[1]));
          }
        }
        if (e.type === "rollback" && e.evidence?.prUrl) {
          const target = this.mergedPrs.find((m) => m.issueKey === e.issueKey);
          if (target) {
            target.rolledBack = true;
          }
        }
      }

      const handledKeys = new Set<string>();
      for (const [key, state] of latestStateByIssue.entries()) {
        if (
          state === "MERGED" ||
          state === "NEEDS_HUMAN" ||
          state === "REJECTED" ||
          state === "ROLLED_BACK"
        ) {
          handledKeys.add(key);
        }
      }

      const outcomes: IssueWorkflowOutcome[] = [];
      const baseRef = this.options.baseRef ?? "main";

      const processIssue = async (
        issue: SonarIssue,
        retryOverrides?: {
          priorState?: IssueState;
          initialFeedback?: string;
          attempt?: number;
        }
      ) => {
        if (!this.shouldContinue()) {
          return;
        }
        const { run } = await runOrResumeIssueWorkflow(
          {
            ports: this.options.ports,
            ledger: this.ledger,
            york: this.york,
            stateDir: this.options.stateDir,
            localScopeGate: this.options.localScopeGate,
            extraGates: this.options.extraGates,
            gatePollIntervalMs: this.options.gatePollIntervalMs,
            gatePollMaxAttempts: this.options.gatePollMaxAttempts,
            stepDelayMs: this.options.stepDelayMs,
            memory,
            projectKey: this.options.projectKey,
            fixerModelId: this.options.fixerModelId,
            pythagorasFeedbackSynthesizer: this.options.pythagorasFeedbackSynthesizer,
            shakaExplainer: this.options.shakaExplainer,
          },
          {
            issue,
            shiftId: this.options.shiftId,
            baseRef,
            attempt: retryOverrides?.attempt ?? 1,
            policy: this.options.policy,
            ...(retryOverrides?.priorState ? { priorState: retryOverrides.priorState } : {}),
            ...(retryOverrides?.initialFeedback
              ? { initialFeedback: retryOverrides.initialFeedback }
              : {}),
          }
        );

        const out = run.output as unknown as IssueWorkflowOutcome | undefined;
        if (out && out.issueKey) {
          const existingIdx = outcomes.findIndex((o) => o.issueKey === out.issueKey);
          if (existingIdx >= 0) {
            outcomes[existingIdx] = out;
          } else {
            outcomes.push(out);
          }
          handledKeys.add(out.issueKey);
          latestStateByIssue.set(out.issueKey, out.finalState);
          if (out.finalState === "MERGED" && out.prNumber !== undefined) {
            this.recordMergedPr(out.issueKey, out.prNumber);
          }
        }
      };

      // 1. Finish any resumed in-flight issues first
      for (const issue of resumedIssues) {
        if (!this.shouldContinue()) {
          break;
        }
        if (!handledKeys.has(issue.key)) {
          await processIssue(issue);
        }
      }

      // 2. Fetch and triage batch (neutral cold-start + ledger-measured ROI + decaying Omega memory)
      const remainingCap = Math.max(0, this.options.policy.maxIssues - handledKeys.size);
      const openIssues =
        remainingCap > 0 && this.shouldContinue()
          ? await this.options.ports.issueSource.listOpenIssues(
              Math.min(500, Math.max(remainingCap * 10, 200))
            )
          : [];

      const blockedRules = new Set(this.options.policy.blockedRules ?? []);
      const memorySkippedRules: string[] = [];
      if (memory && this.options.projectKey) {
        const distinctRules = Array.from(new Set(openIssues.map((i) => i.rule)));
        for (const rule of distinctRules) {
          if (blockedRules.has(rule)) {
            continue;
          }
          const decision = await memory.shouldSkipRule({
            projectKey: this.options.projectKey,
            rule,
            baseModel: this.options.fixerModelId ?? "default",
            now: this.options.ports.clock.now(),
          });
          if (decision.skip) {
            blockedRules.add(rule);
            memorySkippedRules.push(rule);
          }
        }
      }

      const measuredStatsByRule =
        memory && this.options.projectKey
          ? memory.getMeasuredStatsForProject(this.options.projectKey)
          : undefined;
      const triage = selectBatchWithReport(openIssues, handledKeys, remainingCap, {
        skipTestPaths: this.options.policy.skipTestPaths ?? true,
        allowedFileExtensions: this.options.policy.allowedFileExtensions,
        blockedRules,
        measuredStatsByRule,
        minRoiDebtPerUsd: this.options.policy.minRoiDebtPerUsd,
      });
      const batch = triage.selected;

      if (
        batch.length > 0 ||
        triage.skippedTestFiles > 0 ||
        triage.skippedNonCodeFiles > 0 ||
        triage.skippedBlockedRules > 0
      ) {
        this.ledger.append({
          subject: `batch-${this.ledger.currentSeq() + 1}`,
          agent: "shaka",
          type: "batch_selected",
          message: `Shaka queued ${batch.length} issues (skipped ${triage.skippedTestFiles} test/fixture, ${triage.skippedNonCodeFiles} non-code, ${triage.skippedBlockedRules} blocked/memory)`,
          data: {
            issueKeys: batch.map((i) => i.key),
            skippedTestFiles: triage.skippedTestFiles,
            skippedNonCodeFiles: triage.skippedNonCodeFiles,
            skippedBlockedRules: triage.skippedBlockedRules,
            skippedLowRoi: triage.skippedLowRoi,
            memorySkippedRules,
            roiByKey: triage.roiByKey,
          },
        });
      }

      // 3. Process batch with bounded concurrency
      const queue = [...batch];
      const workerCount = Math.min(
        this.options.policy.concurrency,
        Math.max(1, queue.length)
      );
      const workers = Array.from({ length: workerCount }, async () => {
        while (queue.length > 0 && this.shouldContinue()) {
          const next = queue.shift();
          if (next) {
            await processIssue(next);
          }
        }
      });
      await Promise.all(workers);

      // 4. Atlas patrol ticks
      const rolledBackPrNumbers: number[] = [];
      const patrolTicks = this.options.patrolTicks ?? 0;
      const maxPatrolRetries = this.options.policy.maxPatrolRetries ?? 1;
      const retryRejectedInPatrol =
        this.options.policy.retryRejectedInPatrol === true && maxPatrolRetries > 0;
      for (let tick = 1; tick <= patrolTicks; tick += 1) {
        if (!this.shouldContinue()) {
          break;
        }
        if (tick > 1) {
          await this.options.ports.clock.sleep(this.options.policy.patrol.pollMs);
        }
        if (!this.shouldContinue()) {
          break;
        }
        const reverted = await this.runPatrolTick(tick);
        rolledBackPrNumbers.push(...reverted);

        if (retryRejectedInPatrol && this.shouldContinue()) {
          const allEvents = readLedger(this.ledger.ledgerPath);
          const retryKeys = Array.from(latestStateByIssue.entries())
            .filter(
              ([key, state]) =>
                state === "REJECTED" &&
                (patrolRetriesByIssue.get(key) ?? 0) < maxPatrolRetries
            )
            .map(([key]) => key);

          for (const issueKey of retryKeys) {
            if (!this.shouldContinue()) {
              break;
            }
            const issue =
              (await this.options.ports.issueSource.getIssue(issueKey).catch(() => undefined)) ??
              reconstructIssueFromLedger(allEvents, issueKey);
            if (!issue) {
              continue;
            }
            const memoryLessons =
              memory && this.options.projectKey
                ? await memory.getRecentConflictLessons({
                    projectKey: this.options.projectKey,
                    rule: issue.rule,
                    baseModel: this.options.fixerModelId ?? "default",
                    now: this.options.ports.clock.now(),
                  })
                : [];
            const mistakeCtx = buildPastMistakeFeedback({
              events: allEvents,
              issue,
              memoryLessons,
            });
            const nextAttempt = Math.max(1, mistakeCtx.maxAttemptSeen) + 1;
            const nextRetryCount = (patrolRetriesByIssue.get(issueKey) ?? 0) + 1;
            patrolRetriesByIssue.set(issueKey, nextRetryCount);

            this.ledger.append({
              subject: `${issueKey}:pythagoras->shaka:patrol_reclaim`,
              attempt: nextAttempt,
              agent: "pythagoras",
              type: "agent_handoff",
              issueKey,
              message: `pythagoras -> shaka: Reclaiming rejected ${issueKey} during patrol #${tick} (retry ${nextRetryCount}/${maxPatrolRetries}) with past-mistake lessons`,
              data: {
                fromAgent: "pythagoras",
                toAgent: "shaka",
                patrolTick: tick,
                patrolRetry: nextRetryCount,
              },
            });

            await processIssue(issue, {
              priorState: "REJECTED",
              initialFeedback: mistakeCtx.feedback,
              attempt: nextAttempt,
            });
          }
        }
      }

      const summary: ShiftRunSummary = {
        shiftId: this.options.shiftId,
        shiftDir: this.options.shiftDir,
        resumed: isRestart,
        crashDetected: lock.recoveredFromCrash,
        outcomes,
        rolledBackPrNumbers,
        budget: this.york.snapshot(this.options.ports.clock.now()),
      };

      if (this.options.onShiftEnd) {
        const rep = await this.options.onShiftEnd(summary);
        this.ledger.append({
          agent: "system",
          type: "report_written",
          message: `Morning report generated for shift ${this.options.shiftId}`,
          data: rep
            ? {
                reportPaths: rep.reportPaths ?? [],
                ...(rep.reportHashes ? { reportHashes: rep.reportHashes } : {}),
                ...(rep.sanitizedSatellites?.length
                  ? { sanitizedSatellites: rep.sanitizedSatellites }
                  : {}),
              }
            : undefined,
        });
      }

      this.ledger.append({
        agent: "system",
        type: "shift_ended",
        message: `Shift ${this.options.shiftId} ended (${outcomes.length} issues processed, $${summary.budget.usdSpent.toFixed(4)} spent)`,
        evidence: { costUsd: summary.budget.usdSpent },
      });

      return summary;
    } finally {
      if (bindSignals) {
        process.off("SIGINT", signalStop);
        process.off("SIGTERM", signalStop);
      }
      this.stopHeartbeat();
      releasePidLock(lockPath);
    }
  }
}
