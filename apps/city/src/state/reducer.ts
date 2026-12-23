import type { AgentName, IssueState, LedgerEvent } from "@vegapunk/contract";
import { BUILDING_IDS } from "./theme.js";
import type {
  BuildingId,
  BuildingState,
  CityState,
  DroneState,
  HeartbeatSnapshot,
  LogEntry,
  ProvenanceRecord,
} from "./types.js";

const MAX_LOG_ENTRIES = 200;
export const DEFAULT_BLACKOUT_THRESHOLD_MS = 15_000;

function createInitialBuildings(): Record<BuildingId, BuildingState> {
  const result = {} as Record<BuildingId, BuildingState>;
  for (const id of BUILDING_IDS) {
    result[id] = {
      id,
      active: false,
      alert: false,
      visitCount: 0,
    };
  }
  return result;
}

export function createInitialCityState(): CityState {
  return {
    shiftId: null,
    shiftStatus: "IDLE",
    startedAt: null,
    endedAt: null,
    lastSeq: 0,
    lastEventTs: null,
    activeIssueKey: null,
    activeAgent: null,
    hasSynthetic: false,
    blackout: false,
    blackoutReason: null,
    seenIds: {},
    buildings: createInitialBuildings(),
    drones: {},
    gates: {},
    crashMarkers: [],
    metrics: {
      queued: 0,
      merged: 0,
      needsHuman: 0,
      rejected: 0,
      rolledBack: 0,
      crashes: 0,
      retriesAfterCrash: 0,
      tirionRuns: 0,
      debtMinutesBurned: 0,
      costUsd: 0,
    },
    logs: [],
    lastEvent: null,
  };
}

function formatLogLine(event: LedgerEvent): string {
  const scope = event.issueKey ? ` (${event.issueKey})` : "";
  const stateTag = event.state ? ` [${event.state}]` : "";
  const prefix = event.synthetic ? "[SIMULATED] " : "";
  return `${event.ts} #${String(event.seq).padStart(4, "0")} ${event.agent.padEnd(10)} ${event.type}${scope}${stateTag} | ${prefix}${event.message}`;
}

function toProvenance(event: LedgerEvent): ProvenanceRecord {
  return {
    eventId: event.id,
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    agent: event.agent,
    message: event.message,
    issueKey: event.issueKey,
    commitSha: event.evidence?.commitSha,
    prUrl: event.evidence?.prUrl,
    sonarUrl: event.evidence?.sonarUrl,
    branch: event.evidence?.branch,
    testsBefore: event.evidence?.testsBefore,
    testsAfter: event.evidence?.testsAfter,
    rationale: typeof event.data?.rationale === "string" ? event.data.rationale : undefined,
  };
}

function buildingForEvent(event: LedgerEvent, current?: BuildingId): BuildingId {
  const stepId = typeof event.data?.stepId === "string" ? event.data.stepId : undefined;
  if (stepId) {
    switch (stepId) {
      case "claim":
        return "shaka_dome";
      case "prepare_wt":
      case "fix":
        return "edison_workshop";
      case "local_checks":
      case "sonar_gate":
        return "pythagoras_lab";
      case "commit_push":
      case "open_pr":
      case "merge_or_queue":
        return "mainland_bridge";
      case "decide":
        return "shaka_dome";
      case "record":
        return "punk_records";
    }
  }

  switch (event.type) {
    case "shift_started":
    case "shift_resumed":
    case "shift_ended":
    case "report_written":
      return "punk_records";
    case "batch_selected":
      return "sonar_harbor";
    case "issue_claimed":
      return "shaka_dome";
    case "fix_started":
    case "fix_produced":
      return "edison_workshop";
    case "gate_result":
      return "pythagoras_lab";
    case "pr_opened":
    case "pr_merged":
    case "queued_for_human":
    case "issue_rejected":
      return "mainland_bridge";
    case "rollback":
    case "patrol_tick":
      return "atlas_dock";
    case "budget_update":
      return "york_vault";
    case "crash_detected":
    case "step_retried_after_crash":
    case "chaos_injected":
      return current ?? "punk_records";
    default:
      return current ?? buildingForAgent(event.agent);
  }
}

