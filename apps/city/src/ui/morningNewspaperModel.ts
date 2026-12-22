import type { LedgerEvent as ContractLedgerEvent } from "@vegapunk/contract";
import {
  buildComicSpec,
  buildVoiceScript,
  isCompliantSatelliteNote,
  renderComicSvg,
  sanitizeFailureDetail,
  type MorningReportOutput,
  type MorningReportSummary,
  type ReportData,
  type SonarBeforeAfterEvidence,
} from "@vegapunk/report";
import type { AgentId, BuildingId } from "./city-types.js";
import { formatShortTime, toUiEvent, type ReportSatelliteCard } from "./cityViewHelpers.js";
import { AGENTS } from "./city-theme.js";
import { readPanelCopy } from "./ComicStrip.js";
import { defaultHooks, STEP_BUILDING } from "./ledger.js";
import { MORNING_NEWSPAPER_CSS } from "./morningNewspaperStyles.js";
import {
  BUILDING_TO_ROOM,
  computeUniqueSeatsForAgents,
  deriveCitySnapshot,
  ROOM_LABELS,
} from "./officeEngine.js";
import { renderVintageComicSvg, type VintagePanelCopy } from "./renderVintageComic.js";
import { VOICE_CSS } from "./VoiceBriefingPlayer.js";
import { OFFICE_MAP, ROOM_REGIONS, SPRITES } from "../officeAssets.js";

export const NEWSPAPER_ASSET_FILES = [
  "paper.jpg",
  "masthead.png",
  "emblem.png",
  "office.jpg",
  "stamp-seal.png",
  "stamp-rejected.png",
  "stamp-retried.png",
  "stamp-approval.png",
  "stamp-done.png",
  "portrait.png",
  "portrait_d64c6d.png",
  "portrait_a4d2d3.png",
  "portrait_807041.png",
  "portrait_1.png",
  "portrait_b0c6fc.png",
] as const;

const PORTRAIT_BY_AGENT: Record<AgentId, string> = {
  shaka: "portrait.png",
  edison: "portrait_d64c6d.png",
  pythagoras: "portrait_a4d2d3.png",
  lilith: "portrait_807041.png",
  york: "portrait_1.png",
  atlas: "portrait_b0c6fc.png",
};

const REDACTION_MARKERS = [
  "[LOCAL_PATH]",
  "[REDACTED_TOKEN]",
  "[REDACTED_EMAIL]",
  "[REDACTED_PATH]",
] as const;

export const DEADPAN_COLUMNIST_QUIPS: Record<
  AgentId,
  { active: string; calm: string; standby: string }
> = {
  shaka: {
    active: "Reviewed the queue, picked what looked safe, regretted nothing. Mostly.",
    calm: "Triaged candidates, avoided known conflicts, kept the desk dry.",
    standby: "Scanned the backlog desk and kept the chair warm.",
  },
  edison: {
    active: "Fixed with confidence. Confidence was not requested.",
    calm: "Patched the assigned file in a clean worktree and stepped away.",
    standby: "Kept worktrees swept while awaiting assignments.",
  },
  pythagoras: {
    active: "Trusts nothing, including Edison.",
    calm: "Checked local suites and waited out SonarQube without blinking.",
    standby: "Guarded the verification door with the velvet rope latched.",
  },
  lilith: {
    active: "Sees danger in every span. Is not always wrong.",
    calm: "Reviewed diffs for fragile assumptions and cleared safe merges.",
    standby: "Kept watch for stray accessible spans in the queue.",
  },
  york: {
    active: "Counted every token and would like that noted.",
    calm: "Tracked spend per issue and kept the ledger balanced.",
    standby: "Watched the token meter idle under the cap.",
  },
  atlas: {
    active: "Reverted a merge without hesitation or apology.",
    calm: "Patrolled the target branch through sunrise with clear checks.",
    standby: "Maintained watch on the main dock until morning.",
  },
};

export type TextSegment =
  | { kind: "text"; value: string }
  | { kind: "redact"; value: string };

export interface NewspaperFiveLineRow {
  label: string;
  value: string;
  eventId: string;
}

export interface NewspaperBriefCard {
  title: string;
  text: string;
  eventId: string;
  badgeText?: string;
  badgeTone?: "merged" | "rejected" | "human" | "reverted";
}

export interface NewspaperBouncerStage {
  label: string;
  count: number;
  dropped: number;
  percent: number;
  eventId: string;
}

export interface NewspaperReceiptLine {
  label: string;
  amount: string;
  eventId: string;
}

export interface NewspaperThermalReceipt {
  items: readonly NewspaperReceiptLine[];
  attempted: number;
  merged: number;
  costPerMerge: string;
  totalUsd: string;
  eventId: string;
}

export interface NewspaperStatGroup {
  title: string;
  subtitle: string;
  rows: ReadonlyArray<readonly [string, string]>;
}

export interface NewspaperIncidentItem {
  id: string;
  issueKey: string;
  time: string;
  stampFile: string;
  stampAlt: string;
  verdictLabel: string;
  verdictTone: "rejected" | "reverted" | "human";
  clipText: string;
  detailText: string;
  debtMinutes: number;
  isWanted: boolean;
}

export interface NewspaperEvidenceCard {
  issueKey: string;
  isMerged: boolean;
  stampFile: string;
  stampAlt: string;
  verdictLabel: string;
  verdictTone: "merged" | "human";
  testsLabel: string;
  debtLabel: string;
  allegedCrime: string;
  bodyText: string;
  eventId: string;
  prUrl?: string;
  sonarUrl?: string;
}

export interface NewspaperCrewItem {
  id: AgentId;
  name: string;
  role: string;
  eventCount: number;
  portraitFile: string;
  columnistQuip: string;
  factualLine: string;
  footerTag: string;
  eventId: string;
}

export interface NewspaperCctvActor {
  id: AgentId;
  name: string;
  spriteSrc: string;
  xPct: number;
  yPct: number;
  status: string;
  badge: string | null;
  isTarget: boolean;
}

export interface NewspaperCctvItem {
  id: string;
  seq: number;
  cameraLabel: string;
  time: string;
  caption: string;
  stepLabel: string;
  issueKey?: string;
  focusRoomLabel: string;
  mapSrc: string;
  panLeftPct: number;
  panTopPct: number;
  zoomPct: number;
  isBlackout: boolean;
  actors: NewspaperCctvActor[];
}

