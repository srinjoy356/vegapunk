import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PullRequest,
  PullRequestCiFailureDetail,
  PullRequestCiStatus,
  ScmPort,
} from "@vegapunk/contract";
import type { GitHubAdapterConfig } from "./config.js";
import {
  AdapterCommandError,
  AdapterConfigError,
  AdapterHttpError,
  AdapterParseError,
} from "./errors.js";
import { execCommand, type CommandExecutor } from "./exec.js";
import { requestJson, type FetchLike } from "./http.js";

export interface GitHubClientDeps {
  config: GitHubAdapterConfig;
  fetchImpl?: FetchLike;
  execImpl?: CommandExecutor;
  gitBinary?: string;
  /** Optional git remote URL override (useful for local bare-repo tests). */
  remoteUrl?: string;
  authorName?: string;
  authorEmail?: string;
  shiftId?: string;
  autoMergeRevert?: boolean;
}

interface RawGitHubPullRequest {
  number?: unknown;
  html_url?: unknown;
  state?: unknown;
  merged_at?: unknown;
  merged?: unknown;
  merge_commit_sha?: unknown;
  head?: {
    ref?: unknown;
    sha?: unknown;
  };
}

interface RawCheckRunsResponse {
  total_count?: unknown;
  check_runs?: unknown;
}

interface RawCheckRun {
  id?: unknown;
  name?: unknown;
  status?: unknown;
  conclusion?: unknown;
  html_url?: unknown;
  details_url?: unknown;
  output?: {
    title?: unknown;
    summary?: unknown;
    text?: unknown;
  };
}

interface RawCombinedStatusResponse {
  state?: unknown;
  statuses?: unknown;
}

interface RawCommitStatus {
  context?: unknown;
  state?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapPullRequest(raw: unknown): PullRequest {
  if (!isRecord(raw)) {
    throw new AdapterParseError("GitHub", "Pull request entry is not an object.");
  }
  const pr = raw as RawGitHubPullRequest;
  if (
    typeof pr.number !== "number" ||
    !Number.isInteger(pr.number) ||
    typeof pr.html_url !== "string" ||
    typeof pr.state !== "string" ||
    !isRecord(pr.head) ||
    typeof pr.head.ref !== "string"
  ) {
    throw new AdapterParseError(
      "GitHub",
      "Pull request entry is missing required fields (number, html_url, state, head.ref)."
    );
  }

  let state: PullRequest["state"];
  if (
    pr.merged === true ||
    (typeof pr.merged_at === "string" && pr.merged_at.length > 0)
  ) {
    state = "merged";
  } else if (pr.state === "open" || pr.state === "closed") {
    state = pr.state;
  } else {
    throw new AdapterParseError(
      "GitHub",
      `Unexpected pull request state '${pr.state}'.`
    );
  }

  return {
    number: pr.number,
    url: pr.html_url,
    headBranch: pr.head.ref,
    state,
  };
}

/** Validates a git branch name and blocks direct pushes to the default branch. */
export function assertSafeFeatureBranch(
  branch: string,
  defaultBranch: string
): string {
  const trimmed = branch.trim();
  if (!trimmed) {
    throw new AdapterConfigError("Branch name must not be empty.");
  }
  if (
    trimmed === defaultBranch ||
    trimmed === "main" ||
    trimmed === "master"
  ) {
    throw new AdapterConfigError(
      `Refusing to push directly to protected branch '${trimmed}'.`
    );
  }
  if (
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".lock") ||
    trimmed.includes("..") ||
    trimmed.includes("@{") ||
    trimmed.includes("\\")
  ) {
    throw new AdapterConfigError(`Unsafe git branch name '${trimmed}'.`);
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 32 || code === 127 || "~^:?*[".includes(trimmed[i] ?? "")) {
      throw new AdapterConfigError(`Invalid character in git branch '${trimmed}'.`);
    }
  }
  return trimmed;
}

