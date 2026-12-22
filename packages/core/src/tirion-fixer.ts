import { join } from "node:path";
import {
  CommandSubagentRunner,
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
  type SubagentSessionRecord,
} from "@future-agi/omega-core";
import type { FixerPort, FixerResult, SonarIssue } from "@vegapunk/contract";

export interface TirionResultJson {
  schema_version?: number;
  session_id?: string;
  outcome?: { status?: string };
  exit_code?: number;
  final_text?: string;
  stop_reason?: string;
  usage?: {
    turn?: {
      input_tokens?: number;
      output_tokens?: number;
      estimated_usd_micros?: number | null;
    };
  };
  vortex?: {
    phase?: string;
    message?: string;
  };
}

export interface TirionTargetConfig {
  /** Optional Tirion provider profile (e.g. `openai_compatible`, `nvidia`, `ollama`). */
  providerProfile?: string;
  /** Optional Tirion Build model slug passed via `--build-base-model`. */
  model?: string;
  /** Optional human-readable target label (e.g. `key-1`, `key-2`, `ollama`). */
  label?: string;
  /** Optional Tirion CLI `--config-set` name (e.g. `vegapunk_env`). */
  configSet?: string;
  /** Optional model-provider-only env vars; GitHub/Sonar tokens are never forwarded. */
  modelEnv?: Record<string, string>;
  /** Estimated USD per 1M input/output tokens when provider returns null micros. */
  fallbackRateUsdPer1MTokens?: number;
}

export interface TirionFallbackEvent {
  issueKey: string;
  attempt: number;
  fromProvider?: string;
  fromModel?: string;
  fromLabel?: string;
  toProvider?: string;
  toModel?: string;
  toLabel?: string;
  reason: string;
}

export interface TirionFixerOptions extends TirionTargetConfig {
  stateDir: string;
  command?: string;
  baseArgs?: readonly string[];
  timeoutMs?: number;
  supervisorId?: string;
  /** Ordered fallback targets tried sequentially if the primary fails. */
  fallbackChain?: readonly TirionTargetConfig[];
  /** Optional fallback target (e.g. local Ollama) used automatically when primary fails. */
  fallback?: TirionTargetConfig;
  /** Keep using fallback target for subsequent fix() calls after a primary failure (default true). */
  stickyFallback?: boolean;
  /** Optional hook invoked when Tirion switches between provider/key targets. */
  onFallback?: (event: TirionFallbackEvent) => void;
}

const DEFAULT_TIRION_TIMEOUT_MS = 900_000;
const FIXED_SUPERVISOR_ID = "vegapunk-edison";

/** Builds the headless prompt handed to Tirion for a single SonarQube issue. */
export function buildTirionPrompt(
  issue: SonarIssue,
  attempt: number,
  worktree?: string,
  feedback?: string
): string {
  const linePart = issue.line ? `:${issue.line}` : "";
  const targetPath = worktree ? join(worktree, issue.file) : issue.file;
  const feedbackBlock = feedback?.trim()
    ? [
        "",
        `=== PYTHAGORAS VERIFICATION FAILURE ON PREVIOUS ATTEMPT (NOW ON ATTEMPT ${attempt}) ===`,
        feedback.trim(),
        "",
        "Retry instructions:",
        `- Inspect the current state of ${targetPath} carefully before editing.`,
        "- Fix BOTH the SonarQube issue AND every test, build, type, lint, or scope failure reported by Pythagoras above.",
        "- Verify exact syntax (closing regex slashes, balanced brackets), project ESLint rules, and existing behavior.",
      ]
    : [];
  return [
    `Fix SonarQube issue ${issue.key} (attempt ${attempt}) cleanly while preserving exact runtime behavior.`,
    ...(worktree
      ? [
          `Worktree path (CRITICAL: read and edit ONLY files inside this directory; NEVER touch target-repo): ${worktree}`,
        ]
      : []),
    `Rule: ${issue.rule}`,
    `Type: ${issue.type}`,
    `Severity: ${issue.severity}`,
    `Target file: ${targetPath}${linePart}`,
    `Message: ${issue.message}`,
    ...feedbackBlock,
    "",
    "Constraints:",
    "- Keep changes minimal, scoped to the issue and directly related tests, and preserve exact semantics (do NOT break loop indexing or edge cases).",
    "- Read and edit ONLY the target file path inside the worktree above; NEVER create temporary helper scripts (.py, .js, .sh) inside the worktree.",
    "- Avoid ESLint-forbidden `void` expressions on ignored promises, keep regex literal closing `/` delimiters intact, and use only standard ES2018 JS/TS regex syntax (never use PCRE atomic groups `(?>...)`, possessive quantifiers `*+`/`++`, or inline flags `(?i)`).",
    "- Do NOT run any git commands (never git add, git commit, git push, git checkout, or git reset) — leave your edits uncommitted in the worktree.",
    "- Do NOT run npx, npm, pnpm, node, tsc, eslint, build, lint, or test commands in this bare worktree (dependencies are not installed locally; Vegapunk's isolated Docker runner executes the full build, lint, types, and test suite automatically right after you finish).",
    "- Read the surrounding function carefully, apply the minimal behavior-preserving edit, re-read the edited lines to confirm correctness, and stop.",
    "- Do not commit, push, or modify unrelated files or secrets.",
    "- Summarize the exact change made and the exact file path edited.",
  ].join("\n");
}