function clampPct(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveCctvStep(ev: ContractLedgerEvent): string | undefined {
  const dataStep = ev.data?.step;
  if (typeof dataStep === "string" && dataStep.length > 0) return dataStep;
  const matched = /at step ([a-z_]+)/i.exec(ev.message);
  return matched?.[1];
}

function resolveCctvTargetAgent(
  ev: ContractLedgerEvent,
  stepBuilding?: BuildingId
): AgentId {
  if (ev.agent !== "system") return ev.agent;
  if (stepBuilding) {
    const owner = (Object.keys(AGENTS) as AgentId[]).find(
      (id) => AGENTS[id].home === stepBuilding
    );
    if (owner) return owner;
  }
  return ev.type === "step_retried_after_crash" ? "edison" : "shaka";
}

function buildCctvFrame(
  events: readonly ContractLedgerEvent[],
  evIdx: number,
  frameIdx: number
): NewspaperCctvItem {
  const ev = events[evIdx]!;
  const stepName = resolveCctvStep(ev);
  const stepBuilding =
    stepName && stepName in STEP_BUILDING
      ? STEP_BUILDING[stepName as keyof typeof STEP_BUILDING]
      : undefined;
  const targetAgent = resolveCctvTargetAgent(ev, stepBuilding);
  const isBlackout = ev.type === "crash_detected" || ev.type === "chaos_injected";
  const snap = deriveCitySnapshot({
    events: events.slice(0, evIdx + 1).map(toUiEvent),
    hooks: defaultHooks,
    nightMode: true,
  });

  const agentIds = Object.keys(AGENTS) as AgentId[];
  const targetRooms = {} as Record<AgentId, string>;
  for (const id of agentIds) {
    targetRooms[id] = snap.agents[id]?.room ?? "briefing";
  }

  const stepRoom = stepBuilding ? BUILDING_TO_ROOM[stepBuilding] : undefined;
  const focusRoom =
    stepRoom ??
    (snap.warnRoom || snap.glowRoom || targetRooms[targetAgent]) ??
    "briefing";
  if (stepRoom) {
    targetRooms[targetAgent] = stepRoom;
  }

  const seats = computeUniqueSeatsForAgents(targetRooms, agentIds);
  const roomReg = ROOM_REGIONS[focusRoom] ?? { x: 10, y: 10, w: 30, h: 30 };
  const targetSeat = seats[targetAgent] ?? {
    x: roomReg.x + roomReg.w * 0.5,
    y: roomReg.y + roomReg.h * 0.55,
  };

  const zooms = [168, 182, 174, 190];
  const xNudge = [-2.5, 2.5, -1.5, 3];
  const yNudge = [-2, 1.5, 2.5, -1.5];
  const zoomPct = zooms[frameIdx % zooms.length] ?? 175;
  const focusX = targetSeat.x * 0.72 + (roomReg.x + roomReg.w * 0.5) * 0.28 + (xNudge[frameIdx % xNudge.length] ?? 0);
  const focusY = targetSeat.y * 0.72 + (roomReg.y + roomReg.h * 0.5) * 0.28 + (yNudge[frameIdx % yNudge.length] ?? 0);

  const panLeftPct = Math.round(clampPct(50 - (focusX / 100) * zoomPct, 100 - zoomPct, 0) * 10) / 10;
  const panTopPct = Math.round(clampPct(50 - (focusY / 100) * zoomPct, 100 - zoomPct, 0) * 10) / 10;

  const focusRoomLabel = ROOM_LABELS[focusRoom] ?? "EGGHEAD CORRIDOR";
  const actors: NewspaperCctvActor[] = agentIds.map((id) => {
    const pos = seats[id] ?? { x: 50, y: 50 };
    const snapAgent = snap.agents[id];
    return {
      id,
      name: AGENTS[id].name,
      spriteSrc: SPRITES[id]?.frontLarge ?? "./assets/characters/shaka/front_256.png",
      xPct: pos.x,
      yPct: pos.y,
      status: snapAgent?.status ?? "idle",
      badge: snapAgent?.badge ?? null,
      isTarget: id === targetAgent,
    };
  });

  return {
    id: ev.id,
    seq: ev.seq,
    cameraLabel: `CAM-0${frameIdx + 1} · ${focusRoomLabel.toUpperCase()}`,
    time: formatShortTime(ev.ts),
    caption:
      ev.type === "step_retried_after_crash"
        ? `RECOVERY FRAME: ${sanitizeFailureDetail(ev.message, 120)}`
        : `POWER OUTAGE: ${sanitizeFailureDetail(ev.message, 120)}`,
    stepLabel: stepName ?? ev.type,
    issueKey: ev.issueKey,
    focusRoomLabel,
    mapSrc: OFFICE_MAP,
    panLeftPct,
    panTopPct,
    zoomPct,
    isBlackout,
    actors,
  };
}

export interface MorningNewspaperViewModel {
  shiftId: string;
  hasSynthetic: boolean;
  motto: string;
  priceLabel: string;
  subhead: string;
  volLabel: string;
  dateLabel: string;
  shiftTimeLabel: string;
  dispatchLabel: string;
  headline: string;
  deck: string;
  fiveLineSummary: readonly NewspaperFiveLineRow[];
  figcaption: string;
  leadStory: string;
  economicsStory: string[];
  correctionNotice: NewspaperBriefCard;
  obituaries: readonly NewspaperBriefCard[];
  awards: readonly NewspaperBriefCard[];
  classifieds: NewspaperBriefCard;
  weather: NewspaperBriefCard;
  quoteOfTheNight: NewspaperBriefCard | null;
  rateLimitWire: NewspaperBriefCard;
  bouncerFunnel: readonly NewspaperBouncerStage[];
  thermalReceipt: NewspaperThermalReceipt;
  cctvFrames: readonly NewspaperCctvItem[];
  dispatchQuote: string;
  stats: readonly NewspaperStatGroup[];
  incidentCount: number;
  incidents: readonly NewspaperIncidentItem[];
  wantedPosters: readonly NewspaperIncidentItem[];
  needsHumanCount: number;
  mergedCount: number;
  evidenceCards: readonly NewspaperEvidenceCard[];
  activeCrewCount: number;
  crewCards: readonly NewspaperCrewItem[];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Splits text on scrubbed redaction markers so callers can render black censor bars safely. */
export function splitRedactedSegments(text: string): TextSegment[] {
  const out: TextSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let bestIdx = -1;
    let bestMarker = "";
    for (const marker of REDACTION_MARKERS) {
      const found = text.indexOf(marker, cursor);
      if (found !== -1 && (bestIdx === -1 || found < bestIdx)) {
        bestIdx = found;
        bestMarker = marker;
      }
    }
    if (bestIdx === -1) {
      out.push({ kind: "text", value: text.slice(cursor) });
      break;
    }
    if (bestIdx > cursor) {
      out.push({ kind: "text", value: text.slice(cursor, bestIdx) });
    }
    out.push({ kind: "redact", value: bestMarker });
    cursor = bestIdx + bestMarker.length;
  }
  return out;
}

function escapeHtmlWithRedactions(value: string): string {
  return splitRedactedSegments(value)
    .map((seg) =>
      seg.kind === "redact"
        ? `<mark class="mnp-redact" title="Scrubbed by ledger privacy filter">████████</mark>`
        : escapeHtml(seg.value)
    )
    .join("");
}

function formatShortMonthDay(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  return parsed
    .toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    })
    .toUpperCase();
}

function extractIsoCalendarDate(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return match?.[1] ?? "";
}

/** Formats the shift's exact start and end timestamp window for the broadsheet dateline. */
export function formatShiftTimeWindow(
  startedAt: string | null,
  endedAt: string | null,
  events: readonly ContractLedgerEvent[]
): string {
  const startIso = startedAt ?? events[0]?.ts ?? null;
  if (!startIso) {
    return "";
  }
  const startClock = formatShortTime(startIso);
  if (endedAt) {
    const endClock = formatShortTime(endedAt);
    const startDay = extractIsoCalendarDate(startIso);
    const endDay = extractIsoCalendarDate(endedAt);
    if (startDay && endDay && startDay !== endDay) {
      return `${formatShortMonthDay(startIso)} ${startClock} – ${formatShortMonthDay(endedAt)} ${endClock}`;
    }
    return `${startClock} – ${endClock}`;
  }
  const lastTs = events.length > 0 ? events[events.length - 1]!.ts : null;
  if (lastTs && lastTs !== startIso) {
    return `${startClock} – ${formatShortTime(lastTs)} (LIVE)`;
  }
  return `${startClock} – LIVE`;
}

function formatDispatchDate(iso: string | null): string {
  if (!iso) {
    return "NIGHT SHIFT EDITION";
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return "NIGHT SHIFT EDITION";
  }
  return parsed
    .toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    })
    .toUpperCase();
}

function formatSubheadShiftLabel(shiftId: string): string {
  const upper = shiftId.toUpperCase();
  return upper.startsWith("SHIFT") ? `EDITION ${upper}` : `SHIFT ${upper}`;
}

function findLastEventId(
  events: readonly ContractLedgerEvent[],
  predicate: (ev: ContractLedgerEvent) => boolean,
  fallbackId: string
): string {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (predicate(events[i]!)) {
      return events[i]!.id;
    }
  }
  return fallbackId;
}

function buildLatestEventByAgent(
  events: readonly ContractLedgerEvent[],
  fallbackShiftId: string
): Record<AgentId, { tag: string; eventId: string }> {
  const fallbackEvent = events[events.length - 1]?.id ?? `${fallbackShiftId}:shift:0`;
  const result = {} as Record<AgentId, { tag: string; eventId: string }>;
  for (const id of Object.keys(AGENTS) as AgentId[]) {
    result[id] = { tag: fallbackShiftId.toUpperCase(), eventId: fallbackEvent };
  }
  for (const ev of events) {
    const agent = ev.agent as AgentId;
    if (agent in AGENTS) {
      result[agent] = {
        tag: (ev.issueKey ?? fallbackShiftId).toUpperCase(),
        eventId: ev.id,
      };
    }
  }
  return result;
}

function buildHeadline(s: MorningReportSummary): string {
  if (s.attempted === 0) {
    return "Night Watch Logs 0 Candidates; Crew Stays on Standby";
  }
  return `Night Shift Merges ${s.merged}, Rejects ${s.rejected}, Reverts ${s.rolledBack}; Nobody Wakes Anyone Up`;
}

