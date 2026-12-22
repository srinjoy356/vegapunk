import { buildReportData } from "./report-data.js";
import { buildDeterministicSatelliteNotes } from "./generator.js";
import { escapeXmlText, scrubReportText, trimToSingleLine } from "./scrub.js";
import type {
  MorningReportSummary,
  ReportData,
  ReportIncidentRecord,
  ReportIssueRecord,
  ReportSatelliteKey,
  SonarBeforeAfterEvidence,
} from "./types.js";
import type { LedgerEvent } from "@vegapunk/contract";

export interface EmailDigestOutput {
  subject: string;
  html: string;
  text: string;
}

const SATELLITE_ORDER: readonly ReportSatelliteKey[] = [
  "shaka",
  "edison",
  "pythagoras",
  "lilith",
  "york",
  "atlas",
];

function safeExternalUrl(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const scrubbed = scrubReportText(raw).trim();
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(scrubbed)) {
    return null;
  }
  return scrubbed;
}

function formatDurationSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}h ${m}m`;
  }
  if (m > 0) {
    return `${m}m ${rem}s`;
  }
  return `${rem}s`;
}

function formatEditionDate(ts: string | null): string {
  if (!ts) {
    return "Date unavailable";
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) {
    return scrubReportText(ts);
  }
  return d.toISOString().slice(0, 10);
}

function buildDebtBannerText(data: ReportData): string {
  if (data.sonar.sonarMeasuredDelta !== null) {
    const sign = data.sonar.sonarMeasuredDelta >= 0 ? "-" : "+";
    return `${sign}${Math.abs(data.sonar.sonarMeasuredDelta)}m measured debt`;
  }
  return `${data.headline.debtMinutesBurned}m est. debt burned`;
}

function buildTldrLines(data: ReportData): string[] {
  const h = data.headline;
  const uptime = formatDurationSeconds(data.uptimeSeconds);
  const sonarBit =
    data.sonar.sonarMeasuredDelta !== null
      ? `Sonar measured delta ${data.sonar.sonarMeasuredDelta}m vs ${data.sonar.estimatedDebtBurned}m estimated.`
      : `Estimated tech debt burned: ${data.sonar.estimatedDebtBurned}m (Sonar delta unavailable).`;
  return [
    `Outcomes: ${h.merged}/${h.attempted} merged, ${h.needsHuman} need human review, ${h.rejected} rejected, ${h.rolledBack} rolled back.`,
    data.needsYou.length > 0
      ? `Action needed: ${data.needsYou.map((i) => scrubReportText(i.issueKey)).join(", ")}.`
      : "Action needed: 0 PRs waiting for human sign-off.",
    `Debt & cost: $${h.costUsd.toFixed(2)} spent. ${sonarBit}`,
    `Reliability: ${uptime} uptime, ${data.crashAndRetry.crashes} crash(es), ${data.crashAndRetry.retriesAfterCrash} post-crash step retries.`,
    `Incidents: ${data.incidents.length} honest incident(s) recorded in the ledger.`,
  ];
}

function renderHtmlLinkOrDash(url: string | null, label: string): string {
  if (!url) {
    return `<span style="color:#5a4e3c;">—</span>`;
  }
  return `<a href="${escapeXmlText(url)}" style="color:#84261a;text-decoration:underline;font-weight:700;">${escapeXmlText(label)}</a>`;
}

function renderIssueRowHtml(item: ReportIssueRecord, includeReason: boolean): string {
  const issueKey = escapeXmlText(scrubReportText(item.issueKey));
  const prLink = renderHtmlLinkOrDash(safeExternalUrl(item.prUrl), "PR");
  const sonarLink = renderHtmlLinkOrDash(safeExternalUrl(item.sonarUrl), "Sonar");
  const sha = item.commitSha
    ? `<code style="font-family:ui-monospace,Consolas,monospace;font-size:12px;background:#e8dcbd;padding:1px 4px;color:#24190f;">${escapeXmlText(scrubReportText(item.commitSha).slice(0, 10))}</code>`
    : `<span style="color:#5a4e3c;">—</span>`;
  const reasonCell = includeReason
    ? `<td style="padding:7px 8px;border-bottom:1px solid #cdb185;color:#4a3520;font-size:12px;">${escapeXmlText(scrubReportText(trimToSingleLine(item.reason ?? "Queued for human review.", 160)))}</td>`
    : `<td style="padding:7px 8px;border-bottom:1px solid #cdb185;color:#2d482a;font-size:12px;text-align:right;font-weight:700;">${item.debtMinutes}m</td>`;

  return [
    `<tr>`,
    `<td style="padding:7px 8px;border-bottom:1px solid #cdb185;font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:700;color:#24190f;">${issueKey}</td>`,
    `<td style="padding:7px 8px;border-bottom:1px solid #cdb185;font-size:12px;">${prLink} · ${sonarLink}</td>`,
    `<td style="padding:7px 8px;border-bottom:1px solid #cdb185;font-size:12px;">${sha}</td>`,
    reasonCell,
    `</tr>`,
  ].join("");
}

function renderIncidentRowHtml(inc: ReportIncidentRecord): string {
  const badgeColor =
    inc.kind === "crash" || inc.kind === "rolled_back" ? "#84261a" : "#4a3520";
  const keyText = inc.issueKey ? escapeXmlText(scrubReportText(inc.issueKey)) : "SHIFT";
  const reason = escapeXmlText(scrubReportText(trimToSingleLine(inc.message, 160)));
  const ts = escapeXmlText(scrubReportText(inc.ts));
  return [
    `<tr>`,
    `<td style="padding:6px 8px;border-bottom:1px solid #cdb185;font-family:ui-monospace,Consolas,monospace;font-size:11px;font-weight:700;color:${badgeColor};white-space:nowrap;">${escapeXmlText(inc.kind.toUpperCase())}</td>`,
    `<td style="padding:6px 8px;border-bottom:1px solid #cdb185;font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#24190f;white-space:nowrap;">${keyText}</td>`,
    `<td style="padding:6px 8px;border-bottom:1px solid #cdb185;font-size:12px;color:#24190f;">${reason} <span style="color:#5a4e3c;font-size:11px;">(${ts})</span></td>`,
    `</tr>`,
  ].join("");
}

function renderSonarComparisonHtml(data: ReportData): string {
  const before = data.sonar.before;
  const after = data.sonar.after;
  if (!before && !after && !data.sonar.mismatch) {
    return "";
  }

  const rows: Array<[string, number | undefined, number | undefined, string]> = [
    ["Debt Minutes", before?.debtMinutes, after?.debtMinutes, "m"],
    ["Bugs", before?.bugs, after?.bugs, ""],
    ["Vulnerabilities", before?.vulnerabilities, after?.vulnerabilities, ""],
    ["Code Smells", before?.codeSmells, after?.codeSmells, ""],
    ["Total Issues", before?.totalIssues, after?.totalIssues, ""],
  ];

  const tableRows = rows
    .map(([label, bVal, aVal, unit]) => {
      const bStr = bVal === undefined ? "—" : `${bVal}${unit}`;
      const aStr = aVal === undefined ? "—" : `${aVal}${unit}`;
      const deltaStr =
        bVal !== undefined && aVal !== undefined ? `${aVal - bVal}${unit}` : "—";
      return `<tr><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-size:12px;color:#24190f;">${escapeXmlText(label)}</td><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-size:12px;text-align:right;">${escapeXmlText(bStr)}</td><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-size:12px;text-align:right;">${escapeXmlText(aStr)}</td><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-size:12px;text-align:right;font-weight:700;">${escapeXmlText(deltaStr)}</td></tr>`;
    })
    .join("");

  const correctionsBox = data.sonar.mismatch
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px;border:2px solid #84261a;background:#f3e2d8;"><tr><td style="padding:10px 12px;font-size:12px;color:#24190f;"><strong style="color:#84261a;letter-spacing:1px;">CORRECTIONS BOX — SONAR DEBT MISMATCH:</strong> ${escapeXmlText(scrubReportText(data.sonar.mismatchDetail ?? `Estimated burned (${data.sonar.estimatedDebtBurned}m) differs from Sonar measured delta (${String(data.sonar.sonarMeasuredDelta ?? "unknown")}m).`))}</td></tr></table>`
    : "";

  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">`,
    `<tr><td style="font-family:Georgia,'Times New Roman',serif;font-size:15px;font-weight:700;letter-spacing:1px;border-bottom:2px solid #24190f;padding-bottom:4px;color:#24190f;">SONARQUBE BEFORE / AFTER EVIDENCE</td></tr>`,
    before || after
      ? `<tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cdb185;background:#f6efdc;"><tr><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Metric</th><th align="right" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Before</th><th align="right" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">After</th><th align="right" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Delta</th></tr>${tableRows}</table></td></tr>`
      : "",
    correctionsBox ? `<tr><td>${correctionsBox}</td></tr>` : "",
    `</table>`,
  ].join("");
}

