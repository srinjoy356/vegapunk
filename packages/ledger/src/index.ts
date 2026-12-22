import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  LedgerEventSchema,
  formatEventId,
  type AgentName,
  type EventType,
  type IssueState,
  type LedgerEvidence,
  type LedgerEvent,
} from "@vegapunk/contract";

export interface Heartbeat {
  pid: number;
  ts: string;
  shiftId: string;
}

export interface LedgerReadResult {
  events: LedgerEvent[];
  lastSeq: number;
  tornLastLineIgnored: boolean;
}

export interface NewLedgerEventInput {
  id?: string;
  subject?: string;
  attempt?: number | string;
  ts?: string;
  agent: AgentName;
  type: EventType;
  issueKey?: string;
  state?: IssueState;
  message: string;
  data?: Record<string, unknown>;
  evidence?: LedgerEvidence;
  synthetic?: true;
}

/** Formats a Date as ISO-8601 with local timezone offset (e.g. +05:30). */
export function formatIsoWithOffset(date: Date = new Date()): string {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(offsetMin);
  const hh = String(Math.floor(absMin / 60)).padStart(2, "0");
  const mm = String(absMin % 60).padStart(2, "0");

  const pad2 = (n: number) => String(n).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${hh}:${mm}`;
}

/** Formats a LedgerEvent into a single plain-text line for night-shift.log. */
export function formatLogLine(event: LedgerEvent): string {
  const scope = event.issueKey ? ` (${event.issueKey})` : "";
  const stateTag = event.state ? ` [${event.state}]` : "";
  const prefix = event.synthetic ? "[SIMULATED] " : "";
  const handoffTag =
    event.type === "agent_handoff" &&
    typeof event.data?.fromAgent === "string" &&
    typeof event.data?.toAgent === "string"
      ? `[HANDOFF ${event.data.fromAgent}->${event.data.toAgent}] `
      : event.type === "memory_updated"
        ? "[OMEGA MEMORY] "
        : "";
  return `${event.ts} #${String(event.seq).padStart(4, "0")} ${event.agent.padEnd(10)} ${event.type}${scope}${stateTag} | ${prefix}${handoffTag}${event.message}`;
}

/**
 * Reads a JSONL ledger file, ignoring a torn (incomplete) trailing line if a crash
 * interrupted a write, and deduplicating events by `id`.
 */
export function readLedgerWithDiagnostics(filePath: string): LedgerReadResult {
  if (!existsSync(filePath)) {
    return { events: [], lastSeq: 0, tornLastLineIgnored: false };
  }

  const raw = readFileSync(filePath, "utf8");
  const rawLines = raw.split(/\r?\n/);
  // Trim trailing empty strings caused by ending newline
  while (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const events: LedgerEvent[] = [];
  const seenIds = new Set<string>();
  let lastSeq = 0;
  let tornLastLineIgnored = false;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx];
    if (!line || line.trim() === "") {
      continue;
    }
    const isLast = idx === rawLines.length - 1;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(line);
    } catch (err) {
      if (isLast) {
        tornLastLineIgnored = true;
        break;
      }
      throw new Error(
        `Corrupt non-trailing JSONL line ${idx + 1} in ${filePath}: ${(err as Error).message}`
      );
    }

    const validated = LedgerEventSchema.safeParse(parsedJson);
    if (!validated.success) {
      if (isLast) {
        tornLastLineIgnored = true;
        break;
      }
      throw new Error(
        `Invalid LedgerEvent on line ${idx + 1} in ${filePath}: ${validated.error.message}`
      );
    }

    const ev = validated.data;
    if (ev.seq > lastSeq) {
      lastSeq = ev.seq;
    }
    if (!seenIds.has(ev.id)) {
      seenIds.add(ev.id);
      events.push(ev);
    }
  }

  return { events, lastSeq, tornLastLineIgnored };
}

/** Reads deduplicated valid events from a ledger JSONL file. */
export function readLedger(filePath: string): LedgerEvent[] {
  return readLedgerWithDiagnostics(filePath).events;
}

export interface LedgerWriterOptions {
  shiftDir: string;
  shiftId: string;
  synthetic?: boolean;
  now?: () => Date;
}

/**
 * Append-only ledger writer that tracks monotonic `seq` across restarts,
 * deduplicates event IDs, and mirrors readable lines to `night-shift.log`.
 */
