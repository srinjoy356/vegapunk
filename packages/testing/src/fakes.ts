import { tmpdir } from "node:os";
import {
  FAKE_PORT_SYMBOL,
  type Clock,
  type FixerPort,
  type FixerResult,
  type IssueSourcePort,
  type PortBundle,
  type PullRequest,
  type PullRequestGateStatus,
  type QualityPort,
  type ScmPort,
  type SonarIssue,
  type TestRunSummary,
  type TestRunnerPort,
  type WorktreePort,
} from "@vegapunk/contract";

export class FakeClock implements Clock {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  private currentMs: number;
  readonly sleepCalls: number[] = [];

  constructor(startIso = "2026-12-17T22:00:00+05:30") {
    this.currentMs = Date.parse(startIso);
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  advance(ms: number): void {
    this.currentMs += ms;
  }

  async sleep(ms: number): Promise<void> {
    this.sleepCalls.push(ms);
    this.currentMs += ms;
  }
}

export class FakeIssueSource implements IssueSourcePort {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  private issues: SonarIssue[];

  constructor(issues: SonarIssue[] = []) {
    this.issues = [...issues];
  }

  addIssues(extra: SonarIssue[]): void {
    this.issues.push(...extra);
  }

  async listOpenIssues(limit: number): Promise<SonarIssue[]> {
    return this.issues.slice(0, limit);
  }

  async getIssue(key: string): Promise<SonarIssue | null> {
    return this.issues.find((i) => i.key === key) ?? null;
  }
}

export type FixBehavior =
  | { kind: "succeed"; costUsd?: number; summary?: string }
  | { kind: "fail"; summary?: string; costUsd?: number }
  | { kind: "hang" };

export class FakeFixer implements FixerPort {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  readonly calls: Array<{ issueKey: string; worktree: string; attempt: number }> = [];
  private readonly behaviorByIssue = new Map<string, FixBehavior>();

  setBehavior(issueKey: string, behavior: FixBehavior): void {
    this.behaviorByIssue.set(issueKey, behavior);
  }

  async fix(req: {
    issue: SonarIssue;
    worktree: string;
    attempt: number;
  }): Promise<FixerResult> {
    this.calls.push({
      issueKey: req.issue.key,
      worktree: req.worktree,
      attempt: req.attempt,
    });
    const behavior = this.behaviorByIssue.get(req.issue.key) ?? {
      kind: "succeed",
      costUsd: 0.04,
    };
    if (behavior.kind === "hang") {
      await new Promise<void>(() => {
        setInterval(() => {}, 1_000);
      });
      return { ok: false, summary: "Unreachable hang", costUsd: 0 };
    }
    if (behavior.kind === "fail") {
      return {
        ok: false,
        summary: behavior.summary ?? `Tirion could not fix ${req.issue.key}`,
        costUsd: behavior.costUsd ?? 0.03,
      };
    }
    return {
      ok: true,
      patchPath: `${req.worktree}/.vegapunk-patch-${req.issue.key}.diff`,
      summary: behavior.summary ?? `Fixed ${req.issue.rule} in ${req.issue.file}`,
      costUsd: behavior.costUsd ?? 0.04,
      inputTokens: 2400,
      outputTokens: 320,
      vortexPhase: "unavailable",
    };
  }
}

export class FakeWorktree implements WorktreePort {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  readonly prepared: string[] = [];
  readonly resets: string[] = [];
  readonly removed: string[] = [];
  private readonly baseDir: string;

  constructor(baseDir = `${tmpdir()}/vegapunk-fake-wt`) {
    this.baseDir = baseDir;
  }

  async prepare(issueKey: string, _baseRef: string): Promise<string> {
    this.prepared.push(issueKey);
    return `${this.baseDir}/${issueKey}`;
  }

  async reset(issueKey: string): Promise<void> {
    this.resets.push(issueKey);
  }

  async remove(issueKey: string): Promise<void> {
    this.removed.push(issueKey);
  }
}

export class FakeTestRunner implements TestRunnerPort {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  readonly runs: Array<{ worktree: string; label: "before" | "after" }> = [];
  private readonly afterByIssue = new Map<string, TestRunSummary>();

  setAfterResult(issueKey: string, summary: TestRunSummary): void {
    this.afterByIssue.set(issueKey, summary);
  }