function buildingForAgent(agent: AgentName): BuildingId {
  switch (agent) {
    case "shaka":
      return "shaka_dome";
    case "edison":
      return "edison_workshop";
    case "pythagoras":
    case "lilith":
      return "pythagoras_lab";
    case "york":
      return "york_vault";
    case "atlas":
      return "atlas_dock";
    case "system":
      return "punk_records";
  }
}

function cloneBuildings(buildings: Record<BuildingId, BuildingState>): Record<BuildingId, BuildingState> {
  const next = {} as Record<BuildingId, BuildingState>;
  for (const id of BUILDING_IDS) {
    const b = buildings[id];
    next[id] = { ...b, active: false };
  }
  return next;
}

function ensureDrone(
  drones: Record<string, DroneState>,
  issueKey: string,
  event: LedgerEvent
): DroneState {
  const existing = drones[issueKey];
  if (existing) {
    return { ...existing };
  }
  return {
    issueKey,
    state: event.state ?? "QUEUED",
    agent: event.agent,
    buildingId: "sonar_harbor",
    lastEventId: event.id,
    lastTs: event.ts,
    lastMessage: event.message,
    costUsd: 0,
    debtMinutes: 0,
    provenance: toProvenance(event),
  };
}

function applyBatchSelected(
  drones: Record<string, DroneState>,
  event: LedgerEvent
): number {
  const rawKeys = event.data?.issueKeys;
  if (!Array.isArray(rawKeys)) {
    return 0;
  }
  let added = 0;
  for (const item of rawKeys) {
    if (typeof item === "string" && item.length > 0 && !drones[item]) {
      drones[item] = {
        issueKey: item,
        state: "QUEUED",
        agent: "shaka",
        buildingId: "sonar_harbor",
        lastEventId: event.id,
        lastTs: event.ts,
        lastMessage: event.message,
        costUsd: 0,
        debtMinutes: 0,
        provenance: toProvenance(event),
      };
      added += 1;
    }
  }
  return added;
}

function applyGateResult(
  gates: Record<string, { gateId: string; status: string; reason: string; issueKey?: string; ts: string; eventId: string }>,
  event: LedgerEvent
): void {
  const gate = event.data?.gate as
    | { gateId?: unknown; status?: unknown; reason?: unknown }
    | undefined;
  if (gate && typeof gate.gateId === "string") {
    const key = `${event.issueKey ?? "shift"}:${gate.gateId}`;
    gates[key] = {
      gateId: gate.gateId,
      status: typeof gate.status === "string" ? gate.status : "inconclusive",
      reason: typeof gate.reason === "string" ? gate.reason : event.message,
      issueKey: event.issueKey,
      ts: event.ts,
      eventId: event.id,
    };
  }
}

function applyTerminalTransition(
  metrics: CityState["metrics"],
  prevState: IssueState | undefined,
  nextState: IssueState | undefined,
  event: LedgerEvent
): void {
  if (
    prevState === "REJECTED" &&
    nextState &&
    nextState !== "REJECTED" &&
    metrics.rejected > 0
  ) {
    metrics.rejected -= 1;
  }
  if (event.type === "pr_merged" || (nextState === "MERGED" && prevState !== "MERGED")) {
    metrics.merged += 1;
    if (prevState === "NEEDS_HUMAN" && metrics.needsHuman > 0) {
      metrics.needsHuman -= 1;
    }
  } else if (
    event.type === "queued_for_human" ||
    (nextState === "NEEDS_HUMAN" && prevState !== "NEEDS_HUMAN")
  ) {
    metrics.needsHuman += 1;
  } else if (
    event.type === "issue_rejected" ||
    (nextState === "REJECTED" && prevState !== "REJECTED")
  ) {
    metrics.rejected += 1;
  } else if (
    event.type === "rollback" ||
    (nextState === "ROLLED_BACK" && prevState !== "ROLLED_BACK")
  ) {
    metrics.rolledBack += 1;
    if (prevState === "MERGED" && metrics.merged > 0) {
      metrics.merged -= 1;
    }
  }
}

