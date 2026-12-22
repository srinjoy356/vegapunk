import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent } from "@vegapunk/contract";
import type { LedgerEvent } from "./city-types.js";
import { defaultHooks } from "./ledger.js";
import { NODES, ROOM_NODE, ROOM_SEATS } from "../officeAssets.js";
import {
  buildGraph,
  buildMultiStopLegs,
  computeUniqueSeatsForAgents,
  deriveCitySnapshot,
  findNearestGraphNode,
} from "./officeEngine.js";

describe("city: Team Brief v3 agent movement & event projection", () => {
  it("routes Shaka, Edison, Pythagoras, Lilith, York, and Atlas to their exact assigned rooms & multi-stop paths", () => {
    const events: LedgerEvent[] = [
      { seq: 1, ts: "2026-12-19T22:00:00Z", type: "shift_started" },
      { seq: 2, ts: "2026-12-19T22:00:01Z", type: "batch_selected", agent: "shaka", payload: { total: 5 } },
      { seq: 3, ts: "2026-12-19T22:00:02Z", type: "issue_claimed", agent: "shaka", issue: "VP-1" },
      { seq: 4, ts: "2026-12-19T22:00:03Z", type: "fix_started", agent: "edison", issue: "VP-1" },
      { seq: 5, ts: "2026-12-19T22:00:04Z", type: "budget_update", agent: "york", issue: "VP-1", payload: { spent: 0.12, cap: 25 } },
      { seq: 6, ts: "2026-12-19T22:00:05Z", type: "fix_produced", agent: "edison", issue: "VP-1" },
      { seq: 7, ts: "2026-12-19T22:00:06Z", type: "gate_result", agent: "pythagoras", issue: "VP-1", payload: { gateId: "tests_green", passed: false } },
      { seq: 8, ts: "2026-12-19T22:00:07Z", type: "gate_result", agent: "lilith", issue: "VP-1", payload: { gateId: "adversarial_check", passed: true, tier: 2 } },
      { seq: 9, ts: "2026-12-19T22:00:08Z", type: "issue_rejected", agent: "pythagoras", issue: "VP-1" },
      { seq: 10, ts: "2026-12-19T22:00:09Z", type: "patrol_tick", agent: "atlas" },
    ];

    // Step 2: Shaka triages at SonarQube Harbor (briefing)
    let snap = deriveCitySnapshot({ events: events.slice(0, 2), hooks: defaultHooks, nightMode: false });
    expect(snap.agents.shaka.room).toBe("briefing");
    expect(snap.agents.shaka.emote).toBe("plan");

    // Step 3: Shaka returns to Shaka Dome (command)
    snap = deriveCitySnapshot({ events: events.slice(0, 3), hooks: defaultHooks, nightMode: false });
    expect(snap.agents.shaka.room).toBe("command");

    // Step 6: Edison celebrates fix at Edison Workshop; Pythagoras reads/verifies at Pythagoras Lab
    snap = deriveCitySnapshot({ events: events.slice(0, 6), hooks: defaultHooks, nightMode: false });
    expect(snap.agents.edison.room).toBe("workspace");
    expect(snap.agents.edison.action).toBe("celebrate");
    expect(snap.agents.pythagoras.room).toBe("meeting");
    expect(snap.agents.pythagoras.action).toBe("read");
    expect(snap.agents.york.room).toBe("pantry");
    expect(snap.agents.york.say).toBe("Budget $0.12 / $25");

    // Step 7: Pythagoras reacts stressed + sweat + red badge on failed gate_result
    snap = deriveCitySnapshot({ events: events.slice(0, 7), hooks: defaultHooks, nightMode: false });
    expect(snap.agents.pythagoras.room).toBe("meeting");
    expect(snap.agents.pythagoras.action).toBe("stressed");
    expect(snap.agents.pythagoras.emote).toBe("sweat");
    expect(snap.agents.pythagoras.badge).toBe("red");

    // Step 8: Lilith runs red-team scan in Pythagoras Lab
    snap = deriveCitySnapshot({ events: events.slice(0, 8), hooks: defaultHooks, nightMode: false });
    expect(snap.agents.lilith.room).toBe("meeting");
    expect(snap.agents.lilith.action).toBe("read");

    // Step 9: issue_rejected moves Pythagoras (not Shaka) via Mainland Gate -> Pythagoras Lab
    snap = deriveCitySnapshot({ events: events.slice(0, 9), hooks: defaultHooks, nightMode: false });
    expect(snap.agents.pythagoras.routeRooms).toEqual(["approval", "meeting"]);
    expect(snap.agents.pythagoras.action).toBe("stressed");
    expect(snap.agents.shaka.room).toBe("command");

    // Step 10: Atlas multi-stop patrol route visits Mainland Gate -> Atlas Dock
    snap = deriveCitySnapshot({ events, hooks: defaultHooks, nightMode: false });
    expect(snap.agents.atlas.routeRooms).toEqual(["approval", "lounge"]);
    expect(snap.agents.atlas.status).toBe("patrolling");

    const graph = buildGraph();
    const targetRooms = {
      shaka: snap.agents.shaka.room,
      edison: snap.agents.edison.room,
      pythagoras: snap.agents.pythagoras.room,
      york: snap.agents.york.room,
      lilith: snap.agents.lilith.room,
      atlas: snap.agents.atlas.room,
    };
    const seats = computeUniqueSeatsForAgents(targetRooms, ["shaka", "edison", "pythagoras", "york", "lilith", "atlas"]);
    const atlasLegs = buildMultiStopLegs({
      graph,
      startPos: seats.atlas,
      startRoom: "lounge",
      stopRooms: snap.agents.atlas.routeRooms,
      finalSeat: seats.atlas,
      speedScale: 1,
      allTargetRooms: targetRooms,
      agentId: "atlas",
      agentIds: ["shaka", "edison", "pythagoras", "york", "lilith", "atlas"],
    });
    expect(atlasLegs.some((l) => l.roomAfterLeg === "approval")).toBe(true);
    expect(atlasLegs[atlasLegs.length - 1]?.roomAfterLeg).toBe("lounge");
  });

  it("assigns strictly unique non-overlapping seats across all agents during dev-ledger replay", () => {
    const raw = readFileSync(resolve(process.cwd(), "fixtures/dev-ledger.jsonl"), "utf8");
    const contractEvents = raw
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => parseLedgerEvent(JSON.parse(l)));

    const uiEvents: LedgerEvent[] = contractEvents.map((ev) => ({
      seq: ev.seq,
      ts: ev.ts,
      type: ev.type,
      agent: ev.agent === "system" ? undefined : ev.agent,
      issue: ev.issueKey,
      step: typeof ev.data?.stepId === "string" ? ev.data.stepId : undefined,
      payload: ev.data as Record<string, unknown> | undefined,
    }));

    const snap = deriveCitySnapshot({
      events: uiEvents.slice(0, 120),
      hooks: defaultHooks,
      nightMode: false,
    });

    const rooms = {
      shaka: snap.agents.shaka.room,
      edison: snap.agents.edison.room,
      pythagoras: snap.agents.pythagoras.room,
      york: snap.agents.york.room,
      lilith: snap.agents.lilith.room,
      atlas: snap.agents.atlas.room,
    };
    const seats = computeUniqueSeatsForAgents(rooms, ["shaka", "edison", "pythagoras", "york", "lilith", "atlas"]);
    const coords = Object.values(seats).map((p) => `${p.x},${p.y}`);
    expect(new Set(coords).size).toBe(6);
  });

  it("enforces door-and-corridor invariants without diagonal wall jumps (including mid-walk retargets)", () => {
    const graph = buildGraph();
    const samePt = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y) < 0.25;
    const allAgents = ["shaka", "edison", "pythagoras", "york", "lilith", "atlas"] as const;
    const baseRooms = {
      shaka: "command",
      edison: "server",
      pythagoras: "workspace",
      york: "server",
      lilith: "workspace",
      atlas: "server",
    };

    // 1. Command -> Lounge exits via door_command_1 and follows Shaka Dome hallway to main spine
    const cmdSeat = ROOM_SEATS.command![0]!;
    const loungeSeat = ROOM_SEATS.lounge![0]!;
    const cmdToLounge = buildMultiStopLegs({
      graph,
      startPos: { x: cmdSeat.x, y: cmdSeat.y },
      startRoom: "command",
      stopRooms: ["lounge"],
      finalSeat: { x: loungeSeat.x, y: loungeSeat.y },
      speedScale: 1,
      allTargetRooms: { ...baseRooms, shaka: "lounge" },
      agentId: "shaka",
      agentIds: [...allAgents],
    });

    const cmdDoorPt = graph.points.get(ROOM_NODE.command!)!;
    const loungeDoorPt = graph.points.get(ROOM_NODE.lounge!)!;
    expect(samePt(cmdToLounge[0]!.to, cmdDoorPt)).toBe(true);
    expect(cmdToLounge.some((l) => samePt(l.to, NODES.c_cmd_entry!))).toBe(true);
    expect(cmdToLounge.some((l) => samePt(l.to, NODES.c_mid_c!))).toBe(true);
    expect(cmdToLounge.some((l) => samePt(l.to, NODES.c_bot_c!))).toBe(true);
    expect(cmdToLounge.some((l) => samePt(l.to, NODES.c_lounge_top!))).toBe(true);
    expect(samePt(cmdToLounge[cmdToLounge.length - 2]!.to, loungeDoorPt)).toBe(true);
    expect(samePt(cmdToLounge[cmdToLounge.length - 1]!.to, loungeSeat)).toBe(true);

    // 2. Briefing -> Server traverses upper corridor + central spine + Shaka corridor + bridge down
    const briefSeat = ROOM_SEATS.briefing![0]!;
    const serverSeat = ROOM_SEATS.server![0]!;
    const briefToServer = buildMultiStopLegs({
      graph,
      startPos: { x: briefSeat.x, y: briefSeat.y },
      startRoom: "briefing",
      stopRooms: ["server"],
      finalSeat: { x: serverSeat.x, y: serverSeat.y },
      speedScale: 1,
      allTargetRooms: { ...baseRooms, pythagoras: "server" },
      agentId: "pythagoras",
      agentIds: [...allAgents],
    });
    expect(samePt(briefToServer[0]!.to, graph.points.get(ROOM_NODE.briefing!)!)).toBe(true);
    expect(briefToServer.some((l) => samePt(l.to, NODES.c_top_c!))).toBe(true);
    expect(briefToServer.some((l) => samePt(l.to, NODES.c_mid_c!))).toBe(true);
    expect(briefToServer.some((l) => samePt(l.to, NODES.c_cmd_south!))).toBe(true);
    expect(samePt(briefToServer[briefToServer.length - 2]!.to, graph.points.get(ROOM_NODE.server!)!)).toBe(true);

    // 3. Mid-walk retarget near c_mid_c continues along corridor instead of jumping back to briefing door
    const midPt = NODES.c_mid_c!;
    const midPos = { x: midPt.x + 0.3, y: midPt.y - 0.2 };
    const nearest = findNearestGraphNode(graph, midPos, 2.0);
    expect(nearest).toBe("c_mid_c");

    const retargeted = buildMultiStopLegs({
      graph,
      startPos: midPos,
      startRoom: "briefing",
      startNodeId: nearest,
      stopRooms: ["lounge"],
      finalSeat: { x: loungeSeat.x, y: loungeSeat.y },
      speedScale: 1,
      allTargetRooms: { ...baseRooms, shaka: "lounge" },
      agentId: "shaka",
      agentIds: [...allAgents],
    });
    expect(retargeted.some((l) => samePt(l.to, graph.points.get(ROOM_NODE.briefing!)!))).toBe(false);
    expect(retargeted.some((l) => samePt(l.to, NODES.c_bot_c!))).toBe(true);
    expect(retargeted.some((l) => samePt(l.to, loungeDoorPt))).toBe(true);
  });

  it("centers room issue drones in a non-overlapping vertical slot column even on long shifts", () => {
    const events: LedgerEvent[] = Array.from({ length: 8 }, (_, idx) => ({
      seq: idx + 1,
      ts: `2026-12-21T00:00:0${idx}Z`,
      type: "step_started",
      step: "record",
      issue: `AaKUUrLongIssueKey_${idx}`,
    }));
    const snap = deriveCitySnapshot({ events, hooks: defaultHooks, nightMode: true });
    expect(snap.drones).toHaveLength(8);
    const xs = new Set(snap.drones.map((d) => d.pos.x));
    expect(xs.size).toBe(1);
    const ys = snap.drones.map((d) => d.pos.y);
    expect(Math.max(...ys)).toBeLessThan(100);
  });
});