function buildCorrectionNotice(
  s: MorningReportSummary,
  sonarEvidence: SonarBeforeAfterEvidence | null,
  shiftEndEventId: string
): NewspaperBriefCard {
  const b = sonarEvidence?.before;
  const a = sonarEvidence?.after;
  if (b && a) {
    const sonarReduced = b.debtMinutes - a.debtMinutes;
    if (s.debtMinutesBurned !== sonarReduced) {
      const sign = sonarReduced >= 0 ? `-${sonarReduced}m` : `+${Math.abs(sonarReduced)}m`;
      return {
        title: "Corrections & Clarifications",
        text: `The ledger summed ${s.debtMinutesBurned}m of debt across merged fixes. SonarQube, upon main re-analysis (${b.debtMinutes}m → ${a.debtMinutes}m, net ${sign}), would like a word.`,
        eventId: shiftEndEventId,
      };
    }
    return {
      title: "Corrections & Clarifications",
      text: `Ledger debt summed (${s.debtMinutesBurned}m) matches SonarQube main re-analysis (${sonarReduced}m). For once, both counters agree.`,
      eventId: shiftEndEventId,
    };
  }
  return {
    title: "Corrections & Clarifications",
    text: `Ledger totaled ${s.debtMinutesBurned}m burned. Main before/after SonarQube snapshots were not attached for cross-examination.`,
    eventId: shiftEndEventId,
  };
}

function buildObituaries(events: readonly ContractLedgerEvent[], shiftEndEventId: string): NewspaperBriefCard[] {
  const rollbacks = events.filter((ev) => ev.type === "rollback");
  if (rollbacks.length === 0) {
    return [
      {
        title: "Branch Obituary",
        text: "No reverts filed this shift. Main remained upright through sunrise.",
        eventId: shiftEndEventId,
        badgeText: "MAIN INTACT",
        badgeTone: "merged",
      },
    ];
  }
  return rollbacks.map((ev) => ({
    title: `Obituary: ${ev.issueKey ?? "Reverted Merge"}`,
    text: `${ev.issueKey ?? "Merged PR"}, landed earlier tonight, reverted at ${formatShortTime(ev.ts)}. Cause: ${sanitizeFailureDetail(ev.message, 150)}. Survived by revert commit.`,
    eventId: ev.id,
    badgeText: "REVERTED",
    badgeTone: "reverted",
  }));
}

function buildNightShiftAwards(
  events: readonly ContractLedgerEvent[],
  s: MorningReportSummary
): NewspaperBriefCard[] {
  const awards: NewspaperBriefCard[] = [];

  const confidentReject = s.failures.find((f) => {
    if (f.kind !== "rejected") return false;
    const low = f.message.toLowerCase();
    return (
      low.includes("fixed cleanly") ||
      low.includes("syntactically correct") ||
      low.includes("no further action")
    );
  });
  if (confidentReject) {
    awards.push({
      title: "Award: Most Confident Claim",
      text: `${confidentReject.issueKey ?? "Edison"} claimed "${sanitizeFailureDetail(confidentReject.message, 130)}" right before failing verification.`,
      eventId: confidentReject.eventId,
      badgeText: "REJECTED",
      badgeTone: "rejected",
    });
  }

  const scopeCatch = events.find((ev) => {
    const gate = ev.data?.gate as Record<string, unknown> | undefined;
    return (
      ev.type === "gate_result" &&
      gate?.gateId === "scope_ok" &&
      String(gate?.status ?? "").toUpperCase() === "FAIL"
    );
  });
  if (scopeCatch) {
    const gate = scopeCatch.data?.gate as Record<string, unknown>;
    awards.push({
      title: "Award: Best Catch",
      text: `Pythagoras flagged unexpected file modifications on ${scopeCatch.issueKey ?? "candidate"}: ${sanitizeFailureDetail(String(gate.reason ?? scopeCatch.message), 120)}`,
      eventId: scopeCatch.id,
      badgeText: "BLOCKED",
      badgeTone: "rejected",
    });
  }

  const humanEvents = events.filter((ev) => ev.type === "queued_for_human");
  const humanByKey = new Map<string, ContractLedgerEvent>();
  for (const ev of humanEvents) {
    humanByKey.set(ev.issueKey ?? ev.id, ev);
  }
  const uniqueHumanEvents = [...humanByKey.values()];
  const spanCount = uniqueHumanEvents.filter(
    (ev) => ev.message.toLowerCase().includes("span") || ev.message.toLowerCase().includes("keyboard")
  ).length;
  if (uniqueHumanEvents.length > 0) {
    awards.push({
      title: "Award: Lilith's Accessibility Beat",
      text:
        spanCount > 0
          ? `Asked about missing keyboard / span semantics on ${spanCount} of ${uniqueHumanEvents.length} queued PR(s).`
          : `Queued ${uniqueHumanEvents.length} PR(s) for human review before touching main.`,
      eventId: uniqueHumanEvents[0]!.id,
      badgeText: "NEEDS A HUMAN",
      badgeTone: "human",
    });
  }
  return awards;
}

function selectColumnistQuip(agent: AgentId, s: MorningReportSummary): string {
  const pool = DEADPAN_COLUMNIST_QUIPS[agent];
  if (s.attempted === 0) {
    return pool.standby;
  }
  const activeCondition =
    (agent === "pythagoras" && s.rejected > 0) ||
    (agent === "edison" && s.rejected > 0) ||
    (agent === "lilith" && s.needsHuman > 0) ||
    (agent === "atlas" && s.rolledBack > 0) ||
    agent === "shaka" ||
    agent === "york";
  const candidate = activeCondition ? pool.active : pool.calm;
  return isCompliantSatelliteNote(candidate, s) ? candidate : pool.calm;
}

function didIssuePassGate(row: MorningReportSummary["issues"][number], gateId: string): boolean {
  const outcome = (row.gateOutcomes ?? []).find((g) => g.gateId === gateId);
  return String(outcome?.status ?? "").toUpperCase() === "PASS";
}

function buildBouncerFunnel(
  s: MorningReportSummary,
  shiftEndEventId: string
): NewspaperBouncerStage[] {
  const total = s.attempted;
  if (total === 0) {
    return [{ label: "Queued at Door", count: 0, dropped: 0, percent: 0, eventId: shiftEndEventId }];
  }
  let testsPassed = 0;
  let scopePassed = 0;
  let sonarPassed = 0;
  let lilithCleared = 0;

  for (const row of s.issues) {
    const hasGates = (row.gateOutcomes?.length ?? 0) > 0;
    const tOk = hasGates ? didIssuePassGate(row, "tests_green") : row.finalState === "MERGED" || row.finalState === "NEEDS_HUMAN";
    const sOk = hasGates ? didIssuePassGate(row, "scope_ok") : row.finalState === "MERGED" || row.finalState === "NEEDS_HUMAN";
    const snOk = hasGates ? didIssuePassGate(row, "sonar_pr_gate") : row.finalState === "MERGED" || row.finalState === "NEEDS_HUMAN";
    if (tOk) testsPassed += 1;
    if (tOk && sOk) scopePassed += 1;
    if (tOk && sOk && snOk) sonarPassed += 1;
    if (row.finalState === "MERGED" || row.finalState === "ROLLED_BACK") lilithCleared += 1;
  }

  const rawStages = [
    ["Claimed at Door", total],
    ["Tests Green", testsPassed],
    ["Scope Checked", scopePassed],
    ["Sonar PR Gate", sonarPassed],
    ["Lilith Cleared", lilithCleared],
    ["Merged Inside", s.merged],
  ] as const;

  let prev = total;
  return rawStages.map(([label, rawCount]) => {
    const count = Math.min(prev, rawCount);
    const dropped = Math.max(0, prev - count);
    prev = count;
    return {
      label,
      count,
      dropped,
      percent: Math.round((count / total) * 100),
      eventId: shiftEndEventId,
    };
  });
}

function buildThermalReceipt(
  s: MorningReportSummary,
  events: readonly ContractLedgerEvent[],
  shiftEndEventId: string
): NewspaperThermalReceipt {
  const latestByIssue = new Map<string, string>();
  const budgetCostByIssue = new Map<string, number>();
  for (const ev of events) {
    if (ev.issueKey) latestByIssue.set(ev.issueKey, ev.id);
    if (ev.type === "budget_update" && ev.issueKey) {
      const usd =
        ev.evidence?.costUsd ??
        (typeof ev.data?.usdSpent === "number" ? ev.data.usdSpent : 0);
      if (usd > 0) {
        budgetCostByIssue.set(
          ev.issueKey,
          Number(((budgetCostByIssue.get(ev.issueKey) ?? 0) + usd).toFixed(4))
        );
      }
    }
  }
  const pricedRows = [...s.issues]
    .map((i) => ({
      ...i,
      // Reconcile receipt items from budget_update events so line items match TOTAL SPENT.
      effectiveCost:
        budgetCostByIssue.size > 0
          ? (budgetCostByIssue.get(i.issueKey) ?? 0)
          : i.costUsd,
    }))
    .filter((i) => i.effectiveCost > 0)
    .sort((a, b) => b.effectiveCost - a.effectiveCost)
    .slice(0, 6)
    .map((i) => ({
      label: `${i.issueKey} (${i.finalState})`,
      amount: `$${i.effectiveCost.toFixed(2)}`,
      eventId: latestByIssue.get(i.issueKey) ?? shiftEndEventId,
    }));

  if (pricedRows.length === 0) {
    pricedRows.push({
      label: `SHIFT ${s.shiftId} COMPUTE`,
      amount: `$${s.costUsd.toFixed(2)}`,
      eventId: shiftEndEventId,
    });
  }
  const costPerMerge =
    s.merged > 0 ? `$${(s.costUsd / s.merged).toFixed(2)}` : "N/A (0 merged)";
  return {
    items: pricedRows,
    attempted: s.attempted,
    merged: s.merged,
    costPerMerge,
    totalUsd: `$${s.costUsd.toFixed(2)}`,
    eventId: shiftEndEventId,
  };
}

