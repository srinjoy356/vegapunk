import type {
  IssueSourcePort,
  PullRequestGateStatus,
  QualityPort,
  SonarIssue,
} from "@vegapunk/contract";
import type { SonarAdapterConfig } from "./config.js";
import { AdapterParseError } from "./errors.js";
import { requestJson, type FetchLike } from "./http.js";

export interface SonarClientDeps {
  config: SonarAdapterConfig;
  fetchImpl?: FetchLike;
}

interface RawSonarIssue {
  key?: unknown;
  rule?: unknown;
  type?: unknown;
  severity?: unknown;
  component?: unknown;
  line?: unknown;
  message?: unknown;
  effort?: unknown;
  debt?: unknown;
}

interface RawSonarSearchResponse {
  issues?: unknown;
}

interface RawQualityGateResponse {
  projectStatus?: {
    status?: unknown;
  };
}

interface RawMeasuresResponse {
  component?: {
    measures?: unknown;
  };
}

/**
 * Parses SonarQube effort/debt duration strings (e.g. `"15min"`, `"1h 30min"`, `"2d"`)
 * into whole minutes (assuming an 8-hour SonarQube workday for `"d"`).
 */
export function parseSonarEffortMinutes(raw: unknown): number {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return 0;
  }
  const normalized = raw.trim().toLowerCase();
  let totalMinutes = 0;
  let idx = 0;

  while (idx < normalized.length) {
    const code = normalized.charCodeAt(idx);
    if (code < 48 || code > 57) {
      idx += 1;
      continue;
    }
    const numStart = idx;
    while (
      idx < normalized.length &&
      normalized.charCodeAt(idx) >= 48 &&
      normalized.charCodeAt(idx) <= 57
    ) {
      idx += 1;
    }
    const value = Number.parseInt(normalized.slice(numStart, idx), 10);
    while (idx < normalized.length && normalized[idx] === " ") {
      idx += 1;
    }
    if (normalized.startsWith("min", idx)) {
      totalMinutes += value;
      idx += 3;
    } else if (normalized[idx] === "d") {
      totalMinutes += value * 8 * 60;
      idx += 1;
    } else if (normalized[idx] === "h") {
      totalMinutes += value * 60;
      idx += 1;
    }
  }

  return totalMinutes;
}

