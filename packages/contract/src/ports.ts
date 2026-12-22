export const FAKE_PORT_SYMBOL = Symbol.for("vegapunk.fakePort");

export interface FakeTagged {
  readonly [FAKE_PORT_SYMBOL]?: true;
}

export class FakePortInRealShiftError extends Error {
  readonly portName: string;

  constructor(portName: string) {
    super(
      `Refusing to start a real shift with fake port '${portName}'. Use --fake for synthetic shifts.`
    );
    this.name = "FakePortInRealShiftError";
    this.portName = portName;
  }
}

export interface SonarIssue {
  key: string;
  rule: string;
  type: string;
  severity: string;
  file: string;
  line?: number;
  message: string;
  effortMinutes: number;
}

export interface IssueSourcePort extends FakeTagged {
  listOpenIssues(limit: number): Promise<SonarIssue[]>;
  getIssue(key: string): Promise<SonarIssue | null>;
}

export interface FixerResult {
  ok: boolean;
  patchPath?: string;
  summary: string;
  costUsd?: number;
  sessionId?: string;
  inputTokens?: number;
  outputTokens?: number;
  vortexPhase?: string;
  providerProfile?: string;
  model?: string;
  usedFallback?: boolean;
}

export interface FixerPort extends FakeTagged {
  fix(req: {
    issue: SonarIssue;
    worktree: string;
    attempt: number;
    feedback?: string;
  }): Promise<FixerResult>;
}

export interface WorktreePort extends FakeTagged {
  prepare(issueKey: string, baseRef: string): Promise<string>;
  reset(issueKey: string): Promise<void>;
  remove(issueKey: string): Promise<void>;
}

export interface TestRunSummary {
  passed: boolean;
  total: number;
  failed: number;
  durationMs: number;
  coveragePct?: number;
  failureOutput?: string;
}

export interface TestRunnerPort extends FakeTagged {
  run(worktree: string, label: "before" | "after"): Promise<TestRunSummary>;
}

export interface PullRequest {
  number: number;
  url: string;
  headBranch: string;
  state: "open" | "merged" | "closed";
}

export interface PullRequestCiFailureDetail {
  name: string;
  conclusion: string;
  htmlUrl?: string;
  summary?: string;
  logTail?: string;
}

export interface PullRequestCiStatus {
  status: "PASS" | "FAIL" | "PENDING" | "NONE";
  headSha: string;
  failures: PullRequestCiFailureDetail[];
  pendingNames: string[];
  passingCount: number;
}

export interface ScmPort extends FakeTagged {
  findPullRequest(headBranch: string): Promise<PullRequest | null>;
  pushBranch(worktree: string, branch: string): Promise<{ commitSha: string }>;
  openPullRequest(
    branch: string,
    title: string,
    body: string
  ): Promise<PullRequest>;
  mergePullRequest(prNumber: number): Promise<void>;
  labelPullRequest(prNumber: number, label: string): Promise<void>;
  closePullRequest?(
    prNumber: number,
    options?: {
      branch?: string;
      comment?: string;
      deleteBranch?: boolean;
    }
  ): Promise<void>;
  pullRequestCiStatus?(prNumber: number): Promise<PullRequestCiStatus>;
  revertMerged(prNumber: number): Promise<PullRequest>;
  mainStatus(): Promise<{ ciGreen: boolean; sonarGateOk: boolean }>;
}

export interface PullRequestGateStatus {
  status: "OK" | "ERROR" | "PENDING" | "NONE";
  resolvedIssueKeys: string[];
  newIssueKeys: string[];
  url?: string;
}

export interface QualityPort extends FakeTagged {
  pullRequestGate(prNumber: number): Promise<PullRequestGateStatus>;
  projectDebtMinutes(): Promise<number>;
}

export interface Clock extends FakeTagged {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export interface PortBundle {
  issueSource: IssueSourcePort;
  fixer: FixerPort;
  worktree: WorktreePort;
  testRunner: TestRunnerPort;
  scm: ScmPort;
  quality: QualityPort;
  clock: Clock;
}

/** Returns true if the supplied port implementation is tagged as an in-memory fake. */
export function isFakePort(port: unknown): boolean {
  if (typeof port !== "object" || port === null) {
    return false;
  }
  return (port as FakeTagged)[FAKE_PORT_SYMBOL] === true;
}

/** Guards real shift startup by throwing if any port in the bundle is a fake. */
export function assertNoFakes(ports: PortBundle): void {
  const entries: Array<[keyof PortBundle, unknown]> = [
    ["issueSource", ports.issueSource],
    ["fixer", ports.fixer],
    ["worktree", ports.worktree],
    ["testRunner", ports.testRunner],
    ["scm", ports.scm],
    ["quality", ports.quality],
    ["clock", ports.clock],
  ];
  for (const [name, port] of entries) {
    if (isFakePort(port)) {
      throw new FakePortInRealShiftError(name);
    }
  }
}
