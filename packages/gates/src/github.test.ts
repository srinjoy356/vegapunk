import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { GitHubAdapterConfig } from "./config.js";
import {
  AdapterCommandError,
  AdapterConfigError,
  AdapterHttpError,
  AdapterParseError,
} from "./errors.js";
import type { CommandExecutor } from "./exec.js";
import { GitHubScmAdapter, assertSafeFeatureBranch, extractCiFailureLogTail } from "./github.js";
import type { FetchLike } from "./http.js";

const TEST_GH_CONFIG: GitHubAdapterConfig = {
  apiBaseUrl: "https://api.github.com",
  token: "github_pat_secret_987654",
  owner: "Sourjya-Saha",
  repo: "marked",
  defaultBranch: "master",
  timeoutMs: 5_000,
};

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("github scm adapter", () => {
  it("finds open, merged, and closed pull requests by head branch", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      urls.push(String(input));
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer github_pat_secret_987654");
      expect(headers.get("Accept")).toBe("application/vnd.github+json");
      return jsonResponse([
        {
          number: 42,
          html_url: "https://github.com/Sourjya-Saha/marked/pull/42",
          state: "closed",
          merged_at: "2026-12-18T10:00:00Z",
          head: { ref: "vegapunk/VP-101" },
        },
      ]);
    };

    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });
    const pr = await scm.findPullRequest("vegapunk/VP-101");
    expect(pr).toEqual({
      number: 42,
      url: "https://github.com/Sourjya-Saha/marked/pull/42",
      headBranch: "vegapunk/VP-101",
      state: "merged",
    });
    expect(urls[0]).toContain("head=Sourjya-Saha%3Avegapunk%2FVP-101");
  });

  it("returns null on empty PR list or blank headBranch", async () => {
    const fetchImpl: FetchLike = async () => jsonResponse([]);
    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });
    await expect(scm.findPullRequest("vegapunk/none")).resolves.toBeNull();
    await expect(scm.findPullRequest("  ")).resolves.toBeNull();
  });

  it("handles GitHub HTTP failures and rate limits without leaking tokens", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response("Rate limit exceeded for github_pat_secret_987654", {
        status: 429,
        statusText: "Too Many Requests",
        headers: { "Retry-After": "45" },
      });
    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });

    try {
      await scm.findPullRequest("vegapunk/VP-1");
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AdapterHttpError);
      const httpErr = err as AdapterHttpError;
      expect(httpErr.rateLimited).toBe(true);
      expect(httpErr.retryAfterSeconds).toBe(45);
      expect(httpErr.message).not.toContain("github_pat_secret_987654");
      expect(httpErr.message).toContain("***");
    }
  });

  it("throws AdapterParseError on empty body, invalid JSON, or malformed PR payload", async () => {
    const emptyFetch: FetchLike = async () => new Response("", { status: 200 });
    await expect(
      new GitHubScmAdapter({
        config: TEST_GH_CONFIG,
        fetchImpl: emptyFetch,
      }).findPullRequest("b")
    ).rejects.toThrow(AdapterParseError);

    const nonJsonFetch: FetchLike = async () =>
      new Response("<html>502</html>", { status: 200 });
    await expect(
      new GitHubScmAdapter({
        config: TEST_GH_CONFIG,
        fetchImpl: nonJsonFetch,
      }).findPullRequest("b")
    ).rejects.toThrow(AdapterParseError);

    const nonArrayFetch: FetchLike = async () => jsonResponse({ items: [] });
    await expect(
      new GitHubScmAdapter({
        config: TEST_GH_CONFIG,
        fetchImpl: nonArrayFetch,
      }).findPullRequest("b")
    ).rejects.toThrow(AdapterParseError);

    const badPrFetch: FetchLike = async () =>
      jsonResponse([{ number: "42", state: "open" }]);
    await expect(
      new GitHubScmAdapter({
        config: TEST_GH_CONFIG,
        fetchImpl: badPrFetch,
      }).findPullRequest("b")
    ).rejects.toThrow(AdapterParseError);
  });

  it("evaluates mainStatus from check-runs and combined commit statuses", async () => {
    const passingFetch: FetchLike = async (input) => {
      if (String(input).includes("/check-runs")) {
        return jsonResponse({
          total_count: 2,
          check_runs: [
            { name: "CI", status: "completed", conclusion: "success" },
            {
              name: "SonarCloud Code Analysis",
              status: "completed",
              conclusion: "success",
            },
          ],
        });
      }
      return jsonResponse({ state: "success", statuses: [] });
    };
    const scmPass = new GitHubScmAdapter({
      config: TEST_GH_CONFIG,
      fetchImpl: passingFetch,
    });
    await expect(scmPass.mainStatus()).resolves.toEqual({
      ciGreen: true,
      sonarGateOk: true,
    });

    const sonarRedFetch: FetchLike = async (input) => {
      if (String(input).includes("/check-runs")) {
        return jsonResponse({
          total_count: 2,
          check_runs: [
            { name: "CI", status: "completed", conclusion: "success" },
            {
              name: "SonarCloud Code Analysis",
              status: "completed",
              conclusion: "failure",
            },
          ],
        });
      }
      return jsonResponse({ state: "pending", statuses: [] });
    };
    const scmRed = new GitHubScmAdapter({
      config: TEST_GH_CONFIG,
      fetchImpl: sonarRedFetch,
    });
    await expect(scmRed.mainStatus()).resolves.toEqual({
      ciGreen: false,
      sonarGateOk: false,
    });
  });

  it("opens PR idempotently (returns existing PR or recovers from 422 race)", async () => {
    let postCalls = 0;
    let findCalls = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && String(input).includes("/pulls?")) {
        findCalls += 1;
        if (findCalls === 1) {
          return jsonResponse([]);
        }
        return jsonResponse([
          {
            number: 77,
            html_url: "https://github.com/Sourjya-Saha/marked/pull/77",
            state: "open",
            head: { ref: "vegapunk/VP-77" },
          },
        ]);
      }
      if (method === "POST" && String(input).endsWith("/pulls")) {
        postCalls += 1;
        return jsonResponse({ message: "A pull request already exists" }, 422);
      }
      throw new Error(`Unexpected call: ${method} ${String(input)}`);
    };

    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });
    const pr = await scm.openPullRequest("vegapunk/VP-77", "Title", "Body");
    expect(pr.number).toBe(77);
    expect(postCalls).toBe(1);

    const reused = await scm.openPullRequest("vegapunk/VP-77", "Title", "Body");
    expect(reused.number).toBe(77);
    expect(postCalls).toBe(1);

    const closedFetch: FetchLike = async (input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        return jsonResponse([
          {
            number: 2,
            html_url: "https://github.com/Sourjya-Saha/marked/pull/2",
            state: "closed",
            merged_at: null,
            head: { ref: "vegapunk/VP-CLOSED" },
          },
        ]);
      }
      if (method === "POST" && String(input).endsWith("/pulls")) {
        return jsonResponse({
          number: 3,
          html_url: "https://github.com/Sourjya-Saha/marked/pull/3",
          state: "open",
          head: { ref: "vegapunk/VP-CLOSED" },
        });
      }
      throw new Error(`Unexpected call: ${method} ${String(input)}`);
    };
    const closedScm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl: closedFetch });
    const reopened = await closedScm.openPullRequest("vegapunk/VP-CLOSED", "Title", "Body");
    expect(reopened.number).toBe(3);

    const mergedFetch: FetchLike = async (input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        return jsonResponse([
          {
            number: 47,
            html_url: "https://github.com/Sourjya-Saha/marked/pull/47",
            state: "closed",
            merged_at: "2026-12-22T17:46:35Z",
            head: { ref: "vegapunk/VP-MERGED" },
          },
        ]);
      }
      if (method === "POST" && String(input).endsWith("/pulls")) {
        return jsonResponse({
          number: 48,
          html_url: "https://github.com/Sourjya-Saha/marked/pull/48",
          state: "open",
          head: { ref: "vegapunk/VP-MERGED" },
        });
      }
      throw new Error(`Unexpected call: ${method} ${String(input)}`);
    };
    const mergedScm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl: mergedFetch });
    const freshAfterMerge = await mergedScm.openPullRequest("vegapunk/VP-MERGED", "Title", "Body");
    expect(freshAfterMerge.number).toBe(48);
  });

  it("merges PRs idempotently, rejects closed PRs, and applies labels", async () => {
    let prState: "open" | "merged" | "closed" = "open";
    let mergeCalls = 0;
    let labelPayload: unknown = null;

    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url.endsWith("/pulls/12")) {
        return jsonResponse({
          number: 12,
          html_url: "https://github.com/Sourjya-Saha/marked/pull/12",
          state: prState === "merged" ? "closed" : prState,
          merged: prState === "merged",
          merged_at: prState === "merged" ? "2026-12-19T00:00:00Z" : null,
          head: { ref: "vegapunk/VP-12" },
        });
      }
      if (method === "PUT" && url.endsWith("/pulls/12/merge")) {
        mergeCalls += 1;
        prState = "merged";
        return jsonResponse({ merged: true, sha: "abc" });
      }
      if (method === "POST" && url.endsWith("/issues/12/labels")) {
        labelPayload = JSON.parse(String(init?.body));
        return jsonResponse([{ name: "needs-human" }]);
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    };

    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });
    await scm.mergePullRequest(12);
    await scm.mergePullRequest(12);
    expect(mergeCalls).toBe(1);

    await scm.labelPullRequest(12, "needs-human");
    expect(labelPayload).toEqual({ labels: ["needs-human"] });

    prState = "closed";
    await expect(scm.mergePullRequest(12)).rejects.toThrow(AdapterHttpError);
  });

  it("rejects unsafe or protected branch names and sanitizes git errors", async () => {
    expect(() => assertSafeFeatureBranch("master", "master")).toThrow(
      AdapterConfigError
    );
    expect(() => assertSafeFeatureBranch("main", "master")).toThrow(
      AdapterConfigError
    );
    expect(() => assertSafeFeatureBranch("vegapunk/../oops", "master")).toThrow(
      AdapterConfigError
    );

    const tempWt = mkdtempSync(join(tmpdir(), "vp-scm-wt-"));
    try {
      const failingExec: CommandExecutor = async (req) => {
        if (req.args.includes("push")) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: `fatal: auth failed for ${TEST_GH_CONFIG.token}`,
            durationMs: 10,
            timedOut: false,
          };
        }
        if (req.args.includes("rev-parse")) {
          return {
            exitCode: 0,
            stdout: "deadbeef1234",
            stderr: "",
            durationMs: 2,
            timedOut: false,
          };
        }
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 2,
          timedOut: false,
        };
      };

      const scm = new GitHubScmAdapter({
        config: TEST_GH_CONFIG,
        fetchImpl: async () => jsonResponse([]),
        execImpl: failingExec,
      });

      try {
        await scm.pushBranch(tempWt, "vegapunk/VP-99");
        expect.unreachable("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(AdapterCommandError);
        expect((err as Error).message).not.toContain(TEST_GH_CONFIG.token);
        expect((err as Error).message).toContain("***");
      }
    } finally {
      rmSync(tempWt, { recursive: true, force: true });
    }
  });

  it("pushes commits idempotently and reverts merged PRs against a real bare git remote", async () => {
    const sandbox = mkdtempSync(join(tmpdir(), "vp-scm-bare-"));
    try {
      const bareRepo = join(sandbox, "remote.git");
      const seedRepo = join(sandbox, "seed");
      execFileSync("git", ["init", "--bare", "--initial-branch=master", bareRepo], {
        stdio: "ignore",
      });
      execFileSync("git", ["clone", bareRepo, seedRepo], { stdio: "ignore" });
      execFileSync("git", ["-C", seedRepo, "config", "user.name", "Test"], {
        stdio: "ignore",
      });
      execFileSync("git", ["-C", seedRepo, "config", "user.email", "test@example.com"], {
        stdio: "ignore",
      });
      writeFileSync(join(seedRepo, "app.ts"), "export const x = 1;\n");
      execFileSync("git", ["-C", seedRepo, "add", "."], { stdio: "ignore" });
      execFileSync("git", ["-C", seedRepo, "commit", "-m", "init"], {
        stdio: "ignore",
      });
      execFileSync("git", ["-C", seedRepo, "push", "origin", "HEAD:refs/heads/master"], {
        stdio: "ignore",
      });

      // Make a local fix in seedRepo and pushBranch idempotently
      writeFileSync(join(seedRepo, "app.ts"), "export const x = 2;\n");

      let revertMerged = false;
      let mergeCommitSha = "";

      const fetchImpl: FetchLike = async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/pulls/10")) {
          return jsonResponse({
            number: 10,
            html_url: "https://github.com/Sourjya-Saha/marked/pull/10",
            state: "closed",
            merged: true,
            merged_at: "2026-12-19T01:00:00Z",
            merge_commit_sha: mergeCommitSha,
            head: { ref: "vegapunk/VP-10" },
          });
        }
        if (method === "GET" && url.includes("/pulls?")) {
          if (revertMerged && url.includes("vegapunk%2Frevert-VP-10")) {
            return jsonResponse([
              {
                number: 11,
                html_url: "https://github.com/Sourjya-Saha/marked/pull/11",
                state: "closed",
                merged: true,
                merged_at: "2026-12-19T01:05:00Z",
                head: { ref: "vegapunk/revert-VP-10" },
              },
            ]);
          }
          return jsonResponse([]);
        }
        if (method === "POST" && url.endsWith("/pulls")) {
          return jsonResponse({
            number: 11,
            html_url: "https://github.com/Sourjya-Saha/marked/pull/11",
            state: "open",
            head: { ref: "vegapunk/revert-VP-10" },
          });
        }
        if (method === "GET" && url.endsWith("/pulls/11")) {
          return jsonResponse({
            number: 11,
            html_url: "https://github.com/Sourjya-Saha/marked/pull/11",
            state: "open",
            head: { ref: "vegapunk/revert-VP-10" },
          });
        }
        if (method === "PUT" && url.endsWith("/pulls/11/merge")) {
          revertMerged = true;
          return jsonResponse({ merged: true });
        }
        throw new Error(`Unexpected call: ${method} ${url}`);
      };

      const scm = new GitHubScmAdapter({
        config: TEST_GH_CONFIG,
        fetchImpl,
        remoteUrl: bareRepo,
        shiftId: "s-day2",
      });

      const pushed1 = await scm.pushBranch(seedRepo, "vegapunk/VP-10");
      const pushed2 = await scm.pushBranch(seedRepo, "vegapunk/VP-10");
      expect(pushed1.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(pushed2.commitSha).toBe(pushed1.commitSha);

      // Simulate squash merge onto master so revertMerged has a real commit to revert
      execFileSync(
        "git",
        ["-C", seedRepo, "push", bareRepo, `${pushed1.commitSha}:refs/heads/master`],
        { stdio: "ignore" }
      );
      mergeCommitSha = pushed1.commitSha;

      const revertPr = await scm.revertMerged(10);
      expect(revertPr).toEqual({
        number: 11,
        url: "https://github.com/Sourjya-Saha/marked/pull/11",
        headBranch: "vegapunk/revert-VP-10",
        state: "merged",
      });

      // Second revert call is idempotent and returns existing revert PR
      const revertAgain = await scm.revertMerged(10);
      expect(revertAgain.number).toBe(11);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it("posts comment, closes rejected PR, and deletes remote head branch", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
      if (method === "GET" && url.endsWith("/pulls/42")) {
        return jsonResponse({
          number: 42,
          html_url: "https://github.com/Sourjya-Saha/marked/pull/42",
          state: "open",
          merged: false,
          head: { ref: "vegapunk/VP-42" },
        });
      }
      if (method === "POST" && url.endsWith("/issues/42/comments")) {
        return jsonResponse({ id: 99 }, 201);
      }
      if (method === "PATCH" && url.endsWith("/pulls/42")) {
        return jsonResponse({ number: 42, state: "closed" });
      }
      if (method === "DELETE" && url.endsWith("/git/refs/heads/vegapunk/VP-42")) {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({}, 404);
    };

    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });
    await scm.closePullRequest(42, {
      branch: "vegapunk/VP-42",
      comment: "Closed after gate rejection.",
      deleteBranch: true,
    });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /repos/Sourjya-Saha/marked/pulls/42",
      "POST /repos/Sourjya-Saha/marked/issues/42/comments",
      "PATCH /repos/Sourjya-Saha/marked/pulls/42",
      "DELETE /repos/Sourjya-Saha/marked/git/refs/heads/vegapunk/VP-42",
    ]);
  });

  it("extracts CI failure logs and classifies PR check-runs as FAIL, PENDING, PASS, or NONE", async () => {
    const emptyTail = extractCiFailureLogTail("   \n ");
    expect(emptyTail).toBe("");
    const extracted = extractCiFailureLogTail(
      [
        "2026-12-23T00:00:01Z step started",
        "2026-12-23T00:00:02Z @rollup/plugin-typescript TS1005: ':' expected",
        "2026-12-23T00:00:03Z in src/inject/dynamic-theme/variables.ts(831,20)",
        "2026-12-23T00:00:04Z ELIFECYCLE Command failed.",
      ].join("\n")
    );
    expect(extracted).toContain("TS1005");
    expect(extracted).toContain("variables.ts(831,20)");

    let scenario: "fail" | "pending" | "pass" | "none" = "fail";
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/pulls/48")) {
        return jsonResponse({
          number: 48,
          html_url: "https://github.com/Sourjya-Saha/marked/pull/48",
          state: "open",
          merged: false,
          head: { ref: "vegapunk/VP-48", sha: scenario === "none" ? "" : "abc123headsha" },
        });
      }
      if (url.includes("/commits/abc123headsha/check-runs")) {
        if (scenario === "fail") {
          return jsonResponse({
            total_count: 3,
            check_runs: [
              { id: 1001, name: "SonarCloud Code Analysis", status: "completed", conclusion: "success" },
              { id: 1002, name: "Unit tests", status: "completed", conclusion: "success" },
              {
                id: 1003,
                name: "Run code tests / Run tests",
                status: "completed",
                conclusion: "failure",
                html_url: "https://github.com/Sourjya-Saha/marked/actions/runs/9/job/1003",
                output: { title: "Build failed", summary: "Rollup TS error" },
              },
            ],
          });
        }
        if (scenario === "pending") {
          return jsonResponse({
            total_count: 2,
            check_runs: [
              { id: 1001, name: "SonarQube Cloud", status: "completed", conclusion: "success" },
              { id: 1004, name: "Run code tests", status: "in_progress", conclusion: null },
            ],
          });
        }
        return jsonResponse({
          total_count: 2,
          check_runs: [
            { id: 1001, name: "SonarCloud Scan", status: "completed", conclusion: "success" },
            { id: 1005, name: "Run code tests", status: "completed", conclusion: "success" },
          ],
        });
      }
      if (url.endsWith("/actions/jobs/1003/logs")) {
        return new Response(
          "token github_pat_secret_987654\nerror TS2304: Cannot find name 'foo' in src/ui/options/index.tsx",
          { status: 200 }
        );
      }
      return jsonResponse({}, 404);
    };

    const scm = new GitHubScmAdapter({ config: TEST_GH_CONFIG, fetchImpl });

    const failStatus = await scm.pullRequestCiStatus(48);
    expect(failStatus.status).toBe("FAIL");
    expect(failStatus.passingCount).toBe(1);
    expect(failStatus.failures).toHaveLength(1);
    expect(failStatus.failures[0]?.name).toBe("Run code tests / Run tests");
    expect(failStatus.failures[0]?.logTail).toContain("src/ui/options/index.tsx");
    expect(failStatus.failures[0]?.logTail).not.toContain("github_pat_secret_987654");

    scenario = "pending";
    const pendingStatus = await scm.pullRequestCiStatus(48);
    expect(pendingStatus.status).toBe("PENDING");
    expect(pendingStatus.pendingNames).toEqual(["Run code tests"]);

    scenario = "pass";
    const passStatus = await scm.pullRequestCiStatus(48);
    expect(passStatus.status).toBe("PASS");
    expect(passStatus.passingCount).toBe(1);

    scenario = "none";
    const noneStatus = await scm.pullRequestCiStatus(48);
    expect(noneStatus.status).toBe("NONE");
  });
});
