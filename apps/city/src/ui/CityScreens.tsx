import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { LedgerEvent as ContractLedgerEvent } from "@vegapunk/contract";
import { generateMorningReport, type SonarBeforeAfterEvidence } from "@vegapunk/report";
import { SPRITES } from "../officeAssets.js";
import type { CityState } from "../state/types.js";
import { AGENTS } from "./city-theme.js";
import type { AgentId } from "./city-types.js";
import {
  buildReportSatelliteCards,
  countLogsByAgent,
  executeReportPrApproval,
  filterAndReverseLogs,
  formatBuildingLabel,
  formatIncidentPreview,
  formatShortTime,
  issueAccentColor,
  ledgerTypeStyle,
} from "./cityViewHelpers.js";
import { ROLE_PNG, UI_PNG } from "./uiAssets.js";

export function IssuesScreen({ cityState }: { cityState: CityState }) {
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

export function GatesMetricsScreen({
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

export function AgentHeadThumb({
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

export function useDismissibleMenu(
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

export function LedgerScreen({ cityState }: { cityState: CityState }) {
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

export function ReportScreen({
  events,
  sonarEvidence,
  satelliteNotes,
  onApprovePr,
  initialExpandedFailures = {},
  initialConfirmApproveKey = null,
  initialApprovingKey = null,
  initialApproveErrors = {},
}: {
  events: readonly ContractLedgerEvent[];
  sonarEvidence: SonarBeforeAfterEvidence | null;
  satelliteNotes: Partial<Record<AgentId, string>> | null;
  onApprovePr?: (params: {
    issueKey: string;
    prUrl?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  initialExpandedFailures?: Record<string, boolean>;
  initialConfirmApproveKey?: string | null;
  initialApprovingKey?: string | null;
  initialApproveErrors?: Record<string, string>;
}) {
  const [copied, setCopied] = useState(false);
  const [expandedSat, setExpandedSat] = useState<Partial<Record<AgentId, boolean>>>({});
  const [expandedFailures, setExpandedFailures] =
    useState<Record<string, boolean>>(initialExpandedFailures);
  const [confirmApproveKey, setConfirmApproveKey] = useState<string | null>(
    initialConfirmApproveKey
  );
  const [approvingKey, setApprovingKey] = useState<string | null>(initialApprovingKey);
  const [approveErrors, setApproveErrors] =
    useState<Record<string, string>>(initialApproveErrors);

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
          <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
            {s.failures.map((f, idx) => {
              const rowKey = `${f.eventId}-${idx}`;
              const preview = formatIncidentPreview(f.message, 210);
              const isExpanded = Boolean(expandedFailures[rowKey]);
              return (
                <div
                  key={rowKey}
                  className="vp-ledger-row vp-report-failure-row"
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
                  {f.rule ? <span className="vp-room-tag">{f.rule}</span> : null}
                  {f.file ? <span className="vp-room-tag">{f.file}</span> : null}
                  <span className="vp-ledger-msg">
                    {isExpanded ? preview.full : preview.summary}
                    {preview.truncated && (
                      <button
                        type="button"
                        className="vp-inline-expand-btn"
                        onClick={() =>
                          setExpandedFailures((prev) => ({
                            ...prev,
                            [rowKey]: !prev[rowKey],
                          }))
                        }
                      >
                        {isExpanded ? "HIDE TRACE" : "DETAILS"}
                      </button>
                    )}
                    {f.failedGates && f.failedGates.length > 0 && (
                      <div className="vp-issue-log" style={{ marginTop: 4 }}>
                        Failed gates: {f.failedGates.map((g) => g.gateId).join(", ")}
                      </div>
                    )}
                  </span>
                </div>
              );
            })}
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
                {row.rule || row.file || row.humanApproved !== undefined ? (
                  <div className="vp-issue-log">
                    {[
                      row.rule ? `rule: ${row.rule}` : null,
                      row.file ? `file: ${row.file}` : null,
                      row.humanApproved === true
                        ? "approved: human"
                        : row.humanApproved === false
                          ? "approved: auto"
                          : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                ) : null}
                {row.reason && <div className="vp-issue-log">{row.reason}</div>}
                {(row.prUrl || row.sonarUrl || (onApprovePr && !isMerged && row.prUrl)) && (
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
                    {onApprovePr && !isMerged && row.prUrl && (
                      confirmApproveKey === row.issueKey ? (
                        <span className="vp-approve-confirm-wrap">
                          <button
                            type="button"
                            data-testid={`confirm-approve-pr-btn-${row.issueKey}`}
                            disabled={approvingKey === row.issueKey}
                            aria-label={`Confirm merge PR for ${row.issueKey}`}
                            className="vp-png-btn"
                            onClick={() =>
                              void executeReportPrApproval({
                                issueKey: row.issueKey,
                                prUrl: row.prUrl,
                                onApprovePr,
                                setApprovingKey,
                                setConfirmApproveKey,
                                setApproveErrors,
                              })
                            }
                          >
                            <img
                              src={UI_PNG.btnConfirmMerge}
                              alt="CONFIRM MERGE"
                              className="vp-png-btn-sm"
                              style={{ opacity: approvingKey === row.issueKey ? 0.6 : 1 }}
                            />
                            <span className="sr-only">
                              {approvingKey === row.issueKey ? "MERGING..." : "CONFIRM MERGE"}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={approvingKey === row.issueKey}
                            aria-label={`Cancel merge for ${row.issueKey}`}
                            className="vp-png-btn"
                            onClick={() => setConfirmApproveKey(null)}
                          >
                            <img src={UI_PNG.btnCancel} alt="CANCEL" className="vp-png-btn-sm" />
                            <span className="sr-only">CANCEL</span>
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid={`approve-pr-btn-${row.issueKey}`}
                          disabled={approvingKey === row.issueKey}
                          aria-label={`Human approve PR for ${row.issueKey}`}
                          className="vp-png-btn"
                          onClick={() => setConfirmApproveKey(row.issueKey)}
                        >
                          <img
                            src={UI_PNG.btnHumanApprovePr}
                            alt="HUMAN APPROVE PR"
                            className="vp-png-btn-sm"
                          />
                          <span className="sr-only">HUMAN APPROVE PR</span>
                        </button>
                      )
                    )}
                  </div>
                )}
                {approveErrors[row.issueKey] && (
                  <div className="vp-approve-err">{approveErrors[row.issueKey]}</div>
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
