import type { LedgerEvent as ContractLedgerEvent } from "@vegapunk/contract";
import {
  sanitizeFailureDetail,
  type MorningReportOutput,
  type SonarBeforeAfterEvidence,
} from "@vegapunk/report";
import type { AgentId } from "./city-types.js";
import { formatShortTime, type ReportSatelliteCard } from "./cityViewHelpers.js";
import { AGENTS } from "./city-theme.js";
import { MORNING_NEWSPAPER_CSS } from "./morningNewspaperStyles.js";

export const NEWSPAPER_ASSET_FILES = [
  "paper.jpg",
  "masthead.png",
  "emblem.png",
  "office.jpg",
  "stamp-seal.png",
  "stamp-rejected.png",
  "stamp-retried.png",
  "stamp-approval.png",
  "stamp-done.png",
  "portrait.png",
  "portrait_d64c6d.png",
  "portrait_a4d2d3.png",
  "portrait_807041.png",
  "portrait_1.png",
  "portrait_b0c6fc.png",
] as const;

const PORTRAIT_BY_AGENT: Record<AgentId, string> = {
  shaka: "portrait.png",
  edison: "portrait_d64c6d.png",
  pythagoras: "portrait_a4d2d3.png",
  lilith: "portrait_807041.png",
  york: "portrait_1.png",
  atlas: "portrait_b0c6fc.png",
};

export interface NewspaperStatGroup {
  title: string;
  subtitle: string;
  rows: ReadonlyArray<readonly [string, string]>;
}

export interface NewspaperIncidentItem {
  id: string;
  issueKey: string;
  time: string;
  stampFile: string;
  stampAlt: string;
  clipText: string;
  detailText: string;
}

export interface NewspaperEvidenceCard {
  issueKey: string;
  isMerged: boolean;
  stampFile: string;
  stampAlt: string;
  testsLabel: string;
  debtLabel: string;
  bodyText: string;
  prUrl?: string;
  sonarUrl?: string;
}

export interface NewspaperCrewItem {
  id: AgentId;
  name: string;
  role: string;
  eventCount: number;
  portraitFile: string;
  message: string;
  footerTag: string;
}

export interface MorningNewspaperViewModel {
  shiftId: string;
  hasSynthetic: boolean;
  subhead: string;
  volLabel: string;
  dateLabel: string;
  dispatchLabel: string;
  headline: string;
  deck: string;
  figcaption: string;
  leadStory: string;
  economicsStory: string[];
  dispatchQuote: string;
  stats: readonly NewspaperStatGroup[];
  incidentCount: number;
  incidents: readonly NewspaperIncidentItem[];
  needsHumanCount: number;
  mergedCount: number;
  evidenceCards: readonly NewspaperEvidenceCard[];
  activeCrewCount: number;
  crewCards: readonly NewspaperCrewItem[];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDispatchDate(iso: string | null): string {
  if (!iso) {
    return "NIGHT SHIFT EDITION";
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return "NIGHT SHIFT EDITION";
  }
  return parsed
    .toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    })
    .toUpperCase();
}

function buildLatestTagByAgent(
  events: readonly ContractLedgerEvent[],
  fallbackShiftId: string
): Partial<Record<AgentId, string>> {
  const tags: Partial<Record<AgentId, string>> = {};
  for (const ev of events) {
    const agent = ev.agent as AgentId;
    if (agent in AGENTS && ev.issueKey) {
      tags[agent] = ev.issueKey;
    }
  }
  for (const id of Object.keys(AGENTS) as AgentId[]) {
    if (!tags[id]) {
      tags[id] = fallbackShiftId;
    }
  }
  return tags;
}

function buildHeadline(attempted: number, merged: number, needsHuman: number): string {
  if (attempted === 0) {
    return "NIGHT WATCH STANDBY — AWAITING SHIFT";
  }
  if (needsHuman > 0) {
    return `${merged} MERGED, ${needsHuman} AWAIT HUMAN REVIEW`;
  }
  return `${merged} MERGED OF ${attempted} ATTEMPTED`;
}

