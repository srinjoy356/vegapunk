import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import {
  buildComicSpec,
  buildComicSpecFromEvents,
  buildReportData,
  generateMorningReport,
  renderComicSvg,
  verifyOutputConsistency,
} from "./index.js";

function loadFixtureEvents(): LedgerEvent[] {
  const raw = readFileSync(resolve(process.cwd(), "fixtures/dev-ledger.jsonl"), "utf8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => parseLedgerEvent(JSON.parse(line)));
}

describe("report: Phase 3 Sunday comic strip generator", () => {
  it("renders a deterministic vintage broadsheet SVG under 150KB from fixtures/dev-ledger.jsonl with SIMULATED watermark", () => {
    const events = loadFixtureEvents();
    const specA = buildComicSpecFromEvents(events);
    const specB = buildComicSpecFromEvents(events);
    const svgA = renderComicSvg(specA, { layout: "3x2" });
    const svgB = renderComicSvg(specB, { layout: "3x2" });
    const mobileSvg = renderComicSvg(specA, { layout: "1x6" });

    expect(svgA).toBe(svgB);
    expect(Buffer.byteLength(svgA, "utf8")).toBeLessThan(150_000);
    expect(Buffer.byteLength(mobileSvg, "utf8")).toBeLessThan(150_000);

    expect(svgA).toContain("THE NIGHT SHIFT");
    expect(svgA).toContain("SIMULATED");
    expect(svgA).toContain("TO BE CONTINUED...");
    expect(svgA).toContain("feTurbulence");
    expect(svgA).toContain("vp-benday-ink");
    expect(svgA).toContain("vp-crosshatch");
    expect(svgA).toContain("vp-char-shaka-neutral");
    expect(svgA).toContain("vp-char-atlas-alarmed");
    expect(svgA).toContain('data-panel="1"');
    expect(svgA).toContain('data-panel="6"');
    expect(svgA).toContain("data-event-ids=");
    expect(svgA).toContain("<title>");
    expect(svgA).toContain("<desc>");
    expect(svgA).not.toContain("<script");
    expect(svgA).not.toContain("<foreignObject");
    expect(svgA.replaceAll('xmlns="http://www.w3.org/2000/svg"', "")).not.toMatch(/https?:\/\//i);
    expect(svgA).not.toContain("@import");

    expect(specA.panels).toHaveLength(6);
    expect(specA.panels[2].title).toBe("THE LINEUP");
    expect(specA.panels[2].characters[0]?.expression).toBe("alarmed");
    expect(specA.panels[4].title).toBe("THE REVERT");
    expect(specA.panels[4].tombstoneText).toContain("VP-101");

    const rep = generateMorningReport(events);
    expect(rep.comicSvg).toBe(svgA);

    const data = buildReportData(events);
    const panel6Text = `${specA.shiftId} ${specA.panels[5].caption} ${specA.panels[5].balloons[0]?.text ?? ""}`;
    expect(panel6Text).toContain(`$${data.costUsd.toFixed(2)}`);
    expect(panel6Text).toContain(`${data.headline.merged}`);
    expect(panel6Text).toContain(`${data.headline.needsHuman}`);
    expect(panel6Text).toContain(`${data.headline.rejected}`);
    expect(verifyOutputConsistency(`${data.headline.attempted} ${data.headline.rolledBack} ${panel6Text}`, data).consistent).toBe(true);

    const nightLedger = resolve(process.cwd(), "runs/night-20261221/ledger.scrubbed.jsonl");
    if (existsSync(nightLedger)) {
      const nightEvents = readFileSync(nightLedger, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) => parseLedgerEvent(JSON.parse(l)));
      const nightSpec = buildComicSpecFromEvents(nightEvents);
      const nightSvg = renderComicSvg(nightSpec);
      expect(Buffer.byteLength(nightSvg, "utf8")).toBeLessThan(150_000);
      expect(nightSvg).not.toContain("SIMULATED");
      expect(nightSpec.panels[3].backdrop).toBe("blackout");
      expect(nightSpec.panels[4].tombstoneText).toContain("R.I.P.");
    }
  });

  it("handles crash + rejected-claim branch cleanly and scrubs + escapes poisoned input", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s-crash:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T22:00:00Z",
        shiftId: "s-crash",
        agent: "system",
        type: "shift_started",
        message: "Started",
      },
      {
        v: 1,
        id: "s-crash:batch:batch_selected:1",
        seq: 2,
        ts: "2026-12-21T22:00:05Z",
        shiftId: "s-crash",
        agent: "shaka",
        type: "batch_selected",
        message: "Selected 1",
      },
      {
        v: 1,
        id: "s-crash:VP-X<script>:fix_produced:1",
        seq: 3,
        ts: "2026-12-21T22:01:00Z",
        shiftId: "s-crash",
        agent: "edison",
        type: "fix_produced",
        issueKey: "VP-X<script>",
        state: "FIXED_LOCAL",
        message: "SonarQube issue fixed cleanly in C:\\Users\\Alice\\secret.ts token ghp_poisoned1234567890",
      },
      {
        v: 1,
        id: "s-crash:VP-X<script>:gate_result:1",
        seq: 4,
        ts: "2026-12-21T22:02:00Z",
        shiftId: "s-crash",
        agent: "pythagoras",
        type: "gate_result",
        issueKey: "VP-X<script>",
        message: "Tests failed",
        data: { gate: { gateId: "tests_green", status: "FAIL", reason: "Failed" } },
      },
      {
        v: 1,
        id: "s-crash:VP-X<script>:issue_rejected:1",
        seq: 5,
        ts: "2026-12-21T22:03:00Z",
        shiftId: "s-crash",
        agent: "pythagoras",
        type: "issue_rejected",
        issueKey: "VP-X<script>",
        state: "REJECTED",
        message: "Rejected VP-X<script>",
      },
      {
        v: 1,
        id: "s-crash:shift:crash_detected:1",
        seq: 6,
        ts: "2026-12-21T22:04:00Z",
        shiftId: "s-crash",
        agent: "system",
        type: "crash_detected",
        message: "Blackout",
      },
      {
        v: 1,
        id: "s-crash:shift:shift_resumed:1",
        seq: 7,
        ts: "2026-12-21T22:05:00Z",
        shiftId: "s-crash",
        agent: "system",
        type: "shift_resumed",
        message: "Resumed",
      },
      {
        v: 1,
        id: "s-crash:shift:report_written:1",
        seq: 8,
        ts: "2026-12-21T22:06:00Z",
        shiftId: "s-crash",
        agent: "system",
        type: "report_written",
        message: "Morning report written",
      },
    ];

    const spec = buildComicSpec(buildReportData(events));
    const svg = renderComicSvg(spec);
    expect(spec.hasSynthetic).toBe(false);
    expect(spec.panels[1].characters[1]?.expression).toBe("alarmed");
    expect(spec.panels[3].backdrop).toBe("blackout");
    expect(spec.panels[4].characters[0]?.expression).toBe("neutral");
    expect(svg).not.toContain("SIMULATED");
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).not.toContain("C:\\Users\\Alice");
    expect(svg).not.toContain("ghp_poisoned1234567890");
    expect(svg.replaceAll('xmlns="http://www.w3.org/2000/svg"', "")).not.toMatch(/https?:\/\//i);
  });

  it("uses clean neutral/merged fallbacks when no rejections, crashes, or rollbacks occurred", () => {
    const events: LedgerEvent[] = [
      {
        v: 1,
        id: "s-ok:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T22:00:00Z",
        shiftId: "s-ok",
        agent: "system",
        type: "shift_started",
        message: "Started",
      },
      {
        v: 1,
        id: "s-ok:VP-OK:pr_merged:1",
        seq: 2,
        ts: "2026-12-21T22:10:00Z",
        shiftId: "s-ok",
        agent: "shaka",
        type: "pr_merged",
        issueKey: "VP-OK",
        state: "MERGED",
        message: "Merged VP-OK",
        evidence: { debtMinutes: 15, costUsd: 0.05 },
      },
      {
        v: 1,
        id: "s-ok:budget:budget_update:1",
        seq: 3,
        ts: "2026-12-21T22:11:00Z",
        shiftId: "s-ok",
        agent: "york",
        type: "budget_update",
        message: "Budget",
        evidence: { costUsd: 0.05 },
      },
      {
        v: 1,
        id: "s-ok:patrol:patrol_tick:1",
        seq: 4,
        ts: "2026-12-21T22:12:00Z",
        shiftId: "s-ok",
        agent: "atlas",
        type: "patrol_tick",
        message: "Green",
      },
    ];

    const spec = buildComicSpec(buildReportData(events));
    expect(spec.panels[1].characters[1]?.expression).toBe("neutral");
    expect(spec.panels[2].characters[0]?.expression).toBe("neutral");
    expect(spec.panels[3].characters[0]?.id).toBe("york");
    expect(spec.panels[4].characters[0]?.expression).toBe("neutral");

    const emptySpec = buildComicSpec(buildReportData([]));
    const emptySvg = renderComicSvg(emptySpec);
    expect(emptySpec.allSourceEventIds).toEqual([]);
    expect(emptySvg).toContain("WORKSHOP ON STANDBY");
    expect(emptySvg).toContain("NONE RECORDED");
  });
});
