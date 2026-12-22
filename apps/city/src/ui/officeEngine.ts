import {
  EDGES,
  NODES,
  ROOM_DOORS,
  ROOM_NODE,
  ROOM_REGIONS,
  ROOM_SEATS,
} from "../officeAssets.js";
import { AGENTS } from "./city-theme.js";
import type { AgentId, BuildingId, Hooks, LedgerEvent } from "./city-types.js";
import { planEvent } from "./ledger.js";

export type Pose = "front" | "side" | "back";
export type EmoteKind = "plan" | "think" | "sweat" | "zzz";

export interface Point {
  x: number;
  y: number;
}

export interface Leg {
  to: Point;
  durationMs: number;
  pose: Pose;
  flipRight: boolean;
  roomAfterLeg?: string;
}

export interface AgentMotion {
  currentRoom: string;
  targetRoom: string;
  pos: Point;
  queue: Leg[];
  moving: boolean;
  pose: Pose;
  flipRight: boolean;
  durationMs: number;
}

export type DerivedAction = "work" | "read" | "think" | "plan" | "celebrate" | "stressed" | "idle";

export interface DerivedAgentSnapshot {
  id: AgentId;
  building: BuildingId;
  room: string;
  routeRooms: string[];
  routeKey: string;
  status: "idle" | "working" | "completed" | "blocked" | "approval" | "patrolling";
  action: DerivedAction;
  task: string;
  say: string;
  activeIssue: string | null;
  badge: "amber" | "red" | null;
  emote: EmoteKind | null;
  lastEventSeq: number;
  lastEventTs: string | null;
}

export interface DerivedDroneSnapshot {
  issue: string;
  building: BuildingId;
  room: string;
  pos: Point;
}

export const BUILDING_TO_ROOM: Record<BuildingId, string> = {
  shaka_dome: "command",
  edison_workshop: "workspace",
  punk_records: "server",
  pythagoras_lab: "meeting",
  sonarqube_harbor: "briefing",
  mainland_gate: "approval",
  york_vault: "pantry",
  atlas_dock: "lounge",
};

export const ROOM_TO_BUILDING: Record<string, BuildingId> = {
  command: "shaka_dome",
  workspace: "edison_workshop",
  server: "punk_records",
  meeting: "pythagoras_lab",
  briefing: "sonarqube_harbor",
  approval: "mainland_gate",
  pantry: "york_vault",
  lounge: "atlas_dock",
};

export const ROOM_LABELS: Record<string, string> = {
  briefing: "SonarQube Harbor",
  meeting: "Pythagoras Lab",
  approval: "Mainland Gate",
  workspace: "Edison Workshop",
  command: "Shaka Dome",
  server: "Punk Records",
  pantry: "York Vault",
  lounge: "Atlas Dock",
};

/** Home room for each satellite per Team Brief v3 / city-theme. */
export const CITY_AGENT_HOME_ROOM: Record<AgentId, string> = {
  shaka: "command",
  edison: "workspace",
  pythagoras: "meeting",
  york: "pantry",
  lilith: "meeting",
  atlas: "lounge",
};

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function buildGraph(): {
  points: Map<string, Point>;
  adj: Map<string, string[]>;
} {
  const points = new Map<string, Point>();
  const adj = new Map<string, string[]>();

  for (const doorList of Object.values(ROOM_DOORS)) {
    for (const d of doorList) {
      points.set(d.id, { x: d.x, y: d.y });
      if (!adj.has(d.id)) adj.set(d.id, []);
    }
  }
  for (const n of Object.values(NODES)) {
    points.set(n.id, { x: n.x, y: n.y });
    if (!adj.has(n.id)) adj.set(n.id, []);
  }
  for (const [a, b] of EDGES) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  return { points, adj };
}

export function findShortestNodePath(
  adj: Map<string, string[]>,
  startId: string,
  goalId: string
): string[] {
  if (startId === goalId) return [startId];
  const visited = new Set<string>([startId]);
  const parent = new Map<string, string>();
  const queue: string[] = [startId];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nxt of adj.get(cur) ?? []) {
      if (visited.has(nxt)) continue;
      visited.add(nxt);
      parent.set(nxt, cur);
      if (nxt === goalId) {
        const path: string[] = [goalId];
        let step: string | undefined = goalId;
        while (step && step !== startId) {
          step = parent.get(step);
          if (step) path.push(step);
        }
        return path.reverse();
      }
      queue.push(nxt);
    }
  }
  return [startId, goalId];
}