function buildWeatherAndClassifieds(
  events: readonly ContractLedgerEvent[],
  s: MorningReportSummary,
  shiftEndEventId: string
): { weather: NewspaperBriefCard; classifieds: NewspaperBriefCard } {
  const patrolCount = events.filter((e) => e.type === "patrol_tick").length;
  const lastRollback = [...events].reverse().find((e) => e.type === "rollback");
  const lastCrash = [...events].reverse().find((e) => e.type === "crash_detected" || e.type === "chaos_injected");
  let weatherText = `Clear skies across ${patrolCount} patrol tick(s); main checks stayed green.`;
  let weatherId = findLastEventId(events, (e) => e.type === "patrol_tick", shiftEndEventId);

  if (lastRollback) {
    weatherText = `Mostly green, with a red front over main at ${formatShortTime(lastRollback.ts)}. Revert moved in, clearing.`;
    weatherId = lastRollback.id;
  } else if (lastCrash) {
    weatherText = `Green overall with ${s.crashes} sudden blackout front(s) around ${formatShortTime(lastCrash.ts)}; daemon resumed cleanly.`;
    weatherId = lastCrash.id;
  }

  const lastHumanId = findLastEventId(events, (e) => e.type === "queued_for_human", shiftEndEventId);
  const classifiedText =
    s.needsHuman > 0
      ? `WANTED: A human with a free evening to review ${s.needsHuman} accessibility/risk PR(s). Lilith will be supervising. Pays in gratitude.`
      : "POSITIONS FILLED: Zero PRs awaiting human review in this edition. Lilith found nothing ambiguous.";

  return {
    weather: { title: "CI Weather Desk", text: weatherText, eventId: weatherId },
    classifieds: { title: "Classifieds", text: classifiedText, eventId: lastHumanId },
  };
}

function buildQuoteAndRateLimit(
  events: readonly ContractLedgerEvent[],
  s: MorningReportSummary,
  shiftEndEventId: string
): { quote: NewspaperBriefCard | null; rateWire: NewspaperBriefCard } {
  const candidates = events.filter(
    (e) => e.type === "issue_rejected" || e.type === "queued_for_human" || e.type === "pr_merged"
  );
  const picked = candidates[0];
  let quote: NewspaperBriefCard | null = null;
  if (picked) {
    const tone =
      picked.type === "pr_merged" ? "merged" : picked.type === "queued_for_human" ? "human" : "rejected";
    const stamp = tone === "merged" ? "MERGED" : tone === "human" ? "NEEDS A HUMAN" : "REJECTED";
    quote = {
      title: "Quote of the Night",
      text: `“${sanitizeFailureDetail(picked.message, 175)}”`,
      eventId: picked.id,
      badgeText: stamp,
      badgeTone: tone,
    };
  }

  let retryMentions = 0;
  let rateEventId = shiftEndEventId;
  let fallbackPair = "";
  for (const ev of events) {
    const raw = ev.message;
    const low = raw.toLowerCase();
    if (low.includes("retrying in") || low.includes("rate limited")) {
      retryMentions += 1;
      rateEventId = ev.id;
    }
    const fbIdx = raw.indexOf("[fallback ");
    if (fbIdx !== -1 && !fallbackPair) {
      const endIdx = raw.indexOf(":", raw.indexOf("->", fbIdx));
      if (endIdx !== -1) {
        fallbackPair = raw.slice(fbIdx + 10, endIdx).trim();
        rateEventId = ev.id;
      }
    }
  }
  const rateText =
    retryMentions > 0 || fallbackPair
      ? `Provider said 'retrying in 0s' (${retryMentions} logged event(s)). ${fallbackPair ? `Fallback tripped: ${fallbackPair}.` : "Fallback engaged."}`
      : `Provider responded cleanly across ${s.attempted} issue(s); 0 rate-limit retries logged.`;

  return {
    quote,
    rateWire: { title: "Rate-Limit Wire", text: rateText, eventId: rateEventId },
  };
}

function buildEconomicsStory(
  s: MorningReportSummary,
  sonarEvidence: SonarBeforeAfterEvidence | null
): string[] {
  const out = [
    `Ledger billed $${s.costUsd.toFixed(2)} across ${s.attempted} attempted issue(s) (${s.debtMinutesBurned}m ledger debt summed across merged fixes).`,
  ];
  if (sonarEvidence?.before && sonarEvidence?.after) {
    const b = sonarEvidence.before;
    const a = sonarEvidence.after;
    out.push(
      `SonarQube main branch moved ${b.totalIssues} → ${a.totalIssues} issues (${b.debtMinutes}m → ${a.debtMinutes}m debt; ${a.bugs}/${a.vulnerabilities} bugs/vulns; code smells ${b.codeSmells} → ${a.codeSmells}).`
    );
  } else if (sonarEvidence?.before || sonarEvidence?.after) {
    const snap = (sonarEvidence.after ?? sonarEvidence.before)!;
    out.push(`SonarQube (${snap.projectKey}) logged ${snap.totalIssues} issues (${snap.debtMinutes}m debt).`);
  } else {
    out.push("SonarQube before/after snapshots unavailable for this shift.");
  }
  return out;
}

