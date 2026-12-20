import { StrictMode, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { safeParseLedgerEvent, type LedgerEvent as ContractLedgerEvent } from "@vegapunk/contract";
import { generateMorningReport, type SonarBeforeAfterEvidence } from "@vegapunk/report";
import { SPRITES } from "./officeAssets.js";
import { deriveBlackout, foldLedger } from "./state/reducer.js";
import type { CityState, HeartbeatSnapshot } from "./state/types.js";
import EggheadCity from "./ui/EggheadCity.js";
import ShiftAudioPlayer from "./ui/ShiftAudioPlayer.js";
import { AGENTS } from "./ui/city-theme.js";
import {
  buildApiUrl,
  buildReportSatelliteCards,
  buildStaticShiftLedgerUrl,
  buildStaticShiftMetaUrl,
  countLogsByAgent,
  filterAndReverseLogs,
  formatBuildingLabel,
  formatShortTime,
  issueAccentColor,
  ledgerTypeStyle,
  parseJsonlEvents,
  parseStaticReplayManifest,
  toUiEvent,
  type ShiftListItem,
} from "./ui/cityViewHelpers.js";
import { deriveCitySnapshot } from "./ui/officeEngine.js";
import { ROLE_PNG, UI_PNG } from "./ui/uiAssets.js";
import type {
  AgentId,
  BuildingId as UiBuildingId,
  Hooks,
} from "./ui/city-types.js";

const STEP_TO_UI_BUILDING: Record<string, UiBuildingId> = {
  claim: "shaka_dome",
  prepare_wt: "edison_workshop",
  fix: "edison_workshop",
  local_checks: "pythagoras_lab",
  sonar_gate: "pythagoras_lab",
  commit_push: "mainland_gate",
  open_pr: "mainland_gate",
  merge_or_queue: "mainland_gate",
  decide: "shaka_dome",
  record: "punk_records",
};

type CityTab = "Office" | "Issues" | "Gates" | "Ledger" | "Report";
const TABS: CityTab[] = ["Office", "Issues", "Gates", "Ledger", "Report"];

const CITY_HOOKS: Hooks = {
  buildingForEvent: (e) => {
    if (e.step && STEP_TO_UI_BUILDING[e.step]) {
      return STEP_TO_UI_BUILDING[e.step] ?? null;
    }
    return null;
  },
  buildingForAgent: (a) => AGENTS[a]?.home ?? "shaka_dome",
};

function IssuesScreen({ cityState }: { cityState: CityState }) {
  const drones = Object.values(cityState.drones);
  return (
    <div className="vp-screen-scroll" data-testid="issues-screen">
      <div className="vp-panel">
        <div
          style={{
            marginBottom: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <img
              src={UI_PNG.navIssues}
              alt="Issues"
              className="vp-png-panel-hdr vp-anim-pop"
            />
            <img
              src={UI_PNG.panelShiftProgress}
              alt="Shift Progress"
              className="vp-png-panel-hdr vp-anim-pop"
            />
          </div>
          <div
            className="vp-hud-stat vp-hud-stat--png"
            style={{ "--px-border": "#00d9ff", "--px-val": "#7dd3fc" } as CSSProperties}
          >
            <img src={UI_PNG.badgeTracked} alt="TRACKED" className="vp-hud-png-label" />
            <span className="vp-hud-stat-val">{drones.length}</span>
          </div>
        </div>
        {drones.length === 0 ? (
          <div style={{ fontSize: 12, color: "#64748b" }}>No issues folded from ledger yet.</div>
        ) : (
          <div className="vp-grid-cards">
            {drones.map((d) => {
              const statusPng =
                d.state === "MERGED"
                  ? UI_PNG.statusDone
                  : d.state === "NEEDS_HUMAN"
                    ? UI_PNG.statusApprovalRequired
                    : d.state === "REJECTED" || d.state === "ROLLED_BACK"
                      ? UI_PNG.statusStuck
                      : null;
              const accent = issueAccentColor(d.state);
              const agentInfo = AGENTS[d.agent as AgentId];
              const agentLabel = agentInfo?.name ?? d.agent;
              const rolePng = ROLE_PNG[d.agent];
              return (
                <div
                  key={d.issueKey}
                  className="vp-issue-card vp-anim-pop"
                  style={{ "--px-accent": accent } as CSSProperties}
                >
                  <div className="vp-card-top">
                    <span className="vp-issue-key">
                      <span
                        className="vp-hud-pip"
                        style={{ "--px-border": accent } as CSSProperties}
                      />
                      {d.issueKey}
                    </span>
                    {statusPng ? (
                      <img src={statusPng} alt={d.state} className="vp-png-badge-sm" />
                    ) : (
                      <span className="vp-chip">{d.state}</span>
                    )}
                  </div>

                  <div className="vp-issue-agent-bar">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <AgentHeadThumb agentId={d.agent} size="md" />
                      <span style={{ fontWeight: 800, color: "#f8fafc", fontSize: 12 }}>
                        {agentLabel}
                      </span>
                      {rolePng && <img src={rolePng} alt={agentLabel} className="vp-png-role-sm" />}
                    </span>
                    <span className="vp-room-tag">{formatBuildingLabel(d.buildingId)}</span>
                  </div>

                  {(d.branch || d.commitSha || d.testsAfter || d.testsBefore) && (
                    <div className="vp-spec-grid">
                      {d.branch && (
                        <div className="vp-spec-cell">
                          <div className="vp-spec-label">BRANCH</div>
                          <div className="vp-spec-val" title={d.branch}>
                            {d.branch}
                          </div>
                        </div>
                      )}
                      {d.commitSha && (
                        <div className="vp-spec-cell">
                          <div className="vp-spec-label">COMMIT</div>
                          <div className="vp-spec-val" title={d.commitSha}>
                            {d.commitSha.slice(0, 12)}
                          </div>
                        </div>
                      )}
                      {(d.testsBefore || d.testsAfter) && (
                        <div className="vp-spec-cell" style={{ gridColumn: "1 / -1" }}>
                          <div className="vp-spec-label">TESTS VERIFIED</div>
                          <div className="vp-spec-val" style={{ color: "#6ee7b7" }}>
                            {d.testsBefore ?? "?"} → {d.testsAfter ?? "?"}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {d.rationale && (
                    <div className="vp-rationale-box">
                      <strong style={{ color: "#c4b5fd" }}>Shaka rationale:</strong> {d.rationale}
                    </div>
                  )}

                  {(d.prUrl || d.sonarUrl) && (
                    <div className="vp-link-row">
                      {d.prUrl && (
                        <a
                          href={d.prUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={d.prUrl}
                          aria-label={`Open PR for ${d.issueKey}`}
                          className="vp-png-action-link"
                        >
                          <img src={UI_PNG.btnOpenPr} alt="OPEN PR" className="vp-png-btn-sm" />
                          <span className="sr-only">OPEN PR</span>
                        </a>
                      )}
                      {d.sonarUrl && (
                        <a
                          href={d.sonarUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={d.sonarUrl}
                          aria-label={`Open Sonar Gate for ${d.issueKey}`}
                          className="vp-png-action-link"
                        >
                          <img src={UI_PNG.btnSonarGate} alt="SONAR GATE" className="vp-png-btn-sm" />
                          <span className="sr-only">SONAR GATE</span>
                        </a>
                      )}
                    </div>
                  )}

                  <div className="vp-issue-log">{d.provenance.message}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function GatesMetricsScreen({
  cityState,
  onOpenReport,
}: {
  cityState: CityState;
  onOpenReport: () => void;
}) {
  const m = cityState.metrics;
  const gates = Object.values(cityState.gates);
  return (
    <div className="vp-screen-scroll" data-testid="gates-screen">
      <div className="vp-panel">
        <div
          style={{
            marginBottom: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <img
            src={UI_PNG.panelKeyMetrics}
            alt="Key Metrics"
            className="vp-png-panel-hdr vp-anim-pop"
          />
          <button
            type="button"
            onClick={onOpenReport}
            className="vp-png-btn"
            aria-label="Open Morning Newspaper"
            title="Open Morning Newspaper report"
          >
            <img
              src={UI_PNG.titleMorningNewspaper}
              alt="Morning Newspaper Summary"
              className="vp-png-badge vp-anim-pop"
            />
          </button>
        </div>
        <div className="vp-grid-cards">
          <div className="vp-metric-card" style={{ "--px-accent": "#34d399" } as CSSProperties}>
            <div className="vp-metric-hdr">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className="vp-hud-pip" style={{ "--px-border": "#34d399" } as CSSProperties} />
                <span>OUTCOMES</span>
              </span>
              <span className="vp-room-tag">{m.queued} TOTAL</span>
            </div>
            <div className="vp-metric-grid">
              <div className="vp-metric-tile" style={{ "--px-tile": "#34d399" } as CSSProperties}>
                <span className="vp-metric-tile-label">MERGED</span>
                <span className="vp-metric-tile-val">{m.merged}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#fbbf24" } as CSSProperties}>
                <span className="vp-metric-tile-label">HUMAN</span>
                <span className="vp-metric-tile-val">{m.needsHuman}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#f43f5e" } as CSSProperties}>
                <span className="vp-metric-tile-label">REJECTED</span>
                <span className="vp-metric-tile-val">{m.rejected}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#fb923c" } as CSSProperties}>
                <span className="vp-metric-tile-label">ROLLED BACK</span>
                <span className="vp-metric-tile-val">{m.rolledBack}</span>
              </div>
            </div>
          </div>

          <div className="vp-metric-card" style={{ "--px-accent": "#fbbf24" } as CSSProperties}>
            <div className="vp-metric-hdr">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className="vp-hud-pip" style={{ "--px-border": "#fbbf24" } as CSSProperties} />
                <span>BUDGET &amp; DEBT</span>
              </span>
              <span className="vp-room-tag">YORK VAULT</span>
            </div>
            <div className="vp-metric-grid">
              <div className="vp-metric-tile" style={{ "--px-tile": "#fcd34d" } as CSSProperties}>
                <span className="vp-metric-tile-label">SPENT</span>
                <span className="vp-metric-tile-val">${m.costUsd.toFixed(2)}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#34d399" } as CSSProperties}>
                <span className="vp-metric-tile-label">DEBT BURNED</span>
                <span className="vp-metric-tile-val">{m.debtMinutesBurned}m</span>
              </div>
              <div
                className="vp-metric-tile"
                style={{ "--px-tile": "#38bdf8", gridColumn: "1 / -1" } as CSSProperties}
              >
                <span className="vp-metric-tile-label">TIRION RUNS EXECUTED</span>
                <span className="vp-metric-tile-val">{m.tirionRuns}</span>
              </div>
            </div>
          </div>

          <div className="vp-metric-card" style={{ "--px-accent": "#818cf8" } as CSSProperties}>
            <div className="vp-metric-hdr">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className="vp-hud-pip" style={{ "--px-border": "#818cf8" } as CSSProperties} />
                <span>RESILIENCE</span>
              </span>
              <span className="vp-room-tag">OMEGA CORE</span>
            </div>
            <div className="vp-metric-grid">
              <div
                className="vp-metric-tile"
                style={{ "--px-tile": m.crashes > 0 ? "#f43f5e" : "#34d399" } as CSSProperties}
              >
                <span className="vp-metric-tile-label">CRASHES</span>
                <span className="vp-metric-tile-val">{m.crashes}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#fbbf24" } as CSSProperties}>
                <span className="vp-metric-tile-label">RETRIES</span>
                <span className="vp-metric-tile-val">{m.retriesAfterCrash}</span>
              </div>
              <div
                className="vp-metric-tile"
                style={{ "--px-tile": "#a78bfa", gridColumn: "1 / -1" } as CSSProperties}
              >
                <span className="vp-metric-tile-label">RECOVERY MARKERS</span>
                <span className="vp-metric-tile-val">{cityState.crashMarkers.length}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="vp-panel">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 10,
          }}
        >
          <img
            src={UI_PNG.navGates}
            alt="Quality Gates"
            className="vp-png-panel-hdr vp-anim-pop"
          />
          <div
            className="vp-hud-stat vp-hud-stat--png"
            style={{ "--px-border": "#34d399", "--px-val": "#6ee7b7" } as CSSProperties}
          >
            <img src={UI_PNG.badgeChecks} alt="CHECKS" className="vp-hud-png-label" />
            <span className="vp-hud-stat-val">{gates.length}</span>
          </div>
        </div>
        {gates.length === 0 ? (
          <div style={{ fontSize: 12, color: "#64748b" }}>No gate evaluations recorded yet.</div>
        ) : (
          <div className="vp-grid-cards">
            {gates.map((g, i) => {
              const pass = g.status === "pass";
              return (
                <div
                  key={`${g.issueKey ?? "shift"}-${g.gateId}-${i}`}
                  className="vp-gate-card vp-anim-pop"
                  style={{ "--px-accent": pass ? "#34d399" : "#f43f5e" } as CSSProperties}
                >
                  <div className="vp-card-top">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {g.issueKey && <span className="vp-ledger-issue">{g.issueKey}</span>}
                      <span className="vp-gate-tag">{g.gateId}</span>
                    </span>
                    <img
                      src={pass ? UI_PNG.statusDone : UI_PNG.statusStuck}
                      alt={g.status.toUpperCase()}
                      className="vp-png-badge-sm"
                    />
                  </div>
                  <div className="vp-gate-reason">{g.reason}</div>
                  <div className="vp-gate-footer" title={g.ts}>
                    <span>CHECKED AT {formatShortTime(g.ts)}</span>
                    <span className="vp-ledger-seq">{g.status.toUpperCase()}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const LEDGER_FILTER_OPTIONS: Array<{
  id: string;
  label: string;
  sub: string;
  colour: string;
}> = [
  { id: "all", label: "All agents", sub: "Full crew", colour: "#00d9ff" },
  { id: "shaka", label: "Shaka", sub: "Triage", colour: SPRITES.shaka?.colour ?? "#38bdf8" },
  { id: "edison", label: "Edison", sub: "Fixer", colour: SPRITES.edison?.colour ?? "#4ade80" },
  { id: "pythagoras", label: "Pythagoras", sub: "Verifier", colour: SPRITES.pythagoras?.colour ?? "#60a5fa" },
  { id: "york", label: "York", sub: "Budget", colour: SPRITES.york?.colour ?? "#fbbf24" },
  { id: "lilith", label: "Lilith", sub: "Red Team", colour: SPRITES.lilith?.colour ?? "#f472b6" },
  { id: "atlas", label: "Atlas", sub: "Patrol", colour: SPRITES.atlas?.colour ?? "#a78bfa" },
  { id: "system", label: "System", sub: "Daemon", colour: "#94a3b8" },
];

function AgentHeadThumb({
  agentId,
  size = "md",
}: {
  agentId: string;
  size?: "sm" | "md" | "lg";
}) {
  const sp = SPRITES[agentId];
  if (sp) {
    return (
      <span
        className={`vp-agent-head-frame is-${size}`}
        style={{ "--px-border": sp.colour } as CSSProperties}
      >
        <img src={sp.portraitLarge} alt="" className="vp-agent-head-img" />
      </span>
    );
  }
  return (
    <span
      className={`vp-agent-head-frame is-${size}`}
      style={{ "--px-border": agentId === "system" ? "#64748b" : "#00d9ff" } as CSSProperties}
    >
      <img src="./assets/icon.png" alt="" className="vp-agent-head-img" />
    </span>
  );
}

function useDismissibleMenu(
  open: boolean,
  onClose: () => void,
  containerRef: { current: HTMLDivElement | null }
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, containerRef]);
}

function LedgerScreen({ cityState }: { cityState: CityState }) {
  const [filterAgent, setFilterAgent] = useState("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useDismissibleMenu(menuOpen, () => setMenuOpen(false), dropdownRef);

  const counts = useMemo(() => countLogsByAgent(cityState.logs), [cityState.logs]);

  const filtered = useMemo(
    () => filterAndReverseLogs(cityState.logs, filterAgent),
    [cityState.logs, filterAgent]
  );

  const currentOpt =
    LEDGER_FILTER_OPTIONS.find((o) => o.id === filterAgent) ?? LEDGER_FILTER_OPTIONS[0]!;

  return (
    <div className="vp-screen-scroll" data-testid="ledger-screen">
      <div className="vp-panel">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 10,
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <img src={UI_PNG.navLedger} alt="Ledger Stream" className="vp-png-panel-hdr vp-anim-pop" />
            <div
              className="vp-hud-stat vp-hud-stat--png"
              style={{ "--px-border": "#818cf8", "--px-val": "#c7d2fe" } as CSSProperties}
            >
              <img src={UI_PNG.badgeEntries} alt="ENTRIES" className="vp-hud-png-label" />
              <span className="vp-hud-stat-val">{filtered.length}</span>
            </div>
          </div>

          <div ref={dropdownRef} className="vp-agent-select-wrap">
            {filterAgent === "all" ? (
              <button
                type="button"
                data-testid="ledger-agent-filter"
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
                aria-label="Filter ledger by agent: All agents"
                onClick={() => setMenuOpen((v) => !v)}
                className="vp-png-btn"
              >
                <img src={UI_PNG.btnAllAgents} alt="" className="vp-png-btn-md" />
                <span className="sr-only">All agents</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="ledger-agent-filter"
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
                className="vp-agent-select-btn"
                style={{ "--px-border": currentOpt.colour } as CSSProperties}
              >
                <AgentHeadThumb agentId={currentOpt.id} size="sm" />
                <span style={{ flex: 1, textAlign: "left" }}>{currentOpt.label}</span>
                <span style={{ fontSize: 10, color: "#94a3b8" }}>{menuOpen ? "▲" : "▼"}</span>
              </button>
            )}

            {menuOpen && (
              <div
                role="listbox"
                aria-label="Filter ledger by agent"
                data-testid="ledger-agent-menu"
                className="vp-agent-menu vp-anim-pop"
              >
                {LEDGER_FILTER_OPTIONS.map((opt) => {
                  const selected = opt.id === filterAgent;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-testid={`ledger-filter-opt-${opt.id}`}
                      onClick={() => {
                        setFilterAgent(opt.id);
                        setMenuOpen(false);
                      }}
                      className={`vp-agent-option ${selected ? "is-selected" : ""}`}
                      style={{ "--px-border": opt.colour } as CSSProperties}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <AgentHeadThumb agentId={opt.id} size="sm" />
                        <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.2 }}>
                          <span style={{ fontWeight: 800, color: "#f8fafc" }}>{opt.label}</span>
                          <span style={{ fontSize: 9.5, color: "#94a3b8" }}>{opt.sub}</span>
                        </span>
                      </span>
                      <span className="vp-nav-badge">{counts[opt.id] ?? 0}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {filtered.map((entry) => {
            const accent =
              entry.agent === "system"
                ? "#64748b"
                : SPRITES[entry.agent]?.colour ?? "#38bdf8";
            const agentLabel =
              entry.agent === "system"
                ? "System"
                : AGENTS[entry.agent as AgentId]?.name ?? entry.agent;
            const cleanMessage = entry.message.replace(/^\[SIMULATED\]\s*/i, "");
            return (
              <div
                key={entry.id}
                className="vp-ledger-row"
                style={{ "--px-border": accent } as CSSProperties}
              >
                <AgentHeadThumb agentId={entry.agent} size="md" />
                <span className="vp-ledger-seq">#{String(entry.seq).padStart(4, "0")}</span>
                <span className="vp-ledger-time" title={entry.ts}>
                  {formatShortTime(entry.ts)}
                </span>
                <span className="vp-ledger-agent">{agentLabel}</span>
                <span className="vp-ledger-type" style={ledgerTypeStyle(entry.type)}>
                  {entry.type}
                </span>
                {entry.issueKey ? (
                  <span className="vp-ledger-issue">{entry.issueKey}</span>
                ) : null}
                {entry.state ? (
                  <span className="vp-room-tag">{entry.state}</span>
                ) : null}
                <span className="vp-ledger-msg">
                  {entry.synthetic && <span className="vp-ledger-sim">SIM</span>}
                  {cleanMessage}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function ReportScreen({
  events,
  sonarEvidence,
  satelliteNotes,
}: {
  events: readonly ContractLedgerEvent[];
  sonarEvidence: SonarBeforeAfterEvidence | null;
  satelliteNotes: Partial<Record<AgentId, string>> | null;
}) {
  const [copied, setCopied] = useState(false);
  const [expandedSat, setExpandedSat] = useState<Partial<Record<AgentId, boolean>>>({});

  const report = useMemo(
    () =>
      generateMorningReport(events, {
        ...(sonarEvidence ? { sonarEvidence } : {}),
        ...(satelliteNotes ? { satelliteNotes } : {}),
      }),
    [events, sonarEvidence, satelliteNotes]
  );

  const s = report.summary;
  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");
  const satellites = useMemo(
    () => buildReportSatelliteCards(events, satelliteNotes),
    [events, satelliteNotes]
  );

  const handleCopyDiscord = async () => {
    try {
      await navigator.clipboard.writeText(report.discordMessage);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be blocked in non-HTTPS test contexts
    }
  };

  return (
    <div className="vp-screen-scroll" data-testid="report-screen">
      <div className="vp-panel">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <img
              src={UI_PNG.titleMorningNewspaper}
              alt="Morning Newspaper"
              className="vp-png-panel-hdr vp-anim-pop"
            />
            {s.hasSynthetic && (
              <img
                src={UI_PNG.statusSimulatedLedger}
                alt="SIMULATED"
                className="vp-png-badge"
              />
            )}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              aria-label={copied ? "Copied" : "Copy Discord"}
              className="vp-png-btn vp-sheen-wrap"
              onClick={() => void handleCopyDiscord()}
            >
              <img
                src={copied ? UI_PNG.badgeCopied : UI_PNG.btnCopyDiscord}
                alt=""
                className={`vp-png-btn-md ${copied ? "vp-anim-pop" : ""}`}
              />
              <span className="sr-only">{copied ? "Copied" : "Copy Discord"}</span>
            </button>
            <button
              type="button"
              aria-label="Export .md"
              className="vp-png-btn"
              onClick={() => downloadTextFile(`report-${s.shiftId}.md`, report.markdown, "text/markdown")}
            >
              <img src={UI_PNG.btnExportMd} alt="" className="vp-png-btn-md" />
              <span className="sr-only">Export .md</span>
            </button>
            <button
              type="button"
              aria-label="Export .html"
              className="vp-png-btn"
              onClick={() => downloadTextFile(`report-${s.shiftId}.html`, report.html, "text/html")}
            >
              <img src={UI_PNG.btnExportHtml} alt="" className="vp-png-btn-md" />
              <span className="sr-only">Export .html</span>
            </button>
          </div>
        </div>

        <div className="vp-grid-cards">
          <div className="vp-metric-card" style={{ "--px-accent": "#34d399" } as CSSProperties}>
            <div className="vp-metric-hdr">
              <span>HEADLINE OUTCOMES</span>
              <span className="vp-room-tag">SHIFT {s.shiftId}</span>
            </div>
            <div className="vp-metric-grid">
              <div className="vp-metric-tile" style={{ "--px-tile": "#38bdf8" } as CSSProperties}>
                <span className="vp-metric-tile-label">ATTEMPTED</span>
                <span className="vp-metric-tile-val">{s.attempted}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#34d399" } as CSSProperties}>
                <span className="vp-metric-tile-label">MERGED</span>
                <span className="vp-metric-tile-val">{s.merged}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#fbbf24" } as CSSProperties}>
                <span className="vp-metric-tile-label">NEEDS YOU</span>
                <span className="vp-metric-tile-val">{s.needsHuman}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#f43f5e" } as CSSProperties}>
                <span className="vp-metric-tile-label">REJECT / REVERT</span>
                <span className="vp-metric-tile-val">
                  {s.rejected} / {s.rolledBack}
                </span>
              </div>
            </div>
          </div>

          <div className="vp-metric-card" style={{ "--px-accent": "#fbbf24" } as CSSProperties}>
            <div className="vp-metric-hdr">
              <span>DEBT &amp; ECONOMICS</span>
              <span className="vp-room-tag">LEDGER SPINE</span>
            </div>
            <div className="vp-metric-grid">
              <div className="vp-metric-tile" style={{ "--px-tile": "#34d399" } as CSSProperties}>
                <span className="vp-metric-tile-label">NET DEBT BURNED</span>
                <span className="vp-metric-tile-val">{s.debtMinutesBurned}m</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#fcd34d" } as CSSProperties}>
                <span className="vp-metric-tile-label">COST USD</span>
                <span className="vp-metric-tile-val">${s.costUsd.toFixed(2)}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#f43f5e" } as CSSProperties}>
                <span className="vp-metric-tile-label">CRASHES</span>
                <span className="vp-metric-tile-val">{s.crashes}</span>
              </div>
              <div className="vp-metric-tile" style={{ "--px-tile": "#a78bfa" } as CSSProperties}>
                <span className="vp-metric-tile-label">STEP RETRIES</span>
                <span className="vp-metric-tile-val">{s.retriesAfterCrash}</span>
              </div>
            </div>
          </div>

          {sonarEvidence?.before && sonarEvidence?.after && (
            <div className="vp-metric-card" style={{ "--px-accent": "#38bdf8" } as CSSProperties}>
              <div className="vp-metric-hdr">
                <span>SONARQUBE BEFORE / AFTER</span>
                <span className="vp-room-tag">{sonarEvidence.after.projectKey}</span>
              </div>
              <div className="vp-metric-grid">
                <div className="vp-metric-tile" style={{ "--px-tile": "#38bdf8" } as CSSProperties}>
                  <span className="vp-metric-tile-label">ISSUES</span>
                  <span className="vp-metric-tile-val">
                    {sonarEvidence.before.totalIssues} → {sonarEvidence.after.totalIssues}
                  </span>
                </div>
                <div className="vp-metric-tile" style={{ "--px-tile": "#34d399" } as CSSProperties}>
                  <span className="vp-metric-tile-label">DEBT</span>
                  <span className="vp-metric-tile-val">
                    {sonarEvidence.before.debtMinutes}m → {sonarEvidence.after.debtMinutes}m
                  </span>
                </div>
                <div className="vp-metric-tile" style={{ "--px-tile": "#fbbf24" } as CSSProperties}>
                  <span className="vp-metric-tile-label">BUGS / VULNS</span>
                  <span className="vp-metric-tile-val">
                    {sonarEvidence.after.bugs} / {sonarEvidence.after.vulnerabilities}
                  </span>
                </div>
                <div className="vp-metric-tile" style={{ "--px-tile": "#a78bfa" } as CSSProperties}>
                  <span className="vp-metric-tile-label">CODE SMELLS</span>
                  <span className="vp-metric-tile-val">
                    {sonarEvidence.before.codeSmells} → {sonarEvidence.after.codeSmells}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="vp-panel">
        <div className="vp-metric-hdr" style={{ marginBottom: 8 }}>
          <span>WHAT WENT WRONG (HONEST FAILURE LOG)</span>
          <span className="vp-room-tag">{s.failures.length} INCIDENTS</span>
        </div>
        {s.failures.length === 0 ? (
          <div className="vp-gate-reason">No crashes, rejections, rollbacks, or budget stops in this slice.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {s.failures.map((f, idx) => (
              <div
                key={`${f.eventId}-${idx}`}
                className="vp-ledger-row"
                style={{ "--px-border": "#f43f5e" } as CSSProperties}
              >
                <span
                  className="vp-ledger-type"
                  style={
                    {
                      "--px-type-border": "#f43f5e",
                      "--px-type-bg": "#2b0916",
                      "--px-type-fg": "#fda4af",
                    } as CSSProperties
                  }
                >
                  {f.kind}
                </span>
                <span className="vp-ledger-time" title={f.ts}>
                  {formatShortTime(f.ts)}
                </span>
                {f.issueKey ? <span className="vp-ledger-issue">{f.issueKey}</span> : null}
                <span className="vp-ledger-msg">{f.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="vp-panel">
        <div className="vp-metric-hdr" style={{ marginBottom: 8 }}>
          <span>NEEDS HUMAN &amp; MERGED EVIDENCE BADGES</span>
          <span className="vp-room-tag">
            {needsHumanRows.length} QUEUED · {mergedRows.length} MERGED
          </span>
        </div>
        <div className="vp-grid-cards">
          {[...needsHumanRows, ...mergedRows].map((row) => {
            const isMerged = row.finalState === "MERGED";
            return (
              <div
                key={row.issueKey}
                className="vp-issue-card"
                style={{ "--px-accent": isMerged ? "#34d399" : "#fbbf24" } as CSSProperties}
              >
                <div className="vp-card-top">
                  <span className="vp-issue-key">{row.issueKey}</span>
                  <img
                    src={isMerged ? UI_PNG.statusDone : UI_PNG.statusApprovalRequired}
                    alt={row.finalState}
                    className="vp-png-badge-sm"
                  />
                </div>
                <div className="vp-spec-grid">
                  <div className="vp-spec-cell">
                    <div className="vp-spec-label">TESTS</div>
                    <div className="vp-spec-val" style={{ color: "#6ee7b7" }}>
                      {row.testsBefore ?? "—"} → {row.testsAfter ?? "—"}
                    </div>
                  </div>
                  <div className="vp-spec-cell">
                    <div className="vp-spec-label">DEBT BURNED</div>
                    <div className="vp-spec-val" style={{ color: "#fcd34d" }}>
                      {row.debtMinutes}m
                    </div>
                  </div>
                </div>
                {row.reason && <div className="vp-issue-log">{row.reason}</div>}
                {(row.prUrl || row.sonarUrl) && (
                  <div className="vp-link-row">
                    {row.prUrl && (
                      <a
                        href={row.prUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open PR for ${row.issueKey}`}
                        className="vp-png-action-link"
                      >
                        <img src={UI_PNG.btnOpenPr} alt="OPEN PR" className="vp-png-btn-sm" />
                        <span className="sr-only">OPEN PR</span>
                      </a>
                    )}
                    {row.sonarUrl && (
                      <a
                        href={row.sonarUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open Sonar Gate for ${row.issueKey}`}
                        className="vp-png-action-link"
                      >
                        <img src={UI_PNG.btnSonarGate} alt="SONAR GATE" className="vp-png-btn-sm" />
                        <span className="sr-only">SONAR GATE</span>
                      </a>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="vp-panel">
        <div className="vp-metric-hdr" style={{ marginBottom: 10 }}>
          <span>SATELLITE SIGN-OFF</span>
          <span className="vp-room-tag">
            {satellites.filter((sat) => sat.count > 0 || sat.isSignedOff).length}/6 ACTIVE · CREW LOG
          </span>
        </div>
        <div className="vp-sat-grid">
          {satellites.map((sat) => {
            const accent = SPRITES[sat.id]?.colour ?? "#38bdf8";
            const rolePng = ROLE_PNG[sat.id];
            const isIdle = sat.count === 0 && !sat.isSignedOff;
            const isLong = sat.text.length > 175;
            const isExpanded = Boolean(expandedSat[sat.id]);
            return (
              <div
                key={sat.id}
                className={`vp-sat-card ${isIdle ? "is-standby" : ""}`}
                style={{ "--px-border": accent } as CSSProperties}
              >
                <div className="vp-sat-card-head">
                  <div className="vp-sat-identity">
                    <AgentHeadThumb agentId={sat.id} size="lg" />
                    <div style={{ minWidth: 0 }}>
                      <div className="vp-sat-name" style={{ color: accent }}>
                        {AGENTS[sat.id].name}
                      </div>
                      <div className="vp-sat-role-row">
                        {rolePng ? (
                          <img src={rolePng} alt={AGENTS[sat.id].role} className="vp-png-role-sm" />
                        ) : (
                          <span className="vp-room-tag">{AGENTS[sat.id].role}</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`vp-sat-count ${sat.isSignedOff ? "is-signed" : ""}`}
                    style={{ "--px-accent": accent } as CSSProperties}
                  >
                    {sat.count > 0 ? `${sat.count} EVT` : "STANDBY"}
                  </span>
                </div>

                <div className="vp-sat-note-box">
                  <p className={`vp-sat-note-text ${!isExpanded && isLong ? "is-clamped" : ""}`}>
                    {sat.text}
                  </p>
                  {isLong && (
                    <button
                      type="button"
                      className="vp-sat-expand-btn"
                      onClick={() =>
                        setExpandedSat((prev) => ({ ...prev, [sat.id]: !prev[sat.id] }))
                      }
                    >
                      {isExpanded ? "SHOW LESS" : "READ FULL LOG"}
                    </button>
                  )}
                </div>

                <div className="vp-sat-card-foot">
                  <span className="vp-sat-foot-tag">
                    {sat.isSignedOff
                      ? "OMEGA SIGN-OFF"
                      : sat.latestType
                        ? `LATEST: ${sat.latestType.toUpperCase()}`
                        : "NO DISPATCHES"}
                  </span>
                  <span className="vp-sat-foot-meta">
                    {sat.latestIssueKey
                      ? sat.latestIssueKey
                      : sat.latestTs
                        ? formatShortTime(sat.latestTs)
                        : AGENTS[sat.id].home.replace("_", " ").toUpperCase()}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const NAV_PNG: Record<CityTab, string> = {
  Office: UI_PNG.navOffice,
  Issues: UI_PNG.navIssues,
  Gates: UI_PNG.navGates,
  Ledger: UI_PNG.navLedger,
  Report: UI_PNG.titleMorningNewspaper,
};

const SPEED_PNG: Record<1 | 5 | 20, string> = {
  1: UI_PNG.dockSpeed1x,
  5: UI_PNG.dockSpeed5x,
  20: UI_PNG.dockSpeed20x,
};

function App() {
  const [allEvents, setAllEvents] = useState<ContractLedgerEvent[]>([]);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 5 | 20>(1);
  const [activeTab, setActiveTab] = useState<CityTab>("Office");
  const [nightMode, setNightMode] = useState(true);
  const [dockOpen, setDockOpen] = useState(true);

  const [shifts, setShifts] = useState<ShiftListItem[]>([]);
  const [selectedShiftId, setSelectedShiftId] = useState<string>("");
  const [shiftMenuOpen, setShiftMenuOpen] = useState(false);
  const shiftDropdownRef = useRef<HTMLDivElement | null>(null);
  const [streamMode, setStreamMode] = useState<"live" | "replay" | "file">("file");

  useDismissibleMenu(shiftMenuOpen, () => setShiftMenuOpen(false), shiftDropdownRef);
  const [sseConnected, setSseConnected] = useState(false);
  const [heartbeat, setHeartbeat] = useState<HeartbeatSnapshot | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [sonarEvidence, setSonarEvidence] = useState<SonarBeforeAfterEvidence | null>(null);
  const [satelliteNotes, setSatelliteNotes] = useState<Partial<Record<AgentId, string>> | null>(null);
  const followingTailRef = useRef(true);
  const selectedShiftIdRef = useRef(selectedShiftId);
  const streamModeRef = useRef(streamMode);
  const knownRunShiftIdsRef = useRef<Set<string> | null>(null);
  const lastReportSigRef = useRef<string>("");

  useEffect(() => {
    selectedShiftIdRef.current = selectedShiftId;
  }, [selectedShiftId]);

  useEffect(() => {
    streamModeRef.current = streamMode;
  }, [streamMode]);

  useEffect(() => {
    followingTailRef.current = !playing && cursor >= allEvents.length;
  }, [playing, cursor, allEvents.length]);

  useEffect(() => {
    if (streamMode !== "live") return;
    const id = window.setInterval(() => setNowMs(Date.now()), 2000);
    return () => window.clearInterval(id);
  }, [streamMode]);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | null = null;

    const refreshShifts = async (): Promise<boolean> => {
      try {
        const res = await fetch("./api/shifts", { cache: "no-store" });
        const ct = res.headers.get("content-type") ?? "";
        if (res.ok && ct.includes("application/json")) {
          const data = (await res.json()) as {
            activeShiftId: string | null;
            shifts: ShiftListItem[];
          };
          if (cancelled) return true;
          const nextShifts = data.shifts ?? [];
          setShifts(nextShifts);

          const runIds = new Set(nextShifts.filter((s) => s.source === "runs").map((s) => s.id));
          const prevKnown = knownRunShiftIdsRef.current;
          knownRunShiftIdsRef.current = runIds;

          const activeItem = nextShifts.find((s) => s.id === data.activeShiftId);
          const isNewLiveRun =
            Boolean(data.activeShiftId) &&
            activeItem?.source === "runs" &&
            prevKnown !== null &&
            !prevKnown.has(data.activeShiftId as string);

          if (data.activeShiftId && (!selectedShiftIdRef.current || (isNewLiveRun && streamModeRef.current === "live"))) {
            setSelectedShiftId(data.activeShiftId);
            setStreamMode("live");
          }

          if (selectedShiftIdRef.current) {
            const currentItem = nextShifts.find((s) => s.id === selectedShiftIdRef.current);
            const sig = currentItem ? `${currentItem.id}:${currentItem.hasReport}:${currentItem.hasSonarEvidence}` : "";
            if (sig && sig !== lastReportSigRef.current) {
              const hadSig = lastReportSigRef.current !== "";
              lastReportSigRef.current = sig;
              if (hadSig) {
                void (async () => {
                  try {
                    const metaRes = await fetch(buildApiUrl("shift", selectedShiftIdRef.current), {
                      cache: "no-store",
                    });
                    if (!metaRes.ok || cancelled) return;
                    const meta = (await metaRes.json()) as {
                      sonarEvidence?: SonarBeforeAfterEvidence | null;
                      satelliteNotes?: Partial<Record<AgentId, string>> | null;
                    };
                    if (cancelled) return;
                    if (meta.sonarEvidence !== undefined) setSonarEvidence(meta.sonarEvidence ?? null);
                    if (meta.satelliteNotes !== undefined) setSatelliteNotes(meta.satelliteNotes ?? null);
                  } catch {
                    // Ignore transient metadata poll errors
                  }
                })();
              }
            }
          }
          return true;
        }
      } catch {
        // Static bundle mode (no local City Server API)
      }
      return false;
    };

    void (async () => {
      const hasApi = await refreshShifts();
      if (cancelled) return;
      if (hasApi) {
        pollTimer = window.setInterval(() => {
          void refreshShifts();
        }, 2000);
        return;
      }

      try {
        const manifestRes = await fetch("./shifts/index.json");
        if (manifestRes.ok) {
          const manifestShifts = parseStaticReplayManifest(await manifestRes.json());
          if (!cancelled && manifestShifts.length > 0) {
            setShifts(manifestShifts);
            setSelectedShiftId(manifestShifts[0]!.id);
            setStreamMode("file");
            return;
          }
        }
      } catch {
        // Ignore absent multi-run static manifest
      }

      try {
        const res = await fetch("./ledger.scrubbed.jsonl");
        if (!res.ok) return;
        const parsed = parseJsonlEvents(await res.text());
        if (!cancelled && parsed.length > 0) {
          setStreamMode("file");
          setAllEvents(parsed);
          setCursor(parsed.length);
        }
      } catch {
        // Clean awaiting-shift state until real ledger is loaded
      }
    })();

    return () => {
      cancelled = true;
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
    };
  }, []);

  useEffect(() => {
    if (streamMode !== "file" || !selectedShiftId || shifts.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const ledgerRes = await fetch(buildStaticShiftLedgerUrl(selectedShiftId));
        if (!ledgerRes.ok || cancelled) return;
        const parsed = parseJsonlEvents(await ledgerRes.text());
        let nextSonar: SonarBeforeAfterEvidence | null = null;
        let nextNotes: Partial<Record<AgentId, string>> | null = null;
        try {
          const metaRes = await fetch(buildStaticShiftMetaUrl(selectedShiftId));
          if (metaRes.ok) {
            const meta = (await metaRes.json()) as {
              sonarEvidence?: SonarBeforeAfterEvidence | null;
              satelliteNotes?: Partial<Record<AgentId, string>> | null;
            };
            nextSonar = meta.sonarEvidence ?? null;
            nextNotes = meta.satelliteNotes ?? null;
          }
        } catch {
          // Optional static meta file
        }
        if (cancelled || parsed.length === 0) return;
        setAllEvents(parsed);
        setCursor(parsed.length);
        setHeartbeat(null);
        setSonarEvidence(nextSonar);
        setSatelliteNotes(nextNotes);
      } catch {
        // Ignore missing static file
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedShiftId, streamMode, shifts.length]);

  useEffect(() => {
    if (streamMode === "file" || !selectedShiftId) return;
    let cancelled = false;
    let es: EventSource | null = null;

    void (async () => {
      try {
        const res = await fetch(buildApiUrl("shift", selectedShiftId), {
          cache: "no-store",
        });
        if (!res.ok) return;
        const payload = (await res.json()) as {
          source: "runs" | "fixtures";
          events: unknown[];
          heartbeat: HeartbeatSnapshot | null;
          serverNowMs: number;
          sonarEvidence: SonarBeforeAfterEvidence | null;
          satelliteNotes: Partial<Record<AgentId, string>> | null;
        };
        if (cancelled) return;
        const valid: ContractLedgerEvent[] = [];
        for (const item of payload.events ?? []) {
          const parsed = safeParseLedgerEvent(item);
          if (parsed.success) valid.push(parsed.data);
        }
        setAllEvents(valid);
        setCursor(valid.length);
        setHeartbeat(payload.heartbeat ?? null);
        setNowMs(payload.serverNowMs ?? Date.now());
        setSonarEvidence(payload.sonarEvidence ?? null);
        setSatelliteNotes(payload.satelliteNotes ?? null);

        if (streamMode === "live" && payload.source === "runs") {
          const lastSeq = valid.reduce((max, ev) => Math.max(max, ev.seq), 0);
          es = new EventSource(buildApiUrl("stream", selectedShiftId, lastSeq));
          es.onopen = () => {
            if (!cancelled) setSseConnected(true);
          };
          es.onerror = () => {
            if (!cancelled) setSseConnected(false);
          };
          es.addEventListener("ledger", (msg) => {
            try {
              const parsed = safeParseLedgerEvent(JSON.parse((msg as MessageEvent).data));
              if (!parsed.success) return;
              const incoming = parsed.data;
              setAllEvents((prev) => {
                if (prev.some((e) => e.id === incoming.id)) return prev;
                const next = [...prev, incoming];
                if (followingTailRef.current) {
                  setCursor(next.length);
                }
                return next;
              });
              if (incoming.type === "report_written" || incoming.type === "shift_ended") {
                void (async () => {
                  try {
                    const metaRes = await fetch(
                      `./api/shift?shift=${encodeURIComponent(selectedShiftId)}`,
                      { cache: "no-store" }
                    );
                    if (!metaRes.ok || cancelled) return;
                    const meta = (await metaRes.json()) as {
                      sonarEvidence?: SonarBeforeAfterEvidence | null;
                      satelliteNotes?: Partial<Record<AgentId, string>> | null;
                    };
                    if (cancelled) return;
                    if (meta.sonarEvidence !== undefined) setSonarEvidence(meta.sonarEvidence ?? null);
                    if (meta.satelliteNotes !== undefined) setSatelliteNotes(meta.satelliteNotes ?? null);
                  } catch {
                    // Ignore transient metadata refresh failure
                  }
                })();
              }
            } catch {
              // Ignore malformed event line
            }
          });
          es.addEventListener("heartbeat", (msg) => {
            try {
              const hbData = JSON.parse((msg as MessageEvent).data) as {
                heartbeat: HeartbeatSnapshot | null;
                serverNowMs: number;
              };
              setHeartbeat(hbData.heartbeat ?? null);
              setNowMs(hbData.serverNowMs ?? Date.now());
            } catch {
              // Ignore malformed heartbeat payload
            }
          });
        } else {
          setSseConnected(false);
        }
      } catch {
        // Ignore network interruption
      }
    })();

    return () => {
      cancelled = true;
      setSseConnected(false);
      if (es) es.close();
    };
  }, [selectedShiftId, streamMode]);

  useEffect(() => {
    if (!playing) return;
    const intervalMs = speed === 20 ? 110 : speed === 5 ? 260 : 750;
    const id = window.setInterval(() => {
      setCursor((c) => {
        if (c >= allEvents.length) {
          setPlaying(false);
          return c;
        }
        return c + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [playing, speed, allEvents.length]);

  const handleLoadJsonlFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text();
    const parsed = parseJsonlEvents(text);
    setPlaying(false);
    setStreamMode("file");
    setHeartbeat(null);
    setSonarEvidence(null);
    setAllEvents(parsed);
    setCursor(parsed.length);
  };

  const visibleContractEvents = useMemo(
    () => allEvents.slice(0, cursor),
    [allEvents, cursor]
  );
  const foldedState = useMemo(() => foldLedger(visibleContractEvents), [visibleContractEvents]);
  const selectedShiftItem = shifts.find((s) => s.id === selectedShiftId);
  const cityState = useMemo(() => {
    if (
      streamMode === "live" &&
      selectedShiftItem?.source === "runs" &&
      !playing &&
      cursor >= allEvents.length
    ) {
      return deriveBlackout(foldedState, heartbeat, nowMs);
    }
    return foldedState;
  }, [foldedState, streamMode, selectedShiftItem?.source, playing, cursor, allEvents.length, heartbeat, nowMs]);
  const uiEvents = useMemo(
    () => visibleContractEvents.map(toUiEvent),
    [visibleContractEvents]
  );

  const isReplay = allEvents.length > 0 && (playing || cursor < allEvents.length);
  const isShiftActive =
    (cityState.shiftStatus === "RUNNING" || cityState.shiftStatus === "PATROL") &&
    !cityState.blackout;
  const activeAgentCount = useMemo(() => {
    const snap = deriveCitySnapshot({ events: uiEvents, hooks: CITY_HOOKS, nightMode });
    return Object.values(snap.agents).filter(
      (a) => a.status === "working" || a.status === "patrolling" || a.status === "approval"
    ).length;
  }, [uiEvents, nightMode]);
  const mergedPct =
    cityState.metrics.queued > 0
      ? Math.min(100, Math.round((cityState.metrics.merged / cityState.metrics.queued) * 100))
      : 0;
  const eventPct = allEvents.length > 0 ? Math.round((cursor / allEvents.length) * 100) : 0;

  return (
    <div className="vp-shell">
      {/* Top HUD Bar */}
      <header className="vp-header">
        <div className="vp-header-left">
          <span className="vp-brand vp-sheen-wrap" style={{ flexShrink: 0 }}>
            <img
              src={UI_PNG.brandVegapunk}
              alt="VEGAPUNK"
              className="vp-brand-png"
              style={{ height: 28 }}
            />
            <span className="sr-only">VEGAPUNK</span>
          </span>
          <img
            src={activeTab === "Office" ? UI_PNG.chipOffice : NAV_PNG[activeTab]}
            alt={activeTab}
            className="vp-png-badge"
            style={{ height: 28, flexShrink: 0 }}
          />
          {shifts.length > 0 && (
            <div ref={shiftDropdownRef} className="vp-agent-select-wrap">
              <button
                type="button"
                aria-label={`Select shift ledger${selectedShiftId ? `: ${selectedShiftId}` : ""}`}
                aria-haspopup="listbox"
                aria-expanded={shiftMenuOpen}
                data-testid="shift-selector"
                className="vp-png-btn"
                onClick={() => setShiftMenuOpen((v) => !v)}
              >
                <img
                  src={UI_PNG.btnAllShifts}
                  alt="ALL SHIFTS"
                  className="vp-png-btn-md"
                  style={{ height: 28 }}
                />
                <span className="sr-only">All shifts</span>
              </button>
              {shiftMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Select shift ledger"
                  data-testid="shift-selector-menu"
                  className="vp-agent-menu is-left vp-anim-pop"
                >
                  {shifts.map((s) => {
                    const selected = s.id === selectedShiftId;
                    const isRun = s.source === "runs";
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-testid={`shift-opt-${s.id}`}
                        onClick={() => {
                          setPlaying(false);
                          setSelectedShiftId(s.id);
                          setStreamMode(isRun ? "live" : "replay");
                          setShiftMenuOpen(false);
                        }}
                        className={`vp-agent-option ${selected ? "is-selected" : ""}`}
                        style={{ "--px-border": isRun ? "#34d399" : "#38bdf8" } as CSSProperties}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          {isRun ? (
                            <img
                              src={UI_PNG.statusLive}
                              alt="LIVE"
                              style={{ height: 17, width: "auto", imageRendering: "pixelated", flexShrink: 0 }}
                            />
                          ) : (
                            <span className="vp-room-tag">REPLAY</span>
                          )}
                          <span
                            style={{
                              fontWeight: 800,
                              color: "#f8fafc",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {s.id}
                          </span>
                        </span>
                        <span className="vp-nav-badge">{s.eventCount}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {sseConnected && streamMode === "live" && (
            <img
              src={UI_PNG.statusLive}
              alt="LIVE SSE"
              className="vp-png-badge vp-anim-beat"
              style={{ height: 28, flexShrink: 0 }}
            />
          )}
          {cityState.shiftId && (
            <span
              className="vp-hud-stat vp-hud-stat--png"
              style={{ "--px-border": "#38bdf8", "--px-val": "#e2e8f0" } as CSSProperties}
            >
              <img src={UI_PNG.badgeShift} alt="SHIFT" className="vp-hud-png-label" />
              <span className="vp-hud-stat-val">{cityState.shiftId}</span>
            </span>
          )}
          {cityState.shiftStatus === "ENDED" && (
            <img
              src={UI_PNG.statusShiftCompleted}
              alt="Shift Completed"
              className="vp-png-badge vp-anim-pop"
              style={{ height: 28, flexShrink: 0 }}
            />
          )}
          {cityState.hasSynthetic && (
            <img
              src={UI_PNG.statusSimulatedLedger}
              alt="SIMULATED LEDGER DATA"
              className="vp-png-badge vp-anim-pop"
              style={{ height: 28, flexShrink: 0 }}
            />
          )}
        </div>

        <div className="vp-header-right" style={{ fontSize: 12 }}>
          <span
            className="vp-hud-stat vp-hud-stat--png"
            style={{ "--px-border": "#34d399", "--px-val": "#6ee7b7" } as CSSProperties}
          >
            <img src={UI_PNG.badgeMerged} alt="MERGED" className="vp-hud-png-label" />
            <span className="vp-hud-stat-val">
              {cityState.metrics.merged}/{cityState.metrics.queued}
            </span>
          </span>
          <span
            className="vp-hud-stat vp-hud-stat--png"
            style={{ "--px-border": "#fbbf24", "--px-val": "#fde68a" } as CSSProperties}
          >
            <img src={UI_PNG.badgeSpent} alt="SPENT" className="vp-hud-png-label" />
            <span className="vp-hud-stat-val">${cityState.metrics.costUsd.toFixed(2)}</span>
          </span>
          <span
            className="vp-hud-stat vp-hud-stat--png"
            style={{ "--px-border": "#a78bfa", "--px-val": "#ddd6fe" } as CSSProperties}
          >
            <img src={UI_PNG.badgeDebtSaved} alt="DEBT SAVED" className="vp-hud-png-label" />
            <span className="vp-hud-stat-val">{cityState.metrics.debtMinutesBurned}m</span>
          </span>
          {allEvents.length > 0 ? (
            <span className="vp-sheen-wrap" style={{ flexShrink: 0 }}>
              <img
                src={UI_PNG.statusLedgerLoaded}
                alt="Ledger Loaded"
                className="vp-png-badge vp-anim-pop"
                style={{ height: 28, flexShrink: 0 }}
              />
            </span>
          ) : (
            <img
              src={UI_PNG.statusAwaitingShift}
              alt="Awaiting Shift"
              className="vp-png-badge vp-anim-pop"
              style={{ height: 28, flexShrink: 0 }}
            />
          )}
        </div>
      </header>

      {cityState.blackout && (
        <div
          className="vp-blackout-banner"
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}
        >
          <img src={UI_PNG.statusBlackout} alt="BLACKOUT — HEARTBEAT STALE" className="vp-png-badge" />
          <span>
            {cityState.blackoutReason ?? "Awaiting daemon recovery..."} · last checkpoint: seq #
            {cityState.lastSeq}
            {cityState.lastEvent?.issueKey ? ` (${cityState.lastEvent.issueKey})` : ""}
            {typeof cityState.lastEvent?.data?.stepId === "string"
              ? ` · step ${cityState.lastEvent.data.stepId}`
              : ""}
          </span>
        </div>
      )}

      {/* Middle Shell: Left Sidebar + Main View */}
      <div className="vp-body">
        <aside className="vp-sidebar">
          <div className="vp-sidebar-top">
            <ShiftAudioPlayer
              shiftId={cityState.shiftId}
              isShiftActive={isShiftActive}
              ledClass={
                cityState.blackout
                  ? "is-danger"
                  : isReplay
                    ? "is-replay"
                    : nightMode
                      ? "is-night"
                      : ""
              }
              statusLabel={
                cityState.blackout
                  ? "BLACKOUT"
                  : isReplay
                    ? `REPLAY ${speed}X`
                    : nightMode
                      ? "NIGHT WATCH"
                      : "CORE ONLINE"
              }
            />

            <nav className="vp-nav" aria-label="Primary Navigation">
              {TABS.map((tab) => {
                const active = tab === activeTab;
                const badgeCount =
                  tab === "Issues"
                    ? Object.keys(cityState.drones).length
                    : tab === "Gates"
                      ? Object.keys(cityState.gates).length
                      : tab === "Ledger"
                        ? cityState.logs.length
                        : null;
                return (
                  <button
                    key={tab}
                    type="button"
                    aria-label={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`vp-nav-png-btn ${active ? "is-active vp-sheen-wrap" : ""}`}
                  >
                    <img
                      src={NAV_PNG[tab]}
                      alt=""
                      className="vp-nav-png-img"
                    />
                    <span className="sr-only">{tab}</span>
                    {badgeCount !== null && <span className="vp-nav-png-badge">{badgeCount}</span>}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="vp-sidebar-bottom">
            <div className="vp-sidebar-telemetry">
              <img
                src={UI_PNG.panelShiftProgress}
                alt="Shift Progress"
                className="vp-png-panel-hdr"
                style={{ width: "100%", height: "auto", maxHeight: 36, marginBottom: 4 }}
              />
              <div className="vp-telemetry-row">
                <span>CREW ACTIVE</span>
                <span
                  className="vp-telemetry-val-pill"
                  style={{ "--px-val": activeAgentCount > 0 ? "#38bdf8" : "#94a3b8" } as CSSProperties}
                >
                  {activeAgentCount}/6
                </span>
              </div>
              <div className="vp-seg-bar" aria-label="Active crew segments">
                {[0, 1, 2, 3, 4, 5].map((idx) => (
                  <span
                    key={idx}
                    className={`vp-seg ${idx < activeAgentCount ? "is-on" : ""}`}
                    style={{ "--px-fill": "#38bdf8" } as CSSProperties}
                  />
                ))}
              </div>
              <div className="vp-telemetry-row">
                <span>MERGED</span>
                <span
                  className="vp-telemetry-val-pill"
                  style={{ "--px-val": "#6ee7b7" } as CSSProperties}
                >
                  {cityState.metrics.merged}/{cityState.metrics.queued}
                </span>
              </div>
              <div className="vp-px-bar" aria-label="Merged issues progress">
                <div
                  className="vp-px-bar-fill"
                  style={{ width: `${mergedPct}%`, background: "#34d399" }}
                />
              </div>
              <div className="vp-telemetry-row">
                <span>DEBT SAVED</span>
                <span
                  className="vp-telemetry-val-pill"
                  style={{ "--px-val": "#fcd34d" } as CSSProperties}
                >
                  {cityState.metrics.debtMinutesBurned}m
                </span>
              </div>
            </div>

            <div className="vp-sidebar-footer">
              <div className="vp-sidebar-footer-hdr">
                <span className="vp-hud-pip" style={{ "--px-border": "#818cf8" } as CSSProperties} />
                <span>EGGHEAD LEDGER</span>
              </div>
              <div className="vp-telemetry-row" style={{ marginBottom: 5 }}>
                <span>EVENTS</span>
                <span
                  className="vp-telemetry-val-pill"
                  style={{ "--px-val": "#c7d2fe" } as CSSProperties}
                >
                  {cursor}/{allEvents.length}
                </span>
              </div>
              <div className="vp-px-bar">
                <div
                  className="vp-px-bar-fill"
                  style={{ width: `${eventPct}%`, background: "#818cf8" }}
                />
              </div>
            </div>
          </div>
        </aside>

        <div className="vp-main-column">
          <main className="vp-main">
            {activeTab === "Office" ? (
              <EggheadCity
                events={uiEvents}
                hooks={CITY_HOOKS}
                cityState={cityState}
                nightMode={nightMode}
                onNightModeChange={setNightMode}
                isReplay={isReplay}
                replaySpeed={speed}
                onExitReplay={() => {
                  setPlaying(false);
                  setCursor(allEvents.length);
                }}
              />
            ) : activeTab === "Issues" ? (
              <IssuesScreen cityState={cityState} />
            ) : activeTab === "Gates" ? (
              <GatesMetricsScreen
                cityState={cityState}
                onOpenReport={() => setActiveTab("Report")}
              />
            ) : activeTab === "Ledger" ? (
              <LedgerScreen cityState={cityState} />
            ) : (
              <ReportScreen
                events={visibleContractEvents}
                sonarEvidence={sonarEvidence}
                satelliteNotes={satelliteNotes}
              />
            )}
          </main>

          {/* Bottom Collapsible Ledger Replay & File Loader Dock */}
          <div className="vp-dock">
              {dockOpen ? (
                <>
                  <div className="vp-toolbar-group">
                    <span className="vp-sheen-wrap">
                      <img
                        src={UI_PNG.dockTitleLedgerReplay}
                        alt="Ledger Replay Dock"
                        className="vp-png-badge-dock"
                      />
                      <span className="sr-only">Ledger Replay Dock</span>
                    </span>
                    <button
                      type="button"
                      aria-label={playing ? "Pause" : "Play"}
                      className="vp-png-btn vp-sheen-wrap"
                      onClick={() => {
                        if (allEvents.length === 0) return;
                        if (cursor >= allEvents.length) {
                          setCursor(0);
                        }
                        setPlaying((p) => !p);
                      }}
                    >
                      {playing ? (
                        <>
                          <img src={UI_PNG.dockPause} alt="" className="vp-png-badge-dock" />
                          <span className="sr-only">Pause</span>
                        </>
                      ) : (
                        <>
                          <img src={UI_PNG.dockPlay} alt="" className="vp-png-badge-dock" />
                          <span className="sr-only">Play</span>
                        </>
                      )}
                    </button>
                    {([1, 5, 20] as const).map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        aria-label={`${sp}x`}
                        className={`vp-png-btn vp-png-speed ${speed === sp ? "is-active" : ""}`}
                        onClick={() => setSpeed(sp)}
                      >
                        <img src={SPEED_PNG[sp]} alt="" className="vp-png-badge-dock" />
                        <span className="sr-only">{sp}x</span>
                      </button>
                    ))}
                  </div>

                  <div className="vp-dock-scrubber">
                    <input
                      type="range"
                      aria-label="Ledger cursor scrubber"
                      min={0}
                      max={allEvents.length}
                      value={cursor}
                      onChange={(e) => {
                        setPlaying(false);
                        setCursor(Number(e.target.value));
                      }}
                    />
                    <span style={{ minWidth: 64, textAlign: "right", fontWeight: 700 }}>
                      {cursor}/{allEvents.length}
                    </span>
                  </div>

                  <div className="vp-toolbar-group">
                    {isReplay && (
                      <button
                        type="button"
                        aria-label="Close replay"
                        data-testid="dock-close-replay-btn"
                        title="Close replay & return to latest view"
                        className="vp-png-close-btn"
                        onClick={() => {
                          setPlaying(false);
                          setCursor(allEvents.length);
                        }}
                      >
                        <img
                          src={UI_PNG.btnCloseX}
                          alt=""
                          className="vp-png-close-img"
                          style={{ width: 28, height: 28 }}
                        />
                        <span className="sr-only">Close replay</span>
                      </button>
                    )}
                    <label className="vp-png-btn" aria-label="Load .jsonl" style={{ cursor: "pointer" }}>
                      <img src={UI_PNG.dockLoadJsonl} alt="" className="vp-png-badge-dock" />
                      <span className="sr-only">Load .jsonl</span>
                      <input
                        type="file"
                        accept=".jsonl,.ndjson"
                        style={{ display: "none" }}
                        onChange={(e) => void handleLoadJsonlFile(e.target.files?.[0] ?? null)}
                      />
                    </label>
                    <button
                      type="button"
                      aria-label="Collapse"
                      className="vp-png-btn"
                      onClick={() => setDockOpen(false)}
                    >
                      <img src={UI_PNG.dockCollapse} alt="" className="vp-png-badge-dock" />
                      <span className="sr-only">Collapse</span>
                    </button>
                  </div>
                </>
              ) : (
                <div
                  style={{
                    width: "100%",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <img
                      src={UI_PNG.dockTitleLedgerReplay}
                      alt="Ledger Replay Dock"
                      className="vp-png-badge-dock"
                    />
                    <span className="vp-chip">
                      {cursor}/{allEvents.length} events
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="Expand"
                    className="vp-png-btn"
                    onClick={() => setDockOpen(true)}
                  >
                    <img src={UI_PNG.dockExpand} alt="" className="vp-png-badge-dock" />
                    <span className="sr-only">Expand</span>
                  </button>
                </div>
              )}
            </div>
        </div>
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
