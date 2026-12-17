import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parsePolicy } from "@vegapunk/contract";
import {
  VegapunkDaemon,
  runWithWatchdog,
} from "@vegapunk/core";
import { createShowcaseFakePorts } from "@vegapunk/testing";

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function loadPolicyFile(repoRoot: string) {
  const policyPath = join(repoRoot, "policy", "policy.json");
  return parsePolicy(JSON.parse(readFileSync(policyPath, "utf8")));
}

async function runFakeShiftCommand(args: string[]): Promise<void> {
  const repoRoot = process.cwd();
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const outBase = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const stateDir = resolve(repoRoot, getArg(args, "--state-dir") ?? join(".vegapunk", shiftId));
  const clean = args.includes("--clean");

  if (clean && existsSync(outBase)) {
    rmSync(outBase, { recursive: true, force: true });
  }
  if (clean && existsSync(stateDir)) {
    rmSync(stateDir, { recursive: true, force: true });
  }

  mkdirSync(outBase, { recursive: true });
  mkdirSync(stateDir, { recursive: true });

  const policy = loadPolicyFile(repoRoot);
  const ports = createShowcaseFakePorts();

  // Trigger Atlas rollback on patrol tick 1 after VP-106 merges cleanly
  const originalMerge = ports.scm.mergePullRequest.bind(ports.scm);
  ports.scm.mergePullRequest = async (prNumber: number) => {
    await originalMerge(prNumber);
    const pr = ports.scm.snapshot().prs.find((p) => p.number === prNumber);
    if (pr?.headBranch === "vegapunk/VP-106") {
      ports.scm.setMainHealth({ ciGreen: false, sonarGateOk: false });
    }
  };

  const daemon = new VegapunkDaemon({
    shiftId,
    shiftDir: outBase,
    stateDir,
    policy: { ...policy, concurrency: 1 },
    ports,
    synthetic: true,
    gatePollIntervalMs: 10,
    heartbeatIntervalMs: 0,
    patrolTicks: 1,
  });

  const summary = await daemon.run();
  console.log(
    JSON.stringify(
      {
        mode: "fake",
        shiftId: summary.shiftId,
        shiftDir: summary.shiftDir,
        issuesProcessed: summary.outcomes.length,
        rolledBackPrNumbers: summary.rolledBackPrNumbers,
        usdSpent: summary.budget.usdSpent,
      },
      null,
      2
    )
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === "shift" && args.includes("--fake")) {
    await runFakeShiftCommand(args.slice(1));
    return;
  }

  if (cmd === "watchdog") {
    const rest = args.slice(1);
    const result = await runWithWatchdog({
      args: ["tsx", "scripts/vegapunk.ts", ...rest],
      cwd: process.cwd(),
    });
    process.exitCode = result.lastExitCode ?? 0;
    return;
  }

  if (cmd === "shift") {
    // Real shift requires @vegapunk/gates real adapters wired via a runner script
    console.error("The 'shift' command requires real gate adapters. Use 'shift --fake' for testing.");
    process.exitCode = 2;
    return;
  }

  console.error(
    "Usage: pnpm vegapunk shift --fake [--shift-id <id>] [--out <dir>] [--clean]"
  );
  process.exitCode = 2;
}

await main();
