import { describe, expect, it } from "vitest";
import {
  ALLOWED_TRANSITIONS,
  FAKE_PORT_SYMBOL,
  FakePortInRealShiftError,
  ISSUE_STATES,
  assertNoFakes,
  assertTransition,
  canTransition,
  decide,
  formatEventId,
  isFakePort,
  isTerminalState,
  parseLedgerEvent,
  parsePolicy,
  safeParseLedgerEvent,
  type GateResult,
  type Policy,
  type PortBundle,
} from "./index.js";

const BASE_POLICY: Policy = {
  version: 1,
  shiftHours: 8,
  maxIssues: 40,
  concurrency: 2,
  autoMerge: true,
  maxChangedLines: 40,
  neverAutoMerge: ["VULNERABILITY", "SECURITY_HOTSPOT"],
  budget: {
    maxUsd: 25,
    maxTirionRuns: 80,
    tirionTimeoutMs: 900000,
  },
  patrol: {
    pollMs: 300000,
  },
};

function makeGate(
  gateId: string,
  status: GateResult["status"],
  reason = "ok"
): GateResult {
  return { gateId, status, reason, evidence: {} };
}

describe("contract: LedgerEvent", () => {
  it("formats deterministic idempotent event IDs", () => {
    expect(formatEventId("s1217", "S1481", "pr_opened", 1)).toBe(
      "s1217:S1481:pr_opened:1"
    );
  });

  it("parses valid real and synthetic ledger events", () => {
    const ev = parseLedgerEvent({
      v: 1,
      id: "s1217:S1481:pr_opened:1",
      seq: 1,
      ts: "2026-12-17T03:13:00+05:30",
      shiftId: "s1217",
      agent: "edison",
      type: "pr_opened",
      issueKey: "S1481",
      state: "PR_OPEN",
      message: "PR #14 opened for S1481",
      evidence: {
        branch: "vegapunk/S1481",
        commitSha: "a1b2c3d",
      },
      synthetic: true,
    });
    expect(ev.seq).toBe(1);
    expect(ev.synthetic).toBe(true);
  });

  it("rejects malformed ledger events via safeParseLedgerEvent", () => {
    const res = safeParseLedgerEvent({
      v: 1,
      id: "bad",
      seq: 0,
      ts: "not-a-timestamp",
      shiftId: "s1",
      agent: "unknown",
      type: "pr_opened",
      message: "oops",
    });
    expect(res.success).toBe(false);
  });
});

describe("contract: state machine", () => {
  it("identifies terminal states accurately", () => {
    expect(isTerminalState("NEEDS_HUMAN")).toBe(true);
    expect(isTerminalState("REJECTED")).toBe(true);
    expect(isTerminalState("ROLLED_BACK")).toBe(true);
    expect(isTerminalState("MERGED")).toBe(false);
    expect(isTerminalState("QUEUED")).toBe(false);
  });

  it("allows every declared transition and rejects every undeclared transition", () => {
    for (const from of ISSUE_STATES) {
      const allowed = ALLOWED_TRANSITIONS[from];
      for (const to of ISSUE_STATES) {
        const expected = allowed.includes(to);
        if (from === "MERGED" && to === "ROLLED_BACK") {
          expect(canTransition(from, to, "atlas")).toBe(true);
          expect(canTransition(from, to, "shaka")).toBe(false);
          expect(canTransition(from, to)).toBe(true);
        } else if (from === "REJECTED" && to === "CLAIMED") {
          expect(canTransition(from, to, "shaka")).toBe(true);
          expect(canTransition(from, to, "edison")).toBe(false);
          expect(canTransition(from, to)).toBe(true);
        } else {
          expect(canTransition(from, to)).toBe(expected);
        }
      }
    }
  });

  it("throws descriptive error on assertTransition failure", () => {
    expect(() => assertTransition("MERGED", "ROLLED_BACK", "edison")).toThrow(
      /Illegal issue state transition: MERGED -> ROLLED_BACK by agent 'edison'/
    );
    expect(() => assertTransition("QUEUED", "MERGED")).toThrow(
      /Illegal issue state transition: QUEUED -> MERGED/
    );
    expect(() => assertTransition("QUEUED", "CLAIMED", "shaka")).not.toThrow();
  });
});

