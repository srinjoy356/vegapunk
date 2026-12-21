import { createHmac, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import type { LedgerEvent } from "@vegapunk/contract";

export interface TargetRepoEnvConfig {
  token: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  apiBaseUrl: string;
  sonarProjectKey?: string;
}

export interface ApprovePrInput {
  shiftId?: string;
  issueKey: string;
  prUrl?: string;
  prNumber?: number;
  approvedVia?: "city-ui" | "slack";
  slackUser?: string;
}

export interface ApprovePrResult {
  ok: boolean;
  status: number;
  alreadyMerged?: boolean;
  merged?: boolean;
  issueKey?: string;
  prNumber?: number;
  prUrl?: string;
  commitSha?: string;
  ledgerUpdated?: boolean;
  error?: string;
}

function parseEnvFile(repoRoot: string): Record<string, string> {
  const envPath = resolve(repoRoot, ".env");
  const envExamplePath = resolve(repoRoot, ".env.example");
  const sourcePath = existsSync(envPath) ? envPath : envExamplePath;
  const raw = existsSync(sourcePath) ? readFileSync(sourcePath, "utf8") : "";
  const kv: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) {
      kv[key] = val;
    }
  }
  return kv;
}

function stripTrailingSlashes(raw: string): string {
  let out = raw;
  while (out.endsWith("/")) {
    out = out.slice(0, -1);
  }
  return out;
}

export function sanitizeSingleSegment(raw: string | undefined): string {
  if (!raw) return "";
  return raw.replace(/[^a-zA-Z0-9._-]/g, "");
}

export function parseGitHubOwnerRepo(repoUrl: string): { owner: string; repo: string } | null {
  const cleaned = repoUrl.trim().replace(/\.git$/i, "");
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/i.exec(cleaned);
  if (!match?.[1] || !match?.[2]) {
    return null;
  }
  return { owner: match[1], repo: match[2] };
}

export function parseGitHubPrUrl(
  prUrl: string
): { owner: string; repo: string; prNumber: number } | null {
  try {
    const parsed = new URL(prUrl.trim());
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com") {
      return null;
    }
    const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/.*)?$/.exec(parsed.pathname);
    if (!match?.[1] || !match?.[2] || !match?.[3]) {
      return null;
    }
    const prNumber = Number.parseInt(match[3], 10);
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      return null;
    }
    return { owner: match[1], repo: match[2], prNumber };
  } catch {
    return null;
  }
}

export function readTargetGitHubConfig(repoRoot: string): TargetRepoEnvConfig | null {
  const env = { ...parseEnvFile(repoRoot), ...(process.env as Record<string, string | undefined>) };
  const token = (env.TARGET_GITHUB_TOKEN || env.GITHUB_TOKEN || "").trim();
  const repoUrl = (env.TARGET_REPO_URL || "").trim();
  const parsedRepo = repoUrl ? parseGitHubOwnerRepo(repoUrl) : null;
  if (!token || !parsedRepo) {
    return null;
  }
  return {
    token,
    owner: parsedRepo.owner,
    repo: parsedRepo.repo,
    defaultBranch: (env.TARGET_DEFAULT_BRANCH || "main").trim(),
    apiBaseUrl: stripTrailingSlashes(env.GITHUB_API_BASE_URL || "https://api.github.com"),
    sonarProjectKey: env.TARGET_SONAR_KEY?.trim() || undefined,
  };
}

function readIssueCheckpointMetadata(
  repoRoot: string,
  shiftId: string,
  issueKey: string
): { effortMinutes?: number; branch?: string } {
  const safeShift = sanitizeSingleSegment(shiftId);
  const safeIssue = sanitizeSingleSegment(issueKey);
  if (!safeShift || !safeIssue) return {};
  const cpPath = resolve(repoRoot, ".vegapunk", safeShift, "checkpoints", `${safeIssue}.json`);
  if (!existsSync(cpPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(cpPath, "utf8")) as {
      checkpoint?: { state?: { input?: { issue?: { effortMinutes?: number } } } };
    };
    const effort = parsed.checkpoint?.state?.input?.issue?.effortMinutes;
    return {
      ...(typeof effort === "number" && Number.isFinite(effort) && effort > 0
        ? { effortMinutes: effort }
        : {}),
      branch: `vegapunk/${safeIssue}`,
    };
  } catch {
    return {};
  }
}