function resolveNotes(
  data: ReportData,
  provided?: Record<ReportSatelliteKey, string>
): Record<ReportSatelliteKey, string> {
  const s: MorningReportSummary = data.summary;
  const defaults = buildDeterministicSatelliteNotes(s);
  return {
    shaka: scrubReportText(trimToSingleLine(provided?.shaka ?? defaults.shaka, 160)),
    edison: scrubReportText(trimToSingleLine(provided?.edison ?? defaults.edison, 160)),
    pythagoras: scrubReportText(trimToSingleLine(provided?.pythagoras ?? defaults.pythagoras, 160)),
    lilith: scrubReportText(trimToSingleLine(provided?.lilith ?? defaults.lilith, 160)),
    york: scrubReportText(trimToSingleLine(provided?.york ?? defaults.york, 160)),
    atlas: scrubReportText(trimToSingleLine(provided?.atlas ?? defaults.atlas, 160)),
  };
}

function buildPlainTextIssueLine(item: ReportIssueRecord, includeReason: boolean): string {
  const parts = [`- ${scrubReportText(item.issueKey)}`];
  const prUrl = safeExternalUrl(item.prUrl);
  const sonarUrl = safeExternalUrl(item.sonarUrl);
  if (prUrl) {
    parts.push(`PR: ${prUrl}`);
  }
  if (item.commitSha) {
    parts.push(`Commit: ${scrubReportText(item.commitSha).slice(0, 10)}`);
  }
  if (sonarUrl) {
    parts.push(`Sonar: ${sonarUrl}`);
  }
  if (includeReason) {
    parts.push(`Reason: ${scrubReportText(trimToSingleLine(item.reason ?? "Needs human review.", 160))}`);
  } else {
    parts.push(`Debt: ${item.debtMinutes}m`);
  }
  return parts.join(" | ");
}

