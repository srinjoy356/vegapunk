import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  chatCompletionsModel,
  defineWorkflow,
  inputStep,
  outputStep,
  type AgentSpec,
  type ModelProvider,
} from "@future-agi/omega-core";
import type { DecisionOutcome, GateResult, SonarIssue } from "@vegapunk/contract";
import type { RuleMetricRecord } from "./memory.js";

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  BLOCKER: 0,
  CRITICAL: 1,
  MAJOR: 2,
  MINOR: 3,
  INFO: 4,
};

export interface TriageOptions {
  /** Skip test/spec/fixture files unless explicitly included (default true). */
  skipTestPaths?: boolean;
  /** File extensions allowed for automated fixes (defaults to TS/JS source files). */
  allowedFileExtensions?: readonly string[];
  /** Rules excluded by policy or Omega negative learning memory. */
  blockedRules?: ReadonlySet<string> | readonly string[];
  /** Measured per-rule historical ledger stats for this target project. */
  measuredStatsByRule?: Readonly<Record<string, RuleMetricRecord>>;
  /** Optional minimum measured debt-minutes per USD threshold for previously observed rules. */
  minRoiDebtPerUsd?: number;
}

export interface IssueRoiMetric {
  measuredAvgCostUsd: number | null;
  measuredDebtPerUsd: number | null;
  observedAttempts: number;
  passRate: number | null;
}

export interface TriageBatchReport {
  selected: SonarIssue[];
  skippedTestFiles: number;
  skippedNonCodeFiles: number;
  skippedBlockedRules: number;
  skippedLowRoi: number;
  roiByKey: Record<string, IssueRoiMetric>;
}

export const DEFAULT_ALLOWED_FILE_EXTENSIONS: readonly string[] = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
];

const TEST_OR_FIXTURE_PATH_RE =
  /(?:^|\/)(?:test|tests|__tests__|specs?|fixtures?|__mocks__)(?:\/|$)|\.(?:test|spec)\.[a-z0-9]+$|\.html?$/i;

/** Returns true if an issue path targets tests, specs, or fixtures rather than source code. */
export function isTestOrFixturePath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").replace(/^\.\//, "");
  return TEST_OR_FIXTURE_PATH_RE.test(normalized);
}

/** Returns true when `filePath` matches an allowed source extension (normalized lowercase with leading dot). */
export function hasAllowedFileExtension(
  filePath: string,
  allowedExtensions: readonly string[] = DEFAULT_ALLOWED_FILE_EXTENSIONS
): boolean {
  if (allowedExtensions.length === 0) {
    return true;
  }
  const normalized = filePath.replaceAll("\\", "/").trim().toLowerCase();
  const baseName = normalized.split("/").pop() ?? normalized;
  const dotIdx = baseName.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === baseName.length - 1) {
    return false;
  }
  const ext = baseName.slice(dotIdx);
  return allowedExtensions.some((candidate) => {
    const clean = candidate.trim().toLowerCase();
    const withDot = clean.startsWith(".") ? clean : `.${clean}`;
    return withDot === ext;
  });
}

/**
 * Computes expected debt-minutes per USD purely from observed ledger outcomes for `(project, rule)`.
 * Unseen rules stay neutral (`null` metrics) instead of guessing hardcoded prices across repositories.
 */
export function computeMeasuredIssueRoi(
  issue: SonarIssue,
  measuredStatsByRule?: Readonly<Record<string, RuleMetricRecord>>
): IssueRoiMetric {
  const rec = measuredStatsByRule?.[issue.rule];
  if (!rec || rec.attempts <= 0) {
    return {
      measuredAvgCostUsd: null,
      measuredDebtPerUsd: null,
      observedAttempts: 0,
      passRate: null,
    };
  }
  const passRate = Number((rec.mergedCount / rec.attempts).toFixed(4));
  const avgCostUsd = Math.max(0.005, rec.avgCostUsd);
  const expectedDebtPerUsd = Number(
    ((Math.max(1, issue.effortMinutes) * Math.max(0.05, passRate)) / avgCostUsd).toFixed(2)
  );
  return {
    measuredAvgCostUsd: rec.avgCostUsd,
    measuredDebtPerUsd: expectedDebtPerUsd,
    observedAttempts: rec.attempts,
    passRate,
  };
}

