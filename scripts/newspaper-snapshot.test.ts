import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseLedgerEvent } from "@vegapunk/contract";
import { generateMorningReport } from "@vegapunk/report";
import {
  loadLocalNewspaperAssetsFromDisk,
  renderHtmlFileToFullPagePng,
  renderMorningNewspaperSnapshot,
} from "./newspaper-snapshot.js";

const REPO_ROOT = resolve(process.cwd());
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

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrames(buf: Buffer): { messages: string[]; rest: Buffer } {
  const messages: string[] = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const second = buf[offset + 1]!;
    const masked = (second & 0x80) !== 0;
    let len = second & 0x7f;
    let headerLen = 2;
    if (len === 126) {
      if (offset + 4 > buf.length) break;
      len = buf.readUInt16BE(offset + 2);
      headerLen = 4;
    }
    const maskLen = masked ? 4 : 0;
    if (offset + headerLen + maskLen + len > buf.length) break;
    const maskStart = offset + headerLen;
    const payloadStart = maskStart + maskLen;
    const out = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) {
      out[i] = masked ? buf[payloadStart + i]! ^ buf[maskStart + (i % 4)]! : buf[payloadStart + i]!;
    }
    messages.push(out.toString("utf8"));
    offset = payloadStart + len;
  }
  return { messages, rest: buf.subarray(offset) };
}

async function startFakeCdpServer(options: {
  includePageTarget?: boolean;
  screenshotB64?: string;
  failScreenshot?: boolean;
}): Promise<{
  port: number;
  commands: string[];
  close: () => Promise<void>;
}> {
  const commands: string[] = [];
  const sockets = new Set<Duplex>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/json/list") {
      const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      const list =
        options.includePageTarget === false
          ? []
          : [{ type: "page", webSocketDebuggerUrl: `ws://${origin}/devtools/page/1` }];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(list));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const key = String(req.headers["sec-websocket-key"] ?? "");
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n")
    );

    let pending = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const parsed = decodeWsClientFrames(pending);
      pending = parsed.rest;
      for (const raw of parsed.messages) {
        let msg: { id?: number; method?: string };
        try {
          msg = JSON.parse(raw) as { id?: number; method?: string };
        } catch {
          continue;
        }
        if (typeof msg.id !== "number" || !msg.method) continue;
        commands.push(msg.method);
        if (msg.method === "Page.navigate") {
          socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result: {} })));
          socket.write(encodeWsTextFrame(JSON.stringify({ method: "Page.loadEventFired", params: {} })));
        } else if (msg.method === "Runtime.evaluate") {
          socket.write(
            encodeWsTextFrame(JSON.stringify({ id: msg.id, result: { result: { value: 2400 } } }))
          );
        } else if (msg.method === "Page.captureScreenshot") {
          if (options.failScreenshot) {
            socket.write(
              encodeWsTextFrame(JSON.stringify({ id: msg.id, error: { message: "Capture failed" } }))
            );
          } else {
            socket.write(
              encodeWsTextFrame(
                JSON.stringify({
                  id: msg.id,
                  result: { data: options.screenshotB64 ?? "" },
                })
              )
            );
          }
        } else {
          socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result: {} })));
        }
      }
    });
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    commands,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

function makeFakeSpawn(mode: { wsPort?: number; exitEarlyCode?: number }) {
  const spawnFake = (() => {
    const child = new EventEmitter() as EventEmitter & {
      stderr: PassThrough;
      killed: boolean;
      kill: () => boolean;
    };
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      queueMicrotask(() => child.emit("exit", 0));
      return true;
    };
    queueMicrotask(() => {
      if (mode.exitEarlyCode !== undefined) {
        child.emit("exit", mode.exitEarlyCode);
      } else if (mode.wsPort !== undefined) {
        child.stderr.write(`DevTools listening on ws://127.0.0.1:${mode.wsPort}/devtools/browser/1\n`);
      }
    });
    return child;
  }) as unknown as typeof import("node:child_process").spawn;
  return spawnFake;
}

