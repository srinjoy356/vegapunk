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
  "sk-",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxr-",
  "xoxe-",
] as const;

const POSIX_PATH_PREFIXES = [
  "/Users/",
  "/home/",
  ["", "private", "tmp", ""].join("/"),
  ["", "private", "var", ""].join("/"),
  ["", "var", "folders", ""].join("/"),
  ["", "tmp", ""].join("/"),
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

function isAsciiLetter(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z");
}

function isWhitespaceOrDelimiter(ch: string): boolean {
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
    ch === ">" ||
    ch === "," ||
    ch === ";"
  );
}

function isEmailChar(ch: string): boolean {
  return (
    isAsciiLetter(ch) ||
    (ch >= "0" && ch <= "9") ||
    ch === "." ||
    ch === "_" ||
    ch === "-" ||
    ch === "+"
  );
}

function scrubTokens(input: string, extraSecrets: readonly string[]): string {
  let out = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED_TOKEN]");
    }
  }

  for (const prefix of TOKEN_PREFIXES) {
    let idx = out.indexOf(prefix);
    while (idx !== -1) {
      let end = idx + prefix.length;
      while (end < out.length && isTokenChar(out[end]!)) {
        end += 1;
      }
      if (end - (idx + prefix.length) >= 6) {
        out = `${out.slice(0, idx)}[REDACTED_TOKEN]${out.slice(end)}`;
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
      while (end < out.length && !isWhitespaceOrDelimiter(out[end]!)) {
        end += 1;
      }
      if (end > idx + marker.length) {
        out = `${out.slice(0, idx)}${marker}[REDACTED_TOKEN]${out.slice(end)}`;
      }
      idx = out.indexOf(marker, idx + marker.length);
    }
  }

  return out;
}

function scrubEmails(input: string): string {
  let out = input;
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
      atIdx = out.indexOf("@", start + "[REDACTED_EMAIL]".length);
    } else {
      atIdx = out.indexOf("@", atIdx + 1);
    }
  }
  return out;
}

function scrubWindowsDrivePaths(input: string): string {
  let out = input;
  let idx = 0;
  while (idx + 2 < out.length) {
    const drive = out[idx]!;
    const colon = out[idx + 1]!;
    const sep = out[idx + 2]!;
    const prevOk = idx === 0 || isWhitespaceOrDelimiter(out[idx - 1]!) || out[idx - 1] === "(" || out[idx - 1] === "=";
    if (prevOk && isAsciiLetter(drive) && colon === ":" && sep === "\\") {
      let end = idx + 3;
      while (end < out.length && !isWhitespaceOrDelimiter(out[end]!)) {
        end += 1;
      }
      out = `${out.slice(0, idx)}[LOCAL_PATH]${out.slice(end)}`;
      idx += "[LOCAL_PATH]".length;
    } else {
      idx += 1;
    }
  }
  return out;
}

function scrubPosixAbsolutePaths(input: string): string {
  let out = input;
  for (const prefix of POSIX_PATH_PREFIXES) {
    let idx = out.indexOf(prefix);
    while (idx !== -1) {
      const prevOk = idx === 0 || isWhitespaceOrDelimiter(out[idx - 1]!) || out[idx - 1] === "(" || out[idx - 1] === "=";
      if (!prevOk) {
        idx = out.indexOf(prefix, idx + prefix.length);
        continue;
      }
      let end = idx + prefix.length;
      while (end < out.length && !isWhitespaceOrDelimiter(out[end]!)) {
        end += 1;
      }
      out = `${out.slice(0, idx)}[LOCAL_PATH]${out.slice(end)}`;
      idx = out.indexOf(prefix, idx + "[LOCAL_PATH]".length);
    }
  }
  return out;
}

/**
 * Browser-safe linear-time scrubber removing tokens, emails, and local Windows/POSIX paths
 * without importing Node built-ins so browser Replay views and CLI outputs share identical logic.
 */
export function scrubReportText(
  text: string,
  extraSecrets: readonly string[] = []
): string {
  if (!text) {
    return "";
  }
  let out = scrubTokens(text, extraSecrets);
  out = scrubEmails(out);
  out = scrubWindowsDrivePaths(out);
  out = scrubPosixAbsolutePaths(out);
  return out;
}

/** Collapses all whitespace/newlines into single spaces cleanly. */
export function collapseSingleLine(text: string): string {
  let out = "";
  let inSpace = true;
  for (const ch of text) {
    const isWs = ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
    if (isWs) {
      if (!inSpace) {
        out += " ";
        inSpace = true;
      }
    } else {
      out += ch;
      inSpace = false;
    }
  }
  return inSpace && out.endsWith(" ") ? out.slice(0, -1) : out;
}

/** Scrubs, collapses to a single line, and trims to at most `maxChars` characters. */
export function trimToSingleLine(text: string, maxChars = 160): string {
  const single = collapseSingleLine(scrubReportText(text));
  if (single.length <= maxChars) {
    return single;
  }
  return `${single.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Escapes special XML/HTML/SVG characters safely. */
export function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
