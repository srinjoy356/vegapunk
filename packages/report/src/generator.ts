import type { LedgerEvent } from "@vegapunk/contract";
import { buildComicSpec, renderComicSvg } from "./comic.js";
import { buildEmailDigest } from "./digest.js";
import { buildVoiceScript } from "./voice.js";
import { buildReportData } from "./report-data.js";
import { scrubReportText } from "./scrub.js";
import type {
  FailureEntry,
  GateOutcomeSummary,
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

const TOOL_TRACE_NAMES = ["shell", "read_slice", "apply_patch", "diff_context", "grep"] as const;
const TRAILING_SEPARATORS = new Set([",", ":", ";", "-", " ", "\t", "\r", "\n"]);

function trimTrailingSeparators(text: string): string {
  let end = text.length;
  while (end > 0 && TRAILING_SEPARATORS.has(text[end - 1]!)) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
}

function collapseWhitespace(text: string): string {
  let out = "";
  let inSpace = true;
  for (const ch of text) {
    const isWs = ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
    if (isWs) {
      if (!inSpace) {
        out += " ";
        inSpace = true;
      }
    } else {
      out += ch;
      inSpace = false;
    }
  }
  return inSpace && out.endsWith(" ") ? out.slice(0, -1) : out;
}

function truncateDetail(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function findToolTraceStart(text: string): number {
  const lower = text.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const idx = lower.indexOf("tool:", searchFrom);
    if (idx === -1) {
      return -1;
    }
    let pos = idx + 5;
    while (pos < lower.length && (lower[pos] === " " || lower[pos] === "\t")) {
      pos += 1;
    }
    for (const toolName of TOOL_TRACE_NAMES) {
      if (lower.startsWith(toolName, pos)) {
        return idx;
      }
    }
    searchFrom = idx + 5;
  }
  return -1;
}

function normalizeFallbackLine(line: string): string {
  const fbIdx = line.indexOf("[fallback ");
  if (fbIdx === -1) {
    return line;
  }
  const arrowIdx = line.indexOf("->", fbIdx);
  if (arrowIdx === -1) {
    return line;
  }
  const colonSpaceIdx = line.indexOf(": ", arrowIdx);
  const closeIdx = line.indexOf("]", arrowIdx);
  const modelEnd =
    colonSpaceIdx !== -1 && (closeIdx === -1 || colonSpaceIdx < closeIdx)
      ? colonSpaceIdx
      : closeIdx;
  if (modelEnd === -1) {
    return line;
  }
  const prefix = line.slice(0, fbIdx);
  const models = line.slice(fbIdx + 10, modelEnd).trim();
  const afterClose = closeIdx !== -1 ? line.slice(closeIdx + 1).trim() : "";
  if (!afterClose) {
    return `${prefix}[fallback ${models}]`;
  }
  const tailToolIdx = findToolTraceStart(afterClose);
  const cleanTail = tailToolIdx >= 0 ? trimTrailingSeparators(afterClose.slice(0, tailToolIdx)) : afterClose;
  return cleanTail ? `${prefix}[fallback ${models}] ${cleanTail}` : `${prefix}[fallback ${models}]`;
}

/**
 * Removes raw multiline Tirion tool-call traces, rate-limit retry noise, and repetitive
 * checklist boilerplate from failure messages without complex backtracking regexes.
 */
export function sanitizeFailureDetail(raw: string, maxChars = 260): string {
  const normalized = scrubReportText(raw).replaceAll("\r\n", "\n").trim();
  if (!normalized) {
    return "";
  }
  const lines = normalized.split("\n");
  const kept: string[] = [];
  let inSummaryBullets = false;
  let truncatedByTool = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (lower === "**what i did:**" || lower === "**check status:**") {
      inSummaryBullets = true;
      continue;
    }
    if (lower.startsWith("tirion: provider retry")) {
      const closeIdx = trimmed.indexOf("]");
      if (closeIdx !== -1 && closeIdx + 1 < trimmed.length) {
        const afterRetry = collapseWhitespace(trimmed.slice(closeIdx + 1));
        if (afterRetry && findToolTraceStart(afterRetry) === -1) {
          kept.push(afterRetry);
        }
      }
      continue;
    }
    if (inSummaryBullets && trimmed.startsWith("- ")) {
      continue;
    }
    inSummaryBullets = false;

    const cleanFallback = normalizeFallbackLine(trimmed);
    const toolIdx = findToolTraceStart(cleanFallback);
    if (toolIdx === 0) {
      truncatedByTool = true;
      continue;
    }
    if (toolIdx > 0) {
      const beforeTool = trimTrailingSeparators(cleanFallback.slice(0, toolIdx));
      if (beforeTool.length > 0 && kept.length === 0) {
        kept.push(beforeTool);
      }
      truncatedByTool = true;
      break;
    }
    if (!kept.includes(cleanFallback)) {
      kept.push(cleanFallback);
    }
  }

  let joined = collapseWhitespace(kept.join("; "));
  if (truncatedByTool && joined.length > 0 && !joined.endsWith("…")) {
    joined = `${joined} …`;
  }
  if (!joined) {
    return truncateDetail(collapseWhitespace(normalized), maxChars);
  }
  return truncateDetail(joined, maxChars);
}