function buildEconomicsParagraphs(
  costUsd: number,
  debtMinutesBurned: number,
  attempted: number,
  sonarEvidence: SonarBeforeAfterEvidence | null
): string[] {
  const out = [
    `Total expenditure recorded at $${costUsd.toFixed(2)} with ${debtMinutesBurned}m of technical debt burned.`,
  ];
  if (sonarEvidence?.before && sonarEvidence?.after) {
    const b = sonarEvidence.before;
    const a = sonarEvidence.after;
    out.push(
      `SonarQube issues moved from ${b.totalIssues} to ${a.totalIssues} (${b.debtMinutes}m to ${a.debtMinutes}m debt), with ${a.bugs} / ${a.vulnerabilities} bugs/vulns and code smells ${b.codeSmells} to ${a.codeSmells}.`
    );
  } else if (sonarEvidence?.before || sonarEvidence?.after) {
    const snap = (sonarEvidence.after ?? sonarEvidence.before)!;
    out.push(
      `SonarQube snapshot (${snap.projectKey}) recorded ${snap.totalIssues} total issues (${snap.debtMinutes}m debt, ${snap.bugs}/${snap.vulnerabilities} bugs/vulns).`
    );
  } else {
    out.push(`SonarQube before/after snapshots were not attached to this shift bundle.`);
  }
  out.push(
    attempted > 0
      ? "Ledger successfully loaded and verified across Egghead headquarters."
      : "Egghead headquarters standing by for incoming shift ledger events."
  );
  return out;
}

function buildIncidentDetail(
  f: MorningReportOutput["summary"]["failures"][number]
): string {
  const cleanMsg = sanitizeFailureDetail(f.message, 320);
  const extras = [
    f.rule ? `Rule: ${f.rule}` : null,
    f.file ? `File: ${f.file}` : null,
    f.attempts ? `Attempts: ${f.attempts}` : null,
    f.costUsd ? `Cost: $${f.costUsd.toFixed(2)}` : null,
    f.failedGates?.length
      ? `Failed gates: ${f.failedGates.map((g) => g.gateId).join(", ")}`
      : null,
    f.passedGates?.length ? `Passed gates: ${f.passedGates.join(", ")}` : null,
    f.rationale ? `Rationale: ${f.rationale}` : null,
  ].filter(Boolean);
  return extras.length > 0 ? `${extras.join(" | ")} — ${cleanMsg}` : cleanMsg;
}

function buildEvidenceBody(
  row: MorningReportOutput["summary"]["issues"][number]
): string {
  const prefixParts = [
    row.rule ? `rule:${row.rule}` : null,
    row.file ? `file:${row.file}` : null,
    row.humanApproved === true
      ? "approved:human"
      : row.humanApproved === false
        ? "approved:auto"
        : null,
  ].filter(Boolean);
  const passed = (row.gateOutcomes ?? [])
    .filter((g) => g.status === "PASS")
    .map((g) => g.gateId);
  const baseReason = row.reason
    ? sanitizeFailureDetail(row.reason, 300)
    : row.finalState === "MERGED"
      ? "Cleared verification gates and merged into main."
      : "Requires human review.";
  const metaHeader = prefixParts.length > 0 ? `[${prefixParts.join(" | ")}] ` : "";
  const gateSuffix = passed.length > 0 ? ` Passed gates: ${passed.join(", ")}.` : "";
  return `${metaHeader}${baseReason}${gateSuffix}`;
}

