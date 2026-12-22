import type { LedgerEvent } from "@vegapunk/contract";
import { pickTemplate } from "./comic.js";
import { buildReportData } from "./report-data.js";
import { scrubReportText, trimToSingleLine } from "./scrub.js";
import type {
  ReportData,
  ReportSatelliteKey,
  SonarBeforeAfterEvidence,
} from "./types.js";

export interface VoiceSatelliteProfile {
  satellite: ReportSatelliteKey;
  speakerLabel: string;
  pitch: number;
  rate: number;
}

export interface VoiceScriptLine {
  satellite: ReportSatelliteKey;
  speakerLabel: string;
  pitch: number;
  rate: number;
  text: string;
  spokenText: string;
  sourceEventIds: string[];
  durationSecondsEst: number;
}

export interface VoiceScript {
  shiftId: string;
  hasSynthetic: boolean;
  headline: string;
  estimatedTotalSeconds: number;
  fullText: string;
  lines: VoiceScriptLine[];
  allSourceEventIds: string[];
}

const VOICE_PROFILES: Record<ReportSatelliteKey, VoiceSatelliteProfile> = {
  shaka: { satellite: "shaka", speakerLabel: "Shaka (Dispatch Lead)", pitch: 0.94, rate: 0.97 },
  edison: { satellite: "edison", speakerLabel: "Edison (Workshop Fixer)", pitch: 1.12, rate: 1.06 },
  pythagoras: { satellite: "pythagoras", speakerLabel: "Pythagoras (Gate Verifier)", pitch: 1.0, rate: 0.98 },
  lilith: { satellite: "lilith", speakerLabel: "Lilith (Red-Team Audit)", pitch: 1.18, rate: 1.02 },
  york: { satellite: "york", speakerLabel: "York (Budget Clerk)", pitch: 0.88, rate: 0.95 },
  atlas: { satellite: "atlas", speakerLabel: "Atlas (Main Patrol)", pitch: 0.82, rate: 1.0 },
};