/**
 * Pure ledger projection: state = fold(events).
 * Every visual transition, metric, and provenance link is derived strictly from LedgerEvent records.
 */
export function reduceLedgerEvent(state: CityState, event: LedgerEvent): CityState {
  if (state.seenIds[event.id]) {
    return state;
  }

  const provenance = toProvenance(event);
  const seenIds: Record<string, true> = { ...state.seenIds, [event.id]: true };
  const buildings = cloneBuildings(state.buildings);
  const drones: Record<string, DroneState> = { ...state.drones };
  const gates = { ...state.gates };
  const metrics = { ...state.metrics };
  const crashMarkers = [...state.crashMarkers];

  let shiftId = state.shiftId ?? event.shiftId;
  let shiftStatus = state.shiftStatus;
  let startedAt = state.startedAt;
  let endedAt = state.endedAt;
  let blackout = state.blackout;
  let blackoutReason = state.blackoutReason;
  let activeIssueKey = event.issueKey ?? state.activeIssueKey;
  const activeAgent = event.agent !== "system" ? event.agent : state.activeAgent;

  if (event.type === "shift_started") {
    shiftId = event.shiftId;
    shiftStatus = "RUNNING";
    startedAt = startedAt ?? event.ts;
    blackout = false;
    blackoutReason = null;
  } else if (event.type === "shift_resumed") {
    shiftId = event.shiftId;
    shiftStatus = "RUNNING";
    blackout = false;
    blackoutReason = null;
  } else if (event.type === "shift_ended") {
    shiftStatus = "ENDED";
    endedAt = event.ts;
  } else if (event.type === "patrol_tick") {
    if (shiftStatus !== "ENDED") {
      shiftStatus = "PATROL";
    }
  } else if (event.type === "crash_detected" || event.type === "chaos_injected") {
    metrics.crashes += 1;
    shiftStatus = "CRASHED";
    crashMarkers.push({
      seq: event.seq,
      ts: event.ts,
      eventId: event.id,
      type: event.type,
      issueKey: event.issueKey,
      message: event.message,
    });
  } else if (event.type === "step_retried_after_crash") {
    metrics.retriesAfterCrash += 1;
    crashMarkers.push({
      seq: event.seq,
      ts: event.ts,
      eventId: event.id,
      type: "step_retried_after_crash",
      issueKey: event.issueKey,
      message: event.message,
    });
  }

  if (event.type === "batch_selected") {
    metrics.queued += applyBatchSelected(drones, event);
  }

  if (event.type === "budget_update") {
    const usd = event.evidence?.costUsd ?? (typeof event.data?.usdSpent === "number" ? event.data.usdSpent : 0);
    metrics.costUsd = Number((metrics.costUsd + usd).toFixed(4));
    if (typeof event.data?.tirionRuns === "number") {
      metrics.tirionRuns = Math.max(metrics.tirionRuns, event.data.tirionRuns);
    } else {
      metrics.tirionRuns += 1;
    }
  }

  if (event.type === "gate_result") {
    applyGateResult(gates, event);
  }

  if (event.evidence?.debtMinutes) {
    metrics.debtMinutesBurned += event.evidence.debtMinutes;
  }

  const targetBuilding = buildingForEvent(
    event,
    event.issueKey ? drones[event.issueKey]?.buildingId : undefined
  );
  const bState = buildings[targetBuilding];
  bState.active = true;
  bState.visitCount += 1;
  bState.lastProvenance = provenance;
  if (
    event.type === "crash_detected" ||
    event.type === "issue_rejected" ||
    event.type === "rollback"
  ) {
    bState.alert = true;
  } else if (event.type === "shift_resumed" || event.type === "pr_merged") {
    bState.alert = false;
  }

  if (event.issueKey) {
    const prevState = drones[event.issueKey]?.state;
    const drone = ensureDrone(drones, event.issueKey, event);
    drone.buildingId = targetBuilding;
    drone.agent = event.agent !== "system" ? event.agent : drone.agent;
    drone.lastEventId = event.id;
    drone.lastTs = event.ts;
    drone.lastMessage = event.message;
    drone.provenance = provenance;
    if (event.state) {
      drone.state = event.state;
    }
    if (typeof event.data?.stepId === "string") {
      drone.stepId = event.data.stepId;
    }
    if (event.evidence?.commitSha) {
      drone.commitSha = event.evidence.commitSha;
    }
    if (event.evidence?.prUrl) {
      drone.prUrl = event.evidence.prUrl;
    }
    if (event.evidence?.sonarUrl) {
      drone.sonarUrl = event.evidence.sonarUrl;
    }
    if (event.evidence?.branch) {
      drone.branch = event.evidence.branch;
    }
    if (event.evidence?.testsBefore) {
      drone.testsBefore = event.evidence.testsBefore;
    }
    if (event.evidence?.testsAfter) {
      drone.testsAfter = event.evidence.testsAfter;
    }
    if (typeof event.data?.rationale === "string") {
      drone.rationale = event.data.rationale;
    }
    if (event.evidence?.costUsd) {
      drone.costUsd = Number((drone.costUsd + event.evidence.costUsd).toFixed(4));
    }
    if (event.evidence?.debtMinutes) {
      drone.debtMinutes += event.evidence.debtMinutes;
    }
    if (event.type === "queued_for_human" || event.type === "issue_rejected" || event.type === "rollback") {
      drone.reason = event.message;
    }

    applyTerminalTransition(metrics, prevState, event.state, event);
    drones[event.issueKey] = drone;
    activeIssueKey = event.issueKey;
  }

  const logEntry: LogEntry = {
    seq: event.seq,
    id: event.id,
    ts: event.ts,
    agent: event.agent,
    type: event.type,
    issueKey: event.issueKey,
    state: event.state,
    message: event.message,
    line: formatLogLine(event),
    synthetic: event.synthetic === true,
  };
  const logs = [...state.logs, logEntry];
  if (logs.length > MAX_LOG_ENTRIES) {
    logs.splice(0, logs.length - MAX_LOG_ENTRIES);
  }

  return {
    shiftId,
    shiftStatus,
    startedAt,
    endedAt,
    lastSeq: Math.max(state.lastSeq, event.seq),
    lastEventTs: event.ts,
    activeIssueKey,
    activeAgent,
    hasSynthetic: state.hasSynthetic || event.synthetic === true,
    blackout,
    blackoutReason,
    seenIds,
    buildings,
    drones,
    gates,
    crashMarkers,
    metrics,
    logs,
    lastEvent: event,
  };
}

