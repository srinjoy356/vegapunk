import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseLedgerEvent, type LedgerEvent } from "@vegapunk/contract";
import {
  SlackDeliveryError,
  createMemorySlackReceiptStore,
  formatMorningReportSlackPayload,
  generateMorningReport,
  loadSlackConfigFromEnv,
  publishMorningReportToSlack,
  type MorningReportOutput,
  type SlackReceiptStore,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeSlackToken(tag = "1"): string {
  return ["xoxb", "sim", tag, "0001"].join("-");
}

function loadFixtureEvents(): LedgerEvent[] {
  const raw = readFileSync(resolve(process.cwd(), "fixtures/dev-ledger.jsonl"), "utf8");
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => parseLedgerEvent(JSON.parse(l)));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("report: Slack configuration & formatting", () => {
  it("disables Slack when SLACK_ENABLED is unset or false and validates missing token/channel", () => {
    expect(loadSlackConfigFromEnv({})).toEqual({ enabled: false });
    expect(loadSlackConfigFromEnv({ SLACK_ENABLED: "false" })).toEqual({ enabled: false });

    expect(() => loadSlackConfigFromEnv({ SLACK_ENABLED: "true" })).toThrowError(
      SlackDeliveryError
    );
    try {
      loadSlackConfigFromEnv({ SLACK_ENABLED: "true" });
    } catch (err) {
      expect((err as SlackDeliveryError).kind).toBe("config_error");
      expect((err as Error).message).toContain("SLACK_BOT_TOKEN");
    }

    const token = makeFakeSlackToken("cfg");
    try {
      loadSlackConfigFromEnv({ SLACK_ENABLED: "true", SLACK_BOT_TOKEN: token });
      expect.unreachable("expected missing channel error");
    } catch (err) {
      expect(err).toBeInstanceOf(SlackDeliveryError);
      expect((err as SlackDeliveryError).kind).toBe("config_error");
      expect((err as Error).message).toContain("SLACK_CHANNEL_ID");
      expect((err as Error).message).not.toContain(token);
    }

    const cfg = loadSlackConfigFromEnv({
      SLACK_ENABLED: "true",
      SLACK_BOT_TOKEN: token,
      SLACK_CHANNEL_ID: "C01234567",
      SLACK_MAX_RETRIES: "3",
    });
    expect(cfg).toEqual({
      enabled: true,
      token,
      channelId: "C01234567",
      apiBaseUrl: "https://slack.com/api",
      timeoutMs: 15_000,
      maxRetries: 3,
    });
  });

  it("formats generated Morning Report with Morning Newspaper sections, all 6 agent sign-offs, PR links, Sonar delta, and omits local-only reportUrl", () => {
    const events = loadFixtureEvents();
    const report = generateMorningReport(events, {
      satelliteNotes: {
        shaka: "Prioritized high-impact source fixes cleanly.",
      },
      sonarEvidence: {
        before: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-20T01:00:00Z",
          debtMinutes: 600,
          bugs: 10,
          vulnerabilities: 2,
          codeSmells: 80,
          securityHotspots: 1,
          totalIssues: 93,
        },
        after: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-20T05:00:00Z",
          debtMinutes: 550,
          bugs: 8,
          vulnerabilities: 2,
          codeSmells: 75,
          securityHotspots: 1,
          totalIssues: 86,
        },
      },
    });

    const localOnlyPayload = formatMorningReportSlackPayload(report, {
      channelId: "C_TEST",
      reportUrl: "file:///D:/VegaPunk/runs/fake-s01/report.html",
    });
    const serializedLocal = JSON.stringify(localOnlyPayload);
    expect(localOnlyPayload.channel).toBe("C_TEST");
    expect(serializedLocal).toContain("fake-s01");
    expect(serializedLocal).toContain("*Headline Numbers*");
    expect(serializedLocal).toContain("*Merged (evidence-gated):*\\n5");
    expect(serializedLocal).toContain("*Needs You:*\\n1");
    expect(serializedLocal).toContain("*Rejected by Verifier:*\\n1");
    expect(serializedLocal).toContain("*Rolled Back:*\\n1");
    expect(serializedLocal).toContain("*Crashes / Retries:*");
    expect(serializedLocal).toContain("93 → 86");
    expect(serializedLocal).toContain("*WHAT WENT WRONG (Rejected / Rolled Back / Crashes)*");
    expect(serializedLocal).toContain("*Evidence Badges (Merged Fixes)*");
    expect(serializedLocal).toContain("*Satellite Sign-Off*");
    expect(serializedLocal).toContain("*Shaka:* Prioritized high-impact source fixes cleanly.");
    expect(serializedLocal).toContain("*Edison:*");
    expect(serializedLocal).toContain("*Pythagoras:*");
    expect(serializedLocal).toContain("*York:*");
    expect(serializedLocal).toContain("*Atlas:*");
    expect(serializedLocal).toContain("*Lilith:*");
    expect(serializedLocal).toContain("https://github.com/srinjoy356/night-shift-target/pull/");
    expect(serializedLocal).not.toContain("file:///");
    expect(serializedLocal).not.toContain("View Morning Report");

    const actionBlocks = localOnlyPayload.blocks.filter((b) => b.type === "actions");
    expect(actionBlocks).toHaveLength(1);
    const approveBtn = actionBlocks[0]?.elements?.[0];
    expect(
      approveBtn && typeof approveBtn === "object" && "action_id" in approveBtn
        ? approveBtn.action_id
        : ""
    ).toBe("vegapunk_approve_pr:VP-104");
    expect(
      approveBtn &&
        typeof approveBtn === "object" &&
        "text" in approveBtn &&
        typeof approveBtn.text === "object"
        ? approveBtn.text.text
        : ""
    ).toBe("Approve PR #101 (VP-104)");
    expect(
      JSON.parse(
        approveBtn && typeof approveBtn === "object" && "value" in approveBtn
          ? approveBtn.value
          : "{}"
      )
    ).toEqual({
      shiftId: "fake-s01",
      issueKey: "VP-104",
      prUrl: "https://github.com/srinjoy356/night-shift-target/pull/101",
      prNumber: 101,
    });

    const withHttpUrl = formatMorningReportSlackPayload(report, {
      channelId: "C_TEST",
      reportUrl: "https://reports.example.com/shifts/fake-s01",
    });
    expect(JSON.stringify(withHttpUrl)).toContain(
      "<https://reports.example.com/shifts/fake-s01|View Morning Report>"
    );
  });

  it("handles empty ledgers and safely truncates long reports within Slack block limits", () => {
    const emptyReport = generateMorningReport([]);
    const emptyPayload = formatMorningReportSlackPayload(emptyReport, {
      channelId: "C_EMPTY",
    });
    expect(emptyPayload.text).toContain("unknown");
    expect(emptyPayload.text).toContain(
      "0 attempted | 0 merged (evidence-gated) | 0 needs you | 0 rejected | 0 rolled back"
    );

    const bigEvents: LedgerEvent[] = [];
    for (let i = 1; i <= 120; i += 1) {
      bigEvents.push({
        v: 1,
        id: `long-shift:VP-${i}:pr_merged:1`,
        seq: i,
        ts: "2026-12-20T02:00:00Z",
        shiftId: "long-shift",
        agent: "atlas",
        type: "pr_merged",
        issueKey: `VP-${i}`,
        state: "MERGED",
        message: `Merged very verbose fix description ${"x".repeat(40)}`,
        evidence: {
          prUrl: `https://github.com/org/repo/pull/${i}`,
          sonarUrl: `https://sonarcloud.io/project/issues?id=proj&open=VP-${i}`,
          commitSha: "abcdef1234567",
          debtMinutes: 10,
          costUsd: 0.05,
        },
      });
    }
    const longReport = generateMorningReport(bigEvents);
    const payload = formatMorningReportSlackPayload(longReport, { channelId: "C_LONG" });
    expect(payload.blocks.length).toBeLessThanOrEqual(45);
    expect(payload.text.length).toBeLessThanOrEqual(3_500);
    for (const block of payload.blocks) {
      if (block.text) {
        expect(block.text.text.length).toBeLessThanOrEqual(3_000);
      }
    }
    expect(JSON.stringify(payload)).toContain("more item(s).");
  });
});

