import type { AgentName, EventType, IssueState, LedgerEvent } from "@vegapunk/contract";

export type BuildingId =
  | "sonar_harbor"
  | "shaka_dome"
  | "edison_workshop"
  | "pythagoras_lab"
  | "york_vault"
  | "atlas_dock"
  | "punk_records"
  | "mainland_bridge";

export interface ProvenanceRecord {
  eventId: string;
  seq: number;
  ts: string;
  type: EventType;
  agent: AgentName;
  message: string;
  issueKey?: string;
  commitSha?: string;
  prUrl?: string;
  sonarUrl?: string;
  branch?: string;
}

export interface BuildingState {
  id: BuildingId;
  active: boolean;
  alert: boolean;
  visitCount: number;
  lastProvenance?: ProvenanceRecord;
}

export interface DroneState {
  issueKey: string;
  state: IssueState;
  agent: AgentName;
  buildingId: BuildingId;
  stepId?: string;
  lastEventId: string;
  lastTs: string;
  lastMessage: string;
  commitSha?: string;
  prUrl?: string;
  sonarUrl?: string;
  branch?: string;
  costUsd: number;
  debtMinutes: number;
  reason?: string;
  provenance: ProvenanceRecord;
}

export interface GateCheckEntry {
  gateId: string;
  status: "pass" | "fail" | "inconclusive" | string;
  reason: string;
  issueKey?: string;
  ts: string;
  eventId: string;
}

export interface CrashMarker {
  seq: number;
  ts: string;
  eventId: string;
  type: "crash_detected" | "step_retried_after_crash" | "chaos_injected";
  issueKey?: string;
  message: string;
}

export interface CityMetrics {
  queued: number;
  merged: number;
  needsHuman: number;
  rejected: number;
  rolledBack: number;
  crashes: number;
  retriesAfterCrash: number;
  tirionRuns: number;
  debtMinutesBurned: number;
  costUsd: number;
}

export interface LogEntry {
  seq: number;
  id: string;
  ts: string;
  agent: AgentName;
  type: EventType;
  issueKey?: string;
  state?: IssueState;
  message: string;
  line: string;
  synthetic: boolean;
}

export interface HeartbeatSnapshot {
  pid: number;
  ts: string;
  shiftId: string;
}

export type ShiftStatus = "IDLE" | "RUNNING" | "PATROL" | "ENDED" | "CRASHED";

export interface CityState {
  shiftId: string | null;
  shiftStatus: ShiftStatus;
  startedAt: string | null;
  endedAt: string | null;
  lastSeq: number;
  lastEventTs: string | null;
  activeIssueKey: string | null;
  activeAgent: AgentName | null;
  hasSynthetic: boolean;
  blackout: boolean;
  blackoutReason: string | null;
  seenIds: Record<string, true>;
  buildings: Record<BuildingId, BuildingState>;
  drones: Record<string, DroneState>;
  gates: Record<string, GateCheckEntry>;
  crashMarkers: CrashMarker[];
  metrics: CityMetrics;
  logs: LogEntry[];
  lastEvent: LedgerEvent | null;
}