const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/** Extracts concise error lines and tail context from a GitHub Actions job log. */
export function extractCiFailureLogTail(rawLog: string, maxChars = 2200): string {
  const lines = rawLog
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, "").trimEnd())
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return "";
  }
  const errorIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/(?:error\s+TS\d+|SyntaxError|TypeError|ERR!|\bFAIL\b|ELIFECYCLE|^\s*×\s+|\berror:)/i.test(lines[i]!)) {
      errorIndices.push(i);
    }
  }
  const picked = new Set<number>();
  if (errorIndices.length > 0) {
    for (const idx of errorIndices.slice(-8)) {
      for (let j = Math.max(0, idx - 2); j <= Math.min(lines.length - 1, idx + 4); j += 1) {
        picked.add(j);
      }
    }
  }
  const tailStart = Math.max(0, lines.length - 30);
  for (let j = tailStart; j < lines.length; j += 1) {
    picked.add(j);
  }
  const sorted = Array.from(picked).sort((a, b) => a - b);
  const joined = sorted.map((idx) => lines[idx]!).join("\n");
  if (joined.length <= maxChars) {
    return joined;
  }
  return joined.slice(-maxChars);
}

function formatCheckRunOutputSummary(run: RawCheckRun): string | undefined {
  if (!isRecord(run.output)) {
    return undefined;
  }
  const parts = [run.output.title, run.output.summary, run.output.text]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
  if (parts.length === 0) {
    return undefined;
  }
  const combined = parts.join("\n");
  return combined.length > 1000 ? combined.slice(0, 1000) : combined;
}

