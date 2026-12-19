import { execFile } from "node:child_process";

export interface ExecCommandRequest {
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  secrets?: readonly (string | undefined)[];
}

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export type CommandExecutor = (
  req: ExecCommandRequest
) => Promise<ExecCommandResult>;

const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

/**
 * Centralized child-process executor using `execFile` with fixed argument arrays
 * (no shell interpolation) so git and Docker invocations stay safe and auditable.
 */
export const execCommand: CommandExecutor = (
  req: ExecCommandRequest
): Promise<ExecCommandResult> => {
  const startedAt = Date.now();
  const timeoutMs = req.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    execFile(
      req.command,
      [...req.args],
      {
        cwd: req.cwd,
        env: req.env ? { ...process.env, ...req.env } : process.env,
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - startedAt;
        if (!error) {
          resolve({
            exitCode: 0,
            stdout: String(stdout),
            stderr: String(stderr),
            durationMs,
            timedOut: false,
          });
          return;
        }

        const errWithCode = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: string | null;
          code?: string | number;
        };

        // Missing binary / spawn error (e.g. ENOENT) should reject cleanly.
        if (typeof errWithCode.code === "string" && errWithCode.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }

        const timedOut = Boolean(errWithCode.killed) && errWithCode.signal === "SIGTERM";
        const exitCode =
          typeof errWithCode.code === "number" ? errWithCode.code : 1;

        resolve({
          exitCode,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          durationMs,
          timedOut,
        });
      }
    );
  });
};