/** Parses Tirion `--format result-json` output safely. */
export function parseTirionResultJson(
  stdout: string,
  fallbackRateUsdPer1MTokens = 0.5
): { parsed?: TirionResultJson; costUsd: number } {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { costUsd: 0 };
  }
  try {
    const parsed = JSON.parse(trimmed) as TirionResultJson;
    const turn = parsed.usage?.turn;
    let costUsd = 0;
    if (
      typeof turn?.estimated_usd_micros === "number" &&
      Number.isFinite(turn.estimated_usd_micros)
    ) {
      costUsd = turn.estimated_usd_micros / 1_000_000;
    } else if (turn) {
      const totalTokens = (turn.input_tokens ?? 0) + (turn.output_tokens ?? 0);
      costUsd = Number(((totalTokens / 1_000_000) * fallbackRateUsdPer1MTokens).toFixed(6));
    }
    return { parsed, costUsd };
  } catch {
    return { costUsd: 0 };
  }
}

interface ResolvedTirionTarget {
  providerProfile?: string;
  model?: string;
  label?: string;
  configSet?: string;
  modelEnv: Record<string, string>;
  fallbackRateUsdPer1MTokens: number;
}

function formatTargetLabel(target: ResolvedTirionTarget): string {
  const provider = target.providerProfile || "default";
  const base = target.model ? `${provider}/${target.model}` : provider;
  return target.label ? `${base} [${target.label}]` : base;
}

function targetsMatch(a: ResolvedTirionTarget, b: ResolvedTirionTarget): boolean {
  return (
    (a.providerProfile ?? "") === (b.providerProfile ?? "") &&
    (a.model ?? "") === (b.model ?? "") &&
    (a.label ?? "") === (b.label ?? "") &&
    (a.configSet ?? "") === (b.configSet ?? "") &&
    (a.modelEnv.NVIDIA_API_KEY ?? "") === (b.modelEnv.NVIDIA_API_KEY ?? "")
  );
}

function buildResolvedTargets(
  options: TirionFixerOptions,
  primaryEnv: Record<string, string>,
  primaryRate: number
): ResolvedTirionTarget[] {
  const resolveTarget = (cfg: TirionTargetConfig, isPrimary: boolean): ResolvedTirionTarget => {
    const mergedEnv = isPrimary
      ? primaryEnv
      : filterSafeModelEnv({
          ...primaryEnv,
          ...(cfg.modelEnv ?? {}),
        });
    const defaultRate = cfg.providerProfile === "ollama" ? 0 : primaryRate;
    return {
      providerProfile: cfg.providerProfile,
      model: cfg.model,
      label: cfg.label,
      configSet: cfg.configSet ?? (isPrimary ? undefined : options.configSet),
      modelEnv: mergedEnv,
      fallbackRateUsdPer1MTokens: cfg.fallbackRateUsdPer1MTokens ?? defaultRate,
    };
  };

  const candidates: ResolvedTirionTarget[] = [
    resolveTarget(options, true),
    ...(options.fallbackChain ?? []).map((item) => resolveTarget(item, false)),
    ...(options.fallback ? [resolveTarget(options.fallback, false)] : []),
  ];

  const deduped: ResolvedTirionTarget[] = [];
  for (const candidate of candidates) {
    if (!deduped.some((existing) => targetsMatch(existing, candidate))) {
      deduped.push(candidate);
    }
  }
  return deduped;
}

