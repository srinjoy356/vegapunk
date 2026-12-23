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

  it("preserves per-issue gates including Lilith adversarial_check and Shaka rationale", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s3:VP-1:gate:1",
        seq: 1,
        ts: "2026-12-19T22:01:00+05:30",
        shiftId: "s3",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-1",
        message: "Gate tests_green: pass",
        data: { gate: { gateId: "tests_green", status: "pass", reason: "2676/2676 pass" } },
        evidence: { testsBefore: "2676/2676", testsAfter: "2676/2676" },
      },
      {
        v: 1,
        id: "s3:VP-1:lilith:1",
        seq: 2,
        ts: "2026-12-19T22:02:00+05:30",
        shiftId: "s3",
        agent: "lilith",
        type: "gate_result",
        issueKey: "VP-1",
        message: "Gate adversarial_check: pass",
        data: { gate: { gateId: "adversarial_check", status: "pass", reason: "Diff clean" } },
      },
      {
        v: 1,
        id: "s3:VP-2:gate:1",
        seq: 3,
        ts: "2026-12-19T22:03:00+05:30",
        shiftId: "s3",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-2",
        message: "Gate tests_green: pass",
        data: { gate: { gateId: "tests_green", status: "pass", reason: "All green" } },
      },
      {
        v: 1,
        id: "s3:VP-1:merged:1",
        seq: 4,
        ts: "2026-12-19T22:04:00+05:30",
        shiftId: "s3",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-1",
        state: "MERGED",
        message: "Merged PR #3",
        data: { rationale: "All 5 deterministic and red-team gates passed cleanly." },
      },
    ];

    const state = foldLedger(events);
    expect(Object.keys(state.gates)).toHaveLength(3);
    expect(state.gates["VP-1:adversarial_check"]?.status).toBe("pass");
    expect(state.gates["VP-2:tests_green"]?.issueKey).toBe("VP-2");
    expect(state.drones["VP-1"]?.rationale).toContain("red-team gates passed");
    expect(state.drones["VP-1"]?.testsBefore).toBe("2676/2676");
  });

  it("decrements needsHuman and increments merged when a NEEDS_HUMAN PR is approved and merged", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s4:VP-9:queued:1",
        seq: 1,
        ts: "2026-12-21T01:00:00Z",
        shiftId: "s4",
        agent: "shaka",
        type: "queued_for_human",
        issueKey: "VP-9",
        state: "NEEDS_HUMAN",
        message: "Queued VP-9 for human review",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/9" },
      },
      {
        v: 1,
        id: "s4:VP-9:merged:2",
        seq: 2,
        ts: "2026-12-21T02:00:00Z",
        shiftId: "s4",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-9",
        state: "MERGED",
        message: "Human approved and merged PR #9 for VP-9",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/9", debtMinutes: 15 },
      },
    ];
    const afterQueued = reduceLedgerEvent(createInitialCityState(), events[0]!);
    expect(afterQueued.metrics.needsHuman).toBe(1);
    expect(afterQueued.metrics.merged).toBe(0);

    const afterMerged = foldLedger(events);
    expect(afterMerged.metrics.needsHuman).toBe(0);
    expect(afterMerged.metrics.merged).toBe(1);
    expect(afterMerged.metrics.debtMinutesBurned).toBe(15);
    expect(afterMerged.drones["VP-9"]?.state).toBe("MERGED");
  });

  it("decrements rejected when a REJECTED issue is reclaimed during patrol and later merges", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s5:VP-R1:issue_rejected:1",
        seq: 1,
        ts: "2026-12-23T01:00:00Z",
        shiftId: "s5",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-R1",
        state: "REJECTED",
        message: "Rejected VP-R1: tests_green failed",
      },
      {
        v: 1,
        id: "s5:VP-R1:issue_claimed:4",
        seq: 2,
        ts: "2026-12-23T02:00:00Z",
        shiftId: "s5",
        agent: "shaka",
        type: "issue_claimed",
        issueKey: "VP-R1",
        state: "CLAIMED",
        message: "Shaka reclaimed rejected VP-R1 for retry",
      },
      {
        v: 1,
        id: "s5:VP-R1:pr_merged:4",
        seq: 3,
        ts: "2026-12-23T02:05:00Z",
        shiftId: "s5",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-R1",
        state: "MERGED",
        message: "Merged PR #99 for VP-R1",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/99", debtMinutes: 10 },
      },
    ];
    const afterReject = reduceLedgerEvent(createInitialCityState(), events[0]!);
    expect(afterReject.metrics.rejected).toBe(1);

    const afterReclaimMerged = foldLedger(events);
    expect(afterReclaimMerged.metrics.rejected).toBe(0);
    expect(afterReclaimMerged.metrics.merged).toBe(1);
    expect(afterReclaimMerged.drones["VP-R1"]?.state).toBe("MERGED");
  });
});