export class LedgerWriter {
  readonly shiftDir: string;
  readonly shiftId: string;
  readonly ledgerPath: string;
  readonly logPath: string;
  readonly syntheticMode: boolean;
  private readonly now: () => Date;
  private seq: number;
  private readonly seenIds: Set<string>;

  private constructor(
    options: LedgerWriterOptions,
    initialSeq: number,
    seenIds: Set<string>
  ) {
    this.shiftDir = options.shiftDir;
    this.shiftId = options.shiftId;
    this.ledgerPath = join(options.shiftDir, "ledger.jsonl");
    this.logPath = join(options.shiftDir, "night-shift.log");
    this.syntheticMode = options.synthetic ?? false;
    this.now = options.now ?? (() => new Date());
    this.seq = initialSeq;
    this.seenIds = seenIds;
  }

  static open(options: LedgerWriterOptions): LedgerWriter {
    mkdirSync(options.shiftDir, { recursive: true });
    const ledgerPath = join(options.shiftDir, "ledger.jsonl");
    const { events, lastSeq } = readLedgerWithDiagnostics(ledgerPath);

    if (options.synthetic && events.some((e) => e.synthetic !== true)) {
      throw new Error(
        `Refusing to write synthetic events into real shift directory: ${options.shiftDir}`
      );
    }
    if (!options.synthetic && events.some((e) => e.synthetic === true)) {
      throw new Error(
        `Refusing to write real shift events into synthetic directory: ${options.shiftDir}`
      );
    }

    const seenIds = new Set(events.map((e) => e.id));
    return new LedgerWriter(options, lastSeq, seenIds);
  }

  currentSeq(): number {
    return this.seq;
  }

  hasEvent(id: string): boolean {
    return this.seenIds.has(id);
  }

  append(input: NewLedgerEventInput): LedgerEvent | null {
    const subject = input.subject ?? input.issueKey ?? "shift";
    const id =
      input.id ??
      formatEventId(this.shiftId, subject, input.type, input.attempt ?? 1);

    if (this.seenIds.has(id)) {
      return null;
    }

    const nextSeq = this.seq + 1;
    const candidate: LedgerEvent = {
      v: 1,
      id,
      seq: nextSeq,
      ts: input.ts ?? formatIsoWithOffset(this.now()),
      shiftId: this.shiftId,
      agent: input.agent,
      type: input.type,
      message: input.message,
      ...(input.issueKey !== undefined ? { issueKey: input.issueKey } : {}),
      ...(input.state !== undefined ? { state: input.state } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
      ...(input.evidence !== undefined ? { evidence: input.evidence } : {}),
      ...(this.syntheticMode || input.synthetic ? { synthetic: true as const } : {}),
    };

    const validated = LedgerEventSchema.parse(candidate);
    appendFileSync(this.ledgerPath, `${JSON.stringify(validated)}\n`, "utf8");
    appendFileSync(this.logPath, `${formatLogLine(validated)}\n`, "utf8");

    this.seq = nextSeq;
    this.seenIds.add(validated.id);
    return validated;
  }
}

/** Convenience helper to append a single event to a shift directory. */
export function appendEvent(
  options: LedgerWriterOptions,
  input: NewLedgerEventInput
): LedgerEvent | null {
  return LedgerWriter.open(options).append(input);
}

function isTransientLockError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

export interface AtomicWriteOps {
  mkdir?: typeof mkdirSync;
  writeFile?: typeof writeFileSync;
  rename?: typeof renameSync;
  rm?: typeof rmSync;
}

/**
 * Writes text via temp file + rename, falling back to direct overwrite when
 * Windows file watchers / antivirus scanners briefly lock `renameSync` (`EPERM`/`EBUSY`).
 */
export function writeTextAtomicSafe(
  filePath: string,
  content: string,
  options: { ignoreLockFailure?: boolean; fsOps?: AtomicWriteOps } = {}
): void {
  const mk = options.fsOps?.mkdir ?? mkdirSync;
  const wf = options.fsOps?.writeFile ?? writeFileSync;
  const rn = options.fsOps?.rename ?? renameSync;
  const rm = options.fsOps?.rm ?? rmSync;

  mk(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    wf(tmpPath, content, "utf8");
    rn(tmpPath, filePath);
  } catch (err) {
    if (!isTransientLockError(err)) {
      throw err;
    }
    try {
      rm(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failures on locked temp files.
    }
    try {
      wf(filePath, content, "utf8");
    } catch (directErr) {
      if (!(options.ignoreLockFailure && isTransientLockError(directErr))) {
        throw directErr;
      }
    }
  }
}

/** Atomically writes `.vegapunk/heartbeat.json` via temp file + rename with Windows lock tolerance. */
export function writeHeartbeat(
  filePath: string,
  heartbeat: Heartbeat,
  fsOps?: AtomicWriteOps
): void {
  writeTextAtomicSafe(filePath, `${JSON.stringify(heartbeat)}\n`, {
    ignoreLockFailure: true,
    ...(fsOps ? { fsOps } : {}),
  });
}

/** Reads `.vegapunk/heartbeat.json`, returning null if missing or malformed. */
export function readHeartbeat(filePath: string): Heartbeat | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<Heartbeat>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.ts === "string" &&
      typeof parsed.shiftId === "string"
    ) {
      return { pid: parsed.pid, ts: parsed.ts, shiftId: parsed.shiftId };
    }
    return null;
  } catch {
    return null;
  }
}