/**
 * Edison — FixerPort implementation that supervises headless Tirion CLI runs
 * via Omega's SubagentSupervisor + LocalSandbox(inheritEnv: false).
 */
export class TirionFixerAdapter implements FixerPort {
  private readonly command: string;
  private readonly baseArgs: readonly string[];
  private readonly timeoutMs: number;
  private readonly primaryTarget: ResolvedTirionTarget;
  private readonly targets: readonly ResolvedTirionTarget[];
  private readonly stickyFallback: boolean;
  private readonly onFallback?: (event: TirionFallbackEvent) => void;
  private readonly supervisor: SubagentSupervisor;
  private activeTargetIndex = 0;

  constructor(options: TirionFixerOptions) {
    this.command = options.command ?? "tirion";
    this.baseArgs = options.baseArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIRION_TIMEOUT_MS;
    const primaryEnv = filterSafeModelEnv(options.modelEnv ?? {});
    const primaryRate = options.fallbackRateUsdPer1MTokens ?? 0.5;
    const resolvedTargets = buildResolvedTargets(options, primaryEnv, primaryRate);
    this.primaryTarget = resolvedTargets[0] ?? {
      providerProfile: options.providerProfile,
      model: options.model,
      label: options.label,
      configSet: options.configSet,
      modelEnv: primaryEnv,
      fallbackRateUsdPer1MTokens: primaryRate,
    };
    this.targets = resolvedTargets.length > 0 ? resolvedTargets : [this.primaryTarget];
    this.stickyFallback = options.stickyFallback ?? true;
    this.onFallback = options.onFallback;

    const store = new FileSubagentSessionStore(
      join(options.stateDir, "tirion-sessions.json")
    );
    const runner = new CommandSubagentRunner({
      defaultTimeoutMs: this.timeoutMs,
    });
    this.supervisor = new SubagentSupervisor({
      runner,
      store,
      supervisorId: options.supervisorId ?? FIXED_SUPERVISOR_ID,
    });
  }

  private targetAt(index: number): ResolvedTirionTarget {
    return this.targets[index] ?? this.primaryTarget;
  }

  /**
   * Builds candidate indices starting at `startIdx`: when on an NVIDIA/primary key,
   * wraps around across every remaining key in that provider before trying Ollama last.
   */
  private buildAttemptOrder(startIdx: number): number[] {
    const startTarget = this.targetAt(startIdx);
    const primaryProfile = this.primaryTarget.providerProfile ?? "";
    const inPrimaryGroup =
      primaryProfile !== "ollama" &&
      (startTarget.providerProfile ?? "") === primaryProfile;
    if (!inPrimaryGroup) {
      const linear: number[] = [];
      for (let i = startIdx; i < this.targets.length; i += 1) {
        linear.push(i);
      }
      return linear;
    }

    const primaryGroup: number[] = [];
    const nonPrimaryFallbacks: number[] = [];
    for (let i = 0; i < this.targets.length; i += 1) {
      if ((this.targetAt(i).providerProfile ?? "") === primaryProfile) {
        primaryGroup.push(i);
      } else {
        nonPrimaryFallbacks.push(i);
      }
    }
    const startPos = primaryGroup.indexOf(startIdx);
    const wrappedPrimary =
      startPos === -1
        ? primaryGroup
        : [...primaryGroup.slice(startPos), ...primaryGroup.slice(0, startPos)];
    return [...wrappedPrimary, ...nonPrimaryFallbacks];
  }

  /** Reports which Tirion provider/model target is currently active for subsequent runs. */
  getActiveProvider(): {
    providerProfile?: string;
    model?: string;
    label?: string;
    switchedToFallback: boolean;
  } {
    const active = this.targetAt(this.activeTargetIndex);
    return {
      providerProfile: active.providerProfile,
      model: active.model,
      ...(active.label ? { label: active.label } : {}),
      switchedToFallback: this.activeTargetIndex > 0,
    };
  }

