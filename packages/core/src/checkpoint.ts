import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from "@future-agi/omega-core";
import { writeTextAtomicSafe } from "@vegapunk/ledger";

export interface SavedIssueCheckpoint {
  workflowRunId: string;
  issueKey: string;
  shiftId: string;
  updatedAt: string;
  checkpoint: AgentWorkflowCheckpoint;
}

function sanitizeKey(issueKey: string): string {
  return issueKey.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function checkpointsDir(stateDir: string): string {
  return join(stateDir, "checkpoints");
}

export function checkpointFilePath(stateDir: string, issueKey: string): string {
  return join(checkpointsDir(stateDir), `${sanitizeKey(issueKey)}.json`);
}

export function checkpointHistoryPath(stateDir: string, issueKey: string): string {
  return join(checkpointsDir(stateDir), `${sanitizeKey(issueKey)}.history.jsonl`);
}

/**
 * Creates an `onEvent` handler for `AgentWorkflowRunner` that atomically persists
 * each superstep checkpoint via temp file + rename.
 */
export function createCheckpointSaver(
  stateDir: string,
  issueKey: string,
  shiftId: string
): (event: AgentWorkflowStreamEvent) => void {
  const dir = checkpointsDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const target = checkpointFilePath(stateDir, issueKey);
  const history = checkpointHistoryPath(stateDir, issueKey);

  return (event: AgentWorkflowStreamEvent) => {
    if (event.kind !== "workflow.checkpointed" || !event.checkpoint) {
      return;
    }
    const payload: SavedIssueCheckpoint = {
      workflowRunId: event.workflowRunId,
      issueKey,
      shiftId,
      updatedAt: new Date().toISOString(),
      checkpoint: event.checkpoint,
    };
    writeTextAtomicSafe(target, JSON.stringify(payload, null, 2));
    appendFileSync(
      history,
      `${JSON.stringify({
        phase: event.checkpoint.phase,
        superstep: event.checkpoint.superstep,
        completedNodeIds: event.checkpoint.completedNodeIds,
        nextNodeIds: event.checkpoint.nextNodeIds,
        updatedAt: payload.updatedAt,
      })}\n`,
      "utf8"
    );
  };
}

/** Loads a saved checkpoint for an issue, or returns null if none exists. */
export function loadCheckpoint(
  stateDir: string,
  issueKey: string
): SavedIssueCheckpoint | null {
  const target = checkpointFilePath(stateDir, issueKey);
  if (!existsSync(target)) {
    return null;
  }
  return JSON.parse(readFileSync(target, "utf8")) as SavedIssueCheckpoint;
}

/** Lists all saved issue checkpoints in `stateDir/checkpoints`. */
export function listCheckpoints(stateDir: string): SavedIssueCheckpoint[] {
  const dir = checkpointsDir(stateDir);
  if (!existsSync(dir)) {
    return [];
  }
  const results: SavedIssueCheckpoint[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) {
      continue;
    }
    try {
      const parsed = JSON.parse(
        readFileSync(join(dir, name), "utf8")
      ) as SavedIssueCheckpoint;
      if (parsed && parsed.issueKey && parsed.checkpoint) {
        results.push(parsed);
      }
    } catch {
      // Ignore corrupt checkpoint files during listing
    }
  }
  return results;
}

/** Removes a saved checkpoint file if it exists. */
export function removeCheckpoint(stateDir: string, issueKey: string): void {
  const target = checkpointFilePath(stateDir, issueKey);
  if (existsSync(target)) {
    rmSync(target, { force: true });
  }
}