function appendHumanApprovedMergeToLedger(params: {
  repoRoot: string;
  shiftId: string;
  issueKey: string;
  prNumber: number;
  prUrl: string;
  commitSha?: string;
  sonarUrl?: string;
  approvedVia: "city-ui" | "slack";
  slackUser?: string;
}): boolean {
  const safeShift = sanitizeSingleSegment(params.shiftId);
  if (!safeShift) return false;
  const ledgerPath = resolve(params.repoRoot, "runs", safeShift, "ledger.jsonl");
  if (!existsSync(ledgerPath)) return false;

  const lines = readFileSync(ledgerPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  let maxSeq = 0;
  let alreadyMergedInLedger = false;
  let existingDebtMinutes: number | undefined;
  let existingSonarUrl = params.sonarUrl;
  let existingBranch: string | undefined;
  let existingCommitSha = params.commitSha;

  for (const line of lines) {
    try {
      const ev = JSON.parse(line) as Partial<LedgerEvent>;
      if (typeof ev.seq === "number" && ev.seq > maxSeq) {
        maxSeq = ev.seq;
      }
      if (ev.issueKey === params.issueKey) {
        if (ev.type === "pr_merged" || ev.state === "MERGED") {
          alreadyMergedInLedger = true;
        }
        if (ev.evidence?.sonarUrl && !existingSonarUrl) {
          existingSonarUrl = ev.evidence.sonarUrl;
        }
        if (ev.evidence?.branch && !existingBranch) {
          existingBranch = ev.evidence.branch;
        }
        if (ev.evidence?.commitSha && !existingCommitSha) {
          existingCommitSha = ev.evidence.commitSha;
        }
        if (typeof ev.evidence?.debtMinutes === "number" && ev.evidence.debtMinutes > 0) {
          existingDebtMinutes = ev.evidence.debtMinutes;
        }
      }
    } catch {
      // Ignore any torn line when scanning sequence numbers
    }
  }

  if (alreadyMergedInLedger) {
    return false;
  }

  const cpMeta = readIssueCheckpointMetadata(params.repoRoot, safeShift, params.issueKey);
  const debtMinutes = existingDebtMinutes ?? cpMeta.effortMinutes;
  const branch = existingBranch ?? cpMeta.branch;
  const nextSeq = maxSeq + 1;
  const actorLabel = params.slackUser ? `@${params.slackUser}` : "human maintainer";
  const event: LedgerEvent = {
    v: 1,
    id: `${safeShift}:${params.issueKey}:pr_merged:${nextSeq}`,
    seq: nextSeq,
    ts: new Date().toISOString(),
    shiftId: safeShift,
    agent: "shaka",
    type: "pr_merged",
    issueKey: params.issueKey,
    state: "MERGED",
    message: `Human approved (${actorLabel} via ${params.approvedVia}) and merged PR #${params.prNumber} for ${params.issueKey}`,
    data: {
      humanApproved: true,
      approvedVia: params.approvedVia,
      ...(params.slackUser ? { slackUser: params.slackUser } : {}),
      rationale: `Manually approved and merged via ${params.approvedVia}.`,
    },
    evidence: {
      ...(branch ? { branch } : {}),
      ...(existingCommitSha ? { commitSha: existingCommitSha } : {}),
      prUrl: params.prUrl,
      ...(existingSonarUrl ? { sonarUrl: existingSonarUrl } : {}),
      ...(debtMinutes !== undefined ? { debtMinutes } : {}),
    },
  };

  appendFileSync(ledgerPath, `${JSON.stringify(event)}\n`, "utf8");
  return true;
}

export async function approveAndMergePullRequest(
  repoRoot: string,
  input: ApprovePrInput,
  options: { fetchImpl?: typeof globalThis.fetch } = {}
): Promise<ApprovePrResult> {
  const issueKey = input.issueKey?.trim();
  if (!issueKey) {
    return { ok: false, status: 400, error: "Missing required issueKey." };
  }
  const gh = readTargetGitHubConfig(repoRoot);
  if (!gh) {
    return {
      ok: false,
      status: 500,
      error: "TARGET_GITHUB_TOKEN or TARGET_REPO_URL is not configured in .env.",
    };
  }

  let prNumber = input.prNumber;
  if (input.prUrl) {
    const parsedPr = parseGitHubPrUrl(input.prUrl);
    if (!parsedPr) {
      return { ok: false, status: 400, error: "Invalid GitHub pull request URL." };
    }
    if (
      parsedPr.owner.toLowerCase() !== gh.owner.toLowerCase() ||
      parsedPr.repo.toLowerCase() !== gh.repo.toLowerCase()
    ) {
      return {
        ok: false,
        status: 403,
        error: `PR belongs to ${parsedPr.owner}/${parsedPr.repo}, expected ${gh.owner}/${gh.repo}.`,
      };
    }
    prNumber = parsedPr.prNumber;
  }

  if (!prNumber || !Number.isInteger(prNumber) || prNumber <= 0) {
    return { ok: false, status: 400, error: "Missing valid PR number or URL." };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${gh.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "vegapunk-city",
  };
  const prApiUrl = `${gh.apiBaseUrl}/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/pulls/${prNumber}`;
  const canonicalPrUrl = `https://github.com/${gh.owner}/${gh.repo}/pull/${prNumber}`;

  const getResp = await fetchImpl(prApiUrl, { headers });
  if (!getResp.ok) {
    const txt = await getResp.text().catch(() => "");
    return {
      ok: false,
      status: 502,
      error: `Failed to inspect GitHub PR #${prNumber} (HTTP ${getResp.status}): ${txt.slice(0, 200)}`,
    };
  }
  const prData = (await getResp.json()) as {
    state?: string;
    merged?: boolean;
    merge_commit_sha?: string;
    html_url?: string;
  };
  const prUrl = prData.html_url || canonicalPrUrl;
  let commitSha = prData.merge_commit_sha;
  const alreadyMerged = prData.merged === true;

  if (!alreadyMerged) {
    if (prData.state === "closed") {
      return {
        ok: false,
        status: 409,
        error: `PR #${prNumber} is already closed without merging.`,
      };
    }
    const mergeResp = await fetchImpl(`${prApiUrl}/merge`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        merge_method: "squash",
        commit_title: `fix(${issueKey}): human-approved Vegapunk PR (#${prNumber})`,
      }),
    });
    const mergeRaw = await mergeResp.text().catch(() => "");
    let mergeParsed: { merged?: boolean; sha?: string; message?: string } = {};
    try {
      mergeParsed = JSON.parse(mergeRaw) as typeof mergeParsed;
    } catch {
      // Ignore parse error on non-JSON body
    }
    if (!mergeResp.ok || mergeParsed.merged !== true) {
      const conflictStatus =
        mergeResp.status === 405 || mergeResp.status === 409 || mergeResp.status === 422
          ? 409
          : 502;
      return {
        ok: false,
        status: conflictStatus,
        error: `GitHub refused merge for PR #${prNumber}: ${mergeParsed.message || mergeRaw.slice(0, 200)}`,
      };
    }
    commitSha = mergeParsed.sha || commitSha;

    const approvedVia = input.approvedVia ?? "city-ui";
    await fetchImpl(
      `${gh.apiBaseUrl}/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/issues/${prNumber}/labels`,
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ labels: ["human-approved"] }),
      }
    ).catch(() => undefined);

    const who = input.slackUser ? `@${input.slackUser}` : "human maintainer";
    await fetchImpl(
      `${gh.apiBaseUrl}/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/issues/${prNumber}/comments`,
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          body: `Approved & squash-merged by ${who} via ${approvedVia === "slack" ? "Slack" : "Vegapunk Egghead City UI"}.`,
        }),
      }
    ).catch(() => undefined);
  }

  const sonarUrl = gh.sonarProjectKey
    ? `https://sonarcloud.io/summary/new_code?id=${encodeURIComponent(gh.sonarProjectKey)}&pullRequest=${prNumber}`
    : undefined;
  const approvedVia = input.approvedVia ?? "city-ui";
  const ledgerUpdated = input.shiftId
    ? appendHumanApprovedMergeToLedger({
        repoRoot,
        shiftId: input.shiftId,
        issueKey,
        prNumber,
        prUrl,
        commitSha,
        sonarUrl,
        approvedVia,
        slackUser: input.slackUser,
      })
    : false;

  return {
    ok: true,
    status: 200,
    alreadyMerged,
    merged: true,
    issueKey,
    prNumber,
    prUrl,
    ...(commitSha ? { commitSha } : {}),
    ledgerUpdated,
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function readRawRequestBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<{ raw: string; tooLarge: boolean }> {
  return new Promise((resolvePromise) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolvePromise({
        raw: tooLarge ? "" : Buffer.concat(chunks).toString("utf8"),
        tooLarge,
      });
    });
  });
}

