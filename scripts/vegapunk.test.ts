import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runWithWatchdog } from "@vegapunk/core";
import { readLedger } from "@vegapunk/ledger";
import { loadLocalEnv, runCli, runStatusCommand } from "./vegapunk.js";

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

    expect(await runCli(["shift", "--base-ref", "master"], REPO_ROOT)).toBe(2);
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
});
