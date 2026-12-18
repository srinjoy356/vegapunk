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