export function legFromTo(
  from: Point,
  to: Point,
  speedScale = 1,
  roomAfterLeg?: string
): Leg {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  // Calm, legible 16-bit RPG walk speed (~22% map/sec at 1x)
  const rawDuration = clamp(Math.round(dist * 45), 260, 1750);
  const durationMs = Math.max(95, Math.round(rawDuration / Math.max(0.25, speedScale)));

  let pose: Pose = "front";
  let flipRight = false;
  if (Math.abs(dx) >= Math.abs(dy) * 0.85) {
    pose = "side";
    flipRight = dx > 0;
  } else if (dy < 0) {
    pose = "back";
  } else {
    pose = "front";
  }

  return { to, durationMs, pose, flipRight, roomAfterLeg };
}

export function findNearestGraphNode(
  graph: { points: Map<string, Point> },
  pt: Point,
  maxDist = Infinity
): string | null {
  let bestId: string | null = null;
  let bestDist = maxDist;
  for (const [id, nodePt] of graph.points.entries()) {
    const d = Math.hypot(nodePt.x - pt.x, nodePt.y - pt.y);
    if (d < bestDist) {
      bestDist = d;
      bestId = id;
    }
  }
  return bestId;
}

/** Ensures no two agents ever share the same seat or stand coordinates. */
export function computeUniqueSeatsForAgents(
  targetRooms: Record<AgentId, string>,
  agentIds: readonly AgentId[]
): Record<AgentId, Point> {
  const assigned = {} as Record<AgentId, Point>;
  const usedSeatIds = new Set<string>();
  const visitorSlotCursor = new Map<string, number>();

  for (const id of agentIds) {
    const room = targetRooms[id] ?? CITY_AGENT_HOME_ROOM[id];
    const roomSeats = ROOM_SEATS[room] ?? [];
    const available = roomSeats.find((s) => !usedSeatIds.has(s.id));
    if (available) {
      usedSeatIds.add(available.id);
      assigned[id] = { x: available.x, y: available.y };
      continue;
    }

    const reg = ROOM_REGIONS[room] ?? { x: 10, y: 10, w: 20, h: 20 };
    const slot = visitorSlotCursor.get(room) ?? 0;
    visitorSlotCursor.set(room, slot + 1);
    const cols = 3;
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    const x = Math.round((reg.x + reg.w * (0.2 + col * 0.3)) * 10) / 10;
    const rawY = reg.y + reg.h * (0.64 + (row % 2) * 0.28);
    const y = Math.round(Math.max(24.5, Math.min(97.5, rawY)) * 10) / 10;
    assigned[id] = { x, y };
  }

  return assigned;
}

/** Builds a multi-stop corridor/door leg list across one or more rooms without cutting across walls. */
export function buildMultiStopLegs(params: {
  graph: { points: Map<string, Point>; adj: Map<string, string[]> };
  startPos: Point;
  startRoom: string;
  startNodeId?: string | null;
  stopRooms: string[];
  finalSeat: Point;
  speedScale: number;
  allTargetRooms: Record<AgentId, string>;
  agentId: AgentId;
  agentIds: readonly AgentId[];
}): Leg[] {
  const {
    graph,
    startPos,
    startRoom,
    startNodeId,
    stopRooms,
    finalSeat,
    speedScale,
    allTargetRooms,
    agentId,
    agentIds,
  } = params;

  const stops = stopRooms.length > 0 ? stopRooms : [startRoom];
  const legs: Leg[] = [];
  let cursorPt = startPos;
  let roomCursor = startRoom;
  let entryNodeId: string | null = startNodeId ?? null;

  for (let i = 0; i < stops.length; i += 1) {
    const destRoom = stops[i]!;
    const isLast = i === stops.length - 1;
    if (entryNodeId || roomCursor !== destRoom) {
      const fromNodeId = entryNodeId ?? ROOM_NODE[roomCursor];
      const toDoorId = ROOM_NODE[destRoom];
      entryNodeId = null;
      if (fromNodeId && toDoorId) {
        const nodeIds = findShortestNodePath(graph.adj, fromNodeId, toDoorId);
        for (const nid of nodeIds) {
          const wp = graph.points.get(nid);
          if (!wp || Math.hypot(wp.x - cursorPt.x, wp.y - cursorPt.y) < 0.2) continue;
          legs.push(legFromTo(cursorPt, wp, speedScale));
          cursorPt = wp;
        }
      }
    }

    const destPoint = isLast
      ? finalSeat
      : computeUniqueSeatsForAgents({ ...allTargetRooms, [agentId]: destRoom }, agentIds)[
          agentId
        ];
    if (Math.hypot(destPoint.x - cursorPt.x, destPoint.y - cursorPt.y) >= 0.2) {
      legs.push(legFromTo(cursorPt, destPoint, speedScale, destRoom));
      cursorPt = destPoint;
    } else if (legs.length > 0) {
      legs[legs.length - 1]!.roomAfterLeg = destRoom;
    }
    roomCursor = destRoom;
  }

  return legs;
}