  /** Marks any in-flight Tirion sessions from a dead daemon process as failed. */
  async sweepStaleSessions(
    reason = "Previous Vegapunk daemon exited unexpectedly"
  ): Promise<readonly SubagentSessionRecord[]> {
    return this.supervisor.sweepStaleSessions(reason);
  }

  dispose(): void {
    this.supervisor.dispose();
  }

  private async runTarget(
    req: {
      issue: SonarIssue;
      worktree: string;
      attempt: number;
      feedback?: string;
    },
    target: ResolvedTirionTarget,
    prompt: string,
    targetIndex = 0
  ): Promise<FixerResult> {
    const timeoutSec = Math.max(30, Math.floor(this.timeoutMs / 1000));
    const useEnvProviderProfile = target.providerProfile === "ollama";
    const args =
      this.baseArgs.length > 0
        ? [...this.baseArgs]
        : [
            ...(target.configSet ? ["--config-set", target.configSet] : []),
            "-C",
            req.worktree,
            ...(target.providerProfile && !useEnvProviderProfile
              ? ["--build-provider-profile", target.providerProfile]
              : []),
            ...(target.model ? ["--build-base-model", target.model] : []),
            "--mode",
            "build",
            "--access",
            "workspace",
            "--format",
            "result-json",
            "--timeout",
            String(timeoutSec),
            "--extra-instructions",
            "Bare git worktree without node_modules: do not execute npm, pnpm, npx, node, tsc, eslint, git, or test commands.",
            "--prompt",
            "-",
          ];

    const effectiveEnv: Record<string, string> = {
      TIRION_MEMORY_ENABLED: "false",
      TIRION_MEMORY_AUTO_SAVE: "false",
      ...target.modelEnv,
    };
    if (useEnvProviderProfile) {
      effectiveEnv.TIRION_BUILD_PROVIDER_PROFILE = "ollama";
      delete effectiveEnv.NVIDIA_API_KEY;
    } else {
      delete effectiveEnv.TIRION_BUILD_PROVIDER_PROFILE;
    }

    const idSuffix = targetIndex > 0 ? `-fallback-${targetIndex}` : "";
    const profile = createShellSubagentProfile({
      id: `edison-tirion-${req.issue.key}${idSuffix}`,
      name: "Edison Tirion Fixer",
      command: this.command,
      args,
      cwd: req.worktree,
      env: effectiveEnv,
      timeoutMs: this.timeoutMs,
    });

    const sandbox = new LocalSandbox({
      mode: "local",
      root: req.worktree,
      inheritEnv: false,
    });

    const session = await this.supervisor.start({
      task: prompt,
      stdin: prompt,
      profile,
      sandbox,
      cwd: req.worktree,
      timeoutMs: this.timeoutMs,
      parent: { agentId: "edison" },
    });

    const finished = await this.supervisor.wait(session.id);
    const stdout = finished.result?.stdout ?? "";
    const stderr = finished.result?.stderr ?? "";
    const { parsed, costUsd } = parseTirionResultJson(
      stdout,
      target.fallbackRateUsdPer1MTokens
    );

    const exitOk =
      finished.status === "succeeded" &&
      (finished.result?.exitCode ?? 1) === 0 &&
      (parsed?.outcome?.status ?? "completed") === "completed";

    return {
      ok: exitOk,
      summary:
        parsed?.final_text?.trim() ||
        (exitOk
          ? `Tirion completed fix for ${req.issue.key}`
          : stderr.trim().slice(-1200) || `Tirion exited with status ${finished.status}`),
      costUsd,
      providerProfile: target.providerProfile,
      model: target.model,
      ...(parsed?.session_id ? { sessionId: parsed.session_id } : {}),
      ...(parsed?.usage?.turn?.input_tokens !== undefined
        ? { inputTokens: parsed.usage.turn.input_tokens }
        : {}),
      ...(parsed?.usage?.turn?.output_tokens !== undefined
        ? { outputTokens: parsed.usage.turn.output_tokens }
        : {}),
      ...(parsed?.vortex?.phase ? { vortexPhase: parsed.vortex.phase } : {}),
    };
  }

