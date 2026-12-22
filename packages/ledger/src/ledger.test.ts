import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LedgerWriter,
  appendEvent,
  formatIsoWithOffset,
  formatLogLine,
  isHeartbeatStale,
  readHeartbeat,
  readLedger,
  readLedgerWithDiagnostics,
  scrubLedger,
  scrubLedgerFile,
  scrubText,
  writeHeartbeat,
  writeTextAtomicSafe,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("ledger: append, read, restart, torn line", () => {
  it("writes monotonic seq numbers, formats night-shift.log, and continues seq on restart", () => {
    const shiftDir = makeTempDir("vp-ledger-");
    const fixedDate = new Date("2026-12-17T03:12:00Z");

    const w1 = LedgerWriter.open({
      shiftDir,
      shiftId: "s1217",
      now: () => fixedDate,
    });
    const ev1 = w1.append({
      agent: "system",
      type: "shift_started",
      message: "Night shift started",
    });
    const ev2 = w1.append({
      agent: "shaka",
      type: "issue_claimed",
      issueKey: "S1481",
      state: "CLAIMED",
      message: "Claimed S1481",
    });
    // Duplicate id should be ignored
    const dup = w1.append({
      agent: "shaka",
      type: "issue_claimed",
      issueKey: "S1481",
      state: "CLAIMED",
      message: "Claimed S1481 duplicate",
    });

    expect(ev1?.seq).toBe(1);
    expect(ev2?.seq).toBe(2);
    expect(dup).toBeNull();
    expect(w1.hasEvent("s1217:S1481:issue_claimed:1")).toBe(true);

    // Simulate process restart
    const w2 = LedgerWriter.open({
      shiftDir,
      shiftId: "s1217",
      now: () => fixedDate,
    });
    expect(w2.currentSeq()).toBe(2);
    const ev3 = w2.append({
      agent: "edison",
      type: "fix_produced",
      issueKey: "S1481",
      state: "FIXED_LOCAL",
      message: "Fix written for S1481",
    });
    expect(ev3?.seq).toBe(3);

    const logText = readFileSync(join(shiftDir, "night-shift.log"), "utf8");
    expect(logText).toContain("shift_started");
    expect(logText).toContain("(S1481) [CLAIMED]");
    expect(logText).toContain("Fix written for S1481");
  });

  it("ignores a torn trailing JSONL line without losing valid events", () => {
    const shiftDir = makeTempDir("vp-ledger-torn-");
    const opts = { shiftDir, shiftId: "s1217" };
    appendEvent(opts, {
      agent: "system",
      type: "shift_started",
      message: "Started",
    });
    appendEvent(opts, {
      agent: "shaka",
      type: "issue_claimed",
      issueKey: "S100",
      state: "CLAIMED",
      message: "Claimed S100",
    });

    const ledgerFile = join(shiftDir, "ledger.jsonl");
    appendFileSync(ledgerFile, '{"v":1,"id":"torn-line-cut-mid-write', "utf8");

    const diag = readLedgerWithDiagnostics(ledgerFile);
    expect(diag.tornLastLineIgnored).toBe(true);
    expect(diag.lastSeq).toBe(2);
    expect(diag.events).toHaveLength(2);
    expect(readLedger(ledgerFile)).toHaveLength(2);

    // Reopening writer continues cleanly from seq 2
    const writer = LedgerWriter.open(opts);
    const next = writer.append({
      agent: "system",
      type: "crash_detected",
      message: "Recovered from torn write",
    });
    expect(next?.seq).toBe(3);
  });

  it("throws on corrupt non-trailing JSONL line", () => {
    const shiftDir = makeTempDir("vp-ledger-corrupt-");
    const ledgerFile = join(shiftDir, "ledger.jsonl");
    writeFileSync(
      ledgerFile,
      '{"broken":true\n{"v":1,"id":"s:shift:shift_started:1","seq":1,"ts":"2026-12-17T01:00:00+05:30","shiftId":"s","agent":"system","type":"shift_started","message":"ok"}\n',
      "utf8"
    );
    expect(() => readLedgerWithDiagnostics(ledgerFile)).toThrow(
      /Corrupt non-trailing JSONL line 1/
    );
  });

  it("refuses mixing real and synthetic shift directories", () => {
    const shiftDir = makeTempDir("vp-ledger-mix-");
    appendEvent({ shiftDir, shiftId: "real-1", synthetic: false }, {
      agent: "system",
      type: "shift_started",
      message: "Real shift",
    });
    expect(() =>
      LedgerWriter.open({ shiftDir, shiftId: "real-1", synthetic: true })
    ).toThrow(/Refusing to write synthetic events into real shift directory/);

    const synthDir = makeTempDir("vp-ledger-synth-");
    appendEvent({ shiftDir: synthDir, shiftId: "fake-1", synthetic: true }, {
      agent: "system",
      type: "shift_started",
      message: "Fake shift",
    });
    expect(() =>
      LedgerWriter.open({ shiftDir: synthDir, shiftId: "fake-1", synthetic: false })
    ).toThrow(/Refusing to write real shift events into synthetic directory/);
  });

  it("formats SIMULATED prefix on synthetic log lines and formats ISO offsets", () => {
    const iso = formatIsoWithOffset(new Date("2026-12-17T00:00:00Z"));
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    const line = formatLogLine({
      v: 1,
      id: "s:shift:shift_started:1",
      seq: 1,
      ts: "2026-12-17T01:00:00+05:30",
      shiftId: "s",
      agent: "system",
      type: "shift_started",
      message: "Fake run",
      synthetic: true,
    });
    expect(line).toContain("[SIMULATED] Fake run");
  });
});

