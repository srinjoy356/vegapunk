import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FakePortInRealShiftError } from "@vegapunk/contract";
import { runWithWatchdog } from "@vegapunk/core";
import { readLedger } from "@vegapunk/ledger";
import { createFakePorts } from "@vegapunk/testing";
import {
  ensureTargetRepoClone,
  loadLocalEnv,
  runCli,
  runDoctorCommand,
  runRealShiftCommand,
  runReplayBundleCommand,
  runScrubCommand,
  runSnapshotCommand,
  runStatusCommand,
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

    const reportMd = readFileSync(join(outDir, "report.md"), "utf8");
    expect(reportMd).toContain("cli-test");
    const events = readLedger(join(outDir, "ledger.jsonl"));
    const reportEv = events.find((e) => e.type === "report_written");
    expect((reportEv?.data?.reportHashes as Record<string, unknown> | undefined)?.markdownSha256).toMatch(
      /^[a-f0-9]{64}$/
    );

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

    // Missing runs directory produces an empty index cleanly
    const missingRes = runReplayBundleCommand(
      ["--runs-dir", join(work, "missing-runs"), "--out", join(work, "empty-out")],
      work
    );
    expect(missingRes.exitCode).toBe(0);
    expect(missingRes.shifts).toEqual([]);
  });
});
