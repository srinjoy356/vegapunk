import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import {
  buildReportSummary,
  generateMorningReport,
  isCompliantSatelliteNote,
  sanitizeFailureDetail,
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

  it("sanitizes raw Tirion tool traces, fallback noise, and agent checklists", () => {
    expect(sanitizeFailureDetail("   \n\t  ")).toBe("");

    const noisyFallback = [
      "Rejected ISS-1: fixer_completed: [fallback openai_compatible/nvidia/nemotron -> ollama/qwen3.5:9b: ktop\\Vegapunk\\wt\\text.ts",
      "tool: shell, cd C:\\wt\\ISS-1 && Find-String -Path src/utils/text.ts -Pattern foo",
      "tool: apply_patch, C:\\wt\\ISS-1\\src\\utils\\text.ts, failed: search text was not found",
      "tirion: provider retry 1, rate limited, retrying in 0s",
      "tirion: provider retry 1, rate limited, retrying in 0s] ON text that breaks at line 1",
    ].join("\n");
    const cleanedFallback = sanitizeFailureDetail(noisyFallback, 320);
    expect(cleanedFallback).toContain("[fallback openai_compatible/nvidia/nemotron -> ollama/qwen3.5:9b]");
    expect(cleanedFallback).toContain("ON text that breaks at line 1");
    expect(cleanedFallback).not.toContain("tool: shell");
    expect(cleanedFallback).not.toContain("tool: apply_patch");
    expect(cleanedFallback).not.toContain("Find-String");

    const markdownBlob = [
      "fixer_completed: SonarQube issue fixed cleanly in `src/utils/text.ts`.",
      "The shell command failed due to npm authorization issues (PSSecurityException).",
      "**What I did:**",
      "- Declared const idx before find",
      "**Check status:**",
      "- Test verification skipped",
    ].join("\n");
    const cleanedBlob = sanitizeFailureDetail(markdownBlob, 300);
    expect(cleanedBlob).toContain("PSSecurityException");
    expect(cleanedBlob).not.toContain("Declared const idx before find");
    expect(cleanedBlob).not.toContain("Check status");
  });

  it("renders rich rejection, Needs You, and human-approval details for new and legacy ledgers", () => {
    const detailedEvents: LedgerEvent[] = [
      parseLedgerEvent({
        v: 1,
        id: "night-rich:shift_started:1",
        seq: 1,
        ts: "2026-12-21T01:00:00Z",
        shiftId: "night-rich",
        agent: "atlas",
        type: "shift_started",
        message: "Started shift",
      }),
      // Rich issue_claimed metadata -> NEEDS_HUMAN
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-H1:issue_claimed:1",
        seq: 2,
        ts: "2026-12-21T01:01:00Z",
        shiftId: "night-rich",
        agent: "shaka",
        type: "issue_claimed",
        issueKey: "VP-H1",
        state: "CLAIMED",
        message: "Shaka claimed VP-H1 (MAJOR CODE_SMELL)",
        evidence: { branch: "vegapunk/VP-H1", debtMinutes: 10 },
        data: {
          rule: "typescript:S1082",
          type: "CODE_SMELL",
          severity: "MAJOR",
          file: "src/ui/toggle.tsx",
          effortMinutes: 10,
          issueMessage: "Clickable span missing keyboard event handler",
        },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-H1:fix_started:1",
        seq: 3,
        ts: "2026-12-21T01:02:00Z",
        shiftId: "night-rich",
        agent: "edison",
        type: "fix_started",
        issueKey: "VP-H1",
        state: "FIXING",
        message: "Starting fix",
        evidence: { costUsd: 0.14 },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-H1:gate_result:tests:1",
        seq: 4,
        ts: "2026-12-21T01:03:00Z",
        shiftId: "night-rich",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-H1",
        message: "Gate tests_green passed",
        data: { gate: { gateId: "tests_green", status: "PASS", reason: "All 42 suites passed" } },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-H1:queued_for_human:1",
        seq: 5,
        ts: "2026-12-21T01:04:00Z",
        shiftId: "night-rich",
        agent: "lilith",
        type: "queued_for_human",
        issueKey: "VP-H1",
        state: "NEEDS_HUMAN",
        message:
          "Queued VP-H1 for human review: adversarial_check: Lilith flagged keyboard Space handling",
        evidence: {
          prUrl: "https://github.com/srinjoy356/darkreader/pull/20",
          sonarUrl: "https://sonarcloud.io/project/issues?id=darkreader&issues=VP-H1",
          testsBefore: "42/42",
          testsAfter: "42/42",
        },
        data: {
          rationale: "Shaka: UI accessibility handler touches interactive span semantics.",
        },
      }),
      // Legacy issue without issue_claimed.data -> REJECTED with noisy tool trace
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-R1:issue_claimed:1",
        seq: 6,
        ts: "2026-12-21T01:05:00Z",
        shiftId: "night-rich",
        agent: "shaka",
        type: "issue_claimed",
        issueKey: "VP-R1",
        state: "CLAIMED",
        message: "Shaka claimed VP-R1 (CRITICAL BUG)",
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-R1:agent_handoff:1",
        seq: 7,
        ts: "2026-12-21T01:05:10Z",
        shiftId: "night-rich",
        agent: "shaka",
        type: "agent_handoff",
        issueKey: "VP-R1",
        message: "Triaged typescript:S3358 (15m debt); assigning isolated worktree fix",
        data: { toAgent: "edison" },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-R1:gate_scope:1",
        seq: 8,
        ts: "2026-12-21T01:06:00Z",
        shiftId: "night-rich",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-R1",
        message: "Gate scope_ok passed",
        data: {
          gate: {
            gateId: "scope_ok",
            status: "PASS",
            evidence: { expectedFile: "src/utils/text.ts" },
          },
        },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-R1:gate_sonar:1",
        seq: 9,
        ts: "2026-12-21T01:07:00Z",
        shiftId: "night-rich",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-R1",
        message: "Gate sonar_pr_gate failed",
        data: {
          gate: {
            gateId: "sonar_pr_gate",
            status: "FAIL",
            reason: "SonarQube PR quality gate is ERROR",
          },
        },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-R1:issue_rejected:2",
        seq: 10,
        ts: "2026-12-21T01:08:00Z",
        shiftId: "night-rich",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-R1",
        state: "REJECTED",
        message:
          "Rejected VP-R1: fixer_completed: [fallback nvidia/nemotron -> ollama/qwen3.5:9b: path\\src\\utils\\text.ts\ntool: shell, Find-String\ntool: read_slice, text.ts",
        evidence: {
          prUrl: "https://github.com/srinjoy356/darkreader/pull/21",
          branch: "vegapunk/VP-R1",
          costUsd: 0.42,
        },
        data: {
          rationale: "Introduced cognitive complexity above Sonar threshold.",
        },
      }),
      // Merged via human approval vs auto-merge
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-M1:issue_claimed:1",
        seq: 11,
        ts: "2026-12-21T01:09:00Z",
        shiftId: "night-rich",
        agent: "shaka",
        type: "issue_claimed",
        issueKey: "VP-M1",
        state: "CLAIMED",
        message: "Shaka claimed VP-M1 (MINOR CODE_SMELL)",
        data: { rule: "typescript:S2310", file: "src/utils/url.ts" },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-M1:pr_merged:1",
        seq: 12,
        ts: "2026-12-21T01:10:00Z",
        shiftId: "night-rich",
        agent: "lilith",
        type: "pr_merged",
        issueKey: "VP-M1",
        state: "MERGED",
        message: "Human approved and merged VP-M1",
        evidence: {
          prUrl: "https://github.com/srinjoy356/darkreader/pull/22",
          commitSha: "abcdef1234567",
          debtMinutes: 10,
        },
        data: { humanApproved: true },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:VP-M2:pr_merged:1",
        seq: 13,
        ts: "2026-12-21T01:11:00Z",
        shiftId: "night-rich",
        agent: "edison",
        type: "pr_merged",
        issueKey: "VP-M2",
        state: "MERGED",
        message: "Auto-merged VP-M2",
        evidence: {
          prUrl: "https://github.com/srinjoy356/darkreader/pull/23",
          commitSha: "1234567abcdef",
          debtMinutes: 5,
        },
        data: { humanApproved: false },
      }),
      parseLedgerEvent({
        v: 1,
        id: "night-rich:budget_update:1",
        seq: 14,
        ts: "2026-12-21T01:12:00Z",
        shiftId: "night-rich",
        agent: "york",
        type: "budget_update",
        message: "Budget spent",
        evidence: { costUsd: 0.56 },
      }),
    ];

    const out = generateMorningReport(detailedEvents);
    expect(verifyReportHonesty(out, detailedEvents).verified).toBe(true);

    // Rich Needs You checks
    expect(out.markdown).toContain("rule:`typescript:S1082`");
    expect(out.markdown).toContain("file:`src/ui/toggle.tsx`");
    expect(out.markdown).toContain("Passed gates: `tests_green`");
    expect(out.markdown).toContain("Why held: adversarial_check: Lilith flagged keyboard Space handling");
    expect(out.markdown).toContain("Sonar issue: Clickable span missing keyboard event handler");
    expect(out.markdown).toContain("Triage rationale: Shaka: UI accessibility handler touches interactive span semantics.");
    expect(out.markdown).toContain("pnpm vegapunk approve --issue VP-H1 --shift-id night-rich");
    expect(out.html).toContain("Passed gates:");
    expect(out.html).toContain("Why held:");

    // Legacy back-parsed Rejected checks + sanitization
    expect(out.markdown).toContain("rule:`typescript:S3358`");
    expect(out.markdown).toContain("file:`src/utils/text.ts`");
    expect(out.markdown).toContain("attempts:2");
    expect(out.markdown).toContain("Gates: failed: `sonar_pr_gate` · passed: `scope_ok`");
    expect(out.markdown).toContain("[fallback nvidia/nemotron -> ollama/qwen3.5:9b]");
    expect(out.markdown).toContain("Triage note: Introduced cognitive complexity above Sonar threshold.");
    expect(out.markdown).not.toContain("Find-String");
    expect(out.markdown).not.toContain("tool: read_slice");
    expect(out.html).toContain("Triage note:");

    // Human-approved vs auto-merged distinction
    expect(out.markdown).toContain("approved:human");
    expect(out.markdown).toContain("approved:auto");
    expect(out.html).toContain("<code>approved:human</code>");
    expect(out.html).toContain("<code>approved:auto</code>");
  });

  it("excludes superseded rejections when patrol reclaim promotes an issue to MERGED or NEEDS_HUMAN", async () => {
    const out = await generateMorningReport([
      {
        v: 1,
        id: "rec:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-23T04:10:00Z",
        shiftId: "rec",
        agent: "system",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "rec:VP-M:issue_rejected:1",
        seq: 2,
        ts: "2026-12-23T04:20:00Z",
        shiftId: "rec",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-M",
        state: "REJECTED",
        message: "Rejected VP-M: tests_green failed",
      },
      {
        v: 1,
        id: "rec:VP-H:issue_rejected:1",
        seq: 3,
        ts: "2026-12-23T04:21:00Z",
        shiftId: "rec",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-H",
        state: "REJECTED",
        message: "Rejected VP-H: tests_green failed",
      },
      {
        v: 1,
        id: "rec:VP-R:issue_rejected:1",
        seq: 4,
        ts: "2026-12-23T04:22:00Z",
        shiftId: "rec",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-R",
        state: "REJECTED",
        message: "Rejected VP-R: tests_green failed permanently",
      },
      {
        v: 1,
        id: "rec:crash-1:crash_detected:1",
        seq: 5,
        ts: "2026-12-23T04:30:00Z",
        shiftId: "rec",
        agent: "system",
        type: "crash_detected",
        message: "Detected stale PID lock",
      },
      {
        v: 1,
        id: "rec:VP-M:issue_claimed:2",
        seq: 6,
        ts: "2026-12-23T05:00:00Z",
        shiftId: "rec",
        agent: "shaka",
        type: "issue_claimed",
        issueKey: "VP-M",
        state: "CLAIMED",
        message: "Shaka reclaimed rejected VP-M",
      },
      {
        v: 1,
        id: "rec:VP-M:pr_merged:2",
        seq: 7,
        ts: "2026-12-23T05:05:00Z",
        shiftId: "rec",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-M",
        state: "MERGED",
        message: "Merged PR #10 for VP-M",
        evidence: { prUrl: "https://github.com/org/repo/pull/10", debtMinutes: 5 },
      },
      {
        v: 1,
        id: "rec:VP-H:issue_claimed:2",
        seq: 8,
        ts: "2026-12-23T05:06:00Z",
        shiftId: "rec",
        agent: "shaka",
        type: "issue_claimed",
        issueKey: "VP-H",
        state: "CLAIMED",
        message: "Shaka reclaimed rejected VP-H",
      },
      {
        v: 1,
        id: "rec:VP-H:queued_for_human:2",
        seq: 9,
        ts: "2026-12-23T05:10:00Z",
        shiftId: "rec",
        agent: "shaka",
        type: "queued_for_human",
        issueKey: "VP-H",
        state: "NEEDS_HUMAN",
        message: "Queued VP-H for human review",
        evidence: { prUrl: "https://github.com/org/repo/pull/11" },
      },
    ]);

    expect(out.summary.merged).toBe(1);
    expect(out.summary.needsHuman).toBe(1);
    expect(out.summary.rejected).toBe(1);
    expect(out.summary.failures.map((f) => f.issueKey ?? f.kind)).toEqual(["VP-R", "crash"]);
  });
});
