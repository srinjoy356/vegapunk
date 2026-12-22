import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createProviderMiddleware,
  readProviderSettings,
  sanitizeModelSlug,
  writeProviderSettings,
} from "./providerMiddleware.js";

const tempDirs: string[] = [];

function makeWorkDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "vp-provider-mw-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function invokeMiddleware(
  handler: ReturnType<typeof createProviderMiddleware>,
  method: string,
  body?: string
): { statusCode: number; json: Record<string, unknown> } {
  const req = new EventEmitter() as IncomingMessage & EventEmitter;
  req.method = method;
  const headers: Record<string, string> = {};
  let rawEnd = "";
  const res = {
    statusCode: 200,
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    end(chunk?: string) {
      rawEnd = chunk ?? "";
    },
  } as unknown as ServerResponse;

  handler(req, res);
  if (method === "POST") {
    if (body !== undefined) {
      req.emit("data", Buffer.from(body, "utf8"));
    }
    req.emit("end");
  }
  return {
    statusCode: res.statusCode,
    json: JSON.parse(rawEnd) as Record<string, unknown>,
  };
}

describe("city: providerMiddleware", () => {
  it("sanitizes model slugs and reads/writes .env safely without disturbing secrets", () => {
    expect(sanitizeModelSlug("qwen3.5:9b\nSECRET=1")).toBe("qwen3.5:9bSECRET1");
    expect(sanitizeModelSlug(123)).toBe("");

    const work = makeWorkDir();
    writeFileSync(
      join(work, ".env.example"),
      "TIRION_PROVIDER_PROFILE=nvidia\nTIRION_MODEL=\"nvidia/nemotron-3.5-lightning-30b-a3b\"\n",
      "utf8"
    );
    expect(readProviderSettings(work)).toEqual({
      provider: "nvidia",
      profile: "nvidia",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      ollamaHost: "http://localhost:11434",
    });

    writeFileSync(
      join(work, ".env"),
      "# header\nNVIDIA_API_KEY=keep-placeholder\nTIRION_PROVIDER_PROFILE=openai_compatible\n",
      "utf8"
    );
    const updated = writeProviderSettings(work, "ollama", "qwen3.5:9b");
    expect(updated.provider).toBe("ollama");
    expect(updated.model).toBe("qwen3.5:9b");

    const envText = readFileSync(join(work, ".env"), "utf8");
    expect(envText).toContain("NVIDIA_API_KEY=keep-placeholder");
    expect(envText).toContain("TIRION_PROVIDER_PROFILE=ollama");
    expect(envText).toContain("TIRION_MODEL=qwen3.5:9b");
    expect(envText).toContain("OLLAMA_HOST=http://localhost:11434");
  });

  it("handles GET, POST, invalid payloads, and disallowed methods in middleware", () => {
    const work = makeWorkDir();
    writeFileSync(
      join(work, ".env"),
      "TIRION_PROVIDER_PROFILE=openai_compatible\nTIRION_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b\n",
      "utf8"
    );
    const mw = createProviderMiddleware(work);

    const getRes = invokeMiddleware(mw, "GET");
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json.provider).toBe("nvidia");

    const postOllama = invokeMiddleware(mw, "POST", JSON.stringify({ provider: "ollama" }));
    expect(postOllama.statusCode).toBe(200);
    expect(postOllama.json.provider).toBe("ollama");
    expect(postOllama.json.model).toBe("qwen3.5:9b");

    const postNvidia = invokeMiddleware(mw, "POST", JSON.stringify({ provider: "nvidia" }));
    expect(postNvidia.statusCode).toBe(200);
    expect(postNvidia.json.provider).toBe("nvidia");

    expect(invokeMiddleware(mw, "POST", JSON.stringify({ provider: "bad" })).statusCode).toBe(400);
    expect(invokeMiddleware(mw, "POST", "{bad-json").statusCode).toBe(400);
    expect(invokeMiddleware(mw, "POST", "x".repeat(2500)).statusCode).toBe(413);
    expect(invokeMiddleware(mw, "DELETE").statusCode).toBe(405);
  });

  it("overlays .vegapunk/active-provider.json on GET and clears it on manual switch", () => {
    const work = makeWorkDir();
    writeFileSync(
      join(work, ".env"),
      "TIRION_PROVIDER_PROFILE=openai_compatible\nTIRION_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b\n",
      "utf8"
    );
    mkdirSync(join(work, ".vegapunk"), { recursive: true });
    writeFileSync(
      join(work, ".vegapunk", "active-provider.json"),
      JSON.stringify({
        provider: "ollama",
        profile: "ollama",
        model: "qwen3.5:9b",
        switchedByFallback: true,
        activeKeyLabel: "ollama",
      }),
      "utf8"
    );

    const mw = createProviderMiddleware(work);
    const getRes = invokeMiddleware(mw, "GET");
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json).toEqual({
      provider: "ollama",
      profile: "ollama",
      model: "qwen3.5:9b",
      ollamaHost: "http://localhost:11434",
      switchedByFallback: true,
      activeKeyLabel: "ollama",
    });

    const resetRes = invokeMiddleware(mw, "POST", JSON.stringify({ provider: "nvidia" }));
    expect(resetRes.statusCode).toBe(200);
    expect(readProviderSettings(work)).toEqual({
      provider: "nvidia",
      profile: "openai_compatible",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      ollamaHost: "http://localhost:11434",
    });
  });
});