/** Builds a deadpan, ledger-provenanced Morning Newspaper view model from shift events and Sonar snapshots. */
export function buildMorningNewspaperViewModel(params: {
  report: MorningReportOutput;
  satellites: readonly ReportSatelliteCard[];
  sonarEvidence: SonarBeforeAfterEvidence | null;
  events: readonly ContractLedgerEvent[];
}): MorningNewspaperViewModel {
  const { report, satellites, sonarEvidence, events } = params;
  const s = report.summary;
  const projectKey = sonarEvidence?.after?.projectKey ?? sonarEvidence?.before?.projectKey;
  const shiftEndId = events[events.length - 1]?.id ?? `${s.shiftId}:shift:ended`;

  const subheadParts = [formatSubheadShiftLabel(s.shiftId), "LEDGER SPINE"];
  if (projectKey) subheadParts.push(projectKey.toUpperCase());
  if (s.hasSynthetic) subheadParts.push("SIMULATED");

  const b = sonarEvidence?.before;
  const a = sonarEvidence?.after;
  const sonarSingle = a ?? b;
  const sonarDelta = b && a ? b.debtMinutes - a.debtMinutes : null;
  const sonarDeltaLabel =
    sonarDelta === null ? "No before/after snapshot" : `${sonarDelta >= 0 ? `-${sonarDelta}m` : `+${Math.abs(sonarDelta)}m`} (${b!.debtMinutes}m → ${a!.debtMinutes}m)`;
  const costPerMerge = s.merged > 0 ? `$${(s.costUsd / s.merged).toFixed(2)}/merge` : "N/A (0 merged)";

  const fiveLineSummary: NewspaperFiveLineRow[] = [
    { label: "Attempted", value: `${s.attempted} claimed on target fork`, eventId: findLastEventId(events, (e) => e.type === "issue_claimed", shiftEndId) },
    { label: "Merged", value: `${s.merged} evidence-gated · ${s.needsHuman} awaiting human`, eventId: findLastEventId(events, (e) => e.type === "pr_merged", shiftEndId) },
    { label: "Rejected / Reverted", value: `${s.rejected} rejected · ${s.rolledBack} reverted on main`, eventId: findLastEventId(events, (e) => e.type === "issue_rejected" || e.type === "rollback", shiftEndId) },
    { label: "Debt (Ledger / Sonar)", value: `${s.debtMinutesBurned}m ledger · ${sonarDeltaLabel}`, eventId: shiftEndId },
    { label: "Cost & Recovery", value: `$${s.costUsd.toFixed(2)} total · ${costPerMerge} · ${s.crashes} blackout(s), ${s.retriesAfterCrash} retries`, eventId: findLastEventId(events, (e) => e.type === "budget_update", shiftEndId) },
  ];

  const stats: NewspaperStatGroup[] = [
    {
      title: "Headline outcomes",
      subtitle: formatSubheadShiftLabel(s.shiftId),
      rows: [
        ["Attempted", String(s.attempted)],
        ["Merged", String(s.merged)],
        ["Needs you", String(s.needsHuman)],
        ["Reject / revert", `${s.rejected} / ${s.rolledBack}`],
      ],
    },
    {
      title: "Debt & economics",
      subtitle: "Ledger spine",
      rows: [
        ["Ledger debt", `${s.debtMinutesBurned}m`],
        ["Cost USD", `$${s.costUsd.toFixed(2)}`],
        ["Crashes", String(s.crashes)],
        ["Step retries", String(s.retriesAfterCrash)],
      ],
    },
    {
      title: "SonarQube before / after",
      subtitle: projectKey ?? "Snapshot pending",
      rows:
        b && a
          ? [
              ["Issues", `${b.totalIssues} → ${a.totalIssues}`],
              ["Debt", `${b.debtMinutes}m → ${a.debtMinutes}m`],
              ["Bugs / vulns", `${a.bugs} / ${a.vulnerabilities}`],
              ["Code smells", `${b.codeSmells} → ${a.codeSmells}`],
            ]
          : sonarSingle
            ? [
                ["Issues", String(sonarSingle.totalIssues)],
                ["Debt", `${sonarSingle.debtMinutes}m`],
                ["Bugs / vulns", `${sonarSingle.bugs} / ${sonarSingle.vulnerabilities}`],
                ["Code smells", String(sonarSingle.codeSmells)],
              ]
            : [
                ["Issues", "—"],
                ["Debt", "—"],
                ["Bugs / vulns", "—"],
                ["Code smells", "—"],
              ],
    },
  ];

  const debtByKey = new Map(s.issues.map((i) => [i.issueKey, i.debtMinutes]));
  const incidents: NewspaperIncidentItem[] = s.failures.map((f) => {
    const isReverted = f.kind === "rolled_back";
    const isRetry = f.kind === "step_retried";
    return {
      id: f.eventId,
      issueKey: f.issueKey ?? f.kind.toUpperCase(),
      time: formatShortTime(f.ts),
      stampFile: isRetry ? "stamp-retried.png" : "stamp-rejected.png",
      stampAlt: isReverted ? "Reverted" : isRetry ? "Retried" : f.kind.toUpperCase(),
      verdictLabel: isReverted ? "REVERTED" : isRetry ? "RETRIED" : f.kind === "crash" ? "BLACKOUT" : "REJECTED",
      verdictTone: isReverted ? "reverted" : isRetry ? "human" : "rejected",
      clipText: sanitizeFailureDetail(f.message, 190),
      detailText: sanitizeFailureDetail(
        [
          f.rule ? `Rule: ${f.rule}` : null,
          f.file ? `File: ${f.file}` : null,
          f.failedGates?.length ? `Failed gates: ${f.failedGates.map((g) => g.gateId).join(", ")}` : null,
          f.message,
        ]
          .filter(Boolean)
          .join(" — "),
        320
      ),
      debtMinutes: f.issueKey ? (debtByKey.get(f.issueKey) ?? 5) : 0,
      isWanted: f.kind === "rejected" || f.kind === "rolled_back",
    };
  });

  const wantedPosters = [...incidents]
    .filter((i) => i.isWanted)
    .sort((aItem, bItem) => bItem.debtMinutes - aItem.debtMinutes)
    .slice(0, 4);

  const latestIssueEvent = new Map<string, string>();
  for (const ev of events) {
    if (ev.issueKey) latestIssueEvent.set(ev.issueKey, ev.id);
  }

  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");
  const evidenceCards: NewspaperEvidenceCard[] = [...needsHumanRows, ...mergedRows].map((row) => {
    const isMerged = row.finalState === "MERGED";
    const meta = [
      row.rule ? `rule:${row.rule}` : null,
      row.file ? `file:${row.file}` : null,
      row.humanApproved === true
        ? "approved:human"
        : row.humanApproved === false
          ? "approved:auto"
          : null,
    ].filter(Boolean);
    const reasonClean = sanitizeFailureDetail(row.reason ?? (isMerged ? "Passed all gates and merged." : "Missing explicit verification clearance."), 210);
    return {
      issueKey: row.issueKey,
      isMerged,
      stampFile: isMerged ? "stamp-done.png" : "stamp-approval.png",
      stampAlt: isMerged ? "Merged" : "Needs a human",
      verdictLabel: isMerged ? "MERGED" : "NEEDS A HUMAN",
      verdictTone: isMerged ? "merged" : "human",
      testsLabel: `${row.testsBefore ?? "—"} → ${row.testsAfter ?? "—"}`,
      debtLabel: `${row.debtMinutes}m`,
      allegedCrime: isMerged ? "Cleared verification" : `Suspected of: ${sanitizeFailureDetail(row.reason ?? "accessibility / risk hold", 110)}`,
      bodyText: meta.length > 0 ? `[${meta.join(" | ")}] ${reasonClean}` : reasonClean,
      eventId: latestIssueEvent.get(row.issueKey) ?? shiftEndId,
      ...(row.prUrl ? { prUrl: row.prUrl } : {}),
      ...(row.sonarUrl ? { sonarUrl: row.sonarUrl } : {}),
    };
  });

  const latestByAgent = buildLatestEventByAgent(events, s.shiftId);
  const crewCards: NewspaperCrewItem[] = satellites.map((sat) => ({
    id: sat.id,
    name: AGENTS[sat.id].name,
    role: AGENTS[sat.id].role,
    eventCount: sat.count,
    portraitFile: PORTRAIT_BY_AGENT[sat.id],
    columnistQuip: selectColumnistQuip(sat.id, s),
    factualLine: sat.text,
    footerTag: latestByAgent[sat.id].tag,
    eventId: latestByAgent[sat.id].eventId,
  }));

  const cctvFrames: NewspaperCctvItem[] = events
    .map((ev, origIdx) => ({ ev, origIdx }))
    .filter(
      ({ ev }) =>
        ev.type === "crash_detected" ||
        ev.type === "chaos_injected" ||
        ev.type === "step_retried_after_crash"
    )
    .slice(0, 4)
    .map(({ origIdx }, idx) => buildCctvFrame(events, origIdx, idx));

  const { weather, classifieds } = buildWeatherAndClassifieds(events, s, shiftEndId);
  const { quote, rateWire } = buildQuoteAndRateLimit(events, s, shiftEndId);
  const obituaries = buildObituaries(events, shiftEndId);
  const awards = buildNightShiftAwards(events, s);
  const correctionNotice = buildCorrectionNotice(s, sonarEvidence, shiftEndId);
  const bouncerFunnel = buildBouncerFunnel(s, shiftEndId);
  const thermalReceipt = buildThermalReceipt(s, events, shiftEndId);

  return {
    shiftId: s.shiftId,
    hasSynthetic: s.hasSynthetic,
    motto: "All the Fixes That Fit to Merge",
    priceLabel: `$${s.costUsd.toFixed(2)} (tokens, not pennies)`,
    subhead: subheadParts.join(" • "),
    volLabel: `VOL. 124, NO. ${Math.max(1, s.attempted)}`,
    dateLabel: formatDispatchDate(s.startedAt ?? s.endedAt),
    shiftTimeLabel: formatShiftTimeWindow(s.startedAt, s.endedAt, events),
    dispatchLabel: "LEDGER-PROVENANCED DISPATCH",
    headline: buildHeadline(s),
    deck: `Night shift burned ${s.debtMinutesBurned}m ledger debt across ${s.attempted} attempted issue(s) on ${projectKey ?? "the target fork"} for $${s.costUsd.toFixed(2)}.`,
    fiveLineSummary,
    figcaption: `Egghead City Office during ${s.shiftId}. Click REPLAY ANIMATION above for Pythagoras's corridor dispatch.`,
    leadStory: `The crew claimed ${s.attempted} issue(s) on the target fork. Evidence gates merged ${s.merged}, rejected ${s.rejected}, reverted ${s.rolledBack}, and left ${s.needsHuman} waiting for human review without waking anyone up.`,
    economicsStory: buildEconomicsStory(s, sonarEvidence),
    correctionNotice,
    obituaries,
    awards,
    classifieds,
    weather,
    quoteOfTheNight: quote,
    rateLimitWire: rateWire,
    bouncerFunnel,
    thermalReceipt,
    cctvFrames,
    dispatchQuote: `“${crewCards.find((c) => c.id === "pythagoras")?.columnistQuip ?? "Trusts nothing, including Edison."} — ${crewCards.find((c) => c.id === "york")?.columnistQuip ?? "Counted every token."}”`,
    stats,
    incidentCount: s.failures.length,
    incidents,
    wantedPosters,
    needsHumanCount: needsHumanRows.length,
    mergedCount: mergedRows.length,
    evidenceCards,
    activeCrewCount: satellites.filter((sat) => sat.count > 0 || sat.isSignedOff).length,
    crewCards,
  };
}

