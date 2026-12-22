import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  OFFICE_MAP,
  ROOM_REGIONS,
  SPRITES,
  SPRITE_ANIMS,
  type AnimationStrip,
} from "../officeAssets.js";
import type { CityState } from "../state/types.js";
import { AGENTS, BUILDINGS } from "./city-theme.js";
import type { AgentId, BuildingId, Hooks, LedgerEvent } from "./city-types.js";
import { defaultHooks } from "./ledger.js";
import {
  CITY_AGENT_HOME_ROOM,
  ROOM_LABELS,
  ROOM_TO_BUILDING,
  buildGraph,
  buildMultiStopLegs,
  clamp,
  computeUniqueSeatsForAgents,
  deriveCitySnapshot,
  findNearestGraphNode,
  type AgentMotion,
  type DerivedAgentSnapshot,
  type EmoteKind,
  type Point,
} from "./officeEngine.js";
import { NightModeEffectsLayer } from "./NightModeEffectsLayer.js";
import {
  PixelBubbleTail,
  PixelBulbIcon,
  PixelChatPipIcon,
  PixelCoffeeIcon,
  PixelExclaimIcon,
  PixelGemIcon,
  PixelMoonIcon,
  PixelSweatIcon,
  PixelThinkDots,
  PixelZzzIcon,
} from "./PixelUiIcons.js";
import { ROLE_PNG, ROOM_PNG, UI_PNG } from "./uiAssets.js";
import "./vegapunk-city.css";

const ASPECT_W = 1448;
const ASPECT_H = 1086;
const IDS = Object.keys(AGENTS) as AgentId[];

const STATUS_DOT_COLOR: Record<string, string> = {
  idle: "#94a3b8",
  working: "#38bdf8",
  completed: "#34d399",
  approval: "#fbbf24",
  blocked: "#f87171",
  patrolling: "#c06bff",
};

type Sel = { k: "agent"; id: AgentId } | { k: "room"; room: string } | null;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

function CharacterEmote({ emote, agent }: { emote: EmoteKind; agent: string }) {
  if (emote === "plan") {
    const border = "#facc15";
    return (
      <span
        data-testid={`emote-${agent}`}
        data-emote="plan"
        aria-label="Planning"
        className="vp-emote emote-float"
        style={{ "--px-border": border } as CSSProperties}
      >
        <span className="emote-bulb-glow" style={{ display: "inline-flex" }}>
          <PixelBulbIcon />
        </span>
        <PixelBubbleTail borderColor={border} fillColor="#0b1224" />
      </span>
    );
  }

  if (emote === "think") {
    const border = "#22d3ee";
    return (
      <span
        data-testid={`emote-${agent}`}
        data-emote="think"
        aria-label="Thinking"
        className="vp-emote emote-float"
        style={{ "--px-border": border, padding: "5px 6px" } as CSSProperties}
      >
        <PixelThinkDots />
        <PixelBubbleTail borderColor={border} fillColor="#0b1224" />
      </span>
    );
  }

  if (emote === "sweat") {
    const border = "#38bdf8";
    return (
      <span
        data-testid={`emote-${agent}`}
        data-emote="sweat"
        aria-label="Alert"
        className="vp-emote"
        style={{ "--px-border": border } as CSSProperties}
      >
        <span className="emote-sweat" style={{ display: "inline-flex" }}>
          <PixelSweatIcon />
        </span>
        <PixelBubbleTail borderColor={border} fillColor="#0b1224" />
      </span>
    );
  }

  const zzzBorder = "#818cf8";
  return (
    <span
      data-testid={`emote-${agent}`}
      data-emote="zzz"
      aria-label="Resting"
      className="vp-emote"
      style={{ "--px-border": zzzBorder, padding: "3px 5px" } as CSSProperties}
    >
      <PixelZzzIcon />
      <PixelBubbleTail borderColor={zzzBorder} fillColor="#0b1224" />
    </span>
  );
}

function SpriteStripPlayer({
  strip,
  alt,
  reducedMotion,
}: {
  strip: AnimationStrip;
  alt: string;
  reducedMotion: boolean;
}) {
  const [frameIdx, setFrameIdx] = useState(0);

  useEffect(() => {
    if (reducedMotion || strip.frameCount <= 1) return;
    const intervalMs = Math.max(40, Math.round(1000 / Math.max(1, strip.fps)));
    const id = window.setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % strip.frameCount);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [reducedMotion, strip.src, strip.frameCount, strip.fps]);

  const activeFrame = reducedMotion ? 0 : frameIdx;

  return (
    <div
      style={{
        position: "absolute",
        bottom: 0,
        left: "50%",
        height: "100%",
        overflow: "hidden",
        aspectRatio: `${strip.cellW} / ${strip.cellH}`,
        transform: "translateX(-50%)",
        pointerEvents: "none",
      }}
    >
      <img
        src={strip.src}
        alt={alt}
        draggable={false}
        style={{
          display: "block",
          height: "100%",
          maxWidth: "none",
          width: `${strip.frameCount * 100}%`,
          imageRendering: "pixelated",
          transform: `translateX(-${(activeFrame / strip.frameCount) * 100}%)`,
        }}
      />
    </div>
  );
}

function selectStrip(params: {
  id: AgentId;
  motion: AgentMotion;
  derived: DerivedAgentSnapshot;
  nightMode: boolean;
}): AnimationStrip | null {
  const anims = SPRITE_ANIMS[params.id];
  if (!anims) return null;
  if (params.motion.moving) {
    if (params.motion.pose === "back") return anims.move.north;
    if (params.motion.pose === "side") {
      return params.motion.flipRight ? anims.move.east : anims.move.west;
    }
    return anims.move.south;
  }
  const act = params.derived.action;
  if (act === "stressed") return anims.stressed ?? null;
  if (act === "celebrate") return anims.celebrate ?? null;
  if (act === "think" || act === "plan") return anims.think ?? null;
  if (act === "read") return anims.read ?? null;
  if (act === "work") return anims.work ?? null;
  if (params.nightMode && params.derived.status === "idle") {
    return anims.doze ?? null;
  }
  return null;
}