/** Strips `<projectKey>:` prefix from a SonarQube component key to yield a repo-relative path. */
export function stripSonarComponentPrefix(
  component: string,
  projectKey: string
): string {
  const prefix = `${projectKey}:`;
  if (component.startsWith(prefix)) {
    return component.slice(prefix.length);
  }
  const colonIdx = component.indexOf(":");
  return colonIdx >= 0 ? component.slice(colonIdx + 1) : component;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapRawIssue(raw: unknown, projectKey: string): SonarIssue {
  if (!isRecord(raw)) {
    throw new AdapterParseError("SonarQube", "Issue entry is not an object.");
  }
  const issue = raw as RawSonarIssue;
  if (
    typeof issue.key !== "string" ||
    !issue.key ||
    typeof issue.rule !== "string" ||
    !issue.rule ||
    typeof issue.type !== "string" ||
    !issue.type ||
    typeof issue.severity !== "string" ||
    !issue.severity ||
    typeof issue.component !== "string" ||
    typeof issue.message !== "string"
  ) {
    throw new AdapterParseError(
      "SonarQube",
      "Issue entry is missing required fields (key, rule, type, severity, component, message)."
    );
  }

  const line =
    typeof issue.line === "number" && Number.isInteger(issue.line)
      ? issue.line
      : undefined;

  return {
    key: issue.key,
    rule: issue.rule,
    type: issue.type,
    severity: issue.severity,
    file: stripSonarComponentPrefix(issue.component, projectKey),
    ...(line !== undefined ? { line } : {}),
    message: issue.message,
    effortMinutes: parseSonarEffortMinutes(issue.effort ?? issue.debt),
  };
}

/** Shared HTTP client for SonarQube Cloud / Server Web API v1 endpoints. */
export class SonarApiClient {
  private readonly config: SonarAdapterConfig;
  private readonly fetchImpl?: FetchLike;

  constructor(deps: SonarClientDeps) {
    this.config = deps.config;
    this.fetchImpl = deps.fetchImpl;
  }

  get projectKey(): string {
    return this.config.projectKey;
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  private buildHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.config.token}`,
      Accept: "application/json",
    };
  }

  private buildUrl(path: string, query: Record<string, string>): string {
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }
    if (this.config.organization) {
      url.searchParams.set("organization", this.config.organization);
    }
    return url.toString();
  }

  async searchIssues(params: {
    resolved?: boolean;
    limit?: number;
    issues?: string;
    pullRequest?: number;
  }): Promise<SonarIssue[]> {
    const query: Record<string, string> = {
      componentKeys: this.config.projectKey,
    };
    if (params.resolved !== undefined) {
      query.resolved = String(params.resolved);
    }
    if (params.limit !== undefined) {
      const clamped = Math.min(500, Math.max(1, Math.floor(params.limit)));
      query.ps = String(clamped);
    }
    if (params.issues) {
      query.issues = params.issues;
    }
    if (params.pullRequest !== undefined) {
      query.pullRequest = String(params.pullRequest);
    }

    const url = this.buildUrl("/api/issues/search", query);
    const { data } = await requestJson<RawSonarSearchResponse>({
      adapter: "SonarQube",
      url,
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });

    if (!isRecord(data) || !Array.isArray(data.issues)) {
      throw new AdapterParseError(
        "SonarQube",
        "Expected 'issues' array in /api/issues/search response."
      );
    }
    return data.issues.map((item) => mapRawIssue(item, this.config.projectKey));
  }

  async getPullRequestProjectStatus(
    prNumber: number
  ): Promise<"OK" | "ERROR" | "PENDING" | "NONE"> {
    const url = new URL(
      `${this.config.baseUrl}/api/qualitygates/project_status`
    );
    url.searchParams.set("projectKey", this.config.projectKey);
    url.searchParams.set("pullRequest", String(prNumber));

    const { status, data } = await requestJson<RawQualityGateResponse>({
      adapter: "SonarQube",
      url: url.toString(),
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
      allowNotFound: true,
    });

    if (status === 404 || data === null) {
      return "PENDING";
    }

    if (
      !isRecord(data) ||
      !isRecord(data.projectStatus) ||
      typeof data.projectStatus.status !== "string"
    ) {
      throw new AdapterParseError(
        "SonarQube",
        "Expected 'projectStatus.status' in /api/qualitygates/project_status response."
      );
    }

    const rawStatus = data.projectStatus.status.toUpperCase();
    if (rawStatus === "OK") {
      return "OK";
    }
    if (rawStatus === "ERROR" || rawStatus === "WARN") {
      return "ERROR";
    }
    if (rawStatus === "NONE") {
      return "NONE";
    }
    throw new AdapterParseError(
      "SonarQube",
      `Unexpected quality gate status '${data.projectStatus.status}'.`
    );
  }

  async getProjectMetrics(
    metricKeys: readonly string[]
  ): Promise<Record<string, number>> {
    const url = new URL(`${this.config.baseUrl}/api/measures/component`);
    url.searchParams.set("component", this.config.projectKey);
    url.searchParams.set("metricKeys", metricKeys.join(","));

    const { data } = await requestJson<RawMeasuresResponse>({
      adapter: "SonarQube",
      url: url.toString(),
      headers: this.buildHeaders(),
      timeoutMs: this.config.timeoutMs,
      fetchImpl: this.fetchImpl,
      secrets: [this.config.token],
    });

    if (
      !isRecord(data) ||
      !isRecord(data.component) ||
      !Array.isArray(data.component.measures)
    ) {
      throw new AdapterParseError(
        "SonarQube",
        "Expected 'component.measures' array in /api/measures/component response."
      );
    }

    const result: Record<string, number> = {};
    for (const metricKey of metricKeys) {
      const match = data.component.measures.find(
        (m) => isRecord(m) && m.metric === metricKey
      );
      if (!match) {
        result[metricKey] = 0;
        continue;
      }
      if (!isRecord(match) || typeof match.value !== "string") {
        throw new AdapterParseError(
          "SonarQube",
          `Measure '${metricKey}' is missing a string 'value' field.`
        );
      }
      const numeric = Number(match.value);
      if (!Number.isFinite(numeric)) {
        throw new AdapterParseError(
          "SonarQube",
          `Measure '${metricKey}' value '${match.value}' is not a finite number.`
        );
      }
      result[metricKey] = numeric;
    }
    return result;
  }

  async getProjectMetricNumber(metricKey: string): Promise<number> {
    const metrics = await this.getProjectMetrics([metricKey]);
    return metrics[metricKey] ?? 0;
  }
}

export interface SonarProjectSnapshot {
  projectKey: string;
  capturedAt: string;
  debtMinutes: number;
  bugs: number;
  vulnerabilities: number;
  codeSmells: number;
  securityHotspots: number;
  totalIssues: number;
}

/** Real IssueSourcePort adapter backed by SonarQube `/api/issues/search`. */
export class SonarIssueSourceAdapter implements IssueSourcePort {
  private readonly client: SonarApiClient;

  constructor(depsOrClient: SonarClientDeps | SonarApiClient) {
    this.client =
      depsOrClient instanceof SonarApiClient
        ? depsOrClient
        : new SonarApiClient(depsOrClient);
  }

  async listOpenIssues(limit: number): Promise<SonarIssue[]> {
    if (limit <= 0) {
      return [];
    }
    return this.client.searchIssues({ resolved: false, limit });
  }

  async getIssue(key: string): Promise<SonarIssue | null> {
    if (!key.trim()) {
      return null;
    }
    const issues = await this.client.searchIssues({ issues: key, limit: 1 });
    return issues[0] ?? null;
  }
}

/** Real QualityPort adapter backed by SonarQube PR quality gate & measures APIs. */
export class SonarQualityAdapter implements QualityPort {
  private readonly client: SonarApiClient;

  constructor(depsOrClient: SonarClientDeps | SonarApiClient) {
    this.client =
      depsOrClient instanceof SonarApiClient
        ? depsOrClient
        : new SonarApiClient(depsOrClient);
  }

  async pullRequestGate(prNumber: number): Promise<PullRequestGateStatus> {
    const status = await this.client.getPullRequestProjectStatus(prNumber);
    const url = `${this.client.baseUrl}/summary/new_code?id=${encodeURIComponent(
      this.client.projectKey
    )}&pullRequest=${prNumber}`;

    if (status === "PENDING" || status === "NONE") {
      return {
        status,
        resolvedIssueKeys: [],
        newIssueKeys: [],
        url,
      };
    }

    const [unresolved, resolved] = await Promise.all([
      this.client.searchIssues({
        resolved: false,
        pullRequest: prNumber,
        limit: 100,
      }),
      this.client.searchIssues({
        resolved: true,
        pullRequest: prNumber,
        limit: 100,
      }),
    ]);

    return {
      status,
      resolvedIssueKeys: resolved.map((issue) => issue.key),
      newIssueKeys: unresolved.map((issue) => issue.key),
      url,
    };
  }

  async projectDebtMinutes(): Promise<number> {
    return this.client.getProjectMetricNumber("sqale_index");
  }

  /** Captures SonarQube project issue counts and tech-debt minutes for before/after reporting. */
  async getProjectSnapshot(now: Date = new Date()): Promise<SonarProjectSnapshot> {
    const metrics = await this.client.getProjectMetrics([
      "sqale_index",
      "bugs",
      "vulnerabilities",
      "code_smells",
      "security_hotspots",
    ]);
    const bugs = metrics.bugs ?? 0;
    const vulnerabilities = metrics.vulnerabilities ?? 0;
    const codeSmells = metrics.code_smells ?? 0;
    const securityHotspots = metrics.security_hotspots ?? 0;

    return {
      projectKey: this.client.projectKey,
      capturedAt: now.toISOString(),
      debtMinutes: metrics.sqale_index ?? 0,
      bugs,
      vulnerabilities,
      codeSmells,
      securityHotspots,
      totalIssues: bugs + vulnerabilities + codeSmells + securityHotspots,
    };
  }
}