function buildStandaloneStatsHtml(vm: MorningNewspaperViewModel): string {
  return vm.stats
    .map(
      (g) =>
        `<div><h3>${escapeHtml(g.title.toUpperCase())}</h3><small>${escapeHtml(g.subtitle.toUpperCase())}</small><dl>${g.rows
          .map(([k, v]) => `<div><dt>${escapeHtml(k.toUpperCase())}</dt><dd>${escapeHtml(v)}</dd></div>`)
          .join("")}</dl></div>`
    )
    .join("");
}

function buildStandaloneCctvHtml(
  vm: MorningNewspaperViewModel,
  resolveAsset: (file: string) => string
): string {
  if (vm.cctvFrames.length === 0) return "";
  const cards = vm.cctvFrames
    .map((frame) => {
      const actorsHtml = frame.actors
        .map((actor) => {
          const tag = actor.isTarget || actor.badge
            ? `<span class="cctv-actor-tag">${escapeHtml(actor.badge ?? actor.name.toUpperCase())}</span>`
            : "";
          return `<div class="cctv-actor ${actor.isTarget ? "is-target" : ""}" style="left:${actor.xPct}%;top:${actor.yPct}%" title="${escapeHtml(actor.name)} (${escapeHtml(actor.status)})"><img src="${escapeHtml(resolveAsset(actor.spriteSrc))}" alt="${escapeHtml(actor.name)}" />${tag}</div>`;
        })
        .join("");
      const hudIssue = frame.issueKey ? ` · ${frame.issueKey.slice(0, 12)}` : "";
      return `<article class="cctv-card" title="Event #${frame.seq}: ${escapeHtml(frame.id)}"><div class="cctv-frame"><div class="cctv-stage" style="left:${frame.panLeftPct}%;top:${frame.panTopPct}%;width:${frame.zoomPct}%;height:${frame.zoomPct}%"><img class="cctv-map" src="${escapeHtml(resolveAsset(frame.mapSrc))}" alt="${escapeHtml(frame.cameraLabel)} floor projection" />${frame.isBlackout ? '<div class="cctv-blackout-tint"></div>' : ""}${actorsHtml}</div><span class="cctv-rec">● ${escapeHtml(frame.cameraLabel)} · ${escapeHtml(frame.time)}</span><span class="cctv-hud">SEQ #${frame.seq} · ${escapeHtml(frame.stepLabel.toUpperCase())}${escapeHtml(hudIssue)}</span><div class="cctv-scan"></div></div><p>${escapeHtmlWithRedactions(frame.caption)}</p></article>`;
    })
    .join("");
  return `<div class="bar mid"><h2>SECURITY CAMERA LOG (BLACKOUT MOMENTS)</h2><span>${vm.cctvFrames.length} FRAME(S)</span></div><section class="cctv-grid">${cards}</section>`;
}

function buildStandaloneFailuresHtml(
  vm: MorningNewspaperViewModel,
  resolveAsset: (file: string) => string
): string {
  const body =
    vm.incidents.length === 0
      ? `<div class="empty-note">No rejections, rollbacks, or crashes recorded this shift.</div>`
      : vm.incidents
          .map(
            (inc) =>
              `<article class="box" title="Event: ${escapeHtml(inc.id)}"><h4>${escapeHtml(inc.issueKey)}</h4><img class="stamp" src="${escapeHtml(resolveAsset(inc.stampFile))}" alt="${escapeHtml(inc.stampAlt)}" /><span class="stamp-pill is-${inc.verdictTone}">${escapeHtml(inc.verdictLabel)}</span><b>TIMESTAMP: ${escapeHtml(inc.time)}</b><p class="clip">${escapeHtmlWithRedactions(inc.clipText)}</p><details><summary>DETAILS ↗</summary><p>${escapeHtmlWithRedactions(inc.detailText)}</p></details></article>`
          )
          .join("");
  return `<div class="bar mid" id="failures"><h2>WHAT WENT WRONG (HONEST FAILURE LOG)</h2><span>${vm.incidentCount} INCIDENTS</span></div><section class="grid">${body}</section>`;
}

function buildStandaloneVoiceHtml(
  reportData: ReportData | undefined,
  resolveAsset: (file: string) => string
): string {
  if (!reportData) return "";
  const script = buildVoiceScript(reportData);
  const sim = script.hasSynthetic ? "SIMULATED • " : "";
  const meta = script.hasSynthetic ? "SIMULATED CREW DISPATCH SCRIPT" : "SIX-SATELLITE LEDGER SPOKEN EDITION";
  const rows = script.lines
    .map((line) => {
      const parenIdx = line.speakerLabel.indexOf("(");
      const shortName = parenIdx > 0 ? line.speakerLabel.slice(0, parenIdx).trim() : line.speakerLabel;
      const roleText = parenIdx > 0 ? line.speakerLabel.slice(parenIdx + 1).replace(")", "").trim() : "CREW";
      const portraitFile = PORTRAIT_BY_AGENT[line.satellite as AgentId] ?? "emblem.png";
      const evIds = line.sourceEventIds.length > 0 ? line.sourceEventIds.join(" · ") : "shift";
      return `<li class="mnp-voice-row" title="Events: ${escapeHtml(evIds)}"><div class="mnp-voice-head"><img class="mnp-voice-face" src="${escapeHtml(resolveAsset(portraitFile))}" alt="${escapeHtml(shortName)}" /><div class="mnp-voice-titlewrap"><h4>${escapeHtml(shortName.toUpperCase())}</h4><div class="mnp-voice-role">${escapeHtml(roleText.toUpperCase())}</div></div></div><div class="mnp-voice-meta-row"><div><b>VOICE:</b>${line.pitch.toFixed(2)}p · ${line.rate.toFixed(2)}x</div><div><b>DURATION:</b>~${line.durationSecondsEst}s</div></div><p class="mnp-voice-text">${escapeHtml(line.text)}</p><div class="mnp-voice-ev"><b>EVENTS:</b> ${escapeHtml(evIds)}</div></li>`;
    })
    .join("");
  return `<section class="mnp-voice-wrap" id="briefing"><div class="bar"><h2>MORNING VOICE BRIEFING</h2><span>${sim}~${script.estimatedTotalSeconds}S SPOKEN • ${escapeHtml(script.shiftId.toUpperCase())}</span></div><div class="mnp-voice-controls"><span class="mnp-voice-meta">${meta}</span></div><ol class="mnp-voice-list">${rows}</ol></section>`;
}

function buildStandaloneComicHtml(reportData: ReportData | undefined, nightEdition: boolean): string {
  if (!reportData) return "";
  const spec = buildComicSpec(reportData);
  const panels = spec.panels.map(readPanelCopy);
  const usePlain = panels.some((p) => !p);
  const copy = {
    panels: panels as VintagePanelCopy[],
    shiftId: spec.shiftId,
    editionDate: spec.editionDate,
    hasSynthetic: spec.hasSynthetic,
    provenance: `LEDGER PROVENANCE: ${spec.allSourceEventIds.join(" · ")}`,
  };
  const desktopSvg = usePlain
    ? renderComicSvg(spec, { layout: "3x2" })
    : renderVintageComicSvg(copy, "3x2", nightEdition);
  const mobileSvg = usePlain
    ? renderComicSvg(spec, { layout: "1x6" })
    : renderVintageComicSvg(copy, "1x6", nightEdition);
  const toSrc = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const alt = spec.panels.map((p) => `${p.altTitle}: ${p.altDescription}`).join(" | ");
  const sim = spec.hasSynthetic ? "SIMULATED • " : "";
  const editionMeta = nightEdition ? "MIDNIGHT BROADSHEET INK EDITION" : "VINTAGE BROADSHEET INK EDITION";
  const provenance = spec.allSourceEventIds.length > 0 ? spec.allSourceEventIds.join(" · ") : "NONE RECORDED";
  return `<section class="mnp-comic-wrap" id="comic"><div class="bar"><h2>SUNDAY FUNNIES: THE NIGHT SHIFT</h2><span>${sim}6 PANELS • ${escapeHtml(spec.shiftId.toUpperCase())}</span></div><div class="mnp-comic-toolbar"><span class="mnp-comic-meta">${editionMeta} (${escapeHtml(spec.editionDate)})</span></div><div class="mnp-comic-frame"><img src="${toSrc(desktopSvg)}" alt="${escapeHtml(alt)}" class="mnp-comic-img mnp-comic-desktop" /><img src="${toSrc(mobileSvg)}" alt="${escapeHtml(alt)}" class="mnp-comic-img mnp-comic-mobile" /></div><div class="mnp-comic-sources"><b>SOURCE EVENT IDS:</b> ${escapeHtml(provenance)}</div></section>`;
}