interface IssueAccumulator {
  fixStartedCount: number;
  maxAttempt: number;
  gates: Map<string, GateOutcomeSummary>;
}

function applyClaimedMetadata(ev: LedgerEvent, row: IssueOutcomeRow): void {
  const data = ev.data;
  if (data) {
    if (typeof data.rule === "string" && data.rule.trim()) row.rule = data.rule.trim();
    if (typeof data.file === "string" && data.file.trim()) row.file = scrubReportText(data.file.trim());
    if (typeof data.severity === "string" && data.severity.trim()) row.severity = data.severity.trim();
    if (typeof data.type === "string" && data.type.trim()) row.issueType = data.type.trim();
    if (typeof data.issueMessage === "string" && data.issueMessage.trim()) {
      row.issueTitle = scrubReportText(data.issueMessage.trim());
    }
  }
  // Back-parse legacy format: "Shaka claimed <KEY> (<SEVERITY> <TYPE>)"
  const openParen = ev.message.lastIndexOf("(");
  const closeParen = ev.message.lastIndexOf(")");
  if (openParen !== -1 && closeParen > openParen + 1) {
    const inside = ev.message.slice(openParen + 1, closeParen).trim();
    const spaceIdx = inside.indexOf(" ");
    if (spaceIdx > 0) {
      row.severity ??= inside.slice(0, spaceIdx).trim();
      row.issueType ??= inside.slice(spaceIdx + 1).trim();
    }
  }
}

function applyHandoffMetadata(ev: LedgerEvent, row: IssueOutcomeRow): void {
  // Back-parse legacy format: "Triaged <RULE> (<N>m debt); ..."
  const prefix = "Triaged ";
  if (!ev.message.startsWith(prefix)) {
    return;
  }
  const parenIdx = ev.message.indexOf(" (", prefix.length);
  if (parenIdx > prefix.length) {
    const rule = ev.message.slice(prefix.length, parenIdx).trim();
    if (rule) {
      row.rule ??= rule;
    }
  }
}

function applyGateMetadata(
  ev: LedgerEvent,
  row: IssueOutcomeRow,
  gates: Map<string, GateOutcomeSummary>
): void {
  const gateRaw = ev.data?.gate;
  if (!gateRaw || typeof gateRaw !== "object") {
    return;
  }
  const gate = gateRaw as Record<string, unknown>;
  const gateId = typeof gate.gateId === "string" ? gate.gateId.trim() : "";
  const status = typeof gate.status === "string" ? gate.status.trim() : "";
  const reason = typeof gate.reason === "string" && gate.reason.trim() ? gate.reason.trim() : undefined;
  if (gateId && status) {
    gates.set(gateId, { gateId, status, ...(reason ? { reason } : {}) });
  }
  const gateEvidence =
    gate.evidence && typeof gate.evidence === "object"
      ? (gate.evidence as Record<string, unknown>)
      : undefined;
  if (gateEvidence) {
    if (typeof gateEvidence.expectedFile === "string" && gateEvidence.expectedFile.trim()) {
      row.file ??= gateEvidence.expectedFile.trim();
    }
    if (typeof gateEvidence.prUrl === "string" && gateEvidence.prUrl.trim()) {
      row.prUrl ??= gateEvidence.prUrl.trim();
    }
  }
}

