# Vegapunk — Night Shift Autonomous Remediation Crew

An autonomous team of AI agents (named after Vegapunk's six satellites) that works overnight on a repository's open SonarQube issues. **Tirion** writes the fixes, **Omega** keeps the crew crash-safe and resumable, **SonarQube** gates every change, and **Egghead City** + the **Morning Report** provide a real-time and auditable projection of the ledger.

Built for the [WeMakeDevs Night Shift Hackathon](https://www.wemakedevs.org/hackathons/nightshift).

---

## Architecture & Crew

- **Shaka** (`packages/core`): Chief triage + deterministic merge disposition (`decide()`). LLMs propose fixes; deterministic code disposes.
- **Edison** (`packages/core`): Headless Tirion adapter supervised via Omega's `SubagentSupervisor` + `LocalSandbox({ inheritEnv: false })` so Tirion never receives GitHub tokens.
- **Pythagoras** (`packages/contract`, `packages/gates`): Independent local test verification + SonarQube PR quality gate checks.
- **York** (`packages/core`): Deterministic budget (`maxUsd`, `maxTirionRuns`, `shiftHours`) and kill-switch governor.
- **Atlas** (`packages/core`, `packages/gates`): Post-merge patrol on `main` that opens an idempotent revert PR if `main` turns red.
- **Punk Records** (`packages/ledger`): Append-only JSONL ledger + human-readable `night-shift.log` + atomic `.vegapunk/heartbeat.json`.

```mermaid
flowchart LR
  Sonar["SonarQube Cloud"] -->|"IssueSource / Quality"| Daemon["Shift Daemon (Omega)"]
  Daemon -->|"LocalSandbox (model key only)"| Tirion["Tirion CLI (Edison)"]
  Daemon -->|"No-network Docker tests"| Docker["Test Container (Pythagoras)"]
  Daemon -->|"Pure decide()"| GitHub["Target Fork (ScmPort)"]
  Daemon -->|"Append-only JSONL"| Ledger["Punk Records (ledger.jsonl)"]
  Ledger -->|"Read-only fold"| City["Egghead City UI"]
  Ledger -->|"Deterministic + before/after"| Report["Morning Report + Discord"]
```

### Monorepo Layout

```text
packages/
  contract/   Shared types, Zod schemas, state machine, ports, pure decide()
  ledger/     Append-only JSONL ledger, torn-line recovery, log formatter, heartbeat
  testing/    In-memory port fakes and synthetic scenario builders
  core/       Shift daemon, Omega per-issue workflow, Edison Tirion adapter, York, watchdog
  gates/      Real SonarQube/GitHub/worktree/containerized test adapters & gates
  report/     Deterministic morning report generator
apps/
  city/       Egghead City read-only ledger projection
fixtures/     Synthetic dev ledger (every event marked synthetic:true)
runs/         Shift outputs (ledger.jsonl + night-shift.log)
policy/       policy.json limits and neverAutoMerge rules
```

## Setup & Commands:

Prerequisites: **Node.js >= 22.18**, **pnpm**, **Tirion**, and **Omega**.

```bash
pnpm install
pnpm build
pnpm lint
pnpm test:coverage
```

### Run the Synthetic Showcase Shift

Runs the real Omega workflow engine and ledger writer against in-memory fakes (all events tagged `synthetic: true`):

```bash
pnpm vegapunk shift --fake --clean
```

This writes `runs/fake-s01/ledger.jsonl`, `runs/fake-s01/night-shift.log`, and the Morning Report artifacts (`report.md`, `report.html`, `discord.txt`).

Additional Day-2 operator & watchdog commands:

```bash
# Inspect live target backlog, debt minutes, and main branch health via @vegapunk/gates
pnpm vegapunk status --limit 5

# Run shift --fake under the auto-restart watchdog (Gate G1 crash recovery preserves state across restarts)
VEGAPUNK_CRASH_AT=commit_push:before VEGAPUNK_CRASH_ISSUE=VP-101 pnpm vegapunk watchdog shift --fake --clean

# Regenerate morning report (optionally with Sonar before/after snapshots & Omega satellite voice) or trigger emergency stop
pnpm vegapunk snapshot --out runs/fake-s01/sonar-before.json
pnpm vegapunk scrub --in runs/fake-s01/ledger.jsonl --out runs/fake-s01/ledger.scrubbed.jsonl
pnpm vegapunk report --shift-id fake-s01 --before runs/fake-s01/sonar-before.json --after runs/fake-s01/sonar-after.json
pnpm vegapunk kill-switch --shift-id fake-s01 --reason "Manual stop"
```

### Pull-the-Plug Chaos Test

Run the automated multi-process `SIGKILL` crash-and-resume test across all step boundaries and an external mid-flight kill:

```bash
pnpm vitest run packages/core/src/kill-resume.test.ts
```

## Honest Design Limits

- **Crash granularity is per-superstep**: Finished steps before a crash never re-execute; the single in-flight step at the instant of a `SIGKILL` re-runs once on resume (all steps are idempotent and checked against real SCM state first, and retries are logged as `step_retried_after_crash`).
- **Verification is evidence, not mathematical proof**: Passing local tests and SonarQube gates provides auditable evidence (`GateResult` records), while `VULNERABILITY` and `SECURITY_HOTSPOT` issues always route to `NEEDS_HUMAN`.
- **Deterministic control**: Issue state transitions, `decide()`, and `YorkGovernor` budget/kill-switch stops are pure TypeScript code—no LLM holds merge, push, or PR tools.
- **Test coverage scope**: Pure domain, state-reducer (`apps/city/src/state/**`), and report (`packages/report/src/**`) logic is unit-tested in Node; browser-only PixiJS/WebGL canvas and DOM glue (`apps/city/src/render/**`, `apps/city/src/main.ts`, `apps/city/src/index.ts`) is excluded from headless Node v8/Sonar coverage metrics.

## AI Coding Tools Used

- **Tirion** (primary coding agent for fixes and SonarQube checks)
- **Antigravity** (monorepo setup, core architecture, and test suite implementation)
