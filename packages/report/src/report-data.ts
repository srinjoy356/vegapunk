import type { LedgerEvent } from "@vegapunk/contract";
import { buildReportSummary, sanitizeFailureDetail } from "./generator.js";
import { scrubReportText, trimToSingleLine } from "./scrub.js";
import type {
  LilithTopComplaintAward,
  MorningReportSummary,
  ReportAward,
  ReportAwards,
  ReportConsistencyAudit,
  ReportCrashAndRetryFacts,
  ReportData,
  ReportIncidentRecord,
  ReportIssueRecord,
  ReportMilestoneEventIds,
  ReportSonarComparison,
  ReportStepRetryFact,
  SonarBeforeAfterEvidence,
  SonarSnapshotMetrics,
} from "./types.js";

function parsePrNumberFromUrl(prUrl: string | undefined): number | undefined {
  if (!prUrl?.trim()) {
    return undefined;
  }
  const idx = prUrl.indexOf("/pull/");
  if (idx === -1) {
    return undefined;
  }
  const rest = prUrl.slice(idx + 6);
  let digits = "";
  for (const ch of rest) {
    if (ch >= "0" && ch <= "9") {
      digits += ch;
    } else {
      break;
    }
  }
  if (!digits) {
    return undefined;
  }
  const num = Number.parseInt(digits, 10);
  return Number.isInteger(num) && num > 0 ? num : undefined;
}

function dedupeById(rawEvents: readonly LedgerEvent[]): LedgerEvent[] {
  const seen = new Set<string>();
  const out: LedgerEvent[] = [];
  for (const ev of rawEvents) {
    if (!seen.has(ev.id)) {
      seen.add(ev.id);
      out.push(ev);
    }
  }
  return out;
}

function normalizeSonarArg(
  sonarBeforeOrEvidence?: SonarSnapshotMetrics | SonarBeforeAfterEvidence,
  sonarAfter?: SonarSnapshotMetrics
): SonarBeforeAfterEvidence | undefined {
  if (!sonarBeforeOrEvidence && !sonarAfter) {
    return undefined;
  }
  if (sonarBeforeOrEvidence && !("projectKey" in sonarBeforeOrEvidence)) {
    return sonarBeforeOrEvidence;
  }
  return {
    ...(sonarBeforeOrEvidence ? { before: sonarBeforeOrEvidence } : {}),
    ...(sonarAfter ? { after: sonarAfter } : {}),
  };
}

function extractStepId(ev: LedgerEvent): string {
  if (typeof ev.data?.stepId === "string" && ev.data.stepId.trim()) {
    return ev.data.stepId.trim();
  }
  if (typeof ev.data?.retriedStep === "string" && ev.data.retriedStep.trim()) {
    return ev.data.retriedStep.trim();
  }
  const parts = ev.id.split(":");
  if (parts.length >= 4 && parts[2]) {
    return parts[2];
  }
  return "unknown";
}

function collectCrashAndRetryFacts(
  events: readonly LedgerEvent[],
  summary: MorningReportSummary
): ReportCrashAndRetryFacts {
  const crashEventIds: string[] = [];
  const resumeEventIds: string[] = [];
  const stepRetryEventIds: string[] = [];
  const openStarts = new Map<string, ReportStepRetryFact[]>();

  for (const ev of events) {
    if (ev.type === "crash_detected" || ev.type === "chaos_injected") {
      crashEventIds.push(ev.id);
    } else if (ev.type === "shift_resumed") {
      resumeEventIds.push(ev.id);
    } else if (ev.type === "step_retried_after_crash") {
      stepRetryEventIds.push(ev.id);
      const stepId = extractStepId(ev);
      const key = `${ev.issueKey ?? ""}::${stepId}`;
      const stack = openStarts.get(key);
      if (stack && stack.length > 0) {
        stack[stack.length - 1]!.retriedEventId = ev.id;
      }
    } else if (ev.type === "step_started") {
      const stepId = extractStepId(ev);
      const key = `${ev.issueKey ?? ""}::${stepId}`;
      const stack = openStarts.get(key) ?? [];
      stack.push({
        ...(ev.issueKey ? { issueKey: ev.issueKey } : {}),
        stepId,
        startedEventId: ev.id,
        completed: false,
      });
      openStarts.set(key, stack);
    } else if (ev.type === "step_completed") {
      const stepId = extractStepId(ev);
      const key = `${ev.issueKey ?? ""}::${stepId}`;
      const stack = openStarts.get(key);
      if (stack && stack.length > 0) {
        stack.pop();
      }
    }
  }

  const retriedSteps: ReportStepRetryFact[] = [];
  for (const stack of openStarts.values()) {
    for (const item of stack) {
      if (!item.completed) {
        retriedSteps.push(item);
      }
    }
  }

  return {
    crashes: summary.crashes,
    resumes: resumeEventIds.length,
    retriesAfterCrash: summary.retriesAfterCrash,
    uncompletedRetriedSteps: retriedSteps.length,
    crashEventIds,
    resumeEventIds,
    stepRetryEventIds,
    retriedSteps,
  };
}

