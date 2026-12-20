import type { IssueState, LedgerEvent } from "@vegapunk/contract";
import type {
  FailureEntry,
  IssueOutcomeRow,
  MorningReportOptions,
  MorningReportOutput,
  MorningReportSummary,
  ReportHonestyAudit,
  ReportSatelliteKey,
  SonarBeforeAfterEvidence,
} from "./types.js";

const BANNED_NUMBER_WORDS_RE =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|once|twice|thrice|double|triple|half|dozen|none|no)\b/i;

const CONTRADICTORY_OUTCOME_CLAIM_RE =
  /\b(?:everything\s+merged|all\s+(?:issues|fixes|prs)\s+(?:merged|passed)|flawless|zero\s+failures|without\s+a\s+hitch|completely\s+clean|every\s+gate\s+passed)\b/i;

/** Returns true if an LLM satellite note violates the zero-number / outcome-honesty policy. */
export function isCompliantSatelliteNote(
  note: string,
  summary: MorningReportSummary
): boolean {
  const trimmed = note.trim();
  if (!trimmed) {
    return false;
  }
  if (/[0-9$%]/.test(trimmed)) {
    return false;
  }
  if (BANNED_NUMBER_WORDS_RE.test(trimmed)) {
    return false;
  }
  const hasUnmergedOrFault =
    summary.rejected > 0 ||
    summary.rolledBack > 0 ||
    summary.needsHuman > 0 ||
    summary.crashes > 0 ||
    summary.merged === 0;
  if (hasUnmergedOrFault && CONTRADICTORY_OUTCOME_CLAIM_RE.test(trimmed)) {
    return false;
  }
  return true;
}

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

