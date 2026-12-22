import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { LedgerEvent } from "@vegapunk/contract";
import {
  buildReportData,
  buildVoiceScript,
  buildVoiceScriptFromEvents,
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

describe("report: Phase 2 deterministic voice briefing", () => {
  it("builds a 6-satellite ~30-45s script deterministically from fixtures/dev-ledger.jsonl with SIMULATED warning", () => {
    const events = loadFixtureEvents();
    const data = buildReportData(events);
    const scriptA = buildVoiceScriptFromEvents(events);
    const scriptB = buildVoiceScript(data);
    const full = generateMorningReport(events);

    expect(scriptA).toEqual(scriptB);
    expect(full.voiceScript).toEqual(scriptA);
    expect(scriptA.hasSynthetic).toBe(true);
    expect(scriptA.headline).toContain("[SIMULATED]");
    expect(scriptA.lines).toHaveLength(6);
    expect(scriptA.lines.map((l) => l.satellite)).toEqual([
      "shaka",
      "edison",
      "pythagoras",
      "lilith",
      "york",
      "atlas",
    ]);
    expect(scriptA.lines[0]?.text).toContain("SIMULATED briefing");
    expect(scriptA.estimatedTotalSeconds).toBeGreaterThanOrEqual(20);
    expect(scriptA.estimatedTotalSeconds).toBeLessThanOrEqual(65);
    for (const line of scriptA.lines) {
      expect(line.sourceEventIds.length).toBeGreaterThan(0);
    }

    expect(verifyOutputConsistency(scriptA.fullText, data)).toEqual({
      consistent: true,
      mismatches: [],
    });
  });

  it("handles zero-issue shifts, clean green shifts, and scrubs poisoned inputs cleanly without SIMULATED", () => {
    const emptyEvents: LedgerEvent[] = [
      {
        v: 1,
        id: "s-zero:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T22:00:00Z",
        shiftId: "s-zero",
        agent: "shaka",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "s-zero:shift:shift_ended:1",
        seq: 2,
        ts: "2026-12-21T22:05:00Z",
        shiftId: "s-zero",
        agent: "shaka",
        type: "shift_ended",
        message: "Shift ended",
      },
    ];
    const zeroScript = buildVoiceScriptFromEvents(emptyEvents);
    expect(zeroScript.hasSynthetic).toBe(false);
    expect(zeroScript.headline).not.toContain("SIMULATED");
    expect(zeroScript.lines[0]?.text).toMatch(/zero|0 attempted/i);
    expect(zeroScript.lines[5]?.text).toContain("0 rollbacks");

    const poisonedClean: LedgerEvent[] = [
      {
        v: 1,
        id: "s-ok-a:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T22:00:00Z",
        shiftId: "s-ok-a",
        agent: "shaka",
        type: "shift_started",
        message: "Shift started",
      },
      {
        v: 1,
        id: "s-ok-a:shift:crash_detected:1",
        seq: 2,
        ts: "2026-12-21T22:10:00Z",
        shiftId: "s-ok-a",
        agent: "system",
        type: "crash_detected",
        message: "Blackout at C:\\Users\\Alice\\repo with ghp_poisoned1234567890abc",
      },
      {
        v: 1,
        id: "s-ok-a:VP-9:pr_merged:1",
        seq: 3,
        ts: "2026-12-21T22:20:00Z",
        shiftId: "s-ok-a",
        agent: "atlas",
        type: "pr_merged",
        issueKey: "VP-9",
        state: "MERGED",
        message: "Merged VP-9",
        evidence: { debtMinutes: 15, costUsd: 0.11 },
      },
      {
        v: 1,
        id: "s-ok-a:shift:shift_ended:1",
        seq: 4,
        ts: "2026-12-21T22:30:00Z",
        shiftId: "s-ok-a",
        agent: "shaka",
        type: "shift_ended",
        message: "Shift ended",
      },
    ];
    const cleanScript = buildVoiceScriptFromEvents(poisonedClean);
    expect(cleanScript.fullText).not.toContain("C:\\Users\\Alice");
    expect(cleanScript.fullText).not.toContain("ghp_poisoned1234567890abc");
    expect(cleanScript.fullText).not.toContain("SIMULATED");
    expect(cleanScript.lines[5]?.text).toMatch(/blackout|crash/i);
  });

  it("produces consistent voice script from local real shift runs/night-20261221 when present", () => {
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
    const script = buildVoiceScript(data);
    expect(script.hasSynthetic).toBe(false);
    expect(script.lines).toHaveLength(6);
    for (const line of script.lines) {
      expect(line.spokenText).not.toContain("night-20261221");
      expect(line.spokenText).not.toMatch(/\bAaK[A-Za-z0-9_-]{6,}\b/);
    }
    expect(script.lines[0]?.spokenText.toLowerCase()).toContain("night shift");
    expect(script.lines[1]?.spokenText.toLowerCase()).toContain("issue id");
    expect(verifyOutputConsistency(script.fullText, data)).toEqual({
      consistent: true,
      mismatches: [],
    });
  });
});
