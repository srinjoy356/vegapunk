import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parsePolicy } from "@vegapunk/contract";
import {
  VegapunkDaemon,
  YorkGovernor,
  explainDecisionWithShaka,
  runWithWatchdog,
} from "@vegapunk/core";
import { readLedger } from "@vegapunk/ledger";
import { generateMorningReport } from "@vegapunk/report";
import { createShowcaseFakePorts } from "@vegapunk/testing";

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

/** Loads key=value pairs from local .env without overwriting already-set env vars. */
function loadLocalEnv(repoRoot: string): void {
  const envPath = join(repoRoot, ".env");
  if (!existsSync(envPath)) {
    return;
  }
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function loadPolicyFile(repoRoot: string) {
  const policyPath = join(repoRoot, "policy", "policy.json");
  return parsePolicy(JSON.parse(readFileSync(policyPath, "utf8")));
}

function writeMorningReportFiles(shiftDir: string): string[] {
  const ledgerPath = join(shiftDir, "ledger.jsonl");
  const events = readLedger(ledgerPath);
  const report = generateMorningReport(events);
  const mdPath = join(shiftDir, "report.md");
  const htmlPath = join(shiftDir, "report.html");
  const discordPath = join(shiftDir, "discord.txt");
  writeFileSync(mdPath, report.markdown, "utf8");
  writeFileSync(htmlPath, report.html, "utf8");
  writeFileSync(discordPath, report.discordMessage, "utf8");
  return [mdPath, htmlPath, discordPath];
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

  let generatedReports: string[] = [];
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
    shakaExplainer: ({ issue, gateResults, decision }) =>
      explainDecisionWithShaka({ issue, gateResults, decision }),
    onShiftEnd: async (summary) => {
      generatedReports = writeMorningReportFiles(summary.shiftDir);
      return { reportPaths: generatedReports };
    },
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
        reportPaths: generatedReports,
      },
      null,
      2
    )
  );
}

function runReportCommand(args: string[]): void {
  const repoRoot = process.cwd();
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const shiftDir = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const ledgerPath = join(shiftDir, "ledger.jsonl");
  if (!existsSync(ledgerPath)) {
    console.error(`Ledger not found at ${ledgerPath}`);
    process.exitCode = 2;
    return;
  }
  const reportPaths = writeMorningReportFiles(shiftDir);
  console.log(JSON.stringify({ shiftId, shiftDir, reportPaths }, null, 2));
}

function runKillSwitchCommand(args: string[]): void {
  const repoRoot = process.cwd();
  const shiftId = getArg(args, "--shift-id") ?? "shift-live";
  const stateDir = resolve(repoRoot, getArg(args, "--state-dir") ?? join(".vegapunk", shiftId));
  const reason = getArg(args, "--reason") ?? "Operator invoked emergency kill-switch";
  const policy = loadPolicyFile(repoRoot);
  const york = YorkGovernor.open(stateDir, shiftId, policy);
  const snapshot = york.triggerKillSwitch(reason);
  console.log(JSON.stringify({ action: "kill-switch", stateDir, snapshot }, null, 2));
}

async function main(): Promise<void> {
  loadLocalEnv(process.cwd());
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === "shift" && args.includes("--fake")) {
    await runFakeShiftCommand(args.slice(1));
    return;
  }

  if (cmd === "report") {
    runReportCommand(args.slice(1));
    return;
  }

  if (cmd === "kill-switch") {
    runKillSwitchCommand(args.slice(1));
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
    const baseRef =
      getArg(args.slice(1), "--base-ref") ??
      process.env.TARGET_DEFAULT_BRANCH ??
      "main";
    const targetRepo = process.env.TARGET_REPO_URL ?? "(unset TARGET_REPO_URL)";
    const targetSonar = process.env.TARGET_SONAR_KEY ?? "(unset TARGET_SONAR_KEY)";
    // Real shift refuses to touch mocks; waits for @vegapunk/gates adapter bundle wiring
    console.error(
      `Real shift target=${targetRepo} sonar=${targetSonar} baseRef=${baseRef}. Wire @vegapunk/gates adapters before starting real shift, or use 'shift --fake' for synthetic verification.`
    );
    process.exitCode = 2;
    return;
  }

  console.error(
    "Usage: pnpm vegapunk <shift --fake | report | kill-switch | watchdog> [options]"
  );
  process.exitCode = 2;
}

await main();
