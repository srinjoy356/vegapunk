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

export interface TirionFixerOptions {
  stateDir: string;
  command?: string;
  baseArgs?: readonly string[];
  timeoutMs?: number;
  supervisorId?: string;
  /** Optional Tirion Build model slug passed via `--build-base-model`. */
  model?: string;
  /** Optional Tirion provider profile passed via `--build-provider-profile`. */
  providerProfile?: string;
  /** Optional model-provider-only env vars; GitHub/Sonar tokens are never forwarded. */
  modelEnv?: Record<string, string>;
  /** Estimated USD per 1M input/output tokens when provider returns null micros. */
  fallbackRateUsdPer1MTokens?: number;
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
    "- Avoid ESLint-forbidden `void` expressions on ignored promises, and keep regex literal closing `/` delimiters intact.",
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

/**
 * Edison — FixerPort implementation that supervises headless Tirion CLI runs
 * via Omega's SubagentSupervisor + LocalSandbox(inheritEnv: false).
 */
export class TirionFixerAdapter implements FixerPort {
  private readonly command: string;
  private readonly baseArgs: readonly string[];
  private readonly timeoutMs: number;
  private readonly model?: string;
  private readonly providerProfile?: string;
  private readonly modelEnv: Record<string, string>;
  private readonly fallbackRateUsdPer1MTokens: number;
  private readonly supervisor: SubagentSupervisor;

  constructor(options: TirionFixerOptions) {
    this.command = options.command ?? "tirion";
    this.baseArgs = options.baseArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIRION_TIMEOUT_MS;
    this.model = options.model;
    this.providerProfile = options.providerProfile;
    this.modelEnv = filterSafeModelEnv(options.modelEnv ?? {});
    this.fallbackRateUsdPer1MTokens = options.fallbackRateUsdPer1MTokens ?? 0.5;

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

  /** Marks any in-flight Tirion sessions from a dead daemon process as failed. */
  async sweepStaleSessions(
    reason = "Previous Vegapunk daemon exited unexpectedly"
  ): Promise<readonly SubagentSessionRecord[]> {
    return this.supervisor.sweepStaleSessions(reason);
  }

  dispose(): void {
    this.supervisor.dispose();
  }

  async fix(req: {
    issue: SonarIssue;
    worktree: string;
    attempt: number;
    feedback?: string;
  }): Promise<FixerResult> {
    const timeoutSec = Math.max(30, Math.floor(this.timeoutMs / 1000));
    const prompt = buildTirionPrompt(req.issue, req.attempt, req.worktree, req.feedback);

    const useEnvProviderProfile = this.providerProfile === "ollama";
    const args =
      this.baseArgs.length > 0
        ? [...this.baseArgs]
        : [
            "-C",
            req.worktree,
            ...(this.providerProfile && !useEnvProviderProfile
              ? ["--build-provider-profile", this.providerProfile]
              : []),
            ...(this.model ? ["--build-base-model", this.model] : []),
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

    const effectiveEnv =
      useEnvProviderProfile && !this.modelEnv.TIRION_BUILD_PROVIDER_PROFILE
        ? { ...this.modelEnv, TIRION_BUILD_PROVIDER_PROFILE: "ollama" }
        : this.modelEnv;

    const profile = createShellSubagentProfile({
      id: `edison-tirion-${req.issue.key}`,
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
      this.fallbackRateUsdPer1MTokens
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