describe("report: Slack chat.postMessage delivery, retries & deduplication", () => {
  function sampleReport(shiftId = "shift-01"): MorningReportOutput {
    const events = loadFixtureEvents().map((e) => ({ ...e, shiftId }));
    return generateMorningReport(events);
  }

  it("publishes once, persists receipt, and skips duplicates on retry or resumed shift", async () => {
    const dir = makeTempDir("vp-slack-dedup-");
    const receiptPath = join(dir, "slack-delivery.json");
    const receiptStore: SlackReceiptStore = {
      read: (shiftId) => {
        if (!existsSync(receiptPath)) return null;
        const parsed = JSON.parse(readFileSync(receiptPath, "utf8")) as {
          shiftId: string;
        };
        return parsed.shiftId === shiftId ? (parsed as never) : null;
      },
      write: (receipt) => writeFileSync(receiptPath, JSON.stringify(receipt), "utf8"),
    };
    const token = makeFakeSlackToken("send");
    const config = loadSlackConfigFromEnv({
      SLACK_ENABLED: "true",
      SLACK_BOT_TOKEN: token,
      SLACK_CHANNEL_ID: "C999",
    });
    if (!config.enabled) throw new Error("expected enabled");

    let fetchCalls = 0;
    let seenAuthHeader = "";
    const fetchImpl = async (_input: string | URL | Request, init?: RequestInit) => {
      fetchCalls += 1;
      seenAuthHeader = String((init?.headers as Record<string, string>)?.Authorization ?? "");
      return new Response(
        JSON.stringify({ ok: true, channel: "C999", ts: "1734700000.000100" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const report = sampleReport("shift-dedup");
    const first = await publishMorningReportToSlack(report, {
      config,
      receiptStore,
      fetchImpl,
      now: () => new Date("2026-12-20T06:00:00Z"),
    });
    expect(first.status).toBe("sent");
    expect(first.attempts).toBe(1);
    expect(first.ts).toBe("1734700000.000100");
    expect(seenAuthHeader).toBe(`Bearer ${token}`);
    expect(existsSync(receiptPath)).toBe(true);

    // Resumed shift / repeated report publish must skip without calling Slack API again
    const second = await publishMorningReportToSlack(report, {
      config,
      receiptStore,
      fetchImpl,
    });
    expect(second.status).toBe("skipped_duplicate");
    expect(second.attempts).toBe(0);
    expect(second.ts).toBe("1734700000.000100");
    expect(fetchCalls).toBe(1);
  });

  it("retries boundedly on Slack 429 rate limits and transient network failures without leaking token", async () => {
    const token = makeFakeSlackToken("rate");
    const config = loadSlackConfigFromEnv({
      SLACK_ENABLED: "true",
      SLACK_BOT_TOKEN: token,
      SLACK_CHANNEL_ID: "C888",
      SLACK_MAX_RETRIES: "2",
    });
    if (!config.enabled) throw new Error("expected enabled");

    const receiptStore = createMemorySlackReceiptStore();
    const sleeps: number[] = [];
    let attempt = 0;
    const rateThenOkFetch = async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ ok: false, error: "ratelimited" }), {
          status: 429,
          headers: { "Retry-After": "1" },
        });
      }
      if (attempt === 2) {
        throw new Error(`socket hang up with ${token}`);
      }
      return new Response(
        JSON.stringify({ ok: true, channel: "C888", ts: "1734700001.000200" }),
        { status: 200 }
      );
    };

    const okRes = await publishMorningReportToSlack(sampleReport("shift-retry"), {
      config,
      receiptStore,
      fetchImpl: rateThenOkFetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(okRes.status).toBe("sent");
    expect(okRes.attempts).toBe(3);
    expect(sleeps).toEqual([1000, 500]);

    // Exhausted network failures throw sanitized SlackDeliveryError and write NO receipt
    const failStore = createMemorySlackReceiptStore();
    let failedCalls = 0;
    try {
      await publishMorningReportToSlack(sampleReport("shift-net-fail"), {
        config,
        receiptStore: failStore,
        fetchImpl: async () => {
          failedCalls += 1;
          throw new Error(`ECONNRESET ${token}`);
        },
        sleep: async () => {},
      });
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(SlackDeliveryError);
      expect((err as SlackDeliveryError).kind).toBe("network_error");
      expect((err as Error).message).not.toContain(token);
    }
    expect(failedCalls).toBe(3);
    expect(failStore.read("shift-net-fail")).toBeNull();
  });

  it("fails fast without retrying on invalid_auth and channel_not_found/not_in_channel errors", async () => {
    const token = makeFakeSlackToken("auth");
    const config = loadSlackConfigFromEnv({
      SLACK_ENABLED: "true",
      SLACK_BOT_TOKEN: token,
      SLACK_CHANNEL_ID: "C_BAD",
      SLACK_MAX_RETRIES: "2",
    });
    if (!config.enabled) throw new Error("expected enabled");

    let authCalls = 0;
    try {
      await publishMorningReportToSlack(sampleReport("shift-auth"), {
        config,
        fetchImpl: async () => {
          authCalls += 1;
          return new Response(
            JSON.stringify({ ok: false, error: "invalid_auth" }),
            { status: 200 }
          );
        },
      });
      expect.unreachable("should fail auth");
    } catch (err) {
      expect((err as SlackDeliveryError).kind).toBe("auth_error");
      expect((err as SlackDeliveryError).slackError).toBe("invalid_auth");
      expect((err as Error).message).not.toContain(token);
    }
    expect(authCalls).toBe(1);

    let channelCalls = 0;
    try {
      await publishMorningReportToSlack(sampleReport("shift-chan"), {
        config,
        fetchImpl: async () => {
          channelCalls += 1;
          return new Response(
            JSON.stringify({ ok: false, error: "channel_not_found" }),
            { status: 200 }
          );
        },
      });
      expect.unreachable("should fail channel");
    } catch (err) {
      expect((err as SlackDeliveryError).kind).toBe("channel_error");
      expect((err as SlackDeliveryError).slackError).toBe("channel_not_found");
    }
    expect(channelCalls).toBe(1);
  });

  it("strips noisy tool traces in WHAT WENT WRONG inside the Morning Report Slack payload", () => {
    const events = loadFixtureEvents();
    const baseEvents = [
      ...events,
      {
        v: 1 as const,
        id: "fake-s01:VP-NOISY:issue_rejected:1",
        seq: 999,
        ts: "2026-12-20T05:00:00Z",
        shiftId: "fake-s01",
        agent: "pythagoras" as const,
        type: "issue_rejected" as const,
        issueKey: "VP-NOISY",
        state: "REJECTED" as const,
        message:
          "Rejected VP-NOISY: fixer_completed failed tool: shell, cd /wt && git diff tool: read_slice, src/x.ts",
      },
    ];
    const rep = generateMorningReport(baseEvents);
    const payload = formatMorningReportSlackPayload(rep, { channelId: "C_REPORT" });
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain("*WHAT WENT WRONG (Rejected / Rolled Back / Crashes)*");
    expect(serialized).toContain("VP-NOISY");
    expect(serialized).not.toContain("git diff tool: read_slice");
    expect(serialized).toContain("\"action_id\":\"vegapunk_approve_pr:VP-104\"");
    expect(serialized).not.toContain("vegapunk_approve_pr:VP-NOISY");
  });

  it("batches >5 Needs You approval buttons, skips items without PR URLs, and formats single Sonar snapshots", () => {
    const base = loadFixtureEvents();
    const extraEvents = [...base];
    for (let i = 1; i <= 5; i += 1) {
      extraEvents.push({
        v: 1,
        id: `fake-s01:VP-EX-${i}:queued_for_human:1`,
        seq: 1100 + i,
        ts: "2026-12-20T05:10:00Z",
        shiftId: "fake-s01",
        agent: "lilith",
        type: "queued_for_human",
        issueKey: `VP-VERY-LONG-ISSUE-KEY-FOR-TRUNCATION-CHECK-NUMBER-${i}-ABCDE-${"X".repeat(25)}`,
        state: "NEEDS_HUMAN",
        message: `Queued extra #${i}`,
        evidence: { prUrl: `https://github.com/srinjoy356/darkreader/pull/${200 + i}` },
      });
    }
    extraEvents.push({
      v: 1,
      id: "fake-s01:VP-NO-PR:queued_for_human:1",
      seq: 1110,
      ts: "2026-12-20T05:11:00Z",
      shiftId: "fake-s01",
      agent: "shaka",
      type: "queued_for_human",
      issueKey: "VP-NO-PR",
      state: "NEEDS_HUMAN",
      message: "Awaiting PR creation",
    });

    const repBeforeOnly = generateMorningReport(extraEvents, {
      sonarEvidence: {
        before: {
          projectKey: "srinjoy356_darkreader",
          capturedAt: "2026-12-20T01:00:00Z",
          debtMinutes: 400,
          bugs: 5,
          vulnerabilities: 1,
          codeSmells: 40,
          securityHotspots: 0,
          totalIssues: 46,
        },
      },
    });
    const payload = formatMorningReportSlackPayload(repBeforeOnly, { channelId: "C_BATCH" });
    const actionsBlocks = payload.blocks.filter((b) => b.type === "actions");
    expect(actionsBlocks).toHaveLength(2);
    expect(actionsBlocks[0]?.elements).toHaveLength(5);
    expect(actionsBlocks[1]?.elements).toHaveLength(1);
    const secondBtn = actionsBlocks[1]?.elements?.[0];
    expect(
      secondBtn && typeof secondBtn === "object" && "text" in secondBtn && typeof secondBtn.text === "object"
        ? secondBtn.text.text.length
        : 0
    ).toBeLessThanOrEqual(75);
    expect(JSON.stringify(payload)).toContain("SonarQube Baseline Snapshot");
    expect(JSON.stringify(payload)).not.toContain("vegapunk_approve_pr:VP-NO-PR");
  });

  it("includes rule, file, failed gates, and approval mode in Slack Morning Report blocks", () => {
    const base = loadFixtureEvents();
    const enriched = [
      ...base,
      {
        v: 1 as const,
        id: "fake-s01:VP-ENRICH-H:issue_claimed:1",
        seq: 1200,
        ts: "2026-12-20T06:00:00Z",
        shiftId: "fake-s01",
        agent: "shaka" as const,
        type: "issue_claimed" as const,
        issueKey: "VP-ENRICH-H",
        state: "CLAIMED" as const,
        message: "Shaka claimed VP-ENRICH-H (MAJOR CODE_SMELL)",
        data: { rule: "typescript:S1082", file: "src/a.tsx" },
      },
      {
        v: 1 as const,
        id: "fake-s01:VP-ENRICH-H:queued_for_human:1",
        seq: 1201,
        ts: "2026-12-20T06:01:00Z",
        shiftId: "fake-s01",
        agent: "lilith" as const,
        type: "queued_for_human" as const,
        issueKey: "VP-ENRICH-H",
        state: "NEEDS_HUMAN" as const,
        message: "Queued VP-ENRICH-H for human review: adversarial check flagged accessibility",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/301" },
      },
      {
        v: 1 as const,
        id: "fake-s01:VP-ENRICH-R:issue_claimed:1",
        seq: 1202,
        ts: "2026-12-20T06:02:00Z",
        shiftId: "fake-s01",
        agent: "shaka" as const,
        type: "issue_claimed" as const,
        issueKey: "VP-ENRICH-R",
        state: "CLAIMED" as const,
        message: "Shaka claimed VP-ENRICH-R (CRITICAL BUG)",
        data: { rule: "typescript:S3358", file: "src/b.ts" },
      },
      {
        v: 1 as const,
        id: "fake-s01:VP-ENRICH-R:gate_result:1",
        seq: 1203,
        ts: "2026-12-20T06:03:00Z",
        shiftId: "fake-s01",
        agent: "pythagoras" as const,
        type: "gate_result" as const,
        issueKey: "VP-ENRICH-R",
        message: "Gate sonar_pr_gate failed",
        data: { gate: { gateId: "sonar_pr_gate", status: "FAIL" } },
      },
      {
        v: 1 as const,
        id: "fake-s01:VP-ENRICH-R:issue_rejected:1",
        seq: 1204,
        ts: "2026-12-20T06:04:00Z",
        shiftId: "fake-s01",
        agent: "pythagoras" as const,
        type: "issue_rejected" as const,
        issueKey: "VP-ENRICH-R",
        state: "REJECTED" as const,
        message: "Rejected VP-ENRICH-R: Sonar quality gate ERROR\ntirion: provider retry 1, rate limited",
      },
      {
        v: 1 as const,
        id: "fake-s01:VP-ENRICH-M:pr_merged:1",
        seq: 1205,
        ts: "2026-12-20T06:05:00Z",
        shiftId: "fake-s01",
        agent: "lilith" as const,
        type: "pr_merged" as const,
        issueKey: "VP-ENRICH-M",
        state: "MERGED" as const,
        message: "Human approved merge",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/302", debtMinutes: 10 },
        data: { humanApproved: true },
      },
    ];
    const rep = generateMorningReport(enriched);
    const payload = formatMorningReportSlackPayload(rep, { channelId: "C_ENRICH" });
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain("rule:`typescript:S1082`");
    expect(serialized).toContain("file:`src/a.tsx`");
    expect(serialized).toContain("failed:`sonar_pr_gate`");
    expect(serialized).toContain("approved:human");
    expect(serialized).not.toContain("tirion: provider retry");
  });

  it("uploads Morning Newspaper PNG via Slack external upload v2 when inlineNewspaperPng is supplied", async () => {
    const token = makeFakeSlackToken("png");
    const config = loadSlackConfigFromEnv({
      SLACK_ENABLED: "true",
      SLACK_BOT_TOKEN: token,
      SLACK_CHANNEL_ID: "C_PNG",
    });
    if (!config.enabled) throw new Error("expected enabled");

    const seenUrls: string[] = [];
    const seenBodies = new Map<string, string>();
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (typeof init?.body === "string") {
        seenBodies.set(url, init.body);
      }
      if (url.endsWith("/chat.postMessage")) {
        return new Response(JSON.stringify({ ok: true, ts: "1700000000.1", channel: "C_PNG" }), { status: 200 });
      }
      if (url.endsWith("/files.getUploadURLExternal")) {
        return new Response(
          JSON.stringify({ ok: true, upload_url: "https://files.slack.com/upload/v1/abc", file_id: "F12345" }),
          { status: 200 }
        );
      }
      if (url.startsWith("https://files.slack.com/upload/")) {
        return new Response("OK", { status: 200 });
      }
      if (url.endsWith("/files.completeUploadExternal")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    };

    const res = await publishMorningReportToSlack(generateMorningReport(loadFixtureEvents()), {
      config,
      fetchImpl,
      inlineNewspaperPng: Buffer.from("png-mock-data", "utf8"),
    });
    expect(res.status).toBe("sent");
    expect(res.fileUploaded).toBe(true);
    expect(res.fileId).toBe("F12345");
    expect(seenUrls).toEqual([
      "https://slack.com/api/chat.postMessage",
      "https://slack.com/api/files.getUploadURLExternal",
      "https://files.slack.com/upload/v1/abc",
      "https://slack.com/api/files.completeUploadExternal",
    ]);
    const completeBody = seenBodies.get("https://slack.com/api/files.completeUploadExternal") ?? "";
    expect(completeBody).toContain("Morning Newspaper");
    expect(completeBody).not.toContain("Full WebUI");
  });
});