function collectMilestones(events: readonly LedgerEvent[]): ReportMilestoneEventIds {
  const milestones: ReportMilestoneEventIds = {
    shiftStarted: [],
    batchSelected: [],
    rollback: [],
    reportWritten: [],
    shiftEnded: [],
    budgetUpdate: [],
    patrolTick: [],
    rateLimit: [],
  };

  for (const ev of events) {
    if (ev.type === "shift_started") milestones.shiftStarted.push(ev.id);
    else if (ev.type === "batch_selected") milestones.batchSelected.push(ev.id);
    else if (ev.type === "rollback") milestones.rollback.push(ev.id);
    else if (ev.type === "report_written") milestones.reportWritten.push(ev.id);
    else if (ev.type === "shift_ended") milestones.shiftEnded.push(ev.id);
    else if (ev.type === "budget_update") milestones.budgetUpdate.push(ev.id);
    else if (ev.type === "patrol_tick") milestones.patrolTick.push(ev.id);

    const low = ev.message.toLowerCase();
    if (
      low.includes("rate limit") ||
      low.includes("retrying in") ||
      low.includes("[fallback ")
    ) {
      milestones.rateLimit.push(ev.id);
    }
  }

  return milestones;
}

function buildIssueRecords(
  events: readonly LedgerEvent[],
  summary: MorningReportSummary
): ReportIssueRecord[] {
  const eventIdsByIssue = new Map<string, string[]>();
  const latestTsByIssue = new Map<string, string>();

  for (const ev of events) {
    if (!ev.issueKey) continue;
    const list = eventIdsByIssue.get(ev.issueKey) ?? [];
    list.push(ev.id);
    eventIdsByIssue.set(ev.issueKey, list);
    latestTsByIssue.set(ev.issueKey, ev.ts);
  }

  return summary.issues.map((row) => {
    const cleanReason = row.reason
      ? trimToSingleLine(sanitizeFailureDetail(row.reason, 220), 160)
      : undefined;
    const cleanTitle = row.issueTitle
      ? trimToSingleLine(row.issueTitle, 160)
      : undefined;
    const cleanRationale = row.rationale
      ? trimToSingleLine(row.rationale, 160)
      : undefined;
    const cleanFile = row.file ? scrubReportText(row.file) : undefined;
    const prNumber = parsePrNumberFromUrl(row.prUrl);

    return {
      ...row,
      ...(cleanFile ? { file: cleanFile } : {}),
      ...(cleanTitle ? { issueTitle: cleanTitle } : {}),
      ...(cleanReason ? { reason: cleanReason } : {}),
      ...(cleanRationale ? { rationale: cleanRationale } : {}),
      ...(prNumber !== undefined ? { prNumber } : {}),
      sourceEventIds: eventIdsByIssue.get(row.issueKey) ?? [],
      ...(latestTsByIssue.get(row.issueKey)
        ? { latestTs: latestTsByIssue.get(row.issueKey) }
        : {}),
    };
  });
}

function buildIncidentRecords(summary: MorningReportSummary): ReportIncidentRecord[] {
  return summary.failures.map((f) => ({
    kind: f.kind,
    ts: f.ts,
    ...(f.issueKey ? { issueKey: f.issueKey } : {}),
    eventId: f.eventId,
    message: trimToSingleLine(sanitizeFailureDetail(f.message, 220), 160),
    ...(f.failedGates ? { failedGates: f.failedGates } : {}),
    ...(f.prUrl ? { prUrl: f.prUrl } : {}),
  }));
}

