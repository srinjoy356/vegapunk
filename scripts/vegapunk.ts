import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePolicy } from "@vegapunk/contract";
import {
  VegapunkDaemon,
  YorkGovernor,
  explainDecisionWithShaka,
  runWithWatchdog,
  selectBatch,
} from "@vegapunk/core";
import {
  GitHubScmAdapter,
  SonarIssueSourceAdapter,
  SonarQualityAdapter,
  formatAdapterConfigSummary,
  loadGitHubConfigFromEnv,
  loadSonarConfigFromEnv,
  resolveSonarPollerConfig,
  type FetchLike,
} from "@vegapunk/gates";
import { readLedger } from "@vegapunk/ledger";
import { generateMorningReport } from "@vegapunk/report";
import { createShowcaseFakePorts } from "@vegapunk/testing";

export function getArg(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

/** Loads key=value pairs from local .env without overwriting already-set env vars. */
export function loadLocalEnv(
  repoRoot: string,
  targetEnv: Record<string, string | undefined> = process.env
): void {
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
    if (key && targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
}

export function loadPolicyFile(repoRoot: string) {
  const policyPath = join(repoRoot, "policy", "policy.json");
  return parsePolicy(JSON.parse(readFileSync(policyPath, "utf8")));
}

export function writeMorningReportFiles(shiftDir: string): string[] {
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

export async function runFakeShiftCommand(
  args: readonly string[],
  repoRoot: string = process.cwd()
): Promise<Record<string, unknown>> {
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const outBase = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const stateDir = resolve(repoRoot, getArg(args, "--state-dir") ?? join(".vegapunk", shiftId));
  const clean =
    args.includes("--clean") && process.env.VEGAPUNK_WATCHDOG_RESTART !== "1";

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
  const payload = {
    mode: "fake",
    shiftId: summary.shiftId,
    shiftDir: summary.shiftDir,
    resumed: summary.resumed,
    crashDetected: summary.crashDetected,
    issuesProcessed: summary.outcomes.length,
    rolledBackPrNumbers: summary.rolledBackPrNumbers,
    usdSpent: summary.budget.usdSpent,
    reportPaths: generatedReports,
  };
  console.log(JSON.stringify(payload, null, 2));
  return payload;
}

export async function runStatusCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl?: FetchLike
): Promise<{ exitCode: number; summary?: Record<string, unknown> }> {
  const rawLimit = getArg(args, "--limit");
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 5;
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : 5;

  const sonarConfig = loadSonarConfigFromEnv(env);
  const githubConfig = loadGitHubConfigFromEnv(env);
  const poller = resolveSonarPollerConfig(env);

  const issueSource = new SonarIssueSourceAdapter({ config: sonarConfig, fetchImpl });
  const quality = new SonarQualityAdapter({ config: sonarConfig, fetchImpl });
  const scm = new GitHubScmAdapter({ config: githubConfig, fetchImpl });

  const [openIssues, debtMinutes, mainStatus] = await Promise.all([
    issueSource.listOpenIssues(Math.max(limit * 2, 10)),
    quality.projectDebtMinutes(),
    scm.mainStatus(),
  ]);
  const triaged = selectBatch(openIssues, new Set(), limit);

  const summary = {
    config: formatAdapterConfigSummary({ sonar: sonarConfig, github: githubConfig }),
    poller: {
      pollIntervalMs: poller.pollIntervalMs,
      timeoutMs: poller.timeoutMs,
      maxAttempts: poller.maxAttempts,
    },
    targetHealth: mainStatus,
    debtMinutes,
    sampleBatch: triaged.map((i) => ({
      key: i.key,
      rule: i.rule,
      type: i.type,
      severity: i.severity,
      file: i.file,
      effortMinutes: i.effortMinutes,
    })),
  };
  console.log(JSON.stringify(summary, null, 2));
  return { exitCode: 0, summary };
}

export function runReportCommand(
  args: readonly string[],
  repoRoot: string = process.cwd()
): { exitCode: number; reportPaths?: string[] } {
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const shiftDir = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const ledgerPath = join(shiftDir, "ledger.jsonl");
  if (!existsSync(ledgerPath)) {
    console.error(`Ledger not found at ${ledgerPath}`);
    return { exitCode: 2 };
  }
  const reportPaths = writeMorningReportFiles(shiftDir);
  console.log(JSON.stringify({ shiftId, shiftDir, reportPaths }, null, 2));
  return { exitCode: 0, reportPaths };
}

export function runKillSwitchCommand(
  args: readonly string[],
  repoRoot: string = process.cwd()
): { exitCode: number; stateDir: string } {
  const shiftId = getArg(args, "--shift-id") ?? "shift-live";
  const stateDir = resolve(repoRoot, getArg(args, "--state-dir") ?? join(".vegapunk", shiftId));
  const reason = getArg(args, "--reason") ?? "Operator invoked emergency kill-switch";
  const policy = loadPolicyFile(repoRoot);
  const york = YorkGovernor.open(stateDir, shiftId, policy);
  const snapshot = york.triggerKillSwitch(reason);
  console.log(JSON.stringify({ action: "kill-switch", stateDir, snapshot }, null, 2));
  return { exitCode: 0, stateDir };
}

export async function runCli(
  args: readonly string[],
  repoRoot: string = process.cwd()
): Promise<number> {
  loadLocalEnv(repoRoot);
  const cmd = args[0];

  if (cmd === "shift" && args.includes("--fake")) {
    await runFakeShiftCommand(args.slice(1), repoRoot);
    return 0;
  }

  if (cmd === "status") {
    return (await runStatusCommand(args.slice(1), process.env)).exitCode;
  }

  if (cmd === "report") {
    return runReportCommand(args.slice(1), repoRoot).exitCode;
  }

  if (cmd === "kill-switch") {
    return runKillSwitchCommand(args.slice(1), repoRoot).exitCode;
  }

  if (cmd === "watchdog") {
    const rest = args.slice(1);
    const cliEntry = join(repoRoot, "scripts", "vegapunk.ts");
    const result = await runWithWatchdog({
      args: ["--import", "tsx", cliEntry, ...rest],
      cwd: repoRoot,
    });
    return result.lastExitCode ?? 0;
  }

  if (cmd === "shift") {
    const baseRef =
      getArg(args.slice(1), "--base-ref") ??
      process.env.TARGET_DEFAULT_BRANCH ??
      "main";
    const targetRepo = process.env.TARGET_REPO_URL ?? "(unset TARGET_REPO_URL)";
    const targetSonar = process.env.TARGET_SONAR_KEY ?? "(unset TARGET_SONAR_KEY)";
    // Real shift requires WorktreePort, container TestRunnerPort, and mutating ScmPort (Day 2/3 gates).
    console.error(
      `Real shift target=${targetRepo} sonar=${targetSonar} baseRef=${baseRef}. Complete Day-2 mutating ScmPort/WorktreePort/TestRunnerPort adapters in @vegapunk/gates before starting real shift, or use 'shift --fake' / 'status'.`
    );
    return 2;
  }

  console.error(
    "Usage: pnpm vegapunk <shift --fake | status | report | kill-switch | watchdog> [options]"
  );
  return 2;
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  process.exitCode = await runCli(process.argv.slice(2), process.cwd());
}
