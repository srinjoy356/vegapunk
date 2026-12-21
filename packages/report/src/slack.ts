import { buildDeterministicSatelliteNotes, sanitizeFailureDetail } from "./generator.js";
import type { MorningReportOutput, ReportSatelliteKey } from "./types.js";

export type SlackFetchLike = typeof globalThis.fetch;

export interface SlackDisabledConfig {
  enabled: false;
}

export interface SlackEnabledConfig {
  enabled: true;
  token: string;
  channelId: string;
  apiBaseUrl: string;
  timeoutMs: number;
  maxRetries: number;
}

export type SlackConfig = SlackDisabledConfig | SlackEnabledConfig;

export type SlackErrorKind =
  | "config_error"
  | "auth_error"
  | "channel_error"
  | "rate_limited"
  | "network_error"
  | "http_error"
  | "parse_error"
  | "api_error";

export interface SlackActionButton {
  type: "button";
  action_id: string;
  text: {
    type: "plain_text";
    text: string;
    emoji?: boolean;
  };
  style?: "primary" | "danger";
  value: string;
}

export interface SlackTextBlock {
  type: "header" | "section" | "context" | "divider" | "actions";
  block_id?: string;
  text?: {
    type: "plain_text" | "mrkdwn";
    text: string;
    emoji?: boolean;
  };
  fields?: Array<{
    type: "mrkdwn";
    text: string;
  }>;
  elements?: Array<
    | {
        type: "mrkdwn" | "plain_text";
        text: string;
      }
    | SlackActionButton
  >;
}

export interface SlackPostMessagePayload {
  channel: string;
  text: string;
  blocks: SlackTextBlock[];
  mrkdwn: true;
  unfurl_links: false;
  unfurl_media: false;
}

export interface SlackReceiptStore {
  read: (shiftId: string) => SlackDeliveryReceipt | null;
  write: (receipt: SlackDeliveryReceipt) => void;
}

export interface SlackPublishOptions {
  config: SlackEnabledConfig;
  reportUrl?: string;
  receiptStore?: SlackReceiptStore;
  force?: boolean;
  fetchImpl?: SlackFetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetryDelayMs?: number;
  now?: () => Date;
}

export interface SlackDeliveryReceipt {
  v: 1;
  shiftId: string;
  channel: string;
  ts: string;
  deliveredAt: string;
}

export interface SlackPublishResult {
  status: "sent" | "skipped_duplicate";
  shiftId: string;
  channel: string;
  ts: string;
  attempts: number;
}

const DEFAULT_SLACK_API_BASE_URL = "https://slack.com/api";
const DEFAULT_SLACK_TIMEOUT_MS = 15_000;
const DEFAULT_SLACK_MAX_RETRIES = 2;
const DEFAULT_MAX_RETRY_DELAY_MS = 5_000;
const MAX_SLACK_HEADER_CHARS = 150;
const MAX_SLACK_SECTION_CHARS = 2_900;
const MAX_SLACK_FALLBACK_TEXT_CHARS = 3_500;
const MAX_SLACK_BLOCKS = 45;

const AUTH_ERROR_CODES = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "missing_scope",
  "ekm_access_denied",
]);

const CHANNEL_ERROR_CODES = new Set([
  "channel_not_found",
  "not_in_channel",
  "is_archived",
  "channel_is_read_only",
  "restricted_action",
]);

const SLACK_TOKEN_PREFIXES = ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxe-"];

