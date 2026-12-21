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

export interface MorningReportOutput {
  summary: MorningReportSummary;
  markdown: string;
  html: string;
  discordMessage: string;
  sonarEvidence?: SonarBeforeAfterEvidence;
  satelliteNotes?: Record<ReportSatelliteKey, string>;
  sanitizedSatellites?: ReportSatelliteKey[];
}
