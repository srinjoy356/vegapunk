import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const REPO_ROOT = resolve(__dirname, "../..");
const RUNS_DIR = resolve(REPO_ROOT, "runs");
const STATE_ROOT = resolve(REPO_ROOT, ".vegapunk");
const FIXTURE_LEDGER = resolve(REPO_ROOT, "fixtures/dev-ledger.jsonl");
const ENV_PATH = resolve(REPO_ROOT, ".env");
const ENV_EXAMPLE_PATH = resolve(REPO_ROOT, ".env.example");
const SAFE_MODEL_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:/-";

interface ShiftDescriptor {
  id: string;
  source: "runs" | "fixtures";
  ledgerPath: string;
  eventCount: number;
  updatedAt: string;
  mtimeMs: number;
  hasHeartbeat: boolean;
  hasReport: boolean;
  hasSonarEvidence: boolean;
}

function safeParseJsonLines(raw: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj && typeof obj === "object") {
        out.push(obj);
      }
    } catch {
      // Ignore incomplete/torn trailing write during live tailing
    }
  }
  return out;
}

function safeReadJson(filePath: string): unknown | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function findHeartbeatPath(shiftId: string): string | null {
  const perShift = join(STATE_ROOT, shiftId, "heartbeat.json");
  if (existsSync(perShift)) return perShift;
  const rootHb = join(STATE_ROOT, "heartbeat.json");
  if (existsSync(rootHb)) return rootHb;
  return null;
}

function discoverShifts(): ShiftDescriptor[] {
  const shifts: ShiftDescriptor[] = [];

  if (existsSync(RUNS_DIR)) {
    for (const entry of readdirSync(RUNS_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(RUNS_DIR, entry.name);
      const liveLedger = join(dir, "ledger.jsonl");
      const scrubbedLedger = join(dir, "ledger.scrubbed.jsonl");
      const ledgerPath = existsSync(liveLedger)
        ? liveLedger
        : existsSync(scrubbedLedger)
          ? scrubbedLedger
          : null;
      if (!ledgerPath) continue;
      const st = statSync(ledgerPath);
      const raw = readFileSync(ledgerPath, "utf8");
      const count = safeParseJsonLines(raw).length;
      shifts.push({
        id: entry.name,
        source: "runs",
        ledgerPath,
        eventCount: count,
        updatedAt: new Date(st.mtimeMs).toISOString(),
        mtimeMs: st.mtimeMs,
        hasHeartbeat: findHeartbeatPath(entry.name) !== null,
        hasReport: existsSync(join(dir, "report.md")) || existsSync(join(dir, "report.html")),
        hasSonarEvidence:
          existsSync(join(dir, "sonar-before.json")) || existsSync(join(dir, "sonar-after.json")),
      });
    }
  }

  shifts.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return shifts;
}

const SATELLITE_NAMES = new Set(["shaka", "edison", "pythagoras", "lilith", "york", "atlas"]);

function parseSatelliteNoteLine(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("- **")) return null;
  const body = trimmed.slice(4);
  const sepColonInside = body.indexOf(":**");
  const sepColonOutside = body.indexOf("**:");
  let sepIdx = -1;
  if (sepColonInside !== -1 && (sepColonOutside === -1 || sepColonInside < sepColonOutside)) {
    sepIdx = sepColonInside;
  } else if (sepColonOutside !== -1) {
    sepIdx = sepColonOutside;
  }
  if (sepIdx <= 0) return null;
  const name = body.slice(0, sepIdx).trim().toLowerCase();
  if (!SATELLITE_NAMES.has(name)) return null;
  const note = body.slice(sepIdx + 3).trim();
  return note ? [name, note] : null;
}

function loadSatelliteNotesFromReport(shift: ShiftDescriptor | null): Record<string, string> | null {
  if (!shift || shift.source !== "runs") return null;
  const mdPath = join(RUNS_DIR, shift.id, "report.md");
  if (!existsSync(mdPath)) return null;
  const raw = readFileSync(mdPath, "utf8");
  const idx = raw.indexOf("## Satellite Sign-Off");
  if (idx === -1) return null;
  const notes: Record<string, string> = {};
  for (const line of raw.slice(idx).split(/\r?\n/)) {
    const parsed = parseSatelliteNoteLine(line);
    if (parsed) {
      notes[parsed[0]] = parsed[1];
    }
  }
  return Object.keys(notes).length > 0 ? notes : null;
}

