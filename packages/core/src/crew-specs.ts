import {
  ToolRegistry,
  effectiveAgentTools,
  type AgentSpec,
  type JsonObject,
  type ToolDefinition,
  type ToolExecutionContext,
} from "@future-agi/omega-core";
import type { AgentName } from "@vegapunk/contract";

export type SatelliteAgentId = Exclude<AgentName, "system">;

export interface SatelliteRoleProfile {
  id: SatelliteAgentId;
  name: string;
  title: string;
  kind: "llm+deterministic" | "deterministic";
  allowedTools: readonly string[];
  handoffs: readonly SatelliteAgentId[];
  instructions: string;
}

export const SATELLITE_ROLE_PROFILES: readonly SatelliteRoleProfile[] = [
  {
    id: "shaka",
    name: "Shaka (Vegapunk-01)",
    title: "Chief Triage & Disposition Officer",
    kind: "llm+deterministic",
    allowedTools: ["vp_claim", "vp_explain_decision"],
    handoffs: ["edison", "york"],
    instructions:
      "Rank open Sonar issues by measured debt minutes per dollar, skip test/fixture paths and decayed Omega memory conflicts, and write audit rationales without holding code-edit or merge tools.",
  },
  {
    id: "edison",
    name: "Edison (Vegapunk-03)",
    title: "Headless Code Fixer",
    kind: "llm+deterministic",
    allowedTools: ["vp_prepare_wt", "vp_fix"],
    handoffs: ["pythagoras"],
    instructions:
      "Prepare isolated git worktrees and invoke Tirion CLI to repair scoped issues. Cannot verify tests or open/merge PRs.",
  },
  {
    id: "pythagoras",
    name: "Pythagoras (Vegapunk-04)",
    title: "Verification & Gate Scientist",
    kind: "llm+deterministic",
    allowedTools: [
      "vp_local_checks",
      "vp_sonar_gate",
      "vp_synthesize_feedback",
    ],
    handoffs: ["edison", "lilith", "atlas", "shaka"],
    instructions:
      "Execute offline Docker tests, enforce scope limits, poll SonarCloud PR gates, record persistent rule conflicts, and synthesize concise failure feedback for Edison.",
  },
  {
    id: "lilith",
    name: "Lilith (Vegapunk-02)",
    title: "Adversarial Red-Team Gate",
    kind: "llm+deterministic",
    allowedTools: ["vp_adversarial_check"],
    handoffs: ["york", "shaka"],
    instructions:
      "Scan diffs deterministically for suppressions/secrets/evals and optionally run read-only LLM adversarial inspection; agent errors fail-closed to inconclusive.",
  },
  {
    id: "york",
    name: "York (Vegapunk-06)",
    title: "Governor & Policy Controller",
    kind: "deterministic",
    allowedTools: ["vp_decide", "vp_record"],
    handoffs: ["atlas", "shaka"],
    instructions:
      "Deterministic budget, run-count, wall-clock, kill-switch, and policy decide() enforcement. Zero LLM control.",
  },
  {
    id: "atlas",
    name: "Atlas (Vegapunk-05)",
    title: "Mainland Merge & Patrol Enforcer",
    kind: "deterministic",
    allowedTools: ["vp_commit_push", "vp_open_pr", "vp_merge_or_queue", "vp_patrol_main"],
    handoffs: [],
    instructions:
      "Push verified branches, open evidence-backed PRs, merge only when authorized by deterministic decision, patrol main, and revert regressions.",
  },
];

export const ALL_VEGAPUNK_STEP_TOOLS: readonly string[] = Array.from(
  new Set(SATELLITE_ROLE_PROFILES.flatMap((p) => p.allowedTools))
);

/** Builds `@future-agi/omega-core` `AgentSpec` declarations for all 6 Vegapunk satellites. */
export function buildVegapunkAgentSpecs(
  modelId = "nvidia/nemotron-3.5-lightning-30b-a3b"
): AgentSpec[] {
  return SATELLITE_ROLE_PROFILES.map((profile) => ({
    id: profile.id,
    name: profile.name,
    model: modelId,
    instructions: profile.instructions,
    tools: [...profile.allowedTools],
    handoffs: [...profile.handoffs],
    temperature: profile.id === "edison" ? 0.2 : 0.1,
  }));
}

