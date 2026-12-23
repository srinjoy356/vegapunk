import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FakePortInRealShiftError } from "@vegapunk/contract";
import { runWithWatchdog } from "@vegapunk/core";
import { readLedger } from "@vegapunk/ledger";
import { createFakePorts } from "@vegapunk/testing";
import { buildDigestMimePayload, parseSmtpUrl } from "./digest-mailer.js";
import { loadLocalNewspaperAssetsFromDisk } from "./newspaper-snapshot.js";
import {
  activeProviderFilePath,
  applyShiftProviderOverrides,
  clearActiveProviderRuntimeState,
  ensureTargetRepoClone,
  extractLastEventTimestampMs,
  loadLocalEnv,
  resolveNvidiaApiKeys,
  resolvePrimaryNvidiaApiKey,
  resolveProviderPreset,
  resolveShiftTargetChain,
  resolveTirionConfigSet,
  runCli,
  runDigestCommand,
  runDoctorCommand,
  runProviderCommand,
  runRealShiftCommand,
  runReplayBundleCommand,
  runReportCommand,
  runScrubCommand,
  runSnapshotCommand,
  runStatusCommand,
  upsertEnvKeys,
  writeActiveProviderRuntimeState,
} from "./vegapunk.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("scripts/vegapunk CLI", () => {
  it("loads .env variables without overwriting existing env values", () => {
    const dir = makeTempDir("vp-env-");
    writeFileSync(
      join(dir, ".env"),
      [
        "# comment",
        "",
        "TARGET_SONAR_KEY=Sourjya-Saha_marked",
        'TARGET_TEST_CMD="npm test"',
        "EXISTING_KEY='from-file'",
      ].join("\n"),
      "utf8"
    );

    const env: Record<string, string | undefined> = { EXISTING_KEY: "keep-me" };
    loadLocalEnv(dir, env);
    expect(env.TARGET_SONAR_KEY).toBe("Sourjya-Saha_marked");
    expect(env.TARGET_TEST_CMD).toBe("npm test");
    expect(env.EXISTING_KEY).toBe("keep-me");
  });

  it("runs fake shift, generates morning reports, re-runs report, and trips kill-switch", async () => {
    const work = makeTempDir("vp-cli-");
    const outDir = join(work, "runs");
    const stateDir = join(work, "state");

    const codeFake = await runCli(
      [
        "shift",
        "--fake",
        "--clean",
        "--step-delay-ms",
        "1",
        "--shift-id",
        "cli-test",
        "--out",
        outDir,
        "--state-dir",
        stateDir,
      ],
      REPO_ROOT
    );
    expect(codeFake).toBe(0);
    expect(existsSync(join(outDir, "ledger.jsonl"))).toBe(true);
    expect(existsSync(join(outDir, "report.md"))).toBe(true);
    expect(existsSync(join(outDir, "report.html"))).toBe(true);
    expect(existsSync(join(outDir, "discord.txt"))).toBe(true);
    expect(existsSync(join(outDir, "comic.svg"))).toBe(true);
    expect(existsSync(join(outDir, "digest.html"))).toBe(true);
    expect(existsSync(join(outDir, "digest.txt"))).toBe(true);
    expect(existsSync(join(outDir, "voice-script.json"))).toBe(true);

    const reportMd = readFileSync(join(outDir, "report.md"), "utf8");
    expect(reportMd).toContain("cli-test");
    const events = readLedger(join(outDir, "ledger.jsonl"));
    const reportEv = events.find((e) => e.type === "report_written");
    const hashes = reportEv?.data?.reportHashes as Record<string, unknown> | undefined;
    expect(hashes?.markdownSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(hashes?.comicSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(hashes?.digestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(hashes?.voiceScriptSha256).toMatch(/^[a-f0-9]{64}$/);

    const codeReport = await runCli(
      ["report", "--shift-id", "cli-test", "--out", outDir],
      REPO_ROOT
    );
    expect(codeReport).toBe(0);

    const missingReport = await runCli(
      ["report", "--shift-id", "missing", "--out", join(work, "nope")],
      REPO_ROOT
    );
    expect(missingReport).toBe(2);

    const codeKill = await runCli(
      [
        "kill-switch",
        "--shift-id",
        "cli-test",
        "--state-dir",
        stateDir,
        "--reason",
        "CLI test stop",
      ],
      REPO_ROOT
    );
    expect(codeKill).toBe(0);
    const budget = JSON.parse(readFileSync(join(stateDir, "budget.json"), "utf8")) as {
      stoppedReason?: string;
    };
    expect(budget.stoppedReason).toBe("CLI test stop");
    expect(await runCli(["unknown"], REPO_ROOT)).toBe(2);
  });

  it("queries target status via @vegapunk/gates adapters and ranks sample batch", async () => {
    const fakeFetch = async (input: string) => {
      if (input.includes("/api/issues/search")) {
        return new Response(
          JSON.stringify({
            issues: [
              {
                key: "M-MINOR",
                rule: "ts:S1",
                type: "CODE_SMELL",
                severity: "MINOR",
                component: "Sourjya-Saha_marked:src/a.ts",
                message: "minor",
                effort: "10min",
              },
              {
                key: "M-CRIT",
                rule: "ts:S2",
                type: "BUG",
                severity: "CRITICAL",
                component: "Sourjya-Saha_marked:src/b.ts",
                message: "crit",
                effort: "5min",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (input.includes("/api/measures/component")) {
        return new Response(
          JSON.stringify({
            component: { measures: [{ metric: "sqale_index", value: "557" }] },
          }),
          { status: 200 }
        );
      }
      if (input.includes("/check-runs")) {
        return new Response(
          JSON.stringify({
            check_runs: [{ name: "ci", status: "completed", conclusion: "success" }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ state: "success", statuses: [] }), {
        status: 200,
      });
    };

    const res = await runStatusCommand(
      ["--limit", "2"],
      {
        SONAR_TOKEN: "sonar_tok_1234",
        TARGET_SONAR_KEY: "Sourjya-Saha_marked",
        TARGET_GITHUB_TOKEN: "ghp_tok_5678",
        TARGET_REPO_URL: "https://github.com/Sourjya-Saha/marked",
      },
      fakeFetch
    );
    expect(res.exitCode).toBe(0);
    expect(res.summary?.debtMinutes).toBe(557);
    expect(res.summary?.targetHealth).toEqual({ ciGreen: true, sonarGateOk: true });
    const batch = res.summary?.sampleBatch as Array<{ key: string }>;
    expect(batch.map((i) => i.key)).toEqual(["M-CRIT", "M-MINOR"]);
    expect(JSON.stringify(res.summary)).not.toContain("sonar_tok_1234");
    expect(JSON.stringify(res.summary)).not.toContain("ghp_tok_5678");
  });

  it("recovers end-to-end under watchdog after SIGKILL during CLI shift --fake --clean (Gate G1)", async () => {
    const work = makeTempDir("vp-g1-watchdog-");
    const outDir = join(work, "runs");
    const stateDir = join(work, "state");
    const cliEntry = join(REPO_ROOT, "scripts", "vegapunk.ts");

    const watchdogRes = await runWithWatchdog({
      command: process.execPath,
      args: [
        "--import",
        "tsx",
        cliEntry,
        "shift",
        "--fake",
        "--clean",
        "--shift-id",
        "g1-cli",
        "--out",
        outDir,
        "--state-dir",
        stateDir,
      ],
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        VEGAPUNK_CRASH_AT: "commit_push:before",
        VEGAPUNK_CRASH_ISSUE: "VP-101",
      },
      maxRestarts: 2,
      restartDelayMs: 50,
    });

    expect(watchdogRes.restarts).toBe(1);
    expect(watchdogRes.lastExitCode).toBe(0);

    const events = readLedger(join(outDir, "ledger.jsonl"));
    expect(events.some((e) => e.type === "crash_detected")).toBe(true);
    expect(events.some((e) => e.type === "shift_resumed")).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "step_retried_after_crash" &&
          e.issueKey === "VP-101" &&
          e.data?.retriedStep === "commit_push"
      )
    ).toBe(true);
    expect(events.filter((e) => e.issueKey === "VP-101" && e.type === "pr_opened")).toHaveLength(1);
    expect(events.some((e) => e.type === "shift_ended")).toBe(true);
    expect(existsSync(join(outDir, "report.md"))).toBe(true);
  });

  it("scrubs ledger files, captures Sonar snapshots, and includes before/after evidence in report", async () => {
    const work = makeTempDir("vp-scrub-snap-");
    const dirtyLedger = join(work, "dirty.jsonl");
    const cleanLedger = join(work, "clean.jsonl");
    const beforeFile = join(work, "before.json");
    const afterFile = join(work, "after.json");
    const shiftDir = join(work, "shift");
    mkdirSync(shiftDir, { recursive: true });

    const fakeToken = ["ghp", "testSecretToken12345"].join("_");
    const ev = {
      v: 1,
      id: "s11:VP-1:fix_produced:1",
      seq: 1,
      ts: "2026-12-19T21:00:00+05:30",
      shiftId: "s11",
      agent: "edison",
      type: "fix_produced",
      issueKey: "VP-1",
      state: "FIXED_LOCAL",
      message: `Edited ${REPO_ROOT}/src/a.ts by dev@example.com using token ${fakeToken}`,
    };
    writeFileSync(dirtyLedger, `${JSON.stringify(ev)}\n`, "utf8");
    writeFileSync(join(shiftDir, "ledger.jsonl"), `${JSON.stringify(ev)}\n`, "utf8");

    expect(runScrubCommand(["--in", join(work, "nope.jsonl")], work).exitCode).toBe(2);
    const scrubRes = runScrubCommand(["--in", dirtyLedger, "--out", cleanLedger], REPO_ROOT, {
      SONAR_TOKEN: "sonar_secret_value_abc",
    });
    expect(scrubRes.exitCode).toBe(0);
    expect(scrubRes.eventsWritten).toBe(1);
    const scrubbedText = readFileSync(cleanLedger, "utf8");
    expect(scrubbedText).not.toContain(fakeToken);
    expect(scrubbedText).not.toContain("dev@example.com");
    expect(scrubbedText).not.toContain(REPO_ROOT);
    expect(scrubbedText).toContain("[REDACTED_TOKEN]");

    const makeSnapFetch = (debt: string, bugs: string) => async () =>
      new Response(
        JSON.stringify({
          component: {
            measures: [
              { metric: "sqale_index", value: debt },
              { metric: "bugs", value: bugs },
              { metric: "vulnerabilities", value: "9" },
              { metric: "code_smells", value: "39" },
              { metric: "security_hotspots", value: "0" },
            ],
          },
        }),
        { status: 200 }
      );

    const env = { SONAR_TOKEN: "tok", TARGET_SONAR_KEY: "Sourjya-Saha_marked" };
    await runSnapshotCommand(["--out", beforeFile], REPO_ROOT, env, makeSnapFetch("557", "57"));
    await runSnapshotCommand(["--out", afterFile], REPO_ROOT, env, makeSnapFetch("537", "55"));

    const code = await runCli(
      ["report", "--out", shiftDir, "--before", beforeFile, "--after", afterFile],
      REPO_ROOT
    );
    expect(code).toBe(0);
    const md = readFileSync(join(shiftDir, "report.md"), "utf8");
    expect(md).toContain("SonarQube Before / After Evidence");
    expect(md).toContain("-20m");
  });

  it("bootstraps target repo clone cleanly and refuses fake ports in real shift mode", async () => {
    const work = makeTempDir("vp-real-shift-");
    const repoDir = join(work, "target-repo");
    const commands: string[][] = [];

    const mockExec = async (req: { args: readonly string[] }) => {
      commands.push([...req.args]);
      return { exitCode: 0, stdout: "", stderr: "", durationMs: 5, timedOut: false };
    };

    await ensureTargetRepoClone({
      repoUrl: "https://github.com/Sourjya-Saha/marked",
      repoDir,
      baseRef: "master",
      execImpl: mockExec,
    });
    expect(commands[0]).toEqual([
      "clone",
      "--branch",
      "master",
      "https://github.com/Sourjya-Saha/marked",
      repoDir,
    ]);

    mkdirSync(join(repoDir, ".git"), { recursive: true });
    await ensureTargetRepoClone({
      repoUrl: "https://github.com/Sourjya-Saha/marked",
      repoDir,
      baseRef: "master",
      execImpl: mockExec,
    });
    expect(commands[1]).toEqual(["-C", repoDir, "fetch", "origin", "master"]);

    await expect(
      runRealShiftCommand(
        ["--shift-id", "real-guard", "--out", join(work, "out"), "--state-dir", join(work, "state")],
        REPO_ROOT,
        {
          env: {
            SONAR_TOKEN: "tok",
            TARGET_SONAR_KEY: "Sourjya-Saha_marked",
            TARGET_GITHUB_TOKEN: "gh_tok",
            TARGET_REPO_URL: "https://github.com/Sourjya-Saha/marked",
          },
          ports: createFakePorts([]),
          skipRepoBootstrap: true,
        }
      )
    ).rejects.toThrow(FakePortInRealShiftError);
  });

  it("executes runRealShiftCommand happy path with non-fake ports, snapshots, report, and ledger scrubbing", async () => {
    const work = makeTempDir("vp-real-happy-");
    const wt = join(work, "wt-VP-1");
    mkdirSync(join(wt, "src"), { recursive: true });
    writeFileSync(join(wt, "src", "a.ts"), "export const x = 1;\n", "utf8");
    execFileSync("git", ["init", "-q"], { cwd: wt });
    execFileSync("git", ["config", "user.email", "ci@example.com"], { cwd: wt });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: wt });
    execFileSync("git", ["add", "-A"], { cwd: wt });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: wt });

    let snapCount = 0;
    const mergedPrs: number[] = [];
    const customPorts = {
      issueSource: {
        async listOpenIssues() {
          return [];
        },
        async getIssue(key: string) {
          return key === "VP-1"
            ? {
                key: "VP-1",
                rule: "ts:S2310",
                type: "CODE_SMELL" as const,
                severity: "MAJOR" as const,
                file: "src/a.ts",
                line: 1,
                message: "Remove loop assignment",
                effortMinutes: 5,
              }
            : null;
        },
      },
      fixer: {
        async fix(req: { worktree: string }) {
          writeFileSync(join(req.worktree, "src", "a.ts"), "export const x = 2;\n", "utf8");
          return { ok: true, summary: "Updated src/a.ts", costUsd: 0.05 };
        },
      },
      worktree: {
        async prepare() {
          return wt;
        },
        async reset() {
          // noop in temp repo
        },
        async remove() {
          // noop in temp repo
        },
      },
      testRunner: {
        async run() {
          return { passed: true, total: 10, failed: 0, durationMs: 25 };
        },
      },
      quality: {
        async pullRequestGate() {
          return {
            status: "OK" as const,
            resolvedIssueKeys: [],
            newIssueKeys: [],
            url: "https://sonarcloud.io/summary/new_code?id=Sourjya-Saha_marked&pullRequest=3",
          };
        },
        async projectDebtMinutes() {
          return 552;
        },
      },
      scm: {
        async findPullRequest() {
          return null;
        },
        async pushBranch() {
          return { commitSha: "abc1234" };
        },
        async openPullRequest(branch: string) {
          return {
            number: 3,
            url: "https://github.com/Sourjya-Saha/marked/pull/3",
            headBranch: branch,
            state: "open" as const,
          };
        },
        async mergePullRequest(prNumber: number) {
          mergedPrs.push(prNumber);
        },
        async labelPullRequest() {
          // noop
        },
        async revertMerged() {
          throw new Error("Should not revert");
        },
        async mainStatus() {
          return { ciGreen: true, sonarGateOk: true };
        },
      },
      clock: {
        now: () => new Date("2026-12-19T17:00:00Z"),
        sleep: async () => {},
      },
    };

    const result = await runRealShiftCommand(
      [
        "--shift-id",
        "real-happy-1",
        "--issue",
        "VP-1",
        "--max-issues",
        "1",
        "--concurrency",
        "1",
        "--patrol-ticks",
        "1",
        "--out",
        join(work, "out"),
        "--state-dir",
        join(work, "state"),
      ],
      REPO_ROOT,
      {
        env: {
          SONAR_TOKEN: "sonar_secret_value_123",
          TARGET_SONAR_KEY: "Sourjya-Saha_marked",
          TARGET_GITHUB_TOKEN: "gh_secret_value_456",
          TARGET_REPO_URL: "https://github.com/Sourjya-Saha/marked",
          SONAR_GATE_POLL_INTERVAL_MS: "1",
          SONAR_GATE_TIMEOUT_MS: "5",
        },
        ports: customPorts,
        sonarSnapshotter: {
          async getProjectSnapshot() {
            snapCount += 1;
            return snapCount === 1
              ? {
                  projectKey: "Sourjya-Saha_marked",
                  capturedAt: "2026-12-19T17:00:00.000Z",
                  debtMinutes: 557,
                  bugs: 57,
                  vulnerabilities: 9,
                  codeSmells: 39,
                  securityHotspots: 0,
                  totalIssues: 105,
                }
              : {
                  projectKey: "Sourjya-Saha_marked",
                  capturedAt: "2026-12-19T17:01:00.000Z",
                  debtMinutes: 552,
                  bugs: 57,
                  vulnerabilities: 9,
                  codeSmells: 38,
                  securityHotspots: 0,
                  totalIssues: 104,
                };
          },
        },
        skipRepoBootstrap: true,
      }
    );

    expect(mergedPrs).toEqual([3]);
    expect(result.issuesProcessed).toBe(1);
    expect(existsSync(join(work, "out", "sonar-before.json"))).toBe(true);
    expect(existsSync(join(work, "out", "sonar-after.json"))).toBe(true);
    expect(existsSync(join(work, "out", "report.md"))).toBe(true);
    expect(existsSync(join(work, "out", "ledger.scrubbed.jsonl"))).toBe(true);
    const md = readFileSync(join(work, "out", "report.md"), "utf8");
    expect(md).toContain("105");
    expect(md).toContain("104");
    expect(md).toContain("-5m");
    const scrubbedEvents = readLedger(join(work, "out", "ledger.scrubbed.jsonl"));
    expect(scrubbedEvents.some((e) => e.agent === "lilith" && e.type === "gate_result")).toBe(true);

    // Verify issueKeyFilter fallback when getIssue returns null + --no-auto-merge + default shiftId
    let listCalled = 0;
    const fallbackResult = await runRealShiftCommand(
      [
        "--issue",
        "VP-FALLBACK",
        "--no-auto-merge",
        "--patrol-ticks",
        "0",
        "--out",
        join(work, "out-fb"),
        "--state-dir",
        join(work, "state-fb"),
      ],
      REPO_ROOT,
      {
        env: {
          SONAR_TOKEN: "sonar_secret_value_123",
          TARGET_SONAR_KEY: "Sourjya-Saha_marked",
          TARGET_GITHUB_TOKEN: "gh_secret_value_456",
          TARGET_REPO_URL: "https://github.com/Sourjya-Saha/marked",
        },
        ports: {
          ...customPorts,
          issueSource: {
            async getIssue() {
              return null;
            },
            async listOpenIssues() {
              listCalled += 1;
              return [];
            },
          },
        },
        sonarSnapshotter: {
          async getProjectSnapshot() {
            return {
              projectKey: "Sourjya-Saha_marked",
              capturedAt: "2026-12-19T17:00:00.000Z",
              debtMinutes: 557,
              bugs: 57,
              vulnerabilities: 9,
              codeSmells: 39,
              securityHotspots: 0,
              totalIssues: 105,
            };
          },
        },
        skipRepoBootstrap: true,
      }
    );
    expect(listCalled).toBe(1);
    expect(fallbackResult.issuesProcessed).toBe(0);

    // Verify real-adapter wiring path (default ports + TirionFixerAdapter lifecycle) without network calls
    await expect(
      runRealShiftCommand(
        ["--out", join(work, "out-wiring"), "--state-dir", join(work, "state-wiring")],
        REPO_ROOT,
        {
          env: {
            SONAR_TOKEN: "sonar_secret_value_123",
            TARGET_SONAR_KEY: "Sourjya-Saha_marked",
            TARGET_GITHUB_TOKEN: "gh_secret_value_456",
            TARGET_REPO_URL: "https://github.com/Sourjya-Saha/marked",
            TIRION_BIN: "/custom/tirion",
          },
          sonarSnapshotter: {
            async getProjectSnapshot() {
              throw new Error("stop-before-network");
            },
          },
          skipRepoBootstrap: true,
        }
      )
    ).rejects.toThrow("stop-before-network");

    // Verify --step-delay-ms is explicitly refused in real shift mode
    await expect(
      runRealShiftCommand(["--step-delay-ms", "2500"], REPO_ROOT)
    ).rejects.toThrow("--step-delay-ms is refused in real mode");
    await expect(
      runRealShiftCommand(["--step-delay-ms=500"], REPO_ROOT)
    ).rejects.toThrow("--step-delay-ms is refused in real mode");

    // Verify ensureTargetRepoClone throws AdapterCommandError on git failure
    await expect(
      ensureTargetRepoClone({
        repoUrl: "https://github.com/Sourjya-Saha/marked",
        repoDir: join(work, "fail-clone"),
        baseRef: "master",
        execImpl: async () => ({
          exitCode: 128,
          stdout: "",
          stderr: "fatal: repository not found",
          durationMs: 1,
          timedOut: false,
        }),
      })
    ).rejects.toThrow("git clone --branch master");
  });

  it("reports environment readiness in runDoctorCommand without exposing env secrets", async () => {
    const doc = await runDoctorCommand(
      REPO_ROOT,
      {
        NVIDIA_API_KEY: "nvapi-secret-xyz",
        SONAR_TOKEN: "sonar-secret-xyz",
      },
      async ({ command }) => ({
        exitCode: command === "git" ? 0 : 1,
        stdout: command === "git" ? "git version 2.45.0" : "",
        stderr: command === "git" ? "" : "not found",
        durationMs: 1,
        timedOut: false,
      })
    );
    expect(doc.exitCode).toBe(0);
    expect(doc.report.judgeFakeModeReady).toBe(true);
    expect(doc.report.fullLiveModeReady).toBe(false);
    expect(JSON.stringify(doc.report)).not.toContain("nvapi-secret-xyz");
    expect(JSON.stringify(doc.report)).not.toContain("sonar-secret-xyz");
  });

  it("exports multi-run static replay bundles with scrubbed ledgers and metadata", async () => {
    const work = makeTempDir("vp-replay-bundle-");
    const runsDir = join(work, "runs");
    const runA = join(runsDir, "run-alpha");
    const outDir = join(work, "public", "shifts");
    mkdirSync(runA, { recursive: true });
    writeFileSync(
      join(runA, "ledger.jsonl"),
      `${JSON.stringify({
        v: 1,
        id: "run-alpha:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-20T01:00:00Z",
        shiftId: "run-alpha",
        agent: "atlas",
        type: "shift_started",
        message: "Token secret_replay_tok in path",
      })}\n`,
      "utf8"
    );
    writeFileSync(
      join(runA, "sonar-before.json"),
      JSON.stringify({ projectKey: "srinjoy356_darkreader", totalIssues: 186 }),
      "utf8"
    );
    writeFileSync(
      join(runA, "report.md"),
      "# Report\n\n## Satellite Sign-Off\n- **Shaka**: Selected high-value src work.\n",
      "utf8"
    );

    const res = runReplayBundleCommand(
      ["--runs-dir", runsDir, "--out", outDir, "--clean"],
      work,
      { SONAR_TOKEN: "secret_replay_tok" }
    );
    expect(res.exitCode).toBe(0);
    expect(res.shifts).toHaveLength(1);
    expect(res.shifts[0]?.id).toBe("run-alpha");
    expect(res.shifts[0]?.eventCount).toBe(1);
    expect(res.shifts[0]?.hasReport).toBe(true);
    expect(res.shifts[0]?.hasSonarEvidence).toBe(true);
    const jsonl = readFileSync(join(outDir, "run-alpha.jsonl"), "utf8");
    expect(jsonl).not.toContain("secret_replay_tok");
    const meta = JSON.parse(readFileSync(join(outDir, "run-alpha.meta.json"), "utf8")) as {
      sonarEvidence?: { before?: { totalIssues?: number } };
      satelliteNotes?: Record<string, string>;
    };
    expect(meta.sonarEvidence?.before?.totalIssues).toBe(186);
    expect(meta.satelliteNotes?.shaka).toContain("Selected high-value src work.");
    const indexJson = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8")) as {
      shifts: Array<{ id: string }>;
    };
    expect(indexJson.shifts[0]?.id).toBe("run-alpha");

    // Second run with pre-scrubbed ledger, invalid/non-object JSON snapshots, :**, empty dir, and runCli dispatch
    const runB = join(runsDir, "run-beta");
    mkdirSync(runB, { recursive: true });
    mkdirSync(join(runsDir, "empty-dir"), { recursive: true });
    writeFileSync(
      join(runB, "ledger.scrubbed.jsonl"),
      `${JSON.stringify({
        v: 1,
        id: "run-beta:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-20T02:00:00Z",
        shiftId: "run-beta",
        agent: "york",
        type: "shift_started",
        message: "Clean pre-scrubbed run",
      })}\n`,
      "utf8"
    );
    writeFileSync(join(runB, "sonar-before.json"), "[]", "utf8");
    writeFileSync(join(runB, "sonar-after.json"), "{not-json", "utf8");
    writeFileSync(
      join(runB, "report.md"),
      "# Report\n\n## Satellite Sign-Off\n- **York:** Budget protected.\n",
      "utf8"
    );
    writeFileSync(join(outDir, "stale.tmp"), "remove-me", "utf8");

    const cliExit = await runCli(
      ["replay-bundle", "--runs-dir", runsDir, "--out", outDir, "--clean"],
      work
    );
    expect(cliExit).toBe(0);
    expect(existsSync(join(outDir, "stale.tmp"))).toBe(false);
    const metaB = JSON.parse(readFileSync(join(outDir, "run-beta.meta.json"), "utf8")) as {
      sonarEvidence?: unknown;
      satelliteNotes?: Record<string, string>;
    };
    expect(metaB.sonarEvidence).toBeNull();
    expect(metaB.satelliteNotes?.york).toContain("Budget protected.");

    const resBoth = runReplayBundleCommand(
      ["--runs-dir", runsDir, "--out", outDir, "--clean"],
      work
    );
    expect(resBoth.shifts.map((s) => s.id)).toEqual(["run-beta", "run-alpha"]);

    // Missing runs directory produces an empty index cleanly
    const missingRes = runReplayBundleCommand(
      ["--runs-dir", join(work, "missing-runs"), "--out", join(work, "empty-out")],
      work
    );
    expect(missingRes.exitCode).toBe(0);
    expect(missingRes.shifts).toEqual([]);

    // extractLastEventTimestampMs handles missing, malformed, non-timestamp, and empty ledgers
    expect(extractLastEventTimestampMs(join(work, "does-not-exist.jsonl"))).toBeNull();
    const mixedPath = join(work, "mixed.jsonl");
    writeFileSync(
      mixedPath,
      `${JSON.stringify({ ts: "2026-12-23T01:00:00Z" })}\n${JSON.stringify({ ts: "not-a-date" })}\n{broken-json\n\n`,
      "utf8"
    );
    expect(extractLastEventTimestampMs(mixedPath)).toBe(Date.parse("2026-12-23T01:00:00Z"));
    const noTsPath = join(work, "no-ts.jsonl");
    writeFileSync(noTsPath, `${JSON.stringify({ id: "no-ts" })}\n`, "utf8");
    expect(extractLastEventTimestampMs(noTsPath)).toBeNull();
  });

  it("publishes Morning Report to Slack at shift end, deduplicates retries, and never breaks core on Slack failure", async () => {
    const work = makeTempDir("vp-slack-e2e-");
    const fakeSlackToken = ["xoxb", "e2e", "999", "secret"].join("-");
    const baseEnv = {
      SONAR_TOKEN: "sonar_secret_value_123",
      TARGET_SONAR_KEY: "srinjoy356_darkreader",
      TARGET_GITHUB_TOKEN: "gh_secret_value_456",
      TARGET_REPO_URL: "https://github.com/srinjoy356/darkreader",
      SONAR_GATE_POLL_INTERVAL_MS: "1",
      SONAR_GATE_TIMEOUT_MS: "5",
      SLACK_ENABLED: "true",
      SLACK_BOT_TOKEN: fakeSlackToken,
      SLACK_CHANNEL_ID: "C_OPS",
      SLACK_MAX_RETRIES: "0",
    };

    const makePorts = (wtDir: string) => {
      const wtPath = join(wtDir, "SLK-1");
      mkdirSync(join(wtPath, "src"), { recursive: true });
      writeFileSync(join(wtPath, "src", "a.ts"), "export const x = 1;\n", "utf8");
      execFileSync("git", ["init", "-q"], { cwd: wtPath });
      execFileSync("git", ["config", "user.email", "ci@example.com"], { cwd: wtPath });
      execFileSync("git", ["config", "user.name", "CI"], { cwd: wtPath });
      execFileSync("git", ["add", "-A"], { cwd: wtPath });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: wtPath });
      return {
        issueSource: {
          async listOpenIssues() {
            return [
              {
                key: "SLK-1",
                rule: "typescript:S2310",
                type: "CODE_SMELL" as const,
                severity: "MAJOR" as const,
                file: "src/a.ts",
                line: 5,
                message: "Fix loop counter",
                effortMinutes: 10,
              },
            ];
          },
          async getIssue(key: string) {
            return {
              key,
              rule: "typescript:S2310",
              type: "CODE_SMELL" as const,
              severity: "MAJOR" as const,
              file: "src/a.ts",
              line: 5,
              message: "Fix loop counter",
              effortMinutes: 10,
            };
          },
        },
        quality: {
          async pullRequestGate() {
            return {
              status: "OK" as const,
              resolvedIssueKeys: ["SLK-1"],
              newIssueKeys: [],
              url: "https://sonarcloud.io/summary/new_code?id=srinjoy356_darkreader&pullRequest=9",
            };
          },
          async projectDebtMinutes() {
            return 120;
          },
        },
        worktree: {
          async prepare() {
            return wtPath;
          },
          async reset() {},
          async remove() {},
        },
        fixer: {
          async fix(req: { worktree: string }) {
            writeFileSync(join(req.worktree, "src", "a.ts"), "export const x = 2;\n", "utf8");
            return { ok: true, summary: "Fixed SLK-1", costUsd: 0.05 };
          },
        },
        testRunner: {
          async run() {
            return { passed: true, total: 10, failed: 0, durationMs: 25 };
          },
        },
        scm: {
          async pushBranch() {
            return { branch: "vegapunk/SLK-1", commitSha: "abc1234" };
          },
          async findPullRequest() {
            return null;
          },
          async openPullRequest(branch: string) {
            return {
              number: 9,
              url: "https://github.com/srinjoy356/darkreader/pull/9",
              headBranch: branch,
              state: "open" as const,
            };
          },
          async mergePullRequest() {},
          async labelPullRequest() {},
          async revertMerged() {},
          async mainStatus() {
            return { ciGreen: true, sonarGateOk: true };
          },
        },
        clock: {
          now: () => new Date("2026-12-20T04:00:00Z"),
          sleep: async () => {},
        },
      };
    };

    const snapshotter = {
      async getProjectSnapshot() {
        return {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-20T04:00:00.000Z",
          debtMinutes: 120,
          bugs: 0,
          vulnerabilities: 0,
          codeSmells: 12,
          securityHotspots: 0,
          totalIssues: 12,
        };
      },
    };

    // 1. Slack API fails (HTTP 500): core shift MUST complete, merge, write ledger & local report
    const outFail = join(work, "out-fail");
    const wtFail = join(work, "wt-fail");
    let failAttempts = 0;
    const resFail = await runRealShiftCommand(
      [
        "--shift-id",
        "slack-fail-shift",
        "--max-issues",
        "1",
        "--concurrency",
        "1",
        "--patrol-ticks",
        "0",
        "--out",
        outFail,
        "--state-dir",
        join(work, "state-fail"),
      ],
      REPO_ROOT,
      {
        env: baseEnv,
        ports: makePorts(wtFail),
        sonarSnapshotter: snapshotter,
        skipRepoBootstrap: true,
        slackFetch: async () => {
          failAttempts += 1;
          return new Response("internal error", { status: 500 });
        },
      }
    );

    expect(failAttempts).toBe(1);
    expect(resFail.issuesProcessed).toBe(1);
    expect((resFail.slackDelivery as { status: string }).status).toBe("failed");
    expect(existsSync(join(outFail, "report.md"))).toBe(true);
    expect(existsSync(join(outFail, "report.html"))).toBe(true);
    expect(existsSync(join(outFail, "discord.txt"))).toBe(true);
    expect(existsSync(join(outFail, "slack-delivery.json"))).toBe(false);
    const failLedger = readLedger(join(outFail, "ledger.jsonl"));
    expect(failLedger.some((e) => e.type === "pr_merged")).toBe(true);
    expect(failLedger.some((e) => e.type === "report_written")).toBe(true);
    expect(failLedger.some((e) => e.type === "shift_ended")).toBe(true);

    // 2. Retrying `report` after Slack recovers delivers once, then deduplicates on repeat
    const postedBodies: string[] = [];
    const okFetch = async (_input: string | URL | Request, init?: RequestInit) => {
      postedBodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({ ok: true, channel: "C_OPS", ts: "1734701000.000100" }),
        { status: 200 }
      );
    };

    const retryRep = await runReportCommand(
      ["--shift-id", "slack-fail-shift", "--out", outFail],
      REPO_ROOT,
      { env: baseEnv, fetchImpl: okFetch }
    );
    expect(retryRep.exitCode).toBe(0);
    expect(retryRep.slackDelivery?.status).toBe("sent");
    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0]).toContain("slack-fail-shift");
    expect(postedBodies[0]).toContain("https://github.com/srinjoy356/darkreader/pull/9");
    expect(existsSync(join(outFail, "slack-delivery.json"))).toBe(true);

    const dupRep = await runReportCommand(
      ["--shift-id", "slack-fail-shift", "--out", outFail],
      REPO_ROOT,
      { env: baseEnv, fetchImpl: okFetch }
    );
    expect(dupRep.slackDelivery?.status).toBe("skipped_duplicate");
    expect(postedBodies).toHaveLength(1);

    // 3. Disabled Slack still writes local reports and makes zero Slack HTTP calls
    const outDisabled = join(work, "out-disabled");
    const wtDisabled = join(work, "wt-disabled");
    let disabledCalls = 0;
    const resDisabled = await runRealShiftCommand(
      [
        "--shift-id",
        "slack-off-shift",
        "--max-issues",
        "1",
        "--concurrency",
        "1",
        "--patrol-ticks",
        "0",
        "--out",
        outDisabled,
        "--state-dir",
        join(work, "state-disabled"),
      ],
      REPO_ROOT,
      {
        env: { ...baseEnv, SLACK_ENABLED: "false" },
        ports: makePorts(wtDisabled),
        sonarSnapshotter: snapshotter,
        skipRepoBootstrap: true,
        slackFetch: async () => {
          disabledCalls += 1;
          return new Response("{}", { status: 200 });
        },
      }
    );
    expect(disabledCalls).toBe(0);
    expect((resDisabled.slackDelivery as { status: string }).status).toBe("disabled");
    expect(existsSync(join(outDisabled, "report.md"))).toBe(true);

    // 4. Missing ledger / report generation failure sends zero Slack messages
    const missingCallsBefore = postedBodies.length;
    const missingRep = await runReportCommand(
      ["--shift-id", "missing-ledger", "--out", join(work, "missing-dir")],
      REPO_ROOT,
      { env: baseEnv, fetchImpl: okFetch }
    );
    expect(missingRep.exitCode).toBe(2);
    expect(postedBodies).toHaveLength(missingCallsBefore);
  });

  it("switches Tirion provider presets between Ollama (qwen3.5:9b) and NVIDIA while preserving .env secrets", () => {
    const work = makeTempDir("vp-provider-");
    const envPath = join(work, ".env");
    writeFileSync(
      envPath,
      [
        "# Local env",
        "NVIDIA_API_KEY=test-nvidia-key-placeholder",
        "TIRION_PROVIDER_PROFILE=openai_compatible",
        "TIRION_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b",
        "SONAR_TOKEN=test-sonar-token-placeholder",
        "",
      ].join("\n"),
      "utf8"
    );

    const statusBefore = runProviderCommand(["status"], work);
    expect(statusBefore.exitCode).toBe(0);
    expect(statusBefore.provider).toBe("nvidia");

    const switchedOllama = runProviderCommand(["ollama", "--model", "qwen3.5:9b"], work);
    expect(switchedOllama.exitCode).toBe(0);
    expect(switchedOllama.provider).toBe("ollama");
    expect(switchedOllama.profile).toBe("ollama");
    expect(switchedOllama.model).toBe("qwen3.5:9b");

    const afterOllamaText = readFileSync(envPath, "utf8");
    expect(afterOllamaText).toContain("NVIDIA_API_KEY=test-nvidia-key-placeholder");
    expect(afterOllamaText).toContain("SONAR_TOKEN=test-sonar-token-placeholder");
    expect(afterOllamaText).toContain("TIRION_PROVIDER_PROFILE=ollama");
    expect(afterOllamaText).toContain("TIRION_MODEL=qwen3.5:9b");
    expect(afterOllamaText).toContain("OLLAMA_HOST=http://localhost:11434");

    const statusMid = runProviderCommand(["status"], work);
    expect(statusMid.provider).toBe("ollama");
    expect(statusMid.model).toBe("qwen3.5:9b");

    const switchedNvidia = runProviderCommand(["nvidia"], work);
    expect(switchedNvidia.exitCode).toBe(0);
    expect(switchedNvidia.provider).toBe("nvidia");
    expect(switchedNvidia.profile).toBe("openai_compatible");
    expect(switchedNvidia.model).toBe("nvidia/nemotron-3.5-lightning-30b-a3b");

    const bad = runProviderCommand(["unknown"], work);
    expect(bad.exitCode).toBe(2);

    const cliOverridden = applyShiftProviderOverrides(
      ["--provider", "ollama", "--model", "qwen3.5:9b"],
      { TIRION_PROVIDER_PROFILE: "openai_compatible" }
    );
    expect(cliOverridden.TIRION_PROVIDER_PROFILE).toBe("ollama");
    expect(cliOverridden.TIRION_MODEL).toBe("qwen3.5:9b");
    expect(() => applyShiftProviderOverrides(["--provider", "bad"], {})).toThrow();

    expect(resolveProviderPreset("ollama").model).toBe("qwen3.5:9b");
    expect(upsertEnvKeys("A=1\n", { B: "2" })).toBe("A=1\nB=2\n");
  });

  it("resolves automatic Ollama fallback when running NVIDIA by default and honors opt-out flags", async () => {
    const mod = await import("./vegapunk.js");
    expect(
      mod.resolveShiftFallbackTarget([], {
        TIRION_PROVIDER_PROFILE: "openai_compatible",
      })
    ).toEqual({
      providerProfile: "ollama",
      model: "qwen3.5:9b",
    });

    expect(
      mod.resolveShiftFallbackTarget(["--no-fallback"], {
        TIRION_PROVIDER_PROFILE: "openai_compatible",
      })
    ).toBeUndefined();

    expect(
      mod.resolveShiftFallbackTarget([], {
        TIRION_PROVIDER_PROFILE: "openai_compatible",
        TIRION_FALLBACK_PROVIDER: "none",
      })
    ).toBeUndefined();

    expect(
      mod.resolveShiftFallbackTarget([], {
        TIRION_PROVIDER_PROFILE: "ollama",
      })
    ).toBeUndefined();

    expect(
      mod.resolveShiftFallbackTarget([], {
        TIRION_PROVIDER_PROFILE: "ollama",
        TIRION_FALLBACK_PROVIDER: "nvidia",
      })
    ).toEqual({
      providerProfile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
    });
  });

  it("generates digest files, sends SMTP once with digest_sent idempotency, and handles failures safely", async () => {
    const work = makeTempDir("vp-digest-");
    const outDir = join(work, "runs");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, "ledger.jsonl"),
      [
        JSON.stringify({
          v: 1,
          id: "dig-1:shift:shift_started:1",
          seq: 1,
          ts: "2026-12-21T22:00:00Z",
          shiftId: "dig-1",
          agent: "shaka",
          type: "shift_started",
          message: "Shift started",
        }),
        JSON.stringify({
          v: 1,
          id: "dig-1:shift:shift_ended:1",
          seq: 2,
          ts: "2026-12-21T23:00:00Z",
          shiftId: "dig-1",
          agent: "shaka",
          type: "shift_ended",
          message: "Shift ended",
        }),
      ].join("\n") + "\n",
      "utf8"
    );

    expect(
      (await runDigestCommand(["--shift-id", "missing", "--out", join(work, "missing")], REPO_ROOT))
        .exitCode
    ).toBe(2);

    const noSend = await runDigestCommand(
      ["--shift-id", "dig-1", "--out", outDir, "--no-digest-send"],
      REPO_ROOT
    );
    expect(noSend.exitCode).toBe(0);
    expect(existsSync(join(outDir, "digest.html"))).toBe(true);
    expect(existsSync(join(outDir, "digest.txt"))).toBe(true);

    let connections = 0;
    let receivedData = "";
    const server = createServer((socket) => {
      connections += 1;
      let buf = "";
      let inData = false;
      socket.on("error", () => {
        // ignore client teardown race on Windows loopback
      });
      socket.write("220 vegapunk-mock-smtp ESMTP\r\n");
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        if (inData) {
          const endIdx = buf.indexOf("\r\n.\r\n");
          if (endIdx !== -1) {
            receivedData += buf.slice(0, endIdx);
            buf = buf.slice(endIdx + 5);
            inData = false;
            socket.write("250 2.0.0 Queued\r\n");
          }
          return;
        }
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line.startsWith("EHLO")) {
            socket.write("250-vegapunk-mock-smtp\r\n250 AUTH PLAIN\r\n");
          } else if (line.startsWith("AUTH PLAIN")) {
            socket.write("235 2.7.0 Auth OK\r\n");
          } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
            socket.write("250 2.1.0 OK\r\n");
          } else if (line === "DATA") {
            inData = true;
            socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
            break;
          } else if (line === "QUIT") {
            socket.write("221 Bye\r\n");
            socket.end();
          }
          nl = buf.indexOf("\n");
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const smtpEnv = {
      DIGEST_SMTP_URL: `smtp://bot:supersecret@127.0.0.1:${port}`,
      DIGEST_TO: "alice@example.com, bob@example.com",
      DIGEST_FROM: "nightshift@example.com",
    };

    try {
      const first = await runDigestCommand(["--shift-id", "dig-1", "--out", outDir], REPO_ROOT, {
        env: smtpEnv,
        allowStartTls: false,
      });
      expect(first.exitCode).toBe(0);
      expect(first.digestDelivery?.status).toBe("sent");
      expect(first.digestDelivery?.recipients).toBe(2);
      expect(connections).toBe(1);
      expect(receivedData).toContain("Content-Type: multipart/alternative");
      expect(receivedData).toContain("THE NIGHT SHIFT DIGEST");

      const ledgerAfter = readLedger(join(outDir, "ledger.jsonl"));
      const sentEv = ledgerAfter.find((e) => e.type === "digest_sent");
      expect(sentEv).toBeDefined();
      expect(sentEv?.message).not.toContain("alice@example.com");

      const dup = await runDigestCommand(["--shift-id", "dig-1", "--out", outDir], REPO_ROOT, {
        env: smtpEnv,
        allowStartTls: false,
      });
      expect(dup.exitCode).toBe(0);
      expect(dup.digestDelivery?.status).toBe("skipped_duplicate");
      expect(connections).toBe(1);

      const failRes = await runDigestCommand(
        ["--shift-id", "dig-1", "--out", outDir, "--force-digest"],
        REPO_ROOT,
        {
          env: {
            DIGEST_SMTP_URL: "smtp://bot:secretpass123@127.0.0.1:1",
            DIGEST_TO: "alice@example.com",
          },
          sendImpl: async () => {
            throw new Error("Connection refused to smtp://bot:secretpass123@127.0.0.1:1");
          },
        }
      );
      expect(failRes.exitCode).toBe(0);
      expect(failRes.digestDelivery?.status).toBe("failed");
      expect(failRes.digestDelivery?.error).not.toContain("secretpass123");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("embeds inline WebUI newspaper PNG in multipart/related MIME payload and loads disk assets", () => {
    const parsedGmail = parseSmtpUrl("smtps://u@gmail.com:abcd efgh ijkl mnop@smtp.gmail.com:465");
    expect(parsedGmail.password).toBe("abcdefghijklmnop");

    const assets = loadLocalNewspaperAssetsFromDisk(REPO_ROOT);
    expect(assets["masthead.png"]).toMatch(/^data:image\/png;base64,/);
    expect(assets["./assets/office/office_full_map.png"]).toMatch(/^data:image\/png;base64,/);

    const pngBytes = Buffer.from("fake-png-bytes", "utf8");
    const mime = buildDigestMimePayload({
      from: "sender@example.com",
      to: ["rcpt@example.com"],
      subject: "Morning Newspaper",
      text: "Summary text",
      html: "<html><body><p>Summary</p></body></html>",
      boundary: "test-bnd",
      inlineImage: {
        cid: "morning-newspaper@vegapunk",
        filename: "morning-newspaper-s1.png",
        data: pngBytes,
      },
    });
    expect(mime).toContain('Content-Type: multipart/related; boundary="test-bnd-rel"');
    expect(mime).toContain('Content-Type: multipart/alternative; boundary="test-bnd-alt"');
    expect(mime).toContain('src="cid:morning-newspaper@vegapunk"');
    expect(mime).toContain("Content-ID: <morning-newspaper@vegapunk>");
    expect(mime).toContain(pngBytes.toString("base64"));
  });

  it("auto-discovers sonar-before/after.json and passes snapshot PNG to Slack and digest commands", async () => {
    const root = makeTempDir("vp-snap-cmd-");
    const shiftDir = join(root, "runs", "snap-1");
    mkdirSync(shiftDir, { recursive: true });
    writeFileSync(
      join(shiftDir, "ledger.jsonl"),
      JSON.stringify({
        v: 1,
        id: "snap-1:shift:shift_started:1",
        seq: 1,
        ts: "2026-12-21T01:00:00Z",
        shiftId: "snap-1",
        agent: "system",
        type: "shift_started",
        message: "Shift started",
      }) + "\n",
      "utf8"
    );
    writeFileSync(
      join(shiftDir, "sonar-before.json"),
      JSON.stringify({
        projectKey: "srinjoy356_darkreader",
        capturedAt: "2026-12-21T01:00:00Z",
        debtMinutes: 200,
        bugs: 5,
        vulnerabilities: 1,
        codeSmells: 10,
        securityHotspots: 0,
        totalIssues: 16,
      }),
      "utf8"
    );
    writeFileSync(
      join(shiftDir, "sonar-after.json"),
      JSON.stringify({
        projectKey: "srinjoy356_darkreader",
        capturedAt: "2026-12-21T06:00:00Z",
        debtMinutes: 180,
        bugs: 4,
        vulnerabilities: 1,
        codeSmells: 9,
        securityHotspots: 0,
        totalIssues: 14,
      }),
      "utf8"
    );

    const pngBuf = Buffer.from("rendered-png-data", "utf8");
    const mockSnapshot = async (p: { shiftDir: string }) => {
      const htmlPath = join(p.shiftDir, "morning-newspaper.html");
      const pngPath = join(p.shiftDir, "morning-newspaper.png");
      writeFileSync(htmlPath, "<html><body>Newspaper</body></html>", "utf8");
      writeFileSync(pngPath, pngBuf);
      return { htmlPath, pngPath, pngBuffer: pngBuf };
    };

    const slackFetch = async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/chat.postMessage")) {
        return new Response(JSON.stringify({ ok: true, ts: "1700.99", channel: "C_TEST" }), { status: 200 });
      }
      if (url.endsWith("/files.getUploadURLExternal")) {
        return new Response(
          JSON.stringify({ ok: true, upload_url: "https://files.slack.com/upload/v1/x", file_id: "F_SNAP_1" }),
          { status: 200 }
        );
      }
      if (url.startsWith("https://files.slack.com/upload/")) {
        return new Response("OK", { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const repRes = await runReportCommand(
      ["--shift-id", "snap-1", "--out", shiftDir, "--slack", "--no-digest-send"],
      root,
      {
        env: {
          SLACK_ENABLED: "true",
          SLACK_BOT_TOKEN: ["xoxb", "fake", "1"].join("-"),
          SLACK_CHANNEL_ID: "C_TEST",
        },
        fetchImpl: slackFetch,
        snapshotRenderer: mockSnapshot,
      }
    );
    expect(repRes.exitCode).toBe(0);
    expect(repRes.reportPaths).toContain(join(shiftDir, "morning-newspaper.png"));
    expect(repRes.slackDelivery?.status).toBe("sent");
    expect(repRes.slackDelivery?.fileUploaded).toBe(true);
    expect(repRes.slackDelivery?.fileId).toBe("F_SNAP_1");

    let seenInlinePng = false;
    const digRes = await runDigestCommand(
      ["--shift-id", "snap-1", "--out", shiftDir, "--force-digest"],
      root,
      {
        env: {
          DIGEST_SMTP_URL: "smtps://u:p@smtp.example.com:465",
          DIGEST_TO: "dev@example.com",
        },
        sendImpl: async (p) => {
          seenInlinePng = Boolean(p.inlineImage?.data.equals(pngBuf));
        },
        snapshotRenderer: mockSnapshot,
      }
    );
    expect(digRes.exitCode).toBe(0);
    expect(digRes.digestDelivery?.status).toBe("sent");
    expect(seenInlinePng).toBe(true);
  });

  it("orders NVIDIA_API_KEY_1..4+ before Ollama fallback, detects config sets, and manages active-provider runtime file", () => {
    const keys = resolveNvidiaApiKeys({
      NVIDIA_API_KEY: "nvapi-fallback-bare",
      NVIDIA_API_KEY_4: "nvapi-fourth-key",
      NVIDIA_API_KEY_1: "nvapi-first-key",
      NVIDIA_API_KEY_2: "nvapi-second-key",
      NVIDIA_API_KEY_3: "nvapi-third-key",
    });
    expect(keys.map((k) => k.label)).toEqual(["key-1", "key-2", "key-3", "key-4", "default"]);
    expect(resolvePrimaryNvidiaApiKey({
      NVIDIA_API_KEY_2: "nvapi-2",
      NVIDIA_API_KEY_1: "nvapi-1",
    })).toBe("nvapi-1");

    const chain = resolveShiftTargetChain(
      [],
      {
        TIRION_PROVIDER_PROFILE: "openai_compatible",
        TIRION_MODEL: "nvidia/nemotron-3.5-lightning-30b-a3b",
        NVIDIA_API_KEY_1: "nvapi-1",
        NVIDIA_API_KEY_2: "nvapi-2",
        NVIDIA_API_KEY_3: "nvapi-3",
        NVIDIA_API_KEY_4: "nvapi-4",
      },
      "vegapunk_env"
    );
    expect(chain.primary.label).toBe("nvidia-key-1");
    expect(chain.primary.configSet).toBe("vegapunk_env");
    expect(chain.primary.modelEnv.NVIDIA_API_KEY).toBe("nvapi-1");
    expect(chain.fallbackChain.map((t) => t.label)).toEqual([
      "nvidia-key-2",
      "nvidia-key-3",
      "nvidia-key-4",
      "ollama",
    ]);
    expect(chain.fallbackChain[3]?.providerProfile).toBe("ollama");

    const ollamaChain = resolveShiftTargetChain(
      [],
      { TIRION_PROVIDER_PROFILE: "ollama", TIRION_MODEL: "qwen3.5:9b" },
      "vegapunk_env"
    );
    expect(ollamaChain.primary.label).toBe("ollama");
    expect(ollamaChain.fallbackChain).toEqual([]);

    const cfgDir = makeTempDir("vp-tirion-cfg-");
    const settingsDir = join(cfgDir, "Tirion", "config");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(join(settingsDir, "user-settings.toml"), "[config_sets.vegapunk_env]\n", "utf8");
    expect(resolveTirionConfigSet({ LOCALAPPDATA: cfgDir })).toBe("vegapunk_env");
    expect(resolveTirionConfigSet({ TIRION_CONFIG_SET: "custom_set" })).toBe("custom_set");

    const runtimeDir = makeTempDir("vp-runtime-prov-");
    const writtenPath = writeActiveProviderRuntimeState(runtimeDir, {
      provider: "ollama",
      profile: "ollama",
      model: "qwen3.5:9b",
      ollamaHost: "http://localhost:11434",
      switchedByFallback: true,
      activeKeyLabel: "ollama",
    });
    expect(writtenPath).toBe(activeProviderFilePath(runtimeDir));
    expect(existsSync(writtenPath)).toBe(true);
    clearActiveProviderRuntimeState(runtimeDir);
    expect(existsSync(writtenPath)).toBe(false);
  });
});
