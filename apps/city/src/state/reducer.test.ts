import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import {
  createInitialCityState,
  deriveBlackout,
  foldLedger,
  reduceLedgerEvent,
} from "./reducer.js";

function loadDevLedger(): LedgerEvent[] {
  const ledgerPath = resolve(process.cwd(), "fixtures/dev-ledger.jsonl");
  const raw = readFileSync(ledgerPath, "utf8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => parseLedgerEvent(JSON.parse(line)));
}

describe("city: pure ledger reducer", () => {
  it("folds fixtures/dev-ledger.jsonl into accurate city state, metrics, and provenance", () => {
    const events = loadDevLedger();
    const state = foldLedger(events);

    expect(state.shiftId).toBe("fake-s01");
    expect(state.shiftStatus).toBe("ENDED");
    expect(state.hasSynthetic).toBe(true);
    expect(state.lastSeq).toBe(242);
    expect(Object.keys(state.drones)).toHaveLength(8);

    // Verify all 8 issues reached their expected outcomes in the fixture
    expect(state.metrics.queued).toBe(8);
    expect(state.metrics.merged).toBe(5);
    expect(state.metrics.needsHuman).toBe(1);
    expect(state.metrics.rejected).toBe(1);
    expect(state.metrics.rolledBack).toBe(1);
    expect(state.metrics.tirionRuns).toBeGreaterThan(0);
    expect(state.metrics.costUsd).toBeGreaterThan(0);
    expect(state.metrics.debtMinutesBurned).toBeGreaterThan(0);

    // Provenance is preserved on drones and buildings
    const vp104 = state.drones["VP-104"];
    expect(vp104).toBeDefined();
    expect(vp104?.state).toBe("NEEDS_HUMAN");
    expect(vp104?.prUrl).toContain("/pull/101");
    expect(vp104?.provenance.eventId).toContain("fake-s01:VP-104");

    expect(state.buildings.punk_records.visitCount).toBeGreaterThan(0);
    expect(state.buildings.mainland_bridge.lastProvenance).toBeDefined();
  });

  it("deduplicates events by id so replays never double-count", () => {
    const events = loadDevLedger();
    const firstTen = events.slice(0, 12);
    const stateOnce = foldLedger(firstTen);
    const stateWithDupes = foldLedger([...firstTen, ...firstTen]);

    expect(stateWithDupes.metrics).toEqual(stateOnce.metrics);
    expect(stateWithDupes.logs.length).toBe(stateOnce.logs.length);
  });

  it("derives blackout strictly from stale heartbeat while shift is active", () => {
    const base = reduceLedgerEvent(createInitialCityState(), {
      v: 1,
      id: "s1:shift:shift_started:1",
      seq: 1,
      ts: "2026-12-18T22:00:00+05:30",
      shiftId: "s1",
      agent: "system",
      type: "shift_started",
      message: "Shift started",
    });

    const nowMs = Date.parse("2026-12-18T22:01:00+05:30");

    // Fresh heartbeat (5s old) -> no blackout
    const fresh = deriveBlackout(
      base,
      { pid: 123, ts: "2026-12-18T22:00:55+05:30", shiftId: "s1" },
      nowMs
    );
    expect(fresh.blackout).toBe(false);

    // Stale heartbeat (25s old > 15s threshold) -> blackout
    const stale = deriveBlackout(
      base,
      { pid: 123, ts: "2026-12-18T22:00:35+05:30", shiftId: "s1" },
      nowMs
    );
    expect(stale.blackout).toBe(true);
    expect(stale.blackoutReason).toContain("Heartbeat stale");

    // Missing heartbeat while running -> blackout
    const missing = deriveBlackout(base, null, nowMs);
    expect(missing.blackout).toBe(true);

    // Ended shift -> no blackout even without heartbeat
    const ended = reduceLedgerEvent(stale, {
      v: 1,
      id: "s1:shift:shift_ended:1",
      seq: 2,
      ts: "2026-12-18T22:02:00+05:30",
      shiftId: "s1",
      agent: "system",
      type: "shift_ended",
      message: "Shift ended",
    });
    expect(deriveBlackout(ended, null, nowMs).blackout).toBe(false);
  });

  it("records crash markers and recovery transitions", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s2:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-18T22:00:00+05:30",
        shiftId: "s2",
        agent: "system",
        type: "shift_started",
        message: "Shift s2 started",
      },
      {
        v: 1,
        id: "s2:shift:crash_detected:1",
        seq: 2,
        ts: "2026-12-18T22:05:00+05:30",
        shiftId: "s2",
        agent: "system",
        type: "crash_detected",
        message: "Previous daemon died with stale PID lock",
      },
      {
        v: 1,
        id: "s2:VP-201:step_retried_after_crash:1",
        seq: 3,
        ts: "2026-12-18T22:05:05+05:30",
        shiftId: "s2",
        agent: "system",
        type: "step_retried_after_crash",
        issueKey: "VP-201",
        message: "Retried in-flight step fix for VP-201",
      },
      {
        v: 1,
        id: "s2:shift:shift_resumed:1",
        seq: 4,
        ts: "2026-12-18T22:05:06+05:30",
        shiftId: "s2",
        agent: "system",
        type: "shift_resumed",
        message: "Shift s2 resumed",
      },
    ];

    const state = foldLedger(events);
    expect(state.metrics.crashes).toBe(1);
    expect(state.metrics.retriesAfterCrash).toBe(1);
    expect(state.crashMarkers).toHaveLength(2);
    expect(state.shiftStatus).toBe("RUNNING");
    expect(state.hasSynthetic).toBe(false);
  });
});