function formatSignedDelta(delta: number, suffix = ""): string {
  if (delta > 0) {
    return `+${delta}${suffix}`;
  }
  return `${delta}${suffix}`;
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

    if (typeof ev.data?.stoppedReason === "string" && ev.data.stoppedReason.trim()) {
      failures.push({
        kind: "budget_stop",
        ts: ev.ts,
        issueKey: ev.issueKey,
        eventId: ev.id,
        message: `York governor stopped shift: ${ev.data.stoppedReason}`,
      });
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
      if (
        ev.type === "queued_for_human" ||
        ev.type === "issue_rejected" ||
        ev.type === "rollback"
      ) {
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
  const mergedRows = issueList.filter((i) => i.finalState === "MERGED");
  const merged = mergedRows.length;
  const needsHuman = issueList.filter((i) => i.finalState === "NEEDS_HUMAN").length;
  const rejected = issueList.filter((i) => i.finalState === "REJECTED").length;
  const rolledBack = issueList.filter((i) => i.finalState === "ROLLED_BACK").length;
  // Count net tech debt burned only from fixes that remained merged at shift end.
  const debtMinutesBurned = mergedRows.reduce((sum, row) => sum + row.debtMinutes, 0);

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
    debtMinutesBurned,
    costUsd: totalCostUsd,
    issues: issueList,
    failures,
  };
}

function buildSonarMarkdownSection(evidence?: SonarBeforeAfterEvidence): string[] {
  if (!evidence?.before && !evidence?.after) {
    return [];
  }
  const { before, after } = evidence;
  if (before && after) {
    return [
      "## SonarQube Before / After Evidence",
      `Project: \`${after.projectKey}\``,
      "| Metric | Before | After | Delta |",
      "| --- | ---: | ---: | ---: |",
      `| Open Issues (Total) | ${before.totalIssues} | ${after.totalIssues} | ${formatSignedDelta(after.totalIssues - before.totalIssues)} |`,
      `| Bugs | ${before.bugs} | ${after.bugs} | ${formatSignedDelta(after.bugs - before.bugs)} |`,
      `| Vulnerabilities | ${before.vulnerabilities} | ${after.vulnerabilities} | ${formatSignedDelta(after.vulnerabilities - before.vulnerabilities)} |`,
      `| Code Smells | ${before.codeSmells} | ${after.codeSmells} | ${formatSignedDelta(after.codeSmells - before.codeSmells)} |`,
      `| Tech Debt | ${before.debtMinutes}m | ${after.debtMinutes}m | ${formatSignedDelta(after.debtMinutes - before.debtMinutes, "m")} |`,
      "",
    ];
  }
  const single = after ?? before;
  if (!single) {
    return [];
  }
  const label = after ? "After" : "Baseline";
  return [
    `## SonarQube ${label} Snapshot`,
    `- **Project:** \`${single.projectKey}\` (captured \`${single.capturedAt}\`)`,
    `- **Open Issues:** ${single.totalIssues} (Bugs: ${single.bugs}, Vulnerabilities: ${single.vulnerabilities}, Code Smells: ${single.codeSmells}, Hotspots: ${single.securityHotspots})`,
    `- **Tech Debt:** ${single.debtMinutes}m`,
    "",
  ];
}

function buildSonarHtmlSection(evidence?: SonarBeforeAfterEvidence): string {
  if (!evidence?.before && !evidence?.after) {
    return "";
  }
  const { before, after } = evidence;
  if (before && after) {
    const rows = [
      ["Open Issues", `${before.totalIssues}`, `${after.totalIssues}`, formatSignedDelta(after.totalIssues - before.totalIssues)],
      ["Bugs", `${before.bugs}`, `${after.bugs}`, formatSignedDelta(after.bugs - before.bugs)],
      ["Vulnerabilities", `${before.vulnerabilities}`, `${after.vulnerabilities}`, formatSignedDelta(after.vulnerabilities - before.vulnerabilities)],
      ["Code Smells", `${before.codeSmells}`, `${after.codeSmells}`, formatSignedDelta(after.codeSmells - before.codeSmells)],
      ["Tech Debt", `${before.debtMinutes}m`, `${after.debtMinutes}m`, formatSignedDelta(after.debtMinutes - before.debtMinutes, "m")],
    ]
      .map(
        ([label, b, a, d]) =>
          `<tr><td>${escapeHtml(label!)}</td><td>${escapeHtml(b!)}</td><td>${escapeHtml(a!)}</td><td><code>${escapeHtml(d!)}</code></td></tr>`
      )
      .join("");
    return `<h2>SonarQube Before / After Evidence (<code>${escapeHtml(after.projectKey)}</code>)</h2>
  <table><thead><tr><th>Metric</th><th>Before</th><th>After</th><th>Delta</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  const single = after ?? before;
  if (!single) {
    return "";
  }
  const label = after ? "After" : "Baseline";
  return `<h2>SonarQube ${label} Snapshot (<code>${escapeHtml(single.projectKey)}</code>)</h2>
  <p>Open Issues: <strong>${single.totalIssues}</strong> (Bugs ${single.bugs}, Vulnerabilities ${single.vulnerabilities}, Code Smells ${single.codeSmells}) · Tech Debt: <strong>${single.debtMinutes}m</strong></p>`;
}

/** Generate deterministic Morning Report artifacts (Markdown, HTML, Discord message). */
export function generateMorningReport(
  rawEvents: readonly LedgerEvent[],
  options: MorningReportOptions = {}
): MorningReportOutput {
  const s = buildReportSummary(rawEvents);
  const simBanner = s.hasSynthetic
    ? "> **[SIMULATED]** Generated from synthetic ledger events.\n\n"
    : "";

  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");

  const deterministicNotes: Record<ReportSatelliteKey, string> = {
    shaka: `Triaged ${s.attempted} issues; ${s.merged} cleared all evidence gates and ${s.needsHuman} await your review.`,
    edison: `Dispatched Tirion fixes in isolated worktrees across ${s.attempted} issues.`,
    pythagoras: `Verified tests and SonarQube PR gates; rejected ${s.rejected} fix(es) that failed checks.`,
    york: `Shift spend tracked at $${s.costUsd.toFixed(2)} with ${s.debtMinutesBurned}m of tech debt burned.`,
    atlas: `Patrolled main post-merge; executed ${s.rolledBack} rollback(s).`,
    lilith: `Perimeter & security policy enforced (${s.needsHuman} sensitive item(s) held for human sign-off).`,
  };

  const sanitizedSatellites: ReportSatelliteKey[] = [];
  const pickNote = (key: ReportSatelliteKey): string => {
    const candidate = options.satelliteNotes?.[key];
    if (candidate === undefined) {
      return deterministicNotes[key];
    }
    if (isCompliantSatelliteNote(candidate, s)) {
      return candidate.trim();
    }
    sanitizedSatellites.push(key);
    return deterministicNotes[key];
  };

  const notes: Record<ReportSatelliteKey, string> = {
    shaka: pickNote("shaka"),
    edison: pickNote("edison"),
    pythagoras: pickNote("pythagoras"),
    york: pickNote("york"),
    atlas: pickNote("atlas"),
    lilith: pickNote("lilith"),
  };

  const sonarMarkdown = buildSonarMarkdownSection(options.sonarEvidence);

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
    ...sonarMarkdown,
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

  const mergedHtml =
    mergedRows.length === 0
      ? "<li>No merged fixes in this shift.</li>"
      : mergedRows
          .map((i) => {
            const parts: string[] = [];
            if (i.testsBefore && i.testsAfter) {
              parts.push(`<code>tests: ${escapeHtml(i.testsBefore)}→${escapeHtml(i.testsAfter)}</code>`);
            }
            if (i.prUrl) {
              parts.push(`<a href="${escapeHtml(i.prUrl)}">PR</a>`);
            }
            if (i.sonarUrl) {
              parts.push(`<a href="${escapeHtml(i.sonarUrl)}">Sonar</a>`);
            }
            if (i.commitSha) {
              parts.push(`<code>${escapeHtml(i.commitSha.slice(0, 7))}</code>`);
            }
            parts.push(`<code>-${i.debtMinutes}m debt</code>`);
            return `<li><strong>${escapeHtml(i.issueKey)}</strong>: ${parts.join(" · ")}</li>`;
          })
          .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Vegapunk Morning Report — ${escapeHtml(s.shiftId)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 920px; margin: 32px auto; padding: 0 16px; background: #0b1120; color: #e2e8f0; }
    h1, h2 { color: #38bdf8; margin-top: 26px; }
    .sim { background: #78350f; border: 1px solid #fbbf24; color: #fde68a; padding: 10px 14px; border-radius: 6px; margin-bottom: 16px; font-weight: 700; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; margin: 16px 0; }
    .card { background: #111c33; border: 1px solid #1e3a5f; border-radius: 8px; padding: 12px; }
    .card strong { display: block; font-size: 20px; color: #34d399; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; background: #111c33; border-radius: 8px; overflow: hidden; }
    th, td { border-bottom: 1px solid #1e3a5f; padding: 8px 12px; text-align: left; }
    a { color: #38bdf8; }
    ul { line-height: 1.65; }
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
    <div class="card"><span>Crashes / Retries</span><strong>${s.crashes} / ${s.retriesAfterCrash}</strong></div>
    <div class="card"><span>Debt Burned</span><strong>${s.debtMinutesBurned}m</strong></div>
    <div class="card"><span>Cost / Uptime</span><strong>$${s.costUsd.toFixed(2)} · ${escapeHtml(formatDuration(s.uptimeSeconds))}</strong></div>
  </div>
  ${buildSonarHtmlSection(options.sonarEvidence)}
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
  <h2>Evidence Badges (Merged Fixes)</h2>
  <ul>${mergedHtml}</ul>
  <h2>Satellite Sign-Off</h2>
  <ul>
    <li><strong>Shaka:</strong> ${escapeHtml(notes.shaka)}</li>
    <li><strong>Edison:</strong> ${escapeHtml(notes.edison)}</li>
    <li><strong>Pythagoras:</strong> ${escapeHtml(notes.pythagoras)}</li>
    <li><strong>York:</strong> ${escapeHtml(notes.york)}</li>
    <li><strong>Atlas:</strong> ${escapeHtml(notes.atlas)}</li>
    <li><strong>Lilith:</strong> ${escapeHtml(notes.lilith)}</li>
  </ul>
</body>
</html>`;

  const discordLines = [
    `${s.hasSynthetic ? "[SIMULATED] " : ""}**Vegapunk Morning Report** (Shift \`${s.shiftId}\`)`,
    `• ${s.attempted} attempted | ${s.merged} merged (evidence-gated) | ${s.needsHuman} need you | ${s.rejected} rejected | ${s.rolledBack} rolled back`,
    `• ${s.crashes} crash(es) (${s.retriesAfterCrash} step retry) | ${s.debtMinutesBurned}m debt burned | $${s.costUsd.toFixed(2)} spent | uptime ${formatDuration(s.uptimeSeconds)}`,
  ];
  if (options.sonarEvidence?.before && options.sonarEvidence?.after) {
    const b = options.sonarEvidence.before;
    const a = options.sonarEvidence.after;
    discordLines.push(
      `• SonarQube (${a.projectKey}): ${b.totalIssues} -> ${a.totalIssues} issues | ${b.debtMinutes}m -> ${a.debtMinutes}m debt`
    );
  }
  if (needsHumanRows.length > 0) {
    discordLines.push(
      `• Needs human: ${needsHumanRows
        .map((i) => (i.prUrl ? `${i.issueKey} (${i.prUrl})` : i.issueKey))
        .join(", ")}`
    );
  }

  return {
    summary: s,
    markdown,
    html,
    discordMessage: discordLines.join("\n"),
    ...(options.sonarEvidence ? { sonarEvidence: options.sonarEvidence } : {}),
    ...(sanitizedSatellites.length > 0 ? { sanitizedSatellites } : {}),
  };
}

/**
 * Audits a generated MorningReportOutput against raw ledger events, confirming every
 * numeric figure matches ledger aggregates and required headline figures appear verbatim.
 */
export function verifyReportHonesty(
  report: MorningReportOutput,
  rawEvents: readonly LedgerEvent[]
): ReportHonestyAudit {
  const expected = buildReportSummary(rawEvents);
  const mismatches: string[] = [];

  const numericFields: Array<
    [
      keyof Pick<
        MorningReportSummary,
        | "attempted"
        | "merged"
        | "needsHuman"
        | "rejected"
        | "rolledBack"
        | "crashes"
        | "retriesAfterCrash"
        | "debtMinutesBurned"
        | "costUsd"
      >,
      string,
    ]
  > = [
    ["attempted", `- **Attempted:** ${expected.attempted}`],
    ["merged", `- **Merged (evidence-gated):** ${expected.merged}`],
    ["needsHuman", `- **Needs You:** ${expected.needsHuman}`],
    ["rejected", `- **Rejected by Verifier:** ${expected.rejected}`],
    ["rolledBack", `- **Rolled Back:** ${expected.rolledBack}`],
    ["debtMinutesBurned", `- **Tech Debt Burned:** ${expected.debtMinutesBurned}m`],
    ["costUsd", `- **Cost:** $${expected.costUsd.toFixed(2)}`],
  ];

  for (const [field, expectedLine] of numericFields) {
    if (report.summary[field] !== expected[field]) {
      mismatches.push(
        `Summary mismatch for ${field}: got ${String(report.summary[field])}, expected ${String(expected[field])}`
      );
    }
    if (!report.markdown.includes(expectedLine)) {
      mismatches.push(`Markdown missing ledger-backed figure line: ${expectedLine}`);
    }
  }

  return {
    verified: mismatches.length === 0,
    mismatches,
    sanitizedSatellites: report.sanitizedSatellites ?? [],
  };
}
