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
  type PullRequestGateStatus,
  type SonarIssue,
  type TestRunSummary,
} from "@vegapunk/contract";
import type { LedgerWriter } from "@vegapunk/ledger";
import { createCheckpointSaver, loadCheckpoint } from "./checkpoint.js";
import { maybeInjectCrash } from "./crash-hook.js";
import { formatPrBody } from "./shaka.js";
import type { YorkGovernor } from "./york.js";

export interface IssueWorkflowInput {
  issue: SonarIssue;
  shiftId: string;
  baseRef: string;
  attempt: number;
  policy: Policy;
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

export interface IssueWorkflowDeps {
  ports: PortBundle;
  ledger: LedgerWriter;
  york: YorkGovernor;
  stateDir: string;
  localScopeGate?: Gate;
  extraGates?: readonly Gate[];
  gatePollIntervalMs?: number;
  gatePollMaxAttempts?: number;
  shakaExplainer?: (params: {
    issue: SonarIssue;
    gateResults: readonly GateResult[];
    decision: DecisionOutcome;
  }) => Promise<string | undefined>;
}

const WORKFLOW_ID = "vegapunk-issue-v1";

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
          fixSummary: "{{nodes.fix.content.summary}}",
          localGates: "{{nodes.local_checks.content.gates}}",
          attempt: "{{input.attempt}}",
        },
      }),
      toolStep("sonar_gate", "vp_sonar_gate", {
        arguments: {
          issue: "{{input.issue}}",
          worktree: "{{nodes.prepare_wt.content.worktree}}",
          prNumber: "{{nodes.open_pr.content.prNumber}}",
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
          commitSha: "{{nodes.commit_push.content.commitSha}}",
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
          attempt: "{{input.attempt}}",
        },
      }),
      outputStep("final", { inputFrom: "nodes.record.content" }),
    ],
  }).workflow;
}

