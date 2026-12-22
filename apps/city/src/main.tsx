import { StrictMode, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { safeParseLedgerEvent, type LedgerEvent as ContractLedgerEvent } from "@vegapunk/contract";
import type { SonarBeforeAfterEvidence } from "@vegapunk/report";
import { deriveBlackout, foldLedger } from "./state/reducer.js";
import type { HeartbeatSnapshot } from "./state/types.js";
import {
  GatesMetricsScreen,
  IssuesScreen,
  LedgerScreen,
  ReportScreen,
  useDismissibleMenu,
} from "./ui/CityScreens.js";
import EggheadCity from "./ui/EggheadCity.js";
import ShiftAudioPlayer from "./ui/ShiftAudioPlayer.js";
import { AGENTS } from "./ui/city-theme.js";
import {
  buildApiUrl,
  buildStaticShiftLedgerUrl,
  buildStaticShiftMetaUrl,
  formatProviderBadge,
  nextProviderKind,
  parseJsonlEvents,
  parseProviderState,
  parseStaticReplayManifest,
  resolveShiftSelectStreamMode,
  computeFloatingMenuPosition,
  toUiEvent,
  type ShiftListItem,
  type TirionProviderState,
} from "./ui/cityViewHelpers.js";
import { deriveCitySnapshot } from "./ui/officeEngine.js";
import { UI_PNG } from "./ui/uiAssets.js";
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
  const [hasServerApi, setHasServerApi] = useState(false);
  const [selectedShiftId, setSelectedShiftId] = useState<string>("");
  const [shiftMenuOpen, setShiftMenuOpen] = useState(false);
  const [shiftMenuPos, setShiftMenuPos] = useState<{ top: number; left: number } | null>(null);
  const shiftDropdownRef = useRef<HTMLDivElement | null>(null);
  const [streamMode, setStreamMode] = useState<"live" | "replay" | "file">("file");

  useDismissibleMenu(shiftMenuOpen, () => setShiftMenuOpen(false), shiftDropdownRef);

  useEffect(() => {
    if (!shiftMenuOpen) return;
    const syncMenuPos = () => {
      const rect = shiftDropdownRef.current?.getBoundingClientRect();
      if (!rect) return;
      setShiftMenuPos(computeFloatingMenuPosition(rect, 276, window.innerWidth));
    };
    syncMenuPos();
    window.addEventListener("resize", syncMenuPos);
    return () => window.removeEventListener("resize", syncMenuPos);
  }, [shiftMenuOpen]);
  const [sseConnected, setSseConnected] = useState(false);
  const [heartbeat, setHeartbeat] = useState<HeartbeatSnapshot | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [sonarEvidence, setSonarEvidence] = useState<SonarBeforeAfterEvidence | null>(null);
  const [satelliteNotes, setSatelliteNotes] = useState<Partial<Record<AgentId, string>> | null>(null);
  const [providerState, setProviderState] = useState<TirionProviderState | null>(null);
  const [providerBusy, setProviderBusy] = useState(false);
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
    const refreshProvider = async () => {
      try {
        const res = await fetch("./api/provider", { cache: "no-store" });
        const ct = res.headers.get("content-type") ?? "";
        if (!res.ok || !ct.includes("application/json")) return;
        const parsed = parseProviderState(await res.json());
        if (!cancelled && parsed) {
          setProviderState(parsed);
        }
      } catch {
        // Static replay mode has no /api/provider endpoint
      }
    };
    void refreshProvider();
    if (streamMode !== "live") {
      return () => {
        cancelled = true;
      };
    }
    const id = window.setInterval(() => {
      void refreshProvider();
    }, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [streamMode, allEvents.length]);

  const handleToggleProvider = async () => {
    if (!providerState || providerBusy) return;
    setProviderBusy(true);
    try {
      const target = nextProviderKind(providerState.provider);
      const res = await fetch("./api/provider", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: target }),
      });
      if (!res.ok) return;
      const parsed = parseProviderState(await res.json());
      if (parsed) {
        setProviderState(parsed);
      }
    } catch {
      // Ignore transient local dev error
    } finally {
      setProviderBusy(false);
    }
  };

  const handleApprovePr = async ({
    issueKey,
    prUrl,
  }: {
    issueKey: string;
    prUrl?: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetch("./api/pr/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shiftId: selectedShiftId,
          issueKey,
          prUrl,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      if (selectedShiftId) {
        const shiftRes = await fetch(buildApiUrl("shift", selectedShiftId), {
          cache: "no-store",
        });
        if (shiftRes.ok) {
          const payload = (await shiftRes.json()) as { events?: unknown[] };
          const valid: ContractLedgerEvent[] = [];
          for (const item of payload.events ?? []) {
            const parsed = safeParseLedgerEvent(item);
            if (parsed.success) valid.push(parsed.data);
          }
          if (valid.length > 0) {
            setAllEvents(valid);
            setCursor(valid.length);
          }
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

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
      setHasServerApi(hasApi);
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
                  style={
                    shiftMenuPos
                      ? {
                          position: "fixed",
                          top: shiftMenuPos.top,
                          left: shiftMenuPos.left,
                          right: "auto",
                          zIndex: 250,
                        }
                      : undefined
                  }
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
                          setStreamMode(resolveShiftSelectStreamMode(s.source, hasServerApi));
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
          {providerState && (() => {
            const badge = formatProviderBadge(providerState);
            let fallbackHint = "";
            if (providerState.switchedByFallback && providerState.provider === "ollama") {
              fallbackHint = " · Active via automatic fallback";
            } else if (providerState.switchedByFallback && providerState.activeKeyLabel) {
              fallbackHint = ` · Using ${providerState.activeKeyLabel} (auto-fallback)`;
            } else if (providerState.provider === "nvidia") {
              fallbackHint = " · Auto-fallback: NVIDIA keys 1→2→3 → OLLAMA qwen3.5:9b";
            }
            return (
              <button
                type="button"
                data-testid="provider-toggle-btn"
                data-provider={providerState.provider}
                data-model={providerState.model}
                data-fallback={providerState.switchedByFallback ? "true" : "false"}
                disabled={providerBusy}
                onClick={() => {
                  void handleToggleProvider();
                }}
                title={`${badge.label} (${badge.sublabel})${fallbackHint} · Click to switch to ${nextProviderKind(providerState.provider).toUpperCase()}`}
                aria-label={`${badge.label} ${badge.sublabel} — click to switch provider`}
                className="vp-png-btn vp-provider-png-btn"
              >
                <img
                  src={providerState.provider === "ollama" ? UI_PNG.btnOllama : UI_PNG.btnNvidia}
                  alt={badge.label}
                  className="vp-png-btn-md"
                  style={{ height: 28 }}
                />
                <span className="sr-only">
                  {badge.label} {badge.sublabel}
                </span>
              </button>
            );
          })()}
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
                onApprovePr={
                  streamMode !== "file" && selectedShiftItem?.source === "runs"
                    ? handleApprovePr
                    : undefined
                }
              />
            )}
          </main>

          {/* Bottom Collapsible Ledger Replay & File Loader Dock — Office View Only */}
          {activeTab === "Office" && (
            <div className="vp-dock" data-testid="ledger-replay-dock">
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
          )}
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
