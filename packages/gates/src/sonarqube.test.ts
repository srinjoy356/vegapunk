import { describe, expect, it } from "vitest";
import type { SonarAdapterConfig } from "./config.js";
import { AdapterHttpError, AdapterParseError } from "./errors.js";
import type { FetchLike } from "./http.js";
import {
  SonarIssueSourceAdapter,
  SonarQualityAdapter,
  parseSonarEffortMinutes,
  stripSonarComponentPrefix,
} from "./sonarqube.js";

const TEST_CONFIG: SonarAdapterConfig = {
  baseUrl: "https://sonarcloud.io",
  token: "sonar_secret_token_123456",
  projectKey: "Sourjya-Saha_marked",
  organization: "sourjya-saha",
  timeoutMs: 5_000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("sonarqube adapters", () => {
  it("parses Sonar effort strings and component prefixes accurately", () => {
    expect(parseSonarEffortMinutes("15min")).toBe(15);
    expect(parseSonarEffortMinutes("1h 30min")).toBe(90);
    expect(parseSonarEffortMinutes("2d 1h 5min")).toBe(1025);
    expect(parseSonarEffortMinutes("")).toBe(0);
    expect(parseSonarEffortMinutes(undefined)).toBe(0);

    expect(
      stripSonarComponentPrefix("Sourjya-Saha_marked:src/helpers.ts", "Sourjya-Saha_marked")
    ).toBe("src/helpers.ts");
    expect(stripSonarComponentPrefix("other:src/a.ts", "Sourjya-Saha_marked")).toBe(
      "src/a.ts"
    );
  });

  it("lists open issues and gets single issues via IssueSourcePort", async () => {
    const requestedUrls: string[] = [];
    const seenAuthHeaders: Array<string | null> = [];

    const fetchImpl: FetchLike = async (input, init) => {
      requestedUrls.push(String(input));
      seenAuthHeaders.push(new Headers(init?.headers).get("Authorization"));
      return jsonResponse({
        issues: [
          {
            key: "AaKIaQi2v2QS2ug_3gv7",
            rule: "typescript:S2310",
            type: "CODE_SMELL",
            severity: "MAJOR",
            component: "Sourjya-Saha_marked:src/helpers.ts",
            line: 361,
            message: "Loop counters should not be assigned to from within the loop body.",
            effort: "10min",
          },
        ],
      });
    };

    const source = new SonarIssueSourceAdapter({ config: TEST_CONFIG, fetchImpl });
    const list = await source.listOpenIssues(25);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      key: "AaKIaQi2v2QS2ug_3gv7",
      rule: "typescript:S2310",
      type: "CODE_SMELL",
      severity: "MAJOR",
      file: "src/helpers.ts",
      line: 361,
      message: "Loop counters should not be assigned to from within the loop body.",
      effortMinutes: 10,
    });
    expect(requestedUrls[0]).toContain("componentKeys=Sourjya-Saha_marked");
    expect(requestedUrls[0]).toContain("resolved=false");
    expect(requestedUrls[0]).toContain("ps=25");
    expect(requestedUrls[0]).toContain("organization=sourjya-saha");
    expect(seenAuthHeaders[0]).toBe("Bearer sonar_secret_token_123456");

    const single = await source.getIssue("AaKIaQi2v2QS2ug_3gv7");
    expect(single?.key).toBe("AaKIaQi2v2QS2ug_3gv7");
    expect(await source.listOpenIssues(0)).toEqual([]);
    expect(await source.getIssue("   ")).toBeNull();
  });

  it("returns null when getIssue receives an empty issues array", async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({ issues: [] });
    const source = new SonarIssueSourceAdapter({ config: TEST_CONFIG, fetchImpl });
    await expect(source.getIssue("MISSING_KEY")).resolves.toBeNull();
  });

  it("redacts tokens when SonarQube returns HTTP errors or network errors", async () => {
    const errorFetch: FetchLike = async () =>
      new Response(
        "Unauthorized token sonar_secret_token_123456 is invalid",
        { status: 401, statusText: "Unauthorized" }
      );
    const source = new SonarIssueSourceAdapter({
      config: TEST_CONFIG,
      fetchImpl: errorFetch,
    });

    await expect(source.listOpenIssues(5)).rejects.toThrow(AdapterHttpError);
    try {
      await source.listOpenIssues(5);
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain("sonar_secret_token_123456");
      expect(msg).toContain("***");
    }

    const networkFetch: FetchLike = async () => {
      throw new Error("connect failed using sonar_secret_token_123456");
    };
    const netSource = new SonarIssueSourceAdapter({
      config: TEST_CONFIG,
      fetchImpl: networkFetch,
    });
    try {
      await netSource.listOpenIssues(5);
    } catch (err) {
      expect(err).toBeInstanceOf(AdapterHttpError);
      expect((err as AdapterHttpError).status).toBe(0);
      expect((err as Error).message).not.toContain("sonar_secret_token_123456");
    }
  });

  it("throws AdapterParseError on empty, non-JSON, or malformed issue payloads", async () => {
    const emptyFetch: FetchLike = async () => new Response("", { status: 200 });
    const emptySource = new SonarIssueSourceAdapter({
      config: TEST_CONFIG,
      fetchImpl: emptyFetch,
    });
    await expect(emptySource.listOpenIssues(5)).rejects.toThrow(AdapterParseError);

    const badJsonFetch: FetchLike = async () =>
      new Response("{not-json", { status: 200 });
    const badJsonSource = new SonarIssueSourceAdapter({
      config: TEST_CONFIG,
      fetchImpl: badJsonFetch,
    });
    await expect(badJsonSource.listOpenIssues(5)).rejects.toThrow(AdapterParseError);

    const missingArrayFetch: FetchLike = async () => jsonResponse({ total: 1 });
    const missingArraySource = new SonarIssueSourceAdapter({
      config: TEST_CONFIG,
      fetchImpl: missingArrayFetch,
    });
    await expect(missingArraySource.listOpenIssues(5)).rejects.toThrow(
      AdapterParseError
    );

    const badIssueFetch: FetchLike = async () =>
      jsonResponse({ issues: [{ key: "K1" }] });
    const badIssueSource = new SonarIssueSourceAdapter({
      config: TEST_CONFIG,
      fetchImpl: badIssueFetch,
    });
    await expect(badIssueSource.listOpenIssues(5)).rejects.toThrow(
      AdapterParseError
    );
  });

  it("handles PR quality gate OK, ERROR/WARN, NONE, 404 PENDING, and malformed responses", async () => {
    const okFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("/api/qualitygates/project_status")) {
        return jsonResponse({ projectStatus: { status: "OK" } });
      }
      if (url.includes("resolved=false")) {
        return jsonResponse({ issues: [] });
      }
      return jsonResponse({
        issues: [
          {
            key: "I-1",
            rule: "ts:S1",
            type: "CODE_SMELL",
            severity: "MINOR",
            component: "Sourjya-Saha_marked:src/a.ts",
            message: "fixed",
          },
        ],
      });
    };

    const quality = new SonarQualityAdapter({ config: TEST_CONFIG, fetchImpl: okFetch });
    const okGate = await quality.pullRequestGate(14);
    expect(okGate).toEqual({
      status: "OK",
      resolvedIssueKeys: ["I-1"],
      newIssueKeys: [],
      url: "https://sonarcloud.io/summary/new_code?id=Sourjya-Saha_marked&pullRequest=14",
    });

    const warnFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("/api/qualitygates/project_status")) {
        return jsonResponse({ projectStatus: { status: "WARN" } });
      }
      if (url.includes("resolved=false")) {
        return jsonResponse({
          issues: [
            {
              key: "NEW-1",
              rule: "ts:S2",
              type: "BUG",
              severity: "MAJOR",
              component: "Sourjya-Saha_marked:src/b.ts",
              message: "new bug",
            },
          ],
        });
      }
      return jsonResponse({ issues: [] });
    };
    const warnQuality = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: warnFetch,
    });
    const warnGate = await warnQuality.pullRequestGate(15);
    expect(warnGate.status).toBe("ERROR");
    expect(warnGate.newIssueKeys).toEqual(["NEW-1"]);

    const notFoundFetch: FetchLike = async () =>
      new Response("Not Found", { status: 404 });
    const pendingQuality = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: notFoundFetch,
    });
    expect((await pendingQuality.pullRequestGate(16)).status).toBe("PENDING");

    const noneFetch: FetchLike = async () =>
      jsonResponse({ projectStatus: { status: "NONE" } });
    const noneQuality = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: noneFetch,
    });
    expect((await noneQuality.pullRequestGate(17)).status).toBe("NONE");

    const weirdFetch: FetchLike = async () =>
      jsonResponse({ projectStatus: { status: "MYSTERY" } });
    const weirdQuality = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: weirdFetch,
    });
    await expect(weirdQuality.pullRequestGate(18)).rejects.toThrow(
      AdapterParseError
    );
  });

  it("parses projectDebtMinutes and rejects malformed measure payloads", async () => {
    const okFetch: FetchLike = async () =>
      jsonResponse({
        component: { measures: [{ metric: "sqale_index", value: "245" }] },
      });
    const q1 = new SonarQualityAdapter({ config: TEST_CONFIG, fetchImpl: okFetch });
    await expect(q1.projectDebtMinutes()).resolves.toBe(245);

    const emptyMeasuresFetch: FetchLike = async () =>
      jsonResponse({ component: { measures: [] } });
    const q2 = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: emptyMeasuresFetch,
    });
    await expect(q2.projectDebtMinutes()).resolves.toBe(0);

    const badNumberFetch: FetchLike = async () =>
      jsonResponse({
        component: { measures: [{ metric: "sqale_index", value: "not-a-num" }] },
      });
    const q3 = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: badNumberFetch,
    });
    await expect(q3.projectDebtMinutes()).rejects.toThrow(AdapterParseError);
  });

  it("captures full SonarQube project metrics snapshot for before/after evidence", async () => {
    const snapFetch: FetchLike = async () =>
      jsonResponse({
        component: {
          measures: [
            { metric: "sqale_index", value: "557" },
            { metric: "bugs", value: "57" },
            { metric: "vulnerabilities", value: "9" },
            { metric: "code_smells", value: "39" },
            { metric: "security_hotspots", value: "0" },
          ],
        },
      });
    const quality = new SonarQualityAdapter({
      config: TEST_CONFIG,
      fetchImpl: snapFetch,
    });
    const fixedNow = new Date("2026-12-19T12:00:00Z");
    const snap = await quality.getProjectSnapshot(fixedNow);
    expect(snap).toEqual({
      projectKey: "Sourjya-Saha_marked",
      capturedAt: "2026-12-19T12:00:00.000Z",
      debtMinutes: 557,
      bugs: 57,
      vulnerabilities: 9,
      codeSmells: 39,
      securityHotspots: 0,
      totalIssues: 105,
    });
  });
});
