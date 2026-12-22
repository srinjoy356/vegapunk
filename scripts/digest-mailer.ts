import { connect as netConnect } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import type { Duplex } from "node:stream";
import { LedgerWriter, readLedger, scrubText } from "@vegapunk/ledger";
import type { MorningReportOutput } from "@vegapunk/report";

export interface DigestMailConfig {
  enabled: boolean;
  smtpUrl?: string;
  to: string[];
  from: string;
  reason?: string;
}

export interface DigestSendOutcome {
  status: "disabled" | "sent" | "skipped_duplicate" | "failed";
  recipients?: number;
  subject?: string;
  error?: string;
}

interface ParsedSmtpUrl {
  secure: boolean;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

function isValidEmailAddress(value: string): boolean {
  if (!value || value.length > 254 || /[\s<>]/.test(value)) {
    return false;
  }
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) {
    return false;
  }
  const domain = value.slice(at + 1);
  const dot = domain.indexOf(".");
  return dot > 0 && dot < domain.length - 1;
}

function sanitizeHeaderValue(value: string): string {
  return value.replaceAll(/[\r\n]+/g, " ").trim();
}

export function parseDigestRecipients(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const addr = sanitizeHeaderValue(part);
    if (isValidEmailAddress(addr) && !seen.has(addr)) {
      seen.add(addr);
    }
  }
  return [...seen];
}

export function loadDigestMailConfig(
  env: Readonly<Record<string, string | undefined>> = process.env
): DigestMailConfig {
  const smtpUrl = env.DIGEST_SMTP_URL?.trim() ?? "";
  const to = parseDigestRecipients(env.DIGEST_TO);
  const rawFrom = sanitizeHeaderValue(env.DIGEST_FROM ?? "");
  const from = isValidEmailAddress(rawFrom) ? rawFrom : "vegapunk@localhost.localdomain";

  if (!smtpUrl || to.length === 0) {
    return {
      enabled: false,
      to,
      from,
      reason: !smtpUrl ? "DIGEST_SMTP_URL is not configured" : "DIGEST_TO has no valid recipients",
    };
  }
  return { enabled: true, smtpUrl, to, from };
}

export function parseSmtpUrl(rawUrl: string): ParsedSmtpUrl {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid DIGEST_SMTP_URL format");
  }
  if (parsed.protocol !== "smtp:" && parsed.protocol !== "smtps:") {
    throw new Error(`Unsupported SMTP protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname;
  if (!host || /[\r\n]/.test(host)) {
    throw new Error("Invalid SMTP hostname");
  }
  const secure = parsed.protocol === "smtps:";
  const parsedPort = parsed.port ? Number.parseInt(parsed.port, 10) : secure ? 465 : 587;
  if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
    throw new Error("Invalid SMTP port");
  }
  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  let password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  if (
    host.toLowerCase().endsWith("gmail.com") &&
    password &&
    /^[a-z]{4}(?: [a-z]{4}){3}$/i.test(password.trim())
  ) {
    password = password.replaceAll(" ", "");
  }
  return { secure, host, port: parsedPort, username, password };
}

function dotStuffMime(raw: string): string {
  return raw
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

export interface DigestInlineImage {
  cid: string;
  filename: string;
  data: Buffer;
  mimeType?: string;
}

function wrapBase64Lines(buf: Buffer): string {
  const b64 = buf.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\n");
}

function injectInlineNewspaperSection(html: string, cid: string): string {
  const block = [
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#d9cfb8;padding:0 16px 24px;">`,
    `<tr><td align="center">`,
    `<table role="presentation" width="960" cellspacing="0" cellpadding="0" style="width:100%;max-width:960px;background:#f6efdc;border:3px double #4a3520;">`,
    `<tr><td style="padding:14px 18px;border-bottom:2px solid #4a3520;font-family:Georgia,serif;">`,
    `<div style="font-size:16px;font-weight:900;letter-spacing:0.06em;color:#24190f;text-transform:uppercase;">Full WebUI Morning Newspaper Edition</div>`,
    `<div style="font-size:12px;color:#4a3520;margin-top:3px;">Complete broadsheet rendered straight from Egghead City WebUI (Stats, Corrections, Bouncer Funnel, Thermal Receipt, CCTV Frames, Wanted, Lineup, Columnists, Voice Briefing &amp; Sunday Comic).</div>`,
    `</td></tr>`,
    `<tr><td style="padding:14px;background:#d9cfb8;" align="center">`,
    `<img src="cid:${cid}" alt="Vegapunk Morning Newspaper (Full WebUI Snapshot)" style="display:block;width:100%;max-width:930px;height:auto;border:2px solid #4a3520;" />`,
    `</td></tr>`,
    `</table>`,
    `</td></tr></table>`,
  ].join("");

  const bodyEndIdx = html.lastIndexOf("</body>");
  if (bodyEndIdx !== -1) {
    return `${html.slice(0, bodyEndIdx)}${block}${html.slice(bodyEndIdx)}`;
  }
  return `${html}\n${block}`;
}

