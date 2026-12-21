import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { generateMorningReport } from "@vegapunk/report";
import { foldLedger } from "../state/reducer.js";
import { buildReportSatelliteCards, parseJsonlEvents } from "./cityViewHelpers.js";
import {
  AgentHeadThumb,
  GatesMetricsScreen,
  IssuesScreen,
  LedgerScreen,
  ReportScreen,
} from "./CityScreens.js";
import {
  buildMorningNewspaperHtml,
  buildMorningNewspaperViewModel,
  loadEmbeddedNewspaperAssets,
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
    expect(walkHtml).toContain("Pythagoras is bringing the morning edition from the kiosk...");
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
    expect(openHtml).toContain("Pythagoras opens the dispatch book...");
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
    expect(deliverHtml).toContain("Delivering Morning Newspaper...");
    expect(deliverHtml).toContain("Extra! Morning Edition");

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
  });

  it("renders empty-state views cleanly without crashing", () => {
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
  });
});