export function deriveCitySnapshot(params: {
  events: readonly LedgerEvent[];
  hooks: Hooks;
  nightMode: boolean;
}): {
  agents: Record<AgentId, DerivedAgentSnapshot>;
  drones: DerivedDroneSnapshot[];
  lightsOn: boolean;
  glowRoom: string | null;
  warnRoom: string | null;
  gateStatus: "idle" | "pass" | "fail";
} {
  const { events, hooks, nightMode } = params;
  const ids = Object.keys(AGENTS) as AgentId[];
  const agents = {} as Record<AgentId, DerivedAgentSnapshot>;

  for (const id of ids) {
    const b = hooks.buildingForAgent(id);
    const room = BUILDING_TO_ROOM[b] ?? CITY_AGENT_HOME_ROOM[id];
    agents[id] = {
      id,
      building: b,
      room,
      routeRooms: [room],
      routeKey: `init:${id}:${room}`,
      status: "idle",
      action: "idle",
      task: "Standing by",
      say: "",
      activeIssue: null,
      badge: null,
      emote: nightMode ? "zzz" : null,
      lastEventSeq: 0,
      lastEventTs: null,
    };
  }

  const droneMap = new Map<string, { issue: string; building: BuildingId }>();
  let lightsOn = false;
  let glowRoom: string | null = null;
  let warnRoom: string | null = null;
  let gateStatus: "idle" | "pass" | "fail" = "idle";

  for (let i = 0; i < events.length; i += 1) {
    const e = events[i]!;
    const plan = planEvent(e, hooks);

    if (e.type === "shift_started" || e.type === "shift_resumed") {
      lightsOn = true;
    } else if (e.type === "shift_ended") {
      lightsOn = false;
    } else if (events.length > 0 && !lightsOn && e.type !== "report_written") {
      lightsOn = true;
    }

    if (plan.glow) {
      glowRoom = BUILDING_TO_ROOM[plan.glow] ?? null;
      warnRoom = plan.warn ? glowRoom : null;
    }
    if (plan.gate) {
      gateStatus = plan.gate;
    }

    if (plan.drone) {
      if (plan.drone.retire && i < events.length - 1) {
        droneMap.delete(plan.drone.issue);
      } else {
        droneMap.set(plan.drone.issue, {
          issue: plan.drone.issue,
          building: plan.drone.to,
        });
      }
    }

    const pl = e.payload ?? {};
    for (const mv of plan.moves) {
      const stopBuildings = mv.stops.length > 0 ? mv.stops : [hooks.buildingForAgent(mv.agent)];
      const routeRooms = stopBuildings.map(
        (b) => BUILDING_TO_ROOM[b] ?? CITY_AGENT_HOME_ROOM[mv.agent]
      );
      const destBuilding = stopBuildings[stopBuildings.length - 1]!;
      const destRoom = routeRooms[routeRooms.length - 1]!;
      const prev = agents[mv.agent];
      if (!prev) continue;

      let action: DerivedAction = "work";
      let status: DerivedAgentSnapshot["status"] = "working";
      let badge: "amber" | "red" | null = null;
      let emote: EmoteKind | null = null;

      if (e.type === "batch_selected" || e.type === "issue_claimed") {
        action = "think";
        emote = "plan";
      } else if (e.type === "queued_for_human") {
        action = "think";
        status = "approval";
        badge = "amber";
        emote = "think";
      } else if (
        e.type === "issue_rejected" ||
        e.type === "rollback" ||
        e.type === "crash_detected" ||
        e.type === "chaos_injected" ||
        e.type === "step_retried_after_crash"
      ) {
        action = "stressed";
        status = "blocked";
        badge = "red";
        emote = "sweat";
      } else if (e.type === "pr_merged") {
        action = "celebrate";
        status = "completed";
      } else if (e.type === "fix_produced") {
        if (mv.agent === "edison") {
          action = "celebrate";
          status = "completed";
        } else {
          action = "read";
          status = "working";
        }
      } else if (e.type === "gate_result") {
        if (pl.passed === false) {
          action = "stressed";
          status = "blocked";
          badge = "red";
          emote = "sweat";
        } else {
          action = mv.agent === "lilith" ? "read" : "celebrate";
        }
      } else if (e.type === "patrol_tick") {
        action = "read";
        status = "patrolling";
      } else if (e.type === "step_started" && e.step && /check|sonar|gate/.test(e.step)) {
        action = "read";
      } else if (e.type === "step_started" && e.step && /claim|decide/.test(e.step)) {
        action = "think";
        emote = "plan";
      }

      agents[mv.agent] = {
        ...prev,
        building: destBuilding,
        room: destRoom,
        routeRooms,
        routeKey: `${e.seq}:${mv.agent}:${routeRooms.join(">")}`,
        status,
        action,
        task: mv.task,
        say: mv.task,
        activeIssue: e.issue ?? prev.activeIssue,
        badge,
        emote,
        lastEventSeq: e.seq,
        lastEventTs: e.ts,
      };
    }

    if (e.type === "shift_ended") {
      for (const id of ids) {
        const homeB = hooks.buildingForAgent(id);
        const homeR = BUILDING_TO_ROOM[homeB] ?? CITY_AGENT_HOME_ROOM[id];
        agents[id] = {
          ...agents[id],
          building: homeB,
          room: homeR,
          routeRooms: [homeR],
          routeKey: `${e.seq}:${id}:end`,
          status: "idle",
          action: "idle",
          task: "Shift completed",
          say: "",
          badge: null,
          emote: nightMode ? "zzz" : null,
        };
      }
    }
  }

  // Agents not involved in recent 6 events settle calmly back to their assigned home room
  const latestEvent = events[events.length - 1];
  const latestAgents = new Set<AgentId>();
  if (latestEvent) {
    const lp = planEvent(latestEvent, hooks);
    for (const m of lp.moves) latestAgents.add(m.agent);
    if (latestEvent.agent) latestAgents.add(latestEvent.agent);
  }

  for (const id of ids) {
    const st = agents[id];
    if (
      !latestAgents.has(id) &&
      events.length > 0 &&
      st.status !== "idle" &&
      latestEvent &&
      latestEvent.seq - st.lastEventSeq > 6
    ) {
      const homeB = hooks.buildingForAgent(id);
      const homeR = BUILDING_TO_ROOM[homeB] ?? CITY_AGENT_HOME_ROOM[id];
      agents[id] = {
        ...st,
        building: homeB,
        room: homeR,
        routeRooms: [homeR],
        routeKey: `${st.lastEventSeq}:${id}:idle`,
        status: "idle",
        action: "idle",
        say: "",
        badge: null,
        emote: nightMode ? "zzz" : null,
      };
    }
  }

  const drones: DerivedDroneSnapshot[] = [];
  const groupedByRoom = new Map<string, Array<{ issue: string; building: BuildingId; room: string }>>();
  for (const d of droneMap.values()) {
    const room = BUILDING_TO_ROOM[d.building] ?? "briefing";
    const list = groupedByRoom.get(room) ?? [];
    list.push({ issue: d.issue, building: d.building, room });
    groupedByRoom.set(room, list);
  }
  for (const [room, list] of groupedByRoom.entries()) {
    const reg = ROOM_REGIONS[room] ?? { x: 10, y: 10, w: 20, h: 20 };
    const total = list.length;
    const visibleCount = total <= 3 ? total : 3;
    for (let idx = 0; idx < total; idx += 1) {
      const d = list[idx]!;
      const slot = Math.min(idx, visibleCount - 1);
      const yRatio =
        visibleCount === 1
          ? 0.62
          : visibleCount === 2
            ? 0.54 + slot * 0.19
            : 0.45 + slot * 0.17;
      drones.push({
        issue: d.issue,
        building: d.building,
        room,
        pos: {
          x: reg.x + reg.w * 0.5,
          y: reg.y + reg.h * yRatio,
        },
      });
    }
  }

  return { agents, drones, lightsOn, glowRoom, warnRoom, gateStatus };
}