export function createPrApproveMiddleware(
  repoRoot: string,
  options: { fetchImpl?: typeof globalThis.fetch } = {}
) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    const { raw, tooLarge } = await readRawRequestBody(req, 4096);
    if (tooLarge) {
      sendJson(res, 413, { error: "Payload too large" });
      return;
    }
    let parsed: Partial<ApprovePrInput>;
    try {
      parsed = JSON.parse(raw) as Partial<ApprovePrInput>;
    } catch {
      sendJson(res, 400, { error: "Invalid JSON body" });
      return;
    }
    const result = await approveAndMergePullRequest(
      repoRoot,
      {
        shiftId: typeof parsed.shiftId === "string" ? parsed.shiftId : undefined,
        issueKey: typeof parsed.issueKey === "string" ? parsed.issueKey : "",
        prUrl: typeof parsed.prUrl === "string" ? parsed.prUrl : undefined,
        prNumber: typeof parsed.prNumber === "number" ? parsed.prNumber : undefined,
        approvedVia: "city-ui",
      },
      options
    );
    sendJson(res, result.status, result);
  };
}

export function verifySlackSignature(params: {
  signingSecret: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  nowMs?: number;
}): boolean {
  const tsRaw = params.timestampHeader?.trim();
  const sig = params.signatureHeader?.trim();
  if (!params.signingSecret || !tsRaw || !sig) {
    return false;
  }
  const tsSec = Number.parseInt(tsRaw, 10);
  if (!Number.isFinite(tsSec)) {
    return false;
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSec - tsSec) > 300) {
    return false;
  }
  const baseString = `v0:${tsRaw}:${params.rawBody}`;
  const expected = `v0=${createHmac("sha256", params.signingSecret).update(baseString, "utf8").digest("hex")}`;
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(sig, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

interface SlackInteractionAction {
  action_id?: string;
  value?: string;
}

interface SlackInteractionPayload {
  type?: string;
  response_url?: string;
  user?: {
    id?: string;
    username?: string;
    name?: string;
  };
  actions?: SlackInteractionAction[];
}

function parseSlackInteractionPayload(rawBody: string): SlackInteractionPayload | null {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return null;
  }
  let jsonText = trimmed;
  if (!trimmed.startsWith("{")) {
    const form = new URLSearchParams(trimmed);
    const payloadParam = form.get("payload");
    if (!payloadParam) {
      return null;
    }
    jsonText = payloadParam;
  }
  try {
    const parsed = JSON.parse(jsonText) as SlackInteractionPayload;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function postSlackFollowUpMessage(params: {
  responseUrl?: string;
  text: string;
  fetchImpl: typeof globalThis.fetch;
}): Promise<void> {
  if (!params.responseUrl?.startsWith("https://")) {
    return Promise.resolve();
  }
  return params
    .fetchImpl(params.responseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        response_type: "in_channel",
        replace_original: false,
        text: params.text,
      }),
    })
    .then(() => undefined)
    .catch(() => undefined);
}

