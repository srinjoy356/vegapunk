import { describe, expect, it } from "vitest";
import {
  formatAdapterConfigSummary,
  loadGitHubConfigFromEnv,
  loadSonarConfigFromEnv,
  parseGitHubRepoSlug,
} from "./config.js";
import {
  assertNoSecretsInContainerEnv,
  buildNoNetworkContainerRunArgs,
} from "./container-config.js";
import { AdapterConfigError, redactSecret } from "./errors.js";
import {
  DEFAULT_SONAR_GATE_TIMEOUT_MS,
  DEFAULT_SONAR_POLL_INTERVAL_MS,
  S3_MEASURED_PR_GATE_MS,
  resolvePollerTimeoutGateStatus,
  resolveSonarPollerConfig,
} from "./poller-config.js";

describe("gates config, S3 poller sizing, and container config", () => {
  it("loads and validates SonarQube and GitHub env configuration without exposing secrets", () => {
    const env = {
      SONAR_TOKEN: "sonar_secret_value_abc",
      TARGET_SONAR_KEY: "Sourjya-Saha_marked",
      SONAR_ORGANIZATION: "sourjya-saha",
      TARGET_GITHUB_TOKEN: "ghp_secret_value_xyz",
      TARGET_REPO_URL: "https://github.com/Sourjya-Saha/marked.git",
      TARGET_DEFAULT_BRANCH: "master",
    };

    const sonar = loadSonarConfigFromEnv(env);
    expect(sonar.baseUrl).toBe("https://sonarcloud.io");
    expect(sonar.projectKey).toBe("Sourjya-Saha_marked");
    expect(sonar.organization).toBe("sourjya-saha");

    // When .env sets both CI SONAR_PROJECT_KEY/SONAR_ORGANIZATION and a distinct TARGET_SONAR_KEY,
    // do not apply the CI organization to target queries unless TARGET_SONAR_ORGANIZATION is set.
    const mixedSonar = loadSonarConfigFromEnv({
      ...env,
      SONAR_PROJECT_KEY: "srinjoy356_vegapunk",
      SONAR_ORGANIZATION: "srinjoy356",
    });
    expect(mixedSonar.projectKey).toBe("Sourjya-Saha_marked");
    expect(mixedSonar.organization).toBeUndefined();

    const explicitTargetOrg = loadSonarConfigFromEnv({
      ...env,
      SONAR_PROJECT_KEY: "srinjoy356_vegapunk",
      SONAR_ORGANIZATION: "srinjoy356",
      TARGET_SONAR_ORGANIZATION: "sourjya-saha",
    });
    expect(explicitTargetOrg.organization).toBe("sourjya-saha");

    const github = loadGitHubConfigFromEnv(env);
    expect(github.owner).toBe("Sourjya-Saha");
    expect(github.repo).toBe("marked");
    expect(github.defaultBranch).toBe("master");

    const summary = JSON.stringify(formatAdapterConfigSummary({ sonar, github }));
    expect(summary).not.toContain("sonar_secret_value_abc");
    expect(summary).not.toContain("ghp_secret_value_xyz");
    expect(redactSecret(undefined)).toBe("<unset>");
    expect(redactSecret("tiny")).toBe("***");
  });

  it("parses GitHub URLs and slugs and rejects missing required config", () => {
    expect(parseGitHubRepoSlug("Sourjya-Saha/marked")).toEqual({
      owner: "Sourjya-Saha",
      repo: "marked",
    });
    expect(parseGitHubRepoSlug("https://github.com/Sourjya-Saha/marked/")).toEqual({
      owner: "Sourjya-Saha",
      repo: "marked",
    });
    expect(() => parseGitHubRepoSlug("not a url")).toThrow(AdapterConfigError);

    expect(() => loadSonarConfigFromEnv({})).toThrow(AdapterConfigError);
    expect(() =>
      loadSonarConfigFromEnv({ SONAR_TOKEN: "t" })
    ).toThrow(AdapterConfigError);
    expect(() => loadGitHubConfigFromEnv({})).toThrow(AdapterConfigError);
    expect(() =>
      loadGitHubConfigFromEnv({ TARGET_GITHUB_TOKEN: "t" })
    ).toThrow(AdapterConfigError);
  });

  it("sizes SonarQube PR-gate poller from Spike S3 and keeps timeout != pass", () => {
    const defaults = resolveSonarPollerConfig({});
    expect(defaults.source).toBe("s3_measured");
    expect(defaults.s3MeasuredBaselineMs).toBe(S3_MEASURED_PR_GATE_MS);
    expect(defaults.pollIntervalMs).toBe(DEFAULT_SONAR_POLL_INTERVAL_MS);
    expect(defaults.timeoutMs).toBe(DEFAULT_SONAR_GATE_TIMEOUT_MS);
    expect(defaults.maxAttempts).toBe(36);

    const custom = resolveSonarPollerConfig({
      SONAR_GATE_POLL_INTERVAL_MS: "10000",
      SONAR_GATE_TIMEOUT_MS: "240000",
    });
    expect(custom.maxAttempts).toBe(24);

    expect(() =>
      resolveSonarPollerConfig({ SONAR_GATE_TIMEOUT_MS: "0" })
    ).toThrow(AdapterConfigError);

    expect(resolvePollerTimeoutGateStatus("PENDING")).toBe("inconclusive");
    expect(resolvePollerTimeoutGateStatus("NONE")).toBe("inconclusive");
    expect(resolvePollerTimeoutGateStatus("ERROR")).toBe("fail");
    expect(resolvePollerTimeoutGateStatus("OK")).toBe("pass");
  });

  it("builds hardened no-network container run args and rejects secret env vars", () => {
    const args = buildNoNetworkContainerRunArgs({
      worktreePath: "D:/tmp/wt-1",
    });
    expect(args).toContain("--network=none");
    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges:true");
    expect(args).toContain("D:/tmp/wt-1:/workspace:ro");
    expect(args).toContain("VEGAPUNK_TEST_CMD=npm test");

    expect(() => buildNoNetworkContainerRunArgs({ worktreePath: " " })).toThrow(
      AdapterConfigError
    );

    expect(() =>
      assertNoSecretsInContainerEnv({ NODE_ENV: "test", CI: "true" })
    ).not.toThrow();
    expect(() =>
      assertNoSecretsInContainerEnv({ TARGET_GITHUB_TOKEN: "secret" })
    ).toThrow(AdapterConfigError);
    expect(() =>
      assertNoSecretsInContainerEnv({ SONAR_TOKEN: "secret" })
    ).toThrow(AdapterConfigError);
  });
});
