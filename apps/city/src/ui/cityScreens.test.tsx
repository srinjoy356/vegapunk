import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { foldLedger } from "../state/reducer.js";
import { parseJsonlEvents } from "./cityViewHelpers.js";
import {
  AgentHeadThumb,
  GatesMetricsScreen,
  IssuesScreen,
  LedgerScreen,
  ReportScreen,
} from "./CityScreens.js";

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
    expect(interactiveReportHtml).toContain("btn_human_approve_pr.png");
    expect(interactiveReportHtml).toContain("HUMAN APPROVE PR");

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
    expect(confirmAndErrorHtml).toContain("btn_confirm_merge.png");
    expect(confirmAndErrorHtml).toContain("btn_cancel.png");
    expect(confirmAndErrorHtml).toContain("MERGING...");
    expect(confirmAndErrorHtml).toContain("GitHub merge conflict");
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
    ).toContain("No crashes, rejections, rollbacks, or budget stops");
    expect(renderToStaticMarkup(<AgentHeadThumb agentId="system" />)).toContain("./assets/icon.png");
    expect(renderToStaticMarkup(<AgentHeadThumb agentId="custom-agent" />)).toContain("#00d9ff");
  });
});