/** Generates a standalone Morning Newspaper HTML document matching the entire WebUI broadsheet. */
export function buildMorningNewspaperHtml(
  vm: MorningNewspaperViewModel,
  resolveAsset: (file: string) => string = (f) => (f.startsWith("./") ? f : `./newspaper/${f}`),
  options: { reportData?: ReportData; nightEdition?: boolean } = {}
): string {
  const nightEdition = Boolean(options.nightEdition);
  const navLinks = [
    "Summary",
    ...(options.reportData ? ["Briefing", "Comic"] : []),
    "Corrections",
    "Bouncer",
    ...(vm.wantedPosters.length > 0 ? ["Wanted"] : []),
    "Lineup",
    "Failures",
    "Columnists",
  ]
    .map((n) => `<a href="#${n.toLowerCase()}">${escapeHtml(n.toUpperCase())}</a>`)
    .join("");

  const summaryHtml = vm.fiveLineSummary
    .map(
      (r) =>
        `<li title="Event: ${escapeHtml(r.eventId)}"><b>${escapeHtml(r.label.toUpperCase())}:</b> ${escapeHtmlWithRedactions(r.value)}</li>`
    )
    .join("");

  const briefsHtml = [vm.correctionNotice, ...vm.obituaries, ...vm.awards, vm.weather, vm.classifieds, vm.rateLimitWire, ...(vm.quoteOfTheNight ? [vm.quoteOfTheNight] : [])]
    .map(
      (b) =>
        `<article class="brief-card" title="Event: ${escapeHtml(b.eventId)}"><h4>${escapeHtml(b.title)}</h4>${b.badgeText ? `<span class="stamp-pill is-${b.badgeTone ?? "rejected"}">${escapeHtml(b.badgeText)}</span>` : ""}<p>${escapeHtmlWithRedactions(b.text)}</p></article>`
    )
    .join("");

  const bouncerHtml = vm.bouncerFunnel
    .map(
      (st) =>
        `<div class="bouncer-step" title="Event: ${escapeHtml(st.eventId)}"><span>${escapeHtml(st.label)}</span><div class="bouncer-track"><div class="bouncer-fill" style="width:${st.percent}%"></div></div><b>${st.count}${st.dropped > 0 ? ` (-${st.dropped})` : ""}</b></div>`
    )
    .join("");

  const receiptHtml = `${vm.thermalReceipt.items
    .map((it) => `<div class="receipt-row" title="Event: ${escapeHtml(it.eventId)}"><span>${escapeHtml(it.label)}</span><span>${escapeHtml(it.amount)}</span></div>`)
    .join("")}<div class="receipt-total"><div class="receipt-row"><span>MERGES / ATTEMPTS</span><span>${vm.thermalReceipt.merged} / ${vm.thermalReceipt.attempted}</span></div><div class="receipt-row"><span>COST PER MERGE</span><span>${escapeHtml(vm.thermalReceipt.costPerMerge)}</span></div><div class="receipt-row"><span>TOTAL SPENT</span><span>${escapeHtml(vm.thermalReceipt.totalUsd)}</span></div></div><div class="receipt-foot">THANK YOU FOR SHOPPING EGGHEAD</div>`;

  const wantedHtml =
    vm.wantedPosters.length === 0
      ? ""
      : `<div class="bar mid" id="wanted"><h2>WANTED: TOUGHEST REJECTED FIXES</h2><span>BOUNTY IN TECH DEBT MINUTES</span></div><section class="wanted-grid">${vm.wantedPosters
          .map(
            (w) =>
              `<article class="wanted-card" title="Event: ${escapeHtml(w.id)}"><div class="wanted-banner">WANTED</div><div class="wanted-bounty">BOUNTY: ${w.debtMinutes}m DEBT</div><h4>${escapeHtml(w.issueKey)}</h4><span class="stamp-pill is-${w.verdictTone}">${escapeHtml(w.verdictLabel)}</span><p class="clip">${escapeHtmlWithRedactions(w.clipText)}</p><details><summary>DOSSIER ↗</summary><p>${escapeHtmlWithRedactions(w.detailText)}</p></details></article>`
          )
          .join("")}</section>`;

  const lineupHtml =
    vm.evidenceCards.length === 0
      ? `<div class="empty-note">No queued or merged evidence badges in this shift.</div>`
      : vm.evidenceCards
          .map((card, i) => {
            const links = [
              card.prUrl ? `<a class="btn-link" href="${escapeHtml(card.prUrl)}" target="_blank" rel="noreferrer">OPEN PR ↗</a>` : "",
              card.sonarUrl ? `<a class="btn-link" href="${escapeHtml(card.sonarUrl)}" target="_blank" rel="noreferrer">SONAR GATE ↗</a>` : "",
            ]
              .filter(Boolean)
              .join("");
            return `<article class="lineup-card" title="Event: ${escapeHtml(card.eventId)}"><h4>${card.isMerged ? escapeHtml(card.issueKey) : `SUSPECT #${i + 1}: ${escapeHtml(card.issueKey)}`}</h4><img class="stamp" src="${escapeHtml(resolveAsset(card.stampFile))}" alt="${escapeHtml(card.stampAlt)}" /><span class="stamp-pill is-${card.verdictTone}">${escapeHtml(card.verdictLabel)}</span><div class="meta"><b>TESTS:<br />${escapeHtml(card.testsLabel)}</b><b>DEBT BURNED:<br />${escapeHtml(card.debtLabel)}</b></div><p>${escapeHtmlWithRedactions(card.isMerged ? card.bodyText : card.allegedCrime)}</p>${links ? `<div class="row">${links}</div>` : ""}</article>`;
          })
          .join("");

  const crewHtml = vm.crewCards
    .map(
      (c) =>
        `<article class="box" title="Event: ${escapeHtml(c.eventId)}"><div class="who"><img src="${escapeHtml(resolveAsset(c.portraitFile))}" alt="${escapeHtml(c.name)}" /><div><h4>${escapeHtml(c.name.toUpperCase())}</h4><span>${escapeHtml(c.role.toUpperCase())}</span><span>${c.eventCount} EVT</span><p><em>“${escapeHtmlWithRedactions(c.columnistQuip)}”</em></p><p>${escapeHtmlWithRedactions(c.factualLine)}</p></div></div><footer><b>OMEGA SIGN-OFF</b><b>${escapeHtml(c.footerTag)}</b></footer></article>`
    )
    .join("");

  const paperUrl = escapeHtml(resolveAsset("paper.jpg"));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Morning Newspaper — ${escapeHtml(vm.shiftId)}</title>
<style>body{margin:0;background:${nightEdition ? "#111827" : "#d9cfb8"}}${MORNING_NEWSPAPER_CSS}${VOICE_CSS}</style>
</head>
<body>
<div class="mnp${nightEdition ? " is-night-edition" : ""}" style="--paper:url(&quot;${paperUrl}&quot;)">
  <div class="sheet">
    <div class="edition-bar"><span>${escapeHtml(vm.motto)}</span><span>${escapeHtml(vm.priceLabel)}</span></div>
    <header>
      <h1 class="mast" aria-label="Vegapunk, Egghead City Office: Morning Newspaper"><img src="${escapeHtml(resolveAsset("masthead.png"))}" alt="" /><img class="logo" src="${escapeHtml(resolveAsset("emblem.png"))}" alt="" /></h1>
      <p class="sub">${escapeHtml(vm.subhead)}</p>
      <div class="dateline"><b>${escapeHtml(vm.volLabel)}</b><i>•</i><b class="dateline-date"><span>${escapeHtml(vm.dateLabel)}</span>${vm.shiftTimeLabel ? `<span class="dateline-window">${escapeHtml(vm.shiftTimeLabel)}</span>` : ""}</b><i>•</i><b>${escapeHtml(vm.dispatchLabel)}</b></div>
      <nav>${navLinks}</nav>
    </header>
    <h2 class="headline" id="summary">${escapeHtml(vm.headline)}</h2>
    <p class="deck">${escapeHtml(vm.deck)}</p>
    <section class="summary5"><div class="summary5-hdr">Five-Line Shift Ledger Summary</div><ul class="summary5-list">${summaryHtml}</ul></section>
    <figure id="office"><div class="photo"><img src="${escapeHtml(resolveAsset("office.jpg"))}" alt="Egghead City Office floor map" /></div><figcaption>${escapeHtml(vm.figcaption)}</figcaption></figure>
    <section class="cols" id="issues">
      <div><h3>SHIFT OUTCOMES</h3><p class="drop">${escapeHtml(vm.leadStory)}</p></div>
      <div><h3>ECONOMICS &amp; QUALITY</h3><img class="seal" src="${escapeHtml(resolveAsset("stamp-seal.png"))}" alt="Night shift verified" />${vm.economicsStory.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}</div>
      <div><h3>DISPATCHES</h3><blockquote>${escapeHtml(vm.dispatchQuote)}</blockquote></div>
    </section>
    <section class="stats" id="ledger">${buildStandaloneStatsHtml(vm)}</section>
    <div class="bar mid" id="corrections"><h2>CORRECTIONS, OBITUARIES &amp; NEWSROOM WIRE</h2><span>HOVER ANY CARD FOR EVENT ID</span></div>
    <section class="briefs-grid">${briefsHtml}</section>
    <section class="visual-duo" id="bouncer">
      <div class="bouncer"><div class="bouncer-head"><img src="${escapeHtml(resolveAsset("portrait_a4d2d3.png"))}" alt="Pythagoras at the door" /><div><h3>THE BOUNCER FUNNEL</h3><small>Pythagoras checks IDs at every verification gate</small></div></div>${bouncerHtml}</div>
      <aside class="receipt" title="Event: ${escapeHtml(vm.thermalReceipt.eventId)}"><div class="receipt-hdr"><b>EGGHEAD COMPUTE MART</b><div>LEDGER THERMAL RECEIPT</div></div>${receiptHtml}</aside>
    </section>
    ${buildStandaloneCctvHtml(vm, resolveAsset)}
    ${wantedHtml}
    ${buildStandaloneFailuresHtml(vm, resolveAsset)}
    <div class="bar" id="lineup"><h2>NEEDS HUMAN &amp; MERGED EVIDENCE BADGES (POLICE LINEUP)</h2><span>${vm.needsHumanCount} QUEUED • ${vm.mergedCount} MERGED</span></div>
    <section class="lineup-strip" id="gates">${lineupHtml}</section>
    <div class="bar" id="columnists"><h2>SATELLITE SIGN-OFF (NEWSROOM COLUMNISTS)</h2><span>✤ ${vm.activeCrewCount}/6 ACTIVE • CREW LOG ✤</span></div>
    <section class="crew">${crewHtml}</section>
    ${buildStandaloneVoiceHtml(options.reportData, resolveAsset)}
    ${buildStandaloneComicHtml(options.reportData, nightEdition)}
    <footer class="end"><b>MORNING NEWSPAPER</b><span>✤ ${escapeHtml(vm.motto)} • ${escapeHtml(vm.priceLabel)} ✤</span><b>EGGHEAD CITY OFFICE</b></footer>
    <div class="colophon"><img src="${escapeHtml(resolveAsset("emblem.png"))}" alt="" /><p>Published by Vegapunk</p></div>
  </div>
</div>
</body>
</html>`;
}

/** Exports the entire WebUI Morning Newspaper broadsheet as comprehensive Markdown. */
export function buildMorningNewspaperMarkdown(
  vm: MorningNewspaperViewModel,
  report: MorningReportOutput
): string {
  const voiceScript = report.reportData ? buildVoiceScript(report.reportData) : null;
  const comicSpec = report.reportData ? buildComicSpec(report.reportData) : null;
  const briefs = [
    vm.correctionNotice,
    ...vm.obituaries,
    ...vm.awards,
    vm.weather,
    vm.classifieds,
    vm.rateLimitWire,
    ...(vm.quoteOfTheNight ? [vm.quoteOfTheNight] : []),
  ];

  const lines: string[] = [
    `# EGGHEAD MORNING NEWSPAPER — ${vm.volLabel} (${vm.dateLabel}${vm.shiftTimeLabel ? ` • ${vm.shiftTimeLabel}` : ""})`,
    "",
    ...(vm.hasSynthetic ? ["> **[SIMULATED]** Generated from synthetic ledger events.", ""] : []),
    `**${vm.subhead}**  `,
    `_${vm.motto} • ${vm.priceLabel} • ${vm.dispatchLabel}_`,
    "",
    `## ${vm.headline}`,
    `_${vm.deck}_`,
    "",
    "### Five-Line Shift Ledger Summary",
    ...vm.fiveLineSummary.map((r) => `- **${r.label.toUpperCase()}:** ${r.value}`),
    "",
    "### Shift Outcomes & Economics",
    vm.leadStory,
    "",
    ...vm.economicsStory,
    "",
    `> ${vm.dispatchQuote}`,
    "",
    "### Scoreboard & Stats",
    ...vm.stats.flatMap((g) => [
      `#### ${g.title} (${g.subtitle})`,
      ...g.rows.map(([k, v]) => `- **${k}:** ${v}`),
      "",
    ]),
    "### Corrections, Obituaries & Newsroom Wire",
    ...briefs.map(
      (b) => `- **${b.title}**${b.badgeText ? ` [${b.badgeText}]` : ""}: ${b.text}`
    ),
    "",
    "### The Bouncer Funnel",
    ...vm.bouncerFunnel.map(
      (s) => `- **${s.label}:** ${s.count}${s.dropped > 0 ? ` (-${s.dropped})` : ""} (${s.percent}%)`
    ),
    "",
    "### Egghead Compute Mart — Ledger Thermal Receipt",
    ...vm.thermalReceipt.items.map((it) => `- **${it.label}:** ${it.amount}`),
    `- **Merges / Attempts:** ${vm.thermalReceipt.merged} / ${vm.thermalReceipt.attempted}`,
    `- **Cost Per Merge:** ${vm.thermalReceipt.costPerMerge}`,
    `- **Total Spent:** ${vm.thermalReceipt.totalUsd}`,
    "",
    ...(vm.cctvFrames.length > 0
      ? [
          "### Security Camera Log (Blackout Moments)",
          ...vm.cctvFrames.map(
            (f) =>
              `- **${f.cameraLabel} · ${f.time}** (SEQ #${f.seq}, ${f.stepLabel}${f.issueKey ? `, ${f.issueKey}` : ""}): ${f.caption}`
          ),
          "",
        ]
      : []),
    ...(vm.wantedPosters.length > 0
      ? [
          "### Wanted: Toughest Rejected Fixes",
          ...vm.wantedPosters.map(
            (w) => `- **${w.issueKey}** [${w.verdictLabel} | ${w.debtMinutes}m DEBT]: ${w.detailText}`
          ),
          "",
        ]
      : []),
    "### Satellite Columnists",
    ...vm.crewCards.map(
      (c) =>
        `- **${c.name} (${c.role} · ${c.eventCount} EVT):** _"${c.columnistQuip}"_ — ${c.factualLine} (${c.footerTag})`
    ),
    "",
    ...(voiceScript
      ? [
          `### Morning Voice Briefing (~${voiceScript.estimatedTotalSeconds}s)`,
          ...voiceScript.lines.map(
            (l) =>
              `- **${l.speakerLabel}** (${l.pitch.toFixed(2)}p · ${l.rate.toFixed(2)}x · ~${l.durationSecondsEst}s): ${l.text} _(events: ${l.sourceEventIds.join(", ") || "shift"})_`
          ),
          "",
        ]
      : []),
    ...(comicSpec
      ? [
          "### Sunday Funnies: The Night Shift (6-Panel Comic Script)",
          ...comicSpec.panels.map((p, idx) => {
            const parsed = readPanelCopy(p);
            const dialogue = parsed?.bubbles.join(" / ") ?? p.altDescription;
            const caption = parsed?.caption ?? p.altDescription;
            return `- **Panel ${idx + 1} — ${p.altTitle}:** Dialogue: _"${dialogue}"_ | Caption: ${caption}`;
          }),
          `- **Source Event IDs:** ${comicSpec.allSourceEventIds.join(", ") || "NONE RECORDED"}`,
          "",
        ]
      : []),
    "---",
    "",
    report.markdown,
  ];
  return lines.join("\n");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Fetches static newspaper and CCTV assets as embedded base64 data URIs so exported HTML works offline. */
export async function loadEmbeddedNewspaperAssets(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const extraPaths = [
    OFFICE_MAP,
    ...Object.values(SPRITES).map((s) => s.frontLarge),
  ];
  await Promise.all([
    ...NEWSPAPER_ASSET_FILES.map(async (file) => {
      try {
        const res = await fetchImpl(`./newspaper/${file}`);
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        const mime = file.endsWith(".jpg") ? "image/jpeg" : "image/png";
        out[file] = `data:${mime};base64,${bytesToBase64(new Uint8Array(buf))}`;
      } catch {
        // Keep relative path fallback when asset fetch fails
      }
    }),
    ...extraPaths.map(async (pathKey) => {
      try {
        const res = await fetchImpl(pathKey);
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        out[pathKey] = `data:image/png;base64,${bytesToBase64(new Uint8Array(buf))}`;
      } catch {
        // Keep path fallback when asset fetch fails
      }
    }),
  ]);
  return out;
}
