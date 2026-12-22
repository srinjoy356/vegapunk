import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { LedgerEvent } from "@vegapunk/contract";
import {
  buildEmailDigest,
  buildEmailDigestFromEvents,
  buildReportData,
  generateMorningReport,
  verifyOutputConsistency,
} from "./index.js";

function loadFixtureEvents(): LedgerEvent[] {
  const raw = readFileSync(resolve(process.cwd(), "fixtures/dev-ledger.jsonl"), "utf8");
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as LedgerEvent);
}

describe("report: Phase 1 deterministic email digest", () => {
  it("renders a 600px .mnp-palette HTML digest and plain-text digest from fixtures/dev-ledger.jsonl with SIMULATED banner", () => {
    const events = loadFixtureEvents();
    const data = buildReportData(events);
    const digest = buildEmailDigestFromEvents(events);
    const full = generateMorningReport(events);

    expect(full.digestSubject).toBe(digest.subject);
    expect(full.digestHtml).toBe(digest.html);
    expect(full.digestText).toBe(digest.text);

    expect(digest.subject).toContain("[SIMULATED]");
    expect(digest.subject).toContain("fake-s01");
    expect(digest.html).toContain('width="600"');
    expect(digest.html).toContain("max-width:600px");
    expect(digest.html).toContain("#f6efdc");
    expect(digest.html).toContain("#e8dcbd");
    expect(digest.html).toContain("#84261a");
    expect(digest.html).toContain("SIMULATED FIXTURE EDITION");
    expect(digest.html).toContain("5-LINE TL;DR");
    expect(digest.html).toContain("HEADLINE NUMBERS");
    expect(digest.html).toContain("NEEDS YOU");
    expect(digest.html).toContain("MERGED UNDER GREEN GATES");
    expect(digest.html).toContain("WHAT WENT WRONG");
    expect(digest.html).toContain("SATELLITE ONE-LINERS");
    expect(digest.html).not.toContain("<script");
    expect(digest.html).not.toContain("<link ");
    expect(digest.html).not.toContain("@import");

    expect(digest.text).toContain("[SIMULATED FIXTURE EDITION");
    expect(digest.text).toContain("5-LINE TL;DR:");
    expect(digest.text).toContain("WHAT WENT WRONG");

    expect(verifyOutputConsistency(digest.html, data)).toEqual({
      consistent: true,
      mismatches: [],
    });
    expect(verifyOutputConsistency(digest.text, data)).toEqual({
      consistent: true,
      mismatches: [],
    });
  });

  it("includes Sonar Corrections box on debt mismatch and scrubs/escapes poisoned inputs without SIMULATED on live events", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s-email:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T22:00:00Z",
        shiftId: "s-email",
        agent: "shaka",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "s-email:VP-42:pr_merged:1",
        seq: 2,
        ts: "2026-12-21T22:15:00Z",
        shiftId: "s-email",
        agent: "atlas",
        type: "pr_merged",
        issueKey: "VP-42",
        state: "MERGED",
        message: "Merged VP-42 cleanly",
        evidence: {
          prUrl: "https://github.com/srinjoy356/darkreader/pull/42",
          sonarUrl: "https://sonarcloud.io/project/issues?id=srinjoy356_darkreader&open=VP-42",
          commitSha: "abcdef1234567890",
          debtMinutes: 20,
          costUsd: 0.14,
        },
      },
      {
        v: 1,
        id: "s-email:VP-43:queued_for_human:1",
        seq: 3,
        ts: "2026-12-21T22:20:00Z",
        shiftId: "s-email",
        agent: "lilith",
        type: "queued_for_human",
        issueKey: "VP-43",
        state: "NEEDS_HUMAN",
        message:
          "Sensitive DOM <script>alert(1)</script> at C:\\Users\\Alice\\repo\\src\\a.ts with ghp_poisoned1234567890abc",
        evidence: {
          prUrl: "https://github.com/srinjoy356/darkreader/pull/43",
          costUsd: 0.08,
        },
      },
      {
        v: 1,
        id: "s-email:shift:shift_ended:1",
        seq: 4,
        ts: "2026-12-21T22:30:00Z",
        shiftId: "s-email",
        agent: "shaka",
        type: "shift_ended",
        message: "Shift ended",
      },
    ];

    const digest = buildEmailDigestFromEvents(events, {
      sonarEvidence: {
        before: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-21T22:00:00Z",
          debtMinutes: 500,
          bugs: 10,
          vulnerabilities: 1,
          codeSmells: 40,
          securityHotspots: 0,
          totalIssues: 51,
        },
        after: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-21T22:30:00Z",
          debtMinutes: 495,
          bugs: 10,
          vulnerabilities: 1,
          codeSmells: 39,
          securityHotspots: 0,
          totalIssues: 50,
        },
      },
    });

    expect(digest.subject).not.toContain("SIMULATED");
    expect(digest.html).not.toContain("SIMULATED");
    expect(digest.html).toContain("CORRECTIONS BOX");
    expect(digest.text).toContain("CORRECTIONS BOX:");
    expect(digest.html).toContain("https://github.com/srinjoy356/darkreader/pull/42");
    expect(digest.html).toContain("abcdef1234");
    expect(digest.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(digest.html).not.toContain("<script>alert(1)</script>");
    expect(digest.html).not.toContain("C:\\Users\\Alice");
    expect(digest.html).not.toContain("ghp_poisoned1234567890abc");
    expect(digest.text).not.toContain("C:\\Users\\Alice");
    expect(digest.text).not.toContain("ghp_poisoned1234567890abc");
  });

  it("renders a valid consistent digest from local real shift runs/night-20261221 when present", () => {
    const ledgerPath = resolve(process.cwd(), "runs/night-20261221/ledger.scrubbed.jsonl");
    if (!existsSync(ledgerPath)) {
      return;
    }
    const events = readFileSync(ledgerPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as LedgerEvent);
    const before = JSON.parse(
      readFileSync(resolve(process.cwd(), "runs/night-20261221/sonar-before.json"), "utf8")
    );
    const after = JSON.parse(
      readFileSync(resolve(process.cwd(), "runs/night-20261221/sonar-after.json"), "utf8")
    );
    const data = buildReportData(events, before, after);
    const digest = buildEmailDigest(data);
    expect(digest.subject).toContain("night-20261221");
    expect(digest.html).not.toContain("SIMULATED");
    expect(verifyOutputConsistency(digest.html, data)).toEqual({
      consistent: true,
      mismatches: [],
    });
    expect(verifyOutputConsistency(digest.text, data)).toEqual({
      consistent: true,
      mismatches: [],
    });
  });
});