/** Returns true if heartbeat is missing or older than `staleAfterMs` (default 15s). */
export function isHeartbeatStale(
  heartbeat: Heartbeat | null,
  now: Date = new Date(),
  staleAfterMs = 15_000
): boolean {
  if (!heartbeat) {
    return true;
  }
  const tsMs = Date.parse(heartbeat.ts);
  if (Number.isNaN(tsMs)) {
    return true;
  }
  return now.getTime() - tsMs > staleAfterMs;
}

export interface ScrubOptions {
  /** Extra local directory roots (e.g. repo root) to replace with `[LOCAL_PATH]`. */
  extraLocalPaths?: readonly string[];
  /** Extra raw secrets (from env/config) to replace directly with `[REDACTED_TOKEN]`. */
  extraSecrets?: readonly string[];
}

const TOKEN_PREFIXES = [
  "github_pat_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "sqp_",
  "squ_",
  "sqa_",
  "nvapi-",
  "sk-proj-",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxr-",
  "xoxe-",
] as const;

const LOCAL_PATH_PREFIXES = [
  "/Users/",
  "/home/",
  homedir(),
  tmpdir(),
  ["", "private", "tmp", ""].join("/"),
  ["", "private", "var", ""].join("/"),
  "/var/folders/",
  "C:\\Users\\",
  "D:\\Users\\",
] as const;

function isTokenChar(ch: string): boolean {
  return (
    (ch >= "A" && ch <= "Z") ||
    (ch >= "a" && ch <= "z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_" ||
    ch === "-" ||
    ch === "."
  );
}

function isWhitespaceOrQuote(ch: string): boolean {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === '"' ||
    ch === "'" ||
    ch === "`" ||
    ch === ")" ||
    ch === "]" ||
    ch === "}" ||
    ch === "," ||
    ch === ";"
  );
}

