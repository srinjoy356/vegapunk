# Target Repo Setup & Handoff Note (Sourjya -> Aritra & Srinjoy)

This document tracks **Day 1 Target Repo Setup** and **Spike S3** so Aritra can build the no-network test container (`TestRunnerPort`) and size the `sonar_pr_gate` poller timeout.

## Recommended Target Repo Candidates
Pick **one** permissive open-source JS/TS or Python repo with a fast test suite (< 5 min) and real SonarQube issues:

| Candidate | Language | License | Test Command | Notes |
| --- | --- | --- | --- | --- |
| `markedjs/marked` | TypeScript/JS | MIT | `npm test` | Small, fast tests (< 30s), zero native deps |
| `expressjs/express` | JavaScript | MIT | `npm test` | Classic Mocha suite (< 30s), rich Sonar code smells |
| `handlebars-lang/handlebars.js` | JavaScript | MIT | `npm test` | Mid-size, fast tests, good mix of Sonar issues |

## 4-Step Setup Checklist (GitHub + SonarQube Cloud)
1. **Fork & Enable Actions**: Fork the chosen repo to `https://github.com/Sourjya-Saha/<repo>` and enable **GitHub Actions** in the fork's *Actions* tab.
2. **Import into SonarQube Cloud**: Import the fork into SonarQube Cloud, run the test suite locally once, and record open-issue counts by type/severity.
3. **Create Fork-Scoped Token**: Create a GitHub fine-grained PAT scoped **only** to the fork (`Contents: Read and write`, `Pull requests: Read and write`). Share it privately with Srinjoy and Aritra (**never** commit it).
4. **Spike S3 (PR Gate Timing)**: Open 1 small test PR on the fork, measure time until SonarQube PR analysis + quality gate status appears, and note whether **Automatic Analysis** works or a **CI scan workflow** is required.

---

## Target Handoff Note (Fill & Post in Team Chat)

```text
TARGET HANDOFF NOTE
- Fork URL: https://github.com/Sourjya-Saha/<repo>
- Default branch: main (or master)
- SonarQube Project Key: <org>_<repo>
- Test Command: <exact command, e.g. npm test>
- Open Issues (SonarQube): <total> (Bugs: X, Vulnerabilities: Y, Code Smells: Z, Hotspots: W)
- Spike S3 (PR Gate Timing): <e.g. 45s via Automatic Analysis / 90s via GitHub Actions CI scan>
- Token: shared privately via DM
```
