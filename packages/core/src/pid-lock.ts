import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export interface PidLockRecord {
  pid: number;
  shiftId: string;
  startedAt: string;
}

export interface PidLockAcquisition {
  recoveredFromCrash: boolean;
  previousPid?: number;
  previousShiftId?: string;
}

export class LockHeldError extends Error {
  constructor(pid: number, lockPath: string) {
    super(`Vegapunk shift lock ${lockPath} is already held by live PID ${pid}.`);
    this.name = "LockHeldError";
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

/**
 * Acquires the shift PID lock atomically. If an existing lock points to a dead process,
 * reports `recoveredFromCrash: true` with the dead process metadata.
 */
export function acquirePidLock(
  lockPath: string,
  shiftId: string,
  now: Date = new Date()
): PidLockAcquisition {
  mkdirSync(dirname(lockPath), { recursive: true });
  let result: PidLockAcquisition = { recoveredFromCrash: false };

  if (existsSync(lockPath)) {
    try {
      const existing = JSON.parse(
        readFileSync(lockPath, "utf8")
      ) as Partial<PidLockRecord>;
      if (typeof existing.pid === "number" && existing.pid !== process.pid) {
        if (isProcessAlive(existing.pid)) {
          throw new LockHeldError(existing.pid, lockPath);
        }
        result = {
          recoveredFromCrash: true,
          previousPid: existing.pid,
          ...(existing.shiftId !== undefined
            ? { previousShiftId: existing.shiftId }
            : {}),
        };
      }
    } catch (err) {
      if (err instanceof LockHeldError) {
        throw err;
      }
      result = { recoveredFromCrash: true };
    }
  }

  const record: PidLockRecord = {
    pid: process.pid,
    shiftId,
    startedAt: now.toISOString(),
  };
  const tmpPath = `${lockPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(record, null, 2), "utf8");
  renameSync(tmpPath, lockPath);
  return result;
}

/** Releases the PID lock only if it is still owned by the current process. */
export function releasePidLock(lockPath: string): void {
  if (!existsSync(lockPath)) {
    return;
  }
  try {
    const existing = JSON.parse(
      readFileSync(lockPath, "utf8")
    ) as Partial<PidLockRecord>;
    if (existing.pid === process.pid) {
      rmSync(lockPath, { force: true });
    }
  } catch {
    rmSync(lockPath, { force: true });
  }
}

export interface WatchdogOptions {
  command?: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  maxRestarts?: number;
  restartDelayMs?: number;
  onRestart?: (info: {
    attempt: number;
    exitCode: number | null;
    signal: NodeJS.Signals | null;
  }) => void;
}

/**
 * Tiny supervisor loop that restarts the shift daemon if it exits unexpectedly
 * (non-zero code or crash signal), stopping when the daemon exits 0 or maxRestarts is hit.
 */
export async function runWithWatchdog(
  options: WatchdogOptions
): Promise<{ restarts: number; lastExitCode: number | null; lastSignal: NodeJS.Signals | null }> {
  const command = options.command ?? process.execPath;
  const maxRestarts = options.maxRestarts ?? 20;
  const restartDelayMs = options.restartDelayMs ?? 1_000;
  let restarts = 0;
  let stopping = false;

  const stopHandler = () => {
    stopping = true;
  };
  process.once("SIGINT", stopHandler);
  process.once("SIGTERM", stopHandler);

  try {
    while (!stopping) {
      const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
      if (restarts >= 1) {
        baseEnv.VEGAPUNK_WATCHDOG_RESTART = "1";
        delete baseEnv.VEGAPUNK_CRASH_AT;
        delete baseEnv.VEGAPUNK_CRASH_ISSUE;
      }
      const outcome = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
      }>((resolve) => {
        const child = spawn(command, options.args, {
          cwd: options.cwd,
          env: baseEnv,
          stdio: "inherit",
        });
        child.once("exit", (code, signal) => resolve({ code, signal }));
      });

      if (stopping || outcome.code === 0) {
        return {
          restarts,
          lastExitCode: outcome.code,
          lastSignal: outcome.signal,
        };
      }

      if (restarts >= maxRestarts) {
        return {
          restarts,
          lastExitCode: outcome.code,
          lastSignal: outcome.signal,
        };
      }

      restarts += 1;
      options.onRestart?.({
        attempt: restarts,
        exitCode: outcome.code,
        signal: outcome.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, restartDelayMs));
    }

    return { restarts, lastExitCode: 0, lastSignal: null };
  } finally {
    process.off("SIGINT", stopHandler);
    process.off("SIGTERM", stopHandler);
  }
}
