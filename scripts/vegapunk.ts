import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertNoFakes,
  parsePolicy,
  type PortBundle,
  type SonarIssue,
} from "@vegapunk/contract";
import {
  LilithAdversarialGate,
  TirionFixerAdapter,
  VegapunkDaemon,
  VegapunkOmegaMemory,
  YorkGovernor,
  explainDecisionWithShakaDetailed,
  generateSatelliteNotesWithOmega,
  runWithWatchdog,
  selectBatchWithReport,
  synthesizePythagorasFeedbackWithOmega,
} from "@vegapunk/core";
import {
  AdapterCommandError,
  ContainerTestRunnerAdapter,
  GitHubScmAdapter,
  GitWorktreeAdapter,
  ScopeOkGate,
  SonarIssueSourceAdapter,
  SonarQualityAdapter,
  execCommand,
  formatAdapterConfigSummary,
  loadGitHubConfigFromEnv,
  loadSonarConfigFromEnv,
  resolveSonarPollerConfig,
  type CommandExecutor,
  type FetchLike,
} from "@vegapunk/gates";
import { readLedger, scrubLedgerFile } from "@vegapunk/ledger";
import {
  buildReportSummary,
  generateMorningReport,
  loadSlackConfigFromEnv,
  publishMorningReportToSlack,
  sanitizeSlackMessage,
  verifyReportHonesty,
  type MorningReportOutput,
  type SlackDeliveryReceipt,
  type SlackFetchLike,
  type SlackReceiptStore,
  type SonarBeforeAfterEvidence,
  type SonarSnapshotMetrics,
} from "@vegapunk/report";
import { createShowcaseFakePorts } from "@vegapunk/testing";
import { notifyDigestForShift, type DigestSendOutcome } from "./digest-mailer.js";
import {
  renderMorningNewspaperSnapshot,
  type MorningNewspaperSnapshotResult,
} from "./newspaper-snapshot.js";

function resolveSonarSnapshotPaths(
  shiftDir: string,
  repoRoot: string,
  args: readonly string[]
): { beforePath?: string; afterPath?: string } {
  const beforeArg = getArg(args, "--before");
  const afterArg = getArg(args, "--after");
  const defaultBefore = join(shiftDir, "sonar-before.json");
  const defaultAfter = join(shiftDir, "sonar-after.json");
  const beforePath = beforeArg
    ? resolve(repoRoot, beforeArg)
    : existsSync(defaultBefore)
      ? defaultBefore
      : undefined;
  const afterPath = afterArg
    ? resolve(repoRoot, afterArg)
    : existsSync(defaultAfter)
      ? defaultAfter
      : undefined;
  return {
    ...(beforePath ? { beforePath } : {}),
    ...(afterPath ? { afterPath } : {}),
  };
}

async function maybeRenderNewspaperSnapshot(params: {
  enabled: boolean;
  shiftDir: string;
  repoRoot: string;
  report: MorningReportOutput;
  env: Readonly<Record<string, string | undefined>>;
  snapshotRenderer?: typeof renderMorningNewspaperSnapshot;
}): Promise<MorningNewspaperSnapshotResult | null> {
  if (!params.enabled) {
    return null;
  }
  const renderer = params.snapshotRenderer ?? renderMorningNewspaperSnapshot;
  if (!params.snapshotRenderer && (params.env.VITEST || process.env.VITEST)) {
    return null;
  }
  return renderer({
    shiftDir: params.shiftDir,
    repoRoot: params.repoRoot,
    report: params.report,
    sonarEvidence: params.report.sonarEvidence,
    env: params.env,
  }).catch(() => null);
}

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

function loadSnapshotJson(pathArg: string | undefined): SonarSnapshotMetrics | undefined {
  if (!pathArg || !existsSync(pathArg)) {
    return undefined;
  }
  return JSON.parse(readFileSync(pathArg, "utf8")) as SonarSnapshotMetrics;
}

