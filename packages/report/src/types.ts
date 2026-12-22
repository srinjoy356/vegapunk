import type { IssueState } from "@vegapunk/contract";

export interface GateOutcomeSummary {
  gateId: string;
  status: string;
  reason?: string;
}

export interface IssueOutcomeRow {
  issueKey: string;
  finalState: IssueState;
  rule?: string;
  file?: string;
  severity?: string;
  issueType?: string;
  issueTitle?: string;
  attempts?: number;
  humanApproved?: boolean;
  prUrl?: string;
  sonarUrl?: string;
  commitSha?: string;
  branch?: string;
  testsBefore?: string;
  testsAfter?: string;
  debtMinutes: number;
  costUsd: number;
  reason?: string;
  rationale?: string;
  gateOutcomes?: GateOutcomeSummary[];
}

export interface FailureEntry {
  kind: "rejected" | "rolled_back" | "crash" | "step_retried" | "budget_stop";
  ts: string;
  issueKey?: string;
  eventId: string;
  message: string;
  rule?: string;
  file?: string;
  severity?: string;
  issueType?: string;
  attempts?: number;
  costUsd?: number;
  prUrl?: string;
  branch?: string;
  failedGates?: GateOutcomeSummary[];
  passedGates?: string[];
  rationale?: string;
}

export interface SonarSnapshotMetrics {
  projectKey: string;
  capturedAt: string;
  debtMinutes: number;
  bugs: number;
  vulnerabilities: number;
  codeSmells: number;
  securityHotspots: number;
  totalIssues: number;
}

export interface SonarBeforeAfterEvidence {
  before?: SonarSnapshotMetrics;
  after?: SonarSnapshotMetrics;
}

export interface MorningReportSummary {
  shiftId: string;
  startedAt: string | null;
  endedAt: string | null;
  uptimeSeconds: number;
  hasSynthetic: boolean;
  attempted: number;
  merged: number;
  needsHuman: number;
  rejected: number;
  rolledBack: number;
  crashes: number;
  retriesAfterCrash: number;
  debtMinutesBurned: number;
  costUsd: number;
  issues: IssueOutcomeRow[];
  failures: FailureEntry[];
}

export type ReportSatelliteKey =
  | "shaka"
  | "edison"
  | "pythagoras"
  | "york"
  | "atlas"
  | "lilith";

export interface MorningReportOptions {
  satelliteNotes?: Partial<Record<ReportSatelliteKey, string>>;
  sonarEvidence?: SonarBeforeAfterEvidence;
}

export interface ReportHonestyAudit {
  verified: boolean;
  mismatches: string[];
  sanitizedSatellites: ReportSatelliteKey[];
}

export interface ReportIssueRecord extends IssueOutcomeRow {
  prNumber?: number;
  sourceEventIds: string[];
  latestTs?: string;
}

export interface ReportIncidentRecord {
  kind: FailureEntry["kind"];
  ts: string;
  issueKey?: string;
  eventId: string;
  message: string;
  failedGates?: GateOutcomeSummary[];
  prUrl?: string;
}

export interface ReportStepRetryFact {
  issueKey?: string;
  stepId: string;
  startedEventId: string;
  retriedEventId?: string;
  completed: boolean;
}

export interface ReportCrashAndRetryFacts {
  crashes: number;
  resumes: number;
  retriesAfterCrash: number;
  uncompletedRetriedSteps: number;
  crashEventIds: string[];
  resumeEventIds: string[];
  stepRetryEventIds: string[];
  retriedSteps: ReportStepRetryFact[];
}

export interface ReportSonarComparison {
  projectKey?: string;
  before?: SonarSnapshotMetrics;
  after?: SonarSnapshotMetrics;
  estimatedDebtBurned: number;
  sonarMeasuredDelta: number | null;
  mismatch: boolean;
  mismatchDetail?: string;
}

export type ReportAwardId =
  | "bestCatch"
  | "mostConfidentWrongAnswer"
  | "biggestFix"
  | "toughestRejection"
  | "lilithTopComplaint";

export interface ReportAward {
  id: ReportAwardId;
  title: string;
  summary: string;
  issueKey?: string;
  sourceEventIds: string[];
}

export interface LilithTopComplaintAward extends ReportAward {
  id: "lilithTopComplaint";
  category: string;
  count: number;
}

export interface ReportAwards {
  bestCatch: ReportAward | null;
  mostConfidentWrongAnswer: ReportAward | null;
  biggestFix: ReportAward | null;
  toughestRejection: ReportAward | null;
  lilithTopComplaint: LilithTopComplaintAward | null;
}

export interface ReportMilestoneEventIds {
  shiftStarted: string[];
  batchSelected: string[];
  rollback: string[];
  reportWritten: string[];
  shiftEnded: string[];
  budgetUpdate: string[];
  patrolTick: string[];
  rateLimit: string[];
}

export interface ReportData {
  shiftId: string;
  startedAt: string | null;
  endedAt: string | null;
  uptimeSeconds: number;
  hasSynthetic: boolean;
  headline: {
    attempted: number;
    merged: number;
    needsHuman: number;
    rejected: number;
    rolledBack: number;
    crashes: number;
    retriesAfterCrash: number;
    debtMinutesBurned: number;
    costUsd: number;
  };
  costUsd: number;
  costPerMergeUsd: number | null;
  sonar: ReportSonarComparison;
  issues: ReportIssueRecord[];
  mergedIssues: ReportIssueRecord[];
  needsYou: ReportIssueRecord[];
  rejectedIssues: ReportIssueRecord[];
  rolledBackIssues: ReportIssueRecord[];
  incidents: ReportIncidentRecord[];
  crashAndRetry: ReportCrashAndRetryFacts;
  awards: ReportAwards;
  milestoneEventIds: ReportMilestoneEventIds;
  summary: MorningReportSummary;
}

export interface ReportConsistencyAudit {
  consistent: boolean;
  mismatches: string[];
}

export interface MorningReportOutput {
  summary: MorningReportSummary;
  reportData?: ReportData;
  markdown: string;
  html: string;
  discordMessage: string;
  digestSubject?: string;
  digestHtml?: string;
  digestText?: string;
  comicSvg?: string;
  voiceScript?: {
    shiftId: string;
    hasSynthetic: boolean;
    headline: string;
    estimatedTotalSeconds: number;
    fullText: string;
    lines: Array<{
      satellite: ReportSatelliteKey;
      speakerLabel: string;
      pitch: number;
      rate: number;
      text: string;
      sourceEventIds: string[];
      durationSecondsEst: number;
    }>;
    allSourceEventIds: string[];
  };
  sonarEvidence?: SonarBeforeAfterEvidence;
  satelliteNotes?: Record<ReportSatelliteKey, string>;
  sanitizedSatellites?: ReportSatelliteKey[];
}
