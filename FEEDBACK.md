# Tirion & Omega Feedback Log

Running log of friction, bugs, surprises, and wins while building Vegapunk for the Night Shift hackathon.

## 2026-12-17
- **Tirion (`v0.5.0.983`)**:
  - Custom `openai_compatible` provider setup (`https://integrate.api.nvidia.com/v1`) works cleanly in both interactive and headless `--prompt` modes once `service = "openai_compatible"` and `tirion auth set` are configured.
  - Headless flags verified: `tirion -C <dir> --mode build --access workspace --format result-json --timeout <sec> --prompt -`.
  - **Friction**: On a SonarQube Cloud Free organization (`srinjoy356`), `/config vortex` and `tirion vortex status` report `"Vortex is not enabled for organization 'srinjoy356'"`, even though the hosted SonarQube MCP server (`https://api.sonarcloud.io/mcp`) connects with 16 tools. Tirion prints a warning and continues without Vortex in headless mode.
- **Omega (`1.4.2`)**:
  - `@future-agi/omega-core` exports all workflow & subagent primitives (`defineWorkflow`, `AgentWorkflowRunner`, `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox`, `SubagentSupervisor`, `FileSubagentSessionStore`).
  - **Note**: `omega login nvidia` defaults `~/.omega/config.json` to `meta/llama-3.3-70b-instruct` (which returned HTTP 410 on NVIDIA NIM); updating `model` to a live model (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`) fixed it.
  - **Note**: `omega agents run` reads `NVIDIA_API_KEY` from process env rather than `~/.omega/connect.json`.

## 2026-12-18
- **Omega (`1.4.2`)**:
  - `FileSubagentSessionStore` transparently writes AES-256-GCM encrypted records (`omega-encrypted-store v2`), keeping local session metadata protected on disk.
  - `AgentWorkflowRunner.run(workflow, { input })` expects the `input` field on `AgentWorkflowRunInput` (rather than `prompt`) even when delegating to an `agentStep`.
- **Tirion (`v0.5.0.983`)**:
  - Verified real `TirionFixerAdapter.fix()` inside Omega `LocalSandbox({ inheritEnv: false })` cleanly resolves live `Sourjya-Saha_marked` SonarQube issue `typescript:S2310` while keeping SCM/Sonar tokens isolated.

## 2026-12-19
- **NVIDIA NIM & Tirion**:
  - `nvidia/nemotron-3-ultra-550b-a55b` started returning HTTP `400 DEGRADED function cannot be invoked`; `nvidia/nemotron-3.5-super-vl-120b-a12b` sent `pages: "none"` on `read_slice` calls for `.ts` files, triggering repeated schema validation failures. Switching Tirion's Build role (`--build-base-model`) to `nvidia/nemotron-3.5-lightning-30b-a3b` resolved both issues cleanly.
  - Running headless Tirion in a detached `git worktree` caused Tirion's git-root detection to resolve `.vegapunk/target-repo` when the prompt used a relative file path, and asking Tirion to run tests in a bare worktree (where `node_modules` lives only inside Docker) triggered Tirion's failed-verification recovery loop (`status=incomplete`). Passing the explicit worktree path in the prompt and delegating test execution to the Docker verifier fixed both.
- **SonarCloud & GitHub Integration**:
  - Real SonarCloud PR analysis returns `projectStatus.status: "NONE"` (not `404`/`PENDING`) until Automatic Analysis completes (~25-35s), and `/api/issues/search?pullRequest=<n>&resolved=true` returns `[]` for baseline `master` issues until the PR merges to `master` (`Sourjya-Saha/marked` PR #2/#3). Polling through `"NONE"` and treating `status === "OK"` + `0` new issues on scoped edits as PR-verified resolved both.
  - Closing an unmerged trial PR left `findPullRequest` returning `"closed"` PR #2; skipping `"closed"` PRs in `openPullRequest`, `vp_commit_push`, and `vp_open_pr` allows clean re-runs on the same issue.

## 2026-12-20
- **Omega (`@future-agi/omega-core` `1.4.2`)**:
  - Runtime inspection showed `effectiveAgentTools`, `ToolRegistry({ toolErrors: "raise" })`, `FileOmegaNegativeLearningStore`, and `negativeLearningKey` exist and operate cleanly at runtime, whereas `inspectAgentContract` is type-only (`undefined` at runtime). Wrapping each satellite inside `VegapunkSatelliteRuntime` enforces per-agent tool boundaries dynamically instead of startup type checks alone.
- **Tirion (`v0.5.0.983`)**:
  - Real headless Tirion (`sess_4c8f941bd73d2a62`) extracted `apps/city/src/ui/cityViewHelpers.ts` across two `--resume` turns (`PR #19`); post-run review caught one regex-character-class escape mismatch repaired before merge.
- **SonarQube & Vitest Coverage**:
  - `vitest.config.ts` originally included `apps/*/src/**/*.ts`, omitting `.tsx` component tests from `coverage/lcov.info` until updated to `apps/*/src/**/*.{ts,tsx}`.
  - Real `pnpm vegapunk status` testing against `srinjoy356/darkreader` (`186` open issues, `82` of Rule `typescript:S9383`) revealed that fetching only `limit * 3` raw Sonar issues caused blocked `S9383` rules to consume page 1; widening issue-source fetch to `Math.min(500, Math.max(limit * 10, 200))` surfaced all `79` clean non-regex non-S9383 `src/` issues.
  - Testing `pnpm vegapunk shift --fake --step-delay-ms 1200` uncovered that `createShowcaseFakePorts()` mocked `clock.sleep` as an instant no-op and bound `this` inside `clock.now()`; binding `() => baseClock.now()` with real `setTimeout` restored interactive `kill -9` pull-the-plug timing.