function extractActionsJobId(run: RawCheckRun): number | undefined {
  if (typeof run.id === "number" && Number.isInteger(run.id) && run.id > 0) {
    return run.id;
  }
  for (const candidate of [run.details_url, run.html_url]) {
    if (typeof candidate !== "string") continue;
    const match = /\/job\/(\d+)/.exec(candidate);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return undefined;
}

/** Shared HTTP client for GitHub REST API v3 endpoints scoped to the target fork. */
export class GitHubApiClient {
  private readonly config: GitHubAdapterConfig;
  private readonly fetchImpl?: FetchLike;

  constructor(deps: GitHubClientDeps) {
    this.config = deps.config;
    this.fetchImpl = deps.fetchImpl;
  }

  get defaultBranch(): string {
    return this.config.defaultBranch;
  }

  get owner(): string {
    return this.config.owner;
  }

  get repo(): string {
    return this.config.repo;
  }

  get token(): string {
    return this.config.token;
  }

  get timeoutMs(): number {
    return this.config.timeoutMs;
  }

  private buildHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.config.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "vegapunk-gates",
    };
  }

  private repoUrl(path: string): string {
    return `${this.config.apiBaseUrl}/repos/${encodeURIComponent(
      this.config.owner
    )}/${encodeURIComponent(this.config.repo)}${path}`;
  }

  async findPullRequestsByHead(headBranch: string): Promise<PullRequest[]> {
    const url = new URL(this.repoUrl("/pulls"));
    url.searchParams.set("head", `${this.config.owner}:${headBranch}`);
    url.searchParams.set("state", "all");
    url.searchParams.set("per_page", "10");

    const { data } = await requestJson<unknown>({
      adapter: "GitHub",
      url: url.toString(),
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });

    if (!Array.isArray(data)) {
      throw new AdapterParseError(
        "GitHub",
        "Expected JSON array from GET /pulls."
      );
    }
    return data.map(mapPullRequest);
  }

  async getPullRequest(
    prNumber: number
  ): Promise<PullRequest & { mergeCommitSha?: string; headSha?: string }> {
    const url = this.repoUrl(`/pulls/${prNumber}`);
    const { data } = await requestJson<unknown>({
      adapter: "GitHub",
      url,
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
    const mapped = mapPullRequest(data);
    const raw = data as RawGitHubPullRequest;
    const mergeCommitSha =
      typeof raw.merge_commit_sha === "string" && raw.merge_commit_sha.length > 0
        ? raw.merge_commit_sha
        : undefined;
    const headSha =
      isRecord(raw.head) && typeof raw.head.sha === "string" && raw.head.sha.length > 0
        ? raw.head.sha
        : undefined;
    return {
      ...mapped,
      ...(mergeCommitSha ? { mergeCommitSha } : {}),
      ...(headSha ? { headSha } : {}),
    };
  }

  async createPullRequest(params: {
    branch: string;
    title: string;
    body: string;
  }): Promise<PullRequest> {
    const url = this.repoUrl("/pulls");
    const { data } = await requestJson<unknown>({
      adapter: "GitHub",
      method: "POST",
      url,
      headers: {
        ...this.buildHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: params.title,
        head: params.branch,
        base: this.config.defaultBranch,
        body: params.body,
      }),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
    return mapPullRequest(data);
  }

  async mergePullRequest(prNumber: number): Promise<void> {
    const url = this.repoUrl(`/pulls/${prNumber}/merge`);
    const { data } = await requestJson<unknown>({
      adapter: "GitHub",
      method: "PUT",
      url,
      headers: {
        ...this.buildHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        merge_method: "squash",
      }),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
    if (!isRecord(data) || data.merged !== true) {
      throw new AdapterParseError(
        "GitHub",
        `Expected { merged: true } from PUT /pulls/${prNumber}/merge.`
      );
    }
  }

  async addLabels(prNumber: number, labels: readonly string[]): Promise<void> {
    const url = this.repoUrl(`/issues/${prNumber}/labels`);
    const { data } = await requestJson<unknown>({
      adapter: "GitHub",
      method: "POST",
      url,
      headers: {
        ...this.buildHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ labels }),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
    if (!Array.isArray(data)) {
      throw new AdapterParseError(
        "GitHub",
        `Expected label array from POST /issues/${prNumber}/labels.`
      );
    }
  }

  async addIssueComment(prNumber: number, body: string): Promise<void> {
    const url = this.repoUrl(`/issues/${prNumber}/comments`);
    await requestJson<unknown>({
      adapter: "GitHub",
      method: "POST",
      url,
      headers: {
        ...this.buildHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ body }),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
  }

  async updatePullRequestState(prNumber: number, state: "open" | "closed"): Promise<void> {
    const url = this.repoUrl(`/pulls/${prNumber}`);
    await requestJson<unknown>({
      adapter: "GitHub",
      method: "PATCH",
      url,
      headers: {
        ...this.buildHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state }),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
  }

  async deleteBranch(branch: string): Promise<void> {
    const encodedRef = branch
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const url = this.repoUrl(`/git/refs/heads/${encodedRef}`);
    await requestJson<unknown>({
      adapter: "GitHub",
      method: "DELETE",
      url,
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
      allowNotFound: true,
      allowEmpty: true,
    });
  }

  async getRefHealth(ref: string): Promise<{
    ciGreen: boolean;
    sonarGateOk: boolean;
  }> {
    const checkRunsUrl = this.repoUrl(
      `/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`
    );
    const statusUrl = this.repoUrl(
      `/commits/${encodeURIComponent(ref)}/status`
    );

    const [checkRunsRes, statusRes] = await Promise.all([
      requestJson<RawCheckRunsResponse>({
        adapter: "GitHub",
        url: checkRunsUrl,
        headers: this.buildHeaders(),
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
        secrets: [this.config.token],
      }),
      requestJson<RawCombinedStatusResponse>({
        adapter: "GitHub",
        url: statusUrl,
        headers: this.buildHeaders(),
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.fetchImpl,
        secrets: [this.config.token],
      }),
    ]);

    if (
      !isRecord(checkRunsRes.data) ||
      !Array.isArray(checkRunsRes.data.check_runs)
    ) {
      throw new AdapterParseError(
        "GitHub",
        "Expected 'check_runs' array in commit check-runs response."
      );
    }
    if (
      !isRecord(statusRes.data) ||
      typeof statusRes.data.state !== "string" ||
      !Array.isArray(statusRes.data.statuses)
    ) {
      throw new AdapterParseError(
        "GitHub",
        "Expected 'state' and 'statuses' array in combined commit status response."
      );
    }

    let checkRunsGreen = true;
    let sonarCheckFound = false;
    let sonarCheckOk = true;

    for (const rawRun of checkRunsRes.data.check_runs) {
      if (!isRecord(rawRun) || typeof rawRun.status !== "string") {
        throw new AdapterParseError(
          "GitHub",
          "Malformed check run entry in commit check-runs response."
        );
      }
      const run = rawRun as RawCheckRun;
      const runPassed =
        run.status === "completed" &&
        typeof run.conclusion === "string" &&
        PASSING_CONCLUSIONS.has(run.conclusion);
      if (!runPassed) {
        checkRunsGreen = false;
      }
      if (typeof run.name === "string" && /sonar/i.test(run.name)) {
        sonarCheckFound = true;
        if (!runPassed) {
          sonarCheckOk = false;
        }
      }
    }

    const statuses = statusRes.data.statuses;
    const commitStatusesGreen =
      statuses.length === 0 || statusRes.data.state === "success";
    for (const rawStatus of statuses) {
      if (!isRecord(rawStatus) || typeof rawStatus.state !== "string") {
        throw new AdapterParseError(
          "GitHub",
          "Malformed status entry in combined commit status response."
        );
      }
      const st = rawStatus as RawCommitStatus;
      if (typeof st.context === "string" && /sonar/i.test(st.context)) {
        sonarCheckFound = true;
        if (st.state !== "success") {
          sonarCheckOk = false;
        }
      }
    }

    const ciGreen = checkRunsGreen && commitStatusesGreen;
    return {
      ciGreen,
      sonarGateOk: sonarCheckFound ? sonarCheckOk : ciGreen,
    };
  }

  private async fetchJobLogTail(jobId: number): Promise<string | undefined> {
    const fetchFn = this.fetchImpl ?? fetch;
    const url = this.repoUrl(`/actions/jobs/${jobId}/logs`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(this.config.timeoutMs, 15_000));
    try {
      const response = await fetchFn(url, {
        method: "GET",
        headers: this.buildHeaders(),
        signal: controller.signal,
      });
      if (!response.ok) {
        return undefined;
      }
      const raw = await response.text();
      const tail = extractCiFailureLogTail(raw);
      return tail.length > 0 ? tail.replaceAll(this.config.token, "[REDACTED]") : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async getPullRequestCiStatus(prNumber: number): Promise<PullRequestCiStatus> {
    const pr = await this.getPullRequest(prNumber);
    if (!pr.headSha) {
      return {
        status: "NONE",
        headSha: "",
        failures: [],
        pendingNames: [],
        passingCount: 0,
      };
    }

    const checkRunsUrl = this.repoUrl(
      `/commits/${encodeURIComponent(pr.headSha)}/check-runs?per_page=100`
    );
    const { data } = await requestJson<RawCheckRunsResponse>({
      adapter: "GitHub",
      url: checkRunsUrl,
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });
    if (!isRecord(data) || !Array.isArray(data.check_runs)) {
      throw new AdapterParseError(
        "GitHub",
        "Expected 'check_runs' array in commit check-runs response."
      );
    }

    const failures: PullRequestCiFailureDetail[] = [];
    const pendingNames: string[] = [];
    let passingCount = 0;

    for (const rawRun of data.check_runs) {
      if (!isRecord(rawRun) || typeof rawRun.status !== "string") {
        throw new AdapterParseError(
          "GitHub",
          "Malformed check run entry in commit check-runs response."
        );
      }
      const run = rawRun as RawCheckRun;
      const name = typeof run.name === "string" && run.name.trim() ? run.name.trim() : "CI Check";
      if (/sonar/i.test(name)) {
        continue;
      }
      if (run.status !== "completed") {
        pendingNames.push(name);
        continue;
      }
      const conclusion = typeof run.conclusion === "string" ? run.conclusion : "failure";
      if (PASSING_CONCLUSIONS.has(conclusion)) {
        passingCount += 1;
        continue;
      }
      const htmlUrl = typeof run.html_url === "string" ? run.html_url : undefined;
      const summary = formatCheckRunOutputSummary(run);
      const jobId = extractActionsJobId(run);
      const logTail = jobId ? await this.fetchJobLogTail(jobId) : undefined;
      failures.push({
        name,
        conclusion,
        ...(htmlUrl ? { htmlUrl } : {}),
        ...(summary ? { summary } : {}),
        ...(logTail ? { logTail } : {}),
      });
    }

    let status: PullRequestCiStatus["status"] = "NONE";
    if (failures.length > 0) {
      status = "FAIL";
    } else if (pendingNames.length > 0) {
      status = "PENDING";
    } else if (passingCount > 0) {
      status = "PASS";
    }

    return {
      status,
      headSha: pr.headSha,
      failures,
      pendingNames,
      passingCount,
    };
  }
}

/**
 * Full Day 2 ScmPort adapter backed by GitHub REST APIs and authenticated git CLI.
 * Operations are idempotent and avoid leaking tokens in remotes, logs, or errors.
 */
export class GitHubScmAdapter implements ScmPort {
  private readonly client: GitHubApiClient;
  private readonly execImpl: CommandExecutor;
  private readonly gitBinary: string;
  private readonly remoteUrl: string;
  private readonly authorName: string;
  private readonly authorEmail: string;
  private readonly shiftId?: string;
  private readonly autoMergeRevert: boolean;

  constructor(deps: GitHubClientDeps) {
    this.client = new GitHubApiClient(deps);
    this.execImpl = deps.execImpl ?? execCommand;
    this.gitBinary = deps.gitBinary ?? "git";
    this.remoteUrl =
      deps.remoteUrl ??
      `https://github.com/${deps.config.owner}/${deps.config.repo}.git`;
    this.authorName = deps.authorName ?? "Vegapunk Bot";
    this.authorEmail =
      deps.authorEmail ?? "vegapunk-bot@users.noreply.github.com";
    this.shiftId = deps.shiftId;
    this.autoMergeRevert = deps.autoMergeRevert ?? true;
  }

  private buildGitSecrets(): string[] {
    const basicAuth = Buffer.from(
      `x-access-token:${this.client.token}`,
      "utf8"
    ).toString("base64");
    return [this.client.token, basicAuth];
  }

  private buildAuthGitConfigArgs(): string[] {
    if (!this.remoteUrl.startsWith("http://") && !this.remoteUrl.startsWith("https://")) {
      return [];
    }
    const origin = new URL(this.remoteUrl).origin;
    const basicAuth = Buffer.from(
      `x-access-token:${this.client.token}`,
      "utf8"
    ).toString("base64");
    return [
      "-c",
      `http.${origin}/.extraheader=AUTHORIZATION: basic ${basicAuth}`,
    ];
  }

  private async runGit(
    args: readonly string[],
    cwd?: string,
    authenticated = false
  ): Promise<string> {
    const fullArgs = authenticated
      ? [...this.buildAuthGitConfigArgs(), ...args]
      : [...args];
    const secrets = authenticated ? this.buildGitSecrets() : [this.client.token];
    const res = await this.execImpl({
      command: this.gitBinary,
      args: fullArgs,
      cwd,
      env: { GIT_TERMINAL_PROMPT: "0" },
      timeoutMs: Math.max(this.client.timeoutMs, 30_000),
      secrets,
    });
    if (res.exitCode !== 0 || res.timedOut) {
      throw new AdapterCommandError({
        adapter: "GitHubScm",
        command: `git ${args[0] ?? ""}`.trim(),
        exitCode: res.exitCode,
        stderr: res.stderr || res.stdout,
        timedOut: res.timedOut,
        secrets,
      });
    }
    return res.stdout.trim();
  }

  async findPullRequest(headBranch: string): Promise<PullRequest | null> {
    if (!headBranch.trim()) {
      return null;
    }
    const matches = await this.client.findPullRequestsByHead(headBranch);
    const openMatch = matches.find((m) => m.state === "open");
    if (openMatch) {
      return openMatch;
    }
    const mergedMatch = matches.find((m) => m.state === "merged");
    return mergedMatch ?? matches[0] ?? null;
  }

  async pushBranch(
    worktree: string,
    branch: string
  ): Promise<{ commitSha: string }> {
    const safeBranch = assertSafeFeatureBranch(branch, this.client.defaultBranch);
    if (!worktree.trim() || !existsSync(worktree)) {
      throw new AdapterConfigError(
        `Worktree directory does not exist for pushBranch: '${worktree}'.`
      );
    }

    await this.runGit(["-C", worktree, "add", "-A"]);
    const statusOut = await this.runGit(["-C", worktree, "status", "--porcelain"]);
    if (statusOut.length > 0) {
      const issueKey = safeBranch.startsWith("vegapunk/")
        ? safeBranch.slice("vegapunk/".length)
        : safeBranch;
      const commitArgs = [
        "-C",
        worktree,
        "-c",
        `user.name=${this.authorName}`,
        "-c",
        `user.email=${this.authorEmail}`,
        "commit",
        "-m",
        `fix(${issueKey}): automated Vegapunk remediation`,
        "-m",
        `Vegapunk-Issue: ${issueKey}`,
      ];
      if (this.shiftId) {
        commitArgs.push("-m", `Vegapunk-Shift: ${this.shiftId}`);
      }
      await this.runGit(commitArgs);
    }

    const commitSha = await this.runGit(["-C", worktree, "rev-parse", "HEAD"]);
    await this.runGit(
      ["-C", worktree, "push", this.remoteUrl, `HEAD:refs/heads/${safeBranch}`],
      undefined,
      true
    );
    return { commitSha };
  }

  async openPullRequest(
    branch: string,
    title: string,
    body: string
  ): Promise<PullRequest> {
    const safeBranch = assertSafeFeatureBranch(branch, this.client.defaultBranch);
    const existing = await this.findPullRequest(safeBranch);
    if (existing && existing.state !== "closed") {
      return existing;
    }

    try {
      return await this.client.createPullRequest({
        branch: safeBranch,
        title,
        body,
      });
    } catch (err) {
      if (err instanceof AdapterHttpError && err.status === 422) {
        const raceExisting = await this.findPullRequest(safeBranch);
        if (raceExisting && raceExisting.state !== "closed") {
          return raceExisting;
        }
      }
      throw err;
    }
  }

  async mergePullRequest(prNumber: number): Promise<void> {
    const pr = await this.client.getPullRequest(prNumber);
    if (pr.state === "merged") {
      return;
    }
    if (pr.state === "closed") {
      throw new AdapterHttpError({
        adapter: "GitHub",
        status: 409,
        statusText: "Conflict",
        url: `pulls/${prNumber}/merge`,
        bodySnippet: `Cannot merge closed pull request #${prNumber}.`,
      });
    }

    try {
      await this.client.mergePullRequest(prNumber);
    } catch (err) {
      if (
        err instanceof AdapterHttpError &&
        (err.status === 405 || err.status === 409)
      ) {
        const rechecked = await this.client.getPullRequest(prNumber);
        if (rechecked.state === "merged") {
          return;
        }
      }
      throw err;
    }
  }

  async labelPullRequest(prNumber: number, label: string): Promise<void> {
    const cleanLabel = label.trim();
    if (!cleanLabel) {
      throw new AdapterConfigError("Pull request label must not be empty.");
    }
    await this.client.addLabels(prNumber, [cleanLabel]);
  }

  async closePullRequest(
    prNumber: number,
    options?: {
      branch?: string;
      comment?: string;
      deleteBranch?: boolean;
    }
  ): Promise<void> {
    const pr = await this.client.getPullRequest(prNumber);
    if (options?.comment && options.comment.trim().length > 0) {
      await this.client.addIssueComment(prNumber, options.comment.trim());
    }
    if (pr.state === "open") {
      await this.client.updatePullRequestState(prNumber, "closed");
    }
    const targetBranch = options?.branch ?? pr.headBranch;
    if (options?.deleteBranch && targetBranch && targetBranch !== this.client.defaultBranch) {
      await this.client.deleteBranch(targetBranch);
    }
  }

  async revertMerged(prNumber: number): Promise<PullRequest> {
    const orig = await this.client.getPullRequest(prNumber);
    if (orig.state !== "merged" || !orig.mergeCommitSha) {
      throw new AdapterHttpError({
        adapter: "GitHub",
        status: 409,
        statusText: "Conflict",
        url: `pulls/${prNumber}`,
        bodySnippet: `PR #${prNumber} is not merged or lacks merge_commit_sha.`,
      });
    }

    const issueSuffix = orig.headBranch.startsWith("vegapunk/")
      ? orig.headBranch.slice("vegapunk/".length)
      : `pr-${prNumber}`;
    const revertBranch = assertSafeFeatureBranch(
      `vegapunk/revert-${issueSuffix}`,
      this.client.defaultBranch
    );

    const existingRevert = await this.findPullRequest(revertBranch);
    if (existingRevert) {
      return existingRevert;
    }

    const scratchDir = mkdtempSync(join(tmpdir(), "vegapunk-revert-"));
    try {
      const cloneArgs = ["clone"];
      if (
        this.remoteUrl.startsWith("http://") ||
        this.remoteUrl.startsWith("https://")
      ) {
        cloneArgs.push("--depth", "50");
      }
      cloneArgs.push(
        "--branch",
        this.client.defaultBranch,
        this.remoteUrl,
        scratchDir
      );
      await this.runGit(cloneArgs, undefined, true);
      await this.runGit(["-C", scratchDir, "checkout", "-B", revertBranch]);
      await this.runGit(
        ["-C", scratchDir, "fetch", this.remoteUrl, orig.mergeCommitSha],
        undefined,
        true
      );

      const parents = await this.runGit([
        "-C",
        scratchDir,
        "rev-list",
        "--parents",
        "-n",
        "1",
        orig.mergeCommitSha,
      ]);
      const parentCount = parents.split(/\s+/).length - 1;
      const revertArgs = [
        "-C",
        scratchDir,
        "-c",
        `user.name=${this.authorName}`,
        "-c",
        `user.email=${this.authorEmail}`,
        "revert",
        "--no-edit",
      ];
      if (parentCount > 1) {
        revertArgs.push("-m", "1");
      }
      revertArgs.push(orig.mergeCommitSha);
      await this.runGit(revertArgs);

      await this.runGit(
        [
          "-C",
          scratchDir,
          "push",
          this.remoteUrl,
          `HEAD:refs/heads/${revertBranch}`,
        ],
        undefined,
        true
      );
    } finally {
      rmSync(scratchDir, { recursive: true, force: true });
    }

    const revertPr = await this.openPullRequest(
      revertBranch,
      `revert: roll back PR #${prNumber} (${orig.headBranch})`,
      [
        `Automated Atlas rollback of merged PR #${prNumber} (\`${orig.headBranch}\`, commit \`${orig.mergeCommitSha}\`).`,
        "",
        `Vegapunk-Issue: revert-${issueSuffix}`,
        ...(this.shiftId ? [`Vegapunk-Shift: ${this.shiftId}`] : []),
      ].join("\n")
    );

    if (this.autoMergeRevert && revertPr.state !== "merged") {
      await this.mergePullRequest(revertPr.number);
      return { ...revertPr, state: "merged" };
    }
    return revertPr;
  }

  async mainStatus(): Promise<{ ciGreen: boolean; sonarGateOk: boolean }> {
    return this.client.getRefHealth(this.client.defaultBranch);
  }

  async pullRequestCiStatus(prNumber: number): Promise<PullRequestCiStatus> {
    return this.client.getPullRequestCiStatus(prNumber);
  }
}