function isEmailChar(ch: string): boolean {
  return (
    (ch >= "A" && ch <= "Z") ||
    (ch >= "a" && ch <= "z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "." ||
    ch === "_" ||
    ch === "-" ||
    ch === "+"
  );
}

function scrubPrefixedTokens(input: string): { text: string; replacements: number } {
  let out = input;
  let replacements = 0;

  for (const prefix of TOKEN_PREFIXES) {
    let idx = out.indexOf(prefix);
    while (idx !== -1) {
      let end = idx + prefix.length;
      while (end < out.length && isTokenChar(out[end]!)) {
        end += 1;
      }
      if (end - (idx + prefix.length) >= 8) {
        out = `${out.slice(0, idx)}[REDACTED_TOKEN]${out.slice(end)}`;
        replacements += 1;
        idx = out.indexOf(prefix, idx + "[REDACTED_TOKEN]".length);
      } else {
        idx = out.indexOf(prefix, end);
      }
    }
  }

  for (const marker of ["Bearer ", "bearer "]) {
    let idx = out.indexOf(marker);
    while (idx !== -1) {
      let end = idx + marker.length;
      while (end < out.length && !isWhitespaceOrQuote(out[end]!)) {
        end += 1;
      }
      if (end > idx + marker.length) {
        out = `${out.slice(0, idx)}${marker}[REDACTED_TOKEN]${out.slice(end)}`;
        replacements += 1;
      }
      idx = out.indexOf(marker, idx + marker.length);
    }
  }

  return { text: out, replacements };
}

function scrubEmails(input: string): { text: string; replacements: number } {
  let out = input;
  let replacements = 0;
  let atIdx = out.indexOf("@");

  while (atIdx !== -1) {
    let start = atIdx - 1;
    while (start >= 0 && isEmailChar(out[start]!)) {
      start -= 1;
    }
    start += 1;

    let end = atIdx + 1;
    let hasDot = false;
    while (end < out.length && isEmailChar(out[end]!)) {
      if (out[end] === ".") {
        hasDot = true;
      }
      end += 1;
    }

    if (start < atIdx && hasDot && end - atIdx > 3) {
      out = `${out.slice(0, start)}[REDACTED_EMAIL]${out.slice(end)}`;
      replacements += 1;
      atIdx = out.indexOf("@", start + "[REDACTED_EMAIL]".length);
    } else {
      atIdx = out.indexOf("@", atIdx + 1);
    }
  }

  return { text: out, replacements };
}

function scrubLocalPaths(
  input: string,
  extraLocalPaths: readonly string[]
): { text: string; replacements: number } {
  let out = input;
  let replacements = 0;

  for (const root of extraLocalPaths) {
    if (root && out.includes(root)) {
      const parts = out.split(root);
      replacements += parts.length - 1;
      out = parts.join("[LOCAL_PATH]");
    }
  }

  for (const prefix of LOCAL_PATH_PREFIXES) {
    let idx = out.indexOf(prefix);
    while (idx !== -1) {
      let end = idx + prefix.length;
      while (end < out.length && !isWhitespaceOrQuote(out[end]!)) {
        end += 1;
      }
      out = `${out.slice(0, idx)}[LOCAL_PATH]${out.slice(end)}`;
      replacements += 1;
      idx = out.indexOf(prefix, idx + "[LOCAL_PATH]".length);
    }
  }

  return { text: out, replacements };
}

/** Strips tokens, emails, and local paths from arbitrary ledger text in linear time. */
export function scrubText(text: string, options: ScrubOptions = {}): string {
  let out = text;
  for (const secret of options.extraSecrets ?? []) {
    if (secret && secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED_TOKEN]");
    }
  }
  out = scrubPrefixedTokens(out).text;
  out = scrubEmails(out).text;
  out = scrubLocalPaths(out, options.extraLocalPaths ?? []).text;
  return out;
}

function scrubValue(value: unknown, options: ScrubOptions): unknown {
  if (typeof value === "string") {
    return scrubText(value, options);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item, options));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubValue(v, options);
    }
    return out;
  }
  return value;
}

/** Produces a publish-safe deep copy of a LedgerEvent with tokens, emails, and paths removed. */
export function scrubLedgerEvent(
  event: LedgerEvent,
  options: ScrubOptions = {}
): LedgerEvent {
  return scrubValue(event, options) as LedgerEvent;
}

/** Scrubs an array of LedgerEvents for public replay/reporting. */
export function scrubLedger(
  events: readonly LedgerEvent[],
  options: ScrubOptions = {}
): LedgerEvent[] {
  return events.map((event) => scrubLedgerEvent(event, options));
}

/** Reads a ledger JSONL file, scrubs every valid event, and writes a publish-safe JSONL output atomically. */
export function scrubLedgerFile(
  inPath: string,
  outPath: string,
  options: ScrubOptions = {}
): { eventsWritten: number; changedCount: number } {
  const rawEvents = readLedger(inPath);
  const scrubbed = scrubLedger(rawEvents, options);
  let changedCount = 0;
  const lines = scrubbed.map((ev, idx) => {
    const serialized = JSON.stringify(ev);
    if (serialized !== JSON.stringify(rawEvents[idx])) {
      changedCount += 1;
    }
    return serialized;
  });

  mkdirSync(dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp`;
  writeFileSync(tmpPath, lines.length > 0 ? `${lines.join("\n")}\n` : "", "utf8");
  renameSync(tmpPath, outPath);
  return { eventsWritten: scrubbed.length, changedCount };
}
