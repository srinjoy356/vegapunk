import { safeParseLedgerEvent, type LedgerEvent as ContractLedgerEvent } from "@vegapunk/contract";
import type { AgentId, LedgerEvent as UiLedgerEvent } from "./city-types.js";

export interface ShiftListItem {
  id: string;
  source: "runs" | "fixtures";
  eventCount: number;
  updatedAt: string;
  hasHeartbeat: boolean;
  hasReport: boolean;
  hasSonarEvidence: boolean;
}

const SAFE_SHIFT_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-";

/** Reconstructs a safe shift identifier from an explicit character allowlist. */
export function sanitizeShiftId(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const idx = SAFE_SHIFT_ALPHABET.indexOf(raw[i] ?? "");
    if (idx !== -1) {
      out += SAFE_SHIFT_ALPHABET[idx];
    }
  }
  return out.length > 0 ? out : "default";
}

export function buildApiUrl(
  endpoint: "shift" | "stream",
  shiftId: string,
  lastSeq?: number
): string {
  const safeShift = sanitizeShiftId(shiftId);
  if (endpoint === "stream") {
    const seq =
      typeof lastSeq === "number" && Number.isFinite(lastSeq)
        ? Math.max(0, Math.trunc(lastSeq))
        : 0;
    return `./api/stream?shift=${safeShift}&lastSeq=${seq}`;
  }
  return `./api/shift?shift=${safeShift}`;
}

export function buildStaticShiftLedgerUrl(shiftId: string): string {
  return `./shifts/${sanitizeShiftId(shiftId)}.jsonl`;
}

export function buildStaticShiftMetaUrl(shiftId: string): string {
  return `./shifts/${sanitizeShiftId(shiftId)}.meta.json`;
}

/** Parses static multi-run replay manifest (`./shifts/index.json`). */
export function parseStaticReplayManifest(raw: unknown): ShiftListItem[] {
  const rawList = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { shifts?: unknown }).shifts)
      ? (raw as { shifts: unknown[] }).shifts
      : [];

  const out: ShiftListItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id.trim()) continue;
    out.push({
      id: sanitizeShiftId(rec.id),
      source: rec.source === "fixtures" ? "fixtures" : "runs",
      eventCount: typeof rec.eventCount === "number" && rec.eventCount >= 0 ? rec.eventCount : 0,
      updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : "",
      hasHeartbeat: Boolean(rec.hasHeartbeat),
      hasReport: Boolean(rec.hasReport),
      hasSonarEvidence: Boolean(rec.hasSonarEvidence),
    });
  }
  return out;
}

/** Resolves the City UI stream mode when switching shifts in server-backed vs static replay builds. */
export function resolveShiftSelectStreamMode(
  source: "runs" | "fixtures",
  hasServerApi: boolean
): "live" | "replay" | "file" {
  if (!hasServerApi) {
    return "file";
  }
  return source === "runs" ? "live" : "replay";
}

/** Computes viewport-clamped fixed coordinates for a floating header dropdown menu. */
export function computeFloatingMenuPosition(
  anchor: { left: number; bottom: number },
  menuWidth: number,
  viewportWidth: number,
  gapPx = 6
): { top: number; left: number } {
  const maxLeft = Math.max(8, viewportWidth - menuWidth - 8);
  const left = Math.min(Math.max(8, Math.round(anchor.left)), maxLeft);
  const top = Math.max(8, Math.round(anchor.bottom + gapPx));
  return { top, left };
}

export function parseJsonlEvents(raw: string): ContractLedgerEvent[] {
  const events: ContractLedgerEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = safeParseLedgerEvent(JSON.parse(trimmed));
      if (parsed.success) {
        events.push(parsed.data);
      }
    } catch {
      // Ignore torn/malformed trailing lines
    }
  }
  return events;
}

