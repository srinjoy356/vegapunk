import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadLocalEnv, runCli } from "./vegapunk.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolveRoot();

function resolveRoot(): string {
  return join(HERE, "..");
}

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
});
