import { safeParseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import { EggheadStage, type SelectionTarget } from "./render/egghead-stage.js";
import { foldLedger } from "./state/reducer.js";
import { BUILDING_LAYOUT } from "./state/theme.js";
import type { CityState } from "./state/types.js";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing DOM element #${id}`);
  }
  return el as T;
}

function formatUptime(startedAt: string | null, lastTs: string | null): string {
  if (!startedAt || !lastTs) {
    return "00:00:00";
  }
  const diffSec = Math.max(0, Math.floor((Date.parse(lastTs) - Date.parse(startedAt)) / 1000));
  const hh = String(Math.floor(diffSec / 3600)).padStart(2, "0");
  const mm = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
  const ss = String(diffSec % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function parseJsonlEvents(raw: string): LedgerEvent[] {
  const events: LedgerEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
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

function renderProvenance(state: CityState, target: SelectionTarget | null): void {
  const body = byId<HTMLDivElement>("provenance-body");
  if (!target) {
    return;
  }

  if (target.kind === "building") {
    const spec = BUILDING_LAYOUT[target.id];
    const bState = state.buildings[target.id];
    const p = bState.lastProvenance;
    body.innerHTML = p
      ? `
      <div class="kv"><span>Building</span><span>${spec.label}</span></div>
      <div class="kv"><span>Visits</span><span>${bState.visitCount}</span></div>
      <div class="kv"><span>Event ID</span><span>${p.eventId}</span></div>
      <div class="kv"><span>Timestamp</span><span>${p.ts}</span></div>
      <div class="kv"><span>Agent</span><span>${p.agent}</span></div>
      ${p.commitSha ? `<div class="kv"><span>Commit</span><span>${p.commitSha}</span></div>` : ""}
      `
      : `<div class="kv"><span>Building</span><span>${spec.label}</span></div><div>No events recorded here yet.</div>`;
    return;
  }

  const drone = state.drones[target.issueKey];
  if (!drone) {
    return;
  }
  body.innerHTML = `
    <div class="kv"><span>Issue</span><span>${drone.issueKey}</span></div>
    <div class="kv"><span>State</span><span>${drone.state}</span></div>
    <div class="kv"><span>Agent</span><span>${drone.agent}</span></div>
    <div class="kv"><span>Event ID</span><span>${drone.lastEventId}</span></div>
    <div class="kv"><span>Timestamp</span><span>${drone.lastTs}</span></div>
    ${drone.commitSha ? `<div class="kv"><span>Commit</span><span>${drone.commitSha}</span></div>` : ""}
    ${drone.prUrl ? `<div class="kv"><span>PR</span><a href="${drone.prUrl}" target="_blank" rel="noreferrer" style="color:#38bdf8">Open PR</a></div>` : ""}
  `;
}

function renderHud(state: CityState): void {
  byId("hud-shift").textContent = state.shiftId ?? "—";
  byId("hud-active").textContent = state.activeIssueKey
    ? `${state.activeIssueKey} (${state.activeAgent ?? "system"})`
    : "—";
  byId("hud-merged").textContent = String(state.metrics.merged);
  byId("hud-human").textContent = String(state.metrics.needsHuman);
  byId("hud-rejected").textContent = String(state.metrics.rejected);
  byId("hud-reverted").textContent = String(state.metrics.rolledBack);
  byId("hud-debt").textContent = `${state.metrics.debtMinutesBurned}m`;
  byId("hud-cost").textContent = `$${state.metrics.costUsd.toFixed(2)}`;
  byId("hud-uptime").textContent = formatUptime(state.startedAt, state.lastEventTs);

  const simDisplay = state.hasSynthetic ? "inline-block" : "none";
  byId("simulated-badge").style.display = simDisplay;
  byId("simulated-watermark").style.display = state.hasSynthetic ? "block" : "none";

  byId("blackout-badge").style.display = state.blackout ? "inline-block" : "none";
  byId("blackout-banner").style.display = state.blackout ? "block" : "none";
  byId("blackout-detail").textContent = state.blackoutReason ?? "Awaiting daemon recovery...";

  const gateBody = byId("gate-status-body");
  const gates = Object.values(state.gates);
  if (gates.length === 0) {
    gateBody.textContent = "No gate events yet.";
  } else {
    gateBody.innerHTML = gates
      .map(
        (g) =>
          `<div class="kv"><span>${g.gateId}</span><span style="color:${
            g.status === "pass" ? "#34d399" : "#f87171"
          }">${g.status.toUpperCase()}</span></div>`
      )
      .join("");
  }

  const logFeed = byId("log-feed");
  logFeed.innerHTML = state.logs
    .slice(-40)
    .map(
      (entry) =>
        `<div class="log-line ${entry.synthetic ? "synthetic" : ""}">${entry.line}</div>`
    )
    .join("");
  logFeed.scrollTop = logFeed.scrollHeight;
}

async function boot(): Promise<void> {
  const host = byId<HTMLDivElement>("stage-container");
  let selected: SelectionTarget | null = null;
  let allEvents: LedgerEvent[] = [];
  let cursor = 0;
  let timer: number | null = null;

  const stage = await EggheadStage.create(host, (target) => {
    selected = target;
    renderProvenance(foldLedger(allEvents.slice(0, cursor)), selected);
  });

  const applyCursor = (nextCursor: number) => {
    cursor = Math.max(0, Math.min(allEvents.length, nextCursor));
    const state = foldLedger(allEvents.slice(0, cursor));
    stage.updateState(state);
    renderHud(state);
    renderProvenance(state, selected);
    byId<HTMLInputElement>("scrubber").value = String(cursor);
    byId("scrubber-seq").textContent = `${cursor}/${allEvents.length}`;
  };

  try {
    const res = await fetch("./dev-ledger.jsonl");
    if (res.ok) {
      allEvents = parseJsonlEvents(await res.text());
    }
  } catch {
    // No static ledger bundled
  }

  const scrubber = byId<HTMLInputElement>("scrubber");
  scrubber.max = String(allEvents.length);
  scrubber.addEventListener("input", () => applyCursor(Number(scrubber.value)));

  const btnPlay = byId<HTMLButtonElement>("btn-play");
  btnPlay.addEventListener("click", () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
      btnPlay.textContent = "Play";
      return;
    }
    if (cursor >= allEvents.length) {
      cursor = 0;
    }
    btnPlay.textContent = "Pause";
    timer = window.setInterval(() => {
      if (cursor >= allEvents.length) {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
        btnPlay.textContent = "Play";
        return;
      }
      applyCursor(cursor + 1);
    }, 120);
  });

  applyCursor(allEvents.length);
}

void boot();