export function toUiEvent(ev: ContractLedgerEvent): UiLedgerEvent {
  const gate = ev.data?.gate as { gateId?: string; status?: string; reason?: string } | undefined;
  const payload: Record<string, unknown> = { ...(ev.data ?? {}) };
  if (ev.type === "shift_started" || ev.type === "shift_resumed") {
    payload.shift = ev.shiftId;
  }
  if (ev.type === "batch_selected" && Array.isArray(ev.data?.issueKeys)) {
    payload.total = ev.data.issueKeys.length;
  }
  if (ev.evidence?.debtMinutes !== undefined) {
    payload.debt_minutes = ev.evidence.debtMinutes;
  }
  if (gate?.status !== undefined) {
    payload.passed = gate.status === "pass";
    payload.gateId = gate.gateId;
    payload.gateReason = gate.reason;
    if (gate.gateId === "adversarial_check" || ev.agent === "lilith") {
      payload.tier = 2;
    }
  }
  if (ev.type === "budget_update") {
    payload.spent = ev.data?.usdSpent ?? ev.evidence?.costUsd ?? 0;
    const capUsd =
      typeof ev.data?.capUsd === "number"
        ? ev.data.capUsd
        : typeof ev.data?.maxUsd === "number"
          ? ev.data.maxUsd
          : undefined;
    if (capUsd !== undefined) {
      payload.cap = capUsd;
    }
  }

  return {
    seq: ev.seq,
    ts: ev.ts,
    type: ev.type,
    agent: ev.agent === "system" ? undefined : (ev.agent as AgentId),
    issue: ev.issueKey,
    step: typeof ev.data?.stepId === "string" ? ev.data.stepId : undefined,
    payload,
  };
}

export const BUILDING_DISPLAY: Record<string, string> = {
  shaka_dome: "Shaka Dome",
  edison_workshop: "Edison Workshop",
  pythagoras_lab: "Pythagoras Lab",
  mainland_gate: "Mainland Gate",
  sonarqube_harbor: "SonarQube Harbor",
  punk_records: "Punk Records",
  york_vault: "York Vault",
  atlas_dock: "Atlas Dock",
};

export function formatBuildingLabel(id: string): string {
  return BUILDING_DISPLAY[id] ?? id.replaceAll("_", " ").toUpperCase();
}

export function formatShortTime(ts: string): string {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(ts);
  return m?.[1] ?? ts;
}

export function issueAccentColor(state: string): string {
  if (state === "MERGED") return "#34d399";
  if (state === "NEEDS_HUMAN") return "#fbbf24";
  if (state === "REJECTED" || state === "ROLLED_BACK") return "#f43f5e";
  return "#38bdf8";
}

export function ledgerTypeStyle(type: string): Record<string, string> {
  if (type === "pr_merged" || type === "gate_result") {
    return { "--px-type-border": "#10b981", "--px-type-bg": "#06231c", "--px-type-fg": "#6ee7b7" };
  }
  if (type === "rollback" || type === "crash_detected") {
    return { "--px-type-border": "#f43f5e", "--px-type-bg": "#2b0916", "--px-type-fg": "#fda4af" };
  }
  if (type === "fix_started" || type === "fix_produced" || type === "pr_opened") {
    return { "--px-type-border": "#00d9ff", "--px-type-bg": "#071f33", "--px-type-fg": "#7dd3fc" };
  }
  if (type === "budget_update") {
    return { "--px-type-border": "#f59e0b", "--px-type-bg": "#241805", "--px-type-fg": "#fcd34d" };
  }
  if (type === "agent_handoff" || type === "memory_updated") {
    return { "--px-type-border": "#a855f7", "--px-type-bg": "#1f1033", "--px-type-fg": "#e9d5ff" };
  }
  return { "--px-type-border": "#334155", "--px-type-bg": "#0d1526", "--px-type-fg": "#cbd5e1" };
}

export function cleanSatNoteText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/```[a-z]*\n?/gi, "").replace(/```/g, "").trim()
    )
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[A-Za-z]:\\[^\s]+?\\.vegapunk\\wt\\[^\\]+\\[^\\]+\\/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const TRAILING_SEPARATOR_CHARS = new Set([",", ":", ";", "-", " ", "\t", "\r", "\n"]);

function trimTrailingSeparators(text: string): string {
  let end = text.length;
  while (end > 0 && TRAILING_SEPARATOR_CHARS.has(text[end - 1]!)) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
}

