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
  readTargetGitHubConfig,
  sanitizeSingleSegment,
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

  it("covers validation, .env.example fallback, alreadyMerged, closed/conflict PRs, and Slack error edges", async () => {
    expect(sanitizeSingleSegment(undefined)).toBe("");
    expect(sanitizeSingleSegment("../bad/dir")).toBe("..baddir");
    expect(parseGitHubOwnerRepo("not-a-repo")).toBeNull();
    expect(parseGitHubPrUrl("not-a-url")).toBeNull();
    expect(parseGitHubPrUrl("http://github.com/a/b/pull/1")).toBeNull();
    expect(parseGitHubPrUrl("https://gitlab.com/a/b/pull/1")).toBeNull();
    expect(parseGitHubPrUrl("https://github.com/a/b/issues/1")).toBeNull();

    const emptyDir = makeTempDir("vp-empty-");
    const prevGhTok = process.env.TARGET_GITHUB_TOKEN;
    const prevLegacyTok = process.env.GITHUB_TOKEN;
    const prevRepoUrl = process.env.TARGET_REPO_URL;
    const prevSlackSecret = process.env.SLACK_SIGNING_SECRET;
    delete process.env.TARGET_GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.TARGET_REPO_URL;
    delete process.env.SLACK_SIGNING_SECRET;

    try {
      expect(readTargetGitHubConfig(emptyDir)).toBeNull();
      const missingEnv = await approveAndMergePullRequest(emptyDir, { issueKey: "VP-1", prNumber: 1 });
      expect(missingEnv.status).toBe(500);

      writeFileSync(
        join(emptyDir, ".env.example"),
        [
          "# comment",
          'TARGET_GITHUB_TOKEN="ghp_example_tok"',
          "TARGET_REPO_URL='https://github.com/srinjoy356/darkreader'",
          "GITHUB_API_BASE_URL=https://api.github.com///",
          "TARGET_SONAR_KEY=srinjoy356_darkreader",
          "",
        ].join("\n"),
        "utf8"
      );
      const cfgFromExample = readTargetGitHubConfig(emptyDir);
      expect(cfgFromExample?.apiBaseUrl).toBe("https://api.github.com");

      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "  " })).status).toBe(400);
      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "VP-1", prUrl: "bad" })).status).toBe(400);
      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "VP-1" })).status).toBe(400);

      mkdirSync(join(emptyDir, "runs", "s-edge"), { recursive: true });
      mkdirSync(join(emptyDir, ".vegapunk", "s-edge", "checkpoints"), { recursive: true });
      writeFileSync(join(emptyDir, ".vegapunk", "s-edge", "checkpoints", "VP-ALREADY.json"), "{badjson", "utf8");
      writeFileSync(
        join(emptyDir, "runs", "s-edge", "ledger.jsonl"),
        [
          "not-json-torn-line",
          JSON.stringify({
            v: 1,
            id: "s-edge:VP-ALREADY:queued:1",
            seq: 3,
            ts: "2026-12-21T01:00:00Z",
            shiftId: "s-edge",
            agent: "shaka",
            type: "queued_for_human",
            issueKey: "VP-ALREADY",
            state: "NEEDS_HUMAN",
            message: "Queued",
            evidence: {
              branch: "vegapunk/VP-ALREADY",
              commitSha: "abc999",
              sonarUrl: "https://sonarcloud.io/summary/new_code?id=s&pullRequest=7",
              debtMinutes: 20,
            },
          }),
          JSON.stringify({
            v: 1,
            id: "s-edge:VP-DUP:pr_merged:4",
            seq: 4,
            ts: "2026-12-21T01:05:00Z",
            shiftId: "s-edge",
            agent: "shaka",
            type: "pr_merged",
            issueKey: "VP-DUP",
            state: "MERGED",
            message: "Already merged in ledger",
          }),
        ].join("\n") + "\n",
        "utf8"
      );

      const edgeFetch = async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.startsWith("https://hooks.slack.com/")) {
          throw new Error("slack follow-up unreachable");
        }
        if (method === "GET" && url.endsWith("/pulls/502")) {
          return new Response("upstream error", { status: 500 });
        }
        if (method === "GET" && url.endsWith("/pulls/7")) {
          return new Response(
            JSON.stringify({ state: "closed", merged: true, merge_commit_sha: "mergedsha7", html_url: "https://github.com/srinjoy356/darkreader/pull/7" }),
            { status: 200 }
          );
        }
        if (method === "GET" && url.endsWith("/pulls/8")) {
          return new Response(JSON.stringify({ state: "closed", merged: false }), { status: 200 });
        }
        if (method === "GET" && url.endsWith("/pulls/9")) {
          return new Response(JSON.stringify({ state: "open", merged: false }), { status: 200 });
        }
        if (method === "PUT" && url.endsWith("/pulls/9/merge")) {
          return new Response(JSON.stringify({ merged: false, message: "Merge conflict" }), { status: 409 });
        }
        if (method === "GET" && url.endsWith("/pulls/10")) {
          return new Response(JSON.stringify({ state: "open", merged: false }), { status: 200 });
        }
        if (method === "PUT" && url.endsWith("/pulls/10/merge")) {
          return new Response("gateway error", { status: 502 });
        }
        return new Response("{}", { status: 200 });
      };

      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "VP-502", prNumber: 502 }, { fetchImpl: edgeFetch })).status).toBe(502);
      const alreadyRes = await approveAndMergePullRequest(
        emptyDir,
        { shiftId: "s-edge", issueKey: "VP-ALREADY", prNumber: 7 },
        { fetchImpl: edgeFetch }
      );
      expect(alreadyRes.ok).toBe(true);
      expect(alreadyRes.alreadyMerged).toBe(true);
      expect(alreadyRes.ledgerUpdated).toBe(true);

      const dupLedgerRes = await approveAndMergePullRequest(
        emptyDir,
        { shiftId: "s-edge", issueKey: "VP-DUP", prNumber: 7 },
        { fetchImpl: edgeFetch }
      );
      expect(dupLedgerRes.ok).toBe(true);
      expect(dupLedgerRes.ledgerUpdated).toBe(false);

      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "VP-8", prNumber: 8 }, { fetchImpl: edgeFetch })).status).toBe(409);
      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "VP-9", prNumber: 9 }, { fetchImpl: edgeFetch })).status).toBe(409);
      expect((await approveAndMergePullRequest(emptyDir, { issueKey: "VP-10", prNumber: 10 }, { fetchImpl: edgeFetch })).status).toBe(502);

      const approveMw = createPrApproveMiddleware(emptyDir, { fetchImpl: edgeFetch });
      expect((await invokeMiddleware(approveMw, "POST", "x".repeat(5000))).status).toBe(413);
      expect((await invokeMiddleware(approveMw, "POST", "{invalid")).status).toBe(400);

      expect(verifySlackSignature({ signingSecret: "s", timestampHeader: undefined, signatureHeader: "v0=a", rawBody: "" })).toBe(false);
      expect(verifySlackSignature({ signingSecret: "s", timestampHeader: "abc", signatureHeader: "v0=a", rawBody: "" })).toBe(false);
      expect(verifySlackSignature({ signingSecret: "s", timestampHeader: "100", signatureHeader: "v0=a", rawBody: "", nowMs: 1_000_000_000 })).toBe(false);
      expect(verifySlackSignature({ signingSecret: "s", timestampHeader: "1000", signatureHeader: "v0=short", rawBody: "", nowMs: 1_000_000 })).toBe(false);

      const slackMw = createSlackInteractionsMiddleware(emptyDir, {
        fetchImpl: edgeFetch,
        awaitBackground: true,
      });
      expect((await invokeMiddleware(slackMw, "GET")).status).toBe(405);
      expect((await invokeMiddleware(slackMw, "POST", "x".repeat(70000))).status).toBe(413);
      expect((await invokeMiddleware(slackMw, "POST", "   ")).status).toBe(400);
      expect((await invokeMiddleware(slackMw, "POST", "foo=bar")).status).toBe(400);
      expect((await invokeMiddleware(slackMw, "POST", "{badjson")).status).toBe(400);
      expect((await invokeMiddleware(slackMw, "POST", JSON.stringify({ type: "view_submission" }))).status).toBe(200);
      expect((await invokeMiddleware(slackMw, "POST", JSON.stringify({ type: "block_actions", actions: [{ action_id: "other", value: "{}" }] }))).status).toBe(200);
      expect((await invokeMiddleware(slackMw, "POST", JSON.stringify({ type: "block_actions", actions: [{ action_id: "vegapunk_approve_pr:X", value: "{bad" }] }))).status).toBe(400);

      // Already-merged + failed-merge Slack branches with failing response_url (gracefully caught)
      expect((await invokeMiddleware(slackMw, "POST", JSON.stringify({
        type: "block_actions",
        response_url: "https://hooks.slack.com/actions/T/B/1",
        user: { name: "Alice" },
        actions: [{ action_id: "vegapunk_approve_pr:VP-7", value: JSON.stringify({ issueKey: "VP-ALREADY", prNumber: 7 }) }],
      }))).status).toBe(200);
      expect((await invokeMiddleware(slackMw, "POST", JSON.stringify({
        type: "block_actions",
        user: { id: "U9" },
        actions: [{ action_id: "vegapunk_approve_pr:VP-8", value: JSON.stringify({ issueKey: "VP-8", prNumber: 8 }) }],
      }))).status).toBe(200);

      // Async immediate ack path (awaitBackground = false)
      let processedResolve: ((r: unknown) => void) | undefined;
      const processedPromise = new Promise((r) => { processedResolve = r; });
      const asyncSlackMw = createSlackInteractionsMiddleware(emptyDir, {
        fetchImpl: edgeFetch,
        onActionProcessed: (r) => processedResolve?.(r),
      });
      const ack = await invokeMiddleware(asyncSlackMw, "POST", JSON.stringify({
        type: "block_actions",
        actions: [{ action_id: "vegapunk_approve_pr:VP-9", value: JSON.stringify({ issueKey: "VP-9", prNumber: 9 }) }],
      }));
      expect(ack.status).toBe(200);
      expect(ack.body).toContain("Processing approval for PR #9");
      await processedPromise;
    } finally {
      if (prevGhTok !== undefined) process.env.TARGET_GITHUB_TOKEN = prevGhTok;
      if (prevLegacyTok !== undefined) process.env.GITHUB_TOKEN = prevLegacyTok;
      if (prevRepoUrl !== undefined) process.env.TARGET_REPO_URL = prevRepoUrl;
      if (prevSlackSecret !== undefined) process.env.SLACK_SIGNING_SECRET = prevSlackSecret;
    }
  });
});