export function createSlackInteractionsMiddleware(
  repoRoot: string,
  options: {
    fetchImpl?: typeof globalThis.fetch;
    nowMs?: () => number;
    awaitBackground?: boolean;
    onActionProcessed?: (result: ApprovePrResult) => void;
  } = {}
) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    const { raw, tooLarge } = await readRawRequestBody(req, 65_536);
    if (tooLarge) {
      sendJson(res, 413, { error: "Payload too large" });
      return;
    }

    const env = {
      ...parseEnvFile(repoRoot),
      ...(process.env as Record<string, string | undefined>),
    };
    const signingSecret = env.SLACK_SIGNING_SECRET?.trim();
    if (signingSecret) {
      const tsHeader = req.headers["x-slack-request-timestamp"];
      const sigHeader = req.headers["x-slack-signature"];
      const ok = verifySlackSignature({
        signingSecret,
        timestampHeader: Array.isArray(tsHeader) ? tsHeader[0] : tsHeader,
        signatureHeader: Array.isArray(sigHeader) ? sigHeader[0] : sigHeader,
        rawBody: raw,
        nowMs: options.nowMs?.(),
      });
      if (!ok) {
        sendJson(res, 401, { error: "Invalid Slack signature" });
        return;
      }
    }

    const payload = parseSlackInteractionPayload(raw);
    if (!payload) {
      sendJson(res, 400, { error: "Invalid Slack interaction payload" });
      return;
    }
    if (payload.type !== "block_actions") {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const action = (payload.actions ?? []).find((a) =>
      a.action_id?.startsWith("vegapunk_approve_pr")
    );
    if (!action?.value) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    let actionValue: {
      shiftId?: string;
      issueKey?: string;
      prUrl?: string;
      prNumber?: number;
    };
    try {
      actionValue = JSON.parse(action.value) as typeof actionValue;
    } catch {
      sendJson(res, 400, { error: "Malformed approve action value" });
      return;
    }

    const slackUser =
      payload.user?.username?.trim() ||
      payload.user?.name?.trim() ||
      payload.user?.id?.trim() ||
      "slack-user";
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;

    const runApproval = async (): Promise<void> => {
      const result = await approveAndMergePullRequest(
        repoRoot,
        {
          shiftId: actionValue.shiftId,
          issueKey: actionValue.issueKey ?? "",
          prUrl: actionValue.prUrl,
          prNumber: actionValue.prNumber,
          approvedVia: "slack",
          slackUser,
        },
        { fetchImpl }
      );
      options.onActionProcessed?.(result);
      const followUpText = result.ok
        ? result.alreadyMerged
          ? `:white_check_mark: PR #${result.prNumber} for *${result.issueKey}* was already merged. (${result.prUrl})`
          : `:white_check_mark: Approved by *@${slackUser}* and squash-merged PR #${result.prNumber} for *${result.issueKey}*. Ledger updated. (${result.prUrl})`
        : `:x: Failed to merge PR #${actionValue.prNumber ?? "?"} (*${actionValue.issueKey ?? "unknown"}*): ${result.error}`;
      await postSlackFollowUpMessage({
        responseUrl: payload.response_url,
        text: followUpText,
        fetchImpl,
      });
    };

    if (options.awaitBackground) {
      await runApproval();
      sendJson(res, 200, { ok: true });
      return;
    }

    // Acknowledge Slack immediately (<3s limit) and run GitHub merge + response_url callback asynchronously.
    sendJson(res, 200, {
      response_type: "ephemeral",
      replace_original: false,
      text: `Processing approval for PR #${actionValue.prNumber ?? "?"} (${actionValue.issueKey ?? "issue"})…`,
    });
    void runApproval();
  };
}