  private async runTargetSafe(
    req: {
      issue: SonarIssue;
      worktree: string;
      attempt: number;
      feedback?: string;
    },
    target: ResolvedTirionTarget,
    prompt: string,
    targetIndex: number
  ): Promise<FixerResult> {
    try {
      return await this.runTarget(req, target, prompt, targetIndex);
    } catch (err) {
      return {
        ok: false,
        summary: err instanceof Error ? err.message : String(err),
        costUsd: 0,
        providerProfile: target.providerProfile,
        model: target.model,
      };
    }
  }

  async fix(req: {
    issue: SonarIssue;
    worktree: string;
    attempt: number;
    feedback?: string;
  }): Promise<FixerResult> {
    const prompt = buildTirionPrompt(req.issue, req.attempt, req.worktree, req.feedback);
    const startIdx = this.stickyFallback ? this.activeTargetIndex : 0;
    const attemptOrder = this.buildAttemptOrder(startIdx);
    const firstTarget = this.targetAt(startIdx);
    let totalCost = 0;
    let firstFailureReason = "";
    let lastResult: FixerResult | undefined;

    for (let stepIdx = 0; stepIdx < attemptOrder.length; stepIdx += 1) {
      const idx = attemptOrder[stepIdx]!;
      const target = this.targetAt(idx);
      if (stepIdx > 0 && lastResult) {
        const prevIdx = attemptOrder[stepIdx - 1]!;
        const prevTarget = this.targetAt(prevIdx);
        const reason = lastResult.summary || "Primary Tirion provider failed";
        if (!firstFailureReason) {
          firstFailureReason = reason;
        }
        const fromLabel = formatTargetLabel(prevTarget);
        const toLabel = formatTargetLabel(target);
        console.error(
          `[vegapunk tirion] Target (${fromLabel}) failed for ${req.issue.key} attempt ${req.attempt}: ${reason}. Switching automatically to (${toLabel}).`
        );
        if (this.stickyFallback) {
          this.activeTargetIndex = idx;
        }
        this.onFallback?.({
          issueKey: req.issue.key,
          attempt: req.attempt,
          fromProvider: prevTarget.providerProfile,
          fromModel: prevTarget.model,
          fromLabel: prevTarget.label,
          toProvider: target.providerProfile,
          toModel: target.model,
          toLabel: target.label,
          reason,
        });
      }

      const result = await this.runTargetSafe(req, target, prompt, idx);
      totalCost += result.costUsd ?? 0;
      lastResult = result;

      if (result.ok) {
        const usedFallback = idx > 0;
        const switchedThisCall = stepIdx > 0;
        const summary = switchedThisCall
          ? `[fallback ${formatTargetLabel(firstTarget)} -> ${formatTargetLabel(target)}: ${firstFailureReason}] ${result.summary}`
          : result.summary;
        return {
          ...result,
          costUsd: Number(totalCost.toFixed(6)),
          ...(usedFallback ? { usedFallback: true } : {}),
          summary,
        };
      }
    }

    const lastIdx = attemptOrder[attemptOrder.length - 1] ?? startIdx;
    const lastTarget = this.targetAt(lastIdx);
    const fallbackSummary =
      firstFailureReason && this.targets.length > 1 && lastResult
        ? `[fallback ${formatTargetLabel(firstTarget)} -> ${formatTargetLabel(lastTarget)}: ${firstFailureReason}] ${lastResult.summary}`
        : lastResult?.summary ?? "All Tirion targets failed";
    return {
      ...(lastResult ?? {
        ok: false,
        summary: fallbackSummary,
        costUsd: 0,
      }),
      costUsd: Number(totalCost.toFixed(6)),
      ...(startIdx > 0 || this.targets.length > 1 ? { usedFallback: this.activeTargetIndex > 0 } : {}),
      summary: fallbackSummary,
    };
  }
}

/** Strips SCM/Sonar tokens so Tirion only ever receives model-related env vars. */
function filterSafeModelEnv(env: Record<string, string>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (/GITHUB|GH_TOKEN|SONAR|TOKEN/i.test(k) && !/API_KEY/i.test(k)) {
      continue;
    }
    safe[k] = v;
  }
  return safe;
}