export function buildDigestMimePayload(params: {
  from: string;
  to: readonly string[];
  subject: string;
  text: string;
  html: string;
  boundary?: string;
  inlineImage?: DigestInlineImage;
}): string {
  const boundary = params.boundary ?? `vegapunk-digest-${Date.now()}`;
  const from = sanitizeHeaderValue(params.from);
  const toHeader = params.to.map(sanitizeHeaderValue).join(", ");
  const subject = sanitizeHeaderValue(params.subject);

  if (!params.inlineImage) {
    const raw = [
      `From: Vegapunk Night Shift <${from}>`,
      `To: ${toHeader}`,
      `Subject: ${subject}`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/plain; charset=utf-8`,
      `Content-Transfer-Encoding: 8bit`,
      ``,
      params.text.trimEnd(),
      ``,
      `--${boundary}`,
      `Content-Type: text/html; charset=utf-8`,
      `Content-Transfer-Encoding: 8bit`,
      ``,
      params.html.trimEnd(),
      ``,
      `--${boundary}--`,
    ].join("\n");
    return `${dotStuffMime(raw)}\r\n.`;
  }

  const relatedBoundary = `${boundary}-rel`;
  const altBoundary = `${boundary}-alt`;
  const htmlWithImg = injectInlineNewspaperSection(params.html, params.inlineImage.cid);
  const mimeType = params.inlineImage.mimeType ?? "image/png";
  const filename = sanitizeHeaderValue(params.inlineImage.filename);

  const raw = [
    `From: Vegapunk Night Shift <${from}>`,
    `To: ${toHeader}`,
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/related; boundary="${relatedBoundary}"`,
    ``,
    `--${relatedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    ``,
    `--${altBoundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    params.text.trimEnd(),
    ``,
    `--${altBoundary}`,
    `Content-Type: text/html; charset=utf-8`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    htmlWithImg.trimEnd(),
    ``,
    `--${altBoundary}--`,
    ``,
    `--${relatedBoundary}`,
    `Content-Type: ${mimeType}; name="${filename}"`,
    `Content-Transfer-Encoding: base64`,
    `Content-ID: <${params.inlineImage.cid}>`,
    `Content-Disposition: inline; filename="${filename}"`,
    ``,
    wrapBase64Lines(params.inlineImage.data),
    ``,
    `--${relatedBoundary}--`,
  ].join("\n");

  return `${dotStuffMime(raw)}\r\n.`;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

class SmtpLineReader {
  private buffer = "";
  private readonly waiters: Array<(line: string) => void> = [];
  private readonly lines: string[] = [];
  private closedError: Error | null = null;

  constructor(socket: Duplex) {
    socket.on("data", (chunk: Buffer | string) => {
      this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.drainBuffer();
    });
    socket.on("error", (err) => {
      this.fail(err);
    });
    socket.on("close", () => {
      this.fail(new Error("SMTP connection closed unexpectedly"));
    });
  }

  private drainBuffer(): void {
    let idx = this.buffer.indexOf("\n");
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(line);
      } else {
        this.lines.push(line);
      }
      idx = this.buffer.indexOf("\n");
    }
  }

  private fail(err: Error): void {
    if (!this.closedError) {
      this.closedError = err;
    }
    while (this.waiters.length > 0) {
      this.waiters.shift();
    }
  }

  nextLine(timeoutMs: number): Promise<string> {
    if (this.lines.length > 0) {
      return Promise.resolve(this.lines.shift()!);
    }
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = this.waiters.indexOf(onLine);
        if (pos >= 0) {
          this.waiters.splice(pos, 1);
        }
        reject(new Error(`SMTP timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      const onLine = (line: string) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.waiters.push(onLine);
    });
  }

  async readResponse(timeoutMs: number): Promise<SmtpResponse> {
    const collected: string[] = [];
    for (let i = 0; i < 64; i += 1) {
      const line = await this.nextLine(timeoutMs);
      collected.push(line);
      const match = /^(\d{3})([ -])/.exec(line);
      if (match && match[2] === " ") {
        return { code: Number.parseInt(match[1]!, 10), lines: collected };
      }
    }
    throw new Error("Malformed multi-line SMTP response");
  }
}

async function expectSmtpCode(
  socket: Duplex,
  reader: SmtpLineReader,
  command: string | null,
  expectedCodes: readonly number[],
  timeoutMs: number
): Promise<SmtpResponse> {
  if (command !== null) {
    socket.write(`${command}\r\n`);
  }
  const resp = await reader.readResponse(timeoutMs);
  if (!expectedCodes.includes(resp.code)) {
    throw new Error(`SMTP error ${resp.code}: ${resp.lines.join(" | ")}`);
  }
  return resp;
}

async function sendOverSocket(params: {
  smtp: ParsedSmtpUrl;
  from: string;
  to: readonly string[];
  subject: string;
  text: string;
  html: string;
  timeoutMs: number;
  allowStartTls?: boolean;
  inlineImage?: DigestInlineImage;
}): Promise<void> {
  const { smtp, timeoutMs } = params;
  const socket: Duplex = smtp.secure
    ? tlsConnect({ host: smtp.host, port: smtp.port, rejectUnauthorized: true })
    : netConnect({ host: smtp.host, port: smtp.port });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    socket.once("error", onError);
    socket.once(smtp.secure ? "secureConnect" : "connect", () => {
      socket.off("error", onError);
      resolve();
    });
  });

  try {
    let activeSocket: Duplex = socket;
    let reader = new SmtpLineReader(activeSocket);
    await expectSmtpCode(activeSocket, reader, null, [220], timeoutMs);
    let ehlo = await expectSmtpCode(activeSocket, reader, "EHLO vegapunk.local", [250], timeoutMs);

    const supportsStartTls = ehlo.lines.some((l) => /\bSTARTTLS\b/i.test(l));
    if (!smtp.secure && supportsStartTls && params.allowStartTls !== false) {
      await expectSmtpCode(activeSocket, reader, "STARTTLS", [220], timeoutMs);
      const upgraded: TLSSocket = tlsConnect({
        socket: activeSocket,
        servername: smtp.host,
        rejectUnauthorized: true,
      });
      await new Promise<void>((resolve, reject) => {
        upgraded.once("error", reject);
        upgraded.once("secureConnect", () => resolve());
      });
      activeSocket = upgraded;
      reader = new SmtpLineReader(activeSocket);
      ehlo = await expectSmtpCode(activeSocket, reader, "EHLO vegapunk.local", [250], timeoutMs);
    }

    if (smtp.username !== undefined && smtp.password !== undefined) {
      const authBytes = Buffer.from(`\u0000${smtp.username}\u0000${smtp.password}`, "utf8").toString("base64");
      await expectSmtpCode(activeSocket, reader, `AUTH PLAIN ${authBytes}`, [235], timeoutMs);
    }

    await expectSmtpCode(activeSocket, reader, `MAIL FROM:<${sanitizeHeaderValue(params.from)}>`, [250], timeoutMs);
    for (const rcpt of params.to) {
      await expectSmtpCode(activeSocket, reader, `RCPT TO:<${sanitizeHeaderValue(rcpt)}>`, [250, 251], timeoutMs);
    }
    await expectSmtpCode(activeSocket, reader, "DATA", [354], timeoutMs);

    const mime = buildDigestMimePayload({
      from: params.from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
      inlineImage: params.inlineImage,
    });
    await expectSmtpCode(
      activeSocket,
      reader,
      mime,
      [250],
      params.inlineImage ? Math.max(timeoutMs, 45_000) : timeoutMs
    );

    try {
      activeSocket.write("QUIT\r\n");
      activeSocket.end();
    } catch {
      // ignore close race after 250 OK
    }
  } finally {
    if (!socket.destroyed) {
      socket.destroy();
    }
  }
}

export function hasDigestSentInLedger(ledgerPath: string, shiftId: string): boolean {
  try {
    const events = readLedger(ledgerPath);
    return events.some((ev) => ev.type === "digest_sent" && ev.shiftId === shiftId);
  } catch {
    return false;
  }
}

/**
 * Optionally emails the deterministic digest via SMTP (`DIGEST_SMTP_URL`, `DIGEST_TO`),
 * enforcing idempotency via `digest_sent` in `ledger.jsonl` and never throwing on transport errors.
 */
export async function notifyDigestForShift(params: {
  report: MorningReportOutput;
  shiftDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  force?: boolean;
  timeoutMs?: number;
  allowStartTls?: boolean;
  inlineNewspaperPng?: Buffer;
  sendImpl?: (opts: {
    smtpUrl: string;
    from: string;
    to: readonly string[];
    subject: string;
    text: string;
    html: string;
    inlineImage?: DigestInlineImage;
  }) => Promise<void>;
}): Promise<DigestSendOutcome> {
  const env = params.env ?? process.env;
  const shiftId = params.report.summary.shiftId;
  const ledgerPath = `${params.shiftDir}/ledger.jsonl`;

  try {
    if (!params.force && hasDigestSentInLedger(ledgerPath, shiftId)) {
      return { status: "skipped_duplicate" };
    }

    const config = loadDigestMailConfig(env);
    if (!config.enabled || !config.smtpUrl) {
      return { status: "disabled", error: config.reason };
    }

    const subject = params.report.digestSubject ?? `Vegapunk Morning Digest: ${shiftId}`;
    const html = params.report.digestHtml ?? params.report.html;
    const text = params.report.digestText ?? params.report.markdown;
    const inlineImage: DigestInlineImage | undefined = params.inlineNewspaperPng
      ? {
          cid: "morning-newspaper@vegapunk",
          filename: `morning-newspaper-${shiftId}.png`,
          data: params.inlineNewspaperPng,
          mimeType: "image/png",
        }
      : undefined;

    if (params.sendImpl) {
      await params.sendImpl({
        smtpUrl: config.smtpUrl,
        from: config.from,
        to: config.to,
        subject,
        text,
        html,
        inlineImage,
      });
    } else {
      const smtp = parseSmtpUrl(config.smtpUrl);
      await sendOverSocket({
        smtp,
        from: config.from,
        to: config.to,
        subject,
        text,
        html,
        timeoutMs: params.timeoutMs ?? 15_000,
        allowStartTls: params.allowStartTls,
        inlineImage,
      });
    }

    try {
      const writer = LedgerWriter.open({
        shiftDir: params.shiftDir,
        shiftId,
        synthetic: params.report.summary.hasSynthetic,
      });
      writer.append({
        id: params.force ? `${shiftId}:shift:digest_sent:${Date.now()}` : `${shiftId}:shift:digest_sent:1`,
        subject: "shift",
        agent: "pythagoras",
        type: "digest_sent",
        message: `Email morning digest sent to ${config.to.length} recipient(s)`,
        data: {
          recipients: config.to.length,
          subject: sanitizeHeaderValue(subject),
        },
      });
    } catch {
      // Do not turn ledger-append issue into an unhandled rejection after email delivery
    }

    return {
      status: "sent",
      recipients: config.to.length,
      subject,
    };
  } catch (err) {
    const safeError = scrubText((err as Error).message, {
      extraSecrets: env.DIGEST_SMTP_URL ? [env.DIGEST_SMTP_URL] : [],
    });
    console.warn(`[vegapunk digest] Warning: SMTP delivery failed (${safeError})`);
    return {
      status: "failed",
      error: safeError,
    };
  }
}