function sha256Text(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export async function writeMorningReportFiles(
  shiftDir: string,
  options: {
    beforePath?: string;
    afterPath?: string;
    beforeSnapshot?: SonarSnapshotMetrics;
    afterSnapshot?: SonarSnapshotMetrics;
    withOmegaNotes?: boolean;
  } = {}
): Promise<{
  report: MorningReportOutput;
  reportPaths: string[];
  reportHashes: Record<string, string>;
  sanitizedSatellites: string[];
}> {
  const ledgerPath = join(shiftDir, "ledger.jsonl");
  const events = readLedger(ledgerPath);
  const before = options.beforeSnapshot ?? loadSnapshotJson(options.beforePath);
  const after = options.afterSnapshot ?? loadSnapshotJson(options.afterPath);
  const sonarEvidence: SonarBeforeAfterEvidence | undefined =
    before || after ? { ...(before ? { before } : {}), ...(after ? { after } : {}) } : undefined;

  let satelliteNotes: Awaited<ReturnType<typeof generateSatelliteNotesWithOmega>> | undefined;
  const omegaApiKey = resolvePrimaryNvidiaApiKey(process.env);
  if (options.withOmegaNotes && omegaApiKey) {
    const summary = buildReportSummary(events);
    satelliteNotes = await generateSatelliteNotesWithOmega(summary, {
      apiKey: omegaApiKey,
      model: process.env.OMEGA_MODEL?.replace(/^nvidia:/, ""),
    });
  }

  const report = generateMorningReport(events, {
    ...(sonarEvidence ? { sonarEvidence } : {}),
    ...(satelliteNotes ? { satelliteNotes } : {}),
  });
  const audit = verifyReportHonesty(report, events);
  if (!audit.verified) {
    throw new Error(`Morning report honesty audit failed: ${audit.mismatches.join("; ")}`);
  }

  const mdPath = join(shiftDir, "report.md");
  const htmlPath = join(shiftDir, "report.html");
  const discordPath = join(shiftDir, "discord.txt");
  const comicPath = join(shiftDir, "comic.svg");
  const digestHtmlPath = join(shiftDir, "digest.html");
  const digestTextPath = join(shiftDir, "digest.txt");
  const voiceScriptPath = join(shiftDir, "voice-script.json");
  writeFileSync(mdPath, report.markdown, "utf8");
  writeFileSync(htmlPath, report.html, "utf8");
  writeFileSync(discordPath, report.discordMessage, "utf8");
  const reportPaths = [mdPath, htmlPath, discordPath];
  const reportHashes: Record<string, string> = {
    markdownSha256: sha256Text(report.markdown),
    htmlSha256: sha256Text(report.html),
    discordSha256: sha256Text(report.discordMessage),
  };
  if (report.comicSvg) {
    writeFileSync(comicPath, report.comicSvg, "utf8");
    reportPaths.push(comicPath);
    reportHashes.comicSha256 = sha256Text(report.comicSvg);
  }
  if (report.digestHtml) {
    writeFileSync(digestHtmlPath, report.digestHtml, "utf8");
    reportPaths.push(digestHtmlPath);
    reportHashes.digestSha256 = sha256Text(report.digestHtml);
  }
  if (report.digestText) {
    writeFileSync(digestTextPath, report.digestText, "utf8");
    reportPaths.push(digestTextPath);
  }
  if (report.voiceScript) {
    const voiceJson = `${JSON.stringify(report.voiceScript, null, 2)}\n`;
    writeFileSync(voiceScriptPath, voiceJson, "utf8");
    reportPaths.push(voiceScriptPath);
    reportHashes.voiceScriptSha256 = sha256Text(voiceJson);
  }
  return {
    report,
    reportPaths,
    reportHashes,
    sanitizedSatellites: audit.sanitizedSatellites,
  };
}

export interface SlackNotificationOutcome {
  status: "disabled" | "sent" | "skipped_duplicate" | "failed";
  channel?: string;
  ts?: string;
  attempts?: number;
  fileUploaded?: boolean;
  fileId?: string;
  fileError?: string;
  error?: string;
}

export function createFileSlackReceiptStore(receiptPath: string): SlackReceiptStore {
  return {
    read: (shiftId) => {
      if (!existsSync(receiptPath)) {
        return null;
      }
      try {
        const parsed = JSON.parse(
          readFileSync(receiptPath, "utf8")
        ) as Partial<SlackDeliveryReceipt>;
        if (
          parsed.v === 1 &&
          parsed.shiftId === shiftId &&
          typeof parsed.ts === "string" &&
          parsed.ts.length > 0 &&
          typeof parsed.channel === "string"
        ) {
          return parsed as SlackDeliveryReceipt;
        }
        return null;
      } catch {
        return null;
      }
    },
    write: (receipt) => {
      const dir = dirname(receiptPath);
      mkdirSync(dir, { recursive: true });
      const tmpPath = join(dir, `.slack-delivery-${process.pid}-${Date.now()}.tmp`);
      writeFileSync(tmpPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
      renameSync(tmpPath, receiptPath);
    },
  };
}

/**
 * Safely publishes the generated Morning Report to Slack
 * without exposing secrets or throwing into the core shift lifecycle if Slack fails.
 */
export async function notifySlackForShift(params: {
  report: MorningReportOutput;
  shiftDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  reportUrl?: string;
  force?: boolean;
  fetchImpl?: SlackFetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetryDelayMs?: number;
  inlineNewspaperPng?: Buffer;
}): Promise<SlackNotificationOutcome> {
  const env = params.env ?? process.env;
  try {
    const config = loadSlackConfigFromEnv(env);
    if (!config.enabled) {
      return { status: "disabled" };
    }
    const res = await publishMorningReportToSlack(params.report, {
      config,
      reportUrl: params.reportUrl ?? env.SLACK_REPORT_URL,
      receiptStore: createFileSlackReceiptStore(
        join(params.shiftDir, "slack-delivery.json")
      ),
      force: params.force,
      fetchImpl: params.fetchImpl,
      sleep: params.sleep,
      maxRetryDelayMs: params.maxRetryDelayMs,
      inlineNewspaperPng: params.inlineNewspaperPng,
    });
    console.error(
      `[vegapunk slack] ${res.status} shift=${res.shiftId} channel=${res.channel} ts=${res.ts} attempts=${res.attempts}${res.fileUploaded !== undefined ? ` fileUploaded=${res.fileUploaded}` : ""}`
    );
    return {
      status: res.status,
      channel: res.channel,
      ts: res.ts,
      attempts: res.attempts,
      ...(res.fileUploaded !== undefined ? { fileUploaded: res.fileUploaded } : {}),
      ...(res.fileId ? { fileId: res.fileId } : {}),
      ...(res.fileError ? { fileError: res.fileError } : {}),
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const safeError = sanitizeSlackMessage(raw, [env.SLACK_BOT_TOKEN]);
    console.error(`[vegapunk slack] failed shift=${params.report.summary.shiftId}: ${safeError}`);
    return { status: "failed", error: safeError };
  }
}

function buildDefaultShiftId(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `live-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function resolveTirionCommand(env: Readonly<Record<string, string | undefined>>): string {
  if (env.TIRION_BIN?.trim()) {
    return env.TIRION_BIN.trim();
  }
  const userLocal = join(homedir(), ".local", "bin", "tirion");
  if (existsSync(userLocal)) {
    return userLocal;
  }
  return "tirion";
}

export interface NamedNvidiaKey {
  label: string;
  apiKey: string;
}

/**
 * Resolves all configured NVIDIA API keys in priority order:
 * numbered `NVIDIA_API_KEY_1`, `NVIDIA_API_KEY_2`, ... (e.g. `1..4`) ascending, then bare `NVIDIA_API_KEY`.
 */
export function resolveNvidiaApiKeys(
  env: Readonly<Record<string, string | undefined>>
): NamedNvidiaKey[] {
  const numbered: Array<{ index: number; label: string; raw: string | undefined }> = [];
  for (const [envName, raw] of Object.entries(env)) {
    const match = /^NVIDIA_API_KEY_(\d+)$/.exec(envName);
    if (!match?.[1]) {
      continue;
    }
    const index = Number.parseInt(match[1], 10);
    if (Number.isFinite(index) && index > 0) {
      numbered.push({ index, label: `key-${index}`, raw });
    }
  }
  numbered.sort((a, b) => a.index - b.index);
  const candidates: Array<[string, string | undefined]> = [
    ...numbered.map((item): [string, string | undefined] => [item.label, item.raw]),
    ["default", env.NVIDIA_API_KEY],
  ];
  const seen = new Set<string>();
  const out: NamedNvidiaKey[] = [];
  for (const [label, raw] of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push({ label, apiKey: trimmed });
  }
  return out;
}

/** Returns the highest-priority NVIDIA API key for Omega & report LLM calls. */
export function resolvePrimaryNvidiaApiKey(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  return resolveNvidiaApiKeys(env)[0]?.apiKey;
}

function collectExtraSecrets(
  env: Readonly<Record<string, string | undefined>>
): string[] {
  return [
    env.SONAR_TOKEN,
    env.TARGET_GITHUB_TOKEN,
    env.GITHUB_TOKEN,
    ...resolveNvidiaApiKeys(env).map((entry) => entry.apiKey),
    env.OLLAMA_API_KEY,
    env.TIRION_VORTEX_TOKEN,
    env.SLACK_BOT_TOKEN,
  ].filter((v): v is string => typeof v === "string" && v.length >= 6);
}

export type TirionProviderChoice = "ollama" | "nvidia";

export interface TirionProviderPreset {
  provider: TirionProviderChoice;
  profile: string;
  model: string;
  ollamaHost: string;
}

export const DEFAULT_OLLAMA_MODEL = "qwen3.5:9b";
export const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
export const DEFAULT_NVIDIA_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
export const DEFAULT_NVIDIA_PROFILE = "openai_compatible";

/** Maps a logical provider choice (`ollama` or `nvidia`) to Tirion env settings. */
export function resolveProviderPreset(
  provider: TirionProviderChoice,
  modelOverride?: string,
  options: { ollamaHost?: string; nvidiaProfile?: string } = {}
): TirionProviderPreset {
  const cleanModel = modelOverride?.trim();
  const ollamaHost = options.ollamaHost?.trim() || DEFAULT_OLLAMA_HOST;
  if (provider === "ollama") {
    return {
      provider: "ollama",
      profile: "ollama",
      model: cleanModel || DEFAULT_OLLAMA_MODEL,
      ollamaHost,
    };
  }
  return {
    provider: "nvidia",
    profile: options.nvidiaProfile?.trim() || DEFAULT_NVIDIA_PROFILE,
    model: cleanModel || DEFAULT_NVIDIA_MODEL,
    ollamaHost,
  };
}

/** Updates or appends key=value pairs in a `.env` file string while preserving all other lines and secrets. */
export function upsertEnvKeys(
  rawEnv: string,
  updates: Readonly<Record<string, string>>
): string {
  const eol = rawEnv.includes("\r\n") ? "\r\n" : "\n";
  const lines = rawEnv.length > 0 ? rawEnv.split(/\r?\n/) : [];
  const seen = new Set<string>();
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return line;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      return line;
    }
    const key = line.slice(0, eq).trim();
    if (!Object.prototype.hasOwnProperty.call(updates, key)) {
      return line;
    }
    seen.add(key);
    return `${key}=${updates[key]}`;
  });
  for (const [key, val] of Object.entries(updates)) {
    if (!seen.has(key)) {
      while (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") {
        nextLines.pop();
      }
      nextLines.push(`${key}=${val}`);
    }
  }
  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") {
    nextLines.pop();
  }
  return `${nextLines.join(eol)}${eol}`;
}

/** Applies `--provider` / `--model` shift flags without modifying `.env`. */
export function applyShiftProviderOverrides(
  args: readonly string[],
  baseEnv: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  const rawProvider = getArg(args, "--provider")?.trim().toLowerCase();
  const rawModel = getArg(args, "--model")?.trim();
  const out: Record<string, string | undefined> = { ...baseEnv };
  if (rawProvider) {
    if (rawProvider !== "ollama" && rawProvider !== "nvidia") {
      throw new Error(`Invalid --provider '${rawProvider}'. Expected 'ollama' or 'nvidia'.`);
    }
    const preset = resolveProviderPreset(rawProvider, rawModel, {
      ollamaHost: baseEnv.OLLAMA_HOST,
      nvidiaProfile:
        baseEnv.TIRION_PROVIDER_PROFILE && baseEnv.TIRION_PROVIDER_PROFILE !== "ollama"
          ? baseEnv.TIRION_PROVIDER_PROFILE
          : DEFAULT_NVIDIA_PROFILE,
    });
    out.TIRION_PROVIDER_PROFILE = preset.profile;
    out.TIRION_MODEL = preset.model;
    out.OLLAMA_HOST = preset.ollamaHost;
    return out;
  }
  if (rawModel) {
    out.TIRION_MODEL = rawModel;
  }
  return out;
}

/** Resolves the automatic Tirion fallback provider target (defaults to local Ollama when running NVIDIA). */
export function resolveShiftFallbackTarget(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): { providerProfile: string; model: string } | undefined {
  if (args.includes("--no-fallback")) {
    return undefined;
  }
  const rawFallback = env.TIRION_FALLBACK_PROVIDER?.trim().toLowerCase();
  if (rawFallback === "none" || rawFallback === "off" || rawFallback === "false") {
    return undefined;
  }
  const activeProfile = env.TIRION_PROVIDER_PROFILE?.trim() || DEFAULT_NVIDIA_PROFILE;
  const activeIsOllama = activeProfile === "ollama";
  if (!activeIsOllama && (!rawFallback || rawFallback === "ollama")) {
    return {
      providerProfile: "ollama",
      model: env.TIRION_FALLBACK_MODEL?.trim() || DEFAULT_OLLAMA_MODEL,
    };
  }
  if (activeIsOllama && rawFallback === "nvidia") {
    return {
      providerProfile: DEFAULT_NVIDIA_PROFILE,
      model: env.TIRION_FALLBACK_MODEL?.trim() || DEFAULT_NVIDIA_MODEL,
    };
  }
  return undefined;
}

export interface ShiftTargetChainResult {
  primary: {
    providerProfile: string;
    model?: string;
    label: string;
    configSet?: string;
    modelEnv: Record<string, string>;
  };
  fallbackChain: Array<{
    providerProfile: string;
    model?: string;
    label: string;
    configSet?: string;
    modelEnv: Record<string, string>;
  }>;
}

/** Detects Tirion `vegapunk_env` config set when present in local Tirion settings (or `TIRION_CONFIG_SET`). */
export function resolveTirionConfigSet(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  if (env.TIRION_CONFIG_SET !== undefined) {
    return env.TIRION_CONFIG_SET.trim() || undefined;
  }
  const candidates = [
    ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "Tirion", "config", "user-settings.toml")] : []),
    ...(env.XDG_CONFIG_HOME ? [join(env.XDG_CONFIG_HOME, "tirion", "user-settings.toml")] : []),
    join(homedir(), ".config", "tirion", "user-settings.toml"),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const content = readFileSync(candidate, "utf8");
      if (/\[config_sets\.vegapunk_env(?:\]|\.)/.test(content)) {
        return "vegapunk_env";
      }
    } catch {
      // Ignore unreadable user settings and fall back to default Tirion config.
    }
  }
  return undefined;
}

/**
 * Builds the ordered Tirion target failover chain:
 * When running NVIDIA primary: key-1 -> key-2 -> ... -> key-N -> Ollama (strictly last).
 * When running Ollama primary: Ollama (-> NVIDIA keys only if explicitly requested).
 */
export function resolveShiftTargetChain(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  configSet?: string
): ShiftTargetChainResult {
  const sharedEnv: Record<string, string> = {
    ...(env.OLLAMA_API_KEY ? { OLLAMA_API_KEY: env.OLLAMA_API_KEY } : {}),
    ...(env.OLLAMA_HOST ? { OLLAMA_HOST: env.OLLAMA_HOST } : {}),
    ...(env.LOCALAPPDATA ? { LOCALAPPDATA: env.LOCALAPPDATA } : {}),
    ...(env.TIRION_BUILD_PROVIDER_PROFILE
      ? { TIRION_BUILD_PROVIDER_PROFILE: env.TIRION_BUILD_PROVIDER_PROFILE }
      : {}),
  };

  const activeProfile = env.TIRION_PROVIDER_PROFILE?.trim() || DEFAULT_NVIDIA_PROFILE;
  const activeIsOllama = activeProfile === "ollama";
  const nvidiaKeys = resolveNvidiaApiKeys(env);
  const nvidiaModel = activeIsOllama
    ? env.TIRION_FALLBACK_MODEL?.trim() || DEFAULT_NVIDIA_MODEL
    : env.TIRION_MODEL?.trim() || DEFAULT_NVIDIA_MODEL;
  const fallbackTarget = resolveShiftFallbackTarget(args, env);

  const buildNvidiaTargets = (): ShiftTargetChainResult["fallbackChain"] =>
    nvidiaKeys.length > 0
      ? nvidiaKeys.map((entry) => ({
          providerProfile: activeIsOllama ? DEFAULT_NVIDIA_PROFILE : activeProfile,
          model: nvidiaModel,
          label: `nvidia-${entry.label}`,
          ...(configSet ? { configSet } : {}),
          modelEnv: { ...sharedEnv, NVIDIA_API_KEY: entry.apiKey },
        }))
      : [
          {
            providerProfile: activeIsOllama ? DEFAULT_NVIDIA_PROFILE : activeProfile,
            model: nvidiaModel,
            label: "nvidia-default",
            ...(configSet ? { configSet } : {}),
            modelEnv: { ...sharedEnv },
          },
        ];

  if (activeIsOllama) {
    const primary = {
      providerProfile: "ollama",
      model: env.TIRION_MODEL?.trim() || DEFAULT_OLLAMA_MODEL,
      label: "ollama",
      ...(configSet ? { configSet } : {}),
      modelEnv: { ...sharedEnv },
    };
    const fallbackChain = fallbackTarget?.providerProfile === DEFAULT_NVIDIA_PROFILE
      ? buildNvidiaTargets()
      : [];
    return { primary, fallbackChain };
  }

  const nvidiaTargets = buildNvidiaTargets();
  const [primary, ...extraNvidiaTargets] = nvidiaTargets;
  const fallbackChain = [...extraNvidiaTargets];
  if (fallbackTarget) {
    fallbackChain.push({
      providerProfile: fallbackTarget.providerProfile,
      model: fallbackTarget.model,
      label: fallbackTarget.providerProfile === "ollama" ? "ollama" : "fallback",
      ...(configSet ? { configSet } : {}),
      modelEnv: { ...sharedEnv },
    });
  }
  return { primary, fallbackChain };
}

export interface ActiveProviderRuntimePayload {
  provider: TirionProviderChoice;
  profile: string;
  model: string;
  ollamaHost: string;
  switchedByFallback: boolean;
  activeKeyLabel?: string;
  reason?: string;
  updatedAt: string;
}

export function activeProviderFilePath(repoRoot: string): string {
  return join(repoRoot, ".vegapunk", "active-provider.json");
}

/** Records runtime provider failover so the Egghead City UI header updates automatically. */
export function writeActiveProviderRuntimeState(
  repoRoot: string,
  payload: Omit<ActiveProviderRuntimePayload, "updatedAt">
): string {
  const targetPath = activeProviderFilePath(repoRoot);
  mkdirSync(dirname(targetPath), { recursive: true });
  const body: ActiveProviderRuntimePayload = {
    ...payload,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(targetPath, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  return targetPath;
}

/** Clears runtime failover override when starting a fresh shift or manually switching provider. */
export function clearActiveProviderRuntimeState(repoRoot: string): void {
  const targetPath = activeProviderFilePath(repoRoot);
  if (existsSync(targetPath)) {
    rmSync(targetPath, { force: true });
  }
}

/** Switches or inspects the active Tirion model provider (`ollama` vs `nvidia`) in `.env`. */
export function runProviderCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = process.env
): {
  exitCode: number;
  provider: TirionProviderChoice;
  profile: string;
  model: string;
  ollamaHost: string;
} {
  const sub = args[0]?.trim().toLowerCase();
  const envPath = join(repoRoot, ".env");
  const fileEnv: Record<string, string | undefined> = {};
  if (existsSync(envPath)) {
    loadLocalEnv(repoRoot, fileEnv);
  }
  const diskEnv: Record<string, string | undefined> = { ...env, ...fileEnv };
  const currentProfile = diskEnv.TIRION_PROVIDER_PROFILE ?? DEFAULT_NVIDIA_PROFILE;
  const currentProvider: TirionProviderChoice = currentProfile === "ollama" ? "ollama" : "nvidia";
  const currentModel =
    diskEnv.TIRION_MODEL ??
    (currentProvider === "ollama" ? DEFAULT_OLLAMA_MODEL : DEFAULT_NVIDIA_MODEL);
  const currentHost = diskEnv.OLLAMA_HOST ?? DEFAULT_OLLAMA_HOST;
  const fallbackTarget = resolveShiftFallbackTarget([], diskEnv);

  if (!sub || sub === "status") {
    const status = {
      action: "provider",
      provider: currentProvider,
      profile: currentProfile,
      model: currentModel,
      ollamaHost: currentHost,
      ...(fallbackTarget
        ? {
            fallbackProvider: fallbackTarget.providerProfile === "ollama" ? "ollama" : "nvidia",
            fallbackModel: fallbackTarget.model,
          }
        : {}),
      nvidiaApiKeyConfigured: resolveNvidiaApiKeys(diskEnv).length > 0,
      ollamaApiKeyConfigured: Boolean(diskEnv.OLLAMA_API_KEY?.trim()),
    };
    console.log(JSON.stringify(status, null, 2));
    return {
      exitCode: 0,
      provider: currentProvider,
      profile: currentProfile,
      model: currentModel,
      ollamaHost: currentHost,
    };
  }

  if (sub !== "ollama" && sub !== "nvidia") {
    console.error("Usage: pnpm vegapunk provider [status | ollama | nvidia] [--model <model>] [--profile <profile>]");
    return {
      exitCode: 2,
      provider: currentProvider,
      profile: currentProfile,
      model: currentModel,
      ollamaHost: currentHost,
    };
  }

  const preset = resolveProviderPreset(sub, getArg(args, "--model"), {
    ollamaHost: getArg(args, "--host") ?? diskEnv.OLLAMA_HOST,
    nvidiaProfile:
      getArg(args, "--profile") ??
      (currentProfile !== "ollama" ? currentProfile : DEFAULT_NVIDIA_PROFILE),
  });

  const baseRaw = existsSync(envPath)
    ? readFileSync(envPath, "utf8")
    : existsSync(join(repoRoot, ".env.example"))
      ? readFileSync(join(repoRoot, ".env.example"), "utf8")
      : "";
  const nextRaw = upsertEnvKeys(baseRaw, {
    TIRION_PROVIDER_PROFILE: preset.profile,
    TIRION_MODEL: preset.model,
    ...(preset.provider === "ollama" ? { OLLAMA_HOST: preset.ollamaHost } : {}),
  });
  writeFileSync(envPath, nextRaw, "utf8");
  clearActiveProviderRuntimeState(repoRoot);

  const result = {
    action: "provider",
    switched: true,
    provider: preset.provider,
    profile: preset.profile,
    model: preset.model,
    ollamaHost: preset.ollamaHost,
    envPath,
  };
  console.log(JSON.stringify(result, null, 2));
  return {
    exitCode: 0,
    provider: preset.provider,
    profile: preset.profile,
    model: preset.model,
    ollamaHost: preset.ollamaHost,
  };
}

async function runCheckedGit(
  execImpl: CommandExecutor,
  args: readonly string[],
  commandLabel: string
): Promise<void> {
  const res = await execImpl({
    command: "git",
    args,
    env: { GIT_TERMINAL_PROMPT: "0" },
    timeoutMs: 120_000,
  });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new AdapterCommandError({
      adapter: "TargetRepoBootstrap",
      command: commandLabel,
      exitCode: res.exitCode,
      stderr: res.stderr || res.stdout,
      timedOut: res.timedOut,
    });
  }
}

/** Clones or fast-forwards the clean target fork base branch into `repoDir`. */
export async function ensureTargetRepoClone(params: {
  repoUrl: string;
  repoDir: string;
  baseRef: string;
  execImpl?: CommandExecutor;
}): Promise<void> {
  const execImpl = params.execImpl ?? execCommand;
  if (!existsSync(join(params.repoDir, ".git"))) {
    mkdirSync(resolve(params.repoDir, ".."), { recursive: true });
    await runCheckedGit(
      execImpl,
      ["clone", "--branch", params.baseRef, params.repoUrl, params.repoDir],
      `git clone --branch ${params.baseRef}`
    );
    return;
  }

  await runCheckedGit(
    execImpl,
    ["-C", params.repoDir, "fetch", "origin", params.baseRef],
    `git fetch origin ${params.baseRef}`
  );
  await runCheckedGit(
    execImpl,
    ["-C", params.repoDir, "checkout", "-B", params.baseRef, `origin/${params.baseRef}`],
    `git checkout -B ${params.baseRef}`
  );
  await runCheckedGit(
    execImpl,
    ["-C", params.repoDir, "reset", "--hard", `origin/${params.baseRef}`],
    `git reset --hard origin/${params.baseRef}`
  );
}

export async function runFakeShiftCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  overrides: {
    env?: Readonly<Record<string, string | undefined>>;
    slackFetch?: SlackFetchLike;
    reportUrl?: string;
  } = {}
): Promise<Record<string, unknown>> {
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const outBase = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const stateDir = resolve(repoRoot, getArg(args, "--state-dir") ?? join(".vegapunk", shiftId));
  const rawStepDelay = getArg(args, "--step-delay-ms");
  const parsedStepDelay = rawStepDelay ? Number.parseInt(rawStepDelay, 10) : 0;
  const stepDelayMs = Number.isFinite(parsedStepDelay) && parsedStepDelay > 0 ? parsedStepDelay : 0;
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

  if (stepDelayMs > 0) {
    const baseClock = ports.clock;
    ports.clock = {
      now: () => baseClock.now(),
      sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    };
    console.error(
      `[vegapunk --fake] Daemon PID ${process.pid} started (stepDelayMs=${stepDelayMs}). Run 'kill -9 ${process.pid}' in another terminal to trigger real BLACKOUT & resume.`
    );
  }

  let generatedReports: string[] = [];
  let slackDelivery: SlackNotificationOutcome | undefined;
  const shouldNotifySlack =
    !args.includes("--no-slack") &&
    (args.includes("--slack") || Boolean(overrides.slackFetch));
  const reportUrl = getArg(args, "--report-url") ?? overrides.reportUrl;

  const daemon = new VegapunkDaemon({
    shiftId,
    shiftDir: outBase,
    stateDir,
    policy: { ...policy, concurrency: 1 },
    ports,
    synthetic: true,
    extraGates: [new LilithAdversarialGate()],
    gatePollIntervalMs: 10,
    heartbeatIntervalMs: stepDelayMs > 0 ? 2_000 : 0,
    stepDelayMs,
    patrolTicks: 1,
    shakaExplainer: ({ issue, gateResults, decision }) =>
      explainDecisionWithShakaDetailed({ issue, gateResults, decision }),
    onShiftEnd: async (summary) => {
      const rep = await writeMorningReportFiles(summary.shiftDir);
      generatedReports = rep.reportPaths;
      if (shouldNotifySlack) {
        slackDelivery = await notifySlackForShift({
          report: rep.report,
          shiftDir: summary.shiftDir,
          env: overrides.env ?? process.env,
          reportUrl,
          force: args.includes("--force-slack"),
          fetchImpl: overrides.slackFetch,
        });
      }
      return rep;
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
    ...(slackDelivery ? { slackDelivery } : {}),
  };
  console.log(JSON.stringify(payload, null, 2));
  return payload;
}

export interface RealShiftOverrides {
  env?: Readonly<Record<string, string | undefined>>;
  ports?: PortBundle;
  skipRepoBootstrap?: boolean;
  slackFetch?: SlackFetchLike;
  reportUrl?: string;
  sonarSnapshotter?: {
    getProjectSnapshot: () => Promise<SonarSnapshotMetrics>;
  };
}

/**
 * Runs a real live Vegapunk shift against the target fork using `@vegapunk/gates` adapters,
 * headless Tirion, no-network Docker tests, automatic Sonar before/after snapshots, and
 * automatic ledger scrubbing at shift end.
 */
export async function runRealShiftCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  overrides: RealShiftOverrides = {}
): Promise<Record<string, unknown>> {
  if (args.some((a) => a === "--step-delay-ms" || a.startsWith("--step-delay-ms="))) {
    throw new Error(
      "--step-delay-ms is refused in real mode (only allowed with --fake)."
    );
  }
  const env = applyShiftProviderOverrides(args, overrides.env ?? process.env);
  const basePolicy = loadPolicyFile(repoRoot);
  const shiftId = getArg(args, "--shift-id") ?? buildDefaultShiftId();
  const outBase = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const stateDir = resolve(repoRoot, getArg(args, "--state-dir") ?? join(".vegapunk", shiftId));
  const repoDir = resolve(
    repoRoot,
    getArg(args, "--repo-dir") ?? join(".vegapunk", "target-repo")
  );
  const worktreesDir = resolve(repoRoot, join(".vegapunk", "wt", shiftId));

  const maxIssuesArg = getArg(args, "--max-issues");
  const concurrencyArg = getArg(args, "--concurrency");
  const patrolTicksArg = getArg(args, "--patrol-ticks");
  const shiftHoursArg = getArg(args, "--shift-hours");
  const issueKeyFilter = getArg(args, "--issue")?.trim();
  const parsedShiftHours = shiftHoursArg ? Number.parseFloat(shiftHoursArg) : Number.NaN;
  const policy = {
    ...basePolicy,
    ...(Number.isFinite(parsedShiftHours) && parsedShiftHours > 0
      ? { shiftHours: parsedShiftHours }
      : {}),
    ...(maxIssuesArg ? { maxIssues: Math.max(1, Number.parseInt(maxIssuesArg, 10) || 1) } : {}),
    ...(concurrencyArg
      ? { concurrency: Math.max(1, Number.parseInt(concurrencyArg, 10) || 1) }
      : {}),
    ...(args.includes("--no-auto-merge") ? { autoMerge: false } : {}),
  };

  let patrolTicks = 1;
  if (args.includes("--patrol")) {
    patrolTicks = Number.POSITIVE_INFINITY;
  } else if (patrolTicksArg !== undefined) {
    const parsed = Number.parseInt(patrolTicksArg, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      patrolTicks = parsed;
    }
  }

  const sonarConfig = loadSonarConfigFromEnv(env);
  const githubConfig = loadGitHubConfigFromEnv(env);
  const pollerConfig = resolveSonarPollerConfig(env);
  const baseRef = getArg(args, "--base-ref") ?? githubConfig.defaultBranch;
  const targetRepoUrl = env.TARGET_REPO_URL ?? `https://github.com/${githubConfig.owner}/${githubConfig.repo}`;

  if (!overrides.skipRepoBootstrap) {
    await ensureTargetRepoClone({ repoUrl: targetRepoUrl, repoDir, baseRef });
  }

  mkdirSync(outBase, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  console.error(
    `[vegapunk] Daemon PID ${process.pid} started (real mode, shiftId=${shiftId}). Kill with 'kill -9 ${process.pid}' for pull-the-plug recovery.`
  );

  const rawIssueSource =
    overrides.ports?.issueSource ?? new SonarIssueSourceAdapter({ config: sonarConfig });
  const issueSource = issueKeyFilter
    ? {
        async listOpenIssues(limit: number): Promise<SonarIssue[]> {
          const single = await rawIssueSource.getIssue(issueKeyFilter);
          if (single) {
            return [single];
          }
          const batch = await rawIssueSource.listOpenIssues(limit);
          return batch.filter((i) => i.key === issueKeyFilter);
        },
        getIssue: (key: string) => rawIssueSource.getIssue(key),
      }
    : rawIssueSource;

  const qualityAdapter = new SonarQualityAdapter({ config: sonarConfig });
  if (overrides.ports) {
    assertNoFakes(overrides.ports);
  }

  let tirionAdapter: TirionFixerAdapter | undefined;
  if (!overrides.ports) {
    clearActiveProviderRuntimeState(repoRoot);
  }
  const ports: PortBundle = overrides.ports
    ? overrides.ports
    : (() => {
        const configSet = resolveTirionConfigSet(env);
        const targetChain = resolveShiftTargetChain(args, env, configSet);
        const ollamaHost = env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST;
        tirionAdapter = new TirionFixerAdapter({
          stateDir,
          command: resolveTirionCommand(env),
          timeoutMs: policy.budget.tirionTimeoutMs,
          providerProfile: targetChain.primary.providerProfile,
          model: targetChain.primary.model,
          label: targetChain.primary.label,
          configSet: targetChain.primary.configSet,
          modelEnv: targetChain.primary.modelEnv,
          fallbackChain: targetChain.fallbackChain,
          onFallback: (event) => {
            const toIsOllama = event.toProvider === "ollama";
            const nextProvider: TirionProviderChoice = toIsOllama ? "ollama" : "nvidia";
            const nextProfile =
              event.toProvider || (toIsOllama ? "ollama" : DEFAULT_NVIDIA_PROFILE);
            const nextModel =
              event.toModel || (toIsOllama ? DEFAULT_OLLAMA_MODEL : DEFAULT_NVIDIA_MODEL);
            writeActiveProviderRuntimeState(repoRoot, {
              provider: nextProvider,
              profile: nextProfile,
              model: nextModel,
              ollamaHost,
              switchedByFallback: true,
              ...(event.toLabel ? { activeKeyLabel: event.toLabel } : {}),
              reason: event.reason.slice(0, 240),
            });
          },
        });
        return {
          issueSource,
          quality: qualityAdapter,
          scm: new GitHubScmAdapter({
            config: githubConfig,
            remoteUrl: targetRepoUrl,
            shiftId,
          }),
          worktree: new GitWorktreeAdapter({
            repoDir,
            worktreesDir,
          }),
          testRunner: new ContainerTestRunnerAdapter({
            testCommand: env.TARGET_TEST_CMD ?? "npm test",
            timeoutMs: pollerConfig.timeoutMs,
          }),
          fixer: tirionAdapter,
          clock: {
            now: () => new Date(),
            sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
          },
        };
      })();

  if (issueKeyFilter && overrides.ports) {
    ports.issueSource = issueSource;
  }

  assertNoFakes(ports);

    try {
      const snapshotter = overrides.sonarSnapshotter ?? qualityAdapter;
      const beforeSnapshot = await snapshotter.getProjectSnapshot();
      writeFileSync(
        join(outBase, "sonar-before.json"),
        `${JSON.stringify(beforeSnapshot, null, 2)}\n`,
        "utf8"
      );

      let generatedReports: string[] = [];
      let scrubbedPath: string | undefined;
      let afterSnapshot: SonarSnapshotMetrics | undefined;
      let slackDelivery: SlackNotificationOutcome | undefined;
      const reportUrl = getArg(args, "--report-url") ?? overrides.reportUrl;

      const primaryNvidiaKey = resolvePrimaryNvidiaApiKey(env);
      const memory = VegapunkOmegaMemory.forStateDir(stateDir, {
        conflictThreshold: policy.negativeMemoryThreshold,
        decayDays: policy.negativeMemoryDecayDays,
      });
      const daemon = new VegapunkDaemon({
        shiftId,
        shiftDir: outBase,
        stateDir,
        baseRef,
        policy,
        ports,
        synthetic: false,
        projectKey: sonarConfig.projectKey,
        fixerModelId: env.TIRION_MODEL,
        memory,
        localScopeGate: new ScopeOkGate(),
        extraGates: [
          new LilithAdversarialGate({
            apiKey: primaryNvidiaKey,
            model: env.OMEGA_MODEL?.replace(/^nvidia:/, ""),
          }),
        ],
        gatePollIntervalMs: pollerConfig.pollIntervalMs,
        gatePollMaxAttempts: pollerConfig.maxAttempts,
        heartbeatIntervalMs: 5_000,
        patrolTicks,
        onBootSweep: async () => {
          if (tirionAdapter) {
            await tirionAdapter.sweepStaleSessions();
          }
        },
        pythagorasFeedbackSynthesizer: primaryNvidiaKey
          ? ({ issue, failureSummary }) =>
              synthesizePythagorasFeedbackWithOmega({
                issue,
                failureSummary,
                apiKey: primaryNvidiaKey,
                model: env.OMEGA_MODEL?.replace(/^nvidia:/, ""),
              })
          : undefined,
        shakaExplainer: ({ issue, gateResults, decision }) =>
          explainDecisionWithShakaDetailed({
            issue,
            gateResults,
            decision,
            apiKey: primaryNvidiaKey,
            model: env.OMEGA_MODEL?.replace(/^nvidia:/, ""),
          }),
        onShiftEnd: async (summary) => {
          const hasMerged = summary.outcomes.some((o) => o.finalState === "MERGED");
          const maxSnapshotPolls = !overrides.sonarSnapshotter && hasMerged ? 12 : 1;
          for (let poll = 0; poll < maxSnapshotPolls; poll += 1) {
            if (poll > 0) {
              await new Promise((r) => setTimeout(r, 5_000));
            }
            afterSnapshot = await snapshotter.getProjectSnapshot().catch(() => undefined);
            if (
              afterSnapshot &&
              (afterSnapshot.totalIssues < beforeSnapshot.totalIssues ||
                afterSnapshot.debtMinutes < beforeSnapshot.debtMinutes)
            ) {
              break;
            }
          }
          if (afterSnapshot) {
            writeFileSync(
              join(summary.shiftDir, "sonar-after.json"),
              `${JSON.stringify(afterSnapshot, null, 2)}\n`,
              "utf8"
            );
          }
          const rep = await writeMorningReportFiles(summary.shiftDir, {
            beforeSnapshot,
            afterSnapshot,
            withOmegaNotes: args.includes("--llm-report") || Boolean(primaryNvidiaKey),
          });
          generatedReports = rep.reportPaths;
          scrubbedPath = join(summary.shiftDir, "ledger.scrubbed.jsonl");
          scrubLedgerFile(join(summary.shiftDir, "ledger.jsonl"), scrubbedPath, {
            extraLocalPaths: [repoRoot, repoDir, worktreesDir],
            extraSecrets: collectExtraSecrets(env),
          });
          const wantsSlack = !args.includes("--no-slack");
          const wantsDigest = !args.includes("--no-digest-send");
          const snapshot = await maybeRenderNewspaperSnapshot({
            enabled:
              (wantsSlack || wantsDigest) &&
              !args.includes("--no-digest-image") &&
              !args.includes("--no-slack-image"),
            shiftDir: summary.shiftDir,
            repoRoot,
            report: rep.report,
            env,
          });
          if (snapshot) {
            generatedReports.push(snapshot.htmlPath, snapshot.pngPath);
          }
          if (wantsSlack) {
            slackDelivery = await notifySlackForShift({
              report: rep.report,
              shiftDir: summary.shiftDir,
              env,
              reportUrl,
              force: args.includes("--force-slack"),
              fetchImpl: overrides.slackFetch,
              inlineNewspaperPng: snapshot?.pngBuffer,
            });
          }
          if (wantsDigest) {
            await notifyDigestForShift({
              report: rep.report,
              shiftDir: summary.shiftDir,
              env,
              force: args.includes("--force-digest"),
              inlineNewspaperPng: snapshot?.pngBuffer,
            });
          }
          return {
            reportPaths: [...generatedReports, scrubbedPath],
            reportHashes: rep.reportHashes,
            sanitizedSatellites: rep.sanitizedSatellites,
          };
        },
      });

      const summary = await daemon.run();
      const payload = {
        mode: "real",
        config: formatAdapterConfigSummary({ sonar: sonarConfig, github: githubConfig }),
        shiftId: summary.shiftId,
        shiftDir: summary.shiftDir,
        baseRef,
        resumed: summary.resumed,
        crashDetected: summary.crashDetected,
        issuesProcessed: summary.outcomes.length,
        outcomes: summary.outcomes,
        rolledBackPrNumbers: summary.rolledBackPrNumbers,
        usdSpent: summary.budget.usdSpent,
        sonarBefore: beforeSnapshot,
        sonarAfter: afterSnapshot,
        reportPaths: generatedReports,
        scrubbedLedgerPath: scrubbedPath,
        ...(slackDelivery ? { slackDelivery } : {}),
      };
      console.log(JSON.stringify(payload, null, 2));
      return payload;
    } finally {
      tirionAdapter?.dispose();
    }
}

export async function runStatusCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl?: FetchLike,
  repoRoot: string = process.cwd()
): Promise<{ exitCode: number; summary?: Record<string, unknown> }> {
  const rawLimit = getArg(args, "--limit");
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 5;
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : 5;

  const sonarConfig = loadSonarConfigFromEnv(env);
  const githubConfig = loadGitHubConfigFromEnv(env);
  const poller = resolveSonarPollerConfig(env);
  const policy = existsSync(join(repoRoot, "policy", "policy.json"))
    ? loadPolicyFile(repoRoot)
    : undefined;
  const memory = VegapunkOmegaMemory.forStateDir(join(repoRoot, ".vegapunk", "status"), {
    conflictThreshold: policy?.negativeMemoryThreshold,
    decayDays: policy?.negativeMemoryDecayDays,
  });

  const issueSource = new SonarIssueSourceAdapter({ config: sonarConfig, fetchImpl });
  const quality = new SonarQualityAdapter({ config: sonarConfig, fetchImpl });
  const scm = new GitHubScmAdapter({ config: githubConfig, fetchImpl });

  const [openIssues, debtMinutes, mainStatus] = await Promise.all([
    issueSource.listOpenIssues(Math.min(500, Math.max(limit * 10, 200))),
    quality.projectDebtMinutes(),
    scm.mainStatus(),
  ]);
  const blockedRules = new Set(policy?.blockedRules ?? []);
  for (const r of new Set(openIssues.map((i) => i.rule))) {
    const check = await memory.shouldSkipRule({
      projectKey: sonarConfig.projectKey,
      rule: r,
      baseModel: env.TIRION_MODEL ?? "default",
    });
    if (check.skip) {
      blockedRules.add(r);
    }
  }
  const triage = selectBatchWithReport(openIssues, new Set(), limit, {
    skipTestPaths: policy?.skipTestPaths ?? true,
    allowedFileExtensions: policy?.allowedFileExtensions,
    blockedRules,
    measuredStatsByRule: memory.getMeasuredStatsForProject(sonarConfig.projectKey),
    minRoiDebtPerUsd: policy?.minRoiDebtPerUsd,
  });

  const summary = {
    config: formatAdapterConfigSummary({ sonar: sonarConfig, github: githubConfig }),
    poller: {
      pollIntervalMs: poller.pollIntervalMs,
      timeoutMs: poller.timeoutMs,
      maxAttempts: poller.maxAttempts,
    },
    targetHealth: mainStatus,
    debtMinutes,
    triageFilter: {
      fetchedOpenCount: openIssues.length,
      skippedTestFiles: triage.skippedTestFiles,
      skippedNonCodeFiles: triage.skippedNonCodeFiles,
      skippedBlockedOrMemoryRules: triage.skippedBlockedRules,
      eligibleSrcCount: triage.selected.length,
    },
    sampleBatch: triage.selected.map((i) => ({
      key: i.key,
      rule: i.rule,
      type: i.type,
      severity: i.severity,
      file: i.file,
      effortMinutes: i.effortMinutes,
      roi: triage.roiByKey[i.key],
    })),
  };
  console.log(JSON.stringify(summary, null, 2));
  return { exitCode: 0, summary };
}

export async function runDoctorCommand(
  repoRoot: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = process.env,
  execImpl: CommandExecutor = execCommand
): Promise<{ exitCode: number; report: Record<string, unknown> }> {
  const probe = async (command: string, args: readonly string[]) => {
    try {
      const res = await execImpl({ command, args, timeoutMs: 8_000 });
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        detail: (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? "",
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  };

  const tirionCmd = resolveTirionCommand(env);
  const [gitCheck, dockerCheck, dockerImageCheck, tirionCheck] = await Promise.all([
    probe("git", ["--version"]),
    probe("docker", ["info", "--format", "{{.ServerVersion}}"]),
    probe("docker", ["image", "inspect", "vegapunk-target-runner:latest", "--format", "{{.Id}}"]),
    probe(tirionCmd, ["--version"]),
  ]);

  let policyOk = false;
  try {
    loadPolicyFile(repoRoot);
    policyOk = true;
  } catch {
    policyOk = false;
  }

  const byokEnv = {
    NVIDIA_API_KEY: resolveNvidiaApiKeys(env).length > 0,
    SONAR_TOKEN: Boolean(env.SONAR_TOKEN?.trim()),
    TARGET_GITHUB_TOKEN: Boolean(env.TARGET_GITHUB_TOKEN?.trim()),
    TARGET_SONAR_KEY: Boolean(env.TARGET_SONAR_KEY?.trim()),
    TARGET_REPO_URL: Boolean(env.TARGET_REPO_URL?.trim()),
  };
  const judgeFakeReady = gitCheck.ok && policyOk;
  const fullLiveReady =
    judgeFakeReady &&
    dockerCheck.ok &&
    dockerImageCheck.ok &&
    tirionCheck.ok &&
    Object.values(byokEnv).every(Boolean);

  const slackEnv = {
    SLACK_ENABLED: Boolean(env.SLACK_ENABLED?.trim() && env.SLACK_ENABLED.trim().toLowerCase() !== "false"),
    SLACK_BOT_TOKEN: Boolean(env.SLACK_BOT_TOKEN?.trim()),
    SLACK_CHANNEL_ID: Boolean(env.SLACK_CHANNEL_ID?.trim()),
  };

  const report = {
    nodeVersion: process.version,
    git: gitCheck,
    policyValid: policyOk,
    dockerDaemon: dockerCheck,
    dockerRunnerImage: dockerImageCheck,
    tirionCli: { command: tirionCmd, ...tirionCheck },
    byokEnvConfigured: byokEnv,
    slackEnvConfigured: slackEnv,
    judgeFakeModeReady: judgeFakeReady,
    fullLiveModeReady: fullLiveReady,
  };
  console.log(JSON.stringify(report, null, 2));
  return { exitCode: judgeFakeReady ? 0 : 1, report };
}

export async function runReportCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  options: {
    env?: Readonly<Record<string, string | undefined>>;
    fetchImpl?: SlackFetchLike;
    reportUrl?: string;
    snapshotRenderer?: typeof renderMorningNewspaperSnapshot;
  } = {}
): Promise<{
  exitCode: number;
  reportPaths?: string[];
  slackDelivery?: SlackNotificationOutcome;
}> {
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const shiftDir = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const ledgerPath = join(shiftDir, "ledger.jsonl");
  if (!existsSync(ledgerPath)) {
    console.error(`Ledger not found at ${ledgerPath}`);
    return { exitCode: 2 };
  }
  const rep = await writeMorningReportFiles(shiftDir, {
    ...resolveSonarSnapshotPaths(shiftDir, repoRoot, args),
    withOmegaNotes: args.includes("--llm") || args.includes("--llm-report"),
  });

  const shouldNotifySlack =
    !args.includes("--no-slack") &&
    (args.includes("--slack") ||
      Boolean(options.fetchImpl) ||
      !rep.report.summary.hasSynthetic);
  const shouldNotifyDigest =
    !args.includes("--no-digest-send") &&
    (args.includes("--digest-send") || !rep.report.summary.hasSynthetic);

  const activeEnv = options.env ?? process.env;
  const snapshot = await maybeRenderNewspaperSnapshot({
    enabled:
      (shouldNotifySlack || shouldNotifyDigest) &&
      (!options.fetchImpl || Boolean(options.snapshotRenderer)) &&
      !args.includes("--no-slack-image") &&
      !args.includes("--no-digest-image"),
    shiftDir,
    repoRoot,
    report: rep.report,
    env: activeEnv,
    snapshotRenderer: options.snapshotRenderer,
  });
  if (snapshot) {
    rep.reportPaths.push(snapshot.htmlPath, snapshot.pngPath);
  }

  let slackDelivery: SlackNotificationOutcome | undefined;
  if (shouldNotifySlack) {
    slackDelivery = await notifySlackForShift({
      report: rep.report,
      shiftDir,
      env: activeEnv,
      reportUrl: getArg(args, "--report-url") ?? options.reportUrl,
      force: args.includes("--force-slack"),
      fetchImpl: options.fetchImpl,
      inlineNewspaperPng: snapshot?.pngBuffer,
    });
  }

  let digestDelivery: DigestSendOutcome | undefined;
  if (shouldNotifyDigest) {
    digestDelivery = await notifyDigestForShift({
      report: rep.report,
      shiftDir,
      env: activeEnv,
      force: args.includes("--force-digest"),
      inlineNewspaperPng: snapshot?.pngBuffer,
    });
  }

  console.log(
    JSON.stringify(
      {
        shiftId,
        shiftDir,
        reportPaths: rep.reportPaths,
        reportHashes: rep.reportHashes,
        ...(slackDelivery ? { slackDelivery } : {}),
        ...(digestDelivery ? { digestDelivery } : {}),
      },
      null,
      2
    )
  );
  return { exitCode: 0, reportPaths: rep.reportPaths, slackDelivery };
}

export async function runDigestCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  options: {
    env?: Readonly<Record<string, string | undefined>>;
    allowStartTls?: boolean;
    sendImpl?: Parameters<typeof notifyDigestForShift>[0]["sendImpl"];
    snapshotRenderer?: typeof renderMorningNewspaperSnapshot;
  } = {}
): Promise<{
  exitCode: number;
  reportPaths?: string[];
  digestDelivery?: DigestSendOutcome;
}> {
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const shiftDir = resolve(repoRoot, getArg(args, "--out") ?? join("runs", shiftId));
  const ledgerPath = join(shiftDir, "ledger.jsonl");
  if (!existsSync(ledgerPath)) {
    console.error(`Ledger not found at ${ledgerPath}`);
    return { exitCode: 2 };
  }
  const rep = await writeMorningReportFiles(shiftDir, {
    ...resolveSonarSnapshotPaths(shiftDir, repoRoot, args),
  });
  let digestDelivery: DigestSendOutcome | undefined;
  if (!args.includes("--no-digest-send")) {
    const activeEnv = options.env ?? process.env;
    const snapshot = await maybeRenderNewspaperSnapshot({
      enabled:
        !args.includes("--no-digest-image") &&
        (!options.sendImpl || Boolean(options.snapshotRenderer)) &&
        (options.allowStartTls !== false || Boolean(options.snapshotRenderer)),
      shiftDir,
      repoRoot,
      report: rep.report,
      env: activeEnv,
      snapshotRenderer: options.snapshotRenderer,
    });
    if (snapshot) {
      rep.reportPaths.push(snapshot.htmlPath, snapshot.pngPath);
    }
    digestDelivery = await notifyDigestForShift({
      report: rep.report,
      shiftDir,
      env: activeEnv,
      force: args.includes("--force-digest"),
      allowStartTls: options.allowStartTls,
      sendImpl: options.sendImpl,
      inlineNewspaperPng: snapshot?.pngBuffer,
    });
  }
  console.log(
    JSON.stringify(
      {
        shiftId,
        shiftDir,
        subject: rep.report.digestSubject,
        reportPaths: rep.reportPaths,
        reportHashes: rep.reportHashes,
        ...(digestDelivery ? { digestDelivery } : {}),
      },
      null,
      2
    )
  );
  return { exitCode: 0, reportPaths: rep.reportPaths, digestDelivery };
}

export function runScrubCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = process.env
): { exitCode: number; eventsWritten?: number; outPath?: string } {
  const shiftId = getArg(args, "--shift-id") ?? "fake-s01";
  const inPath = resolve(
    repoRoot,
    getArg(args, "--in") ?? join("runs", shiftId, "ledger.jsonl")
  );
  if (!existsSync(inPath)) {
    console.error(`Ledger not found at ${inPath}`);
    return { exitCode: 2 };
  }
  const outPath = resolve(
    repoRoot,
    getArg(args, "--out") ?? join("runs", shiftId, "ledger.scrubbed.jsonl")
  );

  const res = scrubLedgerFile(inPath, outPath, {
    extraLocalPaths: [repoRoot],
    extraSecrets: collectExtraSecrets(env),
  });
  console.log(JSON.stringify({ action: "scrub", inPath, outPath, ...res }, null, 2));
  return { exitCode: 0, eventsWritten: res.eventsWritten, outPath };
}

export async function runSnapshotCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl?: FetchLike
): Promise<{ exitCode: number; snapshot?: SonarSnapshotMetrics }> {
  const sonarConfig = loadSonarConfigFromEnv(env);
  const quality = new SonarQualityAdapter({ config: sonarConfig, fetchImpl });
  const snapshot = await quality.getProjectSnapshot();
  const outArg = getArg(args, "--out");
  if (outArg) {
    const outPath = resolve(repoRoot, outArg);
    mkdirSync(resolve(outPath, ".."), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  }
  console.log(JSON.stringify(snapshot, null, 2));
  return { exitCode: 0, snapshot };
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

function readOptionalJson(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractReportSatelliteNotes(reportPath: string): Record<string, string> | null {
  if (!existsSync(reportPath)) return null;
  const raw = readFileSync(reportPath, "utf8");
  const idx = raw.indexOf("## Satellite Sign-Off");
  if (idx === -1) return null;
  const allowed = new Set(["shaka", "edison", "pythagoras", "lilith", "york", "atlas"]);
  const notes: Record<string, string> = {};
  for (const line of raw.slice(idx).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("- **")) continue;
    const body = trimmed.slice(4);
    const colonIn = body.indexOf(":**");
    const colonOut = body.indexOf("**:");
    const sepIdx =
      colonIn !== -1 && (colonOut === -1 || colonIn < colonOut) ? colonIn : colonOut;
    if (sepIdx <= 0) continue;
    const name = body.slice(0, sepIdx).trim().toLowerCase();
    const note = body.slice(sepIdx + 3).trim();
    if (allowed.has(name) && note) {
      notes[name] = note;
    }
  }
  return Object.keys(notes).length > 0 ? notes : null;
}

/** Returns the epoch ms of the latest valid event timestamp in a JSONL ledger, or null. */
export function extractLastEventTimestampMs(jsonlPath: string): number | null {
  if (!existsSync(jsonlPath)) return null;
  const lines = readFileSync(jsonlPath, "utf8").split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i]?.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as { ts?: unknown };
      const ms = typeof parsed.ts === "string" ? Date.parse(parsed.ts) : Number.NaN;
      if (!Number.isNaN(ms)) return ms;
    } catch {
      // Skip malformed trailing line
    }
  }
  return null;
}

