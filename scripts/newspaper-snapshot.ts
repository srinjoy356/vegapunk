import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readLedger } from "@vegapunk/ledger";
import type { MorningReportOutput, SonarBeforeAfterEvidence } from "@vegapunk/report";
import { OFFICE_MAP, SPRITES } from "../apps/city/src/officeAssets.js";
import { buildReportSatelliteCards } from "../apps/city/src/ui/cityViewHelpers.js";
import {
  buildMorningNewspaperHtml,
  buildMorningNewspaperViewModel,
  NEWSPAPER_ASSET_FILES,
} from "../apps/city/src/ui/morningNewspaperModel.js";

export interface MorningNewspaperSnapshotResult {
  htmlPath: string;
  pngPath: string;
  pngBuffer: Buffer;
}

function findHeadlessBrowserBinary(
  env: Readonly<Record<string, string | undefined>> = process.env,
  skipDefaults = false
): string | null {
  const candidates = (
    skipDefaults
      ? [env.CHROME_BIN, env.MSEDGE_BIN]
      : [
          env.CHROME_BIN,
          env.MSEDGE_BIN,
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/microsoft-edge",
        ]
  ).filter((v): v is string => typeof v === "string" && v.trim().length > 0);

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function loadLocalNewspaperAssetsFromDisk(repoRoot: string): Record<string, string> {
  const publicDir = join(repoRoot, "apps", "city", "public");
  const out: Record<string, string> = {};

  for (const file of NEWSPAPER_ASSET_FILES) {
    const abs = join(publicDir, "newspaper", file);
    if (!existsSync(abs)) continue;
    const mime = file.endsWith(".jpg") ? "image/jpeg" : "image/png";
    out[file] = `data:${mime};base64,${readFileSync(abs).toString("base64")}`;
  }

  const extraPaths = [OFFICE_MAP, ...Object.values(SPRITES).map((s) => s.frontLarge)];
  for (const rel of extraPaths) {
    const cleanRel = rel.replace(/^\.\//, "");
    const abs = join(publicDir, cleanRel);
    if (!existsSync(abs)) continue;
    out[rel] = `data:image/png;base64,${readFileSync(abs).toString("base64")}`;
  }
  return out;
}

class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  private readonly eventWaiters = new Map<string, Array<() => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        method?: string;
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message ?? "CDP command failed"));
        } else {
          entry.resolve(msg.result ?? {});
        }
      } else if (msg.method) {
        const waiters = this.eventWaiters.get(msg.method);
        if (waiters) {
          this.eventWaiters.delete(msg.method);
          for (const fn of waiters) fn();
        }
      }
    });
  }

  static connect(wsUrl: string, timeoutMs = 15_000): Promise<CdpClient> {
    return new Promise((resolveConn, rejectConn) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        rejectConn(new Error("Timed out connecting to headless browser CDP"));
      }, timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolveConn(new CdpClient(ws));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        rejectConn(new Error("Failed to connect to headless browser CDP"));
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method: string, timeoutMs = 15_000): Promise<void> {
    return new Promise((resolveEv, rejectEv) => {
      const timer = setTimeout(() => rejectEv(new Error(`Timed out waiting for ${method}`)), timeoutMs);
      const list = this.eventWaiters.get(method) ?? [];
      list.push(() => {
        clearTimeout(timer);
        resolveEv();
      });
      this.eventWaiters.set(method, list);
    });
  }

  close(): void {
    this.ws.close();
  }
}

async function launchBrowserAndWaitForWs(
  browserBin: string,
  userDataDir: string,
  spawnImpl: typeof spawn = spawn
): Promise<{ child: ReturnType<typeof spawn>; browserWsUrl: string }> {
  const child = spawnImpl(
    browserBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );

  const browserWsUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
    let stderrBuf = "";
    const timer = setTimeout(() => rejectUrl(new Error("Headless browser startup timed out")), 15_000);
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
      if (m?.[1]) {
        clearTimeout(timer);
        resolveUrl(m[1]);
      }
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      rejectUrl(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      rejectUrl(new Error(`Headless browser exited early (code=${String(code)})`));
    });
  });

  return { child, browserWsUrl };
}

/**
 * Renders the exact WebUI Morning Newspaper HTML file to a full-page PNG image
 * using headless Chrome/Edge CDP (`captureBeyondViewport: true`) with zero external deps.
 */
