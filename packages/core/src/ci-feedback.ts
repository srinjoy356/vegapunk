import type { PullRequestCiFailureDetail } from "@vegapunk/contract";

export interface CiFailureAssessment {
  fixable: boolean;
  origin: "pr" | "preexisting_main";
  referencedFiles: string[];
  failingNames: string[];
}

function normalizeRepoPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

/** Extracts likely repository-relative source file paths referenced inside CI logs or summaries. */
export function parseCiReferencedFiles(text: string): string[] {
  if (!text.trim()) {
    return [];
  }
  const regex =
    /(?:^|[\s(`"'[])((?:src|packages|apps|tests|tasks|scripts)[\\/][A-Za-z0-9._\\/-]+\.[A-Za-z0-9]+)/gm;
  const seen = new Set<string>();
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    if (match[1]) {
      seen.add(normalizeRepoPath(match[1]));
    }
    match = regex.exec(text);
  }
  return Array.from(seen);
}

/**
 * Classifies whether a post-PR GitHub Actions CI failure is attributable to the PR
 * (and therefore fixable by Edison in the scoped worktree) vs pre-existing on base branch.
 */
export function assessCiFailureOrigin(params: {
  issueFile: string;
  changedFiles: readonly string[];
  mainCiGreen: boolean;
  failures: readonly PullRequestCiFailureDetail[];
}): CiFailureAssessment {
  const failingNames = params.failures.map((f) => f.name);
  const changedSet = new Set<string>([normalizeRepoPath(params.issueFile)]);
  for (const file of params.changedFiles) {
    if (file.trim()) {
      changedSet.add(normalizeRepoPath(file));
    }
  }

  const combinedLogText = params.failures
    .map((f) => [f.summary ?? "", f.logTail ?? ""].join("\n"))
    .join("\n");
  const referencedFiles = parseCiReferencedFiles(combinedLogText);
  const touchesPrFile = referencedFiles.some((ref) => changedSet.has(ref));

  if (touchesPrFile) {
    return { fixable: true, origin: "pr", referencedFiles, failingNames };
  }
  if (!params.mainCiGreen) {
    return { fixable: false, origin: "preexisting_main", referencedFiles, failingNames };
  }
  return { fixable: true, origin: "pr", referencedFiles, failingNames };
}

/** Builds structured CI-failure diagnostics handed back to Edison (`ports.fixer.fix`). */
export function buildCiFailureFeedback(params: {
  failures: readonly PullRequestCiFailureDetail[];
  diff: string;
  attemptNumber: number;
}): string {
  const lines: string[] = [
    `GitHub Actions CI checks failed after opening the PR (CI retry #${params.attemptNumber}):`,
  ];
  for (const failure of params.failures) {
    lines.push(
      `- ${failure.name} [${failure.conclusion}]${failure.htmlUrl ? ` (${failure.htmlUrl})` : ""}`
    );
    if (failure.summary?.trim()) {
      lines.push(`  Summary: ${failure.summary.trim()}`);
    }
    if (failure.logTail?.trim()) {
      lines.push("  Log output (tail):", failure.logTail.trim());
    }
  }
  if (params.diff.trim()) {
    lines.push("", "Current worktree git diff:", params.diff.trim());
  }
  return lines.join("\n");
}
