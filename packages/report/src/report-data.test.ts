import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import {
  buildReportData,
  generateMorningReport,
  scrubReportText,
  trimToSingleLine,
  verifyOutputConsistency,
} from "./index.js";

function loadJsonl(relPath: string): LedgerEvent[] {
  const raw = readFileSync(resolve(process.cwd(), relPath), "utf8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => parseLedgerEvent(JSON.parse(line)));
}

describe("report: Phase 0 ReportData single source of truth & scrubbing", () => {
  it("builds typed ReportData deterministically from fixtures/dev-ledger.jsonl and checks consistency", () => {
    const events = loadJsonl("fixtures/dev-ledger.jsonl");
    const data = buildReportData(
      events,
      {
        projectKey: "srinjoy356_darkreader",
        capturedAt: "2026-12-17T22:00:00Z",
        debtMinutes: 600,
        bugs: 10,
        vulnerabilities: 2,
        codeSmells: 80,
        securityHotspots: 0,
        totalIssues: 92,
      },
      {
        projectKey: "srinjoy356_darkreader",
        capturedAt: "2026-12-18T06:00:00Z",
        debtMinutes: 550,
        bugs: 8,
        vulnerabilities: 2,
        codeSmells: 75,
        securityHotspots: 0,
        totalIssues: 85,
      }
    );

    expect(data.shiftId).toBe("fake-s01");
    expect(data.hasSynthetic).toBe(true);
    expect(data.headline.attempted).toBe(8);
    expect(data.headline.merged).toBe(5);
    expect(data.headline.needsHuman).toBe(1);
    expect(data.headline.rejected).toBe(1);
    expect(data.headline.rolledBack).toBe(1);
    expect(data.mergedIssues).toHaveLength(5);
    expect(data.needsYou).toHaveLength(1);
    expect(data.needsYou[0]?.prNumber).toBe(101);
    expect(data.rejectedIssues).toHaveLength(1);
    expect(data.rolledBackIssues).toHaveLength(1);
    expect(data.sonar.estimatedDebtBurned).toBe(75);
    expect(data.sonar.sonarMeasuredDelta).toBe(50);
    expect(data.sonar.mismatch).toBe(true);
    expect(data.sonar.mismatchDetail).toContain("75m");
    expect(data.sonar.mismatchDetail).toContain("50m");
    expect(data.awards.biggestFix?.issueKey).toBeTruthy();
    expect(data.awards.biggestFix?.sourceEventIds.length).toBeGreaterThan(0);
    expect(data.awards.toughestRejection?.issueKey).toBe("VP-105");

    const rep = generateMorningReport(events, {
      sonarEvidence: {
        before: data.sonar.before,
        after: data.sonar.after,
      },
    });
    expect(rep.reportData?.headline).toEqual(data.headline);
    const mdAudit = verifyOutputConsistency(rep.markdown, data, {
      requireCost: true,
      requireDebt: true,
      requireNeedsYouLinks: true,
    });
    expect(mdAudit.consistent).toBe(true);
  });

  it("builds awards, step retry lifecycle, and scrubbed single-line records cleanly", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s-aw:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T22:00:00Z",
        shiftId: "s-aw",
        agent: "system",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "s-aw:VP-A:step_started:fix:1",
        seq: 2,
        ts: "2026-12-21T22:01:00Z",
        shiftId: "s-aw",
        agent: "system",
        type: "step_started",
        issueKey: "VP-A",
        message: "Step fix started",
        data: { stepId: "fix" },
      },
      {
        v: 1,
        id: "s-aw:VP-A:step_completed:fix:1",
        seq: 3,
        ts: "2026-12-21T22:02:00Z",
        shiftId: "s-aw",
        agent: "system",
        type: "step_completed",
        issueKey: "VP-A",
        message: "Step fix completed",
        data: { stepId: "fix" },
      },
      {
        v: 1,
        id: "s-aw:VP-B:open_pr:step_started:1",
        seq: 4,
        ts: "2026-12-21T22:03:00Z",
        shiftId: "s-aw",
        agent: "system",
        type: "step_started",
        issueKey: "VP-B",
        message: "Step open_pr started",
      },
      {
        v: 1,
        id: "s-aw:VP-B:open_pr:step_retried_after_crash:1",
        seq: 5,
        ts: "2026-12-21T22:05:00Z",
        shiftId: "s-aw",
        agent: "system",
        type: "step_retried_after_crash",
        issueKey: "VP-B",
        message: "Retried open_pr",
        data: { retriedStep: "open_pr" },
      },
      {
        v: 1,
        id: "s-aw:VP-C:fix_produced:1",
        seq: 6,
        ts: "2026-12-21T22:06:00Z",
        shiftId: "s-aw",
        agent: "edison",
        type: "fix_produced",
        issueKey: "VP-C",
        state: "FIXED_LOCAL",
        message: "SonarQube issue fixed cleanly in C:\\Users\\Alice\\repo\\src\\a.ts with ghp_secretToken1234567890",
      },
      {
        v: 1,
        id: "s-aw:VP-C:scope_ok:gate_result:1",
        seq: 7,
        ts: "2026-12-21T22:07:00Z",
        shiftId: "s-aw",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-C",
        message: "Gate scope_ok failed",
        data: {
          gate: {
            gateId: "scope_ok",
            status: "fail",
            reason: "Modified helper C:\\secret\\tmp\\helper.py and alice@example.com",
          },
        },
      },
      {
        v: 1,
        id: "s-aw:VP-C:issue_rejected:1",
        seq: 8,
        ts: "2026-12-21T22:08:00Z",
        shiftId: "s-aw",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-C",
        state: "REJECTED",
        message: "Rejected VP-C:\n multiline reason with /Users/alice/work/file.ts and nvapi-secretKey987654321 and " + "detail ".repeat(30),
      },
      {
        v: 1,
        id: "s-aw:VP-D:adversarial_check:gate_result:1",
        seq: 9,
        ts: "2026-12-21T22:09:00Z",
        shiftId: "s-aw",
        agent: "lilith",
        type: "gate_result",
        issueKey: "VP-D",
        message: "Gate adversarial_check inconclusive: Missing accessibility label on interactive span",
        data: { gate: { gateId: "adversarial_check", status: "inconclusive" } },
      },
    ];

    const data = buildReportData(events);
    // VP-A completed fix so it does NOT count as an uncompleted retried step; VP-B started open_pr and never completed it.
    expect(data.crashAndRetry.uncompletedRetriedSteps).toBe(1);
    expect(data.crashAndRetry.retriedSteps[0]?.issueKey).toBe("VP-B");
    expect(data.crashAndRetry.retriedSteps[0]?.stepId).toBe("open_pr");
    expect(data.crashAndRetry.retriedSteps[0]?.retriedEventId).toBe("s-aw:VP-B:open_pr:step_retried_after_crash:1");

    expect(data.awards.bestCatch?.issueKey).toBe("VP-C");
    expect(data.awards.bestCatch?.sourceEventIds).toEqual(["s-aw:VP-C:scope_ok:gate_result:1"]);
    expect(data.awards.mostConfidentWrongAnswer?.issueKey).toBe("VP-C");
    expect(data.awards.mostConfidentWrongAnswer?.sourceEventIds).toEqual([
      "s-aw:VP-C:fix_produced:1",
      "s-aw:VP-C:scope_ok:gate_result:1",
    ]);
    expect(data.awards.lilithTopComplaint?.category).toBe("accessibility & labels");
    expect(data.awards.lilithTopComplaint?.sourceEventIds).toEqual([
      "s-aw:VP-D:adversarial_check:gate_result:1",
    ]);

    const vpc = data.issues.find((i) => i.issueKey === "VP-C");
    expect(vpc?.reason?.length ?? 0).toBeLessThanOrEqual(160);
    expect(vpc?.reason).not.toContain("\n");
    expect(vpc?.reason).not.toContain("/Users/alice");
    expect(vpc?.reason).not.toContain("nvapi-secretKey987654321");

    const poisoned = scrubReportText(
      "Path C:\\Users\\Sourjya\\secret\\x.ts /home/dev/a.ts token xoxb-1234567890-abcdef email dev@example.com Bearer superSecret999"
    );
    expect(poisoned).not.toContain("Sourjya");
    expect(poisoned).not.toContain("/home/dev");
    expect(poisoned).not.toContain("xoxb-1234567890");
    expect(poisoned).not.toContain("dev@example.com");
    expect(poisoned).not.toContain("superSecret999");

    const oneLine = trimToSingleLine("line1\n  line2   line3", 25);
    expect(oneLine).toBe("line1 line2 line3");

    const failAudit = verifyOutputConsistency("incomplete", data, {
      requireCost: true,
      requireDebt: true,
    });
    expect(failAudit.consistent).toBe(false);
    expect(failAudit.mismatches.length).toBeGreaterThanOrEqual(3);
  });

  it("derives real shift metrics accurately from runs/night-20261221 when present and handles empty/edge ledgers", () => {
    const empty = buildReportData([]);
    expect(empty.shiftId).toBe("unknown");
    expect(empty.costPerMergeUsd).toBeNull();
    expect(empty.awards.bestCatch).toBeNull();
    expect(empty.awards.mostConfidentWrongAnswer).toBeNull();
    expect(empty.awards.biggestFix).toBeNull();
    expect(empty.awards.toughestRejection).toBeNull();
    expect(empty.awards.lilithTopComplaint).toBeNull();

    const nightLedger = resolve(process.cwd(), "runs/night-20261221/ledger.scrubbed.jsonl");
    if (existsSync(nightLedger)) {
      const events = loadJsonl("runs/night-20261221/ledger.scrubbed.jsonl");
      const before = JSON.parse(
        readFileSync(resolve(process.cwd(), "runs/night-20261221/sonar-before.json"), "utf8")
      );
      const after = JSON.parse(
        readFileSync(resolve(process.cwd(), "runs/night-20261221/sonar-after.json"), "utf8")
      );

      const data = buildReportData(events, before, after);
      expect(data.shiftId).toBe("night-20261221");
      expect(data.hasSynthetic).toBe(false);
      expect(data.headline.attempted).toBe(40);
      expect(data.headline.merged).toBe(21);
      expect(data.headline.rolledBack).toBe(1);
      expect(data.headline.crashes).toBe(2);
      expect(data.sonar.sonarMeasuredDelta).toBe(10);
      expect(data.sonar.mismatch).toBe(true);
      expect(data.awards.biggestFix).not.toBeNull();
      expect(data.awards.mostConfidentWrongAnswer).not.toBeNull();
      expect(data.awards.lilithTopComplaint).not.toBeNull();
    }
  });
});