export interface ReplayBundleShiftEntry {
  id: string;
  source: "runs" | "fixtures";
  eventCount: number;
  updatedAt: string;
  hasHeartbeat: boolean;
  hasReport: boolean;
  hasSonarEvidence: boolean;
}

/**
 * Exports scrubbed multi-run replay artifacts (`index.json`, `<id>.jsonl`, `<id>.meta.json`)
 * into `apps/city/public/shifts` (or `--out`) so static Egghead City builds support multi-run switching.
 */
export function runReplayBundleCommand(
  args: readonly string[],
  repoRoot: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = process.env
): { exitCode: number; outDir: string; shifts: ReplayBundleShiftEntry[] } {
  const runsDir = resolve(repoRoot, getArg(args, "--runs-dir") ?? "runs");
  const outDir = resolve(
    repoRoot,
    getArg(args, "--out") ?? join("apps", "city", "public", "shifts")
  );
  if (args.includes("--clean") && existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });

  const candidates: Array<ReplayBundleShiftEntry & { mtimeMs: number }> = [];
  const extraSecrets = collectExtraSecrets(env);
  const dirs = existsSync(runsDir)
    ? readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory())
    : [];

  for (const entry of dirs) {
    const dir = join(runsDir, entry.name);
    const liveLedger = join(dir, "ledger.jsonl");
    const scrubbedLedger = join(dir, "ledger.scrubbed.jsonl");
    const sourceLedger = existsSync(scrubbedLedger)
      ? scrubbedLedger
      : existsSync(liveLedger)
        ? liveLedger
        : null;
    if (!sourceLedger) continue;

    const targetJsonl = join(outDir, `${entry.name}.jsonl`);
    const scrubbed = scrubLedgerFile(sourceLedger, targetJsonl, {
      extraLocalPaths: [repoRoot],
      extraSecrets,
    });
    const before = readOptionalJson(join(dir, "sonar-before.json"));
    const after = readOptionalJson(join(dir, "sonar-after.json"));
    const sonarEvidence =
      before || after
        ? { ...(before ? { before } : {}), ...(after ? { after } : {}) }
        : null;
    const satelliteNotes = extractReportSatelliteNotes(join(dir, "report.md"));
    writeFileSync(
      join(outDir, `${entry.name}.meta.json`),
      `${JSON.stringify({ sonarEvidence, satelliteNotes }, null, 2)}\n`,
      "utf8"
    );

    const st = statSync(sourceLedger);
    const sortEpochMs = extractLastEventTimestampMs(targetJsonl) ?? st.mtimeMs;
    const hasHeartbeat =
      existsSync(join(repoRoot, ".vegapunk", entry.name, "heartbeat.json")) ||
      existsSync(join(repoRoot, ".vegapunk", "heartbeat.json"));
    candidates.push({
      id: entry.name,
      source: "runs",
      eventCount: scrubbed.eventsWritten,
      updatedAt: new Date(sortEpochMs).toISOString(),
      mtimeMs: sortEpochMs,
      hasHeartbeat,
      hasReport: existsSync(join(dir, "report.md")) || existsSync(join(dir, "report.html")),
      hasSonarEvidence: Boolean(before || after),
    });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const shifts: ReplayBundleShiftEntry[] = candidates.map(({ mtimeMs: _omit, ...rest }) => rest);
  writeFileSync(
    join(outDir, "index.json"),
    `${JSON.stringify({ shifts }, null, 2)}\n`,
    "utf8"
  );
  console.log(JSON.stringify({ action: "replay-bundle", outDir, count: shifts.length, shifts }, null, 2));
  return { exitCode: 0, outDir, shifts };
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

  if (cmd === "shift") {
    await runRealShiftCommand(args.slice(1), repoRoot);
    return 0;
  }

  if (cmd === "status") {
    return (await runStatusCommand(args.slice(1), process.env, undefined, repoRoot)).exitCode;
  }

  if (cmd === "doctor") {
    return (await runDoctorCommand(repoRoot, process.env)).exitCode;
  }

  if (cmd === "report") {
    return (await runReportCommand(args.slice(1), repoRoot)).exitCode;
  }

  if (cmd === "digest") {
    return (await runDigestCommand(args.slice(1), repoRoot)).exitCode;
  }

  if (cmd === "scrub") {
    return runScrubCommand(args.slice(1), repoRoot, process.env).exitCode;
  }

  if (cmd === "snapshot") {
    return (await runSnapshotCommand(args.slice(1), repoRoot, process.env)).exitCode;
  }

  if (cmd === "replay-bundle") {
    return runReplayBundleCommand(args.slice(1), repoRoot, process.env).exitCode;
  }

  if (cmd === "kill-switch") {
    return runKillSwitchCommand(args.slice(1), repoRoot).exitCode;
  }

  if (cmd === "provider") {
    return runProviderCommand(args.slice(1), repoRoot, process.env).exitCode;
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

  console.error(
    "Usage: pnpm vegapunk <shift [--fake [--step-delay-ms <ms>]] | provider [status|ollama|nvidia] | doctor | status | snapshot | scrub | report | digest | replay-bundle | kill-switch | watchdog> [options]"
  );
  return 2;
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  process.exitCode = await runCli(process.argv.slice(2), process.cwd());
}