/** Builds a data-driven Morning Newspaper view model from live report, ledger events, and Sonar snapshots. */
export function buildMorningNewspaperViewModel(params: {
  report: MorningReportOutput;
  satellites: readonly ReportSatelliteCard[];
  sonarEvidence: SonarBeforeAfterEvidence | null;
  events: readonly ContractLedgerEvent[];
}): MorningNewspaperViewModel {
  const { report, satellites, sonarEvidence, events } = params;
  const s = report.summary;
  const projectKey = sonarEvidence?.after?.projectKey ?? sonarEvidence?.before?.projectKey;

  const subheadParts = [`SHIFT ${s.shiftId.toUpperCase()}`, "LEDGER SPINE"];
  if (projectKey) subheadParts.push(projectKey.toUpperCase());
  if (s.hasSynthetic) subheadParts.push("SIMULATED");

  const b = sonarEvidence?.before;
  const a = sonarEvidence?.after;
  const sonarSingle = a ?? b;

  const stats: NewspaperStatGroup[] = [
    {
      title: "Headline outcomes",
      subtitle: `Shift ${s.shiftId}`,
      rows: [
        ["Attempted", String(s.attempted)],
        ["Merged", String(s.merged)],
        ["Needs you", String(s.needsHuman)],
        ["Reject / revert", `${s.rejected} / ${s.rolledBack}`],
      ],
    },
    {
      title: "Debt & economics",
      subtitle: "Ledger spine",
      rows: [
        ["Net debt burned", `${s.debtMinutesBurned}m`],
        ["Cost USD", `$${s.costUsd.toFixed(2)}`],
        ["Crashes", String(s.crashes)],
        ["Step retries", String(s.retriesAfterCrash)],
      ],
    },
    {
      title: "SonarQube before / after",
      subtitle: projectKey ?? "Snapshot pending",
      rows:
        b && a
          ? [
              ["Issues", `${b.totalIssues} → ${a.totalIssues}`],
              ["Debt", `${b.debtMinutes}m → ${a.debtMinutes}m`],
              ["Bugs / vulns", `${a.bugs} / ${a.vulnerabilities}`],
              ["Code smells", `${b.codeSmells} → ${a.codeSmells}`],
            ]
          : sonarSingle
            ? [
                ["Issues", String(sonarSingle.totalIssues)],
                ["Debt", `${sonarSingle.debtMinutes}m`],
                ["Bugs / vulns", `${sonarSingle.bugs} / ${sonarSingle.vulnerabilities}`],
                ["Code smells", String(sonarSingle.codeSmells)],
              ]
            : [
                ["Issues", "—"],
                ["Debt", "—"],
                ["Bugs / vulns", "—"],
                ["Code smells", "—"],
              ],
    },
  ];

  const incidents: NewspaperIncidentItem[] = s.failures.map((f) => {
    const isRetry = f.kind === "step_retried";
    return {
      id: f.eventId,
      issueKey: f.issueKey ?? f.kind.toUpperCase(),
      time: formatShortTime(f.ts),
      stampFile: isRetry ? "stamp-retried.png" : "stamp-rejected.png",
      stampAlt: isRetry ? "Step retried" : f.kind === "rejected" ? "Rejected" : f.kind.toUpperCase(),
      clipText: sanitizeFailureDetail(f.message, 220),
      detailText: buildIncidentDetail(f),
    };
  });

  const needsHumanRows = s.issues.filter((i) => i.finalState === "NEEDS_HUMAN");
  const mergedRows = s.issues.filter((i) => i.finalState === "MERGED");
  const evidenceCards: NewspaperEvidenceCard[] = [...needsHumanRows, ...mergedRows].map(
    (row) => {
      const isMerged = row.finalState === "MERGED";
      return {
        issueKey: row.issueKey,
        isMerged,
        stampFile: isMerged ? "stamp-done.png" : "stamp-approval.png",
        stampAlt: isMerged ? "Done" : "Approval required",
        testsLabel: `${row.testsBefore ?? "—"} → ${row.testsAfter ?? "—"}`,
        debtLabel: `${row.debtMinutes}m`,
        bodyText: buildEvidenceBody(row),
        ...(row.prUrl ? { prUrl: row.prUrl } : {}),
        ...(row.sonarUrl ? { sonarUrl: row.sonarUrl } : {}),
      };
    }
  );

  const latestTags = buildLatestTagByAgent(events, s.shiftId);
  const crewCards: NewspaperCrewItem[] = satellites.map((sat) => ({
    id: sat.id,
    name: AGENTS[sat.id].name,
    role: AGENTS[sat.id].role,
    eventCount: sat.count,
    portraitFile: PORTRAIT_BY_AGENT[sat.id],
    message: sat.text,
    footerTag: (latestTags[sat.id] ?? s.shiftId).toUpperCase(),
  }));

  const pythNote = report.satelliteNotes?.pythagoras ?? satellites.find((sat) => sat.id === "pythagoras")?.text ?? "";
  const yorkNote = report.satelliteNotes?.york ?? satellites.find((sat) => sat.id === "york")?.text ?? "";
  const dispatchQuote =
    pythNote && yorkNote && pythNote !== yorkNote
      ? `“${pythNote} ${yorkNote}”`
      : `“${pythNote || yorkNote || "All ledger gates recorded and verified."}”`;

  return {
    shiftId: s.shiftId,
    hasSynthetic: s.hasSynthetic,
    subhead: subheadParts.join(" • "),
    volLabel: `VOL. 124, NO. ${Math.max(1, s.attempted)}`,
    dateLabel: formatDispatchDate(s.startedAt ?? s.endedAt),
    dispatchLabel: "EGGHEAD SPECIAL DISPATCH",
    headline: buildHeadline(s.attempted, s.merged, s.needsHuman),
    deck: `Night shift burns ${s.debtMinutesBurned}m of technical debt for $${s.costUsd.toFixed(2)} across ${s.attempted} attempted issue${s.attempted === 1 ? "" : "s"}.`,
    figcaption: `Egghead City Office during Night Shift ${s.shiftId}.`,
    leadStory: `The night shift operation concluded with ${s.attempted} attempted issue${s.attempted === 1 ? "" : "s"}, of which ${s.merged} merged cleanly into main. ${s.needsHuman} issue(s) remain queued for human review, alongside ${s.rejected} rejected attempt(s) and ${s.rolledBack} rollback(s), with Shaka, Edison, Pythagoras, York, Lilith, and Atlas coordinated on Omega.`,
    economicsStory: buildEconomicsParagraphs(s.costUsd, s.debtMinutesBurned, s.attempted, sonarEvidence),
    dispatchQuote,
    stats,
    incidentCount: s.failures.length,
    incidents,
    needsHumanCount: needsHumanRows.length,
    mergedCount: mergedRows.length,
    evidenceCards,
    activeCrewCount: satellites.filter((sat) => sat.count > 0 || sat.isSignedOff).length,
    crewCards,
  };
}

