import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { echoModel } from "@future-agi/omega-core";
import {
  FakePortInRealShiftError,
  type Gate,
  type Policy,
  type SonarIssue,
} from "@vegapunk/contract";
import { readHeartbeat, readLedger } from "@vegapunk/ledger";
import { createFakePorts, createShowcaseFakePorts } from "@vegapunk/testing";
import {
  LilithAdversarialGate,
  LockHeldError,
  TirionFixerAdapter,
  UnauthorizedSatelliteToolError,
  VegapunkDaemon,
  VegapunkOmegaMemory,
  VegapunkSatelliteRuntime,
  YorkGovernor,
  acquirePidLock,
  assessCiFailureOrigin,
  auditDiffDeterministically,
  buildCiFailureFeedback,
  buildPastMistakeFeedback,
  buildTirionPrompt,
  explainDecisionWithShaka,
  explainDecisionWithShakaDetailed,
  extractErrorLineSnippets,
  formatPrBody,
  generateSatelliteNotesWithOmega,
  isTestOrFixturePath,
  normalizeModifiedWorktreeFiles,
  parseCiReferencedFiles,
  parseTirionResultJson,
  readWorktreeUnifiedDiff,
  reconstructIssueFromLedger,
  releasePidLock,
  runWithWatchdog,
  selectBatch,
  selectBatchWithReport,
  synthesizePythagorasFeedbackWithOmega,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      rmSync(d, { recursive: true, force: true });
    }
  }
});

const TEST_POLICY: Policy = {
  version: 1,
  shiftHours: 8,
  maxIssues: 20,
  concurrency: 2,
  autoMerge: true,
  maxChangedLines: 40,
  neverAutoMerge: ["VULNERABILITY", "SECURITY_HOTSPOT"],
  budget: {
    maxUsd: 1,
    maxTirionRuns: 5,
    tirionTimeoutMs: 10_000,
  },
  patrol: {
    pollMs: 10,
  },
};

describe("core: YorkGovernor", () => {
  it("enforces USD cap, Tirion run cap, wall-clock window, kill switch, and persists across reload", () => {
    const stateDir = makeTempDir("vp-york-");
    const t0 = new Date("2026-12-17T22:00:00+05:30");
    const york = YorkGovernor.open(stateDir, "s1", TEST_POLICY, t0);

    expect(york.canContinue(t0)).toBe(true);
    york.recordFixerRun(0.4, t0);
    expect(york.snapshot(t0).tirionRuns).toBe(1);

    // Reload from disk
    const york2 = YorkGovernor.open(stateDir, "s1", TEST_POLICY, t0);
    expect(york2.snapshot(t0).usdSpent).toBeCloseTo(0.4);

    // Exhaust USD
    const snap = york2.recordFixerRun(0.65, t0);
    expect(snap.exhausted).toBe(true);
    expect(york2.canRunFixer(t0)).toBe(false);
    expect(snap.stoppedReason).toMatch(/USD budget exhausted/);

    // Wall-clock expiry on fresh shift
    const stateDir2 = makeTempDir("vp-york-time-");
    const yorkTime = YorkGovernor.open(stateDir2, "s2", TEST_POLICY, t0);
    const later = new Date(t0.getTime() + 9 * 3_600_000);
    expect(yorkTime.canContinue(later)).toBe(false);
    expect(yorkTime.snapshot(later).stoppedReason).toMatch(/Shift window ended/);

    // Manual kill switch
    const stateDir3 = makeTempDir("vp-york-kill-");
    const yorkKill = YorkGovernor.open(stateDir3, "s3", TEST_POLICY, t0);
    yorkKill.triggerKillSwitch("operator emergency stop", t0);
    expect(yorkKill.canContinue(t0)).toBe(false);
    expect(yorkKill.snapshot(t0).stoppedReason).toBe("operator emergency stop");
  });
});

describe("core: Shaka triage & PR formatting", () => {
  const issues: SonarIssue[] = [
    {
      key: "A1",
      rule: "ts:S1",
      type: "CODE_SMELL",
      severity: "MINOR",
      file: "a.ts",
      message: "minor",
      effortMinutes: 5,
    },
    {
      key: "B1",
      rule: "ts:S2",
      type: "BUG",
      severity: "CRITICAL",
      file: "b.ts",
      message: "crit",
      effortMinutes: 20,
    },
    {
      key: "C1",
      rule: "ts:S3",
      type: "BUG",
      severity: "CRITICAL",
      file: "c.ts",
      message: "crit quick",
      effortMinutes: 10,
    },
  ];

  it("prioritizes by severity then effortMinutes and excludes handled keys", () => {
    const batch = selectBatch(issues, new Set(["B1"]), 5);
    expect(batch.map((i) => i.key)).toEqual(["C1", "A1"]);
  });

  it("formats PR body with required trailers and optional Shaka rationale", () => {
    const body = formatPrBody({
      issue: issues[0]!,
      shiftId: "s1217",
      fixSummary: "Removed dead variable",
      rationale: "All gates passed with zero regression.",
    });
    expect(body).toContain("Vegapunk-Issue: A1");
    expect(body).toContain("Vegapunk-Shift: s1217");
    expect(body).toContain("### Shaka Rationale");
    expect(body).toContain("All gates passed with zero regression.");
  });

  it("explains fixed decisions via Omega agentStep(tools:[]) and falls back safely", async () => {
    const issue = issues[0]!;
    const decision = { decision: "MERGE" as const, reasons: ["All gates passed"] };
    const gateResults = [
      { gateId: "tests_green", status: "pass" as const, reason: "42/42", evidence: {} },
    ];

    const deterministic = await explainDecisionWithShaka({
      issue,
      gateResults,
      decision,
    });
    expect(deterministic).toContain("A1");
    expect(deterministic).toContain("MERGE");

    const omegaReply = await explainDecisionWithShaka({
      issue,
      gateResults,
      decision,
      provider: echoModel("shaka-echo"),
    });
    expect(omegaReply).toContain("Echo:");
    expect(omegaReply).toContain("Fixed Decision: MERGE");

    const failingProvider = {
      ...echoModel("shaka-fail"),
      async generate(): Promise<never> {
        throw new Error("provider unavailable");
      },
    };
    const safeFallback = await explainDecisionWithShaka({
      issue,
      gateResults,
      decision,
      provider: failingProvider,
    });
    expect(safeFallback).toContain("A1");
    expect(safeFallback).toContain("1/1 gates passed");
  });

  it("generates Omega satellite flavor lines with tools:[] and safely ignores malformed output", async () => {
    const stats = {
      shiftId: "s-quip",
      attempted: 4,
      merged: 3,
      needsHuman: 1,
      rejected: 0,
      rolledBack: 0,
      crashes: 1,
      debtMinutesBurned: 30,
      costUsd: 0.12,
    };

    expect(await generateSatelliteNotesWithOmega(stats)).toEqual({});
    // echoModel echoes prompt text which may contain JSON — ensure non-JSON provider returns {}
    expect(
      await generateSatelliteNotesWithOmega(stats, {
        provider: {
          ...echoModel("non-json"),
          async generate() {
            return {
              content: "plain text without braces",
            };
          },
        },
      })
    ).toEqual({});

    const validNotes = await generateSatelliteNotesWithOmega(stats, {
      provider: {
        ...echoModel("json-notes"),
        async generate() {
          return {
            content: JSON.stringify({
              shaka: "3/4 merged cleanly under deterministic gates.",
              york: "Spent $0.12 clearing 30m debt.",
            }),
          };
        },
      },
    });
    expect(validNotes.shaka).toContain("3/4 merged");
    expect(validNotes.york).toContain("$0.12");
  });
});

describe("core: PID lock", () => {
  it("detects stale dead PID lock and refuses live lock", () => {
    const dir = makeTempDir("vp-lock-");
    const lockPath = join(dir, "shift.pid.lock");

    // Write a lock pointing to a guaranteed-dead PID
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999999,
        shiftId: "old-shift",
        startedAt: "2026-12-17T01:00:00Z",
      }),
      "utf8"
    );

    const acq = acquirePidLock(lockPath, "new-shift");
    expect(acq.recoveredFromCrash).toBe(true);
    expect(acq.previousPid).toBe(999999);
    expect(acq.previousShiftId).toBe("old-shift");

    // Acquiring with a different live PID inside lock throws LockHeldError
    // Simulate another live process by writing parent PID (process.ppid)
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.ppid,
        shiftId: "other-shift",
        startedAt: "2026-12-17T01:00:00Z",
      }),
      "utf8"
    );
    expect(() => acquirePidLock(lockPath, "third-shift")).toThrow(LockHeldError);

    // Restore own lock and release cleanly
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        shiftId: "new-shift",
        startedAt: "2026-12-17T01:00:00Z",
      }),
      "utf8"
    );
    releasePidLock(lockPath);
  });
});