type PlaqueCorner = "tl" | "tr" | "bl" | "br";

const ROOM_CORNER_PREF: Record<string, PlaqueCorner[]> = {
  workspace: ["bl", "br", "tr", "tl"],
  command: ["tl", "bl", "tr", "br"],
  server: ["tl", "tr", "bl", "br"],
  pantry: ["tr", "br", "tl", "bl"],
  lounge: ["tl", "tr", "bl", "br"],
  briefing: ["tr", "tl", "br", "bl"],
  meeting: ["tr", "br", "tl", "bl"],
  approval: ["tr", "tl", "br", "bl"],
};

function rectOverlapArea(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

function pickBestRoomCorner(params: {
  roomKey: string;
  r: { x: number; y: number; w: number; h: number };
  spriteBoxes: Array<{ x: number; y: number; w: number; h: number }>;
  bubbleBoxes: Array<{ x: number; y: number; w: number; h: number }>;
  droneBoxes: Array<{ x: number; y: number; w: number; h: number }>;
}): PlaqueCorner {
  const { roomKey, r, spriteBoxes, bubbleBoxes, droneBoxes } = params;
  const pw = Math.min(r.w - 1.2, 14.5);
  const ph = Math.min(r.h - 1.2, 7.4);
  const pad = 0.6;
  const prefs = ROOM_CORNER_PREF[roomKey] ?? ["tl", "tr", "bl", "br"];

  let best: PlaqueCorner = prefs[0]!;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < prefs.length; i += 1) {
    const corner = prefs[i]!;
    const cx = corner === "tl" || corner === "bl" ? r.x + pad : r.x + r.w - pw - pad;
    const cy = corner === "tl" || corner === "tr" ? r.y + pad : r.y + r.h - ph - pad;
    const box = { x: cx, y: cy, w: pw, h: ph };

    let score = i * 0.01;
    for (const s of spriteBoxes) score += rectOverlapArea(box, s) * 12;
    for (const b of bubbleBoxes) score += rectOverlapArea(box, b) * 6;
    for (const d of droneBoxes) score += rectOverlapArea(box, d) * 4;

    if (score < bestScore) {
      bestScore = score;
      best = corner;
    }
  }
  return best;
}

export interface EggheadCityProps {
  events?: LedgerEvent[];
  hooks?: Partial<Hooks>;
  cityState?: CityState;
  nightMode?: boolean;
  onNightModeChange?: (next: boolean) => void;
  isReplay?: boolean;
  replaySpeed?: number;
  onExitReplay?: () => void;
}