/** Generates a standalone Morning Newspaper HTML document matching the exact broadsheet template and data. */
export function buildMorningNewspaperHtml(
  vm: MorningNewspaperViewModel,
  resolveAsset: (file: string) => string = (f) => `./newspaper/${f}`
): string {
  const navLinks = ["Office", "Issues", "Gates", "Ledger", "Failures", "Evidence", "Crew log"]
    .map((n) => `<a href="#${n.toLowerCase().replaceAll(" ", "-")}">${escapeHtml(n.toUpperCase())}</a>`)
    .join("");

  const statsHtml = vm.stats
    .map(
      (grp) =>
        `<div><h3>${escapeHtml(grp.title.toUpperCase())}</h3><small>${escapeHtml(grp.subtitle.toUpperCase())}</small><dl>${grp.rows
          .map(([k, v]) => `<div><dt>${escapeHtml(k.toUpperCase())}</dt><dd>${escapeHtml(v)}</dd></div>`)
          .join("")}</dl></div>`
    )
    .join("");

  const incidentsHtml =
    vm.incidents.length === 0
      ? `<div class="empty-note">No rejections, rollbacks, or crashes recorded this shift.</div>`
      : vm.incidents
          .map(
            (inc) =>
              `<article class="box"><h4>${escapeHtml(inc.issueKey)}</h4><img class="stamp" src="${escapeHtml(resolveAsset(inc.stampFile))}" alt="${escapeHtml(inc.stampAlt)}" /><b>TIMESTAMP: ${escapeHtml(inc.time)}</b><p class="clip">${escapeHtml(inc.clipText)}</p><details><summary>DETAILS ↗</summary><p>${escapeHtml(inc.detailText)}</p></details></article>`
          )
          .join("");

  const cardsHtml =
    vm.evidenceCards.length === 0
      ? `<div class="empty-note">No queued or merged evidence badges in this shift.</div>`
      : vm.evidenceCards
          .map((card) => {
            const links = [
              card.prUrl ? `<a class="btn-link" href="${escapeHtml(card.prUrl)}" target="_blank" rel="noreferrer">OPEN PR ↗</a>` : "",
              card.sonarUrl ? `<a class="btn-link" href="${escapeHtml(card.sonarUrl)}" target="_blank" rel="noreferrer">SONAR GATE ↗</a>` : "",
            ]
              .filter(Boolean)
              .join("");
            return `<article><h4>${escapeHtml(card.issueKey)}</h4><img class="stamp" src="${escapeHtml(resolveAsset(card.stampFile))}" alt="${escapeHtml(card.stampAlt)}" /><div class="meta"><b>TESTS:<br />${escapeHtml(card.testsLabel)}</b><b>DEBT BURNED:<br />${escapeHtml(card.debtLabel)}</b></div><p>${escapeHtml(card.bodyText)}</p>${links ? `<div class="row">${links}</div>` : ""}</article>`;
          })
          .join("");

  const crewHtml = vm.crewCards
    .map(
      (c) =>
        `<article class="box"><div class="who"><img src="${escapeHtml(resolveAsset(c.portraitFile))}" alt="${escapeHtml(c.name)}" /><div><h4>${escapeHtml(c.name.toUpperCase())}</h4><span>${escapeHtml(c.role.toUpperCase())}</span><span>${c.eventCount} EVT</span><p>${escapeHtml(c.message)}</p></div></div><footer><b>OMEGA SIGN-OFF</b><b>${escapeHtml(c.footerTag)}</b></footer></article>`
    )
    .join("");

  const paperUrl = escapeHtml(resolveAsset("paper.jpg"));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Morning Newspaper — ${escapeHtml(vm.shiftId)}</title>
<style>body{margin:0;background:#d9cfb8}${MORNING_NEWSPAPER_CSS}</style>
</head>
<body>
<div class="mnp" style="--paper:url(&quot;${paperUrl}&quot;)">
  <div class="sheet">
    <header>
      <h1 class="mast" aria-label="Vegapunk, Egghead City Office: Morning Newspaper"><img src="${escapeHtml(resolveAsset("masthead.png"))}" alt="" /><img class="logo" src="${escapeHtml(resolveAsset("emblem.png"))}" alt="" /></h1>
      <p class="sub">${escapeHtml(vm.subhead)}</p>
      <div class="dateline"><b>${escapeHtml(vm.volLabel)}</b><i>•</i><b>${escapeHtml(vm.dateLabel)}</b><i>•</i><b>${escapeHtml(vm.dispatchLabel)}</b></div>
      <nav>${navLinks}</nav>
    </header>
    <h2 class="headline" id="office">${escapeHtml(vm.headline)}</h2>
    <p class="deck">${escapeHtml(vm.deck)}</p>
    <figure><div class="photo"><img src="${escapeHtml(resolveAsset("office.jpg"))}" alt="Egghead City Office floor map" /></div><figcaption>${escapeHtml(vm.figcaption)}</figcaption></figure>
    <section class="cols" id="issues">
      <div><h3>SHIFT OUTCOMES</h3><p class="drop">${escapeHtml(vm.leadStory)}</p></div>
      <div><h3>ECONOMICS &amp; QUALITY</h3><img class="seal" src="${escapeHtml(resolveAsset("stamp-seal.png"))}" alt="Night shift verified" />${vm.economicsStory.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}</div>
      <div><h3>DISPATCHES &amp; ACTIONS</h3><blockquote>${escapeHtml(vm.dispatchQuote)}</blockquote></div>
    </section>
    <section class="stats" id="ledger">${statsHtml}</section>
    <div class="bar mid" id="failures"><h2>WHAT WENT WRONG (HONEST FAILURE LOG)</h2><span>${vm.incidentCount} INCIDENTS</span></div>
    <section class="grid">${incidentsHtml}</section>
    <div class="bar" id="evidence"><h2>NEEDS HUMAN &amp; MERGED EVIDENCE BADGES</h2><span>${vm.needsHumanCount} QUEUED • ${vm.mergedCount} MERGED</span></div>
    <section class="grid cards" id="gates">${cardsHtml}</section>
    <div class="bar" id="crew-log"><h2>SATELLITE SIGN-OFF</h2><span>✤ ${vm.activeCrewCount}/6 ACTIVE • CREW LOG ✤</span></div>
    <section class="crew">${crewHtml}</section>
    <footer class="end"><b>MORNING NEWSPAPER</b><span>✤ Satellite Sign-off Edition • Special Egghead Dispatch ✤</span><b>EGGHEAD CITY OFFICE</b></footer>
    <div class="colophon"><img src="${escapeHtml(resolveAsset("emblem.png"))}" alt="" /><p>Published by Vegapunk</p></div>
  </div>
</div>
</body>
</html>`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Fetches static newspaper assets as embedded base64 data URIs so exported HTML works offline. */
export async function loadEmbeddedNewspaperAssets(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    NEWSPAPER_ASSET_FILES.map(async (file) => {
      try {
        const res = await fetchImpl(`./newspaper/${file}`);
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        const mime = file.endsWith(".jpg") ? "image/jpeg" : "image/png";
        out[file] = `data:${mime};base64,${bytesToBase64(new Uint8Array(buf))}`;
      } catch {
        // Keep relative path fallback when asset fetch fails
      }
    })
  );
  return out;
}