/** Fold an ordered array of ledger events into a complete CityState. */
export function foldLedger(events: readonly LedgerEvent[]): CityState {
  let state = createInitialCityState();
  for (const event of events) {
    state = reduceLedgerEvent(state, event);
  }
  return state;
}

/**
 * Derive BLACKOUT strictly from heartbeat freshness (never scripted).
 * Returns blackout=true when the heartbeat timestamp is older than thresholdMs.
 */
export function deriveBlackout(
  state: CityState,
  heartbeat: HeartbeatSnapshot | null,
  nowMs: number,
  thresholdMs: number = DEFAULT_BLACKOUT_THRESHOLD_MS
): CityState {
  if (state.shiftStatus === "ENDED" || state.shiftStatus === "IDLE") {
    if (!state.blackout) {
      return state;
    }
    return { ...state, blackout: false, blackoutReason: null };
  }

  if (!heartbeat) {
    return {
      ...state,
      blackout: true,
      blackoutReason: "Heartbeat file missing while shift is active",
    };
  }

  const hbMs = Date.parse(heartbeat.ts);
  if (Number.isNaN(hbMs)) {
    return {
      ...state,
      blackout: true,
      blackoutReason: "Invalid heartbeat timestamp",
    };
  }

  const ageMs = nowMs - hbMs;
  if (ageMs > thresholdMs) {
    return {
      ...state,
      blackout: true,
      blackoutReason: `Heartbeat stale (${Math.round(ageMs / 1000)}s > ${Math.round(thresholdMs / 1000)}s)`,
    };
  }

  if (!state.blackout) {
    return state;
  }
  return { ...state, blackout: false, blackoutReason: null };
}