function extractIssueMetadataFromEvent(
  ev: LedgerEvent,
  row: IssueOutcomeRow,
  acc: IssueAccumulator
): void {
  const lastColon = ev.id.lastIndexOf(":");
  const parsedAttempt = lastColon !== -1 ? Number.parseInt(ev.id.slice(lastColon + 1), 10) : Number.NaN;
  const eventAttempt = typeof ev.data?.attempt === "number" ? ev.data.attempt : parsedAttempt;
  if (Number.isInteger(eventAttempt) && eventAttempt > acc.maxAttempt) {
    acc.maxAttempt = eventAttempt;
  }
  if (ev.type === "fix_started") {
    acc.fixStartedCount += 1;
  }
  if (ev.type === "issue_claimed") {
    applyClaimedMetadata(ev, row);
  } else if (ev.type === "agent_handoff") {
    applyHandoffMetadata(ev, row);
  } else if (ev.type === "gate_result") {
    applyGateMetadata(ev, row, acc.gates);
  } else if (ev.type === "pr_merged" && typeof ev.data?.humanApproved === "boolean") {
    row.humanApproved = ev.data.humanApproved;
  }
  if (
    (ev.type === "queued_for_human" || ev.type === "issue_rejected") &&
    typeof ev.data?.rationale === "string" &&
    ev.data.rationale.trim()
  ) {
    row.rationale = ev.data.rationale.trim();
  }
}

function enrichFailureEntries(
  failures: FailureEntry[],
  issues: Map<string, IssueOutcomeRow>
): void {
  for (const failure of failures) {
    if (!failure.issueKey) {
      continue;
    }
    const row = issues.get(failure.issueKey);
    if (!row) {
      continue;
    }
    if (row.rule) failure.rule = row.rule;
    if (row.file) failure.file = row.file;
    if (row.severity) failure.severity = row.severity;
    if (row.issueType) failure.issueType = row.issueType;
    if (row.attempts !== undefined) failure.attempts = row.attempts;
    if (row.costUsd > 0) failure.costUsd = row.costUsd;
    if (row.prUrl) failure.prUrl = row.prUrl;
    if (row.branch) failure.branch = row.branch;
    if (row.rationale) failure.rationale = row.rationale;
    if (row.gateOutcomes && row.gateOutcomes.length > 0 && (failure.kind === "rejected" || failure.kind === "rolled_back")) {
      const failedGates = row.gateOutcomes.filter((g) => g.status === "FAIL");
      const passedGates = row.gateOutcomes
        .filter((g) => g.status === "PASS")
        .map((g) => g.gateId);
      if (failedGates.length > 0) failure.failedGates = failedGates;
      if (passedGates.length > 0) failure.passedGates = passedGates;
    }
  }
}