export class UnauthorizedSatelliteToolError extends Error {
  readonly agentId: SatelliteAgentId;
  readonly toolName: string;

  constructor(agentId: SatelliteAgentId, toolName: string, allowed: readonly string[]) {
    super(
      `Satellite '${agentId}' is not permitted to invoke tool '${toolName}'. Allowed: [${allowed.join(", ")}]`
    );
    this.name = "UnauthorizedSatelliteToolError";
    this.agentId = agentId;
    this.toolName = toolName;
  }
}

export interface ScopedSatelliteRegistry {
  readonly profile: SatelliteRoleProfile;
  readonly spec: AgentSpec;
  readonly effectiveTools: readonly string[];
  readonly registry: ToolRegistry;
  registerTool(t: ToolDefinition): void;
  assertAllowed(toolName: string): void;
}

/**
 * Runtime-enforced per-satellite tool registry backed by `@future-agi/omega-core`'s `effectiveAgentTools`
 * and `ToolRegistry({ toolErrors: "raise" })`. Every step executes inside its owning satellite's isolated registry.
 */
export class VegapunkSatelliteRuntime {
  private readonly scopes = new Map<SatelliteAgentId, ScopedSatelliteRegistry>();

  constructor(modelId = "nvidia/nemotron-3.5-lightning-30b-a3b") {
    const specs = buildVegapunkAgentSpecs(modelId);
    for (const profile of SATELLITE_ROLE_PROFILES) {
      const spec = specs.find((s) => s.id === profile.id)!;
      const computed = effectiveAgentTools(spec, [...ALL_VEGAPUNK_STEP_TOOLS]);
      const effectiveTools = computed.tools ?? [...profile.allowedTools];
      const allowedSet = new Set(effectiveTools);
      const registry = new ToolRegistry({ toolErrors: "raise" });

      this.scopes.set(profile.id, {
        profile,
        spec,
        effectiveTools,
        registry,
        registerTool: (t: ToolDefinition) => {
          if (!allowedSet.has(t.name)) {
            throw new UnauthorizedSatelliteToolError(profile.id, t.name, effectiveTools);
          }
          registry.register(t);
        },
        assertAllowed: (toolName: string) => {
          if (!allowedSet.has(toolName) || !registry.get(toolName)) {
            throw new UnauthorizedSatelliteToolError(profile.id, toolName, effectiveTools);
          }
        },
      });
    }
  }

  getScope(agentId: SatelliteAgentId): ScopedSatelliteRegistry {
    const scope = this.scopes.get(agentId);
    if (!scope) {
      throw new Error(`Unknown Vegapunk satellite '${agentId}'`);
    }
    return scope;
  }

  registerStepTool(agentId: SatelliteAgentId, t: ToolDefinition): void {
    this.getScope(agentId).registerTool(t);
  }

  async invoke<TOut = unknown>(
    agentId: SatelliteAgentId,
    toolName: string,
    rawArgs: Record<string, unknown>
  ): Promise<TOut> {
    const scope = this.getScope(agentId);
    scope.assertAllowed(toolName);
    const context = { agentId, sessionId: `vp-${agentId}` } as unknown as ToolExecutionContext;
    const result = await scope.registry.execute(toolName, rawArgs as JsonObject, context);
    if (!result.ok) {
      throw new Error(result.error ?? `Tool ${toolName} failed inside ${agentId}`);
    }
    return result.content as TOut;
  }

  summarizeContracts(): Array<{
    agentId: SatelliteAgentId;
    kind: SatelliteRoleProfile["kind"];
    tools: readonly string[];
    handoffs: readonly SatelliteAgentId[];
  }> {
    return SATELLITE_ROLE_PROFILES.map((p) => {
      const scope = this.getScope(p.id);
      return {
        agentId: p.id,
        kind: p.kind,
        tools: scope.effectiveTools,
        handoffs: p.handoffs,
      };
    });
  }
}
