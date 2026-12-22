import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { generateMorningReport, isCompliantSatelliteNote, buildReportData } from "@vegapunk/report";
import {
  ComicStrip,
  readPanelCopy,
  triggerComicPngExport,
  triggerComicSvgExport,
} from "./ComicStrip.js";
import { renderVintageComicSvg } from "./renderVintageComic.js";
import {
  VoiceBriefingPlayer,
  beginVoicePlaybackSession,
  performVoiceControlAction,
  resolveVoicePlayButtonLabel,
} from "./VoiceBriefingPlayer.js";
import { foldLedger } from "../state/reducer.js";
import { buildReportSatelliteCards, parseJsonlEvents } from "./cityViewHelpers.js";
import EggheadCity from "./EggheadCity.js";
import {
  AgentHeadThumb,
  GatesMetricsScreen,
  IssuesScreen,
  LedgerScreen,
  ReportScreen,
} from "./CityScreens.js";
import {
  DEADPAN_COLUMNIST_QUIPS,
  buildMorningNewspaperHtml,
  buildMorningNewspaperMarkdown,
  buildMorningNewspaperViewModel,
  loadEmbeddedNewspaperAssets,
  splitRedactedSegments,
} from "./morningNewspaperModel.js";

function loadFixtureEvents() {
  const raw = readFileSync(resolve(process.cwd(), "fixtures/dev-ledger.jsonl"), "utf8");
  return parseJsonlEvents(raw);
}

