# Day-1 Spike Results (S1 & S2)

## Spike S1 — Tirion Headless (`tirion v0.5.0.983`)
- **Prompt passing**: `tirion -C <worktree> --mode build --access workspace --format result-json --timeout <seconds> --prompt -` reads the task from stdin cleanly.
- **Output format**: `--format result-json` emits a single JSON object containing:
  - `outcome.status`, `exit_code`, `exit_classification`, `session_id`, `final_text`, `stop_reason`
  - `tools` (`calls`, `successes`, `errors`, `denials`)
  - `usage.turn` (`input_tokens`, `output_tokens`, `estimated_usd_micros`)
  - `vortex` (`phase`, `message`, `available_tools`, `analysis`)
- **Vortex in headless mode**: On SonarQube Cloud Free org `srinjoy356`, `vortex.phase` is `"unavailable"` (`"Vortex is not enabled for organization 'srinjoy356'"`). Tirion logs a warning on stderr and completes the turn normally.
- **Decision (per Kill Criterion)**: Pythagoras and `QualityPort` (`sonar_pr_gate` / `issue_resolved` gates) run independent verification regardless of Vortex availability, while still capturing `vortex.analysis` whenever Vortex is enabled.

## Spike S2 — Omega Runtime (`@future-agi/omega-core 1.4.2`)
- Verified `@future-agi/omega-core` exports:
  - Workflows: `defineWorkflow`, `inputStep`, `toolStep`, `agentStep`, `outputStep`, `AgentWorkflowRunner`, `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry`, `tool`
  - CLI Subagent supervision: `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox`, `SubagentSupervisor`, `FileSubagentSessionStore`
  - Durable runs: `DurableRunController`, `DurableRunWorker`, `SqliteDurableRunStore`
- Verified `AgentWorkflowRunner` emits `"workflow.checkpointed"` events synchronously between supersteps and resumes via `runner.resume(workflow, { input }, { checkpoint })`.
- Verified `CommandSubagentRunner` + `LocalSandbox({ inheritEnv: false })` isolates child env so Tirion never receives `GITHUB_TOKEN`.

## Day-2 Real-Target End-to-End Smoke (`Sourjya-Saha/marked` + `Sourjya-Saha_marked`)
- Verified `Sourjya-Saha/marked` (`master`) `npm ci && npm test` completes in ~29s (`425/425` unit tests, UMD, CJS, attw types, eslint).
- Executed real `TirionFixerAdapter.fix()` (real `tirion v0.5.0.983` binary inside `LocalSandbox`) on live SonarCloud issue `AaKIaQi2v2QS2ug_3gv7` (`typescript:S2310` at `src/helpers.ts:361`):
  - Returned `ok: true`, `sessionId: sess_d84104ca29ed26df`, `costUsd: 0.064353` (`126,784` in / `1,923` out tokens), and `npm test` passed `425/425` on the edited scratch worktree.
- Executed real `explainDecisionWithShaka()` via Omega `agentStep` (`tools: []`) against NVIDIA NIM (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`).

## Day-3 Live End-to-End Shift (`Sourjya-Saha/marked` PR #3)
- Executed full real autonomous shift (`pnpm vegapunk shift --shift-id day3-live-09 --issue AaKIaQi2v2QS2ug_3gv7 --max-issues 1 --concurrency 1 --patrol-ticks 1 --llm-report`):
  - **Fixer (Edison / Tirion + NVIDIA NIM `nvidia/nemotron-3.5-lightning-30b-a3b`)**: converted `buildCloserRunIndex` in `src/helpers.ts` from `for` loop with `i = j - 1;` reassignment to a behavior-preserving `while` loop (`costUsd: $0.077614`).
  - **Local Verification (Pythagoras / `--network=none` Docker + ScopeOkGate)**: built `vegapunk-target-runner:latest` from `Sourjya-Saha/marked`; ran full `npm test` (`2676/2676` passing before and after inside `--network=none --read-only --cap-drop=ALL`); `ScopeOkGate` verified `6/40` changed lines scoped strictly to `src/helpers.ts`.
  - **SCM & SonarCloud Gate**: pushed branch `vegapunk/AaKIaQi2v2QS2ug_3gv7`, opened `https://github.com/Sourjya-Saha/marked/pull/3`, polled SonarCloud Automatic Analysis from `NONE` to `OK` (`0` new issues), merged PR #3 cleanly (`commitSha: 4b0151446f28805a9d3521e3d935f8e3ff6b88a5`).
  - **Atlas Patrol & Before/After Sonar Snapshot**: `atlas` patrol verified `main` `ciGreen=true, sonarGateOk=true`; SonarCloud `master` snapshot improved from `105` issues / `557m` debt (`39` code smells) to `104` issues / `552m` debt (`38` code smells, `-5m` burned); Morning Report + scrubbed ledger generated cleanly.