export async function renderHtmlFileToFullPagePng(params: {
  htmlPath: string;
  pngPath: string;
  env?: Readonly<Record<string, string | undefined>>;
  spawnImpl?: typeof spawn;
  skipDefaultBinaryLookup?: boolean;
}): Promise<Buffer | null> {
  const browserBin = findHeadlessBrowserBinary(params.env, Boolean(params.skipDefaultBinaryLookup));
  if (!browserBin || typeof WebSocket === "undefined") {
    return null;
  }

  const profileDir = mkdtempSync(join(tmpdir(), "vp-cdp-"));
  let child: ReturnType<typeof spawn> | null = null;
  let browserClient: CdpClient | null = null;
  let pageClient: CdpClient | null = null;

  try {
    const launched = await launchBrowserAndWaitForWs(browserBin, profileDir, params.spawnImpl);
    child = launched.child;
    browserClient = await CdpClient.connect(launched.browserWsUrl);

    const hostOrigin = new URL(launched.browserWsUrl.replace(/^ws:/, "http:")).origin;
    const targets = (await (await fetch(`${hostOrigin}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageWs = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    if (!pageWs) {
      return null;
    }

    pageClient = await CdpClient.connect(pageWs);
    await pageClient.send("Page.enable");
    await pageClient.send("Emulation.setDeviceMetricsOverride", {
      width: 1060,
      height: 1600,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const loaded = pageClient.waitForEvent("Page.loadEventFired", 20_000);
    await pageClient.send("Page.navigate", { url: pathToFileURL(resolve(params.htmlPath)).href });
    await loaded;

    const evalRes = await pageClient.send("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (document.fonts && document.fonts.ready) {
          await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]);
        }
        const imgs = Array.from(document.images);
        await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => {
          img.onload = r; img.onerror = r;
        })));
        return Math.max(1200, Math.ceil(document.documentElement.scrollHeight));
      })()`,
    });

    const rawHeight = (evalRes.result as { value?: unknown } | undefined)?.value;
    const fullHeight = typeof rawHeight === "number" && rawHeight > 0 ? Math.min(20_000, rawHeight) : 4500;
    await pageClient.send("Emulation.setDeviceMetricsOverride", {
      width: 1060,
      height: fullHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const shot = await pageClient.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: true,
    });
    const b64 = typeof shot.data === "string" ? shot.data : "";
    if (!b64) {
      return null;
    }
    const pngBuffer = Buffer.from(b64, "base64");
    writeFileSync(params.pngPath, pngBuffer);
    return pngBuffer;
  } finally {
    pageClient?.close();
    browserClient?.close();
    if (child && !child.killed) {
      const exitWait = new Promise<void>((resolveExit) => {
        child!.once("exit", () => resolveExit());
        setTimeout(resolveExit, 400);
      });
      child.kill();
      await exitWait;
    }
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Windows CrashpadMetrics-active.pma can briefly linger after child termination
    }
  }
}

/**
 * Generates the standalone WebUI Morning Newspaper HTML and full-page PNG snapshot
 * for an existing shift directory (`runs/<shiftId>`).
 */
export async function renderMorningNewspaperSnapshot(params: {
  shiftDir: string;
  repoRoot: string;
  report: MorningReportOutput;
  sonarEvidence?: SonarBeforeAfterEvidence | null;
  env?: Readonly<Record<string, string | undefined>>;
  spawnImpl?: typeof spawn;
  skipDefaultBinaryLookup?: boolean;
}): Promise<MorningNewspaperSnapshotResult | null> {
  const ledgerPath = join(params.shiftDir, "ledger.jsonl");
  if (!existsSync(ledgerPath)) {
    return null;
  }
  const events = readLedger(ledgerPath);
  const satellites = buildReportSatelliteCards(events, params.report.satelliteNotes);
  const vm = buildMorningNewspaperViewModel({
    report: params.report,
    satellites,
    sonarEvidence: params.sonarEvidence ?? params.report.sonarEvidence ?? null,
    events,
  });

  const embedded = loadLocalNewspaperAssetsFromDisk(params.repoRoot);
  const html = buildMorningNewspaperHtml(
    vm,
    (file) => embedded[file] ?? (file.startsWith("./") ? file : `./newspaper/${file}`),
    { reportData: params.report.reportData, nightEdition: false }
  );
  const htmlPath = join(params.shiftDir, "morning-newspaper.html");
  const pngPath = join(params.shiftDir, "morning-newspaper.png");
  writeFileSync(htmlPath, html, "utf8");

  const pngBuffer = await renderHtmlFileToFullPagePng({
    htmlPath,
    pngPath,
    env: params.env,
    spawnImpl: params.spawnImpl,
    skipDefaultBinaryLookup: params.skipDefaultBinaryLookup,
  });
  if (!pngBuffer) {
    return null;
  }
  return { htmlPath, pngPath, pngBuffer };
}