describe("city: extracted screen views", () => {
  it("renders IssuesScreen, GatesMetricsScreen, LedgerScreen, and ReportScreen from fixture ledger", () => {
    const events = loadFixtureEvents();
    const state = foldLedger(events);

    const issuesHtml = renderToStaticMarkup(<IssuesScreen cityState={state} />);
    expect(issuesHtml).toContain("issues-screen");
    expect(issuesHtml).toContain("VP-101");

    const gatesHtml = renderToStaticMarkup(
      <GatesMetricsScreen cityState={state} onOpenReport={() => undefined} />
    );
    expect(gatesHtml).toContain("gates-screen");
    expect(gatesHtml).toContain("OUTCOMES");
    expect(gatesHtml).toContain("Quality Gates");

    const ledgerHtml = renderToStaticMarkup(<LedgerScreen cityState={state} />);
    expect(ledgerHtml).toContain("ledger-screen");
    expect(ledgerHtml).toContain("All agents");

    const reportHtml = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={{
          before: {
            projectKey: "Sourjya-Saha_marked",
            capturedAt: "2026-12-20T00:00:00Z",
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
        }}
        satelliteNotes={{
          shaka: "Triaged clean candidates.",
          edison: "Ran Tirion fixes cleanly across multiple isolated worktrees in steady loops. ".repeat(4),
        }}
      />
    );
    expect(reportHtml).toContain("report-screen");
    expect(reportHtml).toContain("SONARQUBE BEFORE / AFTER");
    expect(reportHtml).toContain("SATELLITE SIGN-OFF");
    expect(reportHtml).toContain("Triaged clean candidates.");

    const noisyFailureEvents = [
      ...events,
      {
        v: 1 as const,
        id: "ev-noisy-fail",
        seq: 999,
        ts: "2026-12-21T02:00:00Z",
        shiftId: "night-test",
        subject: "VP-NOISY",
        agent: "pythagoras" as const,
        type: "issue_rejected" as const,
        issueKey: "VP-NOISY",
        state: "REJECTED" as const,
        message:
          "Rejected VP-NOISY: fixer_completed: failed in editor tool: shell, cd C:\\wt\\src && git diff tool: read_slice, src/a.ts " +
          "extra_trace ".repeat(20),
      },
    ];
    const noisyReportHtml = renderToStaticMarkup(
      <ReportScreen events={noisyFailureEvents} sonarEvidence={null} satelliteNotes={null} />
    );
    expect(noisyReportHtml).toContain("DETAILS");
    expect(noisyReportHtml).not.toContain("git diff tool: read_slice");

    const interactiveReportHtml = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={null}
        satelliteNotes={null}
        onApprovePr={async () => ({ ok: true })}
      />
    );
    expect(interactiveReportHtml).toContain("approve-pr-btn-VP-104");
    expect(interactiveReportHtml).toContain("./newspaper/stamp-approval.png");
    expect(interactiveReportHtml).toContain("HUMAN APPROVE PR");
    expect(interactiveReportHtml).toContain("./newspaper/masthead.png");
    expect(interactiveReportHtml).toContain("Published by Vegapunk");

    const confirmAndErrorHtml = renderToStaticMarkup(
      <ReportScreen
        events={noisyFailureEvents}
        sonarEvidence={null}
        satelliteNotes={null}
        onApprovePr={async () => ({ ok: true })}
        initialExpandedFailures={{ [`${noisyFailureEvents[noisyFailureEvents.length - 1]?.id}-${0}`]: true }}
        initialConfirmApproveKey="VP-104"
        initialApprovingKey="VP-104"
        initialApproveErrors={{ "VP-104": "GitHub merge conflict" }}
      />
    );
    expect(confirmAndErrorHtml).toContain("confirm-approve-pr-btn-VP-104");
    expect(confirmAndErrorHtml).toContain("CANCEL");
    expect(confirmAndErrorHtml).toContain("MERGING...");
    expect(confirmAndErrorHtml).toContain("GitHub merge conflict");

    const enrichedReportHtml = renderToStaticMarkup(
      <ReportScreen
        events={[
          ...events,
          {
            v: 1 as const,
            id: "night-ui:VP-UI-R:issue_claimed:1",
            seq: 1300,
            ts: "2026-12-21T03:00:00Z",
            shiftId: "night-ui",
            agent: "shaka" as const,
            type: "issue_claimed" as const,
            issueKey: "VP-UI-R",
            state: "CLAIMED" as const,
            message: "Shaka claimed VP-UI-R (MAJOR BUG)",
            data: { rule: "typescript:S9999", file: "src/ui/bad.ts" },
          },
          {
            v: 1 as const,
            id: "night-ui:VP-UI-R:gate_result:1",
            seq: 1301,
            ts: "2026-12-21T03:01:00Z",
            shiftId: "night-ui",
            agent: "pythagoras" as const,
            type: "gate_result" as const,
            issueKey: "VP-UI-R",
            message: "Gate sonar_pr_gate failed",
            data: { gate: { gateId: "sonar_pr_gate", status: "FAIL" } },
          },
          {
            v: 1 as const,
            id: "night-ui:VP-UI-R:issue_rejected:1",
            seq: 1302,
            ts: "2026-12-21T03:02:00Z",
            shiftId: "night-ui",
            agent: "pythagoras" as const,
            type: "issue_rejected" as const,
            issueKey: "VP-UI-R",
            state: "REJECTED" as const,
            message: "Rejected VP-UI-R: Sonar quality gate failed",
          },
          {
            v: 1 as const,
            id: "night-ui:VP-UI-M1:pr_merged:1",
            seq: 1303,
            ts: "2026-12-21T03:03:00Z",
            shiftId: "night-ui",
            agent: "lilith" as const,
            type: "pr_merged" as const,
            issueKey: "VP-UI-M1",
            state: "MERGED" as const,
            message: "Human approved",
            data: { humanApproved: true },
          },
          {
            v: 1 as const,
            id: "night-ui:VP-UI-M2:pr_merged:1",
            seq: 1304,
            ts: "2026-12-21T03:04:00Z",
            shiftId: "night-ui",
            agent: "edison" as const,
            type: "pr_merged" as const,
            issueKey: "VP-UI-M2",
            state: "MERGED" as const,
            message: "Auto merged",
            data: { humanApproved: false },
          },
        ]}
        sonarEvidence={null}
        satelliteNotes={null}
      />
    );
    expect(enrichedReportHtml).toContain("typescript:S9999");
    expect(enrichedReportHtml).toContain("src/ui/bad.ts");
    expect(enrichedReportHtml).toContain("Failed gates: sonar_pr_gate");
    expect(enrichedReportHtml).toContain("approved:human");
    expect(enrichedReportHtml).toContain("approved:auto");
  });

  it("renders Pythagoras book-opening delivery phases and adjusts standalone HTML to shift data", async () => {
    const events = loadFixtureEvents();

    const walkHtml = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={null}
        satelliteNotes={null}
        initialDeliveryPhase="walking"
      />
    );
    expect(walkHtml).toContain("./newspaper/newspaperoffice.webp");
    expect(walkHtml).toContain("./assets/characters/pythagoras/anims/move_west.png");
    expect(walkHtml).toContain("./assets/ui/btn_skip_animation.png");
    expect(walkHtml).toContain("left:86%");
    expect(walkHtml).not.toContain("vp-delivery-status");
    expect(walkHtml).not.toContain("Pythagoras is bringing the morning edition from the kiosk...");
    expect(walkHtml).toContain("Skip Animation");

    const openHtml = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={null}
        satelliteNotes={null}
        initialDeliveryPhase="opening"
      />
    );
    expect(openHtml).toContain("./assets/characters/pythagoras/anims/read.png");
    expect(openHtml).not.toContain("vp-delivery-status");
    expect(openHtml).not.toContain("Pythagoras opens the dispatch book...");
    expect(openHtml).not.toContain("Performing ledger verification book-opening sequence");
    expect(openHtml).not.toContain("Vegapunk Autonomous Shift Dispatch");
    expect(openHtml).not.toContain("vp-delivery-book-glow");

    const deliverHtml = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={null}
        satelliteNotes={null}
        initialDeliveryPhase="delivering"
      />
    );
    expect(deliverHtml).toContain("./assets/characters/pythagoras/anims/celebrate.png");
    expect(deliverHtml).not.toContain("vp-delivery-status");
    expect(deliverHtml).not.toContain("Delivering Morning Newspaper...");
    expect(deliverHtml).toContain("EXTRA! MORNING EDITION");

    const deliveredHtml = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={null}
        satelliteNotes={null}
        initialDeliveryPhase="delivered"
      />
    );
    expect(deliveredHtml).toContain("./assets/ui/badge_delivered_by_pythagoras.png");
    expect(deliveredHtml).toContain("./assets/ui/btn_replay_animation.png");
    expect(deliveredHtml).toContain("Replay Animation");
    expect(deliveredHtml).toContain("SUNDAY FUNNIES: THE NIGHT SHIFT");
    expect(deliveredHtml).toContain("comic-export-svg");
    expect(deliveredHtml).toContain("comic-export-png");
    expect(deliveredHtml).toContain("data:image/svg+xml");

    const embedded = await loadEmbeddedNewspaperAssets(async (input) => {
      const url = typeof input === "string" ? input : "";
      if (url.endsWith("office.jpg")) {
        return new Response(null, { status: 404 });
      }
      return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200 });
    });
    expect(embedded["paper.jpg"]).toMatch(/^data:image\/jpeg;base64,/);
    expect(embedded["masthead.png"]).toMatch(/^data:image\/png;base64,/);
    expect(embedded["office.jpg"]).toBeUndefined();

    const report = generateMorningReport(events);
    const satellites = buildReportSatelliteCards(events, null);
    const vm = buildMorningNewspaperViewModel({
      report,
      satellites,
      sonarEvidence: {
        before: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-21T00:00:00Z",
          debtMinutes: 595,
          bugs: 88,
          vulnerabilities: 1,
          codeSmells: 77,
          securityHotspots: 0,
          totalIssues: 166,
        },
        after: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-21T06:00:00Z",
          debtMinutes: 585,
          bugs: 87,
          vulnerabilities: 1,
          codeSmells: 76,
          securityHotspots: 0,
          totalIssues: 164,
        },
      },
      events,
    });
    const standaloneHtml = buildMorningNewspaperHtml(
      vm,
      (file) => embedded[file] ?? `./newspaper/${file}`
    );
    expect(standaloneHtml).toContain("<!doctype html>");
    expect(standaloneHtml).toContain("SRINJOY356_DARKREADER");
    expect(standaloneHtml).toContain("166 → 164");
    expect(standaloneHtml).toContain("data:image/jpeg;base64,");
    expect(standaloneHtml).toContain("./newspaper/office.jpg");
    expect(standaloneHtml).toContain("All the Fixes That Fit to Merge");
    expect(standaloneHtml).toContain("THE BOUNCER FUNNEL");
    expect(standaloneHtml).toContain("THANK YOU FOR SHOPPING EGGHEAD");
    expect(standaloneHtml).toContain("Corrections &amp; Clarifications");
    expect(standaloneHtml).toContain("WHAT WENT WRONG (HONEST FAILURE LOG)");
    expect(standaloneHtml).toContain("HEADLINE OUTCOMES");
    expect(standaloneHtml).toContain("DEBT &amp; ECONOMICS");

    const fullHtml = buildMorningNewspaperHtml(
      vm,
      (file) => embedded[file] ?? (file.startsWith("./") ? file : `./newspaper/${file}`),
      { reportData: report.reportData, nightEdition: true }
    );
    expect(fullHtml).toContain("is-night-edition");
    expect(fullHtml).toContain("MORNING VOICE BRIEFING");
    expect(fullHtml).toContain("SUNDAY FUNNIES: THE NIGHT SHIFT");
    expect(fullHtml).toContain("MIDNIGHT BROADSHEET INK EDITION");
    expect(fullHtml).toContain("Published by Vegapunk");

    const fullMarkdown = buildMorningNewspaperMarkdown(vm, report);
    expect(fullMarkdown).toContain("# EGGHEAD MORNING NEWSPAPER");
    expect(fullMarkdown).toContain("### Five-Line Shift Ledger Summary");
    expect(fullMarkdown).toContain("### Scoreboard & Stats");
    expect(fullMarkdown).toContain("### Corrections, Obituaries & Newsroom Wire");
    expect(fullMarkdown).toContain("### The Bouncer Funnel");
    expect(fullMarkdown).toContain("### Egghead Compute Mart — Ledger Thermal Receipt");
    expect(fullMarkdown).toContain("### Wanted: Toughest Rejected Fixes");
    expect(fullMarkdown).toContain("### Satellite Columnists");
    expect(fullMarkdown).toContain("### Morning Voice Briefing");
    expect(fullMarkdown).toContain("### Sunday Funnies: The Night Shift (6-Panel Comic Script)");
    expect(fullMarkdown).toContain("## Headline Numbers");
    expect(fullMarkdown).toContain("## WHAT WENT WRONG");
    expect(fullMarkdown).toContain("## Evidence Badges (Merged Fixes)");
  });

  it("enforces zero-number guard on all columnist quips and renders deadpan newsroom modules", () => {
    const events = loadFixtureEvents();
    const report = generateMorningReport(events);

    for (const [agent, pool] of Object.entries(DEADPAN_COLUMNIST_QUIPS)) {
      for (const variant of [pool.active, pool.calm, pool.standby]) {
        expect(isCompliantSatelliteNote(variant, report.summary), `${agent}: ${variant}`).toBe(true);
      }
    }

    const segments = splitRedactedSegments("Path [LOCAL_PATH] leaked [REDACTED_TOKEN] end");
    expect(segments.filter((s) => s.kind === "redact")).toHaveLength(2);

    const richNewsEvents = [
      ...events,
      {
        v: 1 as const,
        id: "news:VP-CONF:issue_rejected:1",
        seq: 1400,
        ts: "2026-12-21T04:10:00Z",
        shiftId: "night-news",
        agent: "pythagoras" as const,
        type: "issue_rejected" as const,
        issueKey: "VP-CONF",
        state: "REJECTED" as const,
        message: "fixer_completed: Fixed cleanly at [LOCAL_PATH]; retrying in 0s [fallback nvidia/nemotron -> ollama/qwen3.5:9b: stderr]",
        data: { gate: { gateId: "scope_ok", status: "FAIL" } },
      },
      {
        v: 1 as const,
        id: "news:VP-SCOPE:gate_result:1",
        seq: 1401,
        ts: "2026-12-21T04:11:00Z",
        shiftId: "night-news",
        agent: "pythagoras" as const,
        type: "gate_result" as const,
        issueKey: "VP-SCOPE",
        message: "Gate scope_ok failed",
        data: { gate: { gateId: "scope_ok", status: "FAIL", reason: "Stray temp_bytes.txt modified" } },
      },
      {
        v: 1 as const,
        id: "news:VP-REV:rollback:1",
        seq: 1402,
        ts: "2026-12-21T04:15:00Z",
        shiftId: "night-news",
        agent: "atlas" as const,
        type: "rollback" as const,
        issueKey: "VP-REV",
        state: "ROLLED_BACK" as const,
        message: "Main CI failed after merge; reverted PR",
      },
      {
        v: 1 as const,
        id: "news:VP-CRASH:crash_detected:1",
        seq: 1403,
        ts: "2026-12-21T04:16:00Z",
        shiftId: "night-news",
        agent: "system" as const,
        type: "crash_detected" as const,
        issueKey: "VP-CRASH",
        message: "Daemon heartbeat stale after SIGKILL",
      },
    ];

    const newsHtml = renderToStaticMarkup(
      <ReportScreen
        events={richNewsEvents}
        sonarEvidence={{
          before: {
            projectKey: "srinjoy356_darkreader",
            capturedAt: "2026-12-21T00:00:00Z",
            debtMinutes: 595,
            bugs: 88,
            vulnerabilities: 1,
            codeSmells: 77,
            securityHotspots: 0,
            totalIssues: 166,
          },
          after: {
            projectKey: "srinjoy356_darkreader",
            capturedAt: "2026-12-21T06:00:00Z",
            debtMinutes: 585,
            bugs: 87,
            vulnerabilities: 1,
            codeSmells: 76,
            securityHotspots: 0,
            totalIssues: 164,
          },
        }}
        satelliteNotes={null}
      />
    );
    expect(newsHtml).toContain("five-line-summary");
    expect(newsHtml).toContain("Corrections &amp; Clarifications");
    expect(newsHtml).toContain("would like a word");
    expect(newsHtml).toContain("Obituary: VP-REV");
    expect(newsHtml).toContain("Award: Most Confident Claim");
    expect(newsHtml).toContain("Award: Best Catch");
    expect(newsHtml).toContain("Rate-Limit Wire");
    expect(newsHtml).toContain("THE BOUNCER FUNNEL");
    expect(newsHtml).toContain("THANK YOU FOR SHOPPING EGGHEAD");
    expect(newsHtml).toContain("wanted-posters");
    expect(newsHtml).toContain("police-lineup");
    expect(newsHtml).toContain("cctv-frames");
    expect(newsHtml).toContain("mnp-redact");

    const singleSpendEvents = [
      {
        v: 1 as const,
        id: "dup:VP-1:budget_update:1",
        seq: 1,
        ts: "2026-12-21T00:10:00Z",
        shiftId: "dup-cost",
        agent: "york" as const,
        type: "budget_update" as const,
        issueKey: "VP-1",
        message: "York recorded $0.09",
        data: { usdSpent: 0.0885 },
        evidence: { costUsd: 0.0885 },
      },
      {
        v: 1 as const,
        id: "dup:VP-1:fix_produced:1",
        seq: 2,
        ts: "2026-12-21T00:10:01Z",
        shiftId: "dup-cost",
        agent: "edison" as const,
        type: "fix_produced" as const,
        issueKey: "VP-1",
        state: "REJECTED" as const,
        message: "Edison produced fix",
        evidence: { costUsd: 0.0885 },
      },
      {
        v: 1 as const,
        id: "dup:VP-2:tests_green:1",
        seq: 3,
        ts: "2026-12-21T00:11:00Z",
        shiftId: "dup-cost",
        agent: "pythagoras" as const,
        type: "gate_result" as const,
        issueKey: "VP-2",
        state: "MERGED" as const,
        message: "tests_green: pass",
        data: { gate: { gateId: "tests_green", status: "pass" } },
      },
      {
        v: 1 as const,
        id: "dup:VP-2:scope_ok:1",
        seq: 4,
        ts: "2026-12-21T00:11:01Z",
        shiftId: "dup-cost",
        agent: "pythagoras" as const,
        type: "gate_result" as const,
        issueKey: "VP-2",
        state: "MERGED" as const,
        message: "scope_ok: pass",
        data: { gate: { gateId: "scope_ok", status: "pass" } },
      },
      {
        v: 1 as const,
        id: "dup:VP-2:sonar_pr_gate:1",
        seq: 5,
        ts: "2026-12-21T00:11:02Z",
        shiftId: "dup-cost",
        agent: "pythagoras" as const,
        type: "gate_result" as const,
        issueKey: "VP-2",
        state: "MERGED" as const,
        message: "sonar_pr_gate: pass",
        data: { gate: { gateId: "sonar_pr_gate", status: "pass" } },
      },
    ];
    const dedupVm = buildMorningNewspaperViewModel({
      report: generateMorningReport(singleSpendEvents),
      satellites: [],
      sonarEvidence: null,
      events: singleSpendEvents,
    });
    expect(dedupVm.thermalReceipt.items[0]?.amount).toBe("$0.09");
    expect(dedupVm.thermalReceipt.totalUsd).toBe("$0.09");
    expect(dedupVm.dispatchLabel).toBe("LEDGER-PROVENANCED DISPATCH");
    expect(dedupVm.shiftTimeLabel).toBe("00:10:00 – 00:11:02 (LIVE)");
    expect(dedupVm.bouncerFunnel.find((s) => s.label === "Merged Inside")?.count).toBe(1);

    const endedWindowEvents = [
      {
        v: 1 as const,
        id: "win:shift:start:1",
        seq: 1,
        ts: "2026-12-21T05:55:22+05:30",
        shiftId: "win-shift",
        agent: "system" as const,
        type: "shift_started" as const,
        message: "Shift started",
      },
      {
        v: 1 as const,
        id: "win:shift:end:2",
        seq: 2,
        ts: "2026-12-21T19:32:53+05:30",
        shiftId: "win-shift",
        agent: "system" as const,
        type: "shift_ended" as const,
        message: "Shift ended",
      },
    ];
    const endedReport = generateMorningReport(endedWindowEvents);
    const endedVm = buildMorningNewspaperViewModel({
      report: endedReport,
      satellites: [],
      sonarEvidence: null,
      events: endedWindowEvents,
    });
    expect(endedVm.shiftTimeLabel).toBe("05:55:22 – 19:32:53");
    const endedHtml = buildMorningNewspaperHtml(endedVm, (f) => `./newspaper/${f}`, {
      reportData: endedReport.reportData,
    });
    expect(endedHtml).toContain("05:55:22 – 19:32:53");
    const endedMd = buildMorningNewspaperMarkdown(endedVm, endedReport);
    expect(endedMd).toContain("05:55:22 – 19:32:53");

    const overnightVm = buildMorningNewspaperViewModel({
      report: generateMorningReport([
        {
          v: 1 as const,
          id: "ov:start:1",
          seq: 1,
          ts: "2026-12-22T23:45:00+05:30",
          shiftId: "ov-shift",
          agent: "system" as const,
          type: "shift_started" as const,
          message: "Shift started",
        },
        {
          v: 1 as const,
          id: "ov:end:2",
          seq: 2,
          ts: "2026-12-23T06:15:10+05:30",
          shiftId: "ov-shift",
          agent: "system" as const,
          type: "shift_ended" as const,
          message: "Shift ended",
        },
      ]),
      satellites: [],
      sonarEvidence: null,
      events: [],
    });
    expect(overnightVm.shiftTimeLabel).toContain("23:45:00");
    expect(overnightVm.shiftTimeLabel).toContain("06:15:10");
  });

  it("renders empty-state views cleanly without crashing", async () => {
    const emptyState = foldLedger([]);

    expect(renderToStaticMarkup(<IssuesScreen cityState={emptyState} />)).toContain(
      "No issues folded from ledger yet."
    );
    expect(
      renderToStaticMarkup(
        <GatesMetricsScreen cityState={emptyState} onOpenReport={() => undefined} />
      )
    ).toContain("No gate evaluations recorded yet.");
    expect(
      renderToStaticMarkup(
        <ReportScreen events={[]} sonarEvidence={null} satelliteNotes={null} />
      )
    ).toContain("No rejections, rollbacks, or crashes recorded this shift.");
    expect(renderToStaticMarkup(<AgentHeadThumb agentId="system" />)).toContain("./assets/icon.png");
    expect(renderToStaticMarkup(<AgentHeadThumb agentId="custom-agent" />)).toContain("#00d9ff");

    let exportedSvg = "";
    let exportedPngShift = "";
    triggerComicSvgExport("<svg/>", "s-exp", (svg) => {
      exportedSvg = svg;
    });
    expect(exportedSvg).toBe("<svg/>");
    triggerComicSvgExport("<svg/>", "s-exp");

    await triggerComicPngExport("<svg/>", "s-exp", (_svg, id) => {
      exportedPngShift = id;
    });
    expect(exportedPngShift).toBe("s-exp");
    await triggerComicPngExport("<svg/>", "s-exp");

    const comicOnlyHtml = renderToStaticMarkup(<ComicStrip reportData={buildReportData([])} />);
    expect(comicOnlyHtml).toContain("comic-strip-section");
    expect(comicOnlyHtml).toContain("EXPORT PNG");
    expect(comicOnlyHtml).not.toContain("SIMULATED");

    expect(readPanelCopy(null)).toBeNull();
    expect(
      readPanelCopy({
        caption: "LINE & <TAG>",
        balloons: ["HELLO", { text: "WORLD" }],
      })
    ).toEqual({
      caption: "LINE & <TAG>",
      bubbles: ["HELLO", "WORLD"],
    });
    const vintageSvg = renderVintageComicSvg(
      {
        shiftId: "night-test",
        editionDate: "2026-12-22",
        provenance: "LEDGER PROVENANCE: ev-1",
        hasSynthetic: false,
        panels: [
          { caption: "3 CANDIDATES ENTERED", bubbles: ["OPEN"] },
          { caption: "SECOND BEAT", bubbles: ["A", "B"] },
          { caption: "THIRD BEAT", bubbles: ["C"] },
          { caption: "FOURTH BEAT", bubbles: ["D", "E"] },
          { caption: "REVERTED AaKIaQdnv2", bubbles: ["REVERT"] },
          { caption: "2 MERGED SAFELY", bubbles: ["DAWN"] },
        ],
      },
      "3x2"
    );
    expect(vintageSvg).toContain("R.I.P.");
    expect(vintageSvg).toContain("AaKIaQdn");
    expect(vintageSvg).toContain("2/3 MERGED");
    expect(vintageSvg).not.toContain("SIMULATED");
    const vintageMobile = renderVintageComicSvg(
      {
        shiftId: "shift demo",
        editionDate: "2026-12-22",
        provenance: "LEDGER",
        hasSynthetic: true,
        panels: [
          { caption: "A", bubbles: ["1"] },
          { caption: "B", bubbles: ["2"] },
          { caption: "C", bubbles: ["3"] },
          { caption: "D", bubbles: ["4"] },
          { caption: "E", bubbles: [] },
          { caption: "VERY LONG CAPTION WORD BY WORD ".repeat(3), bubbles: ["6"] },
        ],
      },
      "1x6"
    );
    expect(vintageMobile).toContain("SIMULATED");
    expect(vintageMobile).toContain("EXTRA");

    const nightComicSvg = renderVintageComicSvg(
      {
        shiftId: "night-test",
        editionDate: "2026-12-22",
        provenance: "LEDGER",
        hasSynthetic: false,
        panels: [
          { caption: "3 CANDIDATES ENTERED", bubbles: ["OPEN"] },
          { caption: "SECOND BEAT", bubbles: ["A"] },
          { caption: "THIRD BEAT", bubbles: ["C"] },
          { caption: "FOURTH BEAT", bubbles: ["D"] },
          { caption: "FIFTH BEAT", bubbles: ["E"] },
          { caption: "2 MERGED SAFELY", bubbles: ["2 MERGED"] },
        ],
      },
      "3x2",
      true
    );
    expect(nightComicSvg).toContain("#0f172a");
    expect(nightComicSvg).toContain("#151e30");
    const nightComicHtml = renderToStaticMarkup(
      <ComicStrip reportData={buildReportData([])} nightEdition={true} />
    );
    expect(nightComicHtml).toContain("MIDNIGHT BROADSHEET INK EDITION");

    const voiceUnavailableHtml = renderToStaticMarkup(
      <VoiceBriefingPlayer reportData={buildReportData([])} speechAvailableOverride={false} />
    );
    expect(voiceUnavailableHtml).toContain("voice-briefing-section");
    expect(voiceUnavailableHtml).toContain("Audio playback unavailable in this browser");
    expect(voiceUnavailableHtml).not.toContain("voice-play-btn");
    expect(voiceUnavailableHtml).toContain("voice-transcript-list");

    const voiceAvailableHtml = renderToStaticMarkup(
      <VoiceBriefingPlayer
        reportData={buildReportData(loadFixtureEvents())}
        speechAvailableOverride={true}
        initialPlaybackState="playing"
        initialActiveIndex={1}
      />
    );
    expect(voiceAvailableHtml).toContain("voice-play-btn");
    expect(voiceAvailableHtml).toContain("RESTART BRIEFING");
    expect(voiceAvailableHtml).toContain("voice-pause-btn");
    expect(voiceAvailableHtml).toContain("voice-stop-btn");
    expect(voiceAvailableHtml).toContain("mnp-voice-row is-active");
    expect(voiceAvailableHtml).toContain("SIMULATED");

    const voicePausedHtml = renderToStaticMarkup(
      <VoiceBriefingPlayer
        reportData={buildReportData([])}
        speechAvailableOverride={true}
        initialPlaybackState="paused"
      />
    );
    expect(voicePausedHtml).toContain("RESUME BRIEFING");
    expect(resolveVoicePlayButtonLabel("idle")).toBe("PLAY BRIEFING");
    expect(resolveVoicePlayButtonLabel("paused")).toBe("RESUME BRIEFING");
    expect(resolveVoicePlayButtonLabel("playing")).toBe("RESTART BRIEFING");

    let stoppedPrev = false;
    let startedIdx = -1;
    let resetCalls = 0;
    const ctrl = beginVoicePlaybackSession({
      lines: [],
      previousController: {
        pause: () => undefined,
        resume: () => undefined,
        stop: () => {
          stoppedPrev = true;
        },
      },
      playImpl: (_lines, cb) => {
        cb.onLineStart?.(0);
        cb.onDone?.();
        return { pause: () => undefined, resume: () => undefined, stop: () => undefined };
      },
      onLineStart: (idx) => {
        startedIdx = idx;
      },
      onReset: () => {
        resetCalls += 1;
      },
    });
    expect(ctrl).toBeDefined();
    expect(stoppedPrev).toBe(true);
    expect(startedIdx).toBe(0);
    expect(resetCalls).toBe(1);

    let mockState: "idle" | "playing" | "paused" = "idle";
    let mockActive: number | null = null;
    let mockCtrl: { pause: () => void; resume: () => void; stop: () => void } | null = null;
    let resumed = false;
    performVoiceControlAction({
      action: "play",
      speechAvailable: false,
      playbackState: mockState,
      lines: [],
      controller: mockCtrl,
      setController: (c) => { mockCtrl = c; },
      setPlaybackState: (s) => { mockState = s; },
      setActiveIndex: (i) => { mockActive = i; },
    });
    expect(mockState).toBe("idle");

    performVoiceControlAction({
      action: "play",
      speechAvailable: true,
      playbackState: mockState,
      lines: [],
      controller: mockCtrl,
      playImpl: () => ({
        pause: () => undefined,
        resume: () => { resumed = true; },
        stop: () => undefined,
      }),
      setController: (c) => { mockCtrl = c; },
      setPlaybackState: (s) => { mockState = s; },
      setActiveIndex: (i) => { mockActive = i; },
    });
    expect(mockState).toBe("playing");
    expect(mockActive).toBe(0);

    performVoiceControlAction({
      action: "pause",
      speechAvailable: true,
      playbackState: mockState,
      lines: [],
      controller: mockCtrl,
      setController: (c) => { mockCtrl = c; },
      setPlaybackState: (s) => { mockState = s; },
      setActiveIndex: (i) => { mockActive = i; },
    });
    expect(mockState).toBe("paused");

    performVoiceControlAction({
      action: "play",
      speechAvailable: true,
      playbackState: mockState,
      lines: [],
      controller: mockCtrl,
      setController: (c) => { mockCtrl = c; },
      setPlaybackState: (s) => { mockState = s; },
      setActiveIndex: (i) => { mockActive = i; },
    });
    expect(resumed).toBe(true);
    expect(mockState).toBe("playing");

    performVoiceControlAction({
      action: "stop",
      speechAvailable: true,
      playbackState: mockState,
      lines: [],
      controller: mockCtrl,
      setController: (c) => { mockCtrl = c; },
      setPlaybackState: (s) => { mockState = s; },
      setActiveIndex: (i) => { mockActive = i; },
    });
    expect(mockState).toBe("idle");
    expect(mockActive).toBeNull();
  });

  it("projects distinct real-time ledger scenes in CCTV blackout frames instead of static office.jpg", () => {
    const events = [
      {
        v: 1 as const,
        id: "cctv:shift_started",
        seq: 1,
        ts: "2026-12-21T01:00:00Z",
        shiftId: "cctv-test",
        agent: "shaka" as const,
        type: "shift_started" as const,
        message: "Shift started",
      },
      {
        v: 1 as const,
        id: "cctv:fix_started",
        seq: 2,
        ts: "2026-12-21T01:02:00Z",
        shiftId: "cctv-test",
        agent: "edison" as const,
        type: "fix_started" as const,
        issueKey: "VP-CCTV-1",
        state: "FIXING" as const,
        message: "Edison fixing VP-CCTV-1",
      },
      {
        v: 1 as const,
        id: "cctv:crash_1",
        seq: 3,
        ts: "2026-12-21T01:03:00Z",
        shiftId: "cctv-test",
        agent: "system" as const,
        type: "crash_detected" as const,
        issueKey: "VP-CCTV-1",
        message: "Outage detected during step fix",
        data: { step: "fix" },
      },
      {
        v: 1 as const,
        id: "cctv:step_verify",
        seq: 4,
        ts: "2026-12-21T01:04:00Z",
        shiftId: "cctv-test",
        agent: "pythagoras" as const,
        type: "step_started" as const,
        issueKey: "VP-CCTV-2",
        message: "Step verify started",
        data: { step: "verify" },
      },
      {
        v: 1 as const,
        id: "cctv:retry_2",
        seq: 5,
        ts: "2026-12-21T01:05:00Z",
        shiftId: "cctv-test",
        agent: "system" as const,
        type: "step_retried_after_crash" as const,
        issueKey: "VP-CCTV-2",
        message: "Picked up VP-CCTV-2 at step verify (superstep 5) after crash",
        data: { step: "verify" },
      },
    ];

    const vm = buildMorningNewspaperViewModel({
      report: generateMorningReport(events),
      satellites: buildReportSatelliteCards(events, null),
      sonarEvidence: null,
      events,
    });
    expect(vm.cctvFrames).toHaveLength(2);
    expect(vm.cctvFrames[0]?.seq).toBe(3);
    expect(vm.cctvFrames[1]?.seq).toBe(5);
    expect(vm.cctvFrames[0]?.cameraLabel).not.toBe(vm.cctvFrames[1]?.cameraLabel);
    expect(vm.cctvFrames[0]?.isBlackout).toBe(true);
    expect(vm.cctvFrames[1]?.isBlackout).toBe(false);
    expect(vm.cctvFrames[0]?.actors).toHaveLength(6);

    const html = renderToStaticMarkup(
      <ReportScreen
        events={events}
        sonarEvidence={null}
        satelliteNotes={null}
        initialDeliveryPhase="delivered"
      />
    );
    const cctvStart = html.indexOf('data-testid="cctv-frames"');
    const cctvEnd = html.indexOf("</section>", cctvStart);
    const cctvMarkup = html.slice(cctvStart, cctvEnd);
    expect(cctvMarkup).toContain("cctv-stage");
    expect(cctvMarkup).toContain("cctv-map");
    expect(cctvMarkup).toContain("cctv-actor");
    expect(cctvMarkup).toContain("./assets/office/office_full_map.png");
    expect(cctvMarkup).not.toContain("./newspaper/office.jpg");

    const cctvReport = generateMorningReport(events);
    const cctvStandaloneHtml = buildMorningNewspaperHtml(
      vm,
      (file) => (file.startsWith("./") ? file : `./newspaper/${file}`),
      { reportData: cctvReport.reportData }
    );
    expect(cctvStandaloneHtml).toContain("SECURITY CAMERA LOG (BLACKOUT MOMENTS)");
    expect(cctvStandaloneHtml).toContain("cctv-stage");
    const cctvMd = buildMorningNewspaperMarkdown(vm, cctvReport);
    expect(cctvMd).toContain("### Security Camera Log (Blackout Moments)");
    expect(cctvMd).toContain("VP-CCTV-1");
  });

  it("groups many issue drones inside Punk Records into 2 visible pills + overflow count button", () => {
    const events = Array.from({ length: 8 }, (_, idx) => ({
      seq: idx + 1,
      ts: `2026-12-21T00:00:0${idx}Z`,
      type: "step_started",
      step: "record",
      issue: `AaKUUrLongIssueKey_${idx + 1}`,
    }));
    const html = renderToStaticMarkup(<EggheadCity events={events} nightMode />);
    expect(html).toContain('data-testid="room-drones-server"');
    expect(html).toContain('data-testid="issue-drone-AaKUUrLongIssueKey_7"');
    expect(html).toContain('data-testid="issue-drone-AaKUUrLongIssueKey_8"');
    expect(html).not.toContain('data-testid="issue-drone-AaKUUrLongIssueKey_1"');
    expect(html).toContain('data-testid="room-drones-more-server"');
    expect(html).toContain("+6 MORE · 8 ISSUES");
  });
});
