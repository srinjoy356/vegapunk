import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowRunOutput,
  type JsonObject,
  type JsonValue,
} from "@future-agi/omega-core";
import {
  assertTransition,
  decide,
  formatEventId,
  type DecisionOutcome,
  type Gate,
  type GateResult,
  type IssueState,
  type Policy,
  type PortBundle,
  type PullRequestCiStatus,
  type PullRequestGateStatus,
  type SonarIssue,
  type TestRunSummary,
} from "@vegapunk/contract";
import type { LedgerWriter } from "@vegapunk/ledger";
import { createCheckpointSaver, loadCheckpoint } from "./checkpoint.js";
import { assessCiFailureOrigin, buildCiFailureFeedback, type CiFailureAssessment } from "./ci-feedback.js";
import { maybeInjectCrash } from "./crash-hook.js";
import {
  VegapunkSatelliteRuntime,
  buildVegapunkAgentSpecs,
  type SatelliteAgentId,
} from "./crew-specs.js";
import { VegapunkOmegaMemory } from "./memory.js";
import { formatPrBody } from "./shaka.js";
import {
  extractErrorLineSnippets,
  normalizeModifiedWorktreeFiles,
} from "./worktree-hygiene.js";
import type { YorkGovernor } from "./york.js";

export interface IssueWorkflowInput {
  issue: SonarIssue;
  shiftId: string;
  baseRef: string;
  attempt: number;
  policy: Policy;
  priorState?: IssueState;
  initialFeedback?: string;
}

export interface IssueWorkflowOutcome {
  issueKey: string;
  finalState: IssueState;
  prNumber?: number;
  prUrl?: string;
  branch?: string;
  commitSha?: string;
  costUsd: number;
  decision?: DecisionOutcome;
}

export type ShakaExplainerOutput =
  | string
  | { rationale: string; costUsd?: number }
  | undefined;

export interface IssueWorkflowDeps {
  ports: PortBundle;
  ledger: LedgerWriter;
  york: YorkGovernor;
  stateDir: string;
  localScopeGate?: Gate;
  extraGates?: readonly Gate[];
  gatePollIntervalMs?: number;
  gatePollMaxAttempts?: number;
  stepDelayMs?: number;
  memory?: VegapunkOmegaMemory;
  projectKey?: string;
  fixerModelId?: string;
  pythagorasFeedbackSynthesizer?: (params: {
    issue: SonarIssue;
    failureSummary: string;
  }) => Promise<{ hint: string | null; costUsd: number }>;
  shakaExplainer?: (params: {
    issue: SonarIssue;
    gateResults: readonly GateResult[];
    decision: DecisionOutcome;
  }) => Promise<ShakaExplainerOutput>;
}

const WORKFLOW_ID = "vegapunk-issue-v1";
const execFileAsync = promisify(execFile);

async function readWorktreeDiffSafe(worktree: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["diff", "--unified=3"], {
      cwd: worktree,
      timeout: 5_000,
    });
    return stdout.trim().slice(0, 2_000);
  } catch {
    return "";
  }
}

async function readChangedFilesSafe(worktree: string, fallbackFile: string): Promise<string[]> {
  const files = new Set<string>([fallbackFile]);
  for (const args of [
    ["diff", "--name-only", "HEAD~1", "HEAD"],
    ["diff", "--name-only", "HEAD"],
  ]) {
    try {
      const { stdout } = await execFileAsync("git", args, { cwd: worktree, timeout: 5_000 });
      for (const line of stdout.split(/\r?\n/)) {
        if (line.trim()) files.add(line.trim());
      }
    } catch {
      // Non-git mock worktree or single-commit repo falls back cleanly
    }
  }
  return Array.from(files);
}

function buildCiGateResult(
  ciStatus: PullRequestCiStatus | undefined,
  assessment: CiFailureAssessment | undefined,
  retriesUsed: number
): GateResult | undefined {
  if (!ciStatus || ciStatus.status === "NONE") {
    return undefined;
  }
  if (ciStatus.status === "PASS") {
    return {
      gateId: "ci_checks",
      status: "pass",
      reason: `GitHub Actions CI passed (${ciStatus.passingCount} check(s))`,
      evidence: { headSha: ciStatus.headSha, passingCount: ciStatus.passingCount },
    };
  }
  if (ciStatus.status === "PENDING") {
    return {
      gateId: "ci_checks",
      status: "inconclusive",
      reason: `GitHub Actions CI checks still pending (${ciStatus.pendingNames.join(", ") || "unknown"})`,
      evidence: { headSha: ciStatus.headSha, pendingNames: ciStatus.pendingNames },
    };
  }
  const failingNames = ciStatus.failures.map((f) => f.name).join(", ") || "unknown";
  if (assessment?.origin === "preexisting_main") {
    return {
      gateId: "ci_checks",
      status: "inconclusive",
      reason: `Pre-existing CI failure on base branch unrelated to PR diff (${failingNames})`,
      evidence: {
        headSha: ciStatus.headSha,
        origin: "preexisting_main",
        referencedFiles: assessment.referencedFiles,
      },
    };
  }
  return {
    gateId: "ci_checks",
    status: "fail",
    reason: `GitHub Actions CI failed (${failingNames})${retriesUsed > 0 ? ` after ${retriesUsed} retry attempt(s)` : ""}`,
    evidence: {
      headSha: ciStatus.headSha,
      failures: ciStatus.failures.map((f) => ({ name: f.name, conclusion: f.conclusion, htmlUrl: f.htmlUrl })),
    },
  };
}

function formatPythagorasFeedback(params: {
  gates: readonly GateResult[];
  failureOutput?: string;
  diff: string;
}): string {
  const failedLines = params.gates
    .filter((g) => g.status !== "pass")
    .map((g) => `- ${g.gateId} [${g.status}]: ${g.reason}`);
  return [
    ...failedLines,
    ...(params.failureOutput?.trim()
      ? ["", "Test / lint / build output (tail):", params.failureOutput.trim()]
      : []),
    ...(params.diff.trim()
      ? ["", "Current worktree git diff:", params.diff.trim()]
      : []),
  ].join("\n");
}