function resolveShift(shiftId?: string | null): ShiftDescriptor | null {
  const all = discoverShifts();
  if (all.length === 0) return null;
  if (shiftId) {
    const found = all.find((s) => s.id === shiftId);
    if (found) return found;
  }
  return all[0] ?? null;
}

function loadSonarEvidence(shift: ShiftDescriptor | null): Record<string, unknown> | null {
  if (!shift || shift.source !== "runs") return null;
  const dir = join(RUNS_DIR, shift.id);
  const before = safeReadJson(join(dir, "sonar-before.json"));
  const after = safeReadJson(join(dir, "sonar-after.json"));
  if (!before && !after) return null;
  return {
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function sanitizeModelSlug(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let out = "";
  for (let i = 0; i < raw.length && out.length < 120; i += 1) {
    const idx = SAFE_MODEL_ALPHABET.indexOf(raw[i] ?? "");
    if (idx !== -1) {
      out += SAFE_MODEL_ALPHABET[idx];
    }
  }
  return out;
}

function readProviderSettings(): {
  provider: "ollama" | "nvidia";
  profile: string;
  model: string;
  ollamaHost: string;
} {
  const sourcePath = existsSync(ENV_PATH) ? ENV_PATH : ENV_EXAMPLE_PATH;
  const raw = existsSync(sourcePath) ? readFileSync(sourcePath, "utf8") : "";
  const kv: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (
      key !== "TIRION_PROVIDER_PROFILE" &&
      key !== "TIRION_MODEL" &&
      key !== "OLLAMA_HOST"
    ) {
      continue;
    }
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    kv[key] = val;
  }
  const profile = kv.TIRION_PROVIDER_PROFILE || "openai_compatible";
  const provider: "ollama" | "nvidia" = profile === "ollama" ? "ollama" : "nvidia";
  const model =
    kv.TIRION_MODEL ||
    (provider === "ollama" ? "qwen3.5:9b" : "nvidia/nemotron-3.5-lightning-30b-a3b");
  const ollamaHost = kv.OLLAMA_HOST || "http://localhost:11434";
  return { provider, profile, model, ollamaHost };
}

function writeProviderSettings(provider: "ollama" | "nvidia", customModel?: string): {
  provider: "ollama" | "nvidia";
  profile: string;
  model: string;
  ollamaHost: string;
} {
  const current = readProviderSettings();
  const safeCustom = sanitizeModelSlug(customModel);
  const profile = provider === "ollama" ? "ollama" : "openai_compatible";
  const model =
    safeCustom ||
    (provider === "ollama" ? "qwen3.5:9b" : "nvidia/nemotron-3.5-lightning-30b-a3b");
  const ollamaHost = current.ollamaHost || "http://localhost:11434";

  const baseRaw = existsSync(ENV_PATH)
    ? readFileSync(ENV_PATH, "utf8")
    : existsSync(ENV_EXAMPLE_PATH)
      ? readFileSync(ENV_EXAMPLE_PATH, "utf8")
      : "";
  const eol = baseRaw.includes("\r\n") ? "\r\n" : "\n";
  const updates: Record<string, string> = {
    TIRION_PROVIDER_PROFILE: profile,
    TIRION_MODEL: model,
    ...(provider === "ollama" ? { OLLAMA_HOST: ollamaHost } : {}),
  };
  const seen = new Set<string>();
  const lines = baseRaw.length > 0 ? baseRaw.split(/\r?\n/) : [];
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    const eq = line.indexOf("=");
    if (eq <= 0) return line;
    const key = line.slice(0, eq).trim();
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line;
    seen.add(key);
    return `${key}=${updates[key]}`;
  });
  for (const [key, val] of Object.entries(updates)) {
    if (!seen.has(key)) nextLines.push(`${key}=${val}`);
  }
  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") {
    nextLines.pop();
  }
  writeFileSync(ENV_PATH, `${nextLines.join(eol)}${eol}`, "utf8");
  return { provider, profile, model, ollamaHost };
}

