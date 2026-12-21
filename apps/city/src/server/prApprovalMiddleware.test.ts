import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  approveAndMergePullRequest,
  createPrApproveMiddleware,
  createSlackInteractionsMiddleware,
  parseGitHubOwnerRepo,
  parseGitHubPrUrl,
  verifySlackSignature,
} from "./prApprovalMiddleware.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function invokeMiddleware(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
  method: string,
  body?: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const req = new EventEmitter() as IncomingMessage;
    req.method = method;
    req.headers = headers;

    const resState: { status: number; chunks: Buffer[] } = { status: 200, chunks: [] };
    const res = {
      get statusCode() {
        return resState.status;
      },
      set statusCode(code: number) {
        resState.status = code;
      },
      setHeader() {},
      end(chunk?: unknown) {
        if (chunk !== undefined) {
          resState.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        resolve({
          status: resState.status,
          body: Buffer.concat(resState.chunks).toString("utf8"),
        });
      },
    } as unknown as ServerResponse;

    void Promise.resolve(handler(req, res));
    if (body !== undefined) {
      req.emit("data", Buffer.from(body, "utf8"));
    }
    req.emit("end");
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("city: prApprovalMiddleware & Slack interactions", () => {
  it("parses GitHub URLs, rejects foreign repos, merges PRs, and appends pr_merged ledger event", async () => {
    expect(parseGitHubOwnerRepo("https://github.com/srinjoy356/darkreader.git")).toEqual({
      owner: "srinjoy356",
      repo: "darkreader",
    });
    expect(parseGitHubPrUrl("https://github.com/srinjoy356/darkreader/pull/2")).toEqual({
      owner: "srinjoy356",
      repo: "darkreader",
      prNumber: 2,
    });
    expect(parseGitHubPrUrl("https://evil.example.com/srinjoy356/darkreader/pull/2")).toBeNull();

    const dir = makeTempDir("vp-pr-approve-");
    writeFileSync(
      join(dir, ".env"),
      [
        "TARGET_GITHUB_TOKEN=ghp_test_token_123456",
        "TARGET_REPO_URL=https://github.com/srinjoy356/darkreader",
        "TARGET_DEFAULT_BRANCH=main",
        "TARGET_SONAR_KEY=srinjoy356_darkreader",
        "SLACK_ENABLED=false",
        "",
      ].join("\n"),
      "utf8"
    );
    mkdirSync(join(dir, "runs", "night-s1"), { recursive: true });
    mkdirSync(join(dir, ".vegapunk", "night-s1", "checkpoints"), { recursive: true });
    writeFileSync(
      join(dir, "runs", "night-s1", "ledger.jsonl"),
      `${JSON.stringify({
        v: 1,
        id: "night-s1:VP-2:queued:1",
        seq: 10,
        ts: "2026-12-21T01:00:00Z",
        shiftId: "night-s1",
        agent: "shaka",
        type: "queued_for_human",
        issueKey: "VP-2",
        state: "NEEDS_HUMAN",
        message: "Queued VP-2",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/2" },
      })}\n`,
      "utf8"
    );
    writeFileSync(
      join(dir, ".vegapunk", "night-s1", "checkpoints", "VP-2.json"),
      JSON.stringify({
        checkpoint: { state: { input: { issue: { effortMinutes: 15 } } } },
      }),
      "utf8"
    );

    const foreign = await approveAndMergePullRequest(dir, {
      shiftId: "night-s1",
      issueKey: "VP-2",
      prUrl: "https://github.com/other/repo/pull/2",
    });
    expect(foreign.ok).toBe(false);
    expect(foreign.status).toBe(403);

    const calls: Array<{ url: string; method: string }> = [];
    const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "GET" && url.endsWith("/pulls/2")) {
        return new Response(
          JSON.stringify({
            state: "open",
            merged: false,
            html_url: "https://github.com/srinjoy356/darkreader/pull/2",
          }),
          { status: 200 }
        );
      }
      if (method === "PUT" && url.endsWith("/pulls/2/merge")) {
        return new Response(
          JSON.stringify({ merged: true, sha: "deadbeef123456" }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    };

    const mw = createPrApproveMiddleware(dir, { fetchImpl: mockFetch });
    const badMethod = await invokeMiddleware(mw, "GET");
    expect(badMethod.status).toBe(405);

    const approved = await invokeMiddleware(
      mw,
      "POST",
      JSON.stringify({
        shiftId: "night-s1",
        issueKey: "VP-2",
        prUrl: "https://github.com/srinjoy356/darkreader/pull/2",
      })
    );
    expect(approved.status).toBe(200);
    const parsed = JSON.parse(approved.body) as {
      ok: boolean;
      merged: boolean;
      commitSha: string;
      ledgerUpdated: boolean;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.merged).toBe(true);
    expect(parsed.commitSha).toBe("deadbeef123456");
    expect(parsed.ledgerUpdated).toBe(true);
    expect(calls.some((c) => c.method === "PUT" && c.url.endsWith("/pulls/2/merge"))).toBe(true);

    const ledgerLines = readFileSync(join(dir, "runs", "night-s1", "ledger.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { seq: number; type: string; state: string; evidence?: { debtMinutes?: number } });
    expect(ledgerLines).toHaveLength(2);
    expect(ledgerLines[1]?.seq).toBe(11);
    expect(ledgerLines[1]?.type).toBe("pr_merged");
    expect(ledgerLines[1]?.state).toBe("MERGED");
    expect(ledgerLines[1]?.evidence?.debtMinutes).toBe(15);
  });

  it("verifies Slack signatures and handles Morning Report Approve PR button via /api/slack/interactions", async () => {
    const dir = makeTempDir("vp-slack-int-");
    const signingSecret = "test_slack_signing_secret_123";
    writeFileSync(
      join(dir, ".env"),
      [
        "TARGET_GITHUB_TOKEN=ghp_test_token_123456",
        "TARGET_REPO_URL=https://github.com/srinjoy356/darkreader",
        "TARGET_DEFAULT_BRANCH=main",
        "TARGET_SONAR_KEY=srinjoy356_darkreader",
        `SLACK_SIGNING_SECRET=${signingSecret}`,
        "",
      ].join("\n"),
      "utf8"
    );
    mkdirSync(join(dir, "runs", "night-s2"), { recursive: true });
    writeFileSync(
      join(dir, "runs", "night-s2", "ledger.jsonl"),
      `${JSON.stringify({
        v: 1,
        id: "night-s2:VP-9:queued:1",
        seq: 4,
        ts: "2026-12-21T02:00:00Z",
        shiftId: "night-s2",
        agent: "shaka",
        type: "queued_for_human",
        issueKey: "VP-9",
        state: "NEEDS_HUMAN",
        message: "Queued VP-9",
        evidence: { prUrl: "https://github.com/srinjoy356/darkreader/pull/9" },
      })}\n`,
      "utf8"
    );

    const payloadJson = JSON.stringify({
      type: "block_actions",
      response_url: "https://hooks.slack.com/actions/T1/B1/abc",
      user: { id: "U123", username: "sourjya" },
      actions: [
        {
          action_id: "vegapunk_approve_pr:VP-9",
          value: JSON.stringify({
            shiftId: "night-s2",
            issueKey: "VP-9",
            prUrl: "https://github.com/srinjoy356/darkreader/pull/9",
            prNumber: 9,
          }),
        },
      ],
    });
    const formBody = `payload=${encodeURIComponent(payloadJson)}`;
    const nowMs = 1_766_300_000_000;
    const tsHeader = String(Math.floor(nowMs / 1000));
    const validSig = `v0=${createHmac("sha256", signingSecret)
      .update(`v0:${tsHeader}:${formBody}`, "utf8")
      .digest("hex")}`;

    expect(
      verifySlackSignature({
        signingSecret,
        timestampHeader: tsHeader,
        signatureHeader: validSig,
        rawBody: formBody,
        nowMs,
      })
    ).toBe(true);
    expect(
      verifySlackSignature({
        signingSecret,
        timestampHeader: tsHeader,
        signatureHeader: "v0=bad",
        rawBody: formBody,
        nowMs,
      })
    ).toBe(false);

    const postedFollowUps: Array<{ url: string; body: string }> = [];
    const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("https://hooks.slack.com/")) {
        postedFollowUps.push({ url, body: String(init?.body ?? "") });
        return new Response("ok", { status: 200 });
      }
      if (method === "GET" && url.endsWith("/pulls/9")) {
        return new Response(
          JSON.stringify({
            state: "open",
            merged: false,
            html_url: "https://github.com/srinjoy356/darkreader/pull/9",
          }),
          { status: 200 }
        );
      }
      if (method === "PUT" && url.endsWith("/pulls/9/merge")) {
        return new Response(
          JSON.stringify({ merged: true, sha: "cafebabe7890" }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    };

    const mw = createSlackInteractionsMiddleware(dir, {
      fetchImpl: mockFetch,
      nowMs: () => nowMs,
      awaitBackground: true,
    });

    const badSigResp = await invokeMiddleware(mw, "POST", formBody, {
      "x-slack-request-timestamp": tsHeader,
      "x-slack-signature": "v0=deadbeef",
    });
    expect(badSigResp.status).toBe(401);

    const okResp = await invokeMiddleware(mw, "POST", formBody, {
      "x-slack-request-timestamp": tsHeader,
      "x-slack-signature": validSig,
    });
    expect(okResp.status).toBe(200);
    expect(postedFollowUps).toHaveLength(1);
    expect(postedFollowUps[0]?.body).toContain("squash-merged PR #9 for *VP-9*");

    const ledgerLines = readFileSync(join(dir, "runs", "night-s2", "ledger.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { type: string; data?: { approvedVia?: string; slackUser?: string } });
    expect(ledgerLines).toHaveLength(2);
    expect(ledgerLines[1]?.type).toBe("pr_merged");
    expect(ledgerLines[1]?.data?.approvedVia).toBe("slack");
    expect(ledgerLines[1]?.data?.slackUser).toBe("sourjya");
  });
});