/** Strips noisy Tirion tool-trace walls & local worktree paths for compact Morning Newspaper rows. */
export function formatIncidentPreview(
  raw: string,
  maxLen = 220
): { summary: string; full: string; truncated: boolean } {
  const full = cleanSatNoteText(raw);
  const firstToolIdx = full.search(/\btool:\s*(shell|read_slice|apply_patch|diff_context|grep)\b/i);
  const stripped = (
    firstToolIdx > 24
      ? trimTrailingSeparators(full.slice(0, firstToolIdx))
      : full
  ).replace(/\.vegapunk\\wt\\[^\s]+\\/g, "");
  if (stripped.length <= maxLen && stripped.length === full.length) {
    return { summary: stripped, full, truncated: false };
  }
  const clipped =
    stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1).trimEnd()}…` : `${stripped} …`;
  return { summary: clipped, full, truncated: true };
}

export function clearIssueError(
  prev: Readonly<Record<string, string>>,
  issueKey: string
): Record<string, string> {
  if (!(issueKey in prev)) return { ...prev };
  const next = { ...prev };
  delete next[issueKey];
  return next;
}

export async function executeReportPrApproval(params: {
  issueKey: string;
  prUrl?: string;
  onApprovePr: (req: { issueKey: string; prUrl?: string }) => Promise<{ ok: boolean; error?: string }>;
  setApprovingKey: (key: string | null) => void;
  setConfirmApproveKey: (key: string | null) => void;
  setApproveErrors: (updater: (prev: Record<string, string>) => Record<string, string>) => void;
}): Promise<void> {
  params.setApprovingKey(params.issueKey);
  params.setApproveErrors((prev) => clearIssueError(prev, params.issueKey));
  const res = await params.onApprovePr({
    issueKey: params.issueKey,
    prUrl: params.prUrl,
  });
  params.setApprovingKey(null);
  if (res.ok) {
    params.setConfirmApproveKey(null);
    return;
  }
  params.setApproveErrors((prev) => ({
    ...prev,
    [params.issueKey]: res.error || "Approval failed",
  }));
}

export function countLogsByAgent<T extends { agent: string }>(logs: readonly T[]): Record<string, number> {
  const map: Record<string, number> = { all: logs.length };
  for (const l of logs) {
    map[l.agent] = (map[l.agent] ?? 0) + 1;
  }
  return map;
}

export function filterAndReverseLogs<T extends { agent: string }>(
  logs: readonly T[],
  filterAgent: string
): T[] {
  const rev = [...logs].reverse();
  if (filterAgent === "all") return rev;
  return rev.filter((l) => l.agent === filterAgent);
}

export interface ReportSatelliteCard {
  id: AgentId;
  text: string;
  count: number;
  isSignedOff: boolean;
  latestType: string | null;
  latestTs: string | null;
  latestIssueKey: string | null;
}

export function buildReportSatelliteCards(
  events: readonly ContractLedgerEvent[],
  satelliteNotes: Partial<Record<AgentId, string>> | null
): ReportSatelliteCard[] {
  const crewIds: AgentId[] = ["shaka", "edison", "pythagoras", "lilith", "york", "atlas"];
  return crewIds.map((id) => {
    const agentEvents = events.filter((ev) => ev.agent === id);
    const latest = agentEvents[agentEvents.length - 1];
    const fromReport = satelliteNotes?.[id];
    const rawFallback = latest?.message ?? latest?.type ?? "activity";
    const cleanedFallback = formatIncidentPreview(rawFallback, 240).summary;
    const text = fromReport
      ? cleanSatNoteText(fromReport)
      : agentEvents.length === 0
        ? "Standing by — no ledger actions assigned during this shift."
        : cleanedFallback;
    return {
      id,
      text,
      count: agentEvents.length,
      isSignedOff: Boolean(fromReport),
      latestType: latest?.type ?? null,
      latestTs: latest?.ts ?? null,
      latestIssueKey: latest?.issueKey ?? null,
    };
  });
}

export type TirionProviderKind = "ollama" | "nvidia";

export interface TirionProviderState {
  provider: TirionProviderKind;
  profile: string;
  model: string;
  ollamaHost: string;
  switchedByFallback?: boolean;
  activeKeyLabel?: string;
}

export function nextProviderKind(current: TirionProviderKind): TirionProviderKind {
  return current === "ollama" ? "nvidia" : "ollama";
}

export function parseProviderState(raw: unknown): TirionProviderState | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.provider !== "ollama" && rec.provider !== "nvidia") return null;
  if (typeof rec.profile !== "string" || typeof rec.model !== "string") return null;
  return {
    provider: rec.provider,
    profile: rec.profile,
    model: rec.model,
    ollamaHost: typeof rec.ollamaHost === "string" ? rec.ollamaHost : "http://localhost:11434",
    ...(rec.switchedByFallback === true ? { switchedByFallback: true } : {}),
    ...(typeof rec.activeKeyLabel === "string" && rec.activeKeyLabel
      ? { activeKeyLabel: rec.activeKeyLabel }
      : {}),
  };
}

export function formatProviderBadge(state: TirionProviderState): {
  label: string;
  sublabel: string;
  accent: string;
} {
  if (state.provider === "ollama") {
    return {
      label: "OLLAMA",
      sublabel: state.model || "qwen3.5:9b",
      accent: "#34d399",
    };
  }
  const shortModel = state.model.includes("/")
    ? (state.model.split("/").pop() ?? state.model)
    : state.model;
  return {
    label: "NVIDIA",
    sublabel: shortModel || "nemotron-3.5",
    accent: "#38bdf8",
  };
}
