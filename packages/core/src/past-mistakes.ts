import type { LedgerEvent, SonarIssue } from "@vegapunk/contract";

export interface PastMistakeContext {
  feedback: string;
  maxAttemptSeen: number;
  lastRejectedMessage?: string;
}

function appendRuleSpecificCoaching(
  tips: Set<string>,
  combinedFailures: string,
  issue: Pick<SonarIssue, "rule" | "file">
): void {
  const lower = combinedFailures.toLowerCase();

  if (
    lower.includes("sonar_pr_gate") ||
    lower.includes("introduced new sonarqube issues")
  ) {
    if (issue.rule === "typescript:S6852" || issue.rule === "typescript:S6848") {
      tips.add(
        "CRITICAL: Previously adding tabIndex/role onto a non-native element triggered a NEW SonarQube smell (S6848/S6852) and failed SonarCloud PR Gate. Instead of leaving a non-native <span>/<div role='button'>, replace it with a native semantic element (e.g. <button type=\"button\"> preserving styles/handlers) or complete native accessibility so ZERO new SonarQube issues are introduced."
      );
    } else {
      tips.add(
        "Previous PR introduced a new SonarQube issue on SonarCloud PR Gate. Check that your fix does not trade one Sonar smell for another."
      );
    }
  }

  if (lower.includes("scope_ok") || lower.includes("modified unexpected file")) {
    tips.add(
      `Previous attempt failed scope_ok by modifying files outside ${issue.file}. Restrict edits strictly to ${issue.file}.`
    );
  }

  if (lower.includes("eol-last") || lower.includes("invalid character") || lower.includes("parsing error")) {
    tips.add(
      "Previous attempt failed ESLint parsing/formatting. Keep valid JSX/TS syntax, preserve clean EOF newline, and avoid stray characters."
    );
  }

  if (lower.includes("ts2345") || lower.includes("type 'error' is not assignable")) {
    tips.add(
      "Previous attempt broke TypeScript callers/unit tests by narrowing or altering existing type signatures. Preserve existing callers' compatibility without modifying test files."
    );
  }

  if (lower.includes("ci_checks") || lower.includes("github actions ci failed")) {
    tips.add(
      "Previous PR failed GitHub Actions CI. Ensure TypeScript compilation, bundler compatibility, and unit tests all pass cleanly."
    );
  }
}

function parseAttemptFromEventId(eventId: string): number {
  const lastColon = eventId.lastIndexOf(":");
  if (lastColon < 0 || lastColon === eventId.length - 1) {
    return 1;
  }
  const suffix = eventId.slice(lastColon + 1);
  if (!/^\d+$/.test(suffix)) {
    return 1;
  }
  const parsed = Number.parseInt(suffix, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/**
 * Builds targeted retry guidance from previous rejected/failed ledger events and Omega
 * conflict memory so Edison does not repeat the same mistake on patrol retry or new issues.
 */
export function buildPastMistakeFeedback(params: {
  events: readonly LedgerEvent[];
  issue: Pick<SonarIssue, "key" | "rule" | "file">;
  memoryLessons?: readonly string[];
  synthesizedHint?: string | null;
  maxLength?: number;
}): PastMistakeContext {
  const { events, issue, memoryLessons = [], synthesizedHint } = params;
  const maxLength = params.maxLength ?? 2_600;

  let maxAttemptSeen = 1;
  let lastRejectedMessage: string | undefined;
  const gateFailures: string[] = [];
  const failureTails: string[] = [];

  for (const ev of events) {
    if (ev.issueKey !== issue.key) {
      continue;
    }
    const idAttempt = parseAttemptFromEventId(ev.id);
    if (idAttempt > maxAttemptSeen) {
      maxAttemptSeen = idAttempt;
    }
    const rawAttempt = ev.data?.attempt;
    if (typeof rawAttempt === "number" && rawAttempt > maxAttemptSeen) {
      maxAttemptSeen = rawAttempt;
    }
    if (ev.type === "issue_rejected") {
      lastRejectedMessage = ev.message;
    }
    if (ev.type === "gate_result") {
      const gate = ev.data?.gate as
        | {
            gateId?: unknown;
            status?: unknown;
            reason?: unknown;
            evidence?: { after?: { failureOutput?: unknown } };
          }
        | undefined;
      const status = typeof gate?.status === "string" ? gate.status : "";
      if (status === "fail" || status === "inconclusive") {
        const line = `- ${String(gate?.gateId ?? "gate")} [${status}]: ${String(gate?.reason ?? ev.message)}`;
        if (!gateFailures.includes(line)) {
          gateFailures.push(line);
        }
        const tail = gate?.evidence?.after?.failureOutput;
        if (typeof tail === "string" && tail.trim()) {
          failureTails.push(tail.trim().slice(-600));
        }
      }
    }
  }

  const tips = new Set<string>();
  const combinedText = [lastRejectedMessage ?? "", ...gateFailures, ...memoryLessons].join("\n");
  appendRuleSpecificCoaching(tips, combinedText, issue);

  const sections: string[] = [];
  if (synthesizedHint?.trim()) {
    sections.push(`Pythagoras Root-Cause Diagnosis: ${synthesizedHint.trim()}`);
  }
  if (lastRejectedMessage) {
    sections.push(`Previous Rejection Summary: ${lastRejectedMessage}`);
  }
  if (gateFailures.length > 0) {
    sections.push(`Previous Failed Gates:\n${gateFailures.slice(-6).join("\n")}`);
  }
  if (tips.size > 0) {
    sections.push(
      `Lessons Learned (MUST AVOID REPEATING):\n${Array.from(tips)
        .map((t) => `- ${t}`)
        .join("\n")}`
    );
  }
  if (memoryLessons.length > 0) {
    sections.push(
      `Omega Memory Rule Conflicts for ${issue.rule}:\n${memoryLessons
        .slice(0, 3)
        .map((m) => `- ${m}`)
        .join("\n")}`
    );
  }
  if (failureTails.length > 0) {
    sections.push(`Last Failing Verification Tail:\n${failureTails[failureTails.length - 1]!}`);
  }

  return {
    feedback: sections.join("\n\n").slice(0, maxLength),
    maxAttemptSeen,
    ...(lastRejectedMessage ? { lastRejectedMessage } : {}),
  };
}

/**
 * Reconstructs a `SonarIssue` record from its `issue_claimed` ledger event when a live
 * issue source lookup returns null or is unavailable.
 */
export function reconstructIssueFromLedger(
  events: readonly LedgerEvent[],
  issueKey: string
): SonarIssue | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]!;
    if (ev.issueKey !== issueKey || ev.type !== "issue_claimed") {
      continue;
    }
    const data = ev.data ?? {};
    const rule = typeof data.rule === "string" ? data.rule : "";
    const file = typeof data.file === "string" ? data.file : "";
    if (!rule || !file) {
      continue;
    }
    const effortMinutes =
      typeof data.effortMinutes === "number" && Number.isFinite(data.effortMinutes)
        ? data.effortMinutes
        : 5;
    return {
      key: issueKey,
      rule,
      type: typeof data.type === "string" ? data.type : "CODE_SMELL",
      severity: typeof data.severity === "string" ? data.severity : "MAJOR",
      file,
      effortMinutes,
      message:
        typeof data.issueMessage === "string" && data.issueMessage.trim()
          ? data.issueMessage
          : ev.message,
      ...(typeof data.line === "number" ? { line: data.line } : {}),
    };
  }
  return undefined;
}
