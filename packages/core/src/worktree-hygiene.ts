import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, resolve, relative, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_HYGIENE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

function isPathInsideWorktree(worktree: string, candidateAbs: string): boolean {
  const rel = relative(worktree, candidateAbs);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(`.${sep}..`);
}

function stripDisallowedControlChars(text: string): string {
  let changed = false;
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Strip ASCII control chars except \t (9), \n (10), \r (13)
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      changed = true;
      continue;
    }
    out += text[i]!;
  }
  return changed ? out : text;
}

async function readHeadBaselineSafe(
  worktree: string,
  relPath: string
): Promise<string | undefined> {
  try {
    const normalizedGitPath = relPath.replace(/\\/g, "/");
    const { stdout } = await execFileAsync(
      "git",
      ["show", `HEAD:${normalizedGitPath}`],
      { cwd: worktree, timeout: 5_000, maxBuffer: 2 * 1024 * 1024 }
    );
    return stdout;
  } catch {
    return undefined;
  }
}

/**
 * Deterministically normalizes trailing EOF newlines and removes stray UTF-8 BOM or
 * ASCII control characters on modified source files in a worktree before local tests run.
 * Preserves existing file semantics while preventing trivial ESLint `eol-last` failures.
 */
export async function normalizeModifiedWorktreeFiles(
  worktree: string,
  allowedExtensions?: readonly string[]
): Promise<string[]> {
  if (!worktree.trim() || !existsSync(worktree)) {
    return [];
  }

  let changedFiles: string[] = [];
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["diff", "--name-only", "HEAD"],
      { cwd: worktree, timeout: 5_000 }
    );
    changedFiles = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }

  const extSet = allowedExtensions?.length
    ? new Set(allowedExtensions.map((ext) => ext.toLowerCase()))
    : DEFAULT_HYGIENE_EXTENSIONS;
  const normalized: string[] = [];

  for (const relPath of changedFiles) {
    if (!extSet.has(extname(relPath).toLowerCase())) {
      continue;
    }
    const absPath = resolve(worktree, relPath);
    if (!isPathInsideWorktree(worktree, absPath) || !existsSync(absPath)) {
      continue;
    }

    const current = readFileSync(absPath, "utf8");
    if (current.length === 0) {
      continue;
    }

    const baseline = await readHeadBaselineSafe(worktree, relPath);
    let next = current;

    // Strip unintended UTF-8 BOM if the original file did not have one.
    if (next.startsWith("\uFEFF") && baseline !== undefined && !baseline.startsWith("\uFEFF")) {
      next = next.slice(1);
    }

    next = stripDisallowedControlChars(next);

    // Ensure a trailing newline exists (prevents ESLint `eol-last` rejections).
    if (!next.endsWith("\n")) {
      const eol =
        next.includes("\r\n") || baseline?.includes("\r\n") ? "\r\n" : "\n";
      next = `${next}${eol}`;
    }

    if (next !== current) {
      writeFileSync(absPath, next, "utf8");
      normalized.push(relPath);
    }
  }

  return normalized;
}

function parseLineColFromLintLine(
  trimmedLine: string
): { lineNumber: number; colNumber: number } | undefined {
  const spaceIdx = trimmedLine.indexOf(" ");
  if (spaceIdx <= 0) {
    return undefined;
  }
  const token = trimmedLine.slice(0, spaceIdx);
  const colonIdx = token.indexOf(":");
  if (colonIdx <= 0 || colonIdx === token.length - 1) {
    return undefined;
  }
  const linePart = token.slice(0, colonIdx);
  const colPart = token.slice(colonIdx + 1);
  if (!/^\d+$/.test(linePart) || !/^\d+$/.test(colPart)) {
    return undefined;
  }
  return {
    lineNumber: Number.parseInt(linePart, 10),
    colNumber: Number.parseInt(colPart, 10),
  };
}

function stripContainerRootPrefix(filePath: string): string {
  const parts = filePath.split("/");
  if (parts.length > 3 && parts[0] === "" && parts[1] === "tmp" && parts[2] === "work") {
    return parts.slice(3).join("/");
  }
  if (parts.length > 2 && parts[0] === "" && parts[1] === "workspace") {
    return parts.slice(2).join("/");
  }
  return filePath;
}

function resolveContainerOrWorktreePath(
  worktree: string,
  rawFileLine: string
): string | undefined {
  const trimmed = rawFileLine.trim();
  if (!trimmed || trimmed.includes(" ")) {
    return undefined;
  }
  const relCandidate = stripContainerRootPrefix(trimmed);
  const abs = resolve(worktree, relCandidate);
  if (!isPathInsideWorktree(worktree, abs) || !existsSync(abs)) {
    return undefined;
  }
  return abs;
}

/**
 * Extracts small numbered source snippets around ESLint/TS error line numbers reported in
 * `failureOutput` so Edison sees the exact offending lines on the next retry.
 */
export function extractErrorLineSnippets(
  worktree: string,
  failureOutput?: string
): string {
  if (!worktree.trim() || !failureOutput?.trim()) {
    return "";
  }

  const lines = failureOutput.split(/\r?\n/);
  const captured = new Map<string, Set<number>>();
  let activeAbsFile: string | undefined;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    const maybeFile = resolveContainerOrWorktreePath(worktree, trimmed);
    if (maybeFile && extname(maybeFile).length > 0) {
      activeAbsFile = maybeFile;
      continue;
    }
    if (activeAbsFile) {
      const loc = parseLineColFromLintLine(trimmed);
      if (loc && trimmed.includes("error")) {
        const set = captured.get(activeAbsFile) ?? new Set<number>();
        set.add(loc.lineNumber);
        captured.set(activeAbsFile, set);
      }
    }
  }

  if (captured.size === 0) {
    return "";
  }

  const blocks: string[] = [];
  for (const [absPath, lineNumbers] of captured.entries()) {
    const contentLines = readFileSync(absPath, "utf8").split(/\r?\n/);
    const relLabel = relative(worktree, absPath).replace(/\\/g, "/");
    for (const targetLine of Array.from(lineNumbers).slice(0, 3)) {
      const start = Math.max(1, targetLine - 4);
      const end = Math.min(contentLines.length, targetLine + 4);
      const sliceLines: string[] = [`Snippet around ${relLabel}:${targetLine}:`];
      for (let ln = start; ln <= end; ln += 1) {
        const marker = ln === targetLine ? ">>>" : "   ";
        sliceLines.push(`${marker} ${String(ln).padStart(4, " ")} | ${contentLines[ln - 1] ?? ""}`);
      }
      blocks.push(sliceLines.join("\n"));
    }
  }

  return blocks.join("\n\n").slice(0, 1_500);
}