  async run(worktree: string, label: "before" | "after"): Promise<TestRunSummary> {
    this.runs.push({ worktree, label });
    const issueKey = worktree.split("/").pop() ?? "";
    if (label === "after") {
      const override = this.afterByIssue.get(issueKey);
      if (override) {
        return override;
      }
    }
    return {
      passed: true,
      total: 42,
      failed: 0,
      durationMs: 320,
      coveragePct: 84.5,
    };
  }
}

export interface FakeScmState {
  nextPrNumber: number;
  prs: PullRequest[];
  pushedBranches: string[];
  labels: Record<number, string[]>;
  revertedPrNumbers: number[];
  mainHealth: { ciGreen: boolean; sonarGateOk: boolean };
}

export class FakeScm implements ScmPort {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  private nextPrNumber = 101;
  private readonly prsByBranch = new Map<string, PullRequest>();
  private readonly prsByNumber = new Map<number, PullRequest>();
  readonly pushedBranches: string[] = [];
  readonly labelsByPr = new Map<number, string[]>();
  readonly revertedPrNumbers: number[] = [];
  readonly callCounts = {
    findPullRequest: 0,
    pushBranch: 0,
    openPullRequest: 0,
    mergePullRequest: 0,
    labelPullRequest: 0,
    closePullRequest: 0,
    revertMerged: 0,
  };
  private mainHealth: { ciGreen: boolean; sonarGateOk: boolean } = {
    ciGreen: true,
    sonarGateOk: true,
  };
  private degradeMainAfterPrNumber: number | null = null;

  setMainDegradesOnMergeOf(prNumber: number): void {
    this.degradeMainAfterPrNumber = prNumber;
  }

  setMainHealth(health: { ciGreen: boolean; sonarGateOk: boolean }): void {
    this.mainHealth = health;
  }

  snapshot(): FakeScmState {
    return {
      nextPrNumber: this.nextPrNumber,
      prs: Array.from(this.prsByNumber.values()),
      pushedBranches: [...this.pushedBranches],
      labels: Object.fromEntries(this.labelsByPr.entries()),
      revertedPrNumbers: [...this.revertedPrNumbers],
      mainHealth: { ...this.mainHealth },
    };
  }

  async findPullRequest(headBranch: string): Promise<PullRequest | null> {
    this.callCounts.findPullRequest += 1;
    return this.prsByBranch.get(headBranch) ?? null;
  }

  async pushBranch(_worktree: string, branch: string): Promise<{ commitSha: string }> {
    this.callCounts.pushBranch += 1;
    if (!this.pushedBranches.includes(branch)) {
      this.pushedBranches.push(branch);
    }
    return { commitSha: `sha_${branch.replace(/[^a-zA-Z0-9]/g, "_")}` };
  }

  async openPullRequest(
    branch: string,
    _title: string,
    _body: string
  ): Promise<PullRequest> {
    this.callCounts.openPullRequest += 1;
    const existing = this.prsByBranch.get(branch);
    if (existing) {
      return existing;
    }
    const prNum = this.nextPrNumber;
    this.nextPrNumber += 1;
    const pr: PullRequest = {
      number: prNum,
      url: `https://github.com/srinjoy356/night-shift-target/pull/${prNum}`,
      headBranch: branch,
      state: "open",
    };
    this.prsByBranch.set(branch, pr);
    this.prsByNumber.set(prNum, pr);
    return pr;
  }

  async mergePullRequest(prNumber: number): Promise<void> {
    this.callCounts.mergePullRequest += 1;
    const pr = this.prsByNumber.get(prNumber);
    if (!pr) {
      throw new Error(`FakeScm: PR #${prNumber} not found`);
    }
    if (pr.state === "merged") {
      return;
    }
    const updated: PullRequest = { ...pr, state: "merged" };
    this.prsByBranch.set(pr.headBranch, updated);
    this.prsByNumber.set(prNumber, updated);
    if (this.degradeMainAfterPrNumber === prNumber) {
      this.mainHealth = { ciGreen: false, sonarGateOk: false };
    }
  }

  async labelPullRequest(prNumber: number, label: string): Promise<void> {
    this.callCounts.labelPullRequest += 1;
    const existing = this.labelsByPr.get(prNumber) ?? [];
    if (!existing.includes(label)) {
      existing.push(label);
      this.labelsByPr.set(prNumber, existing);
    }
  }

