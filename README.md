# Vegapunk — Night Shift Autonomous Remediation Crew

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/srinjoy356/vegapunk)

An autonomous crew of six AI agents (named after Vegapunk's satellites) that works overnight on a real open-source repository's open SonarQube issues. **Tirion** writes the fixes, **Omega** keeps every issue workflow crash-safe and resumable, **SonarQube Cloud** and a **no-network Docker verifier** deterministically gate every change, and **Egghead City** + the **Morning Report** provide a real-time and replayable **read-only projection of the ledger**.

Built for the [WeMakeDevs Night Shift Hackathon](https://www.wemakedevs.org/hackathons/nightshift) (Dec 17–23, 2026).

---

## Live Links & Dashboards

| Resource | URL | Notes |
| --- | --- | --- |
| **Vegapunk Repository** | https://github.com/srinjoy356/vegapunk | Main monorepo (`main` protected by CI + Sonar gate, **frozen Dec 22 evening**) |
| **Vegapunk SonarQube Cloud** | https://sonarcloud.io/project/overview?id=srinjoy356_vegapunk | Quality gate for Vegapunk itself (`Quality Gate: Passed`, 0 open issues) |
| **Active Target Fork (`darkreader`)** | https://github.com/srinjoy356/darkreader | Fork of `darkreader/darkreader` (`main` branch, `230` `.ts/.tsx` files in `src/`, `2.8s` offline unit tests + `eslint`) |
| **Active Target SonarQube Cloud** | https://sonarcloud.io/project/overview?id=srinjoy356_darkreader | `186` open issues (`685m` debt) -> `79` non-regex non-S9383 `src/` issues queued after triage filter |
| **Original Showcase Target (`marked`)** | https://github.com/Sourjya-Saha/marked | Historical fork of `markedjs/marked` (`master`); `day3-live-09` fixed `typescript:S2310` via [PR #3](https://github.com/Sourjya-Saha/marked/pull/3) |

> **Zero-spam rule:** PRs are **only** opened against our controlled forks (`srinjoy356/darkreader` or `Sourjya-Saha/marked`), never against upstream repositories.

---

## Architecture & Crew

Design principle: **LLMs propose, code disposes.** LLM agents never hold GitHub merge or push tools.

```mermaid
flowchart LR
  Sonar["SonarQube Cloud"] -->|"IssueSource / Quality"| Daemon["Shift Daemon (Omega)"]
  Daemon -->|"LocalSandbox (model key only)"| Tirion["Tirion CLI (Edison)"]
  Daemon -->|"No-network Docker tests"| Docker["Test Container (Pythagoras)"]
  Daemon -->|"Pure decide()"| GitHub["Target Fork (ScmPort)"]
  Daemon -->|"Append-only JSONL"| Ledger["Punk Records (ledger.jsonl)"]
  Ledger -->|"Read-only fold / SSE"| City["Egghead City UI (apps/city)"]
  Ledger -->|"Deterministic + before/after"| Report["Morning Report + Discord"]
```

### The Crew

Every satellite runs under its own explicit runtime `AgentSpec` tool allowlist enforced by **`VegapunkSatelliteRuntime`** (`packages/core/src/crew-specs.ts`) via `@future-agi/omega-core`'s `effectiveAgentTools` + `ToolRegistry({ toolErrors: "raise" })`, emits real **`agent_handoff`** ledger events between crew members, and charges all optional LLM calls to **`YorkGovernor`**.

| Satellite | Module(s) | Tool Allowlist (`AgentSpec`) | Deterministic vs LLM Breakdown |
| --- | --- | --- | --- |
- **Shaka** | `packages/core/src/shaka.ts`, `memory.ts`, `packages/contract/src/decide.ts` | `vp_claim`, `vp_explain_decision` (reads Sonar/Omega memory; **cannot edit, run tests, or merge**) | **Deterministic:** `skipTestPaths`, source code `allowedFileExtensions` (`.ts`/`.tsx`/`.js` — skips stylesheets/docs), neutral cold-start + ledger-measured per-rule ROI (`rule-metrics.json`), decaying `FileOmegaNegativeLearningStore` (`>= 2` rejections / `7d`), final `decide()`. **Optional LLM:** rationale text only (`explainDecisionWithShakaDetailed`, `tools: []`) |
| **Edison** | `packages/core/src/tirion-fixer.ts`, `crew-specs.ts` | `vp_prepare_wt`, `vp_fix` | **Headless Tirion LLM (`nvidia/nemotron-3.5-lightning-30b-a3b`)** inside isolated git worktrees via Omega `SubagentSupervisor` + `LocalSandbox` (`inheritEnv: false`) |
| **Pythagoras** | `packages/gates/src/test-runner.ts`, `gates.ts`, `pr-gates.ts`, `core/src/issue-workflow.ts` | `vp_local_checks`, `vp_sonar_gate`, `vp_synthesize_feedback` | **Deterministic gates:** baseline & post-edit `--network=none` Docker test suite, `scope_ok`, SonarCloud PR gate polling. **Optional LLM:** concise retry feedback summary (`synthesizePythagorasFeedbackWithOmega`) fed back to Edison |
| **Lilith** | `packages/core/src/lilith.ts` | `vp_adversarial_check` | **Runs inside `vp_local_checks` before PR push:** deterministic diff scan for skipped tests, `@ts-ignore`/`eslint-disable`, `eval`, leaked secrets (`fail` -> feeds Edison retry); subjective Omega LLM audit returns `inconclusive` (`NEEDS_HUMAN` PR) on flagged risks instead of hard-rejecting green PRs |
| **York** | `packages/core/src/york.ts` | `vp_decide`, `vp_record` | **Pure deterministic code:** tracks **all** LLM spend (Edison + Shaka/Pythagoras/Lilith), per-rule metrics, pacing caps (`maxUsd`, `maxTirionRuns`, `shiftHours`), and emergency kill-switch |
| **Atlas** | `packages/core/src/daemon.ts`, `packages/gates/src/github.ts` | `vp_commit_push`, `vp_open_pr`, `vp_merge_or_queue`, `vp_patrol_main` | **Pure deterministic code:** pushes only after local gates clear, opens/merges PRs, closes rejected PRs + deletes stale branches, and reverts post-merge if `main`/`master` turns red |
| **Punk Records & Report** | `packages/ledger/src/index.ts`, `packages/report/src/generator.ts` | Ledger & report pipeline | **Pure deterministic storage + guarded flavor:** `isCompliantSatelliteNote` rejects numerals/`$`/`%`/quantifiers/`once..no`/outcome contradictions (falls back deterministically), `verifyReportHonesty` matches ledger numbers, and SHA-256 `reportHashes` (`markdownSha256`, `htmlSha256`, `discordSha256`) are saved in `report_written` |

### Monorepo Layout

```text
packages/
  contract/     Types, Zod schemas, 11-state issue machine, port interfaces, pure decide()
  ledger/       Append-only JSONL writer, torn-line recovery, secret scrubber, log formatter, heartbeat
  testing/      In-memory port fakes and synthetic scenario builders
  core/         Shift daemon, 11-step Omega workflow, Edison/Lilith/Shaka/York, watchdog, crash hooks
  gates/        Real SonarQube, GitHub SCM, git worktree, Docker TestRunner adapters, reconciliation, chaos harness
  report/       Deterministic Morning Report generator (report.md, report.html, discord.txt)
apps/
  city/         Egghead City React + Canvas2D + PixiJS read-only ledger projection & SSE dev/preview server
docker/
  test-runner/  Hardened no-network Node 22 Docker test runner image for target repositories
fixtures/       Synthetic dev ledger (every event tagged synthetic:true)
policy/         policy.json limits (maxFixAttempts, maxChangedLines, budget, patrol, neverAutoMerge)
runs/           Real & test shift outputs (ledger.jsonl, night-shift.log, reports)
docs/           Contract spec, Day 1–3 gates docs, spikes, target handoff, project status report
scripts/        vegapunk.ts CLI + container build/run helpers
```

---

## Complete Setup Guide (for Srinjoy & Aritra)

### 1. Prerequisites

- **Node.js >= 22.18.0** (CI runs Node 22; on Windows, Node 22.11+ runs with engine warning)
- **pnpm 12.18.0** (if your local global `pnpm` differs, e.g. `10.4.1`, either run `npx -y pnpm@12.18.0 ...` or set `$env:npm_config_manage_package_manager_versions = "false"` in PowerShell)
- **Git** (with worktree support)
- **Docker Desktop** (or Docker Engine on Linux/WSL2) for Pythagoras's `--network=none` test container
- **Tirion CLI (`v0.5.0.983`)** for live Edison fixes
- **WSL2 Ubuntu (recommended on Windows)** for running POSIX `SIGKILL` tests and Linux-native Tirion shell subcommands cleanly

### 2. Clone, Install, Build & Verify

```bash
git clone https://github.com/srinjoy356/vegapunk.git
cd vegapunk
pnpm install --frozen-lockfile
pnpm build
pnpm lint
pnpm test:coverage
```

> **PowerShell tip if your global `pnpm` version is not `12.18.0`:**
> ```powershell
> $env:npm_config_manage_package_manager_versions = "false"
> pnpm install --frozen-lockfile
> pnpm build
> pnpm lint
> ```

### 3. Configure `.env` (Never Commit Secrets)

Copy `.env.example` to `.env` (`.env` is gitignored) and populate your credentials:

```bash
cp .env.example .env
```

Required environment variables in `.env`:

| Variable | Owner / Purpose | Example / Notes |
| --- | --- | --- |
| `NVIDIA_API_KEY` | Srinjoy (`core` / Omega / Tirion) | NVIDIA NIM API key (`https://build.nvidia.com`) |
| `OMEGA_MODEL` | Srinjoy (`core`) | `nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` |
| `TIRION_PROVIDER_PROFILE` | Srinjoy (`core`) | `openai_compatible` (or `nvidia` profile matching `tirion auth status`) |
| `TIRION_MODEL` | Srinjoy (`core`) | `nvidia/nemotron-3.5-lightning-30b-a3b` |
| `TIRION_BIN` | Optional | Explicit path to `tirion` executable if not on `PATH` |
| `SONAR_TOKEN` | Aritra (`gates` + CI) | SonarQube Cloud Bearer token (masked in all logs) |
| `SONAR_ORGANIZATION` | CI (`srinjoy356`) | Vegapunk CI org (kept isolated from target queries) |
| `SONAR_PROJECT_KEY` | CI (`srinjoy356_vegapunk`) | Vegapunk SonarQube Cloud project key |
| `TARGET_REPO_URL` | Sourjya / Aritra | `https://github.com/srinjoy356/darkreader` |
| `TARGET_DEFAULT_BRANCH` | Sourjya / Aritra | `main` |
| `TARGET_SONAR_KEY` | Sourjya / Aritra | `srinjoy356_darkreader` |
| `TARGET_SONAR_ORGANIZATION` | Optional | Leave unset if SonarCloud auto-resolves by `TARGET_SONAR_KEY` |
| `TARGET_TEST_CMD` | Sourjya / Aritra | `npm test && npm run lint` |
| `TARGET_GITHUB_TOKEN` | Sourjya / Aritra | Fork-scoped GitHub fine-grained PAT (`Contents` + `Pull requests` on `srinjoy356/darkreader` **only**) |
| `SONAR_GATE_POLL_INTERVAL_MS` | Optional (`gates`) | Default `5000` (5s) |
| `SONAR_GATE_TIMEOUT_MS` | Optional (`gates`) | Default `180000` (3 min, 3x Spike S3 baseline) |

### 4. Tirion CLI Setup & Sanity Check

Install Tirion (`v0.5.0.983`):

- **Windows (PowerShell):**
  ```powershell
  $installer = (iwr -UseBasicParsing -ErrorAction Stop 'https://raw.githubusercontent.com/tirioncode/tirion/main/install.ps1').Content
  & ([scriptblock]::Create([string] $installer))
  ```
- **Linux / macOS / WSL:** Follow the Night Shift Hackathon Tirion CLI installer (`~/.local/bin/tirion`).

Configure NVIDIA NIM under `openai_compatible` (`https://integrate.api.nvidia.com/v1`) and verify headless execution:

```powershell
tirion auth login --setup
tirion auth status
tirion --build-provider-profile openai_compatible --build-base-model nvidia/nemotron-3.5-lightning-30b-a3b --mode ask --format result-json --prompt "Reply with OK"
```

---

## Docker No-Network Test Runner Setup

Pythagoras runs target repository tests inside `vegapunk-target-runner:latest` using [`docker/test-runner/Dockerfile`](docker/test-runner/Dockerfile), pre-installing target dependencies (`npm ci`) at build time and enforcing strict runtime isolation (`--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --memory=2g --pids-limit=256 --cpus=2`, worktree mounted `:ro`).

### Clone Target Repo Locally (for Image Build & Worktrees)

# Clone target repo locally for Docker runner build & git worktrees
if [ ! -d .vegapunk/target-repo ]; then
  git clone --branch main https://github.com/srinjoy356/darkreader .vegapunk/target-repo
fi

### Build & Verify Isolation (PowerShell — Windows)

```powershell
.\scripts\test-container.ps1 -TargetRepoDir .vegapunk\target-repo -VerifyIsolation
```

- Pass `-BuildOnly` to rebuild `vegapunk-target-runner:latest` without executing tests immediately.
- Pass `-WorktreeDir <path>` to test a specific git worktree against the container image.

### Build & Run (Bash — Linux / macOS / WSL)

```bash
./scripts/test-container.sh .vegapunk/target-repo
```

### Equivalent Raw Docker Commands

```bash
# 1. Build image WITH network access (caches target npm ci dependencies in /opt/target-deps)
docker build -f docker/test-runner/Dockerfile -t vegapunk-target-runner:latest .vegapunk/target-repo

# 2. Verify outbound network is blocked
docker run --rm --network=none --read-only --tmpfs=/tmp:rw,exec,nosuid,nodev,size=512m \
  --cap-drop=ALL --security-opt=no-new-privileges:true --entrypoint node \
  vegapunk-target-runner:latest -e "fetch('https://example.com').then(() => process.exit(1)).catch(() => process.exit(0))"

# 3. Run full test suite against a read-only worktree
docker run --rm --network=none --read-only --tmpfs=/tmp:rw,exec,nosuid,nodev,size=512m \
  --cap-drop=ALL --security-opt=no-new-privileges:true --memory=2g --pids-limit=256 --cpus=2 \
  -v "$(pwd)/.vegapunk/target-repo:/workspace:ro" \
  -e VEGAPUNK_TEST_CMD="npm test && npm run lint" \
  vegapunk-target-runner:latest
```

---

## Egghead City UI Guide (`apps/city`)

Egghead City is a **read-only projection of the ledger**. Nothing animates unless a real ledger event caused it, and `BLACKOUT` is derived directly from stale `.vegapunk/<shiftId>/heartbeat.json` (> 15s stale).

### Starting the City UI

```bash
pnpm --filter @vegapunk/city dev
```

Open **http://localhost:5173**. To preview the built static bundle with the built-in SSE middleware:

```bash
pnpm --filter @vegapunk/city build
pnpm --filter @vegapunk/city preview
```

### UI Features & Endpoints

- **Live SSE Mode (`LIVE` / `AWAITING SHIFT`)**: Connects to `/api/stream?shift=<id>` with `Last-Event-ID` resume and polls `/api/shifts` every 2s so new shifts appear automatically without refreshing the page.
- **All Shifts Selector (`btn_all_shifts.png`)**: Switch between committed/local runs under `runs/*` (`real-check-01`..`04`, live runs, or `fixtures/dev-ledger.jsonl` marked with `SIMULATED LEDGER DATA`).
- **Interactive Office Map**:
  - 6 satellite stations + `SONARQUBE HARBOR` + `MAINLAND GATE` + `PUNK RECORDS`, pathfinding across corridors and rooms without jumping walls.
  - Night Mode lighting overlay, glowing monitors & desk lamps, centered issue badges, and click-to-inspect **Provenance** + **Evidence** drawer.
- **4-Tab Telemetry Workspace**:
  1. **Issues**: Live status progression (`QUEUED` -> `CLAIMED` -> `FIXING` -> `FIXED_LOCAL` -> `VERIFIED` -> `PR_OPEN` -> `GATE_PASSED` -> `MERGED` / `NEEDS_HUMAN` / `REJECTED` / `ROLLED_BACK`).
  2. **Gates**: Real `GateResult` badges (`tests_green`, `scope_ok`, `sonar_pr_gate`, `issue_resolved`, `adversarial_check`) with captured `failureOutput`.
  3. **Ledger**: Full searchable `night-shift.log` / `LedgerEvent` feed.
  4. **Morning Newspaper (Report)**: Headline counts, York cost & debt burned, SonarQube Before/After table, honest **What Went Wrong** incident log, **6-card Satellite Sign-Off** (populated from `report.md`), **Copy Discord** (`COPIED`), and **Export `.md` / `.html`**.
- **Ledger Replay Dock (`REPLAY`)**: Scrub through any run at `1x`, `5x`, or `20x`, load any local `.jsonl` file, and exit cleanly via the `X` close-replay button.
- **Shift-Synced Audio Card (`EGGHEAD HQ`)**: Plays `back-in-black.mp3` automatically **only while a shift is actively running** (`Back in Black — AC/DC`), featuring pixel transport/mute buttons and live Web Audio `AnalyserNode` frequency bars synced with the `EGGHEAD HQ` status header.

### HTTP / SSE API Endpoints (`apps/city/vite.config.ts`)

| Endpoint | Description |
| --- | --- |
| `GET /api/shifts` | Lists available shifts under `runs/` sorted by modification time (`activeShiftId`, `eventCount`, `hasHeartbeat`, `hasReport`, `hasSonarEvidence`) |
| `GET /api/shift?shift=<id>` | Returns full event array, current heartbeat, `serverNowMs`, Sonar before/after snapshots, and `Satellite Sign-Off` notes from `report.md` |
| `GET /api/stream?shift=<id>` | Server-Sent Events tailing `ledger.jsonl` and `heartbeat.json` (supports `Last-Event-ID` & `?lastSeq=`) |
| `GET /dev-ledger.jsonl` | Serves synthetic `fixtures/dev-ledger.jsonl` fixture |

---

## 10-Minute Judge Reproduction Guide (Codespaces / Zero-Secret + BYOK)

Click **[Open in GitHub Codespaces](https://codespaces.new/srinjoy356/vegapunk)** (`.devcontainer/devcontainer.json` provisions Node 22, pnpm, Docker-in-Docker, and forwarded ports `5173`/`4173` with zero secrets) or run from a clean Linux/macOS clone:

### Path A: Official Real Pull-the-Plug Test (Rule 7 — Real GitHub, SonarCloud, Docker & Tirion)

> **Important:** Run directly with `pnpm vegapunk shift` (not `watchdog`, which restarts too quickly for Egghead City's 15s `BLACKOUT` state to show, and not `--fake`, which is supplementary zero-secret footage only). **Real mode explicitly refuses `--step-delay-ms`.**

```bash
# Terminal 1: Start Egghead City UI at http://localhost:5173
pnpm --filter @vegapunk/city dev

# Terminal 2: Start a real shift (prints live Daemon PID on stderr; zero artificial delays)
pnpm vegapunk shift --shift-id plug-live-01 --max-issues 1 --concurrency 1 --patrol-ticks 1 --llm-report

# Terminal 3: Wait until Egghead City shows PR_OPEN (or Sonar gate polling), then kill the daemon abruptly so restart proves branch/PR deduplication
kill -9 <DAEMON_PID>
# Keep Egghead City visible ~15s -> .vegapunk/plug-live-01/heartbeat.json expires -> BLACKOUT

# Terminal 2: Restart the exact same shift command -> restores checkpoints without duplicating the branch/PR
pnpm vegapunk shift --shift-id plug-live-01 --max-issues 1 --concurrency 1 --patrol-ticks 1 --llm-report
# Show in Ledger: crash_detected -> shift_resumed -> step_retried_after_crash, then show GitHub (1 branch, 1 PR)
```

### Path B: Zero-Secret Supplementary Judge Verification (`--fake` in Codespaces or Local)

For judges running without API keys or GitHub/Sonar tokens (using **[Open in GitHub Codespaces](https://codespaces.new/srinjoy356/vegapunk)**):

```bash
pnpm install --frozen-lockfile && pnpm build
pnpm vegapunk doctor                       # Verifies judgeFakeModeReady vs BYOK readiness without printing secrets
pnpm --filter @vegapunk/city dev           # Start Egghead City at http://localhost:5173
```

```bash
# Terminal 2: --fake allows --step-delay-ms purely for interactive synthetic walkthroughs
pnpm vegapunk shift --fake --clean --step-delay-ms 2500 --shift-id judge-plug

# Terminal 3: kill -9 <DAEMON_PID> mid-issue, watch BLACKOUT (~15s), then resume without --clean:
pnpm vegapunk shift --fake --shift-id judge-plug
```

Also verify the automated multi-boundary `SIGKILL` chaos matrix:

```bash
pnpm vitest run packages/core/src/kill-resume.test.ts
```

> **Explicit Real vs Synthetic Boundary (`--fake` mode):**
> - **Real:** Omega `AgentWorkflowRunner` state machine, `.vegapunk/<shiftId>/checkpoints/*.json`, `pid-lock.ts` stale-PID detection, `heartbeat.json` blackout detection, `ledger.jsonl` atomic append/recovery, `YorkGovernor` budgets & `rule-metrics.json`, `VegapunkSatelliteRuntime` allowlists, `FileOmegaNegativeLearningStore`, `generateMorningReport` + `verifyReportHonesty` + SHA-256 `reportHashes`, and Egghead City UI rendering.
> - **Synthetic (`synthetic: true` in every event):** `createShowcaseFakePorts()` substitutes in-memory GitHub/Sonar/Docker/Tirion ports for `VP-101`..`VP-108` so no external tokens are needed (supplementary only; `--step-delay-ms` is strictly prohibited in real mode).

### Path C: Live BYOK Setup (Real Target Fork with Your Own Keys)

1. `cp .env.example .env` and fill `NVIDIA_API_KEY`, `SONAR_TOKEN`, and a fork-scoped `TARGET_GITHUB_TOKEN` (pointed at your own fork of `darkreader` or `marked` imported on SonarCloud).
2. Run `pnpm vegapunk doctor` (`fullLiveModeReady: true`) and `pnpm vegapunk status --limit 20`.
3. Build `vegapunk-target-runner:latest` against `.vegapunk/target-repo` (`./scripts/test-container.sh .vegapunk/target-repo`).
4. Run Path A above (`--no-auto-merge` first if dry-testing PR gating, or full auto-merge).

### Slack Morning Report Notifications (Optional)

At shift completion, Vegapunk generates `report.md`, `report.html`, and `discord.txt`, verifies numbers against the ledger, and optionally posts a Block Kit summary via Slack Web API `chat.postMessage`:

1. **Slack App & Channel Setup:** Create a Slack app, add the **`chat:write`** Bot Token Scope under *OAuth & Permissions*, install the app to your workspace, and invite the bot to the destination channel (`/invite @<bot-name>`).
2. **Environment Variables (`.env`):**
   ```env
   SLACK_ENABLED=true
   SLACK_BOT_TOKEN=xoxb-your-bot-token
   SLACK_CHANNEL_ID=C0123456789
   ```
   Set `SLACK_ENABLED=false` (or omit it) to generate local reports without calling Slack.
3. **Reliability, Deduplication & Failure Isolation:**
   - **Never blocks core shifts:** Auth, channel, rate-limit (`429` `Retry-After`), and network failures are retried cleanly up to `SLACK_MAX_RETRIES` (default `2`) for transient errors (`429`, `5xx`, network/timeouts) and logged with tokens redacted; local `report.md`, `report.html`, `discord.txt`, and `report_written` / `shift_ended` ledger records remain intact.
   - **Duplicate prevention:** Confirmed Slack deliveries persist `slack-delivery.json` inside the shift directory so resumed shifts or retried `pnpm vegapunk report` runs skip duplicate posts (`--force-slack` overrides).
   - **Safe test default:** `--fake` runs skip live Slack unless `--slack` is explicitly passed; pass `--no-slack` to suppress Slack on any shift/report command.
4. **Verify:**
   ```bash
   pnpm vitest run packages/report/src/slack.test.ts scripts/vegapunk.test.ts
   pnpm vegapunk report --shift-id <shiftId> --slack
   ```

---

## Running Vegapunk & Working on Real Issues

### 1. Synthetic Showcase Shift (Zero API Keys Required)

```bash
pnpm vegapunk shift --fake --clean
```

Runs all 8 synthetic scenarios (`VP-101`..`VP-108`) through the real Omega workflow engine (`runs/fake-s01/`), tagging every event `synthetic: true`.

### 2. Inspect Live SonarCloud Backlog & Target Main Health

```bash
pnpm vegapunk status --limit 20
```

Fetches up to `200` open issues from `srinjoy356_darkreader`, applies `skipTestPaths` + blocked/Omega-memory rule filters + ledger ROI ranking, and checks live CI + SonarQube gate health on `srinjoy356/darkreader` (`main`).

### 3. Run a Single Real Issue (Safe `--no-auto-merge` First, Then Auto-Merge)

```bash
# Safe dry-merge run (creates branch/PR, runs Docker + SonarCloud + Lilith, labels PR "needs-human" instead of merging)
pnpm vegapunk shift \
  --shift-id live-test-01 \
  --max-issues 1 \
  --concurrency 1 \
  --patrol-ticks 1 \
  --no-auto-merge \
  --llm-report

# Full autonomous run (squash-merges if all gates pass, runs Atlas patrol, updates Sonar before/after delta)
pnpm vegapunk shift \
  --shift-id live-test-02 \
  --max-issues 1 \
  --concurrency 1 \
  --patrol-ticks 1 \
  --llm-report
```

> **Note:** Omit `--issue <key>` to let **Shaka** (`selectBatch`) rank and process up to `--max-issues` automatically from SonarCloud's open backlog (`--concurrency 2` by default in `policy/policy.json`).

### 4. Full Overnight Unattended Shift Under Watchdog

```bash
pnpm vegapunk watchdog shift --shift-id night-20261221 --max-issues 40 --concurrency 2 --llm-report
```

Watchdog (`runWithWatchdog`) automatically restarts the daemon if it crashes, re-runs `reconcileBootState` + `sweepStaleSessions()`, resumes from `.vegapunk/<shiftId>/checkpoints/<issueKey>.json`, and logs `crash_detected` + `shift_resumed` without duplicating PRs.

### 5. Utility & Emergency Commands

```bash
# Capture SonarQube project snapshot (debtMinutes, bugs, vulnerabilities, codeSmells, totalIssues)
pnpm vegapunk snapshot --out runs/my-shift/sonar-before.json

# Scrub local paths, emails, and token-like strings for public replay deployment
pnpm vegapunk scrub --in runs/my-shift/ledger.jsonl --out runs/my-shift/ledger.scrubbed.jsonl

# Regenerate Morning Report outputs (report.html, report.md, discord.txt, comic.svg, digest.html, digest.txt, voice-script.json)
pnpm vegapunk report --shift-id my-shift --before runs/my-shift/sonar-before.json --after runs/my-shift/sonar-after.json --llm --no-digest-send

# Generate & send (or preview with --no-digest-send) only the email digest for an existing shift
pnpm vegapunk digest --shift-id my-shift --no-digest-send

# Export scrubbed static multi-run bundle for Egghead City (apps/city/public/shifts/index.json)
pnpm vegapunk replay-bundle --clean

# Emergency stop via YorkGovernor kill-switch
pnpm vegapunk kill-switch --shift-id my-shift --reason "Manual operator stop"
```

### 6. Pull-the-Plug Chaos Tests

```bash
# Automated multi-boundary SIGKILL matrix + mid-flight SIGKILL test (run on Linux/WSL for native SIGKILL signal assertions)
pnpm vitest run packages/core/src/kill-resume.test.ts

# Watchdog crash-at-boundary simulation on fake shift
VEGAPUNK_CRASH_AT=commit_push:before VEGAPUNK_CRASH_ISSUE=VP-101 pnpm vegapunk watchdog shift --fake --clean

# Live manual pull-the-plug test (real shift, no watchdog):
# Kill daemon PID mid-run during FIXING or PR_OPEN, observe BLACKOUT in Egghead City after ~15s,
# then re-run the exact same `pnpm vegapunk shift ...` command to resume cleanly without duplicate PRs.
```

---

## Real Target Test Results & Root-Cause Analysis (`real-check-01` .. `real-check-04`)

Before the `real-check` UI/retry runs below, **`day3-live-09`** verified the full end-to-end pipeline cleanly by fixing `AaKIaQi2v2QS2ug_3gv7` (`src/helpers.ts`, `typescript:S2310`) via PR #3 on `Sourjya-Saha/marked`, reducing target open issues from `105` -> `104` and debt from `557m` -> `552m`.

All four subsequent validation shifts (`runs/real-check-01` .. `runs/real-check-04`) ran against live `Sourjya-Saha_marked` (`master`, `2676` passing baseline tests) to stress-test harder issues and the new **Pythagoras -> Edison feedback retry loop**. Here are the exact recorded outcomes, failure causes, and solutions for Srinjoy & Aritra:

### Summary Table

| Shift ID | Issue Key | Rule / Target File | Retries | Cost USD | Duration | Outcome | Failing Gate(s) & Summary |
| --- | --- | --- | :---: | ---: | --- | --- | --- |
| [`real-check-01`](runs/real-check-01/report.md) | `AaKIaQifv2QS2ug_3gv5` | `typescript:S9383` (`src/Instance.ts`) | 0 (pre-loop) | `$0.1807` | `4m 18s` | `REJECTED` | `tests_green`: `Tests failed (1 failed after edit vs 0 before)` (`scope_ok` passed `2/40` lines) |
| [`real-check-02`](runs/real-check-02/report.md) | `AaKIaQj8v2QS2ug_3gwS` | `typescript:S6323` (`src/rules.ts`) | 0 (pre-loop) | `$0.2585` | `3m 54s` | `REJECTED` | `tests_green`: `Tests failed (1 failed after edit vs 0 before)` (`scope_ok` passed `2/40` lines) |
| [`real-check-03`](runs/real-check-03/report.md) | `AaKIaQi2v2QS2ug_3gv6` | `typescript:S2310` (`src/helpers.ts`) | 0 (pre-loop) | `$0.1463` | `6m 35s` | `REJECTED` | `tests_green`: `Tests failed (18 failed after edit vs 0 before)` (`scope_ok` passed `2/40` lines) |
| [`real-check-04`](runs/real-check-04/report.md) | `AaKIaQj8v2QS2ug_3gwS` | `typescript:S6323` (`src/rules.ts`) | 3 attempts | `$0.7324` | `40m 15s` | `REJECTED` | Attempt 1: 15m timeout (`fixer_completed`); Attempt 2: `tests_green` (`Unterminated...`) + `scope_ok` (`fix_tail.py`); Attempt 3: 15m timeout (`fixer_completed`) |

### Detailed Failure Breakdown & Solutions for Srinjoy & Aritra

#### 1. `real-check-01` — `typescript:S9383` in `src/Instance.ts`
- **What happened:** Edison wrapped `this.walkTokensWithExtensions(...)` with `void this.walkTokensWithExtensions(...)` on line 406.
- **Why it failed:** `marked`'s `npm test` script runs ESLint (`test:lint`), which forbids `void` expressions (`no-void`), causing `1` failure after edit vs `0` before. Because `real-check-01` predated the retry loop, Edison had no chance to read the ESLint failure and switch to a non-`void` fix (e.g., `for (const _promise of ...)` or explicitly returning/ignoring without `void`).
- **Solution:** Already partially mitigated by the new Pythagoras -> Edison retry loop (`maxFixAttempts: 3`), which now passes `npm test` `stderrTail` / ESLint output back to Edison. Also note in `buildTirionPrompt()` (`packages/core/src/tirion-fixer.ts`) to avoid `void` expressions when the target repo enforces strict ESLint.

#### 2. `real-check-02` — `typescript:S6323` in `src/rules.ts`
- **What happened:** `src/rules.ts:648` contains `.replace('emailHead', withEmails ? /[A-Za-z0-9.+-]+(?=@)|/ : '')`. Edison attempted to delete the trailing empty alternation `|/` and produced `.replace('emailHead', withEmails ? /[A-Za-z0-9.+-]+(?=@) : '')`, deleting the closing `/` of the regex literal.
- **Why it failed:** An unclosed regex literal (`SyntaxError` / esbuild error) broke `npm test` (`1 failed after edit vs 0 before`). Again, no retry loop existed yet.
- **Solution:** Retry loop feeds esbuild's syntax error line back to Edison; additionally, `buildTirionPrompt()` should warn Edison that regex literal replacements keep their closing `/` delimiter.

#### 3. `real-check-03` — `typescript:S2310` in `src/helpers.ts`
- **What happened:** Edison deleted `i = j - 1;` at line 326 inside `scanLastPossibleEmStrongDelClosers` instead of converting the `for` loop to a `while` loop (unlike `day3-live-09`, where Edison converted `buildCloserRunIndex` to `while` and kept index advancement intact).
- **Why it failed:** Removing `i = j - 1;` changed loop-cursor semantics and broke 18 markdown emphasis/strong delimiter unit tests (`18 failed after edit vs 0 before`).
- **Solution:** With the feedback retry loop, Edison sees the 18 failing test names and can refactor the `for` loop into a `while` loop instead of deleting the cursor jump.

#### 4. `real-check-04` — `typescript:S6323` in `src/rules.ts` (3 Attempts with Retry Loop)
Inspection of [`runs/real-check-04/night-shift.log`](runs/real-check-04/night-shift.log) revealed four concrete bugs/bottlenecks across the 3 attempts:
1. **Windows `LocalSandbox` missing `LOCALAPPDATA` -> `tirion-sandbox-spawner MXC` failure + 15m timeouts (Attempts 1 & 3):**
   - **Cause:** `LocalSandbox({ inheritEnv: false })` strips `LOCALAPPDATA` on Windows. Tirion printed repeated `MXC could not start the command: missing LOCALAPPDATA` + interactive credential warnings, failed shell subcommands (`grep`, `head`, `python3`, `cat /tmp/...`), and burned 15 minutes (`tirionTimeoutMs = 900000`) until killed. Notice timed-out runs also emitted `$0.0000` to York because no final `result-json` printed before kill.
   - **Solution (Srinjoy):**
     - Pass `LOCALAPPDATA` (presence-only, or run the overnight daemon inside **WSL2 Ubuntu / Linux Docker host** so POSIX `tirion`, `LocalSandbox`, `SIGKILL`, and shell tools match CI).
     - Lower `tirionTimeoutMs` or pass explicit Windows-safe guidance (or disable shell inside Tirion if file-editing tools alone suffice: `apply_patch` + `read_slice`).
2. **Edison creating helper script `fix_tail.py` inside the worktree -> `scope_ok` failure (Attempt 2):**
   - **Cause:** Because `apply_patch` JSON escaping failed on complex regex backslashes, Edison fell back to writing `fix.py` / `fix_tail.py` and broke regex delimiters (`Unterminated regular expression`), triggering both `tests_green: fail` and `scope_ok: fail (Modified unexpected file(s): fix_tail.py)`.
   - **Solution (Aritra + Srinjoy):** Verify `GitWorktreeAdapter.reset()` runs `git clean -fd` in addition to `git checkout -- .` so untracked helper files like `fix_tail.py` never persist into subsequent attempts or retries; instruct Edison in `buildTirionPrompt()` never to create temporary `.py`/`.js` patcher scripts inside the worktree.
3. **Retry loop retries on `fixer_completed` timeout (`!hasInconclusive`):**
   - **Cause:** In `vp_local_checks` (`packages/core/src/issue-workflow.ts`), a 15-minute Tirion timeout produces `fixer_completed` `status: "fail"` (not `"inconclusive"`), which retried two more 15-minute sessions (`40m 15s` total) and dumped the entire raw stderr trace into `issue_rejected.message` and `report.md`.
   - **Solution (Srinjoy):** Classify `fixer_completed` timeouts or cap consecutive timeouts cleanly, and truncate `failureReason` in `issue_rejected` / `GateResult.reason` to a concise summary (first ~400 chars / last error lines) while storing raw trace in `evidence` or `night-shift.log`.
4. **`Marked` `typescript:S6323` regex literal nuance:**
   - **Cause:** `.replace('emailHead', withEmails ? /[A-Za-z0-9.+-]+(?=@)|/ : '')` intentionally uses `|/` inside `marked`'s `.replace(...)` helper! Removing `|/` leaves a semantic regex edge case or trips `/(?:)/` escaping.
   - **Solution (Srinjoy / Sourjya):** Exclude unfixable multiline regex template DSL edge cases or let `MAX` retries reject fast (`1`-attempt timeout cap -> move to next issue) so overnight runs focus on the ~90+ cleaner issues in `marked`.

---

## Honest Design Limits & Coverage Scope

- **Crash granularity is per-superstep:** Finished steps before a crash never re-execute; the single in-flight step at the moment of `SIGKILL` re-runs once on resume (idempotent steps check GitHub/git state first and log `step_retried_after_crash`).
- **Verification is evidence, not proof:** Local `--network=none` tests and SonarQube gates yield auditable `GateResult` evidence. `VULNERABILITY` and `SECURITY_HOTSPOT` issues always route to `NEEDS_HUMAN`.
- **Deterministic governance:** State transitions, `decide()`, `YorkGovernor` caps/kill-switch, and `Atlas` reverts are pure TypeScript code.
- **Deterministic by default (zero LLM required):** `buildReportData`, `comic.svg`, `digest.html` / `digest.txt`, and `voice-script.json` compute every count, commit, link, cost, and timestamp deterministically from `LedgerEvent[]` + `sonar-before/after.json`, using hashed template pools keyed by `shiftId`. Optional `--llm` / `--llm-report` satellite commentary passes the `isCompliantSatelliteNote` guard (no digits, `$`, `%`, number words, or quantifiers) and every `report_written` event records SHA-256 hashes (`markdownSha256`, `htmlSha256`, `discordSha256`, `comicSha256`, `digestSha256`, `voiceScriptSha256`).
- **Optional Email Digest SMTP (`DIGEST_SMTP_URL`, `DIGEST_TO`, `DIGEST_FROM`):** Disabled by default; sends only when configured, writes an idempotent `digest_sent` event (skipping duplicate sends), and logs scrubbed warnings without aborting the shift if transport fails.
- **Coverage exclusions (`vitest.config.ts` & `sonar-project.properties`):** Following the screen/helper split out of `apps/city/src/main.tsx` (`1,930 -> 958` lines), React UI logic and screens (`apps/city/src/ui/cityViewHelpers.ts`, `apps/city/src/ui/CityScreens.tsx`, `apps/city/src/ui/ComicStrip.tsx`, `apps/city/src/ui/VoiceBriefingPlayer.tsx`), pure state logic (`apps/city/src/state/reducer.ts`), layout/pathfinding (`apps/city/src/ui/officeEngine.ts`), ledger normalization (`apps/city/src/ui/ledger.ts`), and all backend packages are unit/SSR-tested and measured in coverage. Exclusions are strictly limited to thin browser-only shims and PixiJS/Canvas2D/WebAudio/Speech mount layers (`apps/city/src/main.tsx`, `apps/city/src/index.ts`, `apps/city/src/render/**`, `apps/city/src/ui/Agent.tsx`, `EggheadCity.tsx`, `NightModeEffectsLayer.tsx`, `PixelUiIcons.tsx`, `Scene.tsx`, `ShiftAudioPlayer.tsx`, `Sprites.tsx`, `AgentMovement.ts`, `comicExportShim.ts`, `speechBriefingShim.ts`, `uiAssets.ts`, and pure TS type declarations).
- **Main branch stability:** Main branch changes are frozen on **Dec 22 evening** once CI + SonarCloud Quality Gate are green (`0` open issues).
- **Windows vs Linux test parity:** Three unit tests asserting POSIX paths/shebangs/signals (`packages/core/src/core.test.ts:303`, `core.test.ts:423`, and `packages/core/src/kill-resume.test.ts:366`) are Linux/CI tests and fail on native Windows cmd/PowerShell; run them in WSL2 Ubuntu or GitHub Actions (`ubuntu-latest`).

## How Tirion Built Vegapunk & Honest AI Tool Attribution

- **Tirion (`v0.5.0.983`) — Autonomous Fixer & Real PRs:**
  - **In this repo (`srinjoy356/vegapunk`):** Tirion fixed the initial SonarQube findings cleanly in [`d4e4587`](https://github.com/srinjoy356/vegapunk/commit/d4e4587) (PR #1: `packages/testing/src/fakes.ts` `typescript:S5443` and `scripts/vegapunk.ts` `typescript:S1848` via SonarQube MCP) and extracted `apps/city/src/ui/cityViewHelpers.ts` in PR #19 (`fcfca9e`, headless CLI session `sess_4c8f941bd73d2a62`, after which we repaired one regex escape and added Vitest unit tests). Note: SonarQube Cloud Vortex reported `"Vortex is not enabled for organization 'srinjoy356'"` on the Free plan, so Tirion operated via headless CLI + SonarQube MCP rather than Vortex IDE checks.
  - **On live target repos:** Tirion's headless CLI (`nvidia/nemotron-3.5-lightning-30b-a3b`) is Edison inside `TirionFixerAdapter`, producing [PR #3 (`day3-live-09`)](https://github.com/Sourjya-Saha/marked/pull/3) and PR #4 on `Sourjya-Saha/marked`, plus `runs/real-check-01`..`04`.
- **Antigravity (AI Pair Programmer) & Team Engineering:** Used for monorepo architecture scaffolding, Omega workflow & safety adapter wiring, Egghead City UI / PixiJS + PixelLab sprite integration, Vitest/chaos suites, and documentation across `srinjoy356/vegapunk`.