function buildSonarComparison(
  summary: MorningReportSummary,
  evidence?: SonarBeforeAfterEvidence
): ReportSonarComparison {
  const before = evidence?.before;
  const after = evidence?.after;
  const projectKey = after?.projectKey ?? before?.projectKey;
  const estimatedDebtBurned = summary.debtMinutesBurned;
  const sonarMeasuredDelta = before && after ? before.debtMinutes - after.debtMinutes : null;
  const mismatch = sonarMeasuredDelta !== null && estimatedDebtBurned !== sonarMeasuredDelta;

  let mismatchDetail: string | undefined;
  if (mismatch && sonarMeasuredDelta !== null) {
    const sonarSign =
      sonarMeasuredDelta >= 0 ? `-${sonarMeasuredDelta}m` : `+${Math.abs(sonarMeasuredDelta)}m`;
    mismatchDetail = `Merged fixes estimated ${estimatedDebtBurned}m burned, while SonarQube measured ${before!.debtMinutes}m -> ${after!.debtMinutes}m (${sonarSign}).`;
  }

  return {
    ...(projectKey ? { projectKey } : {}),
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    estimatedDebtBurned,
    sonarMeasuredDelta,
    mismatch,
    ...(mismatchDetail ? { mismatchDetail } : {}),
  };
}

function pickBestCatchAward(events: readonly LedgerEvent[]): ReportAward | null {
  const failedGateEvents: Array<{
    ev: LedgerEvent;
    gateId: string;
    reason: string;
  }> = [];

  for (const ev of events) {
    if (ev.type !== "gate_result") continue;
    const gate = ev.data?.gate as Record<string, unknown> | undefined;
    const status = String(gate?.status ?? "").toUpperCase();
    const gateId = typeof gate?.gateId === "string" ? gate.gateId.trim() : "";
    if (!gateId || status !== "FAIL") continue;
    const reason = trimToSingleLine(String(gate?.reason ?? ev.message), 140);
    failedGateEvents.push({ ev, gateId, reason });
  }

  if (failedGateEvents.length === 0) {
    return null;
  }

  const preferred =
    failedGateEvents.find((g) => g.gateId === "scope_ok" || g.gateId === "adversarial_check") ??
    failedGateEvents[0]!;

  return {
    id: "bestCatch",
    title: "Best Catch",
    summary: trimToSingleLine(
      `${preferred.gateId} caught ${preferred.ev.issueKey ?? "candidate"}: ${preferred.reason}`,
      160
    ),
    ...(preferred.ev.issueKey ? { issueKey: preferred.ev.issueKey } : {}),
    sourceEventIds: [preferred.ev.id],
  };
}

function pickMostConfidentWrongAnswerAward(
  events: readonly LedgerEvent[]
): ReportAward | null {
  const fixClaimByIssue = new Map<string, LedgerEvent>();
  for (const ev of events) {
    if (ev.type === "fix_produced" && ev.issueKey) {
      fixClaimByIssue.set(ev.issueKey, ev);
    }
  }

  let fallbackMatch: ReportAward | null = null;
  for (const ev of events) {
    if (!ev.issueKey) continue;
    const fixEv = fixClaimByIssue.get(ev.issueKey);
    if (!fixEv) continue;

    const gate = ev.data?.gate as Record<string, unknown> | undefined;
    const isGateFail =
      ev.type === "gate_result" && String(gate?.status ?? "").toUpperCase() === "FAIL";
    const isRejectedOrRollback = ev.type === "issue_rejected" || ev.type === "rollback";
    if (!isGateFail && !isRejectedOrRollback) continue;

    const claimLower = fixEv.message.toLowerCase();
    const isConfident =
      claimLower.includes("fixed cleanly") ||
      claimLower.includes("fix is complete") ||
      claimLower.includes("confirmed") ||
      claimLower.includes("exact same");
    const candidate: ReportAward = {
      id: "mostConfidentWrongAnswer",
      title: "Most Confident Wrong Answer",
      summary: trimToSingleLine(
        `${ev.issueKey}: Edison claimed "${trimToSingleLine(fixEv.message, 65)}" before verification failed (${trimToSingleLine(ev.message, 65)}).`,
        160
      ),
      issueKey: ev.issueKey,
      sourceEventIds: [fixEv.id, ev.id],
    };
    if (isConfident) {
      return candidate;
    }
    fallbackMatch ??= candidate;
  }

  return fallbackMatch;
}