function filterActiveFailures(
  failures: readonly FailureEntry[],
  issues: Map<string, IssueOutcomeRow>
): FailureEntry[] {
  const latestRejectedIdx = new Map<string, number>();
  for (let i = 0; i < failures.length; i += 1) {
    const f = failures[i]!;
    if (f.kind === "rejected" && f.issueKey) {
      latestRejectedIdx.set(f.issueKey, i);
    }
  }

  return failures.filter((f, idx) => {
    if (f.kind === "rejected" && f.issueKey) {
      return (
        issues.get(f.issueKey)?.finalState === "REJECTED" &&
        latestRejectedIdx.get(f.issueKey) === idx
      );
    }
    if (f.kind === "rolled_back" && f.issueKey) {
      return issues.get(f.issueKey)?.finalState === "ROLLED_BACK";
    }
    return true;
  });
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
  const issueAccumulators = new Map<string, IssueAccumulator>();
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
        finalState: ev.state ?? "QUEUED",
        debtMinutes: 0,
        costUsd: 0,
      };
      const acc = issueAccumulators.get(ev.issueKey) ?? {
        fixStartedCount: 0,
        maxAttempt: 0,
        gates: new Map<string, GateOutcomeSummary>(),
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
      extractIssueMetadataFromEvent(ev, row, acc);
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
      issueAccumulators.set(ev.issueKey, acc);
    }
  }

  for (const [issueKey, row] of issues.entries()) {
    const acc = issueAccumulators.get(issueKey);
    if (!acc) continue;
    const attempts = acc.fixStartedCount > 0 ? acc.fixStartedCount : acc.maxAttempt;
    if (attempts > 0) {
      row.attempts = attempts;
    }
    if (acc.gates.size > 0) {
      row.gateOutcomes = [...acc.gates.values()];
    }
  }
  const activeFailures = filterActiveFailures(failures, issues);
  enrichFailureEntries(activeFailures, issues);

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
    failures: activeFailures,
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

/** Deterministic fallback sign-off notes for all six Vegapunk satellites. */
export function buildDeterministicSatelliteNotes(
  s: MorningReportSummary
): Record<ReportSatelliteKey, string> {
  return {
    shaka: `Triaged ${s.attempted} issues; ${s.merged} cleared all evidence gates and ${s.needsHuman} await your review.`,
    edison: `Dispatched Tirion fixes in isolated worktrees across ${s.attempted} issues.`,
    pythagoras: `Verified tests and SonarQube PR gates; rejected ${s.rejected} fix(es) that failed checks.`,
    york: `Shift spend tracked at $${s.costUsd.toFixed(2)} with ${s.debtMinutesBurned}m of tech debt burned.`,
    atlas: `Patrolled main post-merge; executed ${s.rolledBack} rollback(s).`,
    lilith: `Perimeter & security policy enforced (${s.needsHuman} sensitive item(s) held for human sign-off).`,
  };
}

function stripIssueActionPrefix(text: string, verb: "Queued" | "Rejected", issueKey?: string): string {
  if (!issueKey) {
    return text;
  }
  const queuedPrefix = `Queued ${issueKey} for human review:`;
  if (verb === "Queued" && text.startsWith(queuedPrefix)) {
    return text.slice(queuedPrefix.length).trim();
  }
  const rejectedPrefix = `Rejected ${issueKey}:`;
  if (verb === "Rejected" && text.startsWith(rejectedPrefix)) {
    return text.slice(rejectedPrefix.length).trim();
  }
  return text;
}

function buildContextBadges(item: {
  rule?: string;
  severity?: string;
  issueType?: string;
  file?: string;
  attempts?: number;
  costUsd?: number;
}): string[] {
  const badges: string[] = [];
  if (item.rule) badges.push(`rule:\`${item.rule}\``);
  if (item.severity || item.issueType) {
    badges.push([item.severity, item.issueType].filter(Boolean).join(" "));
  }
  if (item.file) badges.push(`file:\`${item.file}\``);
  if (item.attempts && item.attempts > 0) badges.push(`attempts:${item.attempts}`);
  if (item.costUsd && item.costUsd > 0) badges.push(`cost:$${item.costUsd.toFixed(2)}`);
  return badges;
}

