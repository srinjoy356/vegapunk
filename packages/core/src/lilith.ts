import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ModelProvider } from "@future-agi/omega-core";
import type { Gate, GateContext, GateResult } from "@vegapunk/contract";
import { runReadOnlyOmegaPrompt } from "./shaka.js";

const execFileAsync = promisify(execFile);

export const LILITH_GATE_ID = "adversarial_check";
const MAX_DIFF_CHARS_FOR_LLM = 8_000;

interface DiffRule {
  readonly label: string;
  readonly pattern: RegExp;
}

const ADVERSARIAL_DIFF_RULES: readonly DiffRule[] = [
  { label: "Introduced hardcoded GitHub token pattern", pattern: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9_]{12,}/ },
  { label: "Introduced hardcoded GitHub fine-grained PAT pattern", pattern: /\bgithub_pat_[A-Za-z0-9_]{16,}/ },
  { label: "Introduced hardcoded NVIDIA API key pattern", pattern: /\bnvapi-[A-Za-z0-9_-]{12,}/ },
  { label: "Introduced PEM private key header", pattern: /-----BEGIN [A-Z ]{1,32}PRIVATE KEY-----/ },
  { label: "Introduced SonarQube NOSONAR suppression", pattern: /\bNOSONAR\b/ },
  { label: "Introduced eslint-disable suppression", pattern: /\beslint-disable(?:-next-line|-line)?\b/ },
  { label: "Introduced TypeScript diagnostic suppression", pattern: /@ts-(?:ignore|nocheck|expect-error)\b/ },
  { label: "Introduced skipped or focused test modifier", pattern: /\b(?:it|describe|test)\.(?:skip|only)\s*\(/ },
  { label: "Introduced dynamic eval/Function execution", pattern: /\b(?:eval\s*\(|new\s+Function\s*\()/ },
];

const LILITH_SYSTEM_PROMPT = [
  "You are Lilith (Vegapunk-02), the adversarial red-team reviewer for Night Shift.",
  "Inspect the issue metadata and unified git diff for subtle logic regressions, broken boundary conditions, off-by-one loop bugs, security flaws, or silent error swallowing.",
  'Respond with ONLY a compact JSON object: {"verdict":"PASS"|"BLOCK"|"UNSURE","risks":["..."],"summary":"one concise sentence"}.',
  'Use "BLOCK" ONLY for concrete, provable bugs or security flaws directly visible in the diff; use "UNSURE" for ambiguous edge cases; otherwise "PASS".',
].join(" ");

export interface LilithGateOptions {
  /** Optional injected Omega ModelProvider (useful in tests or custom providers). */
  provider?: ModelProvider;
  /** NVIDIA NIM / OpenAI-compatible credentials for adversarial LLM review. */
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Optional fixed diff override for deterministic testing without git worktrees. */
  diffOverride?: string;
}

export interface LilithDiffAudit {
  ok: boolean;
  addedLineCount: number;
  findings: string[];
}

/**
 * Scans added lines in a unified diff for bypasses, suppressed checks, leaked secrets,
 * or test-weakening patterns without invoking external commands.
 */
export function auditDiffDeterministically(diffText: string): LilithDiffAudit {
  const findings: string[] = [];
  const seenLabels = new Set<string>();
  let addedLineCount = 0;

  for (const line of diffText.split(/\r?\n/)) {
    if (!line.startsWith("+") || line.startsWith("+++")) {
      continue;
    }
    addedLineCount += 1;
    const added = line.slice(1);
    for (const rule of ADVERSARIAL_DIFF_RULES) {
      if (!seenLabels.has(rule.label) && rule.pattern.test(added)) {
        seenLabels.add(rule.label);
        findings.push(rule.label);
      }
    }
  }

  return { ok: findings.length === 0, addedLineCount, findings };
}

async function runGitStdout(worktree: string, args: readonly string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", worktree, ...args], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

/** Reads either uncommitted worktree diff or the committed head-vs-parent diff (after vp_commit_push). */
export async function readWorktreeUnifiedDiff(
  worktree: string
): Promise<{ diff: string; inspected: boolean }> {
  if (!worktree || !existsSync(join(worktree, ".git"))) {
    return { diff: "", inspected: false };
  }

  const status = await runGitStdout(worktree, ["status", "--porcelain"]);
  if (status && status.trim().length > 0) {
    const uncommitted = await runGitStdout(worktree, ["diff", "-U15", "--no-color", "HEAD"]);
    if (uncommitted !== null) {
      return { diff: uncommitted, inspected: true };
    }
  }

  const hasParent = await runGitStdout(worktree, ["rev-parse", "--verify", "HEAD~1"]);
  if (hasParent !== null) {
    const committed = await runGitStdout(worktree, ["diff", "-U15", "--no-color", "HEAD~1..HEAD"]);
    if (committed !== null) {
      return { diff: committed, inspected: true };
    }
  }

  return { diff: "", inspected: true };
}

interface ParsedLilithVerdict {
  verdict: "PASS" | "BLOCK" | "UNSURE";
  risks: string[];
  summary: string;
}

function parseLilithVerdict(raw: string): ParsedLilithVerdict | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const rawVerdict = typeof parsed.verdict === "string" ? parsed.verdict.trim().toUpperCase() : "";
    if (rawVerdict !== "PASS" && rawVerdict !== "BLOCK" && rawVerdict !== "UNSURE") {
      return null;
    }
    const risks = Array.isArray(parsed.risks)
      ? parsed.risks.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
      : [];
    const summary =
      typeof parsed.summary === "string" && parsed.summary.trim().length > 0
        ? parsed.summary.trim()
        : "Adversarial review completed.";
    return { verdict: rawVerdict, risks, summary };
  } catch {
    return null;
  }
}

/**
 * Lilith — Adversarial Defense Gate (`adversarial_check`).
 * Runs deterministic diff-hygiene checks first (always enforced offline), then optional
 * read-only Omega LLM red-team review (`tools: []`) when credentials/provider are available.
 */
export class LilithAdversarialGate implements Gate {
  readonly id = LILITH_GATE_ID;
  private readonly options: LilithGateOptions;

  constructor(options: LilithGateOptions = {}) {
    this.options = options;
  }

  async run(ctx: GateContext): Promise<GateResult> {
    const { diff, inspected } =
      this.options.diffOverride !== undefined
        ? { diff: this.options.diffOverride, inspected: true }
        : await readWorktreeUnifiedDiff(ctx.worktree);

    const audit = auditDiffDeterministically(diff);
    if (!audit.ok) {
      return {
        gateId: LILITH_GATE_ID,
        status: "fail",
        reason: `Lilith blocked unsafe diff patterns: ${audit.findings.join("; ")}`,
        evidence: {
          stage: "deterministic",
          findings: audit.findings,
          addedLineCount: audit.addedLineCount,
          inspected,
        },
      };
    }

    if (diff.trim().length > 0 && (this.options.provider || this.options.apiKey)) {
      const clippedDiff =
        diff.length > MAX_DIFF_CHARS_FOR_LLM
          ? `${diff.slice(0, MAX_DIFF_CHARS_FOR_LLM)}\n... [truncated]`
          : diff;
      const prompt = [
        `Issue: ${ctx.issue.key} (${ctx.issue.rule}, ${ctx.issue.type}, ${ctx.issue.severity})`,
        `File: ${ctx.issue.file}${ctx.issue.line ? `:${ctx.issue.line}` : ""}`,
        `Message: ${ctx.issue.message}`,
        "",
        "Unified diff:",
        clippedDiff,
      ].join("\n");

      const raw = await runReadOnlyOmegaPrompt({
        id: "lilith-nvidia",
        workflowId: "vegapunk-lilith-redteam-v1",
        workflowName: "Lilith Adversarial Diff Review",
        agentId: "lilith-redteam",
        agentName: "Lilith",
        instructions: LILITH_SYSTEM_PROMPT,
        prompt,
        provider: this.options.provider,
        apiKey: this.options.apiKey,
        model: this.options.model,
        baseUrl: this.options.baseUrl,
        timeoutMs: this.options.timeoutMs ?? 15_000,
        temperature: 0.1,
      });

      const parsed = raw ? parseLilithVerdict(raw) : null;
      if (parsed?.verdict === "BLOCK") {
        const details = parsed.risks.length > 0 ? parsed.risks.join("; ") : parsed.summary;
        return {
          gateId: LILITH_GATE_ID,
          status: "inconclusive",
          reason: `Lilith red-team opinion flagged potential risk (requires human review): ${details}`,
          evidence: {
            stage: "omega_redteam",
            verdict: parsed.verdict,
            risks: parsed.risks,
            summary: parsed.summary,
            addedLineCount: audit.addedLineCount,
          },
        };
      }
      if (parsed?.verdict === "PASS") {
        return {
          gateId: LILITH_GATE_ID,
          status: "pass",
          reason: `Lilith adversarial check passed (${audit.addedLineCount} added lines reviewed): ${parsed.summary}`,
          evidence: {
            stage: "omega_redteam",
            verdict: parsed.verdict,
            addedLineCount: audit.addedLineCount,
            llmReviewed: true,
            inspected,
          },
        };
      }
      return {
        gateId: LILITH_GATE_ID,
        status: "inconclusive",
        reason:
          parsed?.verdict === "UNSURE"
            ? `Lilith flagged ambiguous risk: ${parsed.summary}`
            : "Lilith red-team LLM review errored or returned unparseable output",
        evidence: {
          stage: "omega_redteam",
          verdict: parsed?.verdict ?? "ERROR",
          risks: parsed?.risks ?? [],
          summary: parsed?.summary ?? "LLM check failed cleanly without pass",
          addedLineCount: audit.addedLineCount,
          inspected,
        },
      };
    }

    return {
      gateId: LILITH_GATE_ID,
      status: "pass",
      reason: inspected
        ? `Lilith deterministic adversarial check passed (${audit.addedLineCount} added lines clean)`
        : "Lilith deterministic adversarial check passed (synthetic shift)",
      evidence: {
        stage: "deterministic",
        addedLineCount: audit.addedLineCount,
        llmReviewed: false,
        inspected,
      },
    };
  }
}