describe("contract: decide()", () => {
  it("returns NEEDS_HUMAN when no gate results exist", () => {
    const out = decide([], BASE_POLICY, { key: "I1", type: "BUG" });
    expect(out.decision).toBe("NEEDS_HUMAN");
  });

  it("returns REJECT if any gate fails even if others pass or are inconclusive", () => {
    const out = decide(
      [
        makeGate("tests_green", "pass"),
        makeGate("scope_ok", "inconclusive", "timed out"),
        makeGate("sonar_pr_gate", "fail", "new bug introduced"),
      ],
      BASE_POLICY,
      { key: "I1", type: "BUG" }
    );
    expect(out.decision).toBe("REJECT");
    expect(out.reasons).toEqual(["sonar_pr_gate: new bug introduced"]);
  });

  it("returns NEEDS_HUMAN if no gate fails and any gate is inconclusive", () => {
    const out = decide(
      [
        makeGate("tests_green", "pass"),
        makeGate("sonar_pr_gate", "inconclusive", "poller timed out"),
      ],
      BASE_POLICY,
      { key: "I1", type: "CODE_SMELL" }
    );
    expect(out.decision).toBe("NEEDS_HUMAN");
  });

  it("returns NEEDS_HUMAN for VULNERABILITY and SECURITY_HOTSPOT even when all gates pass", () => {
    const vuln = decide(
      [makeGate("tests_green", "pass"), makeGate("sonar_pr_gate", "pass")],
      BASE_POLICY,
      { key: "V1", type: "vulnerability" }
    );
    expect(vuln.decision).toBe("NEEDS_HUMAN");

    const hotspot = decide(
      [makeGate("tests_green", "pass"), makeGate("sonar_pr_gate", "pass")],
      BASE_POLICY,
      { key: "H1", type: "SECURITY_HOTSPOT" }
    );
    expect(hotspot.decision).toBe("NEEDS_HUMAN");
  });

  it("returns NEEDS_HUMAN when autoMerge is false even when all gates pass", () => {
    const out = decide(
      [makeGate("tests_green", "pass"), makeGate("sonar_pr_gate", "pass")],
      { ...BASE_POLICY, autoMerge: false },
      { key: "B1", type: "BUG" }
    );
    expect(out.decision).toBe("NEEDS_HUMAN");
  });

  it("returns MERGE when all gates pass, type is auto-mergeable, and autoMerge is true", () => {
    const out = decide(
      [makeGate("tests_green", "pass"), makeGate("sonar_pr_gate", "pass")],
      BASE_POLICY,
      { key: "B1", type: "BUG" }
    );
    expect(out.decision).toBe("MERGE");
    expect(out.reasons).toHaveLength(2);
  });

  it("validates policy schema", () => {
    expect(parsePolicy(BASE_POLICY)).toEqual(BASE_POLICY);
    expect(() => parsePolicy({ ...BASE_POLICY, version: 2 })).toThrow();
  });
});

describe("contract: assertNoFakes()", () => {
  const realBundle: PortBundle = {
    issueSource: { listOpenIssues: async () => [], getIssue: async () => null },
    fixer: { fix: async () => ({ ok: true, summary: "ok" }) },
    worktree: {
      prepare: async () => "/tmp/wt",
      reset: async () => {},
      remove: async () => {},
    },
    testRunner: {
      run: async () => ({
        passed: true,
        total: 1,
        failed: 0,
        durationMs: 10,
      }),
    },
    scm: {
      findPullRequest: async () => null,
      pushBranch: async () => ({ commitSha: "abc" }),
      openPullRequest: async () => ({
        number: 1,
        url: "https://example.com",
        headBranch: "b",
        state: "open",
      }),
      mergePullRequest: async () => {},
      labelPullRequest: async () => {},
      revertMerged: async () => ({
        number: 2,
        url: "https://example.com/2",
        headBranch: "rev",
        state: "open",
      }),
      mainStatus: async () => ({ ciGreen: true, sonarGateOk: true }),
    },
    quality: {
      pullRequestGate: async () => ({
        status: "OK",
        resolvedIssueKeys: [],
        newIssueKeys: [],
      }),
      projectDebtMinutes: async () => 0,
    },
    clock: { now: () => new Date(), sleep: async () => {} },
  };

  it("accepts real ports and rejects any fake-tagged port", () => {
    expect(isFakePort(null)).toBe(false);
    expect(isFakePort(realBundle.scm)).toBe(false);
    expect(() => assertNoFakes(realBundle)).not.toThrow();

    const fakeBundle: PortBundle = {
      ...realBundle,
      scm: { ...realBundle.scm, [FAKE_PORT_SYMBOL]: true },
    };
    expect(isFakePort(fakeBundle.scm)).toBe(true);
    expect(() => assertNoFakes(fakeBundle)).toThrow(FakePortInRealShiftError);
  });
});