/** Builds the linear 11-step Omega workflow definition for one issue. */
export function buildIssueWorkflowDefinition(): AgentWorkflow {
  return defineWorkflow({
    id: WORKFLOW_ID,
    name: "Vegapunk Per-Issue Remediation Workflow",
    steps: [
      inputStep(),
      toolStep("claim", "vp_claim", {
        arguments: {
          issue: "{{input.issue}}",
          shiftId: "{{input.shiftId}}",
          attempt: "{{input.attempt}}",
          priorState: "{{input.priorState}}",
        },
      }),
      toolStep("prepare_wt", "vp_prepare_wt", {
        arguments: {
          issueKey: "{{input.issue.key}}",
          baseRef: "{{input.baseRef}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("fix", "vp_fix", {
        arguments: {
          issue: "{{input.issue}}",
          worktree: "{{nodes.prepare_wt.content.worktree}}",
          attempt: "{{input.attempt}}",
          initialFeedback: "{{input.initialFeedback}}",
        },
      }),
      toolStep("local_checks", "vp_local_checks", {
        arguments: {
          issue: "{{input.issue}}",
          worktree: "{{nodes.prepare_wt.content.worktree}}",
          beforeSummary: "{{nodes.prepare_wt.content.beforeSummary}}",
          beforeError: "{{nodes.prepare_wt.content.beforeError}}",
          fixOk: "{{nodes.fix.content.ok}}",
          fixSummary: "{{nodes.fix.content.summary}}",
          policy: "{{input.policy}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("commit_push", "vp_commit_push", {
        arguments: {
          issue: "{{input.issue}}",
          worktree: "{{nodes.prepare_wt.content.worktree}}",
          localPassed: "{{nodes.local_checks.content.localPassed}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("open_pr", "vp_open_pr", {
        arguments: {
          issue: "{{input.issue}}",
          shiftId: "{{input.shiftId}}",
          branch: "{{nodes.commit_push.content.branch}}",
          localPassed: "{{nodes.local_checks.content.localPassed}}",
          fixSummary: "{{nodes.local_checks.content.latestFixSummary}}",
          localGates: "{{nodes.local_checks.content.gates}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("sonar_gate", "vp_sonar_gate", {
        arguments: {
          issue: "{{input.issue}}",
          worktree: "{{nodes.prepare_wt.content.worktree}}",
          prNumber: "{{nodes.open_pr.content.prNumber}}",
          branch: "{{nodes.commit_push.content.branch}}",
          commitSha: "{{nodes.commit_push.content.commitSha}}",
          beforeSummary: "{{nodes.prepare_wt.content.beforeSummary}}",
          beforeError: "{{nodes.prepare_wt.content.beforeError}}",
          localPassed: "{{nodes.local_checks.content.localPassed}}",
          localGates: "{{nodes.local_checks.content.gates}}",
          policy: "{{input.policy}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("decide", "vp_decide", {
        arguments: {
          issue: "{{input.issue}}",
          gates: "{{nodes.sonar_gate.content.gates}}",
          policy: "{{input.policy}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("merge_or_queue", "vp_merge_or_queue", {
        arguments: {
          issue: "{{input.issue}}",
          decision: "{{nodes.decide.content}}",
          gates: "{{nodes.sonar_gate.content.gates}}",
          prNumber: "{{nodes.open_pr.content.prNumber}}",
          prUrl: "{{nodes.open_pr.content.prUrl}}",
          branch: "{{nodes.commit_push.content.branch}}",
          commitSha: "{{nodes.sonar_gate.content.commitSha}}",
          sonarUrl: "{{nodes.sonar_gate.content.sonarUrl}}",
          localPassed: "{{nodes.local_checks.content.localPassed}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("record", "vp_record", {
        arguments: {
          issue: "{{input.issue}}",
          outcome: "{{nodes.merge_or_queue.content}}",
          costUsd: "{{nodes.fix.content.costUsd}}",
          retryCostUsd: "{{nodes.local_checks.content.retryCostUsd}}",
          ciRetryCostUsd: "{{nodes.sonar_gate.content.ciRetryCostUsd}}",
          attempt: "{{input.attempt}}",
        },
      }),
      outputStep("final", { inputFrom: "nodes.record.content" }),
    ],
  }).workflow;
}

/** Creates the deterministic + satellite-scoped ToolRegistry for the 10 active issue workflow steps. */
export function createIssueToolRegistry(deps: IssueWorkflowDeps): ToolRegistry {
  const { ports, ledger, york } = deps;
  const registry = new ToolRegistry();
  const crewRuntime = new VegapunkSatelliteRuntime(deps.fixerModelId);
  const pollIntervalMs = deps.gatePollIntervalMs ?? 5_000;
  // Spike S3 measured ~1m via SonarCloud Automatic Analysis; 36x5s = 3m gives safe headroom.
  const pollMaxAttempts = deps.gatePollMaxAttempts ?? 36;
  const stepDelayMs = Math.max(0, deps.stepDelayMs ?? 0);

  const emitStepStarted = (issueKey: string, stepId: string, attempt: number) => {
    ledger.append({
      subject: `${issueKey}:${stepId}`,
      attempt,
      agent: "system",
      type: "step_started",
      issueKey,
      message: `Step ${stepId} started for ${issueKey}`,
      data: { stepId },
    });
  };

  const emitStepCompleted = async (issueKey: string, stepId: string, attempt: number) => {
    ledger.append({
      subject: `${issueKey}:${stepId}`,
      attempt,
      agent: "system",
      type: "step_completed",
      issueKey,
      message: `Step ${stepId} completed for ${issueKey}`,
      data: { stepId },
    });
    if (stepDelayMs > 0) {
      await ports.clock.sleep(stepDelayMs);
    }
  };

  const emitHandoff = (
    issueKey: string,
    attempt: number,
    fromAgent: SatelliteAgentId,
    toAgent: SatelliteAgentId,
    reason: string
  ) => {
    ledger.append({
      subject: `${issueKey}:${fromAgent}->${toAgent}`,
      attempt,
      agent: fromAgent,
      type: "agent_handoff",
      issueKey,
      message: `${fromAgent} -> ${toAgent}: ${reason}`,
      data: { fromAgent, toAgent, reason },
    });
  };

  const recordAuxLlmSpend = (
    agent: SatelliteAgentId,
    issueKey: string,
    attempt: number,
    costUsd: number
  ) => {
    if (!(costUsd > 0)) {
      return;
    }
    const snap = york.recordLlmSpend(costUsd, ports.clock.now());
    ledger.append({
      subject: `${issueKey}:${agent}:budget`,
      attempt,
      agent: "york",
      type: "budget_update",
      issueKey,
      message: `York recorded $${costUsd.toFixed(4)} auxiliary LLM spend from ${agent} ($${snap.usdSpent.toFixed(4)}/$${snap.maxUsd})`,
      data: {
        sourceAgent: agent,
        usdSpent: snap.usdSpent,
        tirionRuns: snap.tirionRuns,
      },
      evidence: { costUsd },
    });
  };

  const verifyWorktreeWithLocalGates = async (params: {
    issue: SonarIssue;
    worktree: string;
    policy: Policy;
    beforeSummary: TestRunSummary | null;
    beforeError: string | null;
    runAttempt: number;
    okToCheck: boolean;
    summaryText: string;
  }): Promise<{
    localPassed: boolean;
    gates: GateResult[];
    hasInconclusive: boolean;
    beforeSummary: TestRunSummary | null;
    failureOutput?: string;
  }> => {
    const { issue, worktree, policy, beforeError, runAttempt, okToCheck, summaryText } = params;
    let before = params.beforeSummary;
    if (!okToCheck) {
      const failedGate: GateResult = {
        gateId: "fixer_completed",
        status: "fail",
        reason: summaryText,
        evidence: {},
      };
      ledger.append({
        subject: `${issue.key}:fixer_completed`,
        attempt: runAttempt,
        agent: "pythagoras",
        type: "gate_result",
        issueKey: issue.key,
        message: `Gate fixer_completed failed for ${issue.key}: ${summaryText}`,
        data: { gate: failedGate },
      });
      return { localPassed: false, gates: [failedGate], hasInconclusive: false, beforeSummary: before };
    }

    if (beforeError) {
      const inconclusiveGate: GateResult = {
        gateId: "tests_green",
        status: "inconclusive",
        reason: `Baseline test run failed to execute cleanly: ${beforeError}`,
        evidence: { phase: "before", error: beforeError },
      };
      ledger.append({
        subject: `${issue.key}:tests_green`,
        attempt: runAttempt,
        agent: "pythagoras",
        type: "gate_result",
        issueKey: issue.key,
        message: `Gate tests_green: inconclusive (${inconclusiveGate.reason})`,
        data: { gate: inconclusiveGate },
      });
      return { localPassed: false, gates: [inconclusiveGate], hasInconclusive: true, beforeSummary: before };
    }

    let testsGate: GateResult;
    let after: TestRunSummary | undefined;
    try {
      await normalizeModifiedWorktreeFiles(worktree, policy.allowedFileExtensions);
      before ??= await ports.testRunner.run(worktree, "before");
      after = await ports.testRunner.run(worktree, "after");
      const noRegression = after.passed && after.failed <= before.failed;
      testsGate = {
        gateId: "tests_green",
        status: noRegression ? "pass" : "fail",
        reason: noRegression
          ? `Tests passed (${after.total - after.failed}/${after.total})`
          : `Tests failed (${after.failed} failed after edit vs ${before.failed} before)`,
        evidence: { before, after },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      testsGate = {
        gateId: "tests_green",
        status: "inconclusive",
        reason: `After-edit test run failed to execute cleanly: ${msg}`,
        evidence: { phase: "after", error: msg },
      };
    }

    const scopeGate: GateResult = deps.localScopeGate
      ? await deps.localScopeGate.run({ issue, worktree, prNumber: 0, policy })
      : {
          gateId: "scope_ok",
          status: "pass",
          reason: `Changes scoped to ${issue.file}`,
          evidence: { expectedFile: issue.file },
        };

    const localCorePassed = testsGate.status === "pass" && scopeGate.status === "pass";
    const extraGates = deps.extraGates ?? [];
    const extraResults: GateResult[] = [];

    if (localCorePassed && extraGates.length > 0) {
      emitHandoff(
        issue.key,
        runAttempt,
        "pythagoras",
        extraGates.some((g) => g.id === "adversarial_check") ? "lilith" : "pythagoras",
        "Local tests & scope green; handing off for adversarial diff review before push"
      );
      for (const extraGate of extraGates) {
        const res = await extraGate.run({ issue, worktree, prNumber: 0, policy });
        extraResults.push(res);
        const gateCost = res.evidence?.costUsd;
        if (typeof gateCost === "number" && gateCost > 0) {
          recordAuxLlmSpend(
            res.gateId === "adversarial_check" ? "lilith" : "pythagoras",
            issue.key,
            runAttempt,
            gateCost
          );
        }
      }
    }

    const attemptGates = [testsGate, scopeGate, ...extraResults];
    const readyForPr = localCorePassed && !extraResults.some((g) => g.status === "fail");
    for (const gate of [testsGate, scopeGate]) {
      ledger.append({
        subject: `${issue.key}:${gate.gateId}`,
        attempt: runAttempt,
        agent: "pythagoras",
        type: "gate_result",
        issueKey: issue.key,
        ...(readyForPr && extraResults.length === 0 && gate.gateId === "scope_ok"
          ? { state: "VERIFIED" as const }
          : {}),
        message: `Gate ${gate.gateId}: ${gate.status} (${gate.reason})`,
        data: { gate },
        ...(before && after
          ? {
              evidence: {
                testsBefore: `${before.total - before.failed}/${before.total}`,
                testsAfter: `${after.total - after.failed}/${after.total}`,
              },
            }
          : {}),
      });
    }
    for (let idx = 0; idx < extraResults.length; idx += 1) {
      const gate = extraResults[idx]!;
      const isLastExtra = idx === extraResults.length - 1;
      ledger.append({
        subject: `${issue.key}:${gate.gateId}`,
        attempt: runAttempt,
        agent: gate.gateId === "adversarial_check" ? "lilith" : "pythagoras",
        type: "gate_result",
        issueKey: issue.key,
        ...(readyForPr && isLastExtra ? { state: "VERIFIED" as const } : {}),
        message: `Gate ${gate.gateId}: ${gate.status} (${gate.reason})`,
        data: { gate },
      });
    }

    return {
      localPassed: readyForPr,
      gates: attemptGates,
      hasInconclusive: attemptGates.some((g) => g.status === "inconclusive"),
      beforeSummary: before,
      failureOutput: after?.failureOutput,
    };
  };

  const pollPrSonarAndCi = async (prNumber: number): Promise<{
    gateStatus: PullRequestGateStatus;
    gateQueryError?: string;
    ciStatus?: PullRequestCiStatus;
  }> => {
    let gateStatus: PullRequestGateStatus;
    let gateQueryError: string | undefined;
    try {
      gateStatus = await ports.quality.pullRequestGate(prNumber);
    } catch (err) {
      gateQueryError = err instanceof Error ? err.message : String(err);
      gateStatus = { status: "PENDING", resolvedIssueKeys: [], newIssueKeys: [] };
    }
    let ciStatus = ports.scm.pullRequestCiStatus
      ? await ports.scm.pullRequestCiStatus(prNumber).catch(() => undefined)
      : undefined;

    for (let poll = 1; poll < pollMaxAttempts; poll += 1) {
      const sonarPending =
        !gateQueryError && (gateStatus.status === "PENDING" || gateStatus.status === "NONE");
      const ciPending =
        ciStatus?.status === "PENDING" || (ciStatus?.status === "NONE" && poll <= 2);
      if (!sonarPending && !ciPending) {
        break;
      }
      await ports.clock.sleep(pollIntervalMs);
      if (sonarPending) {
        try {
          gateStatus = await ports.quality.pullRequestGate(prNumber);
        } catch (err) {
          gateQueryError = err instanceof Error ? err.message : String(err);
        }
      }
      if (ciPending && ports.scm.pullRequestCiStatus) {
        ciStatus = await ports.scm.pullRequestCiStatus(prNumber).catch(() => ciStatus);
      }
    }
    return { gateStatus, gateQueryError, ciStatus };
  };

  const registerStepTool = <TInput>(
    owner: SatelliteAgentId,
    name: string,
    description: string,
    inputSchema: Record<string, string>,
    fn: (input: TInput) => unknown | Promise<unknown>
  ) => {
    const stepTool = tool({
      name,
      description,
      inputSchema,
      execute: async (raw: JsonObject): Promise<JsonValue> =>
        (await fn(raw as unknown as TInput)) as JsonValue,
    });
    crewRuntime.registerStepTool(owner, stepTool);
    registry.register(
      tool({
        name,
        description,
        inputSchema,
        execute: async (raw: JsonObject): Promise<JsonValue> =>
          crewRuntime.invoke<JsonValue>(owner, name, raw as Record<string, unknown>),
      })
    );
  };

  registerStepTool<{ issue: SonarIssue; attempt: number; priorState?: string }>(
    "shaka",
    "vp_claim",
    "Claim an issue idempotently and record CLAIMED state.",
    { issue: "object", shiftId: "string", attempt: "number", priorState: "string" },
    async ({ issue, attempt, priorState }) => {
      maybeInjectCrash("claim", "before", issue.key);
      emitStepStarted(issue.key, "claim", attempt);
      const fromState: IssueState = priorState === "REJECTED" ? "REJECTED" : "QUEUED";
      assertTransition(fromState, "CLAIMED", "shaka");
      const isReclaim = fromState === "REJECTED";
      ledger.append({
        subject: issue.key,
        attempt,
        agent: "shaka",
        type: "issue_claimed",
        issueKey: issue.key,
        state: "CLAIMED",
        message: isReclaim
          ? `Shaka reclaimed rejected ${issue.key} (${issue.severity} ${issue.type}) for retry with past-mistake lessons`
          : `Shaka claimed ${issue.key} (${issue.severity} ${issue.type})`,
        data: {
          rule: issue.rule,
          type: issue.type,
          severity: issue.severity,
          file: issue.file,
          effortMinutes: issue.effortMinutes,
          issueMessage: issue.message,
          ...(isReclaim ? { reclaimedFrom: "REJECTED" } : {}),
        },
      });
      emitHandoff(
        issue.key,
        attempt,
        "shaka",
        "edison",
        isReclaim
          ? `Reclaimed ${issue.key} (${issue.rule}) during patrol; sending prior rejection lessons to Edison`
          : `Triaged ${issue.rule} (${issue.effortMinutes}m debt); assigning isolated worktree fix`
      );
      await emitStepCompleted(issue.key, "claim", attempt);
      maybeInjectCrash("claim", "after", issue.key);
      return { claimed: true, state: "CLAIMED" satisfies IssueState };
    }
  );

  registerStepTool<{ issueKey: string; baseRef: string; attempt: number }>(
    "edison",
    "vp_prepare_wt",
    "Prepare an isolated git worktree and capture baseline test summary before edits.",
    { issueKey: "string", baseRef: "string", attempt: "number" },
    async ({ issueKey, baseRef, attempt }) => {
      maybeInjectCrash("prepare_wt", "before", issueKey);
      emitStepStarted(issueKey, "prepare_wt", attempt);
      const worktree = await ports.worktree.prepare(issueKey, baseRef);
      let beforeSummary: TestRunSummary | null = null;
      let beforeError: string | null = null;
      try {
        beforeSummary = await ports.testRunner.run(worktree, "before");
      } catch (err) {
        beforeError = err instanceof Error ? err.message : String(err);
      }
      await emitStepCompleted(issueKey, "prepare_wt", attempt);
      maybeInjectCrash("prepare_wt", "after", issueKey);
      return { worktree, beforeSummary, beforeError };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    worktree: string;
    attempt: number;
    initialFeedback?: string;
  }>(
    "edison",
    "vp_fix",
    "Invoke Edison (Tirion) in the isolated worktree.",
    { issue: "object", worktree: "string", attempt: "number", initialFeedback: "string" },
    async ({ issue, worktree, attempt, initialFeedback }) => {
      maybeInjectCrash("fix", "before", issue.key);
      emitStepStarted(issue.key, "fix", attempt);
      const branch = `vegapunk/${issue.key}`;
      const existingPr = await ports.scm.findPullRequest(branch);
      if (existingPr && existingPr.state === "open") {
        await emitStepCompleted(issue.key, "fix", attempt);
        return {
          ok: true,
          summary: `Reusing existing PR #${existingPr.number} branch ${branch}`,
          costUsd: 0,
        };
      }

      if (!york.canRunFixer(ports.clock.now())) {
        await emitStepCompleted(issue.key, "fix", attempt);
        return {
          ok: false,
          summary: york.snapshot(ports.clock.now()).stoppedReason ?? "Budget exhausted",
          costUsd: 0,
        };
      }

      assertTransition("CLAIMED", "FIXING", "edison");
      ledger.append({
        subject: issue.key,
        attempt,
        agent: "edison",
        type: "fix_started",
        issueKey: issue.key,
        state: "FIXING",
        message: `Edison started Tirion fix for ${issue.key}`,
      });

      const cleanedInitialFeedback =
        typeof initialFeedback === "string" &&
        initialFeedback.trim().length > 0 &&
        !initialFeedback.includes("{{input.")
          ? initialFeedback.trim()
          : "";
      const memoryLessons =
        deps.memory && deps.projectKey
          ? await deps.memory.getRecentConflictLessons({
              projectKey: deps.projectKey,
              rule: issue.rule,
              baseModel: deps.fixerModelId ?? "default",
              now: ports.clock.now(),
            })
          : [];
      const feedbackParts: string[] = [];
      if (cleanedInitialFeedback) {
        feedbackParts.push(cleanedInitialFeedback);
      }
      if (
        memoryLessons.length > 0 &&
        !cleanedInitialFeedback.includes("Omega Memory Rule Conflicts")
      ) {
        feedbackParts.push(
          `Past Conflict Lessons for ${issue.rule} (Omega Negative Learning Store):\n${memoryLessons
            .map((m) => `- ${m}`)
            .join("\n")}`
        );
      }
      const combinedFeedback = feedbackParts.join("\n\n").trim();

      const res = await ports.fixer.fix({
        issue,
        worktree,
        attempt,
        ...(combinedFeedback ? { feedback: combinedFeedback } : {}),
      });
      const costUsd = res.costUsd ?? 0;
      const budgetSnap = york.recordFixerRun(costUsd, ports.clock.now());
      ledger.append({
        subject: `${issue.key}:budget`,
        attempt,
        agent: "york",
        type: "budget_update",
        issueKey: issue.key,
        message: `York recorded $${costUsd.toFixed(4)} (${budgetSnap.tirionRuns}/${budgetSnap.maxTirionRuns} runs)`,
        data: {
          usdSpent: budgetSnap.usdSpent,
          tirionRuns: budgetSnap.tirionRuns,
        },
        evidence: { costUsd },
      });

      if (res.ok) {
        assertTransition("FIXING", "FIXED_LOCAL", "edison");
        ledger.append({
          subject: issue.key,
          attempt,
          agent: "edison",
          type: "fix_produced",
          issueKey: issue.key,
          state: "FIXED_LOCAL",
          message: `Edison produced local fix for ${issue.key}: ${res.summary}`,
          evidence: { costUsd },
        });
        emitHandoff(
          issue.key,
          attempt,
          "edison",
          "pythagoras",
          "Worktree edit ready; handing off for Docker tests and scope check"
        );
      }

      await emitStepCompleted(issue.key, "fix", attempt);
      maybeInjectCrash("fix", "after", issue.key);
      return {
        ok: res.ok,
        summary: res.summary,
        costUsd,
        patchPath: res.patchPath ?? null,
      };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    worktree: string;
    beforeSummary?: TestRunSummary | null;
    beforeError?: string | null;
    fixOk: boolean;
    fixSummary: string;
    policy: Policy;
    attempt: number;
  }>(
    "pythagoras",
    "vp_local_checks",
    "Run Pythagoras after-edit tests and scope gate checks.",
    {
      issue: "object",
      worktree: "string",
      beforeSummary: "object",
      beforeError: "string",
      fixOk: "boolean",
      fixSummary: "string",
      policy: "object",
      attempt: "number",
    },
    async ({
      issue,
      worktree,
      beforeSummary = null,
      beforeError = null,
      fixOk,
      fixSummary,
      policy,
      attempt,
    }) => {
      maybeInjectCrash("local_checks", "before", issue.key);
      emitStepStarted(issue.key, "local_checks", attempt);

      let before = beforeSummary;
      const maxFixAttempts = policy.maxFixAttempts ?? 3;
      const maxLocalAttempt = attempt + maxFixAttempts - 1;
      let currentAttempt = attempt;
      let latestFixSummary = fixSummary;
      let retryCostUsd = 0;

      let check = await verifyWorktreeWithLocalGates({
        issue,
        worktree,
        policy,
        beforeSummary: before,
        beforeError,
        runAttempt: currentAttempt,
        okToCheck: fixOk,
        summaryText: fixSummary,
      });
      before = check.beforeSummary;

      while (
        !check.localPassed &&
        !check.hasInconclusive &&
        currentAttempt < maxLocalAttempt &&
        york.canRunFixer(ports.clock.now())
      ) {
        const scopeFailed = check.gates.some(
          (g) => g.gateId === "scope_ok" && g.status === "fail"
        );
        const diffBeforeRetry = await readWorktreeDiffSafe(worktree);
        const rawFeedbackBase = formatPythagorasFeedback({
          gates: check.gates,
          failureOutput: check.failureOutput,
          diff: diffBeforeRetry,
        });
        const errorSnippets = extractErrorLineSnippets(worktree, check.failureOutput);
        const rawFeedback = errorSnippets
          ? `${rawFeedbackBase}\n\n${errorSnippets}`
          : rawFeedbackBase;
        let synthesizedHint: string | null = null;
        if (deps.pythagorasFeedbackSynthesizer) {
          const synth = await deps.pythagorasFeedbackSynthesizer({
            issue,
            failureSummary: rawFeedback,
          });
          synthesizedHint = synth.hint;
          recordAuxLlmSpend("pythagoras", issue.key, currentAttempt, synth.costUsd);
        }
        const feedback = synthesizedHint
          ? `Pythagoras diagnosis: ${synthesizedHint}\n\n${rawFeedback}`
          : rawFeedback;

        if (scopeFailed) {
          await ports.worktree.reset(issue.key).catch(() => undefined);
        }

        currentAttempt += 1;
        emitHandoff(
          issue.key,
          currentAttempt,
          "pythagoras",
          "edison",
          `Checks failed (${check.gates.filter((g) => g.status !== "pass").map((g) => g.gateId).join(", ")}); returning diagnostics for retry ${currentAttempt}/${maxLocalAttempt}`
        );
        ledger.append({
          subject: issue.key,
          attempt: currentAttempt,
          agent: "edison",
          type: "fix_started",
          issueKey: issue.key,
          state: "FIXING",
          message: `Edison retrying Tirion fix for ${issue.key} (attempt ${currentAttempt}/${maxLocalAttempt}) with Pythagoras feedback`,
        });

        const retryRes = await ports.fixer.fix({
          issue,
          worktree,
          attempt: currentAttempt,
          feedback,
        });
        const runCost = retryRes.costUsd ?? 0;
        retryCostUsd = Number((retryCostUsd + runCost).toFixed(6));
        const budgetSnap = york.recordFixerRun(runCost, ports.clock.now());
        ledger.append({
          subject: `${issue.key}:budget`,
          attempt: currentAttempt,
          agent: "york",
          type: "budget_update",
          issueKey: issue.key,
          message: `York recorded $${runCost.toFixed(4)} (${budgetSnap.tirionRuns}/${budgetSnap.maxTirionRuns} runs)`,
          data: {
            usdSpent: budgetSnap.usdSpent,
            tirionRuns: budgetSnap.tirionRuns,
          },
          evidence: { costUsd: runCost },
        });

        latestFixSummary = retryRes.summary;
        if (retryRes.ok) {
          ledger.append({
            subject: issue.key,
            attempt: currentAttempt,
            agent: "edison",
            type: "fix_produced",
            issueKey: issue.key,
            state: "FIXED_LOCAL",
            message: `Edison produced retry fix #${currentAttempt} for ${issue.key}: ${retryRes.summary}`,
            evidence: { costUsd: runCost },
          });
        }

        check = await verifyWorktreeWithLocalGates({
          issue,
          worktree,
          policy,
          beforeSummary: before,
          beforeError,
          runAttempt: currentAttempt,
          okToCheck: retryRes.ok,
          summaryText: retryRes.summary,
        });
        before = check.beforeSummary;
        if (!retryRes.ok) {
          break;
        }
      }

      if (check.localPassed) {
        const finalReviewer = (deps.extraGates ?? []).some((g) => g.id === "adversarial_check")
          ? "lilith"
          : "pythagoras";
        emitHandoff(
          issue.key,
          attempt,
          finalReviewer,
          "atlas",
          "Local tests, scope_ok & adversarial review cleared; handing off to Atlas for branch push & PR"
        );
      }
      await emitStepCompleted(issue.key, "local_checks", attempt);
      maybeInjectCrash("local_checks", "after", issue.key);
      return {
        localPassed: check.localPassed,
        gates: check.gates,
        retryCostUsd,
        latestFixSummary,
      };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    worktree: string;
    localPassed: boolean;
    attempt: number;
  }>(
    "atlas",
    "vp_commit_push",
    "Push fix branch idempotently if local checks passed.",
    {
      issue: "object",
      worktree: "string",
      localPassed: "boolean",
      attempt: "number",
    },
    async ({ issue, worktree, localPassed, attempt }) => {
      maybeInjectCrash("commit_push", "before", issue.key);
      emitStepStarted(issue.key, "commit_push", attempt);
      const branch = `vegapunk/${issue.key}`;
      if (!localPassed) {
        await emitStepCompleted(issue.key, "commit_push", attempt);
        maybeInjectCrash("commit_push", "after", issue.key);
        return { branch, commitSha: null };
      }
      const existing = await ports.scm.findPullRequest(branch);
      if (existing && existing.state === "open") {
        await emitStepCompleted(issue.key, "commit_push", attempt);
        maybeInjectCrash("commit_push", "after", issue.key);
        return { branch, commitSha: "existing-pr-branch" };
      }
      const { commitSha } = await ports.scm.pushBranch(worktree, branch);
      await emitStepCompleted(issue.key, "commit_push", attempt);
      maybeInjectCrash("commit_push", "after", issue.key);
      return { branch, commitSha };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    shiftId: string;
    branch: string;
    localPassed: boolean;
    fixSummary: string;
    localGates: GateResult[];
    attempt: number;
  }>(
    "atlas",
    "vp_open_pr",
    "Idempotently find or open PR for the issue branch.",
    {
      issue: "object",
      shiftId: "string",
      branch: "string",
      localPassed: "boolean",
      fixSummary: "string",
      localGates: "array",
      attempt: "number",
    },
    async ({ issue, shiftId, branch, localPassed, fixSummary, localGates, attempt }) => {
      maybeInjectCrash("open_pr", "before", issue.key);
      emitStepStarted(issue.key, "open_pr", attempt);

      if (!localPassed) {
        await emitStepCompleted(issue.key, "open_pr", attempt);
        maybeInjectCrash("open_pr", "after", issue.key);
        return { prNumber: null, prUrl: null };
      }

      const existing = await ports.scm.findPullRequest(branch);
      const pr =
        (existing && existing.state === "open" ? existing : null) ??
        (await ports.scm.openPullRequest(
          branch,
          `fix(${issue.key}): ${issue.message.slice(0, 72)}`,
          formatPrBody({
            issue,
            shiftId,
            fixSummary,
            gateResults: localGates,
          })
        ));

      ledger.append({
        subject: issue.key,
        attempt,
        agent: "atlas",
        type: "pr_opened",
        issueKey: issue.key,
        state: "PR_OPEN",
        message: `Atlas opened PR #${pr.number} for ${issue.key}`,
        evidence: { branch, prUrl: pr.url },
      });
      emitHandoff(
        issue.key,
        attempt,
        "atlas",
        "pythagoras",
        `PR #${pr.number} ready; handing off for SonarQube PR gate verification`
      );

      await emitStepCompleted(issue.key, "open_pr", attempt);
      maybeInjectCrash("open_pr", "after", issue.key);
      return { prNumber: pr.number, prUrl: pr.url };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    worktree: string;
    prNumber: number | null;
    branch?: string;
    commitSha?: string | null;
    beforeSummary?: TestRunSummary | null;
    beforeError?: string | null;
    localPassed: boolean;
    localGates: GateResult[];
    policy: Policy;
    attempt: number;
  }>(
    "pythagoras",
    "vp_sonar_gate",
    "Poll SonarQube PR quality gate and GitHub Actions CI checks, retrying CI failures automatically when attributable to the PR.",
    {
      issue: "object",
      worktree: "string",
      prNumber: "number",
      branch: "string",
      commitSha: "string",
      beforeSummary: "object",
      beforeError: "string",
      localPassed: "boolean",
      localGates: "array",
      policy: "object",
      attempt: "number",
    },
    async ({
      issue,
      worktree,
      prNumber,
      branch = `vegapunk/${issue.key}`,
      commitSha = null,
      beforeSummary = null,
      beforeError = null,
      localPassed,
      localGates,
      policy,
      attempt,
    }) => {
      maybeInjectCrash("sonar_gate", "before", issue.key);
      emitStepStarted(issue.key, "sonar_gate", attempt);

      if (!localPassed || prNumber === null) {
        await emitStepCompleted(issue.key, "sonar_gate", attempt);
        maybeInjectCrash("sonar_gate", "after", issue.key);
        return { gates: localGates, sonarUrl: null, commitSha, ciRetryCostUsd: 0 };
      }

      const maxPrCiRetries = policy.maxPrCiRetries ?? 2;
      let latestLocalGates = localGates;
      let latestLocalPassed: boolean = localPassed;
      let latestCommitSha = commitSha;
      let before = beforeSummary;
      let ciRetryCount = 0;
      let ciRetryCostUsd = 0;
      let assessment: CiFailureAssessment | undefined;

      let { gateStatus, gateQueryError, ciStatus } = await pollPrSonarAndCi(prNumber);

      while (ciStatus?.status === "FAIL") {
        const [mainHealth, changedFiles] = await Promise.all([
          ports.scm.mainStatus().catch(() => ({ ciGreen: true, sonarGateOk: true })),
          readChangedFilesSafe(worktree, issue.file),
        ]);
        assessment = assessCiFailureOrigin({
          issueFile: issue.file,
          changedFiles,
          mainCiGreen: mainHealth.ciGreen,
          failures: ciStatus.failures,
        });
        if (!assessment.fixable || ciRetryCount >= maxPrCiRetries || !york.canRunFixer(ports.clock.now())) {
          break;
        }

        ciRetryCount += 1;
        const diff = await readWorktreeDiffSafe(worktree);
        const rawFeedback = buildCiFailureFeedback({
          failures: ciStatus.failures,
          diff,
          attemptNumber: ciRetryCount,
        });
        let synthesizedHint: string | null = null;
        if (deps.pythagorasFeedbackSynthesizer) {
          const synth = await deps.pythagorasFeedbackSynthesizer({
            issue,
            failureSummary: rawFeedback,
          });
          synthesizedHint = synth.hint;
          recordAuxLlmSpend("pythagoras", issue.key, attempt + ciRetryCount, synth.costUsd);
        }
        const feedback = synthesizedHint
          ? `Pythagoras CI diagnosis: ${synthesizedHint}\n\n${rawFeedback}`
          : rawFeedback;

        emitHandoff(
          issue.key,
          attempt + ciRetryCount,
          "pythagoras",
          "edison",
          `GitHub Actions CI failed (${assessment.failingNames.join(", ")}); returning CI diagnostics for retry ${ciRetryCount}/${maxPrCiRetries}`
        );
        ledger.append({
          subject: issue.key,
          attempt: attempt + ciRetryCount,
          agent: "edison",
          type: "fix_started",
          issueKey: issue.key,
          state: "FIXING",
          message: `Edison retrying Tirion fix for ${issue.key} after PR #${prNumber} CI failure (CI retry ${ciRetryCount}/${maxPrCiRetries})`,
        });

        const retryRes = await ports.fixer.fix({
          issue,
          worktree,
          attempt: attempt + ciRetryCount,
          feedback,
        });
        const runCost = retryRes.costUsd ?? 0;
        ciRetryCostUsd = Number((ciRetryCostUsd + runCost).toFixed(6));
        const budgetSnap = york.recordFixerRun(runCost, ports.clock.now());
        ledger.append({
          subject: `${issue.key}:budget`,
          attempt: attempt + ciRetryCount,
          agent: "york",
          type: "budget_update",
          issueKey: issue.key,
          message: `York recorded $${runCost.toFixed(4)} (${budgetSnap.tirionRuns}/${budgetSnap.maxTirionRuns} runs)`,
          data: {
            usdSpent: budgetSnap.usdSpent,
            tirionRuns: budgetSnap.tirionRuns,
          },
          evidence: { costUsd: runCost },
        });

        if (retryRes.ok) {
          ledger.append({
            subject: issue.key,
            attempt: attempt + ciRetryCount,
            agent: "edison",
            type: "fix_produced",
            issueKey: issue.key,
            state: "FIXED_LOCAL",
            message: `Edison produced CI retry fix #${ciRetryCount} for ${issue.key}: ${retryRes.summary}`,
            evidence: { costUsd: runCost },
          });
        }

        const localCheck = await verifyWorktreeWithLocalGates({
          issue,
          worktree,
          policy,
          beforeSummary: before,
          beforeError,
          runAttempt: attempt + ciRetryCount,
          okToCheck: retryRes.ok,
          summaryText: retryRes.summary,
        });
        before = localCheck.beforeSummary;
        latestLocalGates = localCheck.gates;
        latestLocalPassed = localCheck.localPassed;

        if (!retryRes.ok || !localCheck.localPassed) {
          break;
        }

        const pushed = await ports.scm.pushBranch(worktree, branch);
        latestCommitSha = pushed.commitSha;
        emitHandoff(
          issue.key,
          attempt + ciRetryCount,
          "atlas",
          "pythagoras",
          `Pushed CI fix commit to ${branch} for PR #${prNumber}; re-polling SonarQube & GitHub Actions CI`
        );
        ({ gateStatus, gateQueryError, ciStatus } = await pollPrSonarAndCi(prNumber));
      }

      const sonarGateResult: GateResult = gateQueryError
        ? {
            gateId: "sonar_pr_gate",
            status: "inconclusive",
            reason: `SonarQube PR quality gate query errored: ${gateQueryError}`,
            evidence: { prNumber, error: gateQueryError },
          }
        : gateStatus.status === "OK"
          ? {
              gateId: "sonar_pr_gate",
              status: "pass",
              reason: "SonarQube PR quality gate is OK",
              evidence: { prNumber, url: gateStatus.url },
            }
          : gateStatus.status === "ERROR"
            ? {
                gateId: "sonar_pr_gate",
                status: "fail",
                reason: "SonarQube PR quality gate is ERROR",
                evidence: { prNumber, url: gateStatus.url },
              }
            : {
                gateId: "sonar_pr_gate",
                status: "inconclusive",
                reason: `SonarQube PR quality gate status is ${gateStatus.status}`,
                evidence: { prNumber, url: gateStatus.url },
              };

      const explicitMatch = gateStatus.resolvedIssueKeys.includes(issue.key);
      // SonarCloud PR analysis evaluates only changed lines and returns [] for resolved baseline issues
      // until after merge; when quality gate is OK with 0 new issues and scoped local checks passed,
      // treat an empty resolvedIssueKeys list as PR-verified unless other explicit keys conflict.
      const prVerifiedNoExplicitMismatch =
        gateStatus.status === "OK" &&
        gateStatus.newIssueKeys.length === 0 &&
        gateStatus.resolvedIssueKeys.length === 0 &&
        latestLocalPassed;

      const issueResolvedResult: GateResult =
        gateStatus.newIssueKeys.length > 0
          ? {
              gateId: "issue_resolved",
              status: "fail",
              reason: `Introduced new SonarQube issues: ${gateStatus.newIssueKeys.join(", ")}`,
              evidence: { newIssueKeys: gateStatus.newIssueKeys },
            }
          : gateStatus.status === "OK" && (explicitMatch || prVerifiedNoExplicitMismatch)
            ? {
                gateId: "issue_resolved",
                status: "pass",
                reason: explicitMatch
                  ? `Issue ${issue.key} resolved with 0 new issues`
                  : `SonarCloud PR #${prNumber} quality gate OK with 0 new issues on scoped edit (${issue.file})`,
                evidence: {
                  resolvedIssueKeys: gateStatus.resolvedIssueKeys,
                  newIssueKeys: gateStatus.newIssueKeys,
                },
              }
            : {
                gateId: "issue_resolved",
                status: "inconclusive",
                reason: `Could not confirm ${issue.key} resolution on PR #${prNumber}`,
                evidence: { resolvedIssueKeys: gateStatus.resolvedIssueKeys },
              };

      const ciGateResult = buildCiGateResult(ciStatus, assessment, ciRetryCount);
      const prGates = ciGateResult
        ? [sonarGateResult, issueResolvedResult, ciGateResult]
        : [sonarGateResult, issueResolvedResult];
      const allGates = [...latestLocalGates, ...prGates];

      for (const g of prGates) {
        ledger.append({
          subject: `${issue.key}:${g.gateId}`,
          attempt: attempt + ciRetryCount,
          agent: "pythagoras",
          type: "gate_result",
          issueKey: issue.key,
          message: `Gate ${g.gateId}: ${g.status} (${g.reason})`,
          data: { gate: g },
          ...(gateStatus.url && g.gateId !== "ci_checks" ? { evidence: { sonarUrl: gateStatus.url } } : {}),
        });
      }

      emitHandoff(
        issue.key,
        attempt + ciRetryCount,
        "pythagoras",
        "york",
        "SonarQube & CI PR evidence collected; handing off to York for policy disposition"
      );

      await emitStepCompleted(issue.key, "sonar_gate", attempt);
      maybeInjectCrash("sonar_gate", "after", issue.key);
      return {
        gates: allGates,
        sonarUrl: gateStatus.url ?? null,
        commitSha: latestCommitSha,
        ciRetryCostUsd,
      };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    gates: GateResult[];
    policy: Policy;
    attempt: number;
  }>(
    "york",
    "vp_decide",
    "Pure deterministic merge decision via contract decide().",
    {
      issue: "object",
      gates: "array",
      policy: "object",
      attempt: "number",
    },
    async ({ issue, gates, policy, attempt }) => {
      maybeInjectCrash("decide", "before", issue.key);
      emitStepStarted(issue.key, "decide", attempt);
      const outcome = decide(gates, policy, issue);
      emitHandoff(
        issue.key,
        attempt,
        "york",
        outcome.decision === "MERGE" ? "atlas" : "shaka",
        `Policy verdict: ${outcome.decision}`
      );
      await emitStepCompleted(issue.key, "decide", attempt);
      maybeInjectCrash("decide", "after", issue.key);
      return outcome;
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    decision: DecisionOutcome;
    gates?: GateResult[];
    prNumber: number | null;
    prUrl: string | null;
    branch: string;
    commitSha: string | null;
    sonarUrl: string | null;
    localPassed: boolean;
    attempt: number;
  }>(
    "atlas",
    "vp_merge_or_queue",
    "Idempotently merge or label PR according to deterministic decision.",
    {
      issue: "object",
      decision: "object",
      gates: "array",
      prNumber: "number",
      prUrl: "string",
      branch: "string",
      commitSha: "string",
      sonarUrl: "string",
      localPassed: "boolean",
      attempt: "number",
    },
    async ({
      issue,
      decision,
      gates = [],
      prNumber,
      prUrl,
      branch,
      commitSha,
      sonarUrl,
      localPassed,
      attempt,
    }) => {
      maybeInjectCrash("merge_or_queue", "before", issue.key);
      emitStepStarted(issue.key, "merge_or_queue", attempt);

      const baseState: IssueState = localPassed ? "PR_OPEN" : "VERIFIED";
      const explainerRaw = deps.shakaExplainer
        ? await deps.shakaExplainer({ issue, gateResults: gates, decision })
        : undefined;
      const rationale =
        typeof explainerRaw === "string"
          ? explainerRaw
          : explainerRaw?.rationale;
      if (typeof explainerRaw === "object" && explainerRaw?.costUsd) {
        recordAuxLlmSpend("shaka", issue.key, attempt, explainerRaw.costUsd);
      }
      let finalState: IssueState;

      if (decision.decision === "MERGE" && prNumber !== null) {
        assertTransition(baseState, "GATE_PASSED", "shaka");
        assertTransition("GATE_PASSED", "MERGED", "shaka");
        const existingPr = await ports.scm.findPullRequest(branch);
        if (!existingPr || existingPr.state !== "merged") {
          await ports.scm.mergePullRequest(prNumber);
        }
        finalState = "MERGED";
        ledger.append({
          subject: issue.key,
          attempt,
          agent: "shaka",
          type: "pr_merged",
          issueKey: issue.key,
          state: "MERGED",
          message: `Merged PR #${prNumber} for ${issue.key} under green gates`,
          ...(rationale ? { data: { rationale } } : {}),
          evidence: {
            branch,
            ...(commitSha ? { commitSha } : {}),
            ...(prUrl ? { prUrl } : {}),
            ...(sonarUrl ? { sonarUrl } : {}),
            debtMinutes: issue.effortMinutes,
          },
        });
      } else if (decision.decision === "NEEDS_HUMAN") {
        assertTransition(baseState, "NEEDS_HUMAN", "shaka");
        finalState = "NEEDS_HUMAN";
        if (prNumber !== null) {
          await ports.scm.labelPullRequest(prNumber, "needs-human");
        }
        ledger.append({
          subject: issue.key,
          attempt,
          agent: "shaka",
          type: "queued_for_human",
          issueKey: issue.key,
          state: "NEEDS_HUMAN",
          message: `Queued ${issue.key} for human review: ${decision.reasons.join("; ")}`,
          ...(rationale ? { data: { rationale } } : {}),
          evidence: {
            ...(prUrl ? { prUrl } : {}),
            ...(sonarUrl ? { sonarUrl } : {}),
          },
        });
      } else {
        assertTransition(baseState, "REJECTED", "pythagoras");
        finalState = "REJECTED";
        if (prNumber !== null) {
          await ports.scm.labelPullRequest(prNumber, "vegapunk-rejected");
          await ports.scm.closePullRequest?.(prNumber, {
            branch,
            comment: `Closed automatically by Vegapunk after gate rejection (${decision.reasons.join("; ").slice(0, 400)}).`,
            deleteBranch: true,
          });
        }
        ledger.append({
          subject: issue.key,
          attempt,
          agent: "pythagoras",
          type: "issue_rejected",
          issueKey: issue.key,
          state: "REJECTED",
          message: `Rejected ${issue.key}: ${decision.reasons.join("; ")}`,
          ...(rationale ? { data: { rationale } } : {}),
          evidence: {
            ...(prUrl ? { prUrl } : {}),
            ...(sonarUrl ? { sonarUrl } : {}),
          },
        });
      }

      await emitStepCompleted(issue.key, "merge_or_queue", attempt);
      maybeInjectCrash("merge_or_queue", "after", issue.key);
      return {
        finalState,
        prNumber,
        prUrl,
        branch,
        commitSha,
        decision,
      };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    outcome: {
      finalState: IssueState;
      prNumber: number | null;
      prUrl: string | null;
      branch: string;
      commitSha: string | null;
      decision: DecisionOutcome;
    };
    costUsd: number;
    retryCostUsd?: number;
    ciRetryCostUsd?: number;
    attempt: number;
  }>(
    "york",
    "vp_record",
    "Finalize issue workflow outcome, record Omega learning & cost metrics, and clean up worktree.",
    {
      issue: "object",
      outcome: "object",
      costUsd: "number",
      retryCostUsd: "number",
      ciRetryCostUsd: "number",
      attempt: "number",
    },
    async ({
      issue,
      outcome,
      costUsd,
      retryCostUsd = 0,
      ciRetryCostUsd = 0,
      attempt,
    }): Promise<IssueWorkflowOutcome> => {
      maybeInjectCrash("record", "before", issue.key);
      emitStepStarted(issue.key, "record", attempt);
      await ports.worktree.remove(issue.key);
      const totalCostUsd = Number((costUsd + retryCostUsd + ciRetryCostUsd).toFixed(6));

      if (deps.memory && deps.projectKey) {
        deps.memory.recordRuleOutcome({
          projectKey: deps.projectKey,
          rule: issue.rule,
          merged: outcome.finalState === "MERGED",
          costUsd: totalCostUsd,
          now: ports.clock.now(),
        });
        const reasonSummary = outcome.decision.reasons.join("; ");
        if (
          outcome.finalState === "REJECTED" &&
          VegapunkOmegaMemory.isSystemicConflictReason(reasonSummary, true)
        ) {
          const entry = await deps.memory.recordRuleConflict({
            projectKey: deps.projectKey,
            rule: issue.rule,
            baseModel: deps.fixerModelId ?? "default",
            reason: reasonSummary,
            issueKey: issue.key,
            costUsd: totalCostUsd,
            recordedAt: ports.clock.now().toISOString(),
          });
          ledger.append({
            subject: `${issue.key}:memory`,
            attempt,
            agent: "pythagoras",
            type: "memory_updated",
            issueKey: issue.key,
            message: `Archived conflict pattern for ${issue.rule} (${entry.key.slice(0, 12)}) in Omega Negative Learning Store`,
            data: {
              rule: issue.rule,
              projectKey: deps.projectKey,
              skipKey: entry.key,
            },
          });
        }
      }

      await emitStepCompleted(issue.key, "record", attempt);
      maybeInjectCrash("record", "after", issue.key);
      return {
        issueKey: issue.key,
        finalState: outcome.finalState,
        ...(outcome.prNumber !== null ? { prNumber: outcome.prNumber } : {}),
        ...(outcome.prUrl !== null ? { prUrl: outcome.prUrl } : {}),
        branch: outcome.branch,
        ...(outcome.commitSha !== null ? { commitSha: outcome.commitSha } : {}),
        costUsd: totalCostUsd,
        decision: outcome.decision,
      };
    }
  );

  return registry;
}

/** Creates an AgentWorkflowRunner wired with atomic disk checkpoints and declared satellite AgentSpecs. */
export function createIssueRunner(
  deps: IssueWorkflowDeps,
  issueKey: string,
  shiftId: string
): AgentWorkflowRunner {
  const tools = createIssueToolRegistry(deps);
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry(),
  });
  const saver = createCheckpointSaver(deps.stateDir, issueKey, shiftId);
  return new AgentWorkflowRunner({
    runtime,
    agents: buildVegapunkAgentSpecs(deps.fixerModelId),
    journal: false,
    onEvent: saver,
  });
}

/**
 * Runs or resumes a single issue workflow using Omega's AgentWorkflowRunner.
 * If an incomplete checkpoint exists on disk, emits `step_retried_after_crash`
 * and resumes from the last completed superstep without repeating finished steps.
 */
export async function runOrResumeIssueWorkflow(
  deps: IssueWorkflowDeps,
  input: IssueWorkflowInput
): Promise<{
  run: AgentWorkflowRunOutput;
  resumed: boolean;
  retriedStep?: string;
}> {
  const workflow = buildIssueWorkflowDefinition();
  const runner = createIssueRunner(deps, input.issue.key, input.shiftId);
  const existing = loadCheckpoint(deps.stateDir, input.issue.key);

  if (existing && existing.checkpoint.phase !== "finished") {
    const completedSet = new Set(existing.checkpoint.completedNodeIds);
    const retriedStep =
      existing.checkpoint.nextNodeIds[0] ??
      existing.checkpoint.scheduledNodeIds.find((nodeId) => !completedSet.has(nodeId)) ??
      "unknown";
    const retryEventId = formatEventId(
      input.shiftId,
      `${input.issue.key}:${retriedStep}`,
      "step_retried_after_crash",
      existing.checkpoint.superstep + 1
    );
    deps.ledger.append({
      id: retryEventId,
      agent: "system",
      type: "step_retried_after_crash",
      issueKey: input.issue.key,
      message: `Picked up ${input.issue.key} at step ${retriedStep} (superstep ${existing.checkpoint.superstep + 1}) after crash`,
      data: {
        retriedStep,
        completedNodeIds: existing.checkpoint.completedNodeIds,
        nextNodeIds: existing.checkpoint.nextNodeIds,
      },
    });
    const rawSavedInput = (existing.checkpoint.state as { input?: unknown }).input;
    const savedInput =
      rawSavedInput && typeof rawSavedInput === "object" && !Array.isArray(rawSavedInput)
        ? {
            priorState: "QUEUED",
            initialFeedback: "",
            ...(rawSavedInput as Record<string, unknown>),
          }
        : rawSavedInput ?? input;
    const run = await runner.resume(
      workflow,
      { input: savedInput as JsonValue },
      {
        checkpoint: existing.checkpoint,
        allowGraphChange: true,
        allowUnfingerprintedCheckpoint: true,
      }
    );
    return { run, resumed: true, retriedStep };
  }

  const run = await runner.run(workflow, {
    input: {
      ...input,
      priorState: input.priorState ?? "QUEUED",
      initialFeedback: input.initialFeedback ?? "",
    } as unknown as JsonValue,
  });
  return { run, resumed: false };
}
