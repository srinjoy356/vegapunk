import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILDING_DISPLAY,
  buildApiUrl,
  buildReportSatelliteCards,
  buildStaticShiftLedgerUrl,
  buildStaticShiftMetaUrl,
  cleanSatNoteText,
  clearIssueError,
  countLogsByAgent,
  executeReportPrApproval,
  filterAndReverseLogs,
  formatBuildingLabel,
  formatIncidentPreview,
  formatProviderBadge,
  formatShortTime,
  issueAccentColor,
  ledgerTypeStyle,
  nextProviderKind,
  parseJsonlEvents,
  parseProviderState,
  parseStaticReplayManifest,
  resolveShiftSelectStreamMode,
  computeFloatingMenuPosition,
  sanitizeShiftId,
  toUiEvent,
} from "./cityViewHelpers.js";

describe("city: cityViewHelpers", () => {
  it("sanitizes shift IDs and constructs API/static URLs safely", () => {
    expect(sanitizeShiftId("real-check-01/../../etc")).toBe("real-check-01....etc");
    expect(sanitizeShiftId("!!!")).toBe("default");
    expect(buildApiUrl("shift", "night 01")).toBe("./api/shift?shift=night01");
    expect(buildApiUrl("stream", "night-01", 42.9)).toBe(
      "./api/stream?shift=night-01&lastSeq=42"
    );
    expect(buildStaticShiftLedgerUrl("night-01")).toBe("./shifts/night-01.jsonl");
    expect(buildStaticShiftMetaUrl("night-01")).toBe("./shifts/night-01.meta.json");
  });

  it("parses static replay manifest objects and arrays defensively", () => {
    const fromArray = parseStaticReplayManifest([
      {
        id: "official-night-01",
        source: "runs",
        eventCount: 120,
        updatedAt: "2026-12-21T06:00:00Z",
        hasHeartbeat: false,
        hasReport: true,
        hasSonarEvidence: true,
      },
      { id: "" },
    ]);
    expect(fromArray).toHaveLength(1);
    expect(fromArray[0]?.id).toBe("official-night-01");

    const fromObj = parseStaticReplayManifest({
      shifts: [{ id: "pull-plug", source: "fixtures", eventCount: 12 }],
    });
    expect(fromObj[0]?.source).toBe("fixtures");
    expect(parseStaticReplayManifest("invalid")).toEqual([]);
  });

  it("parses JSONL ignoring torn trailing lines and projects fixture events into UI state", () => {
    const fixtureRaw = readFileSync(
      resolve(process.cwd(), "fixtures/dev-ledger.jsonl"),
      "utf8"
    );
    const events = parseJsonlEvents(`${fixtureRaw}\n{"corrupt":true`);
    expect(events.length).toBeGreaterThan(10);

    const uiEvents = events.map(toUiEvent);
    expect(uiEvents.some((e) => e.type === "shift_started" && e.payload?.shift)).toBe(true);
    expect(uiEvents.some((e) => e.type === "batch_selected" && typeof e.payload?.total === "number")).toBe(
      true
    );

    const lilithEvent = toUiEvent({
      v: 1,
      id: "s:k:gate_result:1",
      seq: 99,
      ts: "2026-12-20T12:00:00+05:30",
      shiftId: "s",
      agent: "lilith",
      type: "gate_result",
      issueKey: "K1",
      message: "Lilith gate passed",
      data: {
        gate: { gateId: "adversarial_check", status: "pass", reason: "Clean diff" },
      },
      evidence: { debtMinutes: 10 },
    });
    expect(lilithEvent.payload?.tier).toBe(2);
    expect(lilithEvent.payload?.debt_minutes).toBe(10);

    const cards = buildReportSatelliteCards(events, {
      shaka: "**Triaged** `K1` cleanly.",
    });
    expect(cards).toHaveLength(6);
    expect(cards[0]?.text).toBe("Triaged K1 cleanly.");
    expect(cleanSatNoteText("C:\\Users\\Demo\\.vegapunk\\wt\\s1\\k1\\file.ts fixed")).toBe(
      "file.ts fixed"
    );
  });

  it("formats buildings, timestamps, colors, badge styles, and ledger log filters", () => {
    expect(BUILDING_DISPLAY.shaka_dome).toBe("Shaka Dome");
    expect(formatBuildingLabel("shaka_dome")).toBe("Shaka Dome");
    expect(formatBuildingLabel("unknown_zone")).toBe("UNKNOWN ZONE");
    expect(formatShortTime("2026-12-20T21:15:30+05:30")).toBe("21:15:30");
    expect(issueAccentColor("MERGED")).toBe("#34d399");
    expect(issueAccentColor("NEEDS_HUMAN")).toBe("#fbbf24");
    expect(issueAccentColor("REJECTED")).toBe("#f43f5e");
    expect(issueAccentColor("FIXING")).toBe("#38bdf8");

    expect(ledgerTypeStyle("pr_merged")["--px-type-border"]).toBe("#10b981");
    expect(ledgerTypeStyle("crash_detected")["--px-type-border"]).toBe("#f43f5e");
    expect(ledgerTypeStyle("pr_opened")["--px-type-border"]).toBe("#00d9ff");
    expect(ledgerTypeStyle("budget_update")["--px-type-border"]).toBe("#f59e0b");
    expect(ledgerTypeStyle("agent_handoff")["--px-type-border"]).toBe("#a855f7");
    expect(ledgerTypeStyle("other")["--px-type-border"]).toBe("#334155");

    const logs = [
      { agent: "shaka", seq: 1 },
      { agent: "edison", seq: 2 },
      { agent: "shaka", seq: 3 },
    ];
    expect(countLogsByAgent(logs)).toEqual({ all: 3, shaka: 2, edison: 1 });
    expect(filterAndReverseLogs(logs, "all").map((l) => l.seq)).toEqual([3, 2, 1]);
    expect(filterAndReverseLogs(logs, "shaka").map((l) => l.seq)).toEqual([3, 1]);
  });

  it("parses, formats, and toggles Tirion provider states", () => {
    expect(parseProviderState(null)).toBeNull();
    expect(parseProviderState({ provider: "other", profile: "x", model: "y" })).toBeNull();

    const ollama = parseProviderState({
      provider: "ollama",
      profile: "ollama",
      model: "qwen3.5:9b",
      ollamaHost: "http://localhost:11434",
    });
    expect(ollama).not.toBeNull();
    expect(nextProviderKind(ollama!.provider)).toBe("nvidia");
    expect(formatProviderBadge(ollama!)).toEqual({
      label: "OLLAMA",
      sublabel: "qwen3.5:9b",
      accent: "#34d399",
    });

    const nvidia = parseProviderState({
      provider: "nvidia",
      profile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
    });
    expect(nvidia).not.toBeNull();
    expect(nextProviderKind(nvidia!.provider)).toBe("ollama");
    expect(formatProviderBadge(nvidia!)).toEqual({
      label: "NVIDIA",
      sublabel: "nemotron-3.5-lightning-30b-a3b",
      accent: "#38bdf8",
    });

    const noisy = formatIncidentPreview(
      "Rejected AaKUUrP25: fixer_completed: [fallback -> ollama] tool: shell, cd C:\\x\\y tool: read_slice, src/utils/text.ts",
      120
    );
    expect(noisy.truncated).toBe(true);
    expect(noisy.summary).not.toContain("tool: shell");
    expect(noisy.full).toContain("tool: shell");

    const cleanShort = formatIncidentPreview("Rejected X1: tests_green failed", 120);
    expect(cleanShort.truncated).toBe(false);
    expect(cleanShort.summary).toBe("Rejected X1: tests_green failed");

    const trimmedSep = formatIncidentPreview(
      "Rejected X2: fixer_completed:, ; - tool: shell, cd C:\\x",
      200
    );
    expect(trimmedSep.summary).toBe("Rejected X2: fixer_completed …");
    expect(trimmedSep.truncated).toBe(true);
  });

  it("handles Morning Newspaper PR approval state updates cleanly", async () => {
    expect(clearIssueError({ A: "err" }, "B")).toEqual({ A: "err" });
    expect(clearIssueError({ A: "err", B: "x" }, "A")).toEqual({ B: "x" });

    let approving: string | null = null;
    let confirm: string | null = "VP-1";
    let errors: Record<string, string> = { "VP-1": "old error" };
    await executeReportPrApproval({
      issueKey: "VP-1",
      prUrl: "https://github.com/srinjoy356/darkreader/pull/1",
      onApprovePr: async () => ({ ok: true }),
      setApprovingKey: (v) => {
        approving = v;
      },
      setConfirmApproveKey: (v) => {
        confirm = v;
      },
      setApproveErrors: (up) => {
        errors = up(errors);
      },
    });
    expect(approving).toBeNull();
    expect(confirm).toBeNull();
    expect(errors).toEqual({});

    confirm = "VP-2";
    await executeReportPrApproval({
      issueKey: "VP-2",
      onApprovePr: async () => ({ ok: false, error: "Conflict 409" }),
      setApprovingKey: (v) => {
        approving = v;
      },
      setConfirmApproveKey: (v) => {
        confirm = v;
      },
      setApproveErrors: (up) => {
        errors = up(errors);
      },
    });
    expect(confirm).toBe("VP-2");
    expect(errors["VP-2"]).toBe("Conflict 409");
  });

  it("resolves shift stream mode for server vs static deployments and clamps floating menu coordinates", () => {
    expect(resolveShiftSelectStreamMode("runs", false)).toBe("file");
    expect(resolveShiftSelectStreamMode("fixtures", false)).toBe("file");
    expect(resolveShiftSelectStreamMode("runs", true)).toBe("live");
    expect(resolveShiftSelectStreamMode("fixtures", true)).toBe("replay");

    expect(computeFloatingMenuPosition({ left: 180, bottom: 42 }, 276, 1280)).toEqual({
      top: 48,
      left: 180,
    });
    expect(computeFloatingMenuPosition({ left: 1120, bottom: 42 }, 276, 1280)).toEqual({
      top: 48,
      left: 996,
    });
    expect(computeFloatingMenuPosition({ left: -20, bottom: 0 }, 276, 200)).toEqual({
      top: 8,
      left: 8,
    });
    expect(
      parseProviderState({
        provider: "ollama",
        profile: "ollama",
        model: "qwen3.5:9b",
        switchedByFallback: true,
        activeKeyLabel: "ollama",
      })
    ).toEqual({
      provider: "ollama",
      profile: "ollama",
      model: "qwen3.5:9b",
      ollamaHost: "http://localhost:11434",
      switchedByFallback: true,
      activeKeyLabel: "ollama",
    });
  });
});
