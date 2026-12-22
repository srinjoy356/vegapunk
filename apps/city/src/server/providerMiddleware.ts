import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";

const SAFE_MODEL_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:/-";

export interface ProviderSettingsPayload {
  provider: "ollama" | "nvidia";
  profile: string;
  model: string;
  ollamaHost: string;
  switchedByFallback?: boolean;
  activeKeyLabel?: string;
}

export function sanitizeModelSlug(raw: unknown): string {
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

function readRuntimeProviderOverride(
  repoRoot: string,
  defaultHost: string
): ProviderSettingsPayload | null {
  const runtimePath = resolve(repoRoot, ".vegapunk", "active-provider.json");
  if (!existsSync(runtimePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(runtimePath, "utf8")) as Record<string, unknown>;
    if (parsed.provider !== "ollama" && parsed.provider !== "nvidia") {
      return null;
    }
    if (typeof parsed.profile !== "string" || typeof parsed.model !== "string") {
      return null;
    }
    return {
      provider: parsed.provider,
      profile: parsed.profile,
      model: parsed.model,
      ollamaHost: typeof parsed.ollamaHost === "string" ? parsed.ollamaHost : defaultHost,
      ...(parsed.switchedByFallback === true ? { switchedByFallback: true } : {}),
      ...(typeof parsed.activeKeyLabel === "string" && parsed.activeKeyLabel
        ? { activeKeyLabel: parsed.activeKeyLabel }
        : {}),
    };
  } catch {
    return null;
  }
}

export function readProviderSettings(repoRoot: string): ProviderSettingsPayload {
  const envPath = resolve(repoRoot, ".env");
  const envExamplePath = resolve(repoRoot, ".env.example");
  const sourcePath = existsSync(envPath) ? envPath : envExamplePath;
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
  const runtimeOverride = readRuntimeProviderOverride(repoRoot, ollamaHost);
  return runtimeOverride ?? { provider, profile, model, ollamaHost };
}

export function writeProviderSettings(
  repoRoot: string,
  provider: "ollama" | "nvidia",
  customModel?: string
): ProviderSettingsPayload {
  const envPath = resolve(repoRoot, ".env");
  const envExamplePath = resolve(repoRoot, ".env.example");
  const current = readProviderSettings(repoRoot);
  const safeCustom = sanitizeModelSlug(customModel);
  const profile = provider === "ollama" ? "ollama" : "openai_compatible";
  const model =
    safeCustom ||
    (provider === "ollama" ? "qwen3.5:9b" : "nvidia/nemotron-3.5-lightning-30b-a3b");
  const ollamaHost = current.ollamaHost || "http://localhost:11434";

  const baseRaw = existsSync(envPath)
    ? readFileSync(envPath, "utf8")
    : existsSync(envExamplePath)
      ? readFileSync(envExamplePath, "utf8")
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
  writeFileSync(envPath, `${nextLines.join(eol)}${eol}`, "utf8");
  const runtimePath = resolve(repoRoot, ".vegapunk", "active-provider.json");
  if (existsSync(runtimePath)) {
    rmSync(runtimePath, { force: true });
  }
  return { provider, profile, model, ollamaHost };
}

function sendJsonResponse(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export function createProviderMiddleware(repoRoot: string) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method === "GET") {
      sendJsonResponse(res, 200, readProviderSettings(repoRoot));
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
          sendJsonResponse(res, 413, { error: "Payload too large" });
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            provider?: unknown;
            model?: unknown;
          };
          if (parsed.provider !== "ollama" && parsed.provider !== "nvidia") {
            sendJsonResponse(res, 400, { error: "Expected provider 'ollama' or 'nvidia'" });
            return;
          }
          const updated = writeProviderSettings(
            repoRoot,
            parsed.provider,
            typeof parsed.model === "string" ? parsed.model : undefined
          );
          sendJsonResponse(res, 200, updated);
        } catch {
          sendJsonResponse(res, 400, { error: "Invalid JSON body" });
        }
      });
      return;
    }
    sendJsonResponse(res, 405, { error: "Method not allowed" });
  };
}