function pickBiggestFixAward(mergedIssues: readonly ReportIssueRecord[]): ReportAward | null {
  if (mergedIssues.length === 0) {
    return null;
  }
  let top = mergedIssues[0]!;
  for (const row of mergedIssues) {
    if (row.debtMinutes > top.debtMinutes) {
      top = row;
    }
  }
  const sourceEventIds = top.sourceEventIds.slice(-1);
  return {
    id: "biggestFix",
    title: "Biggest Fix",
    summary: trimToSingleLine(
      `${top.issueKey} merged with ${top.debtMinutes}m debt burned${top.file ? ` in ${top.file}` : ""}.`,
      160
    ),
    issueKey: top.issueKey,
    sourceEventIds,
  };
}

function pickToughestRejectionAward(
  rejectedAndRolledBack: readonly ReportIssueRecord[],
  incidents: readonly ReportIncidentRecord[]
): ReportAward | null {
  if (rejectedAndRolledBack.length === 0) {
    return null;
  }
  let top = rejectedAndRolledBack[0]!;
  for (const row of rejectedAndRolledBack) {
    const curScore = (row.attempts ?? 1) * 100 + row.debtMinutes;
    const topScore = (top.attempts ?? 1) * 100 + top.debtMinutes;
    if (curScore > topScore) {
      top = row;
    }
  }
  const matchingIncident = incidents.find((inc) => inc.issueKey === top.issueKey);
  const sourceEventIds = matchingIncident ? [matchingIncident.eventId] : top.sourceEventIds.slice(-1);
  return {
    id: "toughestRejection",
    title: "Toughest Rejection",
    summary: trimToSingleLine(
      `${top.issueKey} (${top.finalState}, ${top.attempts ?? 1} attempt(s)): ${top.reason ?? "failed verification gates"}`,
      160
    ),
    issueKey: top.issueKey,
    sourceEventIds,
  };
}

const LILITH_COMPLAINT_BUCKETS: ReadonlyArray<{
  category: string;
  keywords: readonly string[];
}> = [
  { category: "accessibility & labels", keywords: ["accessibility", "label", "keyboard", "aria", "tabindex", "span"] },
  { category: "const & mutability", keywords: ["const", "reassign", "mutable", "let"] },
  { category: "regex & backtracking", keywords: ["regex", "backtrack", "s5852", "redos"] },
  { category: "security & injection", keywords: ["security", "vulnerability", "eval", "xss", "secret", "token"] },
  { category: "tests & coverage", keywords: ["test", "coverage", "skip", "regression"] },
];

function classifyLilithComplaint(message: string): string {
  const low = message.toLowerCase();
  for (const bucket of LILITH_COMPLAINT_BUCKETS) {
    if (bucket.keywords.some((kw) => low.includes(kw))) {
      return bucket.category;
    }
  }
  return "general verification risk";
}

function pickLilithTopComplaintAward(
  events: readonly LedgerEvent[]
): LilithTopComplaintAward | null {
  const relevant = events.filter((ev) => {
    if (ev.agent === "lilith" && ev.type === "gate_result") {
      const status = String((ev.data?.gate as Record<string, unknown> | undefined)?.status ?? "").toUpperCase();
      return status === "FAIL" || status === "INCONCLUSIVE";
    }
    return ev.type === "queued_for_human" && ev.message.toLowerCase().includes("lilith");
  });

  if (relevant.length === 0) {
    return null;
  }

  const byCategory = new Map<string, { eventIds: string[]; issueKeys: string[] }>();
  for (const ev of relevant) {
    const category = classifyLilithComplaint(ev.message);
    const entry = byCategory.get(category) ?? { eventIds: [], issueKeys: [] };
    entry.eventIds.push(ev.id);
    if (ev.issueKey) {
      entry.issueKeys.push(ev.issueKey);
    }
    byCategory.set(category, entry);
  }

  let topCategory = "general verification risk";
  let topEntry: { eventIds: string[]; issueKeys: string[] } | undefined;
  for (const [category, entry] of byCategory.entries()) {
    if (!topEntry || entry.eventIds.length > topEntry.eventIds.length) {
      topCategory = category;
      topEntry = entry;
    }
  }

  if (!topEntry) {
    return null;
  }

  return {
    id: "lilithTopComplaint",
    title: "Lilith's Top Complaint",
    category: topCategory,
    count: topEntry.eventIds.length,
    summary: trimToSingleLine(
      `Flagged "${topCategory}" across ${topEntry.eventIds.length} event(s).`,
      160
    ),
    ...(topEntry.issueKeys[0] ? { issueKey: topEntry.issueKeys[0] } : {}),
    sourceEventIds: topEntry.eventIds,
  };
}