describe("ledger: heartbeat", () => {
  it("writes, reads, and checks staleness accurately", () => {
    const dir = makeTempDir("vp-hb-");
    const hbPath = join(dir, ".vegapunk", "heartbeat.json");
    expect(readHeartbeat(hbPath)).toBeNull();
    expect(isHeartbeatStale(null)).toBe(true);

    const t0 = new Date("2026-12-17T03:00:00+05:30");
    writeHeartbeat(hbPath, { pid: 1234, ts: t0.toISOString(), shiftId: "s1" });

    const loaded = readHeartbeat(hbPath);
    expect(loaded?.pid).toBe(1234);
    expect(isHeartbeatStale(loaded, new Date(t0.getTime() + 5_000), 15_000)).toBe(false);
    expect(isHeartbeatStale(loaded, new Date(t0.getTime() + 20_000), 15_000)).toBe(true);

    // Fallback gracefully on Windows EPERM rename lock without crashing heartbeat tick
    const lockedHbPath = join(dir, ".vegapunk", "heartbeat-locked.json");
    writeHeartbeat(
      lockedHbPath,
      { pid: 5678, ts: t0.toISOString(), shiftId: "s-lock" },
      {
        rename: () => {
          throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
        },
      }
    );
    expect(readHeartbeat(lockedHbPath)?.pid).toBe(5678);

    // Swallow double EPERM during heartbeat tick, but rethrow non-lock or strict errors
    expect(() =>
      writeHeartbeat(
        lockedHbPath,
        { pid: 9999, ts: t0.toISOString(), shiftId: "s-skip" },
        {
          rename: () => {
            throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
          },
          writeFile: () => {
            throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          },
        }
      )
    ).not.toThrow();

    expect(() =>
      writeTextAtomicSafe(
        lockedHbPath,
        "x",
        {
          ignoreLockFailure: false,
          fsOps: {
            rename: () => {
              throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
            },
          },
        }
      )
    ).toThrow("ENOENT");
  });
});

describe("ledger: publish scrubber", () => {
  it("strips tokens, emails, and local paths while preserving public URLs", () => {
    const dir = makeTempDir("vp-scrub-");
    const dirtyPath = join(dir, "dirty.jsonl");
    const cleanPath = join(dir, "clean.jsonl");

    const fakeGhToken = ["ghp", "secretToken1234567890"].join("_");
    const fakeNvKey = ["nvapi", "SecretKeyValue987654321"].join("-");
    const fakeSlackToken = ["xoxb", "111", "222", "secretSlack"].join("-");
    const dirtyEvent = {
      v: 1 as const,
      id: "s1:VP-1:fix_produced:1",
      seq: 1,
      ts: "2026-12-18T22:00:00+05:30",
      shiftId: "s1",
      agent: "edison" as const,
      type: "fix_produced" as const,
      issueKey: "VP-1",
      state: "FIXED_LOCAL" as const,
      message: `Author dev.user@example.com ran /Users/alice/work/repo/src/a.ts with ${fakeGhToken}, ${fakeSlackToken}, and Bearer mySecretBearer999`,
      data: {
        worktree: "C:\\Users\\alice\\wt\\VP-1",
        apiKey: fakeNvKey,
        custom: "my-custom-secret-value",
      },
      evidence: {
        prUrl: "https://github.com/Sourjya-Saha/marked/pull/12",
      },
    };

    writeFileSync(dirtyPath, `${JSON.stringify(dirtyEvent)}\n`, "utf8");
    const res = scrubLedgerFile(dirtyPath, cleanPath, {
      extraLocalPaths: ["/custom/workspace/root"],
      extraSecrets: ["my-custom-secret-value"],
    });
    expect(res.eventsWritten).toBe(1);
    expect(res.changedCount).toBe(1);

    const [cleaned] = readLedger(cleanPath);
    const serialized = JSON.stringify(cleaned);
    expect(serialized).not.toContain("dev.user@example.com");
    expect(serialized).not.toContain("/Users/alice");
    expect(serialized).not.toContain("C:\\Users\\alice");
    expect(serialized).not.toContain(fakeGhToken);
    expect(serialized).not.toContain(fakeSlackToken);
    expect(serialized).not.toContain("mySecretBearer999");
    expect(serialized).not.toContain(fakeNvKey);
    expect(serialized).not.toContain("my-custom-secret-value");
    expect(serialized).toContain("[REDACTED_EMAIL]");
    expect(serialized).toContain("[REDACTED_TOKEN]");
    expect(serialized).toContain("[LOCAL_PATH]");
    expect(cleaned?.evidence?.prUrl).toBe("https://github.com/Sourjya-Saha/marked/pull/12");

    expect(scrubText("path /custom/workspace/root/x.ts", { extraLocalPaths: ["/custom/workspace/root"] })).toBe(
      "path [LOCAL_PATH]/x.ts"
    );
    expect(scrubLedger([dirtyEvent])).toHaveLength(1);
  });
});