function estimateSpokenSeconds(text: string, rate: number): number {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
  const wordsPerSecond = 2.6 * Math.max(0.7, rate);
  return Math.max(2, Math.round(words / wordsPerSecond));
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalizes opaque Sonar issue keys and date-stamped shift IDs into natural
 * spoken phrases so Web Speech TTS never spells out raw IDs character by character.
 */
export function normalizeVoiceSpokenText(text: string, shiftId?: string): string {
  let out = text;
  if (shiftId?.trim()) {
    const escapedShift = escapeRegExp(shiftId.trim());
    out = out.replace(new RegExp(`\\bShift\\s+${escapedShift}\\b`, "gi"), "the night shift");
    out = out.replace(new RegExp(`\\b${escapedShift}\\b`, "g"), "the night shift");
  }
  out = out.replaceAll(/\bShift\s+(?:night|live|final|fake|real)-[A-Za-z0-9_-]+\b/gi, "the night shift");
  out = out.replaceAll(/\bAaK[A-Za-z0-9_-]{6,}\b/g, "the issue id");
  out = out.replaceAll(/\bVP-\d+\b/g, "the issue id");
  out = out.replaceAll(/\b1\s+([a-z]+)\((?:es|s)\)/gi, "1 $1");
  out = out.replaceAll("(es)", "es").replaceAll("(s)", "s");
  if (out.length > 0 && out[0]! >= "a" && out[0]! <= "z") {
    out = `${out[0]!.toUpperCase()}${out.slice(1)}`;
  }
  return trimToSingleLine(out, 220);
}

function pickFallbackEventIds(data: ReportData): string[] {
  const fallback = [
    ...data.milestoneEventIds.shiftStarted.slice(0, 1),
    ...data.milestoneEventIds.shiftEnded.slice(0, 1),
  ];
  if (fallback.length > 0) {
    return fallback;
  }
  return data.issues[0]?.sourceEventIds.slice(0, 1) ?? [];
}

function buildShakaLine(data: ReportData): VoiceScriptLine {
  const h = data.headline;
  const shiftId = scrubReportText(data.shiftId);
  const prefix = data.hasSynthetic ? "SIMULATED briefing. " : "";
  let pool: string[];
  if (h.attempted === 0) {
    pool = [
      `${prefix}Good morning. Shift ${shiftId} logged zero attempted issues overnight.`,
      `${prefix}Shift ${shiftId} closed with 0 attempted issues on the ledger.`,
    ];
  } else if (h.rejected === 0 && h.rolledBack === 0 && h.needsHuman === 0) {
    pool = [
      `${prefix}Good morning. Shift ${shiftId} attempted ${h.attempted} issues and landed ${h.merged} under green gates.`,
      `${prefix}Shift ${shiftId} dispatched ${h.attempted} items cleanly, merging ${h.merged}.`,
    ];
  } else {
    pool = [
      `${prefix}Good morning. Shift ${shiftId} tried ${h.attempted} issues: ${h.merged} merged, ${h.needsHuman} await your review, and ${h.rejected} failed gates.`,
      `${prefix}Shift ${shiftId} finished with ${h.merged} merged of ${h.attempted} tried, leaving ${h.needsHuman} for human eyes.`,
    ];
  }
  const text = trimToSingleLine(scrubReportText(pickTemplate(data.shiftId, "voice-shaka", pool)), 200);
  const spokenText = normalizeVoiceSpokenText(text, data.shiftId);
  const ids = [
    ...data.milestoneEventIds.shiftStarted.slice(0, 1),
    ...data.milestoneEventIds.batchSelected.slice(0, 1),
    ...data.milestoneEventIds.shiftEnded.slice(0, 1),
  ];
  const profile = VOICE_PROFILES.shaka;
  return {
    ...profile,
    text,
    spokenText,
    sourceEventIds: ids.length > 0 ? ids : pickFallbackEventIds(data),
    durationSecondsEst: estimateSpokenSeconds(spokenText, profile.rate),
  };
}

function buildEdisonLine(data: ReportData): VoiceScriptLine {
  const h = data.headline;
  const biggest = data.awards.biggestFix;
  const bestCatch = data.mergedIssues[0];
  let pool: string[];
  if (biggest && biggest.issueKey) {
    const key = scrubReportText(biggest.issueKey);
    pool = [
      `Workshop report: Tirion patches cleared ${h.merged} fixes, led by ${key}.`,
      `I shipped ${h.merged} green patches across ${h.attempted} tasks; ${key} knocked down the biggest chunk.`,
    ];
  } else if (h.attempted === 0) {
    pool = [
      "Workshop stood idle overnight with 0 fixes queued.",
      "No active patches ran in the workshop for this shift.",
    ];
  } else {
    pool = [
      `Workshop ran Tirion fixes across ${h.attempted} issues with ${h.merged} landing cleanly.`,
      `Dispatched isolated worktrees for ${h.attempted} tasks; ${h.merged} cleared verification.`,
    ];
  }
  const text = trimToSingleLine(scrubReportText(pickTemplate(data.shiftId, "voice-edison", pool)), 190);
  const spokenText = normalizeVoiceSpokenText(text, data.shiftId);
  const ids = [
    ...(biggest?.sourceEventIds.slice(0, 2) ?? []),
    ...(bestCatch?.sourceEventIds.slice(0, 1) ?? []),
  ];
  const profile = VOICE_PROFILES.edison;
  return {
    ...profile,
    text,
    spokenText,
    sourceEventIds: ids.length > 0 ? [...new Set(ids)] : pickFallbackEventIds(data),
    durationSecondsEst: estimateSpokenSeconds(spokenText, profile.rate),
  };
}

function buildPythagorasLine(data: ReportData): VoiceScriptLine {
  const h = data.headline;
  const deltaText =
    data.sonar.sonarMeasuredDelta !== null
      ? `Sonar measured a ${data.sonar.sonarMeasuredDelta}m delta vs ${h.debtMinutesBurned}m estimated.`
      : `Estimated debt burned stands at ${h.debtMinutesBurned}m.`;
  let pool: string[];
  if (h.rejected > 0) {
    const rej = data.rejectedIssues[0];
    const sample = rej ? scrubReportText(rej.issueKey) : "failing candidates";
    pool = [
      `Gates blocked ${h.rejected} fix(es), including ${sample}. ${deltaText}`,
      `Verification rejected ${h.rejected} patch(es); ${sample} stayed out of main. ${deltaText}`,
    ];
  } else {
    pool = [
      `Every PR gate evaluated with ${h.rejected} rejections. ${deltaText}`,
      `Checks held steady with 0 rejections recorded. ${deltaText}`,
    ];
  }
  const text = trimToSingleLine(scrubReportText(pickTemplate(data.shiftId, "voice-pyth", pool)), 200);
  const spokenText = normalizeVoiceSpokenText(text, data.shiftId);
  const ids = [
    ...(data.rejectedIssues[0]?.sourceEventIds.slice(-2) ?? []),
    ...(data.mergedIssues[0]?.sourceEventIds.slice(-1) ?? []),
  ];
  const profile = VOICE_PROFILES.pythagoras;
  return {
    ...profile,
    text,
    spokenText,
    sourceEventIds: ids.length > 0 ? [...new Set(ids)] : pickFallbackEventIds(data),
    durationSecondsEst: estimateSpokenSeconds(spokenText, profile.rate),
  };
}

function buildLilithLine(data: ReportData): VoiceScriptLine {
  const h = data.headline;
  const firstNeed = data.needsYou[0];
  let pool: string[];
  if (h.needsHuman > 0 && firstNeed) {
    const key = scrubReportText(firstNeed.issueKey);
    pool = [
      `I quarantined ${h.needsHuman} sensitive PR(s) like ${key} for human approval.`,
      `No auto-merge on risky code: ${h.needsHuman} item(s), starting with ${key}, need your signature.`,
    ];
  } else {
    pool = [
      "Red-team perimeter stayed tight with 0 sensitive PRs needing manual hold.",
      "Nothing sneaky crossed the perimeter; 0 items await manual review.",
    ];
  }
  const text = trimToSingleLine(scrubReportText(pickTemplate(data.shiftId, "voice-lilith", pool)), 190);
  const spokenText = normalizeVoiceSpokenText(text, data.shiftId);
  const ids = [
    ...(data.needsYou.slice(0, 2).flatMap((n) => n.sourceEventIds.slice(-1))),
    ...(data.awards.lilithTopComplaint?.sourceEventIds.slice(0, 1) ?? []),
  ];
  const profile = VOICE_PROFILES.lilith;
  return {
    ...profile,
    text,
    spokenText,
    sourceEventIds: ids.length > 0 ? [...new Set(ids)] : pickFallbackEventIds(data),
    durationSecondsEst: estimateSpokenSeconds(spokenText, profile.rate),
  };
}

function buildYorkLine(data: ReportData): VoiceScriptLine {
  const cost = data.costUsd.toFixed(2);
  const perMerge =
    data.costPerMergeUsd !== null ? `$${data.costPerMergeUsd.toFixed(2)} per merge` : "0 merges";
  const pool = [
    `Budget tally: $${cost} spent across ${data.headline.attempted} issue(s), averaging ${perMerge}.`,
    `Ledger closed at $${cost} total spend (${perMerge}) with ${data.crashAndRetry.retriesAfterCrash} post-crash step retries.`,
  ];
  const text = trimToSingleLine(scrubReportText(pickTemplate(data.shiftId, "voice-york", pool)), 190);
  const spokenText = normalizeVoiceSpokenText(text, data.shiftId);
  const ids = [
    ...data.milestoneEventIds.budgetUpdate.slice(-2),
    ...data.milestoneEventIds.reportWritten.slice(-1),
  ];
  const profile = VOICE_PROFILES.york;
  return {
    ...profile,
    text,
    spokenText,
    sourceEventIds: ids.length > 0 ? [...new Set(ids)] : pickFallbackEventIds(data),
    durationSecondsEst: estimateSpokenSeconds(spokenText, profile.rate),
  };
}

function buildAtlasLine(data: ReportData): VoiceScriptLine {
  const h = data.headline;
  const rb = data.rolledBackIssues[0];
  let pool: string[];
  if (h.rolledBack > 0 && rb) {
    const key = scrubReportText(rb.issueKey);
    pool = [
      `Post-merge patrol spotted red checks and executed ${h.rolledBack} rollback(s), including ${key}. Main is protected.`,
      `I pulled ${h.rolledBack} merge(s) back at the dock, led by ${key}, so main stays clean.`,
    ];
  } else if (data.crashAndRetry.crashes > 0) {
    pool = [
      `Zero reverts needed on patrol; watchdog recovered from ${data.crashAndRetry.crashes} blackout(s) with no lost ledger state.`,
      `Recovered after ${data.crashAndRetry.crashes} crash(es) and closed watch with 0 rollbacks on main.`,
    ];
  } else {
    pool = [
      "Post-merge patrol wrapped with 0 rollbacks and a green main branch. Over to you.",
      "Harbor quiet through dawn: 0 rollbacks, 0 crashes. Shift handoff complete.",
    ];
  }
  const text = trimToSingleLine(scrubReportText(pickTemplate(data.shiftId, "voice-atlas", pool)), 200);
  const spokenText = normalizeVoiceSpokenText(text, data.shiftId);
  const ids = [
    ...data.milestoneEventIds.rollback.slice(0, 2),
    ...data.milestoneEventIds.patrolTick.slice(-1),
    ...data.crashAndRetry.crashEventIds.slice(0, 1),
  ];
  const profile = VOICE_PROFILES.atlas;
  return {
    ...profile,
    text,
    spokenText,
    sourceEventIds: ids.length > 0 ? [...new Set(ids)] : pickFallbackEventIds(data),
    durationSecondsEst: estimateSpokenSeconds(spokenText, profile.rate),
  };
}

/**
 * Generates a deterministic multi-satellite spoken briefing (~30-45s) strictly
 * from `ReportData`, attaching verifiable `sourceEventIds` to every spoken beat.
 */
export function buildVoiceScript(data: ReportData): VoiceScript {
  const lines = [
    buildShakaLine(data),
    buildEdisonLine(data),
    buildPythagorasLine(data),
    buildLilithLine(data),
    buildYorkLine(data),
    buildAtlasLine(data),
  ];
  const estimatedTotalSeconds = lines.reduce((acc, l) => acc + l.durationSecondsEst, 0);
  const allSourceEventIds = [...new Set(lines.flatMap((l) => l.sourceEventIds))];
  const simPrefix = data.hasSynthetic ? "[SIMULATED] " : "";
  const headline = `${simPrefix}Vegapunk Crew Briefing — Shift ${scrubReportText(data.shiftId)}`;
  const fullText = lines.map((l) => `${l.speakerLabel}: ${l.text}`).join("\n");

  return {
    shiftId: scrubReportText(data.shiftId),
    hasSynthetic: data.hasSynthetic,
    headline,
    estimatedTotalSeconds,
    fullText,
    lines,
    allSourceEventIds,
  };
}

/**
 * Convenience builder producing `VoiceScript` directly from raw ledger events + optional Sonar snapshots.
 */
export function buildVoiceScriptFromEvents(
  rawEvents: readonly LedgerEvent[],
  sonarEvidence?: SonarBeforeAfterEvidence
): VoiceScript {
  return buildVoiceScript(buildReportData(rawEvents, sonarEvidence));
}