/**
 * Computes the single-source-of-truth `ReportData` structure deterministically from
 * `LedgerEvent[]` and optional before/after SonarQube snapshots.
 */
export function buildReportData(
  rawEvents: readonly LedgerEvent[],
  sonarBeforeOrEvidence?: SonarSnapshotMetrics | SonarBeforeAfterEvidence,
  sonarAfter?: SonarSnapshotMetrics
): ReportData {
  const events = dedupeById(rawEvents);
  const summary = buildReportSummary(events);
  const sonarEvidence = normalizeSonarArg(sonarBeforeOrEvidence, sonarAfter);
  const issues = buildIssueRecords(events, summary);
  const mergedIssues = issues.filter((i) => i.finalState === "MERGED");
  const needsYou = issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const rejectedIssues = issues.filter((i) => i.finalState === "REJECTED");
  const rolledBackIssues = issues.filter((i) => i.finalState === "ROLLED_BACK");
  const incidents = buildIncidentRecords(summary);
  const crashAndRetry = collectCrashAndRetryFacts(events, summary);
  const milestoneEventIds = collectMilestones(events);
  const sonar = buildSonarComparison(summary, sonarEvidence);

  const awards: ReportAwards = {
    bestCatch: pickBestCatchAward(events),
    mostConfidentWrongAnswer: pickMostConfidentWrongAnswerAward(events),
    biggestFix: pickBiggestFixAward(mergedIssues),
    toughestRejection: pickToughestRejectionAward(
      rejectedIssues.length > 0 ? rejectedIssues : rolledBackIssues,
      incidents
    ),
    lilithTopComplaint: pickLilithTopComplaintAward(events),
  };

  return {
    shiftId: summary.shiftId,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
    uptimeSeconds: summary.uptimeSeconds,
    hasSynthetic: summary.hasSynthetic,
    headline: {
      attempted: summary.attempted,
      merged: summary.merged,
      needsHuman: summary.needsHuman,
      rejected: summary.rejected,
      rolledBack: summary.rolledBack,
      crashes: summary.crashes,
      retriesAfterCrash: summary.retriesAfterCrash,
      debtMinutesBurned: summary.debtMinutesBurned,
      costUsd: summary.costUsd,
    },
    costUsd: summary.costUsd,
    costPerMergeUsd:
      summary.merged > 0 ? Number((summary.costUsd / summary.merged).toFixed(4)) : null,
    sonar,
    issues,
    mergedIssues,
    needsYou,
    rejectedIssues,
    rolledBackIssues,
    incidents,
    crashAndRetry,
    awards,
    milestoneEventIds,
    summary,
  };
}

/**
 * Shared consistency audit proving key figures and URLs in any rendered output match `ReportData`.
 */
export function verifyOutputConsistency(
  rendered: string,
  data: ReportData,
  options: {
    requireShiftId?: boolean;
    requireHeadlineCounts?: boolean;
    requireCost?: boolean;
    requireDebt?: boolean;
    requireNeedsYouLinks?: boolean;
  } = {}
): ReportConsistencyAudit {
  const mismatches: string[] = [];
  if (options.requireShiftId !== false && !rendered.includes(data.shiftId)) {
    mismatches.push(`Output missing shiftId '${data.shiftId}'.`);
  }
  if (options.requireHeadlineCounts !== false) {
    const requiredTokens = [
      String(data.headline.attempted),
      String(data.headline.merged),
      String(data.headline.needsHuman),
      String(data.headline.rejected),
      String(data.headline.rolledBack),
    ];
    for (const tok of requiredTokens) {
      if (!rendered.includes(tok)) {
        mismatches.push(`Output missing headline figure '${tok}'.`);
      }
    }
  }
  if (options.requireCost && !rendered.includes(data.costUsd.toFixed(2))) {
    mismatches.push(`Output missing cost '$${data.costUsd.toFixed(2)}'.`);
  }
  if (options.requireDebt && !rendered.includes(`${data.sonar.estimatedDebtBurned}m`)) {
    mismatches.push(`Output missing debt burned '${data.sonar.estimatedDebtBurned}m'.`);
  }
  if (options.requireNeedsYouLinks) {
    for (const item of data.needsYou) {
      if (item.prUrl && !rendered.includes(item.prUrl)) {
        mismatches.push(`Output missing NEEDS_HUMAN PR link for ${item.issueKey}.`);
      }
    }
  }
  return {
    consistent: mismatches.length === 0,
    mismatches,
  };
}
