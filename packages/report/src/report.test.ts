import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import { buildReportSummary, generateMorningReport } from "./index.js";

function loadDevLedger(): LedgerEvent[] {
  const ledgerPath = resolve(process.cwd(), "fixtures/dev-ledger.jsonl");
  const raw = readFileSync(ledgerPath, "utf8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => parseLedgerEvent(JSON.parse(line)));
}

describe("report: morning report generator", () => {
  it("builds accurate summary and honest failure sections from fixtures/dev-ledger.jsonl", () => {
    const events = loadDevLedger();
    const report = generateMorningReport(events);

    expect(report.summary.shiftId).toBe("fake-s01");
    expect(report.summary.hasSynthetic).toBe(true);
    expect(report.summary.attempted).toBe(8);
    expect(report.summary.merged).toBe(5);
    expect(report.summary.needsHuman).toBe(1);
    expect(report.summary.rejected).toBe(1);
    expect(report.summary.rolledBack).toBe(1);
    expect(report.summary.debtMinutesBurned).toBeGreaterThan(0);
    expect(report.summary.costUsd).toBeGreaterThan(0);

    expect(report.markdown).toContain("[SIMULATED]");
    expect(report.markdown).toContain("## WHAT WENT WRONG");
    expect(report.markdown).toContain("VP-104");
    expect(report.markdown).toContain("VP-105");
    expect(report.markdown).toContain("VP-101");
    expect(report.html).toContain("SIMULATED LEDGER DATA");
    expect(report.discordMessage).toContain("5 merged (evidence-gated)");
  });

  it("includes crash and step retry details in WHAT WENT WRONG", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s9:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-18T22:00:00+05:30",
        shiftId: "s9",
        agent: "system",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "s9:shift:crash_detected:1",
        seq: 2,
        ts: "2026-12-18T23:12:00+05:30",
        shiftId: "s9",
        agent: "system",
        type: "crash_detected",
        message: "Daemon died at 23:12",
      },
      {
        v: 1,
        id: "s9:VP-9:step_retried_after_crash:1",
        seq: 3,
        ts: "2026-12-18T23:13:00+05:30",
        shiftId: "s9",
        agent: "system",
        type: "step_retried_after_crash",
        issueKey: "VP-9",
        message: "Retried step fix for VP-9",
      },
    ];

    const summary = buildReportSummary(events);
    expect(summary.crashes).toBe(1);
    expect(summary.retriesAfterCrash).toBe(1);

    const out = generateMorningReport(events);
    expect(out.markdown).toContain("[CRASH]");
    expect(out.markdown).toContain("[STEP_RETRIED]");
    expect(out.markdown).not.toContain("[SIMULATED]");
  });
});