/** Redacts any configured Slack token or `xox*-` token substring from diagnostics. */
export function sanitizeSlackMessage(
  message: string,
  extraSecrets: readonly (string | undefined)[] = []
): string {
  let out = message;
  for (const secret of extraSecrets) {
    if (secret && secret.length > 0 && out.includes(secret)) {
      out = out.split(secret).join("***");
    }
  }
  for (const prefix of SLACK_TOKEN_PREFIXES) {
    let idx = out.indexOf(prefix);
    while (idx !== -1) {
      let end = idx + prefix.length;
      while (end < out.length && !/[\s"'`<>)}\],;]/.test(out[end]!)) {
        end += 1;
      }
      out = `${out.slice(0, idx)}***${out.slice(end)}`;
      idx = out.indexOf(prefix, idx + 3);
    }
  }
  return out;
}

export class SlackDeliveryError extends Error {
  readonly kind: SlackErrorKind;
  readonly retryable: boolean;
  readonly status?: number;
  readonly slackError?: string;
  readonly retryAfterSeconds?: number;

  constructor(params: {
    kind: SlackErrorKind;
    message: string;
    retryable: boolean;
    status?: number;
    slackError?: string;
    retryAfterSeconds?: number;
    secrets?: readonly (string | undefined)[];
  }) {
    super(sanitizeSlackMessage(params.message, params.secrets));
    this.name = "SlackDeliveryError";
    this.kind = params.kind;
    this.retryable = params.retryable;
    this.status = params.status;
    this.slackError = params.slackError;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min = 0
): number {
  if (!raw?.trim()) {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

function parseBooleanFlag(raw: string | undefined): boolean {
  if (!raw) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

/**
 * Loads Slack notification configuration from environment variables without
 * ever leaking tokens or requiring Slack unless `SLACK_ENABLED=true`.
 */
export function loadSlackConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): SlackConfig {
  if (!parseBooleanFlag(env.SLACK_ENABLED)) {
    return { enabled: false };
  }

  const token = env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new SlackDeliveryError({
      kind: "config_error",
      message: "SLACK_BOT_TOKEN is required when SLACK_ENABLED=true.",
      retryable: false,
    });
  }

  const channelId = env.SLACK_CHANNEL_ID?.trim();
  if (!channelId) {
    throw new SlackDeliveryError({
      kind: "config_error",
      message: "SLACK_CHANNEL_ID is required when SLACK_ENABLED=true.",
      retryable: false,
      secrets: [token],
    });
  }

  let apiBaseUrl = env.SLACK_API_BASE_URL?.trim() || DEFAULT_SLACK_API_BASE_URL;
  while (apiBaseUrl.endsWith("/")) {
    apiBaseUrl = apiBaseUrl.slice(0, -1);
  }

  return {
    enabled: true,
    token,
    channelId,
    apiBaseUrl,
    timeoutMs: parsePositiveInt(env.SLACK_TIMEOUT_MS, DEFAULT_SLACK_TIMEOUT_MS, 100),
    maxRetries: parsePositiveInt(env.SLACK_MAX_RETRIES, DEFAULT_SLACK_MAX_RETRIES, 0),
  };
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const suffix = "\n…(truncated)";
  const cut = Math.max(0, maxChars - suffix.length);
  return `${text.slice(0, cut)}${suffix}`;
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}h ${m}m ${s}s`;
}

function formatSignedDelta(delta: number, suffix = ""): string {
  return delta > 0 ? `+${delta}${suffix}` : `${delta}${suffix}`;
}

function escapeMrkdwn(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function formatMrkdwnLink(url: string, label: string): string {
  return `<${url}|${escapeMrkdwn(label)}>`;
}

function normalizeHttpUrl(raw: string | undefined): string | undefined {
  if (!raw?.trim()) {
    return undefined;
  }
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function extractPrNumberFromUrl(prUrl: string | undefined): number | undefined {
  if (!prUrl?.trim()) {
    return undefined;
  }
  const match = /\/pull\/(\d+)(?:[/?#]|$)/.exec(prUrl.trim());
  if (!match?.[1]) {
    return undefined;
  }
  const num = Number.parseInt(match[1], 10);
  return Number.isInteger(num) && num > 0 ? num : undefined;
}

function truncateButtonLabel(text: string, maxChars = 75): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function formatFailureForSlack(raw: string): string {
  return sanitizeFailureDetail(raw, 260);
}

function formatBoundedListSection(
  heading: string,
  items: readonly string[],
  emptyLine?: string
): SlackTextBlock | null {
  if (items.length === 0) {
    if (!emptyLine) {
      return null;
    }
    return {
      type: "section",
      text: {
        type: "mrkdwn",
        text: truncateText(`${heading}\n${emptyLine}`, MAX_SLACK_SECTION_CHARS),
      },
    };
  }
  const lines: string[] = [heading];
  let included = 0;
  for (const item of items) {
    const remaining = items.length - included;
    const candidate = `${lines.join("\n")}\n${item}`;
    const reserve = remaining > 1 ? 48 : 0;
    if (candidate.length + reserve > MAX_SLACK_SECTION_CHARS) {
      lines.push(`_…and ${remaining} more item(s)._`);
      break;
    }
    lines.push(item);
    included += 1;
  }
  return {
    type: "section",
    text: {
      type: "mrkdwn",
      text: truncateText(lines.join("\n"), MAX_SLACK_SECTION_CHARS),
    },
  };
}

const SATELLITE_DISPLAY_ORDER: ReadonlyArray<[ReportSatelliteKey, string]> = [
  ["shaka", "Shaka"],
  ["edison", "Edison"],
  ["pythagoras", "Pythagoras"],
  ["york", "York"],
  ["atlas", "Atlas"],
  ["lilith", "Lilith"],
];

/**
 * Formats an actual generated `MorningReportOutput` into a Slack `chat.postMessage`
 * Block Kit payload matching the Vegapunk Morning Report / Newspaper structure
 * (Headline Numbers, SonarQube Before/After, Needs You, WHAT WENT WRONG,
 * Evidence Badges, and 6-Agent Satellite Sign-Off) bounded safely within Slack limits.
 */
export function formatMorningReportSlackPayload(
  report: MorningReportOutput,
  options: { channelId: string; reportUrl?: string }
): SlackPostMessagePayload {
  const s = report.summary;
  if (!s?.shiftId?.trim()) {
    throw new SlackDeliveryError({
      kind: "config_error",
      message: "Cannot format Slack message: morning report summary is missing shiftId.",
      retryable: false,
    });
  }

  const headerTitle = truncateText(
    `${s.hasSynthetic ? "[SIMULATED] " : ""}Vegapunk Morning Report — Shift ${s.shiftId}`,
    MAX_SLACK_HEADER_CHARS
  );

  const blocks: SlackTextBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: headerTitle,
        emoji: true,
      },
    },
  ];

  if (s.hasSynthetic) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "*[SIMULATED]* Generated from synthetic ledger events.",
        },
      ],
    });
  }

  blocks.push({
    type: "section",
    text: {
      type: "mrkdwn",
      text: "*Headline Numbers*",
    },
    fields: [
      { type: "mrkdwn", text: `*Shift ID:*\n\`${escapeMrkdwn(s.shiftId)}\`` },
      { type: "mrkdwn", text: `*Attempted:*\n${s.attempted}` },
      { type: "mrkdwn", text: `*Merged (evidence-gated):*\n${s.merged}` },
      { type: "mrkdwn", text: `*Needs You:*\n${s.needsHuman}` },
      { type: "mrkdwn", text: `*Rejected by Verifier:*\n${s.rejected}` },
      { type: "mrkdwn", text: `*Rolled Back:*\n${s.rolledBack}` },
      { type: "mrkdwn", text: `*Crashes / Retries:*\n${s.crashes} / ${s.retriesAfterCrash}` },
      { type: "mrkdwn", text: `*Tech Debt Burned:*\n${s.debtMinutesBurned}m` },
      { type: "mrkdwn", text: `*Cost:*\n$${s.costUsd.toFixed(2)}` },
      { type: "mrkdwn", text: `*Uptime:*\n${formatDuration(s.uptimeSeconds)}` },
    ],
  });

  const sonar = report.sonarEvidence;
  if (sonar?.before && sonar?.after) {
    const b = sonar.before;
    const a = sonar.after;
    const sonarText = [
      `*SonarQube Before / After Evidence* (\`${escapeMrkdwn(a.projectKey)}\`)`,
      `• *Open Issues:* ${b.totalIssues} → ${a.totalIssues} (\`${formatSignedDelta(a.totalIssues - b.totalIssues)}\`)`,
      `• *Bugs:* ${b.bugs} → ${a.bugs} (\`${formatSignedDelta(a.bugs - b.bugs)}\`) | *Vulnerabilities:* ${b.vulnerabilities} → ${a.vulnerabilities} (\`${formatSignedDelta(a.vulnerabilities - b.vulnerabilities)}\`) | *Code Smells:* ${b.codeSmells} → ${a.codeSmells} (\`${formatSignedDelta(a.codeSmells - b.codeSmells)}\`)`,
      `• *Tech Debt:* ${b.debtMinutes}m → ${a.debtMinutes}m (\`${formatSignedDelta(a.debtMinutes - b.debtMinutes, "m")}\`)`,
    ].join("\n");
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: truncateText(sonarText, MAX_SLACK_SECTION_CHARS),
      },
    });
  } else if (sonar?.before || sonar?.after) {
    const snap = sonar.after ?? sonar.before!;
    const label = sonar.after ? "After" : "Baseline";
    const singleText = [
      `*SonarQube ${label} Snapshot* (\`${escapeMrkdwn(snap.projectKey)}\`)`,
      `• *Open Issues:* ${snap.totalIssues} (Bugs: ${snap.bugs}, Vulnerabilities: ${snap.vulnerabilities}, Code Smells: ${snap.codeSmells}, Hotspots: ${snap.securityHotspots})`,
      `• *Tech Debt:* ${snap.debtMinutes}m`,
    ].join("\n");
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: truncateText(singleText, MAX_SLACK_SECTION_CHARS),
      },
    });
  }

  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const needsHumanBlock = formatBoundedListSection(
    "*Needs You*",
    needsHumanRows.map((row) => {
      const prPart = row.prUrl ? formatMrkdwnLink(row.prUrl, "PR") : "No PR";
      const meta = [
        row.rule ? `rule:\`${escapeMrkdwn(row.rule)}\`` : null,
        row.file ? `file:\`${escapeMrkdwn(row.file)}\`` : null,
        row.attempts ? `attempts:${row.attempts}` : null,
      ].filter(Boolean);
      const metaText = meta.length > 0 ? ` (${meta.join(" | ")})` : "";
      const reason = row.reason ? ` — ${escapeMrkdwn(formatFailureForSlack(row.reason))}` : "";
      return `• *${escapeMrkdwn(row.issueKey)}*${metaText}: ${prPart}${reason}`;
    }),
    "_None — no items awaiting human approval._"
  );
  if (needsHumanBlock && blocks.length < MAX_SLACK_BLOCKS) {
    blocks.push(needsHumanBlock);
  }

  const approvalButtons: SlackActionButton[] = [];
  for (const row of needsHumanRows) {
    const prNumber = extractPrNumberFromUrl(row.prUrl);
    if (!row.prUrl || !prNumber) {
      continue;
    }
    approvalButtons.push({
      type: "button",
      action_id: `vegapunk_approve_pr:${row.issueKey}`.slice(0, 255),
      style: "primary",
      text: {
        type: "plain_text",
        text: truncateButtonLabel(`Approve PR #${prNumber} (${row.issueKey})`, 75),
        emoji: true,
      },
      value: JSON.stringify({
        shiftId: s.shiftId,
        issueKey: row.issueKey,
        prUrl: row.prUrl,
        prNumber,
      }),
    });
  }
  for (let i = 0; i < approvalButtons.length && blocks.length < MAX_SLACK_BLOCKS; i += 5) {
    blocks.push({
      type: "actions",
      block_id: `vegapunk_needs_human_actions_${Math.floor(i / 5) + 1}`,
      elements: approvalButtons.slice(i, i + 5),
    });
  }

  const failureBlock = formatBoundedListSection(
    "*WHAT WENT WRONG (Rejected / Rolled Back / Crashes)*",
    s.failures.map((f) => {
      const meta = [
        f.rule ? `rule:\`${escapeMrkdwn(f.rule)}\`` : null,
        f.file ? `file:\`${escapeMrkdwn(f.file)}\`` : null,
        f.failedGates?.length
          ? `failed:${f.failedGates.map((g) => `\`${escapeMrkdwn(g.gateId)}\``).join(",")}`
          : null,
      ].filter(Boolean);
      const metaText = meta.length > 0 ? `[${meta.join(" | ")}] ` : "";
      return `• *[${escapeMrkdwn(f.kind.toUpperCase())}]* \`${escapeMrkdwn(f.ts)}\` ${f.issueKey ? `(${escapeMrkdwn(f.issueKey)}) ` : ""}${metaText}${escapeMrkdwn(formatFailureForSlack(f.message))} (\`${escapeMrkdwn(f.eventId)}\`)`;
    }),
    "_No rejections, rollbacks, or crashes recorded this shift._"
  );
  if (failureBlock && blocks.length < MAX_SLACK_BLOCKS) {
    blocks.push(failureBlock);
  }

  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");
  const mergedBlock = formatBoundedListSection(
    "*Evidence Badges (Merged Fixes)*",
    mergedRows.map((row) => {
      const approvalBadge =
        row.humanApproved === true
          ? "approved:human"
          : row.humanApproved === false
            ? "approved:auto"
            : null;
      const badges = [
        row.rule ? `rule:\`${escapeMrkdwn(row.rule)}\`` : null,
        row.file ? `file:\`${escapeMrkdwn(row.file)}\`` : null,
        row.testsBefore && row.testsAfter
          ? `tests: ${escapeMrkdwn(row.testsBefore)}→${escapeMrkdwn(row.testsAfter)}`
          : null,
        row.prUrl ? formatMrkdwnLink(row.prUrl, "PR") : null,
        row.sonarUrl ? formatMrkdwnLink(row.sonarUrl, "Sonar") : null,
        row.commitSha ? `commit:\`${escapeMrkdwn(row.commitSha.slice(0, 7))}\`` : null,
        approvalBadge,
        `debt:-${row.debtMinutes}m`,
      ].filter(Boolean);
      return `• *${escapeMrkdwn(row.issueKey)}*: ${badges.join(" | ")}`;
    }),
    "_No merged fixes in this shift._"
  );
  if (mergedBlock && blocks.length < MAX_SLACK_BLOCKS) {
    blocks.push(mergedBlock);
  }

  const notes = report.satelliteNotes ?? buildDeterministicSatelliteNotes(s);
  const signOffBlock = formatBoundedListSection(
    "*Satellite Sign-Off*",
    SATELLITE_DISPLAY_ORDER.map(
      ([key, label]) => `• *${label}:* ${escapeMrkdwn(notes[key])}`
    )
  );
  if (signOffBlock && blocks.length < MAX_SLACK_BLOCKS) {
    blocks.push(signOffBlock);
  }

  const validReportUrl = normalizeHttpUrl(options.reportUrl);
  if (validReportUrl && blocks.length < MAX_SLACK_BLOCKS) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Full Report:* ${formatMrkdwnLink(validReportUrl, "View Morning Report")}`,
      },
    });
  }

  const fallbackLines = [
    `${s.hasSynthetic ? "[SIMULATED] " : ""}Vegapunk Morning Report — Shift ${s.shiftId}`,
    `${s.attempted} attempted | ${s.merged} merged (evidence-gated) | ${s.needsHuman} needs you | ${s.rejected} rejected | ${s.rolledBack} rolled back`,
    `${s.crashes} crash(es) / ${s.retriesAfterCrash} retry(ies) | ${s.debtMinutesBurned}m debt burned | $${s.costUsd.toFixed(2)} | uptime ${formatDuration(s.uptimeSeconds)}`,
  ];
  if (validReportUrl) {
    fallbackLines.push(`Report: ${validReportUrl}`);
  }

  return {
    channel: options.channelId,
    text: truncateText(fallbackLines.join("\n"), MAX_SLACK_FALLBACK_TEXT_CHARS),
    blocks: blocks.slice(0, MAX_SLACK_BLOCKS),
    mrkdwn: true,
    unfurl_links: false,
    unfurl_media: false,
  };
}

async function postSlackWithRetry(params: {
  config: SlackEnabledConfig;
  payload: SlackPostMessagePayload;
  fetchImpl?: SlackFetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetryDelayMs?: number;
}): Promise<{ channel: string; ts: string; attempts: number }> {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const sleep =
    params.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = Math.max(0, params.config.maxRetries);
  const maxRetryDelayMs = params.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  let lastError: SlackDeliveryError | undefined;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    try {
      const sent = await sendSlackPostMessageOnce({
        config: params.config,
        payload: params.payload,
        fetchImpl,
      });
      return { ...sent, attempts: attempt };
    } catch (err) {
      const slackErr =
        err instanceof SlackDeliveryError
          ? err
          : new SlackDeliveryError({
              kind: "network_error",
              message: err instanceof Error ? err.message : String(err),
              retryable: false,
              secrets: [params.config.token],
            });
      lastError = slackErr;
      if (!slackErr.retryable || attempt > maxRetries) {
        throw slackErr;
      }
      const backoffMs =
        slackErr.retryAfterSeconds !== undefined
          ? Math.min(maxRetryDelayMs, Math.max(1, slackErr.retryAfterSeconds * 1_000))
          : Math.min(maxRetryDelayMs, 250 * 2 ** (attempt - 1));
      await sleep(backoffMs);
    }
  }

  throw lastError!;
}

/** Creates an in-memory receipt store for deduplicating deliveries within a process. */
export function createMemorySlackReceiptStore(): SlackReceiptStore {
  const receipts = new Map<string, SlackDeliveryReceipt>();
  return {
    read: (shiftId) => receipts.get(shiftId) ?? null,
    write: (receipt) => {
      receipts.set(receipt.shiftId, receipt);
    },
  };
}

function parseRetryAfterMs(headers: Headers, fallbackMs: number): number {
  const raw = headers.get("retry-after")?.trim();
  if (raw) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec >= 0) {
      return Math.ceil(sec * 1_000);
    }
  }
  return fallbackMs;
}

function classifySlackApiError(
  errorCode: string,
  token: string,
  status: number,
  retryAfterSeconds?: number
): SlackDeliveryError {
  if (AUTH_ERROR_CODES.has(errorCode)) {
    return new SlackDeliveryError({
      kind: "auth_error",
      message: `Slack authentication failed: ${errorCode}`,
      retryable: false,
      status,
      slackError: errorCode,
      secrets: [token],
    });
  }
  if (CHANNEL_ERROR_CODES.has(errorCode)) {
    return new SlackDeliveryError({
      kind: "channel_error",
      message: `Slack channel error: ${errorCode}`,
      retryable: false,
      status,
      slackError: errorCode,
      secrets: [token],
    });
  }
  if (errorCode === "ratelimited") {
    return new SlackDeliveryError({
      kind: "rate_limited",
      message: "Slack API rate limit exceeded (ratelimited).",
      retryable: true,
      status,
      slackError: errorCode,
      retryAfterSeconds,
      secrets: [token],
    });
  }
  return new SlackDeliveryError({
    kind: "api_error",
    message: `Slack chat.postMessage returned error: ${errorCode}`,
    retryable: false,
    status,
    slackError: errorCode,
    secrets: [token],
  });
}

async function sendSlackPostMessageOnce(params: {
  config: SlackEnabledConfig;
  payload: SlackPostMessagePayload;
  fetchImpl: SlackFetchLike;
}): Promise<{ channel: string; ts: string }> {
  const { config, payload, fetchImpl } = params;
  const url = `${config.apiBaseUrl}/chat.postMessage`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new SlackDeliveryError({
      kind: "network_error",
      message: `Slack request failed: ${rawMsg}`,
      retryable: true,
      secrets: [config.token],
    });
  }

  if (response.status === 429) {
    const retryAfterSec = parseRetryAfterMs(response.headers, 1_000) / 1_000;
    throw new SlackDeliveryError({
      kind: "rate_limited",
      message: `Slack HTTP 429 rate limited (retry after ${Math.ceil(retryAfterSec)}s).`,
      retryable: true,
      status: 429,
      retryAfterSeconds: Math.ceil(retryAfterSec),
      secrets: [config.token],
    });
  }

  const rawBody = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new SlackDeliveryError({
      kind: "auth_error",
      message: `Slack HTTP ${response.status} authentication/permission error.`,
      retryable: false,
      status: response.status,
      secrets: [config.token],
    });
  }

  if (response.status >= 500) {
    throw new SlackDeliveryError({
      kind: "http_error",
      message: `Slack HTTP ${response.status} server error.`,
      retryable: true,
      status: response.status,
      secrets: [config.token],
    });
  }

  if (!rawBody.trim()) {
    throw new SlackDeliveryError({
      kind: "parse_error",
      message: `Slack returned an empty response (HTTP ${response.status}).`,
      retryable: false,
      status: response.status,
      secrets: [config.token],
    });
  }

  let parsed: {
    ok?: unknown;
    error?: unknown;
    ts?: unknown;
    channel?: unknown;
  };
  try {
    parsed = JSON.parse(rawBody) as typeof parsed;
  } catch {
    throw new SlackDeliveryError({
      kind: "parse_error",
      message: `Slack returned malformed JSON (HTTP ${response.status}).`,
      retryable: false,
      status: response.status,
      secrets: [config.token],
    });
  }

  if (!response.ok || parsed.ok !== true) {
    const errorCode =
      typeof parsed.error === "string" && parsed.error.trim()
        ? parsed.error.trim()
        : `http_${response.status}`;
    const retryAfterSec =
      errorCode === "ratelimited"
        ? Math.ceil(parseRetryAfterMs(response.headers, 1_000) / 1_000)
        : undefined;
    throw classifySlackApiError(
      errorCode,
      config.token,
      response.status,
      retryAfterSec
    );
  }

  const ts = typeof parsed.ts === "string" && parsed.ts ? parsed.ts : "";
  if (!ts) {
    throw new SlackDeliveryError({
      kind: "parse_error",
      message: "Slack chat.postMessage succeeded without returning a message ts.",
      retryable: false,
      status: response.status,
      secrets: [config.token],
    });
  }

  return {
    channel:
      typeof parsed.channel === "string" && parsed.channel
        ? parsed.channel
        : config.channelId,
    ts,
  };
}

/**
 * Publishes an already-generated Morning Report to Slack via `chat.postMessage`,
 * enforcing receipt-based deduplication, bounded retries, rate-limit backoff,
 * and strict token redaction.
 */
export async function publishMorningReportToSlack(
  report: MorningReportOutput,
  options: SlackPublishOptions
): Promise<SlackPublishResult> {
  const shiftId = report.summary?.shiftId;
  if (!shiftId) {
    throw new SlackDeliveryError({
      kind: "config_error",
      message: "Cannot publish Slack notification: missing report summary shiftId.",
      retryable: false,
    });
  }

  if (!options.force && options.receiptStore) {
    const existing = options.receiptStore.read(shiftId);
    if (
      existing &&
      existing.v === 1 &&
      existing.shiftId === shiftId &&
      typeof existing.ts === "string" &&
      existing.ts.length > 0
    ) {
      return {
        status: "skipped_duplicate",
        shiftId,
        channel: existing.channel,
        ts: existing.ts,
        attempts: 0,
      };
    }
  }

  const payload = formatMorningReportSlackPayload(report, {
    channelId: options.config.channelId,
    reportUrl: options.reportUrl,
  });
  const now = options.now ?? (() => new Date());
  const sent = await postSlackWithRetry({
    config: options.config,
    payload,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
    maxRetryDelayMs: options.maxRetryDelayMs,
  });
  if (options.receiptStore) {
    options.receiptStore.write({
      v: 1,
      shiftId,
      channel: sent.channel,
      ts: sent.ts,
      deliveredAt: now().toISOString(),
    });
  }
  return {
    status: "sent",
    shiftId,
    channel: sent.channel,
    ts: sent.ts,
    attempts: sent.attempts,
  };
}