function formatNeedsHumanMarkdown(row: IssueOutcomeRow, shiftId: string): string {
  const headerLinks = [
    row.prUrl ? `[PR](${row.prUrl})` : row.branch ? `branch:\`${row.branch}\`` : "No PR",
    row.sonarUrl ? `[Sonar](${row.sonarUrl})` : null,
    row.testsBefore && row.testsAfter ? `tests:${row.testsBefore}→${row.testsAfter}` : null,
    row.debtMinutes > 0 ? `debt:-${row.debtMinutes}m` : null,
  ].filter(Boolean);
  const contextBadges = buildContextBadges(row);
  const header = [
    `- **${row.issueKey}**`,
    contextBadges.length > 0 ? `(${contextBadges.join(" | ")})` : null,
    "—",
    headerLinks.join(" | "),
  ]
    .filter(Boolean)
    .join(" ");

  const details: string[] = [];
  const passedGates = (row.gateOutcomes ?? [])
    .filter((g) => g.status === "PASS")
    .map((g) => `\`${g.gateId}\``);
  if (passedGates.length > 0) {
    details.push(`  - Passed gates: ${passedGates.join(", ")}`);
  }
  const heldReason = sanitizeFailureDetail(
    stripIssueActionPrefix(row.reason ?? "Requires human review", "Queued", row.issueKey),
    360
  );
  details.push(`  - Why held: ${heldReason}`);
  if (row.issueTitle) {
    details.push(`  - Sonar issue: ${sanitizeFailureDetail(row.issueTitle, 200)}`);
  }
  if (row.rationale && row.rationale !== heldReason) {
    details.push(`  - Triage rationale: ${sanitizeFailureDetail(row.rationale, 240)}`);
  }
  if (row.prUrl) {
    details.push(
      `  - Next step: Review the PR diff, then approve with \`pnpm vegapunk approve --issue ${row.issueKey} --shift-id ${shiftId}\` (or click Approve in Egghead City / Slack).`
    );
  }
  return [header, ...details].join("\n");
}