function attachCityMiddlewares(middlewares: {
  use: (path: string, handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void;
}) {
  middlewares.use("/dev-ledger.jsonl", (_req, res, next) => {
    if (!existsSync(FIXTURE_LEDGER)) {
      next();
      return;
    }
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.end(readFileSync(FIXTURE_LEDGER, "utf8"));
  });

  middlewares.use("/api/shifts", (_req, res) => {
    const shifts = discoverShifts().map(({ ledgerPath: _omit, mtimeMs: _m, ...rest }) => rest);
    sendJson(res, 200, {
      activeShiftId: shifts[0]?.id ?? null,
      shifts,
    });
  });

  middlewares.use("/api/provider", (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "GET") {
      sendJson(res, 200, readProviderSettings());
      return;
    }
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      let total = 0;
      let tooLarge = false;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > 2048) {
          tooLarge = true;
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (tooLarge) {
          sendJson(res, 413, { error: "Payload too large" });
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            provider?: unknown;
            model?: unknown;
          };
          if (parsed.provider !== "ollama" && parsed.provider !== "nvidia") {
            sendJson(res, 400, { error: "Expected provider 'ollama' or 'nvidia'" });
            return;
          }
          const updated = writeProviderSettings(
            parsed.provider,
            typeof parsed.model === "string" ? parsed.model : undefined
          );
          sendJson(res, 200, updated);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
        }
      });
      return;
    }
    sendJson(res, 405, { error: "Method not allowed" });
  });

  middlewares.use("/api/shift", (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const shift = resolveShift(url.searchParams.get("shift"));
    if (!shift) {
      sendJson(res, 404, { error: "No real shift run found under runs/" });
      return;
    }
    const raw = existsSync(shift.ledgerPath) ? readFileSync(shift.ledgerPath, "utf8") : "";
    const events = safeParseJsonLines(raw);
    const hbPath = shift.source === "runs" ? findHeartbeatPath(shift.id) : null;
    const heartbeat = hbPath ? safeReadJson(hbPath) : null;
    const sonarEvidence = loadSonarEvidence(shift);
    const satelliteNotes = loadSatelliteNotesFromReport(shift);
    sendJson(res, 200, {
      id: shift.id,
      source: shift.source,
      events,
      heartbeat,
      serverNowMs: Date.now(),
      sonarEvidence,
      satelliteNotes,
    });
  });

  middlewares.use("/api/stream", (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const shift = resolveShift(url.searchParams.get("shift"));

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });

    if (!shift) {
      res.write(`event: status\ndata: ${JSON.stringify({ empty: true })}\n\n`);
      res.end();
      return;
    }

    const headerId = req.headers["last-event-id"];
    const querySeq = url.searchParams.get("lastSeq");
    let lastSentSeq = Number.parseInt(
      String(Array.isArray(headerId) ? headerId[0] : headerId ?? querySeq ?? "0"),
      10
    );
    if (!Number.isFinite(lastSentSeq) || lastSentSeq < 0) {
      lastSentSeq = 0;
    }

    const pushLedgerDelta = () => {
      if (!existsSync(shift.ledgerPath)) return;
      const events = safeParseJsonLines(readFileSync(shift.ledgerPath, "utf8"));
      for (const ev of events) {
        const seq = typeof ev.seq === "number" ? ev.seq : 0;
        if (seq > lastSentSeq) {
          res.write(`id: ${seq}\nevent: ledger\ndata: ${JSON.stringify(ev)}\n\n`);
          lastSentSeq = seq;
        }
      }
    };

    const pushHeartbeat = () => {
      if (shift.source !== "runs") return;
      const hbPath = findHeartbeatPath(shift.id);
      const heartbeat = hbPath ? safeReadJson(hbPath) : null;
      res.write(
        `event: heartbeat\ndata: ${JSON.stringify({
          shiftId: shift.id,
          heartbeat,
          serverNowMs: Date.now(),
        })}\n\n`
      );
    };

    pushLedgerDelta();
    pushHeartbeat();

    let watcher: FSWatcher | null = null;
    try {
      watcher = watch(shift.ledgerPath, { persistent: false }, () => {
        pushLedgerDelta();
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = null;
      });
    } catch {
      // Polling interval below handles file creation/Windows watch edge cases
    }

    const ledgerTimer = setInterval(pushLedgerDelta, 800);
    const hbTimer = setInterval(pushHeartbeat, 2000);

    req.on("close", () => {
      clearInterval(ledgerTimer);
      clearInterval(hbTimer);
      if (watcher) {
        watcher.close();
      }
    });
  });
}

function vegapunkCityServer(): Plugin {
  return {
    name: "vegapunk-city-server",
    configureServer(server) {
      attachCityMiddlewares(server.middlewares);
    },
    configurePreviewServer(server) {
      attachCityMiddlewares(server.middlewares);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [vegapunkCityServer()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist/web",
    sourcemap: true,
  },
});
