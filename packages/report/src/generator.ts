import type { IssueState, LedgerEvent } from "@vegapunk/contract";
import type {
  FailureEntry,
  IssueOutcomeRow,
  MorningReportOptions,
  MorningReportOutput,
  MorningReportSummary,
} from "./types.js";

function dedupeEvents(events: readonly LedgerEvent[]): LedgerEvent[] {
  const seen = new Set<string>();
  const out: LedgerEvent[] = [];
  for (const ev of events) {
    if (!seen.has(ev.id)) {
      seen.add(ev.id);
      out.push(ev);
    }
  }
  return out;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}h ${m}m ${s}s`;
}

/** Deterministically summarize a shift ledger into structured Morning Report metrics. */
export function buildReportSummary(rawEvents: readonly LedgerEvent[]): MorningReportSummary {
  const events = dedupeEvents(rawEvents);
  let shiftId = "unknown";
  let startedAt: string | null = null;
  let endedAt: string | null = null;
  let hasSynthetic = false;
  let crashes = 0;
  let retriesAfterCrash = 0;
  let totalCostUsd = 0;
  let totalDebtMinutes = 0;

  const issues = new Map<string, IssueOutcomeRow>();
  const failures: FailureEntry[] = [];

  for (const ev of events) {
    if (shiftId === "unknown") {
      shiftId = ev.shiftId;
    }
    if (ev.synthetic) {
      hasSynthetic = true;
    }
    if (ev.type === "shift_started" && !startedAt) {
      startedAt = ev.ts;
    }
    if (ev.type === "shift_ended") {
      endedAt = ev.ts;
    }
    if (ev.type === "crash_detected" || ev.type === "chaos_injected") {
      crashes += 1;
      failures.push({
        kind: "crash",
        ts: ev.ts,
        issueKey: ev.issueKey,
        eventId: ev.id,
        message: ev.message,
      });
    } else if (ev.type === "step_retried_after_crash") {
      retriesAfterCrash += 1;
      failures.push({
        kind: "step_retried",
        ts: ev.ts,
        issueKey: ev.issueKey,
        eventId: ev.id,
        message: ev.message,
      });
    }

    if (ev.type === "budget_update") {
      const usd =
        ev.evidence?.costUsd ??
        (typeof ev.data?.usdSpent === "number" ? ev.data.usdSpent : 0);
      totalCostUsd = Number((totalCostUsd + usd).toFixed(4));
    }

    if (ev.evidence?.debtMinutes) {
      totalDebtMinutes += ev.evidence.debtMinutes;
    }

    if (ev.issueKey) {
      const row = issues.get(ev.issueKey) ?? {
        issueKey: ev.issueKey,
        finalState: (ev.state ?? "QUEUED") as IssueState,
        debtMinutes: 0,
        costUsd: 0,
      };
      if (ev.state) {
        row.finalState = ev.state;
      }
      if (ev.evidence?.prUrl) row.prUrl = ev.evidence.prUrl;
      if (ev.evidence?.sonarUrl) row.sonarUrl = ev.evidence.sonarUrl;
      if (ev.evidence?.commitSha) row.commitSha = ev.evidence.commitSha;
      if (ev.evidence?.branch) row.branch = ev.evidence.branch;
      if (ev.evidence?.testsBefore) row.testsBefore = ev.evidence.testsBefore;
      if (ev.evidence?.testsAfter) row.testsAfter = ev.evidence.testsAfter;
      if (ev.evidence?.debtMinutes) row.debtMinutes += ev.evidence.debtMinutes;
      if (ev.evidence?.costUsd) {
        row.costUsd = Number((row.costUsd + ev.evidence.costUsd).toFixed(4));
      }
      if (ev.type === "queued_for_human" || ev.type === "issue_rejected" || ev.type === "rollback") {
        row.reason = ev.message;
      }
      if (ev.type === "issue_rejected") {
        failures.push({
          kind: "rejected",
          ts: ev.ts,
          issueKey: ev.issueKey,
          eventId: ev.id,
          message: ev.message,
        });
      } else if (ev.type === "rollback") {
        failures.push({
          kind: "rolled_back",
          ts: ev.ts,
          issueKey: ev.issueKey,
          eventId: ev.id,
          message: ev.message,
        });
      }
      issues.set(ev.issueKey, row);
    }
  }

  const issueList = [...issues.values()];
  const merged = issueList.filter((i) => i.finalState === "MERGED").length;
  const needsHuman = issueList.filter((i) => i.finalState === "NEEDS_HUMAN").length;
  const rejected = issueList.filter((i) => i.finalState === "REJECTED").length;
  const rolledBack = issueList.filter((i) => i.finalState === "ROLLED_BACK").length;

  const lastTs = endedAt ?? events[events.length - 1]?.ts ?? null;
  const uptimeSeconds =
    startedAt && lastTs
      ? Math.max(0, Math.floor((Date.parse(lastTs) - Date.parse(startedAt)) / 1000))
      : 0;

  return {
    shiftId,
    startedAt,
    endedAt,
    uptimeSeconds,
    hasSynthetic,
    attempted: issueList.length,
    merged,
    needsHuman,
    rejected,
    rolledBack,
    crashes,
    retriesAfterCrash,
    debtMinutesBurned: totalDebtMinutes,
    costUsd: totalCostUsd,
    issues: issueList,
    failures,
  };
}

/** Generate deterministic Morning Report artifacts (Markdown, HTML, Discord message). */
export function generateMorningReport(
  rawEvents: readonly LedgerEvent[],
  options: MorningReportOptions = {}
): MorningReportOutput {
  const s = buildReportSummary(rawEvents);
  const simBanner = s.hasSynthetic ? "> **[SIMULATED]** Generated from synthetic ledger events.\n\n" : "";

  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");

  const notes = {
    shaka:
      options.satelliteNotes?.shaka ??
      `Triaged ${s.attempted} issues; ${s.merged} cleared all evidence gates and ${s.needsHuman} await your review.`,
    edison:
      options.satelliteNotes?.edison ??
      `Dispatched Tirion fixes in isolated worktrees across ${s.attempted} issues.`,
    pythagoras:
      options.satelliteNotes?.pythagoras ??
      `Verified tests and SonarQube PR gates; rejected ${s.rejected} fix(es) that failed checks.`,
    york:
      options.satelliteNotes?.york ??
      `Shift spend tracked at $${s.costUsd.toFixed(2)} with ${s.debtMinutesBurned}m of tech debt burned.`,
    atlas:
      options.satelliteNotes?.atlas ??
      `Patrolled main post-merge; executed ${s.rolledBack} rollback(s).`,
    lilith:
      options.satelliteNotes?.lilith ??
      `Perimeter & security policy enforced (${s.needsHuman} sensitive item(s) held for human sign-off).`,
  };

  const markdown = [
    `# Vegapunk Morning Report — Shift \`${s.shiftId}\``,
    "",
    simBanner.trimEnd(),
    "## Headline Numbers",
    `- **Attempted:** ${s.attempted}`,
    `- **Merged (evidence-gated):** ${s.merged}`,
    `- **Needs You:** ${s.needsHuman}`,
    `- **Rejected by Verifier:** ${s.rejected}`,
    `- **Rolled Back:** ${s.rolledBack}`,
    `- **Crashes / Retries:** ${s.crashes} / ${s.retriesAfterCrash}`,
    `- **Tech Debt Burned:** ${s.debtMinutesBurned}m`,
    `- **Cost:** $${s.costUsd.toFixed(2)}`,
    `- **Uptime:** ${formatDuration(s.uptimeSeconds)}`,
    "",
    "## Needs You",
    needsHumanRows.length === 0
      ? "_None — no items awaiting human approval._"
      : needsHumanRows
          .map(
            (i) =>
              `- **${i.issueKey}**: ${i.prUrl ? `[PR](${i.prUrl})` : "No PR"} — ${i.reason ?? "Requires human review"}`
          )
          .join("\n"),
    "",
    "## WHAT WENT WRONG",
    s.failures.length === 0
      ? "_No rejections, rollbacks, or crashes recorded this shift._"
      : s.failures
          .map(
            (f) =>
              `- **[${f.kind.toUpperCase()}]** \`${f.ts}\` ${f.issueKey ? `(${f.issueKey}) ` : ""}${f.message} (\`${f.eventId}\`)`
          )
          .join("\n"),
    "",
    "## Evidence Badges (Merged Fixes)",
    mergedRows.length === 0
      ? "_No merged fixes in this shift._"
      : mergedRows
          .map((i) => {
            const badges = [
              i.testsBefore && i.testsAfter ? `tests: ${i.testsBefore}→${i.testsAfter}` : null,
              i.prUrl ? `[PR](${i.prUrl})` : null,
              i.sonarUrl ? `[Sonar](${i.sonarUrl})` : null,
              i.commitSha ? `commit:\`${i.commitSha.slice(0, 7)}\`` : null,
              `debt:-${i.debtMinutes}m`,
            ].filter(Boolean);
            return `- **${i.issueKey}**: ${badges.join(" | ")}`;
          })
          .join("\n"),
    "",
    "## Satellite Sign-Off",
    `- **Shaka:** ${notes.shaka}`,
    `- **Edison:** ${notes.edison}`,
    `- **Pythagoras:** ${notes.pythagoras}`,
    `- **York:** ${notes.york}`,
    `- **Atlas:** ${notes.atlas}`,
    `- **Lilith:** ${notes.lilith}`,
    "",
  ]
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Vegapunk Morning Report — ${escapeHtml(s.shiftId)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 880px; margin: 32px auto; padding: 0 16px; background: #0b1120; color: #e2e8f0; }
    h1, h2 { color: #38bdf8; }
    .sim { background: #78350f; border: 1px solid #fbbf24; color: #fde68a; padding: 10px 14px; border-radius: 6px; margin-bottom: 16px; font-weight: 700; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 16px 0; }
    .card { background: #111c33; border: 1px solid #1e3a5f; border-radius: 8px; padding: 12px; }
    .card strong { display: block; font-size: 20px; color: #34d399; }
    a { color: #38bdf8; }
    ul { line-height: 1.6; }
    code { background: #1e293b; padding: 2px 5px; border-radius: 4px; }
  </style>
</head>
<body>
  <h1>Vegapunk Morning Report — Shift <code>${escapeHtml(s.shiftId)}</code></h1>
  ${s.hasSynthetic ? '<div class="sim">SIMULATED LEDGER DATA</div>' : ""}
  <div class="grid">
    <div class="card"><span>Attempted</span><strong>${s.attempted}</strong></div>
    <div class="card"><span>Merged</span><strong>${s.merged}</strong></div>
    <div class="card"><span>Needs You</span><strong>${s.needsHuman}</strong></div>
    <div class="card"><span>Rejected</span><strong>${s.rejected}</strong></div>
    <div class="card"><span>Rolled Back</span><strong>${s.rolledBack}</strong></div>
    <div class="card"><span>Debt Burned</span><strong>${s.debtMinutesBurned}m</strong></div>
    <div class="card"><span>Cost</span><strong>$${s.costUsd.toFixed(2)}</strong></div>
  </div>
  <h2>Needs You</h2>
  <ul>${
    needsHumanRows.length === 0
      ? "<li>None</li>"
      : needsHumanRows
          .map(
            (i) =>
              `<li><strong>${escapeHtml(i.issueKey)}</strong>: ${
                i.prUrl ? `<a href="${escapeHtml(i.prUrl)}">PR</a>` : "No PR"
              } — ${escapeHtml(i.reason ?? "Requires human review")}</li>`
          )
          .join("")
  }</ul>
  <h2>WHAT WENT WRONG</h2>
  <ul>${
    s.failures.length === 0
      ? "<li>No rejections, rollbacks, or crashes recorded.</li>"
      : s.failures
          .map(
            (f) =>
              `<li><strong>[${escapeHtml(f.kind.toUpperCase())}]</strong> <code>${escapeHtml(f.ts)}</code> ${
                f.issueKey ? `(${escapeHtml(f.issueKey)}) ` : ""
              }${escapeHtml(f.message)}</li>`
          )
          .join("")
  }</ul>
</body>
</html>`;

  const discordMessage = [
    `${s.hasSynthetic ? "[SIMULATED] " : ""}**Vegapunk Morning Report** (Shift \`${s.shiftId}\`)`,
    `• ${s.attempted} attempted | ${s.merged} merged (evidence-gated) | ${s.needsHuman} need you | ${s.rejected} rejected | ${s.rolledBack} rolled back`,
    `• ${s.crashes} crash(es) (${s.retriesAfterCrash} step retry) | ${s.debtMinutesBurned}m debt burned | $${s.costUsd.toFixed(2)} spent`,
  ].join("\n");

  return { summary: s, markdown, html, discordMessage };
}