/**
 * Builds the deterministic email digest (`subject`, single-column 600px `html`, and plain `text`)
 * exclusively from a single `ReportData` instance.
 */
export function buildEmailDigest(
  data: ReportData,
  options: { satelliteNotes?: Record<ReportSatelliteKey, string> } = {}
): EmailDigestOutput {
  const h = data.headline;
  const shiftIdSafe = scrubReportText(data.shiftId);
  const editionDate = formatEditionDate(data.endedAt ?? data.startedAt ?? null);
  const debtLabel = buildDebtBannerText(data);
  const simPrefix = data.hasSynthetic ? "[SIMULATED] " : "";
  const subject = `${simPrefix}Vegapunk Night Shift ${shiftIdSafe}: ${h.merged}/${h.attempted} merged, ${h.needsHuman} need you (${debtLabel}, $${h.costUsd.toFixed(2)})`;

  const tldr = buildTldrLines(data);
  const notes = resolveNotes(data, options.satelliteNotes);
  const uptime = formatDurationSeconds(data.uptimeSeconds);

  const simulatedHtml = data.hasSynthetic
    ? `<tr><td style="padding:8px 16px;background:#84261a;color:#f6efdc;font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:700;letter-spacing:2px;text-align:center;">SIMULATED FIXTURE EDITION — NOT REAL PRODUCTION TELEMETRY</td></tr>`
    : "";

  const headlineGrid: Array<[string, string]> = [
    ["Attempted", String(h.attempted)],
    ["Merged", String(h.merged)],
    ["Needs You", String(h.needsHuman)],
    ["Rejected", String(h.rejected)],
    ["Rolled Back", String(h.rolledBack)],
    ["Debt Burned", `${h.debtMinutesBurned}m`],
    ["Cost", `$${h.costUsd.toFixed(2)}`],
    ["Uptime", uptime],
    ["Crashes / Retries", `${data.crashAndRetry.crashes} / ${data.crashAndRetry.retriesAfterCrash}`],
  ];

  const headlineCellsHtml = headlineGrid
    .map(
      ([label, val]) =>
        `<tr><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-size:12px;color:#4a3520;">${escapeXmlText(label)}</td><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-family:ui-monospace,Consolas,monospace;font-size:13px;font-weight:700;color:#24190f;text-align:right;">${escapeXmlText(val)}</td></tr>`
    )
    .join("");

  const needsHtml =
    data.needsYou.length > 0
      ? data.needsYou.map((item) => renderIssueRowHtml(item, true)).join("")
      : `<tr><td colspan="4" style="padding:8px;font-size:12px;color:#4a3520;">Zero PRs awaiting human review.</td></tr>`;

  const mergedHtml =
    data.mergedIssues.length > 0
      ? data.mergedIssues.map((item) => renderIssueRowHtml(item, false)).join("")
      : `<tr><td colspan="4" style="padding:8px;font-size:12px;color:#4a3520;">No PRs merged in this shift.</td></tr>`;

  const incidentsHtml =
    data.incidents.length > 0
      ? data.incidents.map(renderIncidentRowHtml).join("")
      : `<tr><td colspan="3" style="padding:8px;font-size:12px;color:#4a3520;">No rejections, rollbacks, or crashes recorded this shift.</td></tr>`;

  const satellitesHtml = SATELLITE_ORDER.map(
    (sat) =>
      `<tr><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-family:ui-monospace,Consolas,monospace;font-size:11px;font-weight:700;color:#84261a;text-transform:uppercase;white-space:nowrap;">${escapeXmlText(sat)}</td><td style="padding:5px 8px;border-bottom:1px solid #cdb185;font-size:12px;color:#24190f;">${escapeXmlText(notes[sat])}</td></tr>`
  ).join("");

  const html = [
    `<!DOCTYPE html>`,
    `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeXmlText(subject)}</title></head>`,
    `<body style="margin:0;padding:16px;background:#e8dcbd;color:#24190f;font-family:Georgia,'Times New Roman',serif;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e8dcbd;"><tr><td align="center">`,
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#f6efdc;border:3px solid #24190f;">`,
    simulatedHtml,
    `<tr><td style="padding:18px 20px 12px;border-bottom:3px double #24190f;text-align:center;">`,
    `<div style="font-family:ui-monospace,Consolas,monospace;font-size:11px;letter-spacing:2px;color:#5a4e3c;">EGGHEAD MORNING GAZETTE · EDITION ${escapeXmlText(editionDate)} · SHIFT ${escapeXmlText(shiftIdSafe.toUpperCase())}</div>`,
    `<h1 style="margin:6px 0 4px;font-size:26px;line-height:1.15;letter-spacing:1px;color:#24190f;">THE NIGHT SHIFT DIGEST</h1>`,
    `<div style="font-size:13px;color:#4a3520;">Evidence-gated overnight report — nothing overrides the gate.</div>`,
    `</td></tr>`,
    `<tr><td style="padding:14px 20px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid #24190f;background:#ede3ca;">`,
    `<tr><td style="padding:8px 12px;background:#24190f;color:#f6efdc;font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:700;letter-spacing:1.5px;">5-LINE TL;DR</td></tr>`,
    `<tr><td style="padding:10px 14px;"><ol style="margin:0;padding-left:18px;font-size:13px;line-height:1.5;color:#24190f;">${tldr.map((line) => `<li style="margin-bottom:4px;">${escapeXmlText(line)}</li>`).join("")}</ol></td></tr>`,
    `</table>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">`,
    `<tr><td style="font-size:15px;font-weight:700;letter-spacing:1px;border-bottom:2px solid #24190f;padding-bottom:4px;color:#24190f;">HEADLINE NUMBERS</td></tr>`,
    `<tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cdb185;background:#f6efdc;">${headlineCellsHtml}</table></td></tr>`,
    `</table>`,
    renderSonarComparisonHtml(data),
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">`,
    `<tr><td style="font-size:15px;font-weight:700;letter-spacing:1px;border-bottom:2px solid #24190f;padding-bottom:4px;color:#84261a;">NEEDS YOU (${h.needsHuman})</td></tr>`,
    `<tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cdb185;"><tr><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Issue</th><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Links</th><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Commit</th><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Reason</th></tr>${needsHtml}</table></td></tr>`,
    `</table>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">`,
    `<tr><td style="font-size:15px;font-weight:700;letter-spacing:1px;border-bottom:2px solid #24190f;padding-bottom:4px;color:#2d482a;">MERGED UNDER GREEN GATES (${h.merged})</td></tr>`,
    `<tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cdb185;"><tr><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Issue</th><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Links</th><th align="left" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Commit</th><th align="right" style="padding:6px 8px;background:#e8dcbd;border-bottom:1px solid #24190f;font-size:11px;">Debt</th></tr>${mergedHtml}</table></td></tr>`,
    `</table>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">`,
    `<tr><td style="font-size:15px;font-weight:700;letter-spacing:1px;border-bottom:2px solid #24190f;padding-bottom:4px;color:#84261a;">WHAT WENT WRONG (${data.incidents.length})</td></tr>`,
    `<tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cdb185;">${incidentsHtml}</table></td></tr>`,
    `</table>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">`,
    `<tr><td style="font-size:15px;font-weight:700;letter-spacing:1px;border-bottom:2px solid #24190f;padding-bottom:4px;color:#24190f;">SATELLITE ONE-LINERS</td></tr>`,
    `<tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cdb185;">${satellitesHtml}</table></td></tr>`,
    `</table>`,
    `</td></tr>`,
    `<tr><td style="padding:12px 20px;border-top:2px solid #24190f;background:#e8dcbd;font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#4a3520;text-align:center;">Evidence-gated by deterministic Vegapunk code from ledger.jsonl · ${data.hasSynthetic ? "SIMULATED" : "LIVE TELEMETRY"}</td></tr>`,
    `</table>`,
    `</td></tr></table>`,
    `</body></html>`,
  ].join("");

  const textLines: string[] = [
    data.hasSynthetic ? "[SIMULATED FIXTURE EDITION - NOT REAL PRODUCTION TELEMETRY]" : "",
    `EGGHEAD MORNING GAZETTE - ${editionDate} - SHIFT ${shiftIdSafe}`,
    `Subject: ${subject}`,
    "",
    "5-LINE TL;DR:",
    ...tldr.map((line, i) => `${i + 1}. ${line}`),
    "",
    "HEADLINE NUMBERS:",
    ...headlineGrid.map(([k, v]) => `- ${k}: ${v}`),
  ];

  if (data.sonar.before || data.sonar.after) {
    textLines.push(
      "",
      "SONARQUBE BEFORE / AFTER:",
      `- Debt Minutes: ${String(data.sonar.before?.debtMinutes ?? "n/a")}m -> ${String(data.sonar.after?.debtMinutes ?? "n/a")}m`,
      `- Bugs: ${String(data.sonar.before?.bugs ?? "n/a")} -> ${String(data.sonar.after?.bugs ?? "n/a")}`,
      `- Vulnerabilities: ${String(data.sonar.before?.vulnerabilities ?? "n/a")} -> ${String(data.sonar.after?.vulnerabilities ?? "n/a")}`,
      `- Code Smells: ${String(data.sonar.before?.codeSmells ?? "n/a")} -> ${String(data.sonar.after?.codeSmells ?? "n/a")}`,
      `- Total Issues: ${String(data.sonar.before?.totalIssues ?? "n/a")} -> ${String(data.sonar.after?.totalIssues ?? "n/a")}`
    );
  }
  if (data.sonar.mismatch) {
    textLines.push(
      "",
      "CORRECTIONS BOX:",
      scrubReportText(
        data.sonar.mismatchDetail ??
          `Estimated burned (${data.sonar.estimatedDebtBurned}m) differs from Sonar measured delta (${String(data.sonar.sonarMeasuredDelta ?? "unknown")}m).`
      )
    );
  }

  textLines.push(
    "",
    `NEEDS YOU (${h.needsHuman}):`,
    ...(data.needsYou.length > 0
      ? data.needsYou.map((item) => buildPlainTextIssueLine(item, true))
      : ["- None"]),
    "",
    `MERGED UNDER GREEN GATES (${h.merged}):`,
    ...(data.mergedIssues.length > 0
      ? data.mergedIssues.map((item) => buildPlainTextIssueLine(item, false))
      : ["- None"]),
    "",
    `WHAT WENT WRONG (${data.incidents.length}):`,
    ...(data.incidents.length > 0
      ? data.incidents.map(
          (inc) =>
            `- [${inc.kind.toUpperCase()}] ${scrubReportText(inc.issueKey ?? "SHIFT")} (${scrubReportText(inc.ts)}): ${scrubReportText(trimToSingleLine(inc.message, 160))}`
        )
      : ["- No rejections, rollbacks, or crashes recorded this shift."]),
    "",
    "SATELLITE ONE-LINERS:",
    ...SATELLITE_ORDER.map((sat) => `- ${sat.toUpperCase()}: ${notes[sat]}`)
  );

  return {
    subject,
    html,
    text: `${textLines.filter((line, idx) => idx > 0 || line.length > 0).join("\n")}\n`,
  };
}

/**
 * Convenience entry point for building the email digest directly from ledger events + snapshots.
 */
export function buildEmailDigestFromEvents(
  rawEvents: readonly LedgerEvent[],
  options: {
    sonarEvidence?: SonarBeforeAfterEvidence;
    satelliteNotes?: Record<ReportSatelliteKey, string>;
  } = {}
): EmailDigestOutput {
  const data = buildReportData(
    rawEvents,
    options.sonarEvidence?.before,
    options.sonarEvidence?.after
  );
  return buildEmailDigest(data, {
    ...(options.satelliteNotes ? { satelliteNotes: options.satelliteNotes } : {}),
  });
}
