import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import {
  buildReportSummary,
  generateMorningReport,
  isCompliantSatelliteNote,
  verifyReportHonesty,
} from "./index.js";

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

  it("renders SonarQube before/after deltas, budget stops, and HTML evidence parity", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s10:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-19T22:00:00+05:30",
        shiftId: "s10",
        agent: "system",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "s10:VP-1:pr_merged:1",
        seq: 2,
        ts: "2026-12-19T22:10:00+05:30",
        shiftId: "s10",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-1",
        state: "MERGED",
        message: "Merged PR #1",
        evidence: {
          prUrl: "https://github.com/Sourjya-Saha/marked/pull/1",
          sonarUrl: "https://sonarcloud.io/summary/new_code?id=Sourjya-Saha_marked&pullRequest=1",
          commitSha: "abcdef123456",
          testsBefore: "425/425",
          testsAfter: "425/425",
          debtMinutes: 15,
        },
      },
      {
        v: 1,
        id: "s10:VP-2:pr_merged:1",
        seq: 3,
        ts: "2026-12-19T22:15:00+05:30",
        shiftId: "s10",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-2",
        state: "MERGED",
        message: "Merged PR #2",
        evidence: { debtMinutes: 20 },
      },
      {
        v: 1,
        id: "s10:VP-2:rollback:1",
        seq: 4,
        ts: "2026-12-19T22:20:00+05:30",
        shiftId: "s10",
        agent: "atlas",
        type: "rollback",
        issueKey: "VP-2",
        state: "ROLLED_BACK",
        message: "Reverted PR #2",
      },
      {
        v: 1,
        id: "s10:VP-1:budget_update:1",
        seq: 5,
        ts: "2026-12-19T22:25:00+05:30",
        shiftId: "s10",
        agent: "york",
        type: "budget_update",
        message: "Cap hit",
        data: { stoppedReason: "USD budget exhausted (25.00 >= 25)" },
        evidence: { costUsd: 1.25 },
      },
    ];

    const out = generateMorningReport(events, {
      sonarEvidence: {
        before: {
          projectKey: "Sourjya-Saha_marked",
          capturedAt: "2026-12-19T22:00:00Z",
          debtMinutes: 557,
          bugs: 57,
          vulnerabilities: 9,
          codeSmells: 39,
          securityHotspots: 0,
          totalIssues: 105,
        },
        after: {
          projectKey: "Sourjya-Saha_marked",
          capturedAt: "2026-12-20T04:00:00Z",
          debtMinutes: 542,
          bugs: 56,
          vulnerabilities: 9,
          codeSmells: 38,
          securityHotspots: 0,
          totalIssues: 103,
        },
      },
    });

    // Only VP-1 stayed MERGED; rolled-back VP-2's 20m is excluded from net debt burned.
    expect(out.summary.debtMinutesBurned).toBe(15);
    expect(out.summary.failures.some((f) => f.kind === "budget_stop")).toBe(true);
    expect(out.markdown).toContain("## SonarQube Before / After Evidence");
    expect(out.markdown).toContain("-15m");
    expect(out.html).toContain("Evidence Badges (Merged Fixes)");
    expect(out.html).toContain("Satellite Sign-Off");
    expect(out.html).toContain("SonarQube Before / After Evidence");
    expect(out.discordMessage).toContain("105 -> 103 issues | 557m -> 542m debt");
  });

  it("rejects numerals, number words, quantifiers, and false qualitative claims in LLM satellite notes", () => {
    const events = loadDevLedger();
    const out = generateMorningReport(events, {
      satelliteNotes: {
        shaka: "Triaged eight candidates and merged everything cleanly.",
        edison: "Ran tirion twice without issues.",
        pythagoras: "None of the suites broke under double load.",
        york: "Budget cap remained completely safe with $0 spent.",
        atlas: "Everything merged cleanly with zero failures!",
        lilith: "Static diff inspection held sensitive checks cleanly.",
      },
    });

    expect(out.sanitizedSatellites).toEqual([
      "shaka",
      "edison",
      "pythagoras",
      "york",
      "atlas",
    ]);
    // Purely qualitative compliant note passes without fallback
    expect(out.markdown).toContain("Static diff inspection held sensitive checks cleanly.");
    // Violating notes fall back to deterministic ledger-derived figures
    expect(out.markdown).toContain("Triaged 8 issues; 5 cleared all evidence gates");
    expect(out.markdown).toContain("Dispatched Tirion fixes in isolated worktrees across 8 issues.");
    expect(out.markdown).toContain("executed 1 rollback(s).");

    const audit = verifyReportHonesty(out, events);
    expect(audit.verified).toBe(true);
    expect(audit.mismatches).toEqual([]);
    expect(audit.sanitizedSatellites).toEqual([
      "shaka",
      "edison",
      "pythagoras",
      "york",
      "atlas",
    ]);

    expect(
      isCompliantSatelliteNote("Isolated worktree patches adhered cleanly to scope.", out.summary)
    ).toBe(true);
    expect(isCompliantSatelliteNote("Half of the queue failed.", out.summary)).toBe(false);
    expect(isCompliantSatelliteNote("Once verified, all cleared.", out.summary)).toBe(false);
    expect(isCompliantSatelliteNote("", out.summary)).toBe(false);

    const tampered = { ...out, summary: { ...out.summary, merged: 999 } };
    expect(verifyReportHonesty(tampered, events).verified).toBe(false);
  });
});