const SHAKA_SYSTEM_PROMPT = [
  "You are Shaka (Vegapunk-01), the chief triage and merge officer of the Night Shift remediation crew.",
  "A deterministic policy engine has ALREADY decided MERGE, NEEDS_HUMAN, or REJECT.",
  "Write a crisp 1-2 sentence rationale explaining that fixed decision for the PR/audit log.",
  "Never claim certainty beyond the listed gate evidence, and never suggest overriding a failed or inconclusive gate.",
].join(" ");

export interface ShakaExplainOptions {
  issue: SonarIssue;
  gateResults: readonly GateResult[];
  decision: DecisionOutcome;
  /** Optional injected Omega ModelProvider (useful in tests or custom providers). */
  provider?: ModelProvider;
  /** NVIDIA NIM / OpenAI-compatible credentials (never passed to checkpoints or workflow state). */
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

/** Deterministic fallback rationale when no LLM provider is configured or reachable. */
export function buildDeterministicDecisionRationale(
  issue: SonarIssue,
  gateResults: readonly GateResult[],
  decision: DecisionOutcome
): string {
  const passedCount = gateResults.filter((g) => g.status === "pass").length;
  return `Shaka disposition for ${issue.key} (${issue.severity} ${issue.type}): ${decision.decision} (${passedCount}/${gateResults.length} gates passed) — ${decision.reasons.join("; ")}.`;
}

export interface OmegaPromptOptions {
  id: string;
  workflowId: string;
  workflowName: string;
  agentId: string;
  agentName: string;
  instructions: string;
  prompt: string;
  provider?: ModelProvider;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  temperature?: number;
}

/**
 * Runs a read-only Omega `agentStep` with an explicit empty tool allowlist (`tools: []`),
 * returning both output text and measured cost (USD) if reported by the provider.
 */
export async function runReadOnlyOmegaPromptDetailed(
  options: OmegaPromptOptions
): Promise<{ text: string | null; costUsd: number }> {
  const provider = resolveOmegaProvider({
    id: options.id,
    provider: options.provider,
    apiKey: options.apiKey,
    model: options.model,
    baseUrl: options.baseUrl,
    timeoutMs: options.timeoutMs,
  });
  if (!provider) {
    return { text: null, costUsd: 0 };
  }

  try {
    const spec: AgentSpec = {
      id: options.agentId,
      name: options.agentName,
      model: provider.id,
      instructions: options.instructions,
      tools: [],
      temperature: options.temperature ?? 0.2,
    };

    const wf = defineWorkflow({
      id: options.workflowId,
      name: options.workflowName,
      steps: [
        inputStep(),
        agentStep("step", spec, { inline: true }),
        outputStep("final", { inputFrom: "nodes.step.content" }),
      ],
    }).workflow;

    const runner = new AgentWorkflowRunner({
      runtime: new OmegaRuntime({
        tools: new ToolRegistry(),
        providers: new ProviderRegistry().register(provider),
      }),
      agents: [spec],
    });
    const result = await runner.run(wf, { input: options.prompt });
    const text = typeof result.output === "string" ? result.output.trim() : "";
    const metaCost = (result as { metadata?: { costUsd?: unknown } }).metadata?.costUsd;
    const costUsd = typeof metaCost === "number" && Number.isFinite(metaCost) && metaCost >= 0 ? metaCost : 0;
    return { text: text.length > 0 ? text : null, costUsd };
  } catch {
    return { text: null, costUsd: 0 };
  }
}

/**
 * Runs a read-only Omega `agentStep` with an explicit empty tool allowlist (`tools: []`).
 * Returns trimmed output or `null` when unconfigured or on transient provider error.
 */
export async function runReadOnlyOmegaPrompt(
  options: OmegaPromptOptions
): Promise<string | null> {
  const { text } = await runReadOnlyOmegaPromptDetailed(options);
  return text;
}

/**
 * Uses an Omega `agentStep` with an explicit empty tool allowlist (`tools: []`)
 * so Shaka can write a human-readable PR rationale without ever holding merge/push/PR tools.
 * Falls back cleanly to a deterministic summary if unconfigured or on transient model errors.
 */
export async function explainDecisionWithShakaDetailed(
  options: ShakaExplainOptions
): Promise<{ rationale: string; costUsd: number }> {
  const fallback = buildDeterministicDecisionRationale(
    options.issue,
    options.gateResults,
    options.decision
  );

  const promptText = [
    `Issue: ${options.issue.key} (${options.issue.rule}, ${options.issue.type}, ${options.issue.severity}) in ${options.issue.file}`,
    `Message: ${options.issue.message}`,
    `Fixed Decision: ${options.decision.decision}`,
    `Reasons: ${options.decision.reasons.join("; ")}`,
    "Gates:",
    ...options.gateResults.map((g) => `- ${g.gateId}: ${g.status} (${g.reason})`),
  ].join("\n");

  const { text, costUsd } = await runReadOnlyOmegaPromptDetailed({
    id: "shaka-nvidia",
    workflowId: "vegapunk-shaka-explain-v1",
    workflowName: "Shaka Decision Rationale",
    agentId: "shaka-explainer",
    agentName: "Shaka",
    instructions: SHAKA_SYSTEM_PROMPT,
    prompt: promptText,
    provider: options.provider,
    apiKey: options.apiKey,
    model: options.model,
    baseUrl: options.baseUrl,
    timeoutMs: options.timeoutMs,
    temperature: 0.2,
  });
  return { rationale: text ?? fallback, costUsd };
}

/**
 * Uses an Omega `agentStep` with an explicit empty tool allowlist (`tools: []`)
 * so Shaka can write a human-readable PR rationale without ever holding merge/push/PR tools.
 * Falls back cleanly to a deterministic summary if unconfigured or on transient model errors.
 */
export async function explainDecisionWithShaka(
  options: ShakaExplainOptions
): Promise<string> {
  const { rationale } = await explainDecisionWithShakaDetailed(options);
  return rationale;
}

export type SatelliteKey = "shaka" | "edison" | "pythagoras" | "york" | "atlas" | "lilith";

export interface SatelliteQuipStats {
  shiftId: string;
  attempted: number;
  merged: number;
  needsHuman: number;
  rejected: number;
  rolledBack: number;
  crashes: number;
  debtMinutesBurned: number;
  costUsd: number;
}

function resolveOmegaProvider(options: {
  id: string;
  provider?: ModelProvider;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}): ModelProvider | undefined {
  if (options.provider) {
    return options.provider;
  }
  if (!options.apiKey) {
    return undefined;
  }
  return chatCompletionsModel({
    id: options.id,
    baseUrl: options.baseUrl ?? "https://integrate.api.nvidia.com/v1",
    model: options.model ?? "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs ?? 15_000,
  });
}

/**
 * Generates short Vegapunk-satellite sign-off flavor lines via an Omega `agentStep`
 * with `tools: []`. Facts and metrics stay 100% deterministic in `@vegapunk/report`.
 */
export async function generateSatelliteNotesWithOmega(
  stats: SatelliteQuipStats,
  options: {
    provider?: ModelProvider;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
    timeoutMs?: number;
  } = {}
): Promise<Partial<Record<SatelliteKey, string>>> {
  const raw = await runReadOnlyOmegaPrompt({
    id: "shaka-quips",
    workflowId: "vegapunk-satellite-quips-v1",
    workflowName: "Morning Report Satellite Quips",
    agentId: "vegapunk-report-voice",
    agentName: "Vegapunk Satellites",
    instructions:
      'Return ONLY a compact JSON object with optional string keys "shaka","edison","pythagoras","york","atlas","lilith". Write one crisp qualitative sentence strictly about that satellite\'s own role. Use ZERO digits (0-9), ZERO $ or %, ZERO number words (zero..billion, first..tenth), ZERO quantifiers (once, twice, thrice, double, triple, half, dozen, none, no), and NEVER claim everything merged cleanly if any rejection, rollback, human hold, or crash occurred.',
    prompt: JSON.stringify(stats),
    provider: options.provider,
    apiKey: options.apiKey,
    model: options.model,
    baseUrl: options.baseUrl,
    timeoutMs: options.timeoutMs,
    temperature: 0.3,
  });
  if (!raw) {
    return {};
  }

  try {
    const jsonStart = raw.indexOf("{");
    const jsonEnd = raw.lastIndexOf("}");
    if (jsonStart === -1 || jsonEnd <= jsonStart) {
      return {};
    }
    const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
    const out: Partial<Record<SatelliteKey, string>> = {};
    for (const key of ["shaka", "edison", "pythagoras", "york", "atlas", "lilith"] as const) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim().length > 0) {
        out[key] = val.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Optional Pythagoras read-only Omega agentStep (`tools: []`) to distill raw test/lint stderr
 * + git diff into concise actionable retry hints for Edison. Falls back cleanly on error.
 */
export async function synthesizePythagorasFeedbackWithOmega(params: {
  issue: SonarIssue;
  failureSummary: string;
  provider?: ModelProvider;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<{ hint: string | null; costUsd: number }> {
  const { text, costUsd } = await runReadOnlyOmegaPromptDetailed({
    id: "pythagoras-feedback",
    workflowId: "vegapunk-pythagoras-feedback-v1",
    workflowName: "Pythagoras Failure Synthesis",
    agentId: "pythagoras-analyst",
    agentName: "Pythagoras",
    instructions:
      "You are Pythagoras (Vegapunk-04). Summarize the exact compiler, ESLint, or unit-test root cause in 2-3 concise imperative sentences so Edison fixes it without repeating the mistake. Never invent test names or files not in the log.",
    prompt: `Issue: ${params.issue.key} (${params.issue.rule}) in ${params.issue.file}\n\n${params.failureSummary.slice(0, 3_000)}`,
    provider: params.provider,
    apiKey: params.apiKey,
    model: params.model,
    baseUrl: params.baseUrl,
    timeoutMs: params.timeoutMs ?? 12_000,
    temperature: 0.1,
  });
  return { hint: text, costUsd };
}

/**
 * Shaka — deterministic issue triage with neutral cold-start + ledger-measured ROI.
 * Filters test/fixture paths and blocked/memory-rejected rules, then ranks by severity,
 * measured debt-minutes per USD (when observed in ledger telemetry), and effortMinutes.
 */
export function selectBatchWithReport(
  issues: readonly SonarIssue[],
  excludedKeys: ReadonlySet<string>,
  limit: number,
  options: TriageOptions = {}
): TriageBatchReport {
  const skipTestPaths = options.skipTestPaths ?? true;
  const allowedExtensions = options.allowedFileExtensions ?? DEFAULT_ALLOWED_FILE_EXTENSIONS;
  const blocked =
    options.blockedRules instanceof Set
      ? options.blockedRules
      : new Set(options.blockedRules ?? []);
  const minRoi = options.minRoiDebtPerUsd ?? 0;

  let skippedTestFiles = 0;
  let skippedNonCodeFiles = 0;
  let skippedBlockedRules = 0;
  let skippedLowRoi = 0;
  const roiByKey: Record<string, IssueRoiMetric> = {};
  const candidates: SonarIssue[] = [];

  for (const issue of issues) {
    if (excludedKeys.has(issue.key)) {
      continue;
    }
    if (skipTestPaths && isTestOrFixturePath(issue.file)) {
      skippedTestFiles += 1;
      continue;
    }
    if (!hasAllowedFileExtension(issue.file, allowedExtensions)) {
      skippedNonCodeFiles += 1;
      continue;
    }
    if (blocked.has(issue.rule)) {
      skippedBlockedRules += 1;
      continue;
    }
    const roi = computeMeasuredIssueRoi(issue, options.measuredStatsByRule);
    if (
      minRoi > 0 &&
      roi.measuredDebtPerUsd !== null &&
      roi.measuredDebtPerUsd < minRoi
    ) {
      skippedLowRoi += 1;
      continue;
    }
    roiByKey[issue.key] = roi;
    candidates.push(issue);
  }

  const selected = candidates
    .sort((a, b) => {
      const rankA = SEVERITY_RANK[a.severity.toUpperCase()] ?? 99;
      const rankB = SEVERITY_RANK[b.severity.toUpperCase()] ?? 99;
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      const roiA = roiByKey[a.key]!;
      const roiB = roiByKey[b.key]!;
      // Compare observed rules cleanly against each other; unseen rules rank neutrally
      // except proven zero-pass-rate multi-failure rules sort after unseen rules.
      const penA = roiA.observedAttempts >= 2 && (roiA.passRate ?? 0) === 0 ? 1 : 0;
      const penB = roiB.observedAttempts >= 2 && (roiB.passRate ?? 0) === 0 ? 1 : 0;
      if (penA !== penB) {
        return penA - penB;
      }
      if (roiA.measuredDebtPerUsd !== null && roiB.measuredDebtPerUsd !== null) {
        if (roiA.measuredDebtPerUsd !== roiB.measuredDebtPerUsd) {
          return roiB.measuredDebtPerUsd - roiA.measuredDebtPerUsd;
        }
      }
      if (a.effortMinutes !== b.effortMinutes) {
        return a.effortMinutes - b.effortMinutes;
      }
      return a.key.localeCompare(b.key);
    })
    .slice(0, limit);

  return {
    selected,
    skippedTestFiles,
    skippedNonCodeFiles,
    skippedBlockedRules,
    skippedLowRoi,
    roiByKey,
  };
}

/**
 * Shaka — deterministic issue triage. Excludes test paths and blocked/memory rules,
 * prioritizing by severity, measured ROI, and effortMinutes.
 */
export function selectBatch(
  issues: readonly SonarIssue[],
  excludedKeys: ReadonlySet<string>,
  limit: number,
  options?: TriageOptions
): SonarIssue[] {
  return selectBatchWithReport(issues, excludedKeys, limit, options).selected;
}

/** Formats an auditable PR body with required commit/PR trailers. */
export function formatPrBody(params: {
  issue: SonarIssue;
  shiftId: string;
  fixSummary: string;
  gateResults?: readonly GateResult[];
  decision?: DecisionOutcome;
  rationale?: string;
}): string {
  const { issue, shiftId, fixSummary, gateResults = [], decision, rationale } = params;
  const gateLines =
    gateResults.length > 0
      ? gateResults
          .map((g) => `- **${g.gateId}**: \`${g.status}\` — ${g.reason}`)
          .join("\n")
      : "- Local checks passed; awaiting SonarQube PR gate.";

  const decisionLine = decision
    ? `\n**Policy Decision**: \`${decision.decision}\` (${decision.reasons.join("; ")})\n`
    : "";
  const rationaleSection = rationale
    ? `\n### Shaka Rationale\n${rationale}\n`
    : "";

  return [
    `## Vegapunk Automated Fix for \`${issue.key}\``,
    "",
    `- **Rule**: \`${issue.rule}\` (${issue.type} / ${issue.severity})`,
    `- **Location**: \`${issue.file}${issue.line ? `:${issue.line}` : ""}\``,
    `- **Message**: ${issue.message}`,
    `- **Fixer Summary**: ${fixSummary}`,
    "",
    "### Evidence Gates",
    gateLines,
    decisionLine,
    rationaleSection,
    `Vegapunk-Issue: ${issue.key}`,
    `Vegapunk-Shift: ${shiftId}`,
  ].join("\n");
}