  async closePullRequest(
    prNumber: number,
    options?: {
      branch?: string;
      comment?: string;
      deleteBranch?: boolean;
    }
  ): Promise<void> {
    this.callCounts.closePullRequest += 1;
    const pr = this.prsByNumber.get(prNumber);
    if (!pr) {
      return;
    }
    if (pr.state === "open") {
      const closed: PullRequest = { ...pr, state: "closed" };
      this.prsByBranch.set(pr.headBranch, closed);
      this.prsByNumber.set(prNumber, closed);
    }
    const targetBranch = options?.branch ?? pr.headBranch;
    if (options?.deleteBranch && targetBranch) {
      const idx = this.pushedBranches.indexOf(targetBranch);
      if (idx !== -1) {
        this.pushedBranches.splice(idx, 1);
      }
    }
  }

  async revertMerged(prNumber: number): Promise<PullRequest> {
    this.callCounts.revertMerged += 1;
    const orig = this.prsByNumber.get(prNumber);
    const branch = orig
      ? `vegapunk/revert-${orig.headBranch.replace(/^vegapunk\//, "")}`
      : `vegapunk/revert-pr-${prNumber}`;
    const existing = this.prsByBranch.get(branch);
    if (existing) {
      return existing;
    }
    const revNum = this.nextPrNumber;
    this.nextPrNumber += 1;
    const revertPr: PullRequest = {
      number: revNum,
      url: `https://github.com/srinjoy356/night-shift-target/pull/${revNum}`,
      headBranch: branch,
      state: "merged",
    };
    this.prsByBranch.set(branch, revertPr);
    this.prsByNumber.set(revNum, revertPr);
    this.revertedPrNumbers.push(prNumber);
    this.mainHealth = { ciGreen: true, sonarGateOk: true };
    return revertPr;
  }

  async mainStatus(): Promise<{ ciGreen: boolean; sonarGateOk: boolean }> {
    return { ...this.mainHealth };
  }
}

export class FakeQuality implements QualityPort {
  readonly [FAKE_PORT_SYMBOL] = true as const;
  private readonly gateByPr = new Map<number, PullRequestGateStatus>();
  private readonly gateByIssueKey = new Map<string, PullRequestGateStatus>();
  private scm?: FakeScm;
  private debtMinutes = 180;

  attachScm(scm: FakeScm): void {
    this.scm = scm;
  }

  setPrGate(prNumber: number, status: PullRequestGateStatus): void {
    this.gateByPr.set(prNumber, status);
  }

  setIssueGate(issueKey: string, status: PullRequestGateStatus): void {
    this.gateByIssueKey.set(issueKey, status);
  }

  setDebtMinutes(minutes: number): void {
    this.debtMinutes = minutes;
  }

  async pullRequestGate(prNumber: number): Promise<PullRequestGateStatus> {
    const direct = this.gateByPr.get(prNumber);
    if (direct) {
      return direct;
    }
    if (this.scm) {
      const pr = this.scm.snapshot().prs.find((p) => p.number === prNumber);
      if (pr) {
        const issueKey = pr.headBranch.replace(/^vegapunk\//, "");
        const byIssue = this.gateByIssueKey.get(issueKey);
        if (byIssue) {
          return {
            ...byIssue,
            url: `https://sonarcloud.io/summary/new_code?id=demo&pullRequest=${prNumber}`,
          };
        }
        return {
          status: "OK",
          resolvedIssueKeys: [issueKey],
          newIssueKeys: [],
          url: `https://sonarcloud.io/summary/new_code?id=demo&pullRequest=${prNumber}`,
        };
      }
    }
    return {
      status: "OK",
      resolvedIssueKeys: [],
      newIssueKeys: [],
      url: `https://sonarcloud.io/summary/new_code?id=demo&pullRequest=${prNumber}`,
    };
  }

  async projectDebtMinutes(): Promise<number> {
    return this.debtMinutes;
  }
}

export interface FakePortBundle extends PortBundle {
  issueSource: FakeIssueSource;
  fixer: FakeFixer;
  worktree: FakeWorktree;
  testRunner: FakeTestRunner;
  scm: FakeScm;
  quality: FakeQuality;
  clock: FakeClock;
}

/** Creates a coordinated set of in-memory fake ports for tests and fake shifts. */
export function createFakePorts(issues: SonarIssue[] = []): FakePortBundle {
  const issueSource = new FakeIssueSource(issues);
  const fixer = new FakeFixer();
  const worktree = new FakeWorktree();
  const testRunner = new FakeTestRunner();
  const scm = new FakeScm();
  const quality = new FakeQuality();
  quality.attachScm(scm);
  const clock = new FakeClock();
  return {
    issueSource,
    fixer,
    worktree,
    testRunner,
    scm,
    quality,
    clock,
  };
}
