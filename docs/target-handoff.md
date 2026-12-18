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

## Target Handoff Note (Delivered by Sourjya)

```text
TARGET HANDOFF NOTE
- Fork URL: https://github.com/Sourjya-Saha/marked
- Default branch: master
- SonarQube Project Key: Sourjya-Saha_marked
- Test Command: npm test
- Open Issues (SonarQube): 119 (Security: 9, Reliability: 94, Maintainability: 16, Hotspots: 0)
- Spike S3 (PR Gate Timing): ~1 minute via Automatic Analysis (no CI scan workflow needed)
- Token: stored privately in local .env as TARGET_GITHUB_TOKEN (fork-scoped PAT, never committed)
```