export default function EggheadCity({
  events,
  hooks,
  cityState,
  nightMode: nightModeProp,
  onNightModeChange,
  isReplay = false,
  replaySpeed = 1,
  onExitReplay,
}: EggheadCityProps) {
  const H = useMemo<Hooks>(() => ({ ...defaultHooks, ...hooks }), [hooks]);
  const [internalNightMode, setInternalNightMode] = useState(true);
  const nightMode = nightModeProp ?? internalNightMode;

  const toggleNight = () => {
    const next = !nightMode;
    setInternalNightMode(next);
    onNightModeChange?.(next);
  };

  const activeLog = useMemo(() => events ?? [], [events]);
  const reducedMotion = usePrefersReducedMotion();
  const graph = useMemo(() => buildGraph(), []);

  const paneRef = useRef<HTMLDivElement | null>(null);
  const legTimersRef = useRef<Record<string, number>>({});
  const lastRouteKeyRef = useRef<Record<string, string>>({});
  const activeWalkRef = useRef<
    Record<string, { from: Point; to: Point; startedAt: number; durationMs: number }>
  >({});
  const hasHydratedRef = useRef(false);
  const [mapBox, setMapBox] = useState<{ w: number; h: number }>({ w: 800, h: 600 });
  const [sel, setSel] = useState<Sel>(null);

  // Fit 1448:1086 map inside pane container without squeezing
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const compute = () => {
      if (el.clientWidth < 40 || el.clientHeight < 40) return;
      const cw = Math.max(240, el.clientWidth - 8);
      const ch = Math.max(180, el.clientHeight - 8);
      let w = cw;
      let h = (w * ASPECT_H) / ASPECT_W;
      if (h > ch) {
        h = ch;
        w = (h * ASPECT_W) / ASPECT_H;
      }
      setMapBox({ w: Math.floor(w), h: Math.floor(h) });
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    window.addEventListener("resize", compute);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", compute);
    };
  }, []);

  const snapshot = useMemo(
    () =>
      deriveCitySnapshot({
        events: activeLog,
        hooks: H,
        nightMode,
      }),
    [activeLog, H, nightMode]
  );

  const targetRooms = useMemo(() => {
    const out = {} as Record<AgentId, string>;
    for (const id of IDS) {
      out[id] = snapshot.agents[id]?.room ?? CITY_AGENT_HOME_ROOM[id];
    }
    return out;
  }, [snapshot]);

  const targetSeats = useMemo(
    () => computeUniqueSeatsForAgents(targetRooms, IDS),
    [targetRooms]
  );

  const [motions, setMotions] = useState<Record<string, AgentMotion>>(() => {
    const init: Record<string, AgentMotion> = {};
    for (const id of IDS) {
      const room = CITY_AGENT_HOME_ROOM[id];
      init[id] = {
        currentRoom: room,
        targetRoom: room,
        pos: { x: 50, y: 50 },
        queue: [],
        moving: false,
        pose: "front",
        flipRight: false,
        durationMs: 0,
      };
    }
    return init;
  });

  // Exact BFS corridor/door pathing whenever an agent's route or target seat changes
  useEffect(() => {
    const isInitialSnap = !hasHydratedRef.current;
    hasHydratedRef.current = true;
    const speedScale = isReplay
      ? replaySpeed >= 20
        ? 2.5
        : replaySpeed >= 5
          ? 1.6
          : 1
      : 1;
    const nowPerf = performance.now();

    setMotions((prev) => {
      const next = { ...prev };
      let anyChanged = false;

      for (const id of IDS) {
        const cur = prev[id];
        const derived = snapshot.agents[id];
        const targetRoom = targetRooms[id];
        const destSeat = targetSeats[id];
        if (!cur || !derived) continue;

        if (isInitialSnap) {
          anyChanged = true;
          lastRouteKeyRef.current[id] = derived.routeKey;
          next[id] = {
            currentRoom: targetRoom,
            targetRoom,
            pos: destSeat,
            queue: [],
            moving: false,
            pose: "front",
            flipRight: false,
            durationMs: 0,
          };
          continue;
        }

        const prevRouteShape = (lastRouteKeyRef.current[id] ?? "").split(":").slice(2).join(":");
        const nextRouteShape = derived.routeRooms.join(">");
        const routeChanged = lastRouteKeyRef.current[id] !== derived.routeKey;
        const lastTargetPos = cur.queue[cur.queue.length - 1]?.to ?? cur.pos;
        const sameFinalGoal =
          cur.targetRoom === targetRoom &&
          Math.abs(lastTargetPos.x - destSeat.x) < 0.2 &&
          Math.abs(lastTargetPos.y - destSeat.y) < 0.2;

        // If already walking the exact same route/goal, let the corridor legs finish smoothly
        if (sameFinalGoal && (!routeChanged || (cur.moving && prevRouteShape === nextRouteShape))) {
          lastRouteKeyRef.current[id] = derived.routeKey;
          continue;
        }

        lastRouteKeyRef.current[id] = derived.routeKey;
        anyChanged = true;
        if (legTimersRef.current[id]) {
          window.clearTimeout(legTimersRef.current[id]);
          delete legTimersRef.current[id];
        }

        // Interpolate live screen coordinate if interrupted mid-walk so we never jump through walls
        let startPos = cur.pos;
        let startNodeId: string | null = null;
        if (cur.moving) {
          const aw = activeWalkRef.current[id];
          if (aw && aw.durationMs > 0) {
            const frac = clamp((nowPerf - aw.startedAt) / aw.durationMs, 0, 1);
            startPos = {
              x: aw.from.x + (aw.to.x - aw.from.x) * frac,
              y: aw.from.y + (aw.to.y - aw.from.y) * frac,
            };
          }
          // Continue from the corridor/door node the active leg is already heading toward
          startNodeId = findNearestGraphNode(graph, cur.pos, 2.0);
        }

        const stopRooms =
          derived.routeRooms.length > 0 ? derived.routeRooms : [targetRoom];
        const legs = buildMultiStopLegs({
          graph,
          startPos,
          startRoom: cur.currentRoom,
          startNodeId,
          stopRooms,
          finalSeat: destSeat,
          speedScale,
          allTargetRooms: targetRooms,
          agentId: id,
          agentIds: IDS,
        });

        if (legs.length === 0 || reducedMotion) {
          delete activeWalkRef.current[id];
          next[id] = {
            ...cur,
            currentRoom: targetRoom,
            targetRoom,
            pos: destSeat,
            queue: [],
            moving: false,
            pose: "front",
            flipRight: false,
            durationMs: 0,
          };
        } else {
          const first = legs[0]!;
          activeWalkRef.current[id] = {
            from: startPos,
            to: first.to,
            startedAt: nowPerf,
            durationMs: first.durationMs,
          };
          next[id] = {
            currentRoom: cur.currentRoom,
            targetRoom,
            pos: first.to,
            queue: legs.slice(1),
            moving: true,
            pose: first.pose,
            flipRight: first.flipRight,
            durationMs: first.durationMs,
          };
        }
      }

      return anyChanged ? next : prev;
    });
  }, [graph, isReplay, reducedMotion, replaySpeed, snapshot, targetRooms, targetSeats]);

  // Step through multi-leg corridor path
  useEffect(() => {
    for (const id of IDS) {
      const m = motions[id];
      if (!m || !m.moving) continue;
      if (legTimersRef.current[id]) continue;

      legTimersRef.current[id] = window.setTimeout(() => {
        delete legTimersRef.current[id];
        const nowPerf = performance.now();
        setMotions((prev) => {
          const cur = prev[id];
          if (!cur || !cur.moving) return prev;
          const reachedRoom = cur.queue.length === 0 ? cur.targetRoom : cur.currentRoom;
          if (cur.queue.length === 0) {
            delete activeWalkRef.current[id];
            return {
              ...prev,
              [id]: {
                ...cur,
                currentRoom: reachedRoom,
                moving: false,
                pose: "front",
                flipRight: false,
                durationMs: 0,
              },
            };
          }
          const [nxt, ...rest] = cur.queue;
          activeWalkRef.current[id] = {
            from: cur.pos,
            to: nxt!.to,
            startedAt: nowPerf,
            durationMs: nxt!.durationMs,
          };
          return {
            ...prev,
            [id]: {
              ...cur,
              currentRoom: nxt?.roomAfterLeg ?? cur.currentRoom,
              pos: nxt!.to,
              queue: rest,
              moving: true,
              pose: nxt!.pose,
              flipRight: nxt!.flipRight,
              durationMs: nxt!.durationMs,
            },
          };
        });
      }, m.durationMs);
    }
  }, [motions]);

  useEffect(() => {
    const timers = legTimersRef.current;
    return () => {
      for (const tid of Object.values(timers)) {
        window.clearTimeout(tid);
      }
    };
  }, []);

  const lightsOn = !cityState?.blackout && snapshot.lightsOn;
  const shiftLabel = cityState?.shiftId ?? "STANDBY";
  const costUsd = cityState?.metrics.costUsd ?? 0;

  const activeNightRooms = useMemo(() => {
    const active: Record<string, boolean> = {};
    for (const id of IDS) {
      const derived = snapshot.agents[id];
      const m = motions[id];
      if (!derived || !m) continue;
      if (
        derived.status !== "idle" &&
        (!m.moving || m.currentRoom === derived.room)
      ) {
        active[derived.room] = true;
      }
    }
    return active;
  }, [motions, snapshot.agents]);

  return (
    <div
      data-testid={isReplay ? "replay-frame" : "office-root"}
      className={`vp-office-root ${isReplay ? "is-replay" : ""}`}
    >
      {/* Replay Banner when stepping through ledger */}
      {isReplay && (
        <div className="vp-replay-banner vp-anim-pop" data-testid="replay-controls">
          <div className="vp-toolbar-group">
            <span className="vp-sheen-wrap vp-anim-beat" data-testid="replay-badge">
              <img
                src={UI_PNG.statusReplayMode}
                alt={`REPLAY ${replaySpeed}x`}
                className="vp-png-badge"
              />
              <span className="sr-only">REPLAY · {replaySpeed}x</span>
            </span>
            {replaySpeed === 1 || replaySpeed === 5 || replaySpeed === 20 ? (
              <img
                src={
                  replaySpeed === 20
                    ? UI_PNG.dockSpeed20x
                    : replaySpeed === 5
                      ? UI_PNG.dockSpeed5x
                      : UI_PNG.dockSpeed1x
                }
                alt={`${replaySpeed}x`}
                className="vp-png-badge-dock"
              />
            ) : (
              <span className="vp-chip vp-chip--danger">{replaySpeed}x</span>
            )}
            <span>
              Ledger Step {activeLog.length} · Shift {shiftLabel}
            </span>
          </div>
          <div className="vp-toolbar-group">
            <img
              src={UI_PNG.statusReplayingLedger}
              alt="Replaying ledger"
              className="vp-png-badge-dock"
            />
            {cityState?.lastEvent?.ts && <span>{cityState.lastEvent.ts}</span>}
            {onExitReplay && (
              <button
                type="button"
                aria-label="Close replay"
                data-testid="close-replay-btn"
                title="Close replay & return to latest view"
                className="vp-png-close-btn"
                onClick={onExitReplay}
              >
                <img
                  src={UI_PNG.btnCloseX}
                  alt=""
                  className="vp-png-close-img"
                  style={{ width: 26, height: 26 }}
                />
                <span className="sr-only">Close replay</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Office Toolbar */}
      <div className="vp-toolbar">
        <div className="vp-toolbar-group">
          <span className="vp-sheen-wrap vp-anim-float">
            <img
              src={UI_PNG.titleEggheadOffice}
              alt="EGGHEAD CITY OFFICE"
              className="vp-png-title"
            />
            <span className="sr-only">EGGHEAD CITY OFFICE</span>
          </span>
          {shiftLabel === "STANDBY" ? (
            <span data-testid="active-shift-header" className="vp-anim-pop" style={{ display: "inline-flex" }}>
              <img
                src={UI_PNG.statusShiftStandby}
                alt="SHIFT: STANDBY"
                className="vp-png-badge"
              />
              <span className="sr-only">SHIFT: STANDBY</span>
            </span>
          ) : (
            <span
              className="vp-hud-stat vp-hud-stat--png"
              data-testid="active-shift-header"
              style={{ "--px-border": "#38bdf8", "--px-val": "#f8fafc" } as CSSProperties}
            >
              <img src={UI_PNG.badgeShift} alt="SHIFT" className="vp-hud-png-label" />
              <span className="vp-hud-stat-val">{shiftLabel}</span>
            </span>
          )}
          {cityState?.blackout ? (
            <span data-testid="lights-badge" className="vp-anim-beat" style={{ display: "inline-flex" }}>
              <img
                src={UI_PNG.statusBlackout}
                alt="BLACKOUT — Heartbeat Stale"
                className="vp-png-badge"
              />
              <span className="sr-only">BLACKOUT — Heartbeat Stale</span>
            </span>
          ) : nightMode ? (
            <span
              data-testid="lights-badge"
              className="vp-sheen-wrap vp-anim-pop"
              style={{ display: "inline-flex" }}
            >
              <img
                src={UI_PNG.statusNightShiftActive}
                alt="Night Mode Active"
                className="vp-png-badge"
              />
              <span className="sr-only">Night Mode Active</span>
            </span>
          ) : (
            <span
              data-testid="lights-badge"
              className="vp-anim-pop"
              style={{ display: "inline-flex" }}
            >
              <img
                src={lightsOn ? UI_PNG.statusShiftLightsOn : UI_PNG.statusLightsDimmed}
                alt={lightsOn ? "Shift Lights ON" : "Lights Dimmed (Idle)"}
                className="vp-png-badge"
              />
              <span className="sr-only">
                {lightsOn ? "Shift Lights ON" : "Lights Dimmed (Idle)"}
              </span>
            </span>
          )}
        </div>

        <div className="vp-toolbar-group">
          <button
            type="button"
            data-testid="night-mode-toggle"
            aria-label={`Night Mode: ${nightMode ? "ON" : "OFF"}`}
            onClick={toggleNight}
            className={`vp-png-btn ${nightMode ? "vp-sheen-wrap" : ""}`}
          >
            <img
              src={nightMode ? UI_PNG.titleNightShiftControl : UI_PNG.statusNightModeOff}
              alt=""
              className="vp-png-badge-lg"
            />
            <span className="sr-only">Night Mode: {nightMode ? "ON" : "OFF"}</span>
          </button>
        </div>
      </div>

      {/* Main Map + Right Sidebar (Crew Roster & Live Activity) */}
      <div className="vp-office-grid">
        <div ref={paneRef} className="vp-map-pane">
          <div
            data-testid="office-floor"
            data-night-mode={nightMode ? "true" : "false"}
            data-reduced-motion={reducedMotion ? "true" : "false"}
            className="vp-floor"
            style={{ width: `${mapBox.w}px`, height: `${mapBox.h}px` }}
          >
            <img
              data-testid="office-floor-img"
              src={OFFICE_MAP}
              alt="VEGAPUNK Egghead City Office Floor"
              draggable={false}
              className="vp-floor-img"
              style={{
                imageRendering: "pixelated",
                filter: cityState?.blackout
                  ? "brightness(0.16) saturate(0.25)"
                  : nightMode
                    ? "brightness(0.44) saturate(0.76) contrast(1.06)"
                    : lightsOn
                      ? "brightness(1) saturate(1)"
                      : "brightness(0.28) saturate(0.4)",
                transition: reducedMotion ? "none" : "filter 700ms ease",
              }}
            />

            {/* Night Mode Overlay (Desk Lamps, Lit Screens, Moon Window, Budget Clock) */}
            {nightMode && !cityState?.blackout && (
              <>
                <div
                  data-testid="night-mode-overlay"
                  style={{
                    position: "absolute",
                    inset: 0,
                    pointerEvents: "none",
                    background:
                      "radial-gradient(circle at 50% 45%, rgba(10, 18, 45, 0.22) 0%, rgba(2, 6, 20, 0.56) 100%)",
                  }}
                />
                <NightModeEffectsLayer
                  activeRooms={activeNightRooms}
                  reducedMotion={reducedMotion}
                />
                <div data-testid="night-window-moon" className="vp-night-hud">
                  <div className="vp-night-hud-icon">
                    <PixelMoonIcon />
                  </div>
                  <div style={{ fontSize: "10px", lineHeight: 1.25 }}>
                    <div
                      style={{
                        fontWeight: 800,
                        color: "#fde68a",
                        letterSpacing: "0.04em",
                        textShadow: "1px 1px 0 #020617",
                      }}
                    >
                      Night Shift {shiftLabel}
                    </div>
                    <div
                      style={{
                        fontSize: "9px",
                        color: "#a5b4fc",
                        textShadow: "1px 1px 0 #020617",
                      }}
                    >
                      Spent ${costUsd.toFixed(2)} · {cityState?.metrics.merged ?? 0} merged
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* Room Regions (hover label + glow/warn + click for room inspector; smart corner avoids sprites/drones) */}
            {(() => {
              const spriteBoxes = IDS.flatMap((id) => {
                const m = motions[id];
                if (!m) return [];
                return [{ x: m.pos.x - 5.8, y: m.pos.y - 20.5, w: 11.6, h: 20.5 }];
              });
              const bubbleBoxes = IDS.flatMap((id) => {
                const m = motions[id];
                const d = snapshot.agents[id];
                if (!m || !d || (!d.say && !d.emote && d.status !== "idle")) return [];
                return [{ x: m.pos.x - 9, y: m.pos.y - 27, w: 18, h: 8 }];
              });
              const droneBoxes = snapshot.drones.map((d) => ({
                x: d.pos.x - 4.4,
                y: d.pos.y - 2.0,
                w: 8.8,
                h: 4.0,
              }));

              return Object.entries(ROOM_REGIONS).map(([roomKey, r]) => {
                const isGlow = snapshot.glowRoom === roomKey;
                const isWarn = snapshot.warnRoom === roomKey;
                const corner = pickBestRoomCorner({
                  roomKey,
                  r,
                  spriteBoxes,
                  bubbleBoxes,
                  droneBoxes,
                });
                return (
                  <button
                    type="button"
                    key={roomKey}
                    onClick={() => setSel({ k: "room", room: roomKey })}
                    className={`vp-room-hover ${isGlow ? "is-glowing" : ""} ${
                      isWarn ? "is-warn" : ""
                    }`}
                    style={{
                      left: `${r.x}%`,
                      top: `${r.y}%`,
                      width: `${r.w}%`,
                      height: `${r.h}%`,
                      cursor: "pointer",
                    }}
                  >
                    <div className={`vp-room-label is-${corner}`} data-corner={corner}>
                      {ROOM_PNG[roomKey] ? (
                        <span style={{ display: "inline-flex", alignItems: "center" }}>
                          <img
                            src={ROOM_PNG[roomKey]}
                            alt={ROOM_LABELS[roomKey] ?? roomKey}
                            className="vp-room-plaque-img"
                          />
                          <span className="sr-only">{ROOM_LABELS[roomKey] ?? roomKey}</span>
                        </span>
                      ) : (
                        <span className="vp-room-label-text">
                          <span className="vp-room-pip" aria-hidden="true" />
                          <span>{ROOM_LABELS[roomKey] ?? roomKey}</span>
                        </span>
                      )}
                      {roomKey === "approval" && snapshot.gateStatus !== "idle" && (
                        <img
                          src={
                            snapshot.gateStatus === "pass"
                              ? UI_PNG.statusDone
                              : UI_PNG.statusStuck
                          }
                          alt={snapshot.gateStatus === "pass" ? "PASS" : "FAIL"}
                          className="vp-png-badge-sm"
                        />
                      )}
                    </div>
                  </button>
                );
              });
            })()}

            {/* Active Issue Drones grouped cleanly per room so long shifts never congest */}
            {(() => {
              const byRoom = new Map<string, typeof snapshot.drones>();
              for (const d of snapshot.drones) {
                const list = byRoom.get(d.room) ?? [];
                list.push(d);
                byRoom.set(d.room, list);
              }
              return Array.from(byRoom.entries()).map(([room, list]) => {
                const reg = ROOM_REGIONS[room] ?? { x: 10, y: 10, w: 20, h: 20 };
                const visibleList = list.length <= 3 ? list : list.slice(-2);
                const hiddenCount = list.length - visibleList.length;
                return (
                  <div
                    key={room}
                    data-testid={`room-drones-${room}`}
                    className="vp-room-drones"
                    style={{
                      left: `${reg.x + reg.w * 0.5}%`,
                      top: `${reg.y + reg.h * 0.64}%`,
                      maxWidth: `${Math.max(12, reg.w - 3)}%`,
                      transition: reducedMotion ? "none" : "left 500ms ease, top 500ms ease",
                    }}
                  >
                    {visibleList.map((d) => (
                      <div
                        key={d.issue}
                        data-testid={`issue-drone-${d.issue}`}
                        title={d.issue}
                        className="vp-drone"
                      >
                        <PixelGemIcon />
                        <span className="vp-drone-label">{d.issue}</span>
                      </div>
                    ))}
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        data-testid={`room-drones-more-${room}`}
                        className="vp-drone vp-drone--more"
                        title={`Inspect all ${list.length} issues in ${ROOM_LABELS[room] ?? room}`}
                        onClick={() => setSel({ k: "room", room })}
                      >
                        <PixelGemIcon />
                        <span className="vp-drone-label">
                          +{hiddenCount} MORE · {list.length} ISSUES
                        </span>
                      </button>
                    )}
                  </div>
                );
              });
            })()}

            {/* Animated Crew Characters */}
            {IDS.map((id) => {
              const m = motions[id];
              const sprite = SPRITES[id];
              const derived = snapshot.agents[id];
              if (!m || !sprite || !derived) return null;

              const strip = selectStrip({ id, motion: m, derived, nightMode });
              const stillSrc =
                m.pose === "side"
                  ? sprite.sideLarge
                  : m.pose === "back"
                    ? sprite.backLarge
                    : sprite.frontLarge;

              const bodyMotionClass = reducedMotion
                ? ""
                : m.moving
                  ? "agent-walk-step"
                  : derived.action === "celebrate"
                    ? ""
                    : "agent-breathe";

              const emote = m.moving ? null : derived.emote;
              const isCoffeeRest = !derived.say && derived.status === "idle" && emote !== "zzz";
              const bubbleText = derived.say || "";

              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`office-agent-${id}`}
                  data-pose={m.pose}
                  data-flip={m.flipRight ? "right" : "left"}
                  data-moving={m.moving ? "true" : "false"}
                  data-room={m.targetRoom}
                  onClick={() => setSel({ k: "agent", id })}
                  className="vp-agent-btn"
                  style={{
                    left: `${m.pos.x}%`,
                    top: `${m.pos.y}%`,
                    zIndex: Math.round(m.pos.y * 10),
                    transition: reducedMotion
                      ? "none"
                      : m.moving
                        ? `left ${m.durationMs}ms linear, top ${m.durationMs}ms linear`
                        : "none",
                  }}
                >
                  {(emote || bubbleText || isCoffeeRest) && (
                    <div
                      className="vp-overhead"
                      style={{
                        bottom: m.pos.y < 28 ? "90%" : "100%",
                        transform:
                          m.pos.x < 18
                            ? "translateX(-12%)"
                            : m.pos.x > 82
                              ? "translateX(-88%)"
                              : "translateX(-50%)",
                      }}
                    >
                      {emote && <CharacterEmote emote={emote} agent={id} />}
                      {(bubbleText || isCoffeeRest) && (
                        <div
                          className={`vp-bubble bubble-pop ${isCoffeeRest ? "is-coffee" : ""}`}
                          aria-label={isCoffeeRest ? "Coffee break" : undefined}
                          style={{ "--px-border": sprite.colour } as CSSProperties}
                        >
                          {isCoffeeRest ? (
                            <PixelCoffeeIcon />
                          ) : (
                            <>
                              <PixelChatPipIcon color={sprite.colour} />
                              <span className="vp-bubble-text">{bubbleText}</span>
                            </>
                          )}
                          <PixelBubbleTail borderColor={sprite.colour} fillColor="#0b1224" />
                        </div>
                      )}
                    </div>
                  )}

                  {derived.badge && (
                    <span
                      className={`vp-badge-alert ${
                        derived.badge === "amber" ? "is-amber" : "is-red"
                      }`}
                    >
                      <PixelExclaimIcon
                        color={derived.badge === "amber" ? "#020617" : "#ffffff"}
                        shadow={
                          derived.badge === "amber"
                            ? "rgba(255,255,255,0.35)"
                            : "rgba(5,8,17,0.75)"
                        }
                      />
                    </span>
                  )}

                  <div
                    aria-hidden="true"
                    className={`vp-ground-shadow ${
                      reducedMotion
                        ? ""
                        : m.moving
                          ? "agent-shadow-walk"
                          : "agent-shadow-rest"
                    }`}
                  />

                  <div
                    className={bodyMotionClass}
                    style={{ position: "relative", width: "100%", height: "100%" }}
                  >
                    {strip ? (
                      <SpriteStripPlayer
                        key={strip.src}
                        strip={strip}
                        alt={AGENTS[id].name}
                        reducedMotion={reducedMotion}
                      />
                    ) : (
                      <img
                        src={stillSrc}
                        alt={AGENTS[id].name}
                        draggable={false}
                        style={{
                          width: "100%",
                          height: "100%",
                          objectFit: "contain",
                          imageRendering: "pixelated",
                          transform: m.flipRight ? "scaleX(-1)" : undefined,
                        }}
                      />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Sidebar: Crew Roster & Live Activity */}
        <aside className="vp-right-col">
          <div className="vp-panel" style={{ flex: 1, minHeight: 0 }}>
            <h2 className="vp-panel-title">
              <span className="vp-panel-title-left vp-sheen-wrap">
                <img src={UI_PNG.panelTheCrew} alt="The Crew" className="vp-png-panel-hdr" />
                <span className="sr-only">Crew Roster</span>
              </span>
              <span className="vp-panel-title-left" style={{ gap: 6 }}>
                <img
                  src={UI_PNG.statusLive}
                  alt="LIVE"
                  className="vp-anim-beat"
                  style={{ height: 30, width: "auto", imageRendering: "auto" }}
                />
                <span className="vp-panel-title-meta">
                  {IDS.filter((id) => {
                    const s = snapshot.agents[id]?.status;
                    return s === "working" || s === "patrolling" || s === "approval";
                  }).length}
                  /{IDS.length}
                </span>
              </span>
            </h2>
            <div className="vp-roster-list">
              {IDS.map((id) => {
                const sprite = SPRITES[id];
                const derived = snapshot.agents[id];
                const m = motions[id];
                const roomKey = m?.targetRoom ?? derived.room;
                const roomLabel = ROOM_LABELS[roomKey] ?? roomKey;
                const dotColor = STATUS_DOT_COLOR[derived.status] ?? "#94a3b8";
                const isLiveAgent =
                  derived.status === "working" ||
                  derived.status === "patrolling" ||
                  derived.status === "approval";

                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`roster-agent-${id}`}
                    onClick={() => setSel({ k: "agent", id })}
                    className="vp-roster-card"
                    style={
                      {
                        "--px-border": sprite?.colour ?? "#334155",
                      } as CSSProperties
                    }
                  >
                    {sprite && (
                      <img
                        src={sprite.portraitLarge}
                        alt={AGENTS[id].name}
                        className="vp-roster-portrait"
                        style={
                          isLiveAgent ? { borderColor: sprite.colour } : undefined
                        }
                      />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            fontSize: 12,
                            fontWeight: 700,
                            color: "#f8fafc",
                          }}
                        >
                          <span
                            className={isLiveAgent ? "vp-led-pulse" : undefined}
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 0,
                              background: dotColor,
                              boxShadow: "1px 1px 0 #020617",
                              display: "inline-block",
                            }}
                          />
                          <span>{AGENTS[id].name}</span>
                        </span>
                        {ROLE_PNG[id] ? (
                          <img
                            src={ROLE_PNG[id]}
                            alt={AGENTS[id].role}
                            className="vp-png-role"
                          />
                        ) : (
                          <span style={{ fontSize: 10, color: "#94a3b8" }}>
                            {AGENTS[id].role}
                          </span>
                        )}
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: "#94a3b8",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {derived.status === "approval" ? (
                          <img
                            src={UI_PNG.statusApprovalRequired}
                            alt={derived.task}
                            style={{ height: 24, width: "auto", imageRendering: "auto", marginTop: 2 }}
                          />
                        ) : derived.status === "blocked" ? (
                          <img
                            src={UI_PNG.statusStuck}
                            alt={derived.task}
                            style={{ height: 24, width: "auto", imageRendering: "auto", marginTop: 2 }}
                          />
                        ) : derived.task === "Shift completed" ? (
                          <img
                            src={UI_PNG.statusShiftCompleted}
                            alt={derived.task}
                            style={{ height: 24, width: "auto", imageRendering: "auto", marginTop: 2 }}
                          />
                        ) : (
                          derived.task
                        )}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontSize: 10,
                          color: "#64748b",
                        }}
                      >
                        <span>{roomLabel}</span>
                        <span>{derived.activeIssue ?? ""}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="vp-panel" style={{ height: 190, flexShrink: 0 }}>
            <h2 className="vp-panel-title">
              <span className="vp-panel-title-left vp-sheen-wrap">
                <img
                  src={UI_PNG.panelLiveActivity}
                  alt="Live Activity"
                  className="vp-png-panel-hdr"
                />
                <span className="sr-only">Live Activity</span>
              </span>
              <span className="vp-panel-title-meta">
                {activeLog.length > 0 ? `#${activeLog[activeLog.length - 1]!.seq}` : "IDLE"}
              </span>
            </h2>
            <div className="vp-ticker-box">
              {activeLog.length === 0 ? (
                <div style={{ color: "#64748b" }}>Waiting for ledger events.</div>
              ) : (
                [...activeLog]
                  .slice(-12)
                  .reverse()
                  .map((ev) => {
                    const accent = ev.agent ? SPRITES[ev.agent]?.colour ?? "#38bdf8" : "#64748b";
                    return (
                      <div
                        key={`${ev.seq}-${ev.type}`}
                        className="vp-ticker-item"
                        style={{ "--px-border": accent } as CSSProperties}
                      >
                        <span style={{ color: "#64748b", fontSize: 10, flexShrink: 0 }}>
                          #{ev.seq}
                        </span>
                        <span style={{ minWidth: 0 }}>
                          <strong style={{ color: ev.agent ? accent : "#cbd5e1" }}>
                            {ev.agent ? AGENTS[ev.agent].name : "System"}
                          </strong>{" "}
                          <span>{ev.type}</span>
                          {ev.issue ? (
                            <span style={{ color: "#f472b6", fontWeight: 700 }}> {ev.issue}</span>
                          ) : null}
                        </span>
                      </div>
                    );
                  })
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* Character or Building Modal */}
      {sel && (
        <div className="vp-modal-backdrop" role="presentation">
          <button
            type="button"
            className="vp-modal-dismiss"
            aria-label="Close details modal"
            onClick={() => setSel(null)}
          />
          <div className="vp-modal-card">
            {sel.k === "agent" ? (
              (() => {
                const st = snapshot.agents[sel.id];
                const sp = SPRITES[sel.id];
                const agentEvents = activeLog.filter((e) => e.agent === sel.id);
                const agentAccent = sp?.colour ?? "#38bdf8";
                return (
                  <>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: 12,
                        paddingBottom: 10,
                        marginBottom: 10,
                        borderBottom: "2px solid #172136",
                      }}
                    >
                      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flex: 1, minWidth: 0 }}>
                        {sp && (
                          <img
                            src={sp.portraitLarge}
                            alt={AGENTS[sel.id].name}
                            style={{
                              width: 84,
                              height: 84,
                              flexShrink: 0,
                              borderRadius: 0,
                              border: `2px solid ${agentAccent}`,
                              background: "#040915",
                              objectFit: "cover",
                              objectPosition: "center 15%",
                              imageRendering: "auto",
                              boxShadow: "3px 3px 0 #020617",
                            }}
                          />
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span
                              className="vp-hud-pip"
                              style={{ "--px-border": agentAccent, width: 8, height: 8 } as CSSProperties}
                            />
                            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: "#f8fafc" }}>
                              {AGENTS[sel.id].name}
                            </h3>
                            {ROLE_PNG[sel.id] ? (
                              <img
                                src={ROLE_PNG[sel.id]}
                                alt={AGENTS[sel.id].role}
                                className="vp-png-role-sm"
                              />
                            ) : (
                              <span className="vp-room-tag">{AGENTS[sel.id].role}</span>
                            )}
                          </div>
                          <div className="vp-modal-stat-grid">
                            <div className="vp-spec-cell">
                              <div className="vp-spec-label">STATUS</div>
                              <div
                                className="vp-spec-val"
                                style={{
                                  color: STATUS_DOT_COLOR[st.status] ?? "#f8fafc",
                                  textTransform: "uppercase",
                                }}
                              >
                                {st.status}
                              </div>
                            </div>
                            <div className="vp-spec-cell">
                              <div className="vp-spec-label">FACILITY</div>
                              <div className="vp-spec-val">{ROOM_LABELS[st.room] ?? st.room}</div>
                            </div>
                            <div className="vp-spec-cell">
                              <div className="vp-spec-label">ISSUE</div>
                              <div
                                className="vp-spec-val"
                                style={{ color: st.activeIssue ? "#f472b6" : "#64748b" }}
                              >
                                {st.activeIssue ?? "NONE"}
                              </div>
                            </div>
                          </div>
                          <div className="vp-issue-log" style={{ marginTop: 6, "--px-accent": agentAccent } as CSSProperties}>
                            <span style={{ color: "#64748b", marginRight: 5 }}>TASK:</span>
                            <span>{st.task}</span>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="Close inspector"
                        className="vp-png-close-btn"
                        onClick={() => setSel(null)}
                      >
                        <img src={UI_PNG.btnCloseX} alt="" className="vp-png-close-img" />
                        <span className="sr-only">Close inspector</span>
                      </button>
                    </div>

                    {sp && (
                      <div className="vp-modal-pose-bay">
                        {(["frontLarge", "sideLarge", "backLarge"] as const).map((poseKey) => (
                          <div key={poseKey} className="vp-modal-pose-cell">
                            <img
                              src={sp[poseKey]}
                              alt={poseKey}
                              style={{
                                width: 56,
                                height: 56,
                                imageRendering: "pixelated",
                                display: "block",
                              }}
                            />
                            <span>{poseKey.replace("Large", "")}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 6,
                      }}
                    >
                      <h4 className="vp-panel-title" style={{ margin: 0 }}>
                        Recent Ledger Events
                      </h4>
                      <span className="vp-room-tag">{agentEvents.length} TOTAL</span>
                    </div>
                    <div className="vp-modal-events">
                      {agentEvents.length === 0 ? (
                        <div style={{ color: "#64748b", fontSize: 11, padding: 4 }}>
                          No recorded events for this agent yet.
                        </div>
                      ) : (
                        agentEvents
                          .slice(-10)
                          .reverse()
                          .map((ev) => (
                            <div
                              key={`${ev.seq}-${ev.type}`}
                              className="vp-modal-event-row"
                              style={{ "--px-border": agentAccent } as CSSProperties}
                            >
                              <span className="vp-ledger-seq">#{ev.seq}</span>
                              <span className="vp-ledger-time" title={ev.ts}>
                                {ev.ts.slice(11, 19) || ev.ts}
                              </span>
                              <span className="vp-ledger-type">{ev.type}</span>
                              {ev.issue ? <span className="vp-ledger-issue">{ev.issue}</span> : null}
                            </div>
                          ))
                      )}
                    </div>
                  </>
                );
              })()
            ) : (
              (() => {
                const buildingId: BuildingId =
                  ROOM_TO_BUILDING[sel.room] ?? "shaka_dome";
                const info = BUILDINGS[buildingId];
                const insideNow = IDS.filter(
                  (id) => motions[id]?.currentRoom === sel.room && !motions[id]?.moving
                ).map((id) => AGENTS[id].name);
                const dronesHere = snapshot.drones
                  .filter((d) => d.room === sel.room)
                  .map((d) => d.issue);
                return (
                  <>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        paddingBottom: 8,
                        marginBottom: 10,
                        borderBottom: "2px solid #172136",
                      }}
                    >
                      {ROOM_PNG[sel.room] ? (
                        <img
                          src={ROOM_PNG[sel.room]}
                          alt={info.name}
                          className="vp-room-plaque-img vp-anim-pop"
                          style={{ height: 48, maxWidth: "none" }}
                        />
                      ) : (
                        <h3 style={{ margin: 0, fontSize: 16, color: "var(--ui-accent)" }}>
                          {info.name}
                        </h3>
                      )}
                      <button
                        type="button"
                        aria-label="Close inspector"
                        className="vp-png-close-btn"
                        onClick={() => setSel(null)}
                      >
                        <img src={UI_PNG.btnCloseX} alt="" className="vp-png-close-img" />
                        <span className="sr-only">Close inspector</span>
                      </button>
                    </div>
                    <div className="vp-gate-reason" style={{ marginBottom: 10 }}>
                      {info.purpose}
                    </div>
                    <div className="vp-modal-stat-grid">
                      <div className="vp-spec-cell">
                        <div className="vp-spec-label">ASSIGNED CREW</div>
                        <div className="vp-spec-val" style={{ whiteSpace: "normal" }}>
                          {IDS.filter((i) => AGENTS[i].home === buildingId)
                            .map((i) => AGENTS[i].name)
                            .join(", ") || "—"}
                        </div>
                      </div>
                      <div className="vp-spec-cell">
                        <div className="vp-spec-label">INSIDE NOW</div>
                        <div className="vp-spec-val" style={{ whiteSpace: "normal", color: "#34d399" }}>
                          {insideNow.join(", ") || "Empty"}
                        </div>
                      </div>
                      <div className="vp-spec-cell">
                        <div className="vp-spec-label">
                          ISSUE DRONES ({dronesHere.length})
                        </div>
                        <div className="vp-spec-val" style={{ whiteSpace: "normal", color: "#f472b6" }}>
                          {dronesHere.length === 0 ? (
                            "None"
                          ) : (
                            <div className="vp-room-modal-drones">
                              {dronesHere.map((issueKey) => (
                                <span key={issueKey} className="vp-room-modal-drone-pill">
                                  <PixelGemIcon />
                                  <span>{issueKey}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                );
              })()
            )}
          </div>
        </div>
      )}
    </div>
  );
}