function formatFailureMarkdown(f: FailureEntry): string {
  const metaBadges = buildContextBadges(f);
  const cleanDetail = sanitizeFailureDetail(
    stripIssueActionPrefix(f.message, "Rejected", f.issueKey),
    340
  );
  const hasEnrichedContext =
    metaBadges.length > 0 ||
    Boolean(f.failedGates?.length) ||
    Boolean(f.passedGates?.length) ||
    Boolean(f.prUrl) ||
    Boolean(f.rationale);

  if (!hasEnrichedContext) {
    return `- **[${f.kind.toUpperCase()}]** \`${f.ts}\` ${f.issueKey ? `(${f.issueKey}) ` : ""}${cleanDetail} (\`${f.eventId}\`)`;
  }

  const headParts = [
    `- **[${f.kind.toUpperCase()}]** \`${f.ts}\``,
    f.issueKey ? `(${f.issueKey})` : null,
    metaBadges.length > 0 ? `[${metaBadges.join(" | ")}]` : null,
    `(\`${f.eventId}\`)`,
  ].filter(Boolean);

  const subLines: string[] = [];
  if (f.failedGates?.length || f.passedGates?.length) {
    const gateParts: string[] = [];
    if (f.failedGates?.length) {
      gateParts.push(`failed: ${f.failedGates.map((g) => `\`${g.gateId}\``).join(", ")}`);
    }
    if (f.passedGates?.length) {
      gateParts.push(`passed: ${f.passedGates.map((g) => `\`${g}\``).join(", ")}`);
    }
    subLines.push(`  - Gates: ${gateParts.join(" · ")}`);
  }
  if (cleanDetail) {
    subLines.push(`  - Cause: ${cleanDetail}`);
  }
  if (f.prUrl || f.branch) {
    subLines.push(
      `  - Reference: ${f.prUrl ? `[PR](${f.prUrl})` : ""}${f.prUrl && f.branch ? " · " : ""}${f.branch ? `branch \`${f.branch}\`` : ""}`
    );
  }
  if (f.rationale) {
    subLines.push(`  - Triage note: ${sanitizeFailureDetail(f.rationale, 240)}`);
  }
  return [headParts.join(" "), ...subLines].join("\n");
}

function formatNeedsHumanHtml(row: IssueOutcomeRow, shiftId: string): string {
  const badges = buildContextBadges(row).map((b) => `<code>${escapeHtml(b.replaceAll("`", ""))}</code>`);
  const links: string[] = [];
  if (row.prUrl) links.push(`<a href="${escapeHtml(row.prUrl)}">PR</a>`);
  if (row.sonarUrl) links.push(`<a href="${escapeHtml(row.sonarUrl)}">Sonar</a>`);
  if (row.testsBefore && row.testsAfter) {
    links.push(`<code>tests:${escapeHtml(row.testsBefore)}→${escapeHtml(row.testsAfter)}</code>`);
  }
  if (row.debtMinutes > 0) links.push(`<code>debt:-${row.debtMinutes}m</code>`);

  const passedGates = (row.gateOutcomes ?? [])
    .filter((g) => g.status === "PASS")
    .map((g) => `<code>${escapeHtml(g.gateId)}</code>`);
  const heldReason = sanitizeFailureDetail(
    stripIssueActionPrefix(row.reason ?? "Requires human review", "Queued", row.issueKey),
    360
  );
  const details: string[] = [];
  if (passedGates.length > 0) {
    details.push(`<div class="detail"><strong>Passed gates:</strong> ${passedGates.join(", ")}</div>`);
  }
  details.push(`<div class="detail"><strong>Why held:</strong> ${escapeHtml(heldReason)}</div>`);
  if (row.issueTitle) {
    details.push(`<div class="detail"><strong>Sonar issue:</strong> ${escapeHtml(sanitizeFailureDetail(row.issueTitle, 200))}</div>`);
  }
  if (row.rationale && row.rationale !== heldReason) {
    details.push(`<div class="detail"><strong>Triage rationale:</strong> ${escapeHtml(sanitizeFailureDetail(row.rationale, 240))}</div>`);
  }
  if (row.prUrl) {
    details.push(
      `<div class="detail"><strong>Next step:</strong> Review PR diff and run <code>pnpm vegapunk approve --issue ${escapeHtml(row.issueKey)} --shift-id ${escapeHtml(shiftId)}</code></div>`
    );
  }
  const metaHtml = badges.length > 0 ? ` <span class="meta">${badges.join(" · ")}</span>` : "";
  const linksHtml = links.length > 0 ? ` — ${links.join(" · ")}` : "";
  return `<li><strong>${escapeHtml(row.issueKey)}</strong>${metaHtml}${linksHtml}${details.join("")}</li>`;
}

function formatFailureHtml(f: FailureEntry): string {
  const badges = buildContextBadges(f).map((b) => `<code>${escapeHtml(b.replaceAll("`", ""))}</code>`);
  const cleanDetail = sanitizeFailureDetail(
    stripIssueActionPrefix(f.message, "Rejected", f.issueKey),
    340
  );
  const details: string[] = [];
  if (f.failedGates?.length || f.passedGates?.length) {
    const parts: string[] = [];
    if (f.failedGates?.length) {
      parts.push(`failed: ${f.failedGates.map((g) => `<code>${escapeHtml(g.gateId)}</code>`).join(", ")}`);
    }
    if (f.passedGates?.length) {
      parts.push(`passed: ${f.passedGates.map((g) => `<code>${escapeHtml(g)}</code>`).join(", ")}`);
    }
    details.push(`<div class="detail"><strong>Gates:</strong> ${parts.join(" · ")}</div>`);
  }
  if (cleanDetail && badges.length + details.length > 0) {
    details.push(`<div class="detail"><strong>Cause:</strong> ${escapeHtml(cleanDetail)}</div>`);
  }
  if (f.prUrl || f.branch) {
    const refParts: string[] = [];
    if (f.prUrl) refParts.push(`<a href="${escapeHtml(f.prUrl)}">PR</a>`);
    if (f.branch) refParts.push(`branch <code>${escapeHtml(f.branch)}</code>`);
    details.push(`<div class="detail"><strong>Reference:</strong> ${refParts.join(" · ")}</div>`);
  }
  if (f.rationale) {
    details.push(`<div class="detail"><strong>Triage note:</strong> ${escapeHtml(sanitizeFailureDetail(f.rationale, 240))}</div>`);
  }
  const issuePart = f.issueKey ? `(${escapeHtml(f.issueKey)}) ` : "";
  const metaHtml = badges.length > 0 ? `<span class="meta">${badges.join(" · ")}</span> ` : "";
  const inlineMsg = details.length === 0 ? `${escapeHtml(cleanDetail)} ` : "";
  return `<li><strong>[${escapeHtml(f.kind.toUpperCase())}]</strong> <code>${escapeHtml(f.ts)}</code> ${issuePart}${metaHtml}${inlineMsg}<code>${escapeHtml(f.eventId)}</code>${details.join("")}</li>`;
}

/** Generate deterministic Morning Report artifacts (Markdown, HTML, Discord message). */
export function generateMorningReport(
  rawEvents: readonly LedgerEvent[],
  options: MorningReportOptions = {}
): MorningReportOutput {
  const reportData = buildReportData(rawEvents, options.sonarEvidence);
  const s = reportData.summary;
  const simBanner = s.hasSynthetic
    ? "> **[SIMULATED]** Generated from synthetic ledger events.\n\n"
    : "";

  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");

  const deterministicNotes = buildDeterministicSatelliteNotes(s);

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
      : needsHumanRows.map((i) => formatNeedsHumanMarkdown(i, s.shiftId)).join("\n"),
    "",
    "## WHAT WENT WRONG",
    s.failures.length === 0
      ? "_No rejections, rollbacks, or crashes recorded this shift._"
      : s.failures.map((f) => formatFailureMarkdown(f)).join("\n"),
    "",
    "## Evidence Badges (Merged Fixes)",
    mergedRows.length === 0
      ? "_No merged fixes in this shift._"
      : mergedRows
          .map((i) => {
            const approvalBadge =
              i.humanApproved === true
                ? "approved:human"
                : i.humanApproved === false
                  ? "approved:auto"
                  : null;
            const badges = [
              i.rule ? `rule:\`${i.rule}\`` : null,
              i.file ? `file:\`${i.file}\`` : null,
              i.testsBefore && i.testsAfter ? `tests: ${i.testsBefore}→${i.testsAfter}` : null,
              i.prUrl ? `[PR](${i.prUrl})` : null,
              i.sonarUrl ? `[Sonar](${i.sonarUrl})` : null,
              i.commitSha ? `commit:\`${i.commitSha.slice(0, 7)}\`` : null,
              approvalBadge,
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
            if (i.rule) parts.push(`<code>rule:${escapeHtml(i.rule)}</code>`);
            if (i.file) parts.push(`<code>${escapeHtml(i.file)}</code>`);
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
            if (i.humanApproved === true) {
              parts.push(`<code>approved:human</code>`);
            } else if (i.humanApproved === false) {
              parts.push(`<code>approved:auto</code>`);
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
    li { margin-bottom: 8px; }
    .meta { color: #94a3b8; font-size: 0.92em; }
    .detail { margin: 4px 0 0 14px; color: #cbd5e1; font-size: 0.94em; }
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
      : needsHumanRows.map((i) => formatNeedsHumanHtml(i, s.shiftId)).join("")
  }</ul>
  <h2>WHAT WENT WRONG</h2>
  <ul>${
    s.failures.length === 0
      ? "<li>No rejections, rollbacks, or crashes recorded.</li>"
      : s.failures.map((f) => formatFailureHtml(f)).join("")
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

  const comicSvg = renderComicSvg(buildComicSpec(reportData));
  const digest = buildEmailDigest(reportData, { satelliteNotes: notes });
  const voiceScript = buildVoiceScript(reportData);

  return {
    summary: s,
    reportData,
    markdown,
    html,
    discordMessage: discordLines.join("\n"),
    digestSubject: digest.subject,
    digestHtml: digest.html,
    digestText: digest.text,
    comicSvg,
    voiceScript,
    satelliteNotes: notes,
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