describe("core: TirionFixerAdapter (Edison)", () => {
  it("builds prompt, parses result-json with micros and token fallback", () => {
    const prompt = buildTirionPrompt(
      {
        key: "S1",
        rule: "ts:S1481",
        type: "CODE_SMELL",
        severity: "MINOR",
        file: "src/a.ts",
        line: 10,
        message: "unused var",
        effortMinutes: 5,
      },
      1,
      "/tmp/wt-s1"
    );
    expect(prompt).toContain("/tmp/wt-s1/src/a.ts:10");
    expect(prompt).toContain("Worktree path");
    expect(prompt).toContain("ES2018");
    expect(prompt).toContain("(?>...)");

    const fromMicros = parseTirionResultJson(
      JSON.stringify({
        outcome: { status: "completed" },
        usage: { turn: { input_tokens: 1000, output_tokens: 200, estimated_usd_micros: 12500 } },
      })
    );
    expect(fromMicros.costUsd).toBeCloseTo(0.0125);

    const fromTokens = parseTirionResultJson(
      JSON.stringify({
        outcome: { status: "completed" },
        usage: { turn: { input_tokens: 1_000_000, output_tokens: 0, estimated_usd_micros: null } },
      }),
      0.5
    );
    expect(fromTokens.costUsd).toBeCloseTo(0.5);
  });

  it("supervises CLI worker in LocalSandbox(inheritEnv:false) without leaking GitHub/Sonar tokens", async () => {
    const dir = makeTempDir("vp-edison-");
    const wt = makeTempDir("vp-edison-wt-");
    const fakeCli = join(dir, "mock-tirion.mjs");
    writeFileSync(
      fakeCli,
      `
      import { readFileSync } from "node:fs";
      const prompt = readFileSync(0, "utf8");
      const leakedGithub = Boolean(process.env.GITHUB_TOKEN);
      const leakedSonar = Boolean(process.env.SONAR_TOKEN);
      const hasNvidia = Boolean(process.env.NVIDIA_API_KEY);
      process.stdout.write(JSON.stringify({
        schema_version: 1,
        session_id: "sess_mock_1",
        outcome: { status: "completed" },
        final_text: "prompt=" + prompt.split("\\n")[0] + " gh=" + leakedGithub + " sonar=" + leakedSonar + " nvidia=" + hasNvidia,
        usage: { turn: { input_tokens: 500, output_tokens: 50, estimated_usd_micros: 2000 } },
        vortex: { phase: "unavailable" }
      }));
      `,
      "utf8"
    );

    const prevGh = process.env.GITHUB_TOKEN;
    const prevSonar = process.env.SONAR_TOKEN;
    process.env.GITHUB_TOKEN = "ghp_secret_should_not_leak";
    process.env.SONAR_TOKEN = "sqp_secret_should_not_leak";

    try {
      const adapter = new TirionFixerAdapter({
        stateDir: dir,
        command: process.execPath,
        baseArgs: [fakeCli],
        modelEnv: {
          NVIDIA_API_KEY: "nvapi-only-model-key",
          GITHUB_TOKEN: "should-be-stripped",
        },
        timeoutMs: 10_000,
      });

      const res = await adapter.fix({
        issue: {
          key: "VP-42",
          rule: "ts:S1481",
          type: "CODE_SMELL",
          severity: "MINOR",
          file: "src/x.ts",
          message: "unused",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });

      expect(res.ok).toBe(true);
      expect(res.costUsd).toBeCloseTo(0.002);
      expect(res.sessionId).toBe("sess_mock_1");
      expect(res.summary).toContain("gh=false sonar=false nvidia=true");

      const swept = await adapter.sweepStaleSessions();
      expect(swept).toHaveLength(0);
      adapter.dispose();

      const wrapper = join(dir, "mock-tirion-exec.mjs");
      writeFileSync(
        wrapper,
        `#!${process.execPath}
process.stdout.write(JSON.stringify({
  schema_version: 1,
  session_id: "sess_flags",
  outcome: { status: "completed" },
  final_text: "profile=" + (process.env.TIRION_BUILD_PROVIDER_PROFILE ?? "") + " args=" + process.argv.slice(2).join(" ")
}));
`,
        "utf8"
      );
      chmodSync(wrapper, 0o755);
      const flagsAdapter = new TirionFixerAdapter({
        stateDir: dir,
        command: wrapper,
        providerProfile: "nvidia",
        model: "nvidia/nemotron-3.5-lightning-30b-a3b",
        timeoutMs: 30_000,
      });
      const flagsRes = await flagsAdapter.fix({
        issue: {
          key: "VP-43",
          rule: "ts:S1481",
          type: "CODE_SMELL",
          severity: "MINOR",
          file: "src/x.ts",
          message: "unused",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });
      flagsAdapter.dispose();
      expect(flagsRes.ok).toBe(true);
      expect(flagsRes.summary).toContain("--build-provider-profile nvidia");
      expect(flagsRes.summary).toContain("--build-base-model nvidia/nemotron-3.5-lightning-30b-a3b");
      expect(flagsRes.summary).toContain("--extra-instructions");

      const ollamaAdapter = new TirionFixerAdapter({
        stateDir: dir,
        command: wrapper,
        providerProfile: "ollama",
        model: "qwen3.5:9b",
        timeoutMs: 30_000,
      });
      const ollamaRes = await ollamaAdapter.fix({
        issue: {
          key: "VP-44",
          rule: "ts:S2310",
          type: "CODE_SMELL",
          severity: "MAJOR",
          file: "src/helpers.ts",
          message: "loop counter",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });
      ollamaAdapter.dispose();
      expect(ollamaRes.ok).toBe(true);
      expect(ollamaRes.summary).toContain("profile=ollama");
      expect(ollamaRes.summary).not.toContain("--build-provider-profile");
      expect(ollamaRes.summary).toContain("--build-base-model qwen3.5:9b");
    } finally {
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevGh;
      if (prevSonar === undefined) delete process.env.SONAR_TOKEN;
      else process.env.SONAR_TOKEN = prevSonar;
    }
  });

  it("automatically switches from NVIDIA to Ollama when primary Tirion fails and sticks for subsequent calls", async () => {
    const dir = makeTempDir("vp-edison-fb-");
    const wt = makeTempDir("vp-edison-fb-wt-");
    const fallbackEvents: Array<{
      issueKey: string;
      fromProvider?: string;
      toProvider?: string;
      toModel?: string;
    }> = [];
    const fallbackJs = join(dir, "mock-tirion-fallback.mjs");
    writeFileSync(
      fallbackJs,
      `
const profile = process.env.TIRION_BUILD_PROVIDER_PROFILE || "";
if (profile !== "ollama") {
  process.stderr.write("429 NVIDIA NIM rate limit exceeded");
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  schema_version: 1,
  session_id: "sess_ollama_fb",
  outcome: { status: "completed" },
  final_text: "fixed via ollama profile=" + profile,
  usage: { turn: { input_tokens: 120, output_tokens: 20, estimated_usd_micros: 0 } }
}));
`,
      "utf8"
    );

    const fallbackAdapter = new TirionFixerAdapter({
      stateDir: dir,
      command: process.execPath,
      baseArgs: [fallbackJs],
      providerProfile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      modelEnv: {
        NVIDIA_API_KEY: "nvapi-test",
        OLLAMA_HOST: "http://localhost:11434",
        TIRION_BUILD_PROVIDER_PROFILE: "ollama",
      },
      fallback: {
        providerProfile: "ollama",
        model: "qwen3.5:9b",
      },
      onFallback: (ev) => fallbackEvents.push(ev),
      timeoutMs: 30_000,
    });

    try {
      const fbRes1 = await fallbackAdapter.fix({
        issue: {
          key: "VP-45",
          rule: "ts:S1481",
          type: "CODE_SMELL",
          severity: "MINOR",
          file: "src/x.ts",
          message: "unused",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });
      expect(fbRes1.ok).toBe(true);
      expect(fbRes1.usedFallback).toBe(true);
      expect(fbRes1.providerProfile).toBe("ollama");
      expect(fbRes1.model).toBe("qwen3.5:9b");
      expect(fbRes1.summary).toContain(
        "[fallback openai_compatible/nvidia/nemotron-3.5-lightning-30b-a3b -> ollama/qwen3.5:9b"
      );
      expect(fbRes1.summary).toContain("fixed via ollama profile=ollama");
      expect(fallbackEvents).toHaveLength(1);
      expect(fallbackEvents[0]?.toModel).toBe("qwen3.5:9b");
      expect(fallbackAdapter.getActiveProvider().switchedToFallback).toBe(true);

      const fbRes2 = await fallbackAdapter.fix({
        issue: {
          key: "VP-46",
          rule: "ts:S1481",
          type: "CODE_SMELL",
          severity: "MINOR",
          file: "src/y.ts",
          message: "unused",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });
      expect(fbRes2.ok).toBe(true);
      expect(fbRes2.usedFallback).toBe(true);
      expect(fbRes2.providerProfile).toBe("ollama");
      expect(fallbackEvents).toHaveLength(1);
    } finally {
      fallbackAdapter.dispose();
    }
  });

  it("rotates through all 3 NVIDIA keys in priority order before falling back to Ollama last", async () => {
    const dir = makeTempDir("vp-edison-chain-");
    const wt = makeTempDir("vp-edison-chain-wt-");
    interface TraceAttempt {
      profile: string;
      key: string;
      mem: string;
      autoSave: string;
    }
    const fallbackEvents: Array<{ fromLabel?: string; toLabel?: string; toProvider?: string }> = [];

    const chainJs = join(dir, "mock-tirion-chain.mjs");
    writeFileSync(
      chainJs,
      `
import { appendFileSync } from "node:fs";
const entry = {
  profile: process.env.TIRION_BUILD_PROVIDER_PROFILE || "openai_compatible",
  key: process.env.NVIDIA_API_KEY || "",
  mem: process.env.TIRION_MEMORY_ENABLED || "",
  autoSave: process.env.TIRION_MEMORY_AUTO_SAVE || "",
};
appendFileSync(${JSON.stringify(join(dir, "trace.jsonl"))}, JSON.stringify(entry) + "\\n");
if (entry.profile !== "ollama" && entry.key !== "nvapi-valid-test-3") {
  process.stderr.write("429 key rate limited: " + entry.key);
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  schema_version: 1,
  session_id: "sess_chain",
  outcome: { status: "completed" },
  final_text: "ok via " + (entry.profile === "ollama" ? "ollama" : entry.key),
  usage: { turn: { input_tokens: 50, output_tokens: 10, estimated_usd_micros: 0 } }
}));
`,
      "utf8"
    );

    const adapterWithKey3Working = new TirionFixerAdapter({
      stateDir: dir,
      command: process.execPath,
      baseArgs: [chainJs],
      providerProfile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      label: "nvidia-key-1",
      modelEnv: { NVIDIA_API_KEY: "nvapi-bad-1" },
      fallbackChain: [
        {
          providerProfile: "openai_compatible",
          model: "nvidia/nemotron-3.5-lightning-30b-a3b",
          label: "nvidia-key-2",
          modelEnv: { NVIDIA_API_KEY: "nvapi-bad-2" },
        },
        {
          providerProfile: "openai_compatible",
          model: "nvidia/nemotron-3.5-lightning-30b-a3b",
          label: "nvidia-key-3",
          modelEnv: { NVIDIA_API_KEY: "nvapi-valid-test-3" },
        },
        {
          providerProfile: "ollama",
          model: "qwen3.5:9b",
          label: "ollama",
        },
      ],
      onFallback: (ev) => fallbackEvents.push(ev),
      timeoutMs: 30_000,
    });

    try {
      const res = await adapterWithKey3Working.fix({
        issue: {
          key: "VP-CHAIN-1",
          rule: "ts:S1481",
          type: "CODE_SMELL",
          severity: "MINOR",
          file: "src/a.ts",
          message: "unused",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });
      expect(res.ok).toBe(true);
      expect(res.providerProfile).toBe("openai_compatible");
      expect(res.summary).toContain("ok via nvapi-valid-test-3");
      expect(fallbackEvents.map((e) => `${e.fromLabel}->${e.toLabel}`)).toEqual([
        "nvidia-key-1->nvidia-key-2",
        "nvidia-key-2->nvidia-key-3",
      ]);
      expect(adapterWithKey3Working.getActiveProvider().label).toBe("nvidia-key-3");
    } finally {
      adapterWithKey3Working.dispose();
    }

    const traceLines = readFileSync(join(dir, "trace.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as TraceAttempt);
    expect(traceLines.map((t) => `${t.profile}:${t.key}`)).toEqual([
      "openai_compatible:nvapi-bad-1",
      "openai_compatible:nvapi-bad-2",
      "openai_compatible:nvapi-valid-test-3",
    ]);
    expect(traceLines.every((t) => t.mem === "false" && t.autoSave === "false")).toBe(true);

    // Now fail all 3 NVIDIA keys -> Ollama must be invoked strictly 4th (last).
    const allFailDir = makeTempDir("vp-edison-chain-allfail-");
    const allFailEvents: string[] = [];
    const allFailJs = join(allFailDir, "mock-allfail.mjs");
    writeFileSync(
      allFailJs,
      `
import { appendFileSync } from "node:fs";
const p = process.env.TIRION_BUILD_PROVIDER_PROFILE || "openai_compatible";
const k = process.env.NVIDIA_API_KEY || "";
appendFileSync(${JSON.stringify(join(allFailDir, "trace2.jsonl"))}, p + ":" + k + "\\n");
if (p !== "ollama") {
  process.stderr.write("403 key failed " + k);
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  schema_version: 1,
  session_id: "sess_ollama_last",
  outcome: { status: "completed" },
  final_text: "fixed via ollama last",
  usage: { turn: { input_tokens: 40, output_tokens: 8, estimated_usd_micros: 0 } }
}));
`,
      "utf8"
    );

    const adapterAllFail = new TirionFixerAdapter({
      stateDir: allFailDir,
      command: process.execPath,
      baseArgs: [allFailJs],
      providerProfile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      label: "nvidia-key-1",
      modelEnv: { NVIDIA_API_KEY: "nvapi-fail-1" },
      fallbackChain: [
        { providerProfile: "openai_compatible", model: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "nvidia-key-2", modelEnv: { NVIDIA_API_KEY: "nvapi-fail-2" } },
        { providerProfile: "openai_compatible", model: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "nvidia-key-3", modelEnv: { NVIDIA_API_KEY: "nvapi-fail-3" } },
        { providerProfile: "ollama", model: "qwen3.5:9b", label: "ollama" },
      ],
      onFallback: (ev) => allFailEvents.push(`${ev.fromLabel}->${ev.toLabel}`),
      timeoutMs: 30_000,
    });

    try {
      const res2 = await adapterAllFail.fix({
        issue: {
          key: "VP-CHAIN-2",
          rule: "ts:S1481",
          type: "CODE_SMELL",
          severity: "MINOR",
          file: "src/b.ts",
          message: "unused",
          effortMinutes: 5,
        },
        worktree: wt,
        attempt: 1,
      });
      expect(res2.ok).toBe(true);
      expect(res2.usedFallback).toBe(true);
      expect(res2.providerProfile).toBe("ollama");
      expect(res2.summary).toContain("fixed via ollama last");
      expect(allFailEvents).toEqual([
        "nvidia-key-1->nvidia-key-2",
        "nvidia-key-2->nvidia-key-3",
        "nvidia-key-3->ollama",
      ]);
      expect(adapterAllFail.getActiveProvider()).toEqual({
        providerProfile: "ollama",
        model: "qwen3.5:9b",
        label: "ollama",
        switchedToFallback: true,
      });
    } finally {
      adapterAllFail.dispose();
    }

    const trace2 = readFileSync(join(allFailDir, "trace2.jsonl"), "utf8").trim().split("\n");
    expect(trace2).toEqual([
      "openai_compatible:nvapi-fail-1",
      "openai_compatible:nvapi-fail-2",
      "openai_compatible:nvapi-fail-3",
      "ollama:",
    ]);

    // When active key is key-4 and it hits a rate limit, wrap around to key-1, key-2, key-3 before Ollama.
    const wrapDir = makeTempDir("vp-edison-chain-wrap-");
    const wrapEvents: string[] = [];
    const wrapJs = join(wrapDir, "mock-wrap.mjs");
    writeFileSync(
      wrapJs,
      `
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
const p = process.env.TIRION_BUILD_PROVIDER_PROFILE || "openai_compatible";
const k = process.env.NVIDIA_API_KEY || "";
const phaseFile = ${JSON.stringify(join(wrapDir, "phase.txt"))};
const phase = existsSync(phaseFile) ? readFileSync(phaseFile, "utf8").trim() : "1";
appendFileSync(${JSON.stringify(join(wrapDir, "trace-wrap.jsonl"))}, phase + ":" + p + ":" + k + "\\n");
if (phase === "1" && p !== "ollama" && k !== "nvapi-4") {
  process.stderr.write("429 cooldown " + k);
  process.exit(1);
}
if (phase === "2" && p !== "ollama" && k !== "nvapi-2") {
  process.stderr.write("429 rate limit " + k);
  process.exit(1);
}
if (phase === "3" && p !== "ollama") {
  process.stderr.write("429 all exhausted " + k);
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  schema_version: 1,
  session_id: "sess_wrap",
  outcome: { status: "completed" },
  final_text: "ok via " + (p === "ollama" ? "ollama" : k),
  usage: { turn: { input_tokens: 40, output_tokens: 8, estimated_usd_micros: 0 } }
}));
`,
      "utf8"
    );

    const wrapAdapter = new TirionFixerAdapter({
      stateDir: wrapDir,
      command: process.execPath,
      baseArgs: [wrapJs],
      providerProfile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      label: "nvidia-key-1",
      modelEnv: { NVIDIA_API_KEY: "nvapi-1" },
      fallbackChain: [
        { providerProfile: "openai_compatible", model: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "nvidia-key-2", modelEnv: { NVIDIA_API_KEY: "nvapi-2" } },
        { providerProfile: "openai_compatible", model: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "nvidia-key-3", modelEnv: { NVIDIA_API_KEY: "nvapi-3" } },
        { providerProfile: "openai_compatible", model: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "nvidia-key-4", modelEnv: { NVIDIA_API_KEY: "nvapi-4" } },
        { providerProfile: "ollama", model: "qwen3.5:9b", label: "ollama" },
      ],
      onFallback: (ev) => wrapEvents.push(`${ev.fromLabel}->${ev.toLabel}`),
      timeoutMs: 30_000,
    });

    try {
      // Phase 1: advance active key to nvidia-key-4
      const r1 = await wrapAdapter.fix({
        issue: { key: "VP-WRAP-1", rule: "ts:S1481", type: "CODE_SMELL", severity: "MINOR", file: "src/w1.ts", message: "u", effortMinutes: 5 },
        worktree: wt,
        attempt: 1,
      });
      expect(r1.ok).toBe(true);
      expect(wrapAdapter.getActiveProvider().label).toBe("nvidia-key-4");

      // Phase 2: nvidia-key-4 fails -> must check key-1, key-2 (succeeds!) without invoking Ollama
      writeFileSync(join(wrapDir, "phase.txt"), "2", "utf8");
      const r2 = await wrapAdapter.fix({
        issue: { key: "VP-WRAP-2", rule: "ts:S1481", type: "CODE_SMELL", severity: "MINOR", file: "src/w2.ts", message: "u", effortMinutes: 5 },
        worktree: wt,
        attempt: 1,
      });
      expect(r2.ok).toBe(true);
      expect(r2.providerProfile).toBe("openai_compatible");
      expect(r2.summary).toContain("ok via nvapi-2");
      expect(wrapAdapter.getActiveProvider().label).toBe("nvidia-key-2");

      // Phase 3: key-2 rate-limits and key-3, key-4, key-1 all fail -> only then Ollama
      writeFileSync(join(wrapDir, "phase.txt"), "3", "utf8");
      const r3 = await wrapAdapter.fix({
        issue: { key: "VP-WRAP-3", rule: "ts:S1481", type: "CODE_SMELL", severity: "MINOR", file: "src/w3.ts", message: "u", effortMinutes: 5 },
        worktree: wt,
        attempt: 1,
      });
      expect(r3.ok).toBe(true);
      expect(r3.providerProfile).toBe("ollama");
      expect(r3.usedFallback).toBe(true);
    } finally {
      wrapAdapter.dispose();
    }

    const traceWrap = readFileSync(join(wrapDir, "trace-wrap.jsonl"), "utf8").trim().split("\n");
    expect(traceWrap).toEqual([
      "1:openai_compatible:nvapi-1",
      "1:openai_compatible:nvapi-2",
      "1:openai_compatible:nvapi-3",
      "1:openai_compatible:nvapi-4",
      "2:openai_compatible:nvapi-4",
      "2:openai_compatible:nvapi-1",
      "2:openai_compatible:nvapi-2",
      "3:openai_compatible:nvapi-2",
      "3:openai_compatible:nvapi-3",
      "3:openai_compatible:nvapi-4",
      "3:openai_compatible:nvapi-1",
      "3:ollama:",
    ]);
    expect(wrapEvents).toEqual([
      "nvidia-key-1->nvidia-key-2",
      "nvidia-key-2->nvidia-key-3",
      "nvidia-key-3->nvidia-key-4",
      "nvidia-key-4->nvidia-key-1",
      "nvidia-key-1->nvidia-key-2",
      "nvidia-key-2->nvidia-key-3",
      "nvidia-key-3->nvidia-key-4",
      "nvidia-key-4->nvidia-key-1",
      "nvidia-key-1->ollama",
    ]);
  });
});

describe("core: VegapunkDaemon", () => {
  it("refuses fake ports when synthetic is false", () => {
    const dir = makeTempDir("vp-real-guard-");
    const ports = createFakePorts();
    expect(
      () =>
        new VegapunkDaemon({
          shiftId: "real-1",
          shiftDir: join(dir, "runs"),
          stateDir: join(dir, ".vegapunk"),
          policy: TEST_POLICY,
          ports,
          synthetic: false,
        })
    ).toThrow(FakePortInRealShiftError);
  });

  it("runs a synthetic shift end-to-end with green merges, rejection, needs-human, and Atlas rollback", async () => {
    const dir = makeTempDir("vp-daemon-");
    const shiftDir = join(dir, "runs");
    const stateDir = join(dir, ".vegapunk");
    const ports = createShowcaseFakePorts();

    // Flip main red when VP-106 merges so Atlas patrol reverts it
    const origMerge = ports.scm.mergePullRequest.bind(ports.scm);
    ports.scm.mergePullRequest = async (prNumber: number) => {
      await origMerge(prNumber);
      const pr = ports.scm.snapshot().prs.find((p) => p.number === prNumber);
      if (pr?.headBranch === "vegapunk/VP-106") {
        ports.scm.setMainHealth({ ciGreen: false, sonarGateOk: false });
      }
    };

    let reportCalled = false;
    const daemon = new VegapunkDaemon({
      shiftId: "s-demo",
      shiftDir,
      stateDir,
      policy: { ...TEST_POLICY, concurrency: 1, budget: { maxUsd: 25, maxTirionRuns: 50, tirionTimeoutMs: 10_000 } },
      ports,
      synthetic: true,
      gatePollIntervalMs: 1,
      heartbeatIntervalMs: 0,
      patrolTicks: 1,
      onShiftEnd: async () => {
        reportCalled = true;
        return { reportPaths: ["report.md"] };
      },
    });

    const summary = await daemon.run();
    expect(reportCalled).toBe(true);
    expect(summary.outcomes).toHaveLength(8);
    expect(summary.rolledBackPrNumbers).toHaveLength(1);

    const byKey = new Map(summary.outcomes.map((o) => [o.issueKey, o]));
    expect(byKey.get("VP-101")?.finalState).toBe("MERGED");
    expect(byKey.get("VP-104")?.finalState).toBe("NEEDS_HUMAN");
    expect(byKey.get("VP-105")?.finalState).toBe("REJECTED");

    const ledger = readLedger(join(shiftDir, "ledger.jsonl"));
    expect(ledger.every((e) => e.synthetic === true)).toBe(true);
    expect(ledger.some((e) => e.type === "rollback" && e.agent === "atlas")).toBe(true);
    expect(ledger.some((e) => e.type === "report_written")).toBe(true);
    expect(ledger.some((e) => e.type === "shift_ended")).toBe(true);

    const hb = readHeartbeat(join(stateDir, "heartbeat.json"));
    expect(hb?.shiftId).toBe("s-demo");

    const log = readFileSync(join(shiftDir, "night-shift.log"), "utf8");
    expect(log).toContain("[SIMULATED]");
  });

  it("recovers from a stale PID lock on boot and emits crash_detected + shift_resumed", async () => {
    const dir = makeTempDir("vp-daemon-recover-");
    const shiftDir = join(dir, "runs");
    const stateDir = join(dir, ".vegapunk");
    const ports = createFakePorts([]);

    writeFileSync(
      join(dir, ".vegapunk-seed"),
      "ok",
      "utf8"
    );
    // Seed stale PID lock
    const lockDir = stateDir;
    const lockPath = join(lockDir, "shift.pid.lock");
    acquirePidLock(lockPath, "s-recover", ports.clock.now());
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999998, shiftId: "s-recover", startedAt: "2026-12-17T22:00:00+05:30" }),
      "utf8"
    );

    let swept = false;
    const daemon = new VegapunkDaemon({
      shiftId: "s-recover",
      shiftDir,
      stateDir,
      policy: TEST_POLICY,
      ports,
      synthetic: true,
      heartbeatIntervalMs: 0,
      onBootSweep: async () => {
        swept = true;
      },
    });
    const summary = await daemon.run();
    expect(swept).toBe(true);
    expect(summary.crashDetected).toBe(true);
    expect(summary.resumed).toBe(true);

    const events = readLedger(join(shiftDir, "ledger.jsonl"));
    expect(events.some((e) => e.type === "crash_detected")).toBe(true);
    expect(events.some((e) => e.type === "shift_resumed")).toBe(true);
  });
});

describe("core: runWithWatchdog", () => {
  it("restarts a crashing child process and exits cleanly when child returns 0", async () => {
    const dir = makeTempDir("vp-watchdog-");
    const countFile = join(dir, "count.txt");
    const worker = join(dir, "worker.mjs");
    writeFileSync(
      worker,
      `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      const file = process.argv[2];
      const n = existsSync(file) ? Number(readFileSync(file, "utf8")) + 1 : 1;
      writeFileSync(file, String(n), "utf8");
      process.exit(n < 2 ? 1 : 0);
      `,
      "utf8"
    );

    const restarts: number[] = [];
    const res = await runWithWatchdog({
      command: process.execPath,
      args: [worker, countFile],
      cwd: dir,
      maxRestarts: 3,
      restartDelayMs: 10,
      onRestart: (info) => restarts.push(info.attempt),
    });

    expect(res.restarts).toBe(1);
    expect(res.lastExitCode).toBe(0);
    expect(restarts).toEqual([1]);
    expect(readFileSync(countFile, "utf8")).toBe("2");
  });
});

describe("core: VegapunkDaemon graceful stop & shaka rationale", () => {
  it("stops continuous patrol cleanly when daemon.stop() is invoked", async () => {
    const dir = makeTempDir("vp-daemon-stop-");
    const shiftDir = join(dir, "runs");
    const stateDir = join(dir, ".vegapunk");
    const ports = createFakePorts([
      {
        key: "STOP-1",
        rule: "ts:S1",
        type: "CODE_SMELL",
        severity: "MINOR",
        file: "src/a.ts",
        message: "msg",
        effortMinutes: 5,
      },
    ]);

    let tickCount = 0;
    const origMainStatus = ports.scm.mainStatus.bind(ports.scm);
    const daemon = new VegapunkDaemon({
      shiftId: "s-stop",
      shiftDir,
      stateDir,
      baseRef: "master",
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports,
      synthetic: true,
      gatePollIntervalMs: 1,
      heartbeatIntervalMs: 0,
      patrolTicks: Number.POSITIVE_INFINITY,
      handleSignals: false,
      shakaExplainer: async ({ issue, gateResults, decision }) =>
        explainDecisionWithShaka({
          issue,
          gateResults,
          decision,
          provider: echoModel("shaka-daemon"),
        }),
    });

    ports.scm.mainStatus = async () => {
      tickCount += 1;
      if (tickCount >= 1) {
        daemon.stop();
      }
      return origMainStatus();
    };

    const summary = await daemon.run();
    expect(tickCount).toBe(1);
    expect(summary.outcomes).toHaveLength(1);
    const events = readLedger(join(shiftDir, "ledger.jsonl"));
    expect(events.some((e) => e.type === "pr_merged" && typeof e.data?.rationale === "string")).toBe(true);
  });

  it("deduplicates merged PR tracking across ledger replay and rollback reconciliation", async () => {
    const dir = makeTempDir("vp-daemon-reconcile-");
    const shiftDir = join(dir, "runs");
    const stateDir = join(dir, ".vegapunk");
    const ports = createFakePorts([]);

    const { LedgerWriter } = await import("@vegapunk/ledger");
    const ledger = LedgerWriter.open({
      shiftDir,
      shiftId: "s-recon",
      synthetic: true,
    });
    ledger.append({
      subject: "REC-1",
      agent: "shaka",
      type: "pr_merged",
      issueKey: "REC-1",
      state: "MERGED",
      message: "Merged PR #44",
      evidence: { prUrl: "https://github.com/Sourjya-Saha/marked/pull/44" },
    });
    ledger.append({
      subject: "REC-1",
      agent: "atlas",
      type: "rollback",
      issueKey: "REC-1",
      state: "ROLLED_BACK",
      message: "Reverted PR #44",
      evidence: { prUrl: "https://github.com/Sourjya-Saha/marked/pull/45" },
    });

    const daemon = new VegapunkDaemon({
      shiftId: "s-recon",
      shiftDir,
      stateDir,
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports,
      synthetic: true,
      heartbeatIntervalMs: 0,
      patrolTicks: 1,
      handleSignals: true,
    });

    ports.scm.setMainHealth({ ciGreen: false, sonarGateOk: false });
    const summary = await daemon.run();
    // Since REC-1 was already rolled back in ledger replay, patrol does not re-revert PR #44
    expect(summary.rolledBackPrNumbers).toEqual([]);
  });

  it("enforces localScopeGate and classifies testRunner exceptions as inconclusive NEEDS_HUMAN", async () => {
    const dir = makeTempDir("vp-local-gates-");
    const ports = createFakePorts([
      {
        key: "SCOPE-1",
        rule: "ts:S1",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: "src/a.ts",
        message: "scope breach",
        effortMinutes: 5,
      },
      {
        key: "CRASH-AFTER",
        rule: "ts:S2",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: "src/b.ts",
        message: "after throws",
        effortMinutes: 5,
      },
      {
        key: "CRASH-BEFORE",
        rule: "ts:S3",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: "src/c.ts",
        message: "before throws",
        effortMinutes: 5,
      },
    ]);

    const origRun = ports.testRunner.run.bind(ports.testRunner);
    ports.testRunner.run = async (worktree, label) => {
      if (label === "before" && worktree.endsWith("CRASH-BEFORE")) {
        throw new Error("docker daemon unreachable");
      }
      if (label === "after" && worktree.endsWith("CRASH-AFTER")) {
        throw new Error("docker container timed out");
      }
      return origRun(worktree, label);
    };

    const daemon = new VegapunkDaemon({
      shiftId: "s-local-gates",
      shiftDir: join(dir, "runs"),
      stateDir: join(dir, ".vegapunk"),
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports,
      synthetic: true,
      heartbeatIntervalMs: 0,
      localScopeGate: {
        id: "scope_ok",
        async run(ctx) {
          return {
            gateId: "scope_ok",
            status: ctx.issue.key === "SCOPE-1" ? "fail" : "pass",
            reason:
              ctx.issue.key === "SCOPE-1"
                ? "Touched unexpected file package.json"
                : "In scope",
            evidence: {},
          };
        },
      },
    });

    const summary = await daemon.run();
    const byKey = new Map(summary.outcomes.map((o) => [o.issueKey, o]));
    expect(byKey.get("SCOPE-1")?.finalState).toBe("REJECTED");
    expect(byKey.get("CRASH-AFTER")?.finalState).toBe("NEEDS_HUMAN");
    expect(byKey.get("CRASH-BEFORE")?.finalState).toBe("NEEDS_HUMAN");
    expect(ports.scm.snapshot().prs).toHaveLength(0);
  });

  it("polls past NONE PR-gate status and merges SonarCloud OK PRs with empty resolvedIssueKeys unless mismatched", async () => {
    const dir = makeTempDir("vp-sonar-poll-");
    const ports = createFakePorts([
      {
        key: "POLL-OK",
        rule: "ts:S2310",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: "src/helpers.ts",
        line: 361,
        message: "Remove assignment",
        effortMinutes: 5,
      },
      {
        key: "MISMATCH",
        rule: "ts:S2310",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: "src/other.ts",
        line: 10,
        message: "Remove assignment",
        effortMinutes: 5,
      },
    ]);

    let okPolls = 0;
    const origGate = ports.quality.pullRequestGate.bind(ports.quality);
    ports.quality.pullRequestGate = async (prNumber) => {
      const pr = ports.scm.snapshot().prs.find((p) => p.number === prNumber);
      if (pr?.headBranch === "vegapunk/POLL-OK") {
        okPolls += 1;
        if (okPolls === 1) {
          return { status: "NONE", resolvedIssueKeys: [], newIssueKeys: [], url: "https://sonarcloud.io/pr/1" };
        }
        return { status: "OK", resolvedIssueKeys: [], newIssueKeys: [], url: "https://sonarcloud.io/pr/1" };
      }
      if (pr?.headBranch === "vegapunk/MISMATCH") {
        return { status: "OK", resolvedIssueKeys: ["OTHER-ISSUE"], newIssueKeys: [], url: "https://sonarcloud.io/pr/2" };
      }
      return origGate(prNumber);
    };

    const policy = { ...TEST_POLICY, concurrency: 1 };
    const daemon = new VegapunkDaemon({
      shiftId: "poll-none",
      shiftDir: join(dir, "shift"),
      stateDir: join(dir, "state"),
      policy,
      ports,
      synthetic: true,
      gatePollIntervalMs: 1,
      gatePollMaxAttempts: 5,
      heartbeatIntervalMs: 0,
      patrolTicks: 0,
    });

    const summary = await daemon.run();
    const byKey = new Map(summary.outcomes.map((o) => [o.issueKey, o]));
    expect(okPolls).toBe(2);
    expect(byKey.get("POLL-OK")?.finalState).toBe("MERGED");
    expect(byKey.get("MISMATCH")?.finalState).toBe("NEEDS_HUMAN");
  });

  it("classifies QualityPort exceptions in vp_sonar_gate as inconclusive NEEDS_HUMAN", async () => {
    const dir = makeTempDir("vp-sonar-err-");
    const ports = createFakePorts([
      {
        key: "SONAR-ERR",
        rule: "ts:S2310",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: "src/helpers.ts",
        message: "Remove assignment",
        effortMinutes: 5,
      },
    ]);
    ports.quality.pullRequestGate = async () => {
      throw new Error("SonarCloud HTTP 429 rate limited");
    };

    const daemon = new VegapunkDaemon({
      shiftId: "sonar-err",
      shiftDir: join(dir, "shift"),
      stateDir: join(dir, "state"),
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports,
      synthetic: true,
      gatePollIntervalMs: 1,
      gatePollMaxAttempts: 2,
      heartbeatIntervalMs: 0,
      patrolTicks: 0,
    });

    const summary = await daemon.run();
    expect(summary.outcomes[0]?.finalState).toBe("NEEDS_HUMAN");
    expect(ports.scm.snapshot().labels[101]).toContain("needs-human");
  });
});

describe("core: LilithAdversarialGate (adversarial_check)", () => {
  const sampleIssue: SonarIssue = {
    key: "LIL-1",
    rule: "ts:S2310",
    type: "CODE_SMELL",
    severity: "MAJOR",
    file: "src/helpers.ts",
    line: 42,
    message: "Remove loop counter assignment",
    effortMinutes: 5,
  };

  it("blocks suppressed checks, skipped tests, eval, and leaked tokens deterministically", async () => {
    const dirtyDiff = [
      "+++ b/src/helpers.ts",
      "+// eslint-disable-next-line",
      "+// NOSONAR",
      "+it.skip('broken test', () => {});",
      `+const tok = "${["ghp", "1234567890abcdef"].join("_")}";`,
      "+eval('1+1');",
    ].join("\n");

    const audit = auditDiffDeterministically(dirtyDiff);
    expect(audit.ok).toBe(false);
    expect(audit.findings.length).toBeGreaterThanOrEqual(4);

    const gate = new LilithAdversarialGate({ diffOverride: dirtyDiff });
    const res = await gate.run({
      issue: sampleIssue,
      worktree: "/nonexistent",
      policy: TEST_POLICY,
    });
    expect(res.gateId).toBe("adversarial_check");
    expect(res.status).toBe("fail");
  });

  it("reads uncommitted & committed diffs from real git worktrees and handles Omega verdicts", async () => {
    const wt = makeTempDir("vp-lilith-wt-");
    writeFileSync(join(wt, "a.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["init", "-q"], { cwd: wt });
    execFileSync("git", ["config", "user.email", "ci@example.com"], { cwd: wt });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: wt });
    execFileSync("git", ["add", "-A"], { cwd: wt });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: wt });

    // 1. Uncommitted diff
    writeFileSync(join(wt, "a.ts"), "export const v = 2;\n", "utf8");
    const uncommitted = await readWorktreeUnifiedDiff(wt);
    expect(uncommitted.inspected).toBe(true);
    expect(uncommitted.diff).toContain("+export const v = 2;");

    // 2. Committed HEAD~1..HEAD diff
    execFileSync("git", ["add", "-A"], { cwd: wt });
    execFileSync("git", ["commit", "-q", "-m", "fix"], { cwd: wt });
    const committed = await readWorktreeUnifiedDiff(wt);
    expect(committed.inspected).toBe(true);
    expect(committed.diff).toContain("+export const v = 2;");

    // 3. Omega PASS, BLOCK, UNSURE, and malformed fallback
    const makeLilithProvider = (id: string, content: string) => ({
      ...echoModel(id),
      async generate() {
        return { content };
      },
    });

    const passGate = new LilithAdversarialGate({
      provider: makeLilithProvider(
        "lilith-pass",
        JSON.stringify({ verdict: "PASS", risks: [], summary: "Bounds preserved" })
      ),
    });
    const passRes = await passGate.run({ issue: sampleIssue, worktree: wt, policy: TEST_POLICY });
    expect(passRes.status).toBe("pass");
    expect(passRes.evidence.llmReviewed).toBe(true);

    const blockGate = new LilithAdversarialGate({
      provider: makeLilithProvider(
        "lilith-block",
        JSON.stringify({ verdict: "BLOCK", risks: ["Off-by-one loop exit"], summary: "Skips final char" })
      ),
    });
    const blockRes = await blockGate.run({ issue: sampleIssue, worktree: wt, policy: TEST_POLICY });
    expect(blockRes.status).toBe("inconclusive");
    expect(blockRes.evidence.verdict).toBe("BLOCK");

    const unsureGate = new LilithAdversarialGate({
      provider: makeLilithProvider(
        "lilith-unsure",
        JSON.stringify({ verdict: "UNSURE", risks: ["Null input edge case"], summary: "Needs check" })
      ),
    });
    const unsureRes = await unsureGate.run({ issue: sampleIssue, worktree: wt, policy: TEST_POLICY });
    expect(unsureRes.status).toBe("inconclusive");

    const badJsonGate = new LilithAdversarialGate({
      provider: makeLilithProvider("lilith-bad", "not-json"),
    });
    const fallbackRes = await badJsonGate.run({ issue: sampleIssue, worktree: wt, policy: TEST_POLICY });
    expect(fallbackRes.status).toBe("inconclusive");
    expect(fallbackRes.evidence.verdict).toBe("ERROR");
  });

  it("emits agent='lilith' ledger events when wired as extraGate in workflow", async () => {
    const dir = makeTempDir("vp-lilith-wf-");
    const ports = createFakePorts([sampleIssue]);
    const daemon = new VegapunkDaemon({
      shiftId: "lilith-live",
      shiftDir: join(dir, "shift"),
      stateDir: join(dir, "state"),
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports,
      synthetic: true,
      extraGates: [new LilithAdversarialGate()],
      heartbeatIntervalMs: 0,
      patrolTicks: 0,
    });

    const summary = await daemon.run();
    expect(summary.outcomes[0]?.finalState).toBe("MERGED");
    const events = readLedger(join(dir, "shift", "ledger.jsonl"));
    expect(
      events.some(
        (e) =>
          e.agent === "lilith" &&
          e.type === "gate_result" &&
          e.data?.gate &&
          (e.data.gate as { gateId?: string }).gateId === "adversarial_check"
      )
    ).toBe(true);
  });

  it("retries Edison with Pythagoras failure output until tests pass, then triggers Lilith and merges", async () => {
    const dir = makeTempDir("vp-retry-loop-");
    const ports = createFakePorts([sampleIssue]);
    const fixCalls: Array<{ attempt: number; feedback?: string }> = [];

    ports.fixer = {
      fake: true,
      async fix(req) {
        fixCalls.push({ attempt: req.attempt, feedback: req.feedback });
        return {
          ok: true,
          summary: `Attempt ${req.attempt} fix`,
          costUsd: 0.11,
        };
      },
    };

    let afterCalls = 0;
    const origRun = ports.testRunner.run.bind(ports.testRunner);
    ports.testRunner.run = async (worktree, label) => {
      if (label === "after") {
        afterCalls += 1;
        if (afterCalls === 1) {
          return {
            passed: false,
            total: 2676,
            failed: 1,
            durationMs: 1200,
            failureOutput: "ESLint: Unexpected 'void' (no-void) in src/helpers.ts:10",
          };
        }
      }
      return origRun(worktree, label);
    };

    const promptWithFeedback = buildTirionPrompt(
      sampleIssue,
      2,
      join(dir, "wt"),
      "ESLint: Unexpected 'void' (no-void)"
    );
    expect(promptWithFeedback).toContain("PYTHAGORAS VERIFICATION FAILURE");
    expect(promptWithFeedback).toContain("ESLint: Unexpected 'void' (no-void)");

    const daemon = new VegapunkDaemon({
      shiftId: "retry-loop",
      shiftDir: join(dir, "shift"),
      stateDir: join(dir, "state"),
      policy: { ...TEST_POLICY, concurrency: 1, maxFixAttempts: 3 },
      ports,
      synthetic: true,
      extraGates: [new LilithAdversarialGate()],
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 1,
    });

    const summary = await daemon.run();
    expect(fixCalls).toHaveLength(2);
    expect(fixCalls[0]?.attempt).toBe(1);
    expect(fixCalls[0]?.feedback).toBeUndefined();
    expect(fixCalls[1]?.attempt).toBe(2);
    expect(fixCalls[1]?.feedback).toContain("no-void");
    expect(afterCalls).toBe(2);

    expect(summary.outcomes[0]?.finalState).toBe("MERGED");
    expect(summary.outcomes[0]?.costUsd).toBe(0.22);

    const events = readLedger(join(dir, "shift", "ledger.jsonl"));
    expect(events.some((e) => e.agent === "lilith" && e.type === "gate_result")).toBe(true);
    expect(events.some((e) => e.type === "pr_merged")).toBe(true);
    expect(events.some((e) => e.type === "agent_handoff")).toBe(true);
  });

  it("enforces runtime per-satellite tool allowlists via effectiveAgentTools and tracks aux LLM spend", async () => {
    const runtime = new VegapunkSatelliteRuntime("nvidia/nemotron-3.5-lightning-30b-a3b");
    const contracts = runtime.summarizeContracts();
    expect(contracts).toHaveLength(6);
    expect(contracts.find((c) => c.agentId === "york")?.kind).toBe("deterministic");

    await expect(runtime.invoke("shaka", "vp_merge_or_queue", {})).rejects.toBeInstanceOf(
      UnauthorizedSatelliteToolError
    );
    await expect(runtime.invoke("edison", "vp_sonar_gate", {})).rejects.toBeInstanceOf(
      UnauthorizedSatelliteToolError
    );

    const dir = makeTempDir("vp-aux-york-");
    const gov = YorkGovernor.open(dir, "aux-test", TEST_POLICY, new Date("2026-12-20T00:00:00Z"));
    const afterLlm = gov.recordLlmSpend(0.25, new Date("2026-12-20T00:01:00Z"));
    expect(afterLlm.usdSpent).toBeCloseTo(0.25);
    expect(afterLlm.tirionRuns).toBe(0);

    const synth = await synthesizePythagorasFeedbackWithOmega({
      issue: sampleIssue,
      failureSummary: "no-void error in src/helpers.ts",
      provider: echoModel("pyth-echo"),
    });
    expect(synth.hint).toContain("Echo:");

    const detailed = await explainDecisionWithShakaDetailed({
      issue: sampleIssue,
      gateResults: [],
      decision: { decision: "NEEDS_HUMAN", reasons: ["No gates"] },
      provider: echoModel("shaka-det"),
    });
    expect(detailed.rationale).toContain("Echo:");
  });

  it("ranks observed rules by measured ROI, skips test files cleanly, and decays negative memory conflicts", async () => {
    const dir = makeTempDir("vp-omega-mem-");
    const memory = VegapunkOmegaMemory.forStateDir(join(dir, "s1"), {
      conflictThreshold: 2,
      decayDays: 7,
    });

    expect(isTestOrFixturePath("test/specs/new/a.html")).toBe(true);
    expect(isTestOrFixturePath("src/helpers.ts")).toBe(false);

    // Record 1 conflict: below threshold (2), must NOT skip yet
    await memory.recordRuleConflict({
      projectKey: "org/repo",
      rule: "typescript:S9383",
      baseModel: "model-a",
      reason: "ESLint no-void error",
      issueKey: "K1",
      costUsd: 0.4,
      recordedAt: "2026-12-20T00:00:00.000Z",
    });
    const firstCheck = await memory.shouldSkipRule({
      projectKey: "org/repo",
      rule: "typescript:S9383",
      baseModel: "model-a",
      now: new Date("2026-12-20T01:00:00.000Z"),
    });
    expect(firstCheck.skip).toBe(false);
    expect(firstCheck.activeConflictCount).toBe(1);

    // Record 2nd conflict: reaches threshold (2) -> skips within decay window
    await memory.recordRuleConflict({
      projectKey: "org/repo",
      rule: "typescript:S9383",
      baseModel: "model-a",
      reason: "ESLint no-void error",
      issueKey: "K2",
      costUsd: 0.4,
      recordedAt: "2026-12-20T02:00:00.000Z",
    });
    const secondCheck = await memory.shouldSkipRule({
      projectKey: "org/repo",
      rule: "typescript:S9383",
      baseModel: "model-a",
      now: new Date("2026-12-21T00:00:00.000Z"),
    });
    expect(secondCheck.skip).toBe(true);

    // After decay window (> 7 days) or on a different model, entry expires cleanly
    const decayedCheck = await memory.shouldSkipRule({
      projectKey: "org/repo",
      rule: "typescript:S9383",
      baseModel: "model-a",
      now: new Date("2026-12-29T00:00:00.000Z"),
    });
    expect(decayedCheck.skip).toBe(false);

    // Measured rule costs drive triage ranking neutrally for unseen vs measured high-ROI rules
    memory.recordRuleOutcome({
      projectKey: "org/repo",
      rule: "ts:cheap-win",
      merged: true,
      costUsd: 0.05,
    });
    memory.recordRuleOutcome({
      projectKey: "org/repo",
      rule: "ts:pricey-win",
      merged: true,
      costUsd: 0.45,
    });
    const stats = memory.getMeasuredStatsForProject("org/repo");

    const triage = selectBatchWithReport(
      [
        {
          key: "TEST-1",
          rule: "Web:S5256",
          type: "BUG",
          severity: "MAJOR",
          file: "test/specs/foo.html",
          message: "table",
          effortMinutes: 5,
        },
        {
          key: "STYLE-1",
          rule: "css:S9442",
          type: "BUG",
          severity: "CRITICAL",
          file: "src/ui/popup/style.less",
          message: "grid",
          effortMinutes: 5,
        },
        {
          key: "PRICEY",
          rule: "ts:pricey-win",
          type: "CODE_SMELL",
          severity: "MAJOR",
          file: "src/b.ts",
          message: "b",
          effortMinutes: 10,
        },
        {
          key: "CHEAP",
          rule: "ts:cheap-win",
          type: "CODE_SMELL",
          severity: "MAJOR",
          file: "src/a.ts",
          message: "a",
          effortMinutes: 10,
        },
      ],
      new Set(),
      10,
      { measuredStatsByRule: stats }
    );
    expect(triage.skippedTestFiles).toBe(1);
    expect(triage.skippedNonCodeFiles).toBe(1);
    expect(triage.selected.map((i) => i.key)).toEqual(["CHEAP", "PRICEY"]);

    // End-to-end daemon archives ESLint conflict to Omega memory + logs memory_updated
    const ports = createFakePorts([
      {
        key: "MEM-1",
        rule: "ts:S9383",
        type: "BUG",
        severity: "MAJOR",
        file: "src/x.ts",
        message: "promises",
        effortMinutes: 5,
      },
    ]);
    ports.fixer = {
      fake: true,
      async fix() {
        return { ok: true, summary: "wrapped void", costUsd: 0.08 };
      },
    };
    ports.testRunner = {
      fake: true,
      async run(_wt, label) {
        return label === "before"
          ? { passed: true, total: 10, failed: 0, durationMs: 5 }
          : {
              passed: false,
              total: 10,
              failed: 1,
              durationMs: 5,
              failureOutput: "ESLint no-void error",
            };
      },
    };
    const memDaemon = new VegapunkDaemon({
      shiftId: "mem-live",
      shiftDir: join(dir, "shift"),
      stateDir: join(dir, "state"),
      policy: { ...TEST_POLICY, concurrency: 1, maxFixAttempts: 1 },
      ports,
      synthetic: true,
      projectKey: "org/repo",
      memory,
      heartbeatIntervalMs: 0,
      patrolTicks: 0,
    });
    const memOut = await memDaemon.run();
    expect(memOut.outcomes[0]?.finalState).toBe("REJECTED");
    const memEvents = readLedger(join(dir, "shift", "ledger.jsonl"));
    expect(memEvents.some((e) => e.type === "memory_updated")).toBe(true);
  });

  it("refuses stepDelayMs > 0 when synthetic is false", () => {
    const dir = makeTempDir("vp-daemon-nodelay-");
    const nonFakePorts = createFakePorts() as unknown as Record<string, Record<PropertyKey, unknown>>;
    const strippedPorts = Object.fromEntries(
      Object.entries(nonFakePorts).map(([k, v]) => {
        const clone = Object.create(Object.getPrototypeOf(v) as object) as Record<
          PropertyKey,
          unknown
        >;
        Object.assign(clone, v);
        delete clone[Symbol.for("vegapunk.fakePort")];
        return [k, clone];
      })
    ) as unknown as ReturnType<typeof createFakePorts>;

    expect(
      () =>
        new VegapunkDaemon({
          shiftId: "real-nodelay",
          shiftDir: join(dir, "shift"),
          stateDir: join(dir, "state"),
          policy: TEST_POLICY,
          ports: strippedPorts,
          synthetic: false,
          stepDelayMs: 500,
        })
    ).toThrow("--step-delay-ms is prohibited in real shifts");
  });

  it("retries deterministic Lilith violations before push, routes LLM doubts to NEEDS_HUMAN, and closes rejected PRs", async () => {
    // 1. Deterministic Lilith fail triggers Edison retry BEFORE push (0 rejected PRs created)
    const dir = makeTempDir("vp-lilith-prepush-");
    const portsRetry = createFakePorts([sampleIssue]);
    let fixCalls = 0;
    let diffCalls = 0;
    const prePushLilith: Gate = {
      id: "adversarial_check",
      async run() {
        diffCalls += 1;
        return diffCalls === 1
          ? {
              gateId: "adversarial_check",
              status: "fail",
              reason: "Lilith blocked unsafe diff patterns: Introduced eslint-disable suppression",
              evidence: { stage: "deterministic", costUsd: 0.01 },
            }
          : {
              gateId: "adversarial_check",
              status: "pass",
              reason: "Clean diff",
              evidence: { stage: "deterministic", costUsd: 0.01 },
            };
      },
    };
    portsRetry.fixer = {
      fake: true,
      async fix(req) {
        fixCalls += 1;
        return { ok: true, summary: `Fix ${req.attempt}`, costUsd: 0.05 };
      },
    };
    const retryDaemon = new VegapunkDaemon({
      shiftId: "lilith-prepush",
      shiftDir: join(dir, "shift-retry"),
      stateDir: join(dir, "state-retry"),
      policy: { ...TEST_POLICY, concurrency: 1, maxFixAttempts: 3 },
      ports: portsRetry,
      synthetic: true,
      extraGates: [prePushLilith],
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const retrySummary = await retryDaemon.run();
    expect(retrySummary.outcomes[0]?.finalState).toBe("MERGED");
    expect(fixCalls).toBe(2);
    expect(portsRetry.scm.snapshot().prs).toHaveLength(1);

    // 2. Subjective LLM opinion ("inconclusive") opens PR and routes to NEEDS_HUMAN instead of hard REJECT
    const portsHuman = createFakePorts([sampleIssue]);
    const llmDoubtLilith: Gate = {
      id: "adversarial_check",
      async run() {
        return {
          gateId: "adversarial_check",
          status: "inconclusive",
          reason: "Lilith red-team opinion flagged potential risk (requires human review)",
          evidence: { stage: "omega_redteam", verdict: "BLOCK" },
        };
      },
    };
    const humanDaemon = new VegapunkDaemon({
      shiftId: "lilith-human",
      shiftDir: join(dir, "shift-human"),
      stateDir: join(dir, "state-human"),
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports: portsHuman,
      synthetic: true,
      extraGates: [llmDoubtLilith],
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const humanSummary = await humanDaemon.run();
    expect(humanSummary.outcomes[0]?.finalState).toBe("NEEDS_HUMAN");
    expect(portsHuman.scm.snapshot().labels[101]).toContain("needs-human");

    // 3. Downstream Sonar REJECT closes PR and deletes remote branch cleanly
    const portsReject = createFakePorts([sampleIssue]);
    portsReject.quality.setPrGate(101, {
      status: "ERROR",
      resolvedIssueKeys: [],
      newIssueKeys: ["NEW-1"],
    });
    const rejectDaemon = new VegapunkDaemon({
      shiftId: "reject-cleanup",
      shiftDir: join(dir, "shift-rej"),
      stateDir: join(dir, "state-rej"),
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports: portsReject,
      synthetic: true,
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const rejectSummary = await rejectDaemon.run();
    expect(rejectSummary.outcomes[0]?.finalState).toBe("REJECTED");
    expect(portsReject.scm.snapshot().prs[0]?.state).toBe("closed");
    expect(portsReject.scm.snapshot().pushedBranches).toEqual([]);
  });

  it("retries post-PR GitHub Actions CI failures when PR-attributable, holds pre-existing main failures, and rejects exhausted retries", async () => {
    const dir = makeTempDir("vp-pr-ci-loop-");
    expect(parseCiReferencedFiles(" ")).toEqual([]);
    expect(
      parseCiReferencedFiles("TS1005 in src/inject/dynamic-theme/variables.ts(831,20) and src\\helpers.ts")
    ).toEqual(["src/inject/dynamic-theme/variables.ts", "src/helpers.ts"]);

    const preExisting = assessCiFailureOrigin({
      issueFile: "src/ui/options/index.tsx",
      changedFiles: ["src/ui/options/index.tsx"],
      mainCiGreen: false,
      failures: [
        {
          name: "Run code tests",
          conclusion: "failure",
          logTail: "TS1005 in src/inject/dynamic-theme/variables.ts:831",
        },
      ],
    });
    expect(preExisting.origin).toBe("preexisting_main");
    expect(preExisting.fixable).toBe(false);

    const prBroken = assessCiFailureOrigin({
      issueFile: "src/ui/options/index.tsx",
      changedFiles: ["src/ui/options/index.tsx"],
      mainCiGreen: false,
      failures: [
        {
          name: "Run code tests",
          conclusion: "failure",
          logTail: "TS1005 in src/ui/options/index.tsx:42",
        },
      ],
    });
    expect(prBroken.origin).toBe("pr");
    expect(prBroken.fixable).toBe(true);
    expect(
      buildCiFailureFeedback({
        failures: prBroken.referencedFiles.length > 0 ? [{ name: "Run code tests", conclusion: "failure", logTail: "TS1005" }] : [],
        diff: "diff --git a/x b/x",
        attemptNumber: 1,
      })
    ).toContain("CI retry #1");

    // 1. PR-caused CI failure gets fixed by Edison on CI retry #1 -> re-pushed -> MERGED
    const portsHeal = createFakePorts([sampleIssue]);
    const healFixCalls: Array<{ attempt: number; feedback?: string }> = [];
    portsHeal.fixer = {
      fake: true,
      async fix(req) {
        healFixCalls.push({ attempt: req.attempt, feedback: req.feedback });
        return { ok: true, summary: `Fix ${req.attempt}`, costUsd: 0.1 };
      },
    };
    let pushCount = 0;
    const origPush = portsHeal.scm.pushBranch.bind(portsHeal.scm);
    portsHeal.scm.pushBranch = async (wt, br) => {
      pushCount += 1;
      return origPush(wt, br);
    };
    let ciPollCount = 0;
    portsHeal.scm.pullRequestCiStatus = async () => {
      ciPollCount += 1;
      if (ciPollCount === 1) {
        return { status: "PENDING", headSha: "sha1", failures: [], pendingNames: ["Build"], passingCount: 0 };
      }
      if (ciPollCount === 2) {
        return {
          status: "FAIL",
          headSha: "sha1",
          failures: [
            {
              name: "Build & Bundle",
              conclusion: "failure",
              htmlUrl: "https://github.com/o/r/actions/runs/1/job/2",
              summary: "Rollup TS error",
              logTail: `error TS2304 in ${sampleIssue.file}:10`,
            },
          ],
          pendingNames: [],
          passingCount: 1,
        };
      }
      return { status: "PASS", headSha: "sha2", failures: [], pendingNames: [], passingCount: 2 };
    };

    const healDaemon = new VegapunkDaemon({
      shiftId: "ci-heal",
      shiftDir: join(dir, "shift-heal"),
      stateDir: join(dir, "state-heal"),
      policy: { ...TEST_POLICY, concurrency: 1, maxPrCiRetries: 2 },
      ports: portsHeal,
      synthetic: true,
      extraGates: [new LilithAdversarialGate()],
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const healSummary = await healDaemon.run();
    expect(healSummary.outcomes[0]?.finalState).toBe("MERGED");
    expect(pushCount).toBe(2);
    expect(healFixCalls).toHaveLength(2);
    expect(healFixCalls[1]?.feedback).toContain("GitHub Actions CI checks failed");
    expect(healFixCalls[1]?.feedback).toContain("error TS2304");
    expect(healSummary.outcomes[0]?.costUsd).toBe(0.2);

    // 2. Pre-existing failure on base branch (mainCiGreen: false + unrelated file) -> NEEDS_HUMAN
    const portsMainRed = createFakePorts([sampleIssue]);
    portsMainRed.scm.mainStatus = async () => ({ ciGreen: false, sonarGateOk: true });
    portsMainRed.scm.pullRequestCiStatus = async () => ({
      status: "FAIL",
      headSha: "sha-red",
      failures: [
        {
          name: "Run code tests",
          conclusion: "failure",
          logTail: "TS1005 in src/inject/dynamic-theme/variables.ts:831",
        },
      ],
      pendingNames: [],
      passingCount: 1,
    });
    const mainRedDaemon = new VegapunkDaemon({
      shiftId: "ci-main-red",
      shiftDir: join(dir, "shift-main-red"),
      stateDir: join(dir, "state-main-red"),
      policy: { ...TEST_POLICY, concurrency: 1, maxPrCiRetries: 2 },
      ports: portsMainRed,
      synthetic: true,
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const mainRedSummary = await mainRedDaemon.run();
    expect(mainRedSummary.outcomes[0]?.finalState).toBe("NEEDS_HUMAN");
    const mainRedLedger = readLedger(join(dir, "shift-main-red", "ledger.jsonl"));
    expect(mainRedLedger.filter((e) => e.type === "fix_started")).toHaveLength(1);

    // 3. Persistent PR-caused CI failure after exhausting maxPrCiRetries -> REJECTED
    const portsFailCi = createFakePorts([sampleIssue]);
    portsFailCi.scm.pullRequestCiStatus = async () => ({
      status: "FAIL",
      headSha: "sha-fail",
      failures: [
        {
          name: "Build & Bundle",
          conclusion: "failure",
          logTail: `TS2322 in ${sampleIssue.file}:5`,
        },
      ],
      pendingNames: [],
      passingCount: 0,
    });
    const failCiDaemon = new VegapunkDaemon({
      shiftId: "ci-exhaust",
      shiftDir: join(dir, "shift-exhaust"),
      stateDir: join(dir, "state-exhaust"),
      policy: { ...TEST_POLICY, concurrency: 1, maxPrCiRetries: 1 },
      ports: portsFailCi,
      synthetic: true,
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const failCiSummary = await failCiDaemon.run();
    expect(failCiSummary.outcomes[0]?.finalState).toBe("REJECTED");

    // 4. Previously merged PR on the same branch name must NOT be reused by vp_commit_push / vp_open_pr
    const portsPriorMerged = createFakePorts([sampleIssue]);
    let pushedFresh = 0;
    let openedFresh = 0;
    portsPriorMerged.scm.findPullRequest = async () => ({
      number: 47,
      url: "https://github.com/org/repo/pull/47",
      branch: `vegapunk/${sampleIssue.key}`,
      state: "merged",
    });
    const origPriorPush = portsPriorMerged.scm.pushBranch.bind(portsPriorMerged.scm);
    portsPriorMerged.scm.pushBranch = async (wt, br) => {
      pushedFresh += 1;
      return origPriorPush(wt, br);
    };
    portsPriorMerged.scm.openPullRequest = async (branch, _title, _body) => {
      openedFresh += 1;
      return {
        number: 48,
        url: "https://github.com/org/repo/pull/48",
        branch,
        state: "open",
      };
    };
    const priorMergedDaemon = new VegapunkDaemon({
      shiftId: "prior-merged-new-pr",
      shiftDir: join(dir, "shift-prior-merged"),
      stateDir: join(dir, "state-prior-merged"),
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports: portsPriorMerged,
      synthetic: true,
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const priorMergedSummary = await priorMergedDaemon.run();
    expect(priorMergedSummary.outcomes[0]?.finalState).toBe("MERGED");
    expect(pushedFresh).toBe(1);
    expect(openedFresh).toBe(1);
  });

  it("normalizes modified worktree EOF newlines/BOM and retries REJECTED issues during patrol with past-mistake lessons", async () => {
    const dir = makeTempDir("vp-patrol-retry-");
    const wtDir = join(dir, "wt");
    mkdirSync(wtDir, { recursive: true });
    execFileSync("git", ["init"], { cwd: wtDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: wtDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: wtDir, stdio: "ignore" });

    const srcFile = join(wtDir, "widget.tsx");
    writeFileSync(srcFile, "export const x = 1;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: wtDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: wtDir, stdio: "ignore" });

    // Simulate LLM writing unintended BOM, stray control char, and missing trailing newline
    writeFileSync(srcFile, "\uFEFFexport const x\u0007 = 2;", "utf8");
    const normalized = await normalizeModifiedWorktreeFiles(wtDir);
    expect(normalized).toEqual(["widget.tsx"]);
    expect(readFileSync(srcFile, "utf8")).toBe("export const x = 2;\n");

    const snippets = extractErrorLineSnippets(
      wtDir,
      "/tmp/work/widget.tsx\n  1:17  error  Parsing error: ';' expected\n"
    );
    expect(snippets).toContain("Snippet around widget.tsx:1:");
    expect(snippets).toContain(">>>    1 | export const x = 2;");

    const issue: SonarIssue = {
      key: "PATROL-R1",
      rule: "typescript:S6852",
      type: "CODE_SMELL",
      severity: "MAJOR",
      file: "src/ui/widget.tsx",
      effortMinutes: 5,
      message: "Elements with role='button' must be focusable.",
    };

    const memory = new VegapunkOmegaMemory(
      join(dir, "memory", "negative-learning.json"),
      join(dir, "memory", "rule-metrics.json")
    );
    await memory.recordRuleConflict({
      projectKey: "org_proj",
      rule: issue.rule,
      baseModel: "test-model",
      reason: "sonar_pr_gate: SonarQube PR quality gate is ERROR",
      issueKey: "OLD-KEY",
      costUsd: 0.1,
    });
    const lessons = await memory.getRecentConflictLessons({
      projectKey: "org_proj",
      rule: issue.rule,
      baseModel: "test-model",
    });
    expect(lessons).toHaveLength(1);

    const ports = createFakePorts([issue]);
    const fixFeedbacks: Array<string | undefined> = [];
    let attemptNum = 0;
    const origFix = ports.fixer.fix.bind(ports.fixer);
    ports.fixer.fix = async (params) => {
      fixFeedbacks.push(params.feedback);
      attemptNum += 1;
      return origFix(params);
    };

    // Fail tests during initial run (attempts 1..2 with maxFixAttempts=2), pass on patrol reclaim
    let testRuns = 0;
    ports.testRunner.run = async (_wt, phase) => {
      if (phase === "before") {
        return { passed: true, total: 1, failed: 0 };
      }
      testRuns += 1;
      if (testRuns <= 2) {
        return {
          passed: false,
          total: 1,
          failed: 1,
          failureOutput: "/tmp/work/src/ui/widget.tsx\n  12:2  error  Newline required at end of file  eol-last",
        };
      }
      return { passed: true, total: 1, failed: 0 };
    };

    const shiftDir = join(dir, "shift");
    const daemon = new VegapunkDaemon({
      shiftId: "patrol-retry-01",
      shiftDir,
      stateDir: join(dir, "state"),
      policy: {
        ...TEST_POLICY,
        concurrency: 1,
        maxFixAttempts: 2,
        retryRejectedInPatrol: true,
        maxPatrolRetries: 1,
        budget: { maxUsd: 25, maxTirionRuns: 20, tirionTimeoutMs: 10_000 },
      },
      ports,
      synthetic: true,
      memory,
      projectKey: "org_proj",
      fixerModelId: "test-model",
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 1,
    });

    const summary = await daemon.run();
    expect(attemptNum).toBe(3); // 2 failed attempts + 1 patrol reclaim attempt
    expect(summary.outcomes).toHaveLength(1);
    expect(summary.outcomes[0]?.finalState).toBe("MERGED");

    // Verify patrol reclaim fed both Omega memory & past-mistake rejection feedback to Edison
    const reclaimFeedback = fixFeedbacks[2] ?? "";
    expect(reclaimFeedback).toContain("Previous Rejection Summary:");
    expect(reclaimFeedback).toContain("Lessons Learned (MUST AVOID REPEATING):");
    expect(reclaimFeedback).toContain("Omega Memory Rule Conflicts");

    const ledgerEvents = readLedger(join(shiftDir, "ledger.jsonl"));
    expect(
      ledgerEvents.some(
        (e) => e.type === "issue_claimed" && e.message.includes("reclaimed rejected PATROL-R1")
      )
    ).toBe(true);
    expect(ledgerEvents.some((e) => e.type === "pr_merged" && e.issueKey === "PATROL-R1")).toBe(
      true
    );

    const parsedMistakes = buildPastMistakeFeedback({ events: ledgerEvents, issue });
    expect(parsedMistakes.maxAttemptSeen).toBeGreaterThanOrEqual(3);
    expect(reconstructIssueFromLedger(ledgerEvents, "PATROL-R1")?.rule).toBe(issue.rule);
  });

  it("resumes an incomplete checkpoint even when its stored workflow graphFingerprint differs", async () => {
    const dir = makeTempDir("vp-resume-graph-change-");
    const stateDir = join(dir, "state");
    const shiftDir = join(dir, "shift");
    const issue: SonarIssue = {
      key: "LEGACY-CP-1",
      rule: "typescript:S1481",
      type: "CODE_SMELL",
      severity: "MINOR",
      file: "src/a.ts",
      effortMinutes: 5,
      message: "Remove unused variable",
    };

    const ports = createFakePorts([issue]);
    const origFix = ports.fixer.fix.bind(ports.fixer);
    ports.fixer.fix = async (params) => {
      if (params.attempt === 1) {
        throw new Error("Simulated crash mid-fix");
      }
      return origFix(params);
    };

    const daemon1 = new VegapunkDaemon({
      shiftId: "resume-graph-01",
      shiftDir,
      stateDir,
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports,
      synthetic: true,
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });

    await daemon1.run();

    // Simulate an older pre-PR-#52 checkpoint with a stale graphFingerprint & without priorState/initialFeedback
    const cpPath = join(stateDir, "checkpoints", `${issue.key}.json`);
    const saved = JSON.parse(readFileSync(cpPath, "utf8")) as {
      checkpoint: Record<string, unknown> & { state: { input?: Record<string, unknown> } };
    };
    expect(saved.checkpoint.phase).not.toBe("finished");
    saved.checkpoint.graphFingerprint = "0000000000000000000000000000000000000000000000000000000000000000";
    if (saved.checkpoint.state?.input) {
      delete saved.checkpoint.state.input.priorState;
      delete saved.checkpoint.state.input.initialFeedback;
    }
    writeFileSync(cpPath, JSON.stringify(saved, null, 2), "utf8");

    const daemon2 = new VegapunkDaemon({
      shiftId: "resume-graph-01",
      shiftDir,
      stateDir,
      policy: { ...TEST_POLICY, concurrency: 1 },
      ports: createFakePorts([issue]),
      synthetic: true,
      heartbeatIntervalMs: 0,
      gatePollIntervalMs: 1,
      patrolTicks: 0,
    });
    const summary = await daemon2.run();
    expect(summary.resumed).toBe(true);
    expect(summary.outcomes[0]?.finalState).toBe("MERGED");
  });
});
