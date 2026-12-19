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

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  BLOCKER: 0,
  CRITICAL: 1,
  MAJOR: 2,
  MINOR: 3,
  INFO: 4,
};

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

/**
 * Uses an Omega `agentStep` with an explicit empty tool allowlist (`tools: []`)
 * so Shaka can write a human-readable PR rationale without ever holding merge/push/PR tools.
 * Falls back cleanly to a deterministic summary if unconfigured or on transient model errors.
 */
export async function explainDecisionWithShaka(
  options: ShakaExplainOptions
): Promise<string> {
  const fallback = buildDeterministicDecisionRationale(
    options.issue,
    options.gateResults,
    options.decision
  );

  let provider = options.provider;
  if (!provider && options.apiKey) {
    provider = chatCompletionsModel({
      id: "shaka-nvidia",
      baseUrl: options.baseUrl ?? "https://integrate.api.nvidia.com/v1",
      model:
        options.model ?? "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs ?? 15_000,
    });
  }

  if (!provider) {
    return fallback;
  }

  try {
    const shakaAgent: AgentSpec = {
      id: "shaka-explainer",
      name: "Shaka",
      model: provider.id,
      instructions: SHAKA_SYSTEM_PROMPT,
      // Explicitly zero tools: LLM may explain the disposition, never execute SCM/merge actions.
      tools: [],
      temperature: 0.2,
    };

    const promptText = [
      `Issue: ${options.issue.key} (${options.issue.rule}, ${options.issue.type}, ${options.issue.severity}) in ${options.issue.file}`,
      `Message: ${options.issue.message}`,
      `Fixed Decision: ${options.decision.decision}`,
      `Reasons: ${options.decision.reasons.join("; ")}`,
      "Gates:",
      ...options.gateResults.map((g) => `- ${g.gateId}: ${g.status} (${g.reason})`),
    ].join("\n");

    const wf = defineWorkflow({
      id: "vegapunk-shaka-explain-v1",
      name: "Shaka Decision Rationale",
      steps: [
        inputStep(),
        agentStep("explain", shakaAgent, { inline: true }),
        outputStep("final", { inputFrom: "nodes.explain.content" }),
      ],
    }).workflow;

    const providers = new ProviderRegistry().register(provider);
    const runtime = new OmegaRuntime({
      tools: new ToolRegistry(),
      providers,
    });
    const runner = new AgentWorkflowRunner({
      runtime,
      agents: [shakaAgent],
    });
    const result = await runner.run(wf, { input: promptText });
    const text = typeof result.output === "string" ? result.output.trim() : "";
    return text.length > 0 ? text : fallback;
  } catch {
    return fallback;
  }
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
  const provider = resolveOmegaProvider({ id: "shaka-quips", ...options });
  if (!provider) {
    return {};
  }

  try {
    const agentSpec: AgentSpec = {
      id: "vegapunk-report-voice",
      name: "Vegapunk Satellites",
      model: provider.id,
      instructions:
        'Return ONLY a compact JSON object with optional string keys "shaka","edison","pythagoras","york","atlas","lilith", each one crisp sentence referencing only the provided numbers without inventing any file paths or facts.',
      tools: [],
      temperature: 0.3,
    };

    const wf = defineWorkflow({
      id: "vegapunk-satellite-quips-v1",
      name: "Morning Report Satellite Quips",
      steps: [
        inputStep(),
        agentStep("quip", agentSpec, { inline: true }),
        outputStep("final", { inputFrom: "nodes.quip.content" }),
      ],
    }).workflow;

    const runner = new AgentWorkflowRunner({
      runtime: new OmegaRuntime({
        tools: new ToolRegistry(),
        providers: new ProviderRegistry().register(provider),
      }),
      agents: [agentSpec],
    });
    const prompt = JSON.stringify(stats);
    const res = await runner.run(wf, { input: prompt });
    const raw = typeof res.output === "string" ? res.output.trim() : "";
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
 * Shaka — deterministic issue triage. Prioritizes open issues by severity,
 * then smaller effortMinutes (higher overnight win-rate), then key.
 */
export function selectBatch(
  issues: readonly SonarIssue[],
  excludedKeys: ReadonlySet<string>,
  limit: number
): SonarIssue[] {
  return issues
    .filter((issue) => !excludedKeys.has(issue.key))
    .slice()
    .sort((a, b) => {
      const rankA = SEVERITY_RANK[a.severity.toUpperCase()] ?? 99;
      const rankB = SEVERITY_RANK[b.severity.toUpperCase()] ?? 99;
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      if (a.effortMinutes !== b.effortMinutes) {
        return a.effortMinutes - b.effortMinutes;
      }
      return a.key.localeCompare(b.key);
    })
    .slice(0, limit);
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