describe("scripts/newspaper-snapshot", () => {
  it("renders Morning Newspaper HTML and full-page PNG via CDP WebSocket and handles edge cases", async () => {
    const emptyAssets = loadLocalNewspaperAssetsFromDisk(makeTempDir("vp-no-assets-"));
    expect(emptyAssets).toEqual({});

    const fakeBin = join(makeTempDir("vp-bin-"), "fake-chrome");
    writeFileSync(fakeBin, "stub", "utf8");

    const missingLedgerDir = makeTempDir("vp-empty-shift-");
    const rawFixture = readFileSync(resolve(REPO_ROOT, "fixtures/dev-ledger.jsonl"), "utf8");
    const events = rawFixture
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => parseLedgerEvent(JSON.parse(l)));
    const report = generateMorningReport(events);

    expect(
      await renderMorningNewspaperSnapshot({
        shiftDir: missingLedgerDir,
        repoRoot: REPO_ROOT,
        report,
      })
    ).toBeNull();

    expect(
      await renderHtmlFileToFullPagePng({
        htmlPath: join(missingLedgerDir, "missing.html"),
        pngPath: join(missingLedgerDir, "missing.png"),
        env: {},
        skipDefaultBinaryLookup: true,
      })
    ).toBeNull();

    const fakePng = Buffer.from("mock-full-page-png-binary", "utf8");
    const cdp = await startFakeCdpServer({
      screenshotB64: fakePng.toString("base64"),
    });
    try {
      const shiftDir = makeTempDir("vp-snap-shift-");
      writeFileSync(join(shiftDir, "ledger.jsonl"), rawFixture, "utf8");
      const snap = await renderMorningNewspaperSnapshot({
        shiftDir,
        repoRoot: REPO_ROOT,
        report,
        env: { CHROME_BIN: fakeBin },
        skipDefaultBinaryLookup: true,
        spawnImpl: makeFakeSpawn({ wsPort: cdp.port }),
      });
      expect(snap).not.toBeNull();
      expect(existsSync(snap!.htmlPath)).toBe(true);
      expect(existsSync(snap!.pngPath)).toBe(true);
      expect(readFileSync(snap!.pngPath)).toEqual(fakePng);
      expect(cdp.commands).toEqual([
        "Page.enable",
        "Emulation.setDeviceMetricsOverride",
        "Page.navigate",
        "Runtime.evaluate",
        "Emulation.setDeviceMetricsOverride",
        "Page.captureScreenshot",
      ]);
    } finally {
      await cdp.close();
    }

    const noTargetCdp = await startFakeCdpServer({ includePageTarget: false });
    try {
      const outDir = makeTempDir("vp-no-target-");
      const res = await renderHtmlFileToFullPagePng({
        htmlPath: join(outDir, "a.html"),
        pngPath: join(outDir, "a.png"),
        env: { CHROME_BIN: fakeBin },
        skipDefaultBinaryLookup: true,
        spawnImpl: makeFakeSpawn({ wsPort: noTargetCdp.port }),
      });
      expect(res).toBeNull();
    } finally {
      await noTargetCdp.close();
    }

    const emptyShotCdp = await startFakeCdpServer({ screenshotB64: "" });
    try {
      const outDir = makeTempDir("vp-empty-shot-");
      const res = await renderHtmlFileToFullPagePng({
        htmlPath: join(outDir, "b.html"),
        pngPath: join(outDir, "b.png"),
        env: { CHROME_BIN: fakeBin },
        skipDefaultBinaryLookup: true,
        spawnImpl: makeFakeSpawn({ wsPort: emptyShotCdp.port }),
      });
      expect(res).toBeNull();
    } finally {
      await emptyShotCdp.close();
    }

    const errCdp = await startFakeCdpServer({ failScreenshot: true });
    try {
      const outDir = makeTempDir("vp-err-shot-");
      await expect(
        renderHtmlFileToFullPagePng({
          htmlPath: join(outDir, "c.html"),
          pngPath: join(outDir, "c.png"),
          env: { CHROME_BIN: fakeBin },
          skipDefaultBinaryLookup: true,
          spawnImpl: makeFakeSpawn({ wsPort: errCdp.port }),
        })
      ).rejects.toThrow("Capture failed");
    } finally {
      await errCdp.close();
    }

    const exitDir = makeTempDir("vp-early-exit-");
    await expect(
      renderHtmlFileToFullPagePng({
        htmlPath: join(exitDir, "d.html"),
        pngPath: join(exitDir, "d.png"),
        env: { CHROME_BIN: fakeBin },
        skipDefaultBinaryLookup: true,
        spawnImpl: makeFakeSpawn({ exitEarlyCode: 1 }),
      })
    ).rejects.toThrow("Headless browser exited early");
  });
});
