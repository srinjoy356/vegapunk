import { AdapterConfigError, redactSecret } from "./errors.js";

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface SonarAdapterConfig {
  baseUrl: string;
  token: string;
  projectKey: string;
  organization?: string;
  timeoutMs: number;
}

export interface GitHubAdapterConfig {
  apiBaseUrl: string;
  token: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  timeoutMs: number;
}

const DEFAULT_SONAR_BASE_URL = "https://sonarcloud.io";
const DEFAULT_GITHUB_API_URL = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 15_000;

function readTrimmed(env: EnvRecord, key: string): string | undefined {
  const value = env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 47) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(start, end);
}

function normalizeBaseUrl(url: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AdapterConfigError(`Invalid URL for ${label}: '${url}'`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AdapterConfigError(
      `Unsupported protocol '${parsed.protocol}' for ${label}; expected http or https.`
    );
  }
  return trimTrailingSlashes(parsed.toString());
}

/** Parses a GitHub repository URL or `owner/repo` slug into owner and repo names. */
export function parseGitHubRepoSlug(repoUrlOrSlug: string): {
  owner: string;
  repo: string;
} {
  const trimmed = trimTrailingSlashes(repoUrlOrSlug.trim());
  const slugMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
    trimmed
  );
  if (slugMatch?.[1] && slugMatch[2]) {
    return { owner: slugMatch[1], repo: slugMatch[2] };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AdapterConfigError(
      `Invalid GitHub repository reference '${repoUrlOrSlug}'. Expected https://github.com/<owner>/<repo> or <owner>/<repo>.`
    );
  }

  const cleanedPath = trimSlashes(parsed.pathname);
  const segments = cleanedPath.split("/");
  const owner = segments[0];
  const rawRepo = segments[1];
  if (!owner || !rawRepo) {
    throw new AdapterConfigError(
      `Cannot extract owner/repo from GitHub URL '${repoUrlOrSlug}'.`
    );
  }
  const repo = rawRepo.replace(/\.git$/, "");
  return { owner, repo };
}

/**
 * Loads SonarQube adapter configuration from environment variables.
 * Required: `SONAR_TOKEN`, and `TARGET_SONAR_KEY` (or `SONAR_PROJECT_KEY`).
 * Optional: `SONAR_HOST_URL`, `SONAR_ORGANIZATION`.
 */
export function loadSonarConfigFromEnv(
  env: EnvRecord = process.env
): SonarAdapterConfig {
  const token = readTrimmed(env, "SONAR_TOKEN");
  if (!token) {
    throw new AdapterConfigError(
      "Missing required environment variable SONAR_TOKEN for SonarQube adapter."
    );
  }

  const targetProjectKey = readTrimmed(env, "TARGET_SONAR_KEY");
  const ciProjectKey = readTrimmed(env, "SONAR_PROJECT_KEY");
  const projectKey = targetProjectKey ?? ciProjectKey;
  if (!projectKey) {
    throw new AdapterConfigError(
      "Missing required environment variable TARGET_SONAR_KEY (or SONAR_PROJECT_KEY) for SonarQube adapter."
    );
  }

  const baseUrl = normalizeBaseUrl(
    readTrimmed(env, "SONAR_HOST_URL") ?? DEFAULT_SONAR_BASE_URL,
    "SONAR_HOST_URL"
  );
  // Avoid leaking Vegapunk CI's SONAR_ORGANIZATION onto a different TARGET_SONAR_KEY project.
  const ciOrgApplies = !targetProjectKey || !ciProjectKey || ciProjectKey === targetProjectKey;
  const organization =
    readTrimmed(env, "TARGET_SONAR_ORGANIZATION") ??
    (ciOrgApplies ? readTrimmed(env, "SONAR_ORGANIZATION") : undefined);

  return {
    baseUrl,
    token,
    projectKey,
    ...(organization ? { organization } : {}),
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
}

/**
 * Loads GitHub SCM adapter configuration from environment variables.
 * Required: `TARGET_GITHUB_TOKEN` (or `GITHUB_TOKEN`), `TARGET_REPO_URL`.
 * Optional: `TARGET_DEFAULT_BRANCH` (default `master`), `GITHUB_API_URL`.
 */
export function loadGitHubConfigFromEnv(
  env: EnvRecord = process.env
): GitHubAdapterConfig {
  const token =
    readTrimmed(env, "TARGET_GITHUB_TOKEN") ?? readTrimmed(env, "GITHUB_TOKEN");
  if (!token) {
    throw new AdapterConfigError(
      "Missing required environment variable TARGET_GITHUB_TOKEN (or GITHUB_TOKEN) for GitHub adapter."
    );
  }

  const repoUrl = readTrimmed(env, "TARGET_REPO_URL");
  if (!repoUrl) {
    throw new AdapterConfigError(
      "Missing required environment variable TARGET_REPO_URL for GitHub adapter."
    );
  }

  const { owner, repo } = parseGitHubRepoSlug(repoUrl);
  const apiBaseUrl = normalizeBaseUrl(
    readTrimmed(env, "GITHUB_API_URL") ?? DEFAULT_GITHUB_API_URL,
    "GITHUB_API_URL"
  );
  const defaultBranch = readTrimmed(env, "TARGET_DEFAULT_BRANCH") ?? "master";

  return {
    apiBaseUrl,
    token,
    owner,
    repo,
    defaultBranch,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
}

/** Returns a diagnostic summary with all tokens masked so it is safe to log. */
export function formatAdapterConfigSummary(config: {
  sonar?: Partial<SonarAdapterConfig>;
  github?: Partial<GitHubAdapterConfig>;
}): Record<string, unknown> {
  return {
    sonar: config.sonar
      ? {
          baseUrl: config.sonar.baseUrl ?? DEFAULT_SONAR_BASE_URL,
          projectKey: config.sonar.projectKey ?? "<unset>",
          organization: config.sonar.organization ?? "<unset>",
          token: redactSecret(config.sonar.token),
        }
      : undefined,
    github: config.github
      ? {
          apiBaseUrl: config.github.apiBaseUrl ?? DEFAULT_GITHUB_API_URL,
          owner: config.github.owner ?? "<unset>",
          repo: config.github.repo ?? "<unset>",
          defaultBranch: config.github.defaultBranch ?? "<unset>",
          token: redactSecret(config.github.token),
        }
      : undefined,
  };
}
