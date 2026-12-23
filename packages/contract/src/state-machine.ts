import type { AgentName, IssueState } from "./ledger.js";

export const TERMINAL_STATES: ReadonlySet<IssueState> = new Set<IssueState>([
  "NEEDS_HUMAN",
  "REJECTED",
  "ROLLED_BACK",
]);

export const ALLOWED_TRANSITIONS: Readonly<
  Record<IssueState, readonly IssueState[]>
> = {
  QUEUED: ["CLAIMED", "NEEDS_HUMAN", "REJECTED"],
  CLAIMED: ["FIXING", "NEEDS_HUMAN", "REJECTED"],
  FIXING: ["FIXED_LOCAL", "NEEDS_HUMAN", "REJECTED"],
  FIXED_LOCAL: ["VERIFIED", "NEEDS_HUMAN", "REJECTED"],
  VERIFIED: ["PR_OPEN", "NEEDS_HUMAN", "REJECTED"],
  PR_OPEN: ["GATE_PASSED", "NEEDS_HUMAN", "REJECTED"],
  GATE_PASSED: ["MERGED", "NEEDS_HUMAN", "REJECTED"],
  MERGED: ["ROLLED_BACK"],
  NEEDS_HUMAN: [],
  REJECTED: ["CLAIMED"],
  ROLLED_BACK: [],
};

/** Returns true if an issue state is terminal (no further transitions allowed). */
export function isTerminalState(state: IssueState): boolean {
  return TERMINAL_STATES.has(state);
}

/** Checks whether transitioning from `from` to `to` (optionally by `agent`) is valid. */
export function canTransition(
  from: IssueState,
  to: IssueState,
  agent?: AgentName
): boolean {
  if (from === to) {
    return false;
  }
  const allowed = ALLOWED_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    return false;
  }
  if (from === "MERGED" && to === "ROLLED_BACK" && agent !== undefined && agent !== "atlas") {
    return false;
  }
  if (from === "REJECTED" && to === "CLAIMED" && agent !== undefined && agent !== "shaka") {
    return false;
  }
  return true;
}

/** Asserts that transitioning from `from` to `to` is valid, throwing an Error otherwise. */
export function assertTransition(
  from: IssueState,
  to: IssueState,
  agent?: AgentName
): void {
  if (!canTransition(from, to, agent)) {
    const actor = agent ? ` by agent '${agent}'` : "";
    throw new Error(`Illegal issue state transition: ${from} -> ${to}${actor}`);
  }
}