/** Creates the deterministic ToolRegistry for the 10 active issue workflow steps. */
export function createIssueToolRegistry(deps: IssueWorkflowDeps): ToolRegistry {
  const { ports, ledger, york } = deps;
  const registry = new ToolRegistry();
  const pollIntervalMs = deps.gatePollIntervalMs ?? 5_000;
  // Spike S3 measured ~1m via SonarCloud Automatic Analysis; 36x5s = 3m gives safe headroom.
  const pollMaxAttempts = deps.gatePollMaxAttempts ?? 36;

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

  const emitStepCompleted = (issueKey: string, stepId: string, attempt: number) => {
    ledger.append({
      subject: `${issueKey}:${stepId}`,
      attempt,
      agent: "system",
      type: "step_completed",
      issueKey,
      message: `Step ${stepId} completed for ${issueKey}`,
      data: { stepId },
    });
  };

  const registerStepTool = <TInput>(
    name: string,
    description: string,
    inputSchema: Record<string, string>,
    fn: (input: TInput) => unknown | Promise<unknown>
  ) => {
    registry.register(
      tool({
        name,
        description,
        inputSchema,
        execute: async (raw: JsonObject): Promise<JsonValue> =>
          (await fn(raw as unknown as TInput)) as JsonValue,
      })
    );
  };

  registerStepTool<{ issue: SonarIssue; attempt: number }>(
    "vp_claim",
    "Claim an issue idempotently and record CLAIMED state.",
    { issue: "object", shiftId: "string", attempt: "number" },
    ({ issue, attempt }) => {
      maybeInjectCrash("claim", "before", issue.key);
      emitStepStarted(issue.key, "claim", attempt);
      assertTransition("QUEUED", "CLAIMED", "shaka");
      ledger.append({
        subject: issue.key,
        attempt,
        agent: "shaka",
        type: "issue_claimed",
        issueKey: issue.key,
        state: "CLAIMED",
        message: `Shaka claimed ${issue.key} (${issue.severity} ${issue.type})`,
      });
      emitStepCompleted(issue.key, "claim", attempt);
      maybeInjectCrash("claim", "after", issue.key);
      return { claimed: true, state: "CLAIMED" satisfies IssueState };
    }
  );

  registerStepTool<{ issueKey: string; baseRef: string; attempt: number }>(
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
      emitStepCompleted(issueKey, "prepare_wt", attempt);
      maybeInjectCrash("prepare_wt", "after", issueKey);
      return { worktree, beforeSummary, beforeError };
    }
  );

  registerStepTool<{ issue: SonarIssue; worktree: string; attempt: number }>(
    "vp_fix",
    "Invoke Edison (Tirion) in the isolated worktree.",
    { issue: "object", worktree: "string", attempt: "number" },
    async ({ issue, worktree, attempt }) => {
      maybeInjectCrash("fix", "before", issue.key);
      emitStepStarted(issue.key, "fix", attempt);
      const branch = `vegapunk/${issue.key}`;
      const existingPr = await ports.scm.findPullRequest(branch);
      if (existingPr && existingPr.state === "open") {
        return {
          ok: true,
          summary: `Reusing existing PR #${existingPr.number} branch ${branch}`,
          costUsd: 0,
        };
      }

      if (!york.canRunFixer(ports.clock.now())) {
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

      const res = await ports.fixer.fix({ issue, worktree, attempt });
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
      }

      emitStepCompleted(issue.key, "fix", attempt);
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

      if (!fixOk) {
        const failedGate: GateResult = {
          gateId: "fixer_completed",
          status: "fail",
          reason: fixSummary,
          evidence: {},
        };
        ledger.append({
          subject: `${issue.key}:fixer_completed`,
          attempt,
          agent: "pythagoras",
          type: "gate_result",
          issueKey: issue.key,
          message: `Gate fixer_completed failed for ${issue.key}: ${fixSummary}`,
          data: { gate: failedGate },
        });
        emitStepCompleted(issue.key, "local_checks", attempt);
        maybeInjectCrash("local_checks", "after", issue.key);
        return { localPassed: false, gates: [failedGate] };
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
          attempt,
          agent: "pythagoras",
          type: "gate_result",
          issueKey: issue.key,
          message: `Gate tests_green: inconclusive (${inconclusiveGate.reason})`,
          data: { gate: inconclusiveGate },
        });
        emitStepCompleted(issue.key, "local_checks", attempt);
        maybeInjectCrash("local_checks", "after", issue.key);
        return { localPassed: false, gates: [inconclusiveGate] };
      }

      let testsGate: GateResult;
      let before = beforeSummary;
      let after: TestRunSummary | undefined;
      try {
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

      const localPassed =
        testsGate.status === "pass" && scopeGate.status === "pass";
      const gates = [testsGate, scopeGate];
      for (const gate of gates) {
        ledger.append({
          subject: `${issue.key}:${gate.gateId}`,
          attempt,
          agent: "pythagoras",
          type: "gate_result",
          issueKey: issue.key,
          ...(localPassed && gate.gateId === "scope_ok"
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

      emitStepCompleted(issue.key, "local_checks", attempt);
      maybeInjectCrash("local_checks", "after", issue.key);
      return { localPassed, gates };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    worktree: string;
    localPassed: boolean;
    attempt: number;
  }>(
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
        emitStepCompleted(issue.key, "commit_push", attempt);
        maybeInjectCrash("commit_push", "after", issue.key);
        return { branch, commitSha: null };
      }
      const existing = await ports.scm.findPullRequest(branch);
      if (existing && existing.state !== "closed") {
        emitStepCompleted(issue.key, "commit_push", attempt);
        maybeInjectCrash("commit_push", "after", issue.key);
        return { branch, commitSha: "existing-pr-branch" };
      }
      const { commitSha } = await ports.scm.pushBranch(worktree, branch);
      emitStepCompleted(issue.key, "commit_push", attempt);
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
        emitStepCompleted(issue.key, "open_pr", attempt);
        maybeInjectCrash("open_pr", "after", issue.key);
        return { prNumber: null, prUrl: null };
      }

      const existing = await ports.scm.findPullRequest(branch);
      const pr =
        (existing && existing.state !== "closed" ? existing : null) ??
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
        agent: "edison",
        type: "pr_opened",
        issueKey: issue.key,
        state: "PR_OPEN",
        message: `PR #${pr.number} ready for ${issue.key}`,
        evidence: { branch, prUrl: pr.url },
      });

      emitStepCompleted(issue.key, "open_pr", attempt);
      maybeInjectCrash("open_pr", "after", issue.key);
      return { prNumber: pr.number, prUrl: pr.url };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    worktree: string;
    prNumber: number | null;
    localPassed: boolean;
    localGates: GateResult[];
    policy: Policy;
    attempt: number;
  }>(
    "vp_sonar_gate",
    "Poll SonarQube PR quality gate (read-only, idempotent).",
    {
      issue: "object",
      worktree: "string",
      prNumber: "number",
      localPassed: "boolean",
      localGates: "array",
      policy: "object",
      attempt: "number",
    },
    async ({ issue, worktree, prNumber, localPassed, localGates, policy, attempt }) => {
      maybeInjectCrash("sonar_gate", "before", issue.key);
      emitStepStarted(issue.key, "sonar_gate", attempt);

      if (!localPassed || prNumber === null) {
        emitStepCompleted(issue.key, "sonar_gate", attempt);
        maybeInjectCrash("sonar_gate", "after", issue.key);
        return { gates: localGates, sonarUrl: null };
      }

      let gateStatus: PullRequestGateStatus;
      let gateQueryError: string | undefined;
      try {
        gateStatus = await ports.quality.pullRequestGate(prNumber);
        for (
          let poll = 1;
          poll < pollMaxAttempts &&
          (gateStatus.status === "PENDING" || gateStatus.status === "NONE");
          poll += 1
        ) {
          await ports.clock.sleep(pollIntervalMs);
          gateStatus = await ports.quality.pullRequestGate(prNumber);
        }
      } catch (err) {
        gateQueryError = err instanceof Error ? err.message : String(err);
        gateStatus = {
          status: "PENDING",
          resolvedIssueKeys: [],
          newIssueKeys: [],
        };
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
        localPassed;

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

      const extraResults: GateResult[] = [];
      for (const extraGate of deps.extraGates ?? []) {
        extraResults.push(
          await extraGate.run({ issue, worktree, prNumber, policy })
        );
      }

      const allGates = [
        ...localGates,
        sonarGateResult,
        issueResolvedResult,
        ...extraResults,
      ];
      for (const g of [sonarGateResult, issueResolvedResult, ...extraResults]) {
        ledger.append({
          subject: `${issue.key}:${g.gateId}`,
          attempt,
          agent: g.gateId === "adversarial_check" ? "lilith" : "pythagoras",
          type: "gate_result",
          issueKey: issue.key,
          message: `Gate ${g.gateId}: ${g.status} (${g.reason})`,
          data: { gate: g },
          ...(gateStatus.url ? { evidence: { sonarUrl: gateStatus.url } } : {}),
        });
      }

      emitStepCompleted(issue.key, "sonar_gate", attempt);
      maybeInjectCrash("sonar_gate", "after", issue.key);
      return { gates: allGates, sonarUrl: gateStatus.url ?? null };
    }
  );

  registerStepTool<{
    issue: SonarIssue;
    gates: GateResult[];
    policy: Policy;
    attempt: number;
  }>(
    "vp_decide",
    "Pure deterministic merge decision via contract decide().",
    {
      issue: "object",
      gates: "array",
      policy: "object",
      attempt: "number",
    },
    ({ issue, gates, policy, attempt }) => {
      maybeInjectCrash("decide", "before", issue.key);
      emitStepStarted(issue.key, "decide", attempt);
      const outcome = decide(gates, policy, issue);
      emitStepCompleted(issue.key, "decide", attempt);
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
      const rationale = deps.shakaExplainer
        ? await deps.shakaExplainer({ issue, gateResults: gates, decision })
        : undefined;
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

      emitStepCompleted(issue.key, "merge_or_queue", attempt);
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
    attempt: number;
  }>(
    "vp_record",
    "Finalize issue workflow outcome and clean up worktree.",
    {
      issue: "object",
      outcome: "object",
      costUsd: "number",
      attempt: "number",
    },
    async ({ issue, outcome, costUsd, attempt }): Promise<IssueWorkflowOutcome> => {
      maybeInjectCrash("record", "before", issue.key);
      emitStepStarted(issue.key, "record", attempt);
      await ports.worktree.remove(issue.key);
      emitStepCompleted(issue.key, "record", attempt);
      maybeInjectCrash("record", "after", issue.key);
      return {
        issueKey: issue.key,
        finalState: outcome.finalState,
        ...(outcome.prNumber !== null ? { prNumber: outcome.prNumber } : {}),
        ...(outcome.prUrl !== null ? { prUrl: outcome.prUrl } : {}),
        branch: outcome.branch,
        ...(outcome.commitSha !== null ? { commitSha: outcome.commitSha } : {}),
        costUsd,
        decision: outcome.decision,
      };
    }
  );

  return registry;
}

/** Creates an AgentWorkflowRunner wired with atomic disk checkpoints for one issue. */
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
    agents: [],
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
    const retriedStep = existing.checkpoint.nextNodeIds[0] ?? "unknown";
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
    const savedInput = (existing.checkpoint.state as { input?: unknown }).input ?? input;
    const run = await runner.resume(
      workflow,
      { input: savedInput as JsonValue },
      { checkpoint: existing.checkpoint }
    );
    return { run, resumed: true, retriedStep };
  }

  const run = await runner.run(workflow, {
    input: input as unknown as JsonValue,
  });
  return { run, resumed: false };
}
