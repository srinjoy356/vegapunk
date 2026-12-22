import type { LedgerEvent } from "@vegapunk/contract";
import {
  renderComicMascotSymbols,
  type ComicCharacterId,
  type ComicExpression,
} from "./comic-mascots.js";
import { buildReportData } from "./report-data.js";
import { escapeXmlText, scrubReportText, trimToSingleLine } from "./scrub.js";
import type { ReportData, SonarSnapshotMetrics } from "./types.js";

export type ComicBackdrop = "dusk" | "lab" | "lineup" | "blackout" | "docks" | "sunrise";

export interface ComicCharacterPlacement {
  id: ComicCharacterId;
  expression: ComicExpression;
  x: number;
  y: number;
  scale?: number;
}

export interface ComicSpeechBalloon {
  speaker: string;
  text: string;
  tailX: number;
  tailY: number;
  boxX: number;
  boxY: number;
  boxW: number;
}

export interface ComicPanelSpec {
  index: 1 | 2 | 3 | 4 | 5 | 6;
  title: string;
  caption: string;
  sfx?: string;
  backdrop: ComicBackdrop;
  characters: ComicCharacterPlacement[];
  balloons: ComicSpeechBalloon[];
  tombstoneText?: string;
  newspaperText?: string;
  sourceEventIds: string[];
  altTitle: string;
  altDescription: string;
}

export interface ComicStripSpec {
  shiftId: string;
  hasSynthetic: boolean;
  editionDate: string;
  title: "THE NIGHT SHIFT";
  subtitle: string;
  footerText: string;
  allSourceEventIds: string[];
  panels: readonly [
    ComicPanelSpec,
    ComicPanelSpec,
    ComicPanelSpec,
    ComicPanelSpec,
    ComicPanelSpec,
    ComicPanelSpec,
  ];
}

export function hashSeed(input: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return h >>> 0;
}

function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function pickTemplate<T>(shiftId: string, slot: string, pool: readonly T[]): T {
  const idx = hashSeed(`${shiftId}:${slot}`) % pool.length;
  return pool[idx]!;
}

function formatEditionDate(iso: string | null): string {
  if (!iso) {
    return "NIGHT EDITION";
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "NIGHT EDITION";
  }
  return d.toISOString().slice(0, 10);
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = trimToSingleLine(text, maxChars * maxLines + 20).split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length <= maxChars) {
      cur = cand;
    } else {
      if (cur) lines.push(cur);
      cur = w.slice(0, maxChars);
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  return lines.slice(0, maxLines);
}

function buildPanelOneDusk(data: ReportData): ComicPanelSpec {
  const ids = [...data.milestoneEventIds.shiftStarted, ...data.milestoneEventIds.batchSelected].slice(
    0,
    3
  );
  const queued = data.headline.attempted;
  const caption =
    queued > 0
      ? pickTemplate(data.shiftId, "p1-cap", [
          `SHAKA LOGS ${queued} CANDIDATES AT DUSK.`,
          `QUEUE SET: ${queued} ISSUES ASSIGNED TO CREW.`,
          `NIGHT WATCH OPENS WITH ${queued} TARGETS.`,
        ])
      : pickTemplate(data.shiftId, "p1-empty", [
          "DUSK WATCH: ZERO CANDIDATES IN QUEUE.",
          "SHAKA HOLDS CLIPBOARD UNDER QUIET SKIES.",
          "NIGHT DESK STANDS BY FOR WORK.",
        ]);
  const quote =
    queued > 0
      ? pickTemplate(data.shiftId, "p1-say", [
          `TAKE ${queued} TICKETS. STAY SCOPED.`,
          `WORKTREES READY. NO SHORTCUTS.`,
          `QUEUE OPEN FOR ${queued} FIXES.`,
        ])
      : "QUIET DESK TONIGHT.";

  return {
    index: 1,
    title: "DUSK",
    caption,
    sfx: "CLICK!",
    backdrop: "dusk",
    characters: [
      { id: "shaka", expression: "neutral", x: 52, y: 120, scale: 1.05 },
      { id: "edison", expression: "neutral", x: 256, y: 126, scale: 0.98 },
    ],
    balloons: [
      {
        speaker: "Shaka",
        text: quote,
        tailX: 112,
        tailY: 132,
        boxX: 98,
        boxY: 56,
        boxW: 162,
      },
    ],
    sourceEventIds: ids,
    altTitle: "Panel 1: Dusk",
    altDescription: `${caption} Shaka says: ${quote}`,
  };
}

function buildPanelTwoClaim(data: ReportData): ComicPanelSpec {
  const claim = data.awards.mostConfidentWrongAnswer;
  const rej = data.rejectedIssues[0];
  const merged = data.mergedIssues[0];

  if (claim || rej) {
    const key = claim?.issueKey ?? rej?.issueKey ?? "ISSUE";
    const sourceIds = claim?.sourceEventIds ?? rej?.sourceEventIds.slice(-2) ?? [];
    const caption = pickTemplate(data.shiftId, "p2-rej", [
      `${key}: FIXER CLAIMED READY; GATES SAID NO.`,
      `EDISON BEAMED OVER ${key}. PYTHAGORAS FROWNED.`,
      `CONFIDENT PATCH ON ${key} FLUNKED CHECKS.`,
    ]);
    const edisonLine = pickTemplate(data.shiftId, "p2-edison", [
      "CLEAN AS A WHISTLE!",
      "ZERO DOUBT. SHIP IT!",
      "SOLID FIX ON MY DESK!",
    ]);
    const pythLine = pickTemplate(data.shiftId, "p2-pyth", [
      "TESTS DISAGREE.",
      "DID YOU RUN SUITE?",
      "EVIDENCE SAYS FAIL.",
    ]);
    return {
      index: 2,
      title: "THE CLAIM",
      caption,
      sfx: "ZZT!",
      backdrop: "lab",
      characters: [
        { id: "edison", expression: "neutral", x: 46, y: 122, scale: 1.02 },
        { id: "pythagoras", expression: "alarmed", x: 248, y: 122, scale: 1.02 },
      ],
      balloons: [
        { speaker: "Edison", text: edisonLine, tailX: 98, tailY: 128, boxX: 22, boxY: 54, boxW: 146 },
        { speaker: "Pythagoras", text: pythLine, tailX: 266, tailY: 128, boxX: 184, boxY: 54, boxW: 150 },
      ],
      sourceEventIds: sourceIds,
      altTitle: "Panel 2: The Claim",
      altDescription: `${caption} Edison says: ${edisonLine} Pythagoras replies: ${pythLine}`,
    };
  }

  if (merged) {
    const caption = pickTemplate(data.shiftId, "p2-merge", [
      `${merged.issueKey} PASSED EVERY GATE ON FILE.`,
      `CLEAN GREEN RUN ON ${merged.issueKey} (${merged.debtMinutes}M).`,
      `PYTHAGORAS CLEARED ${merged.issueKey} FOR MERGE.`,
    ]);
    return {
      index: 2,
      title: "THE CLAIM",
      caption,
      sfx: "DING!",
      backdrop: "lab",
      characters: [
        { id: "edison", expression: "neutral", x: 46, y: 122, scale: 1.02 },
        { id: "pythagoras", expression: "neutral", x: 248, y: 122, scale: 1.02 },
      ],
      balloons: [
        { speaker: "Edison", text: "PATCH BUILT CLEANLY.", tailX: 98, tailY: 128, boxX: 22, boxY: 54, boxW: 148 },
        { speaker: "Pythagoras", text: "CHECKS MATCH.", tailX: 266, tailY: 128, boxX: 186, boxY: 54, boxW: 146 },
      ],
      sourceEventIds: merged.sourceEventIds.slice(-2),
      altTitle: "Panel 2: The Claim",
      altDescription: caption,
    };
  }

  return {
    index: 2,
    title: "THE CLAIM",
    caption: "WORKSHOP ON STANDBY; ZERO FIXES LOGGED.",
    backdrop: "lab",
    characters: [
      { id: "edison", expression: "neutral", x: 46, y: 122, scale: 1.02 },
      { id: "pythagoras", expression: "neutral", x: 248, y: 122, scale: 1.02 },
    ],
    balloons: [
      { speaker: "Pythagoras", text: "BENCH IDLE.", tailX: 264, tailY: 128, boxX: 176, boxY: 54, boxW: 150 },
    ],
    sourceEventIds: data.milestoneEventIds.shiftStarted.slice(0, 1),
    altTitle: "Panel 2: The Claim",
    altDescription: "Workshop on standby; zero fixes logged.",
  };
}

function buildPanelThreeLineup(data: ReportData): ComicPanelSpec {
  const needs = data.needsYou;
  const top = data.awards.lilithTopComplaint;
  if (needs.length > 0) {
    const first = needs[0]!;
    const ids = [...new Set([...needs.flatMap((n) => n.sourceEventIds.slice(-1)), ...(top?.sourceEventIds ?? [])])].slice(0, 4);
    const topic = (top?.category ?? "policy risk").toUpperCase();
    const caption = pickTemplate(data.shiftId, "p3-lineup", [
      `${needs.length} SUSPECT PR(S) HELD: ${topic}.`,
      `LILITH DETAINS ${first.issueKey} (${needs.length} NEED HUMAN).`,
      `RED-TEAM LINEUP FLAGS ${topic}.`,
    ]);
    const lilithLine = pickTemplate(data.shiftId, "p3-say", [
      `HOLD ${first.issueKey}. HUMANS FIRST.`,
      `NOT TOUCHING MAIN WITHOUT EYES.`,
      `FLAGGED ${needs.length} FOR REVIEW.`,
    ]);
    return {
      index: 3,
      title: "THE LINEUP",
      caption,
      sfx: "SCRATCH!",
      backdrop: "lineup",
      characters: [{ id: "lilith", expression: "alarmed", x: 44, y: 120, scale: 1.05 }],
      balloons: [
        { speaker: "Lilith", text: lilithLine, tailX: 100, tailY: 128, boxX: 112, boxY: 54, boxW: 170 },
      ],
      sourceEventIds: ids,
      altTitle: "Panel 3: The Lineup",
      altDescription: `${caption} Lilith says: ${lilithLine}`,
    };
  }

  const fallbackIds = data.mergedIssues[0]?.sourceEventIds.slice(-1) ?? data.milestoneEventIds.shiftEnded.slice(0, 1);
  const caption = pickTemplate(data.shiftId, "p3-clean", [
    "LINEUP CLEAR: ZERO PRS HELD FOR HUMANS.",
    "LILITH NODS ONCE; ZERO RED-TEAM HOLDS.",
    "PERIMETER QUIET THROUGH THE LINEUP.",
  ]);
  return {
    index: 3,
    title: "THE LINEUP",
    caption,
    backdrop: "lineup",
    characters: [{ id: "lilith", expression: "neutral", x: 48, y: 120, scale: 1.05 }],
    balloons: [
      { speaker: "Lilith", text: "HMM. FINE. NOTHING HELD.", tailX: 102, tailY: 128, boxX: 114, boxY: 56, boxW: 168 },
    ],
    sourceEventIds: fallbackIds,
    altTitle: "Panel 3: The Lineup",
    altDescription: caption,
  };
}

function buildPanelFourLightsOut(data: ReportData): ComicPanelSpec {
  const { crashes, retriesAfterCrash, crashEventIds, resumeEventIds } = data.crashAndRetry;
  if (crashes > 0) {
    const ids = [...crashEventIds, ...resumeEventIds].slice(0, 4);
    const caption = pickTemplate(data.shiftId, "p4-crash", [
      `${crashes} BLACKOUT(S)! LAMP RELIT; ${retriesAfterCrash} STEP RESUMES.`,
      `POWER DROPPED (${crashes}X); WATCHDOG RELIT LAMPS.`,
      `LIGHTS OUT! DAEMON RESUMED FROM CHECKPOINTS.`,
    ]);
    return {
      index: 4,
      title: "LIGHTS OUT",
      caption,
      sfx: "KA-CHUNK!",
      backdrop: "blackout",
      characters: [{ id: "york", expression: "alarmed", x: 252, y: 124, scale: 1.02 }],
      balloons: [
        { speaker: "City", text: "...", tailX: 110, tailY: 115, boxX: 48, boxY: 58, boxW: 84 },
        { speaker: "York", text: "LAMP BACK ON!", tailX: 258, tailY: 126, boxX: 168, boxY: 58, boxW: 150 },
      ],
      sourceEventIds: ids,
      altTitle: "Panel 4: Lights Out",
      altDescription: caption,
    };
  }

  const budgetIds = data.milestoneEventIds.budgetUpdate.slice(0, 3);
  const cost = `$${data.costUsd.toFixed(2)}`;
  const caption = pickTemplate(data.shiftId, "p4-york", [
    `NO BLACKOUTS. YORK TALLIES ${cost} & ${data.headline.debtMinutesBurned}M DEBT.`,
    `STEADY POWER: ${cost} SPENT ACROSS SHIFT.`,
    `YORK COUNTS EVERY COIN: ${cost} ON METER.`,
  ]);
  return {
    index: 4,
    title: "LIGHTS OUT",
    caption,
    sfx: "CLINK!",
    backdrop: "lab",
    characters: [{ id: "york", expression: "neutral", x: 146, y: 122, scale: 1.05 }],
    balloons: [
      { speaker: "York", text: `${cost} COUNTED.`, tailX: 186, tailY: 126, boxX: 178, boxY: 54, boxW: 148 },
    ],
    sourceEventIds: budgetIds,
    altTitle: "Panel 4: Lights Out (Accountant Watch)",
    altDescription: caption,
  };
}

function buildPanelFiveRevert(data: ReportData): ComicPanelSpec {
  const rb = data.rolledBackIssues[0];
  const rbIds = data.milestoneEventIds.rollback.slice(0, 2);
  if (rb || rbIds.length > 0) {
    const key = rb?.issueKey ?? "MERGED PR";
    const tombstone = `R.I.P. ${key}`;
    const caption = pickTemplate(data.shiftId, "p5-rev", [
      `MAIN TURNED RED. ATLAS STAMPED REVERT ON ${key}.`,
      `${key} TRIPPED POST-MERGE PATROL; REVERTED.`,
      `ATLAS PULLED ${key} BACK AT THE DOCK.`,
    ]);
    return {
      index: 5,
      title: "THE REVERT",
      caption,
      sfx: "THUD!",
      backdrop: "docks",
      tombstoneText: tombstone,
      characters: [{ id: "atlas", expression: "alarmed", x: 52, y: 120, scale: 1.05 }],
      balloons: [
        { speaker: "Atlas", text: "REVERT! MAIN FIRST.", tailX: 112, tailY: 126, boxX: 116, boxY: 54, boxW: 168 },
      ],
      sourceEventIds: rbIds.length > 0 ? rbIds : (rb?.sourceEventIds.slice(-1) ?? []),
      altTitle: "Panel 5: The Revert",
      altDescription: `${caption} ${tombstone}`,
    };
  }

  const patrolIds = (
    data.milestoneEventIds.patrolTick.length > 0
      ? data.milestoneEventIds.patrolTick
      : data.milestoneEventIds.shiftEnded.length > 0
        ? data.milestoneEventIds.shiftEnded
        : data.milestoneEventIds.shiftStarted
  ).slice(0, 2);

  const caption = pickTemplate(data.shiftId, "p5-calm", [
    "ATLAS ON QUIET PATROL: ZERO REVERTS NEEDED.",
    "HARBOR CALM; MAIN STAYED GREEN ALL NIGHT.",
    "REVERT STAMP KEPT DRY ON PATROL WATCH.",
  ]);
  return {
    index: 5,
    title: "THE REVERT",
    caption,
    backdrop: "docks",
    characters: [{ id: "atlas", expression: "neutral", x: 58, y: 120, scale: 1.05 }],
    balloons: [
      { speaker: "Atlas", text: "MAIN GREEN. ALL CLEAR.", tailX: 114, tailY: 126, boxX: 122, boxY: 56, boxW: 166 },
    ],
    sourceEventIds: patrolIds,
    altTitle: "Panel 5: Quiet Patrol",
    altDescription: caption,
  };
}

function buildPanelSixSunrise(data: ReportData): ComicPanelSpec {
  const reportIds = (
    data.milestoneEventIds.reportWritten.length > 0
      ? data.milestoneEventIds.reportWritten
      : data.milestoneEventIds.shiftEnded.length > 0
        ? data.milestoneEventIds.shiftEnded
        : data.milestoneEventIds.shiftStarted
  ).slice(0, 2);
  const h = data.headline;
  const costTag = `$${h.costUsd.toFixed(2)}`;
  const statsShort = `${h.merged} MERGED · ${h.needsHuman} REVIEW · ${h.rejected} REJECT`;
  const caption = pickTemplate(data.shiftId, "p6-sun", [
    `SUNRISE EDITION: ${statsShort} · ${costTag}.`,
    `MORNING PAPER PRINTED: ${h.attempted} TRIED, ${h.merged} LANDED · ${costTag}.`,
    `DAWN OVER EGGHEAD: ${statsShort} · ${costTag}.`,
  ]);

  return {
    index: 6,
    title: "SUNRISE",
    caption,
    sfx: "EXTRA!",
    backdrop: "sunrise",
    newspaperText: `${h.merged}/${h.attempted} MERGED`,
    characters: [
      { id: "shaka", expression: "neutral", x: 46, y: 122, scale: 0.98 },
      { id: "pythagoras", expression: "neutral", x: 250, y: 122, scale: 0.98 },
    ],
    balloons: [
      { speaker: "Shaka", text: statsShort, tailX: 102, tailY: 128, boxX: 28, boxY: 52, boxW: 204 },
    ],
    sourceEventIds: reportIds,
    altTitle: "Panel 6: Sunrise",
    altDescription: caption,
  };
}

/**
 * Builds the deterministic 6-panel Sunday comic specification from `ReportData`.
 */
export function buildComicSpec(
  data: ReportData
): ComicStripSpec {
  const panels: ComicStripSpec["panels"] = [
    buildPanelOneDusk(data),
    buildPanelTwoClaim(data),
    buildPanelThreeLineup(data),
    buildPanelFourLightsOut(data),
    buildPanelFiveRevert(data),
    buildPanelSixSunrise(data),
  ];

  const allIds = Array.from(new Set(panels.flatMap((p) => p.sourceEventIds)));
  return {
    shiftId: scrubReportText(data.shiftId),
    hasSynthetic: data.hasSynthetic,
    editionDate: formatEditionDate(data.startedAt ?? data.endedAt),
    title: "THE NIGHT SHIFT",
    subtitle: "EGGHEAD NIGHTLY — SUNDAY BROADSHEET COMIC SUPPLEMENT",
    footerText: "TO BE CONTINUED...",
    allSourceEventIds: allIds,
    panels,
  };
}

/** Convenience wrapper producing `ComicStripSpec` straight from raw ledger events. */
export function buildComicSpecFromEvents(
  rawEvents: readonly LedgerEvent[],
  sonarBefore?: SonarSnapshotMetrics,
  sonarAfter?: SonarSnapshotMetrics
): ComicStripSpec {
  const data = buildReportData(rawEvents, sonarBefore, sonarAfter);
  return buildComicSpec(data);
}

function wobblyRectPath(w: number, h: number, seed: number): string {
  const rand = createPrng(seed);
  const jitter = () => Number(((rand() - 0.5) * 2.2).toFixed(1));
  const midX = Math.round(w / 2);
  const midY = Math.round(h / 2);
  return [
    `M 0 ${jitter()}`,
    `Q ${midX} ${jitter()} ${w} ${jitter()}`,
    `Q ${w + jitter()} ${midY} ${w} ${h + jitter()}`,
    `Q ${midX} ${h + jitter()} 0 ${h + jitter()}`,
    `Q ${jitter()} ${midY} 0 0 Z`,
  ].join(" ");
}

function renderBackdrop(backdrop: ComicBackdrop, pw: number, ph: number): string {
  if (backdrop === "dusk") {
    return [
      `<rect x="2" y="2" width="${pw - 4}" height="${ph - 4}" fill="url(#vp-benday-ink)" opacity="0.22"/>`,
      `<path d="M 10 ${ph - 48} L 10 ${ph - 92} L 54 ${ph - 92} L 54 ${ph - 72} L 104 ${ph - 110} L 154 ${ph - 72} L 200 ${ph - 72} L 220 ${ph - 102} L 275 ${ph - 102} L 275 ${ph - 48} Z" fill="#334e68" opacity="0.26" stroke="#24190f" stroke-width="1.2"/>`,
      `<circle cx="305" cy="64" r="16" fill="#f6efdc" stroke="#24190f" stroke-width="1.5"/>`,
    ].join("");
  }
  if (backdrop === "blackout") {
    return [
      `<rect x="2" y="2" width="${pw - 4}" height="${ph - 4}" fill="#24190f"/>`,
      `<rect x="2" y="2" width="${pw - 4}" height="${ph - 4}" fill="url(#vp-crosshatch)" opacity="0.35"/>`,
      `<path d="M 16 ${ph - 52} L 48 ${ph - 104} L 96 ${ph - 76} L 152 ${ph - 114} L 208 ${ph - 78} L 244 ${ph - 52} Z" fill="#1a120a" stroke="#5a4e3c" stroke-width="1.2"/>`,
      `<polygon points="244,122 296,122 320,218 220,218" fill="#f6efdc" opacity="0.28"/>`,
      `<ellipse cx="270" cy="118" rx="18" ry="8" fill="#e8dcbd" stroke="#24190f" stroke-width="1.6"/>`,
    ].join("");
  }
  if (backdrop === "docks") {
    return [
      `<rect x="2" y="2" width="${pw - 4}" height="${ph - 56}" fill="url(#vp-benday-red)" opacity="0.16"/>`,
      `<line x1="8" y1="${ph - 54}" x2="${pw - 8}" y2="${ph - 54}" stroke="#24190f" stroke-width="2" stroke-dasharray="6 3"/>`,
    ].join("");
  }
  if (backdrop === "sunrise") {
    return [
      `<path d="M 120 ${ph - 54} A 65 65 0 0 1 250 ${ph - 54}" fill="#84261a" opacity="0.24" stroke="#84261a" stroke-width="1.8"/>`,
      `<line x1="185" y1="${ph - 132}" x2="185" y2="${ph - 150}" stroke="#84261a" stroke-width="2"/>`,
      `<line x1="132" y1="${ph - 116}" x2="116" y2="${ph - 132}" stroke="#84261a" stroke-width="2"/>`,
      `<line x1="238" y1="${ph - 116}" x2="254" y2="${ph - 132}" stroke="#84261a" stroke-width="2"/>`,
    ].join("");
  }
  return `<rect x="2" y="2" width="${pw - 4}" height="${ph - 52}" fill="url(#vp-benday-ink)" opacity="0.12"/>`;
}

function renderSpeechBalloon(b: ComicSpeechBalloon): string {
  const lines = wrapLines(scrubReportText(b.text), 22, 3);
  const lineH = 12;
  const bh = Math.max(30, lines.length * lineH + 14);
  const bw = b.boxW;
  const cx = b.boxX + Math.round(bw / 2);
  const cy = b.boxY + bh;
  const tailLeft = Math.max(b.boxX + 12, cx - 8);
  const tailRight = Math.min(b.boxX + bw - 12, cx + 8);
  const textSvg = lines
    .map(
      (ln, idx) =>
        `<tspan x="${b.boxX + bw / 2}" dy="${idx === 0 ? 0 : lineH}">${escapeXmlText(ln)}</tspan>`
    )
    .join("");
  return [
    `<polygon points="${tailLeft},${cy - 2} ${tailRight},${cy - 2} ${b.tailX},${b.tailY}" fill="#f6efdc" stroke="#24190f" stroke-width="1.6"/>`,
    `<rect x="${b.boxX}" y="${b.boxY}" width="${bw}" height="${bh}" rx="10" fill="#f6efdc" stroke="#24190f" stroke-width="1.8"/>`,
    `<polygon points="${tailLeft + 2},${cy - 3} ${tailRight - 2},${cy - 3} ${b.tailX},${b.tailY - 4}" fill="#f6efdc"/>`,
    `<text x="${b.boxX + bw / 2}" y="${b.boxY + 16}" text-anchor="middle" font-size="10.5" font-weight="800" fill="#24190f">${textSvg}</text>`,
  ].join("");
}

function renderPanel(panel: ComicPanelSpec, x: number, y: number, shiftId: string): string {
  const pw = 368;
  const ph = 256;
  const seed = hashSeed(`${shiftId}:panel:${panel.index}`);
  const borderPath = wobblyRectPath(pw, ph, seed);
  const capLines = wrapLines(scrubReportText(panel.caption), 44, 2);

  const charsSvg = panel.characters
    .map((ch) => {
      const scale = ch.scale ?? 1;
      const w = Math.round(80 * scale);
      const h = Math.round(96 * scale);
      return `<use href="#vp-char-${ch.id}-${ch.expression}" x="${ch.x}" y="${ch.y}" width="${w}" height="${h}"/>`;
    })
    .join("");

  const balloonsSvg = panel.balloons.map(renderSpeechBalloon).join("");

  const tombstoneSvg = panel.tombstoneText
    ? `<g transform="translate(212, 134)">
        <path d="M 6 66 L 6 22 A 34 22 0 0 1 74 22 L 74 66 Z" fill="#d9cfb8" stroke="#24190f" stroke-width="2"/>
        <text x="40" y="34" text-anchor="middle" font-size="9" font-weight="900" fill="#84261a">${escapeXmlText(trimToSingleLine(panel.tombstoneText, 16))}</text>
      </g>`
    : "";

  const paperSvg = panel.newspaperText
    ? `<g transform="translate(132, 146) rotate(-5)">
        <rect x="0" y="0" width="96" height="58" fill="#f6efdc" stroke="#24190f" stroke-width="1.8"/>
        <line x1="8" y1="12" x2="88" y2="12" stroke="#84261a" stroke-width="2.5"/>
        <text x="48" y="28" text-anchor="middle" font-size="9" font-weight="900" fill="#24190f">${escapeXmlText(trimToSingleLine(panel.newspaperText, 18))}</text>
        <line x1="8" y1="38" x2="88" y2="38" stroke="#4a3520" stroke-width="1.4"/>
        <line x1="8" y1="45" x2="72" y2="45" stroke="#4a3520" stroke-width="1.4"/>
      </g>`
    : "";

  const sfxSvg = panel.sfx
    ? `<g transform="translate(292, 42) rotate(7)">
        <text x="2" y="2" text-anchor="middle" font-size="14" font-weight="900" fill="#84261a" opacity="0.55">${escapeXmlText(panel.sfx)}</text>
        <text x="0" y="0" text-anchor="middle" font-size="14" font-weight="900" fill="#f6efdc" stroke="#24190f" stroke-width="3" paint-order="stroke">${escapeXmlText(panel.sfx)}</text>
      </g>`
    : "";

  const capTextSvg = capLines
    .map(
      (ln, idx) =>
        `<tspan x="184" dy="${idx === 0 ? 0 : 12}">${escapeXmlText(ln)}</tspan>`
    )
    .join("");

  const eventIdsAttr = escapeXmlText(panel.sourceEventIds.join(","));

  return `<g class="vp-comic-panel" data-panel="${panel.index}" data-event-ids="${eventIdsAttr}" transform="translate(${x}, ${y})">
    <title>${escapeXmlText(panel.altTitle)}</title>
    <desc>${escapeXmlText(panel.altDescription)}</desc>
    <rect x="0" y="0" width="${pw}" height="${ph}" fill="#f6efdc"/>
    ${renderBackdrop(panel.backdrop, pw, ph)}
    ${tombstoneSvg}
    ${paperSvg}
    ${charsSvg}
    ${balloonsSvg}
    ${sfxSvg}
    <rect x="6" y="6" width="58" height="17" fill="#24190f"/>
    <text x="35" y="18" text-anchor="middle" font-size="9.5" font-weight="900" fill="#f6efdc">${panel.index}. ${escapeXmlText(panel.title)}</text>
    <rect x="8" y="${ph - 42}" width="${pw - 16}" height="34" fill="#e8dcbd" stroke="#24190f" stroke-width="1.8"/>
    <rect x="11" y="${ph - 39}" width="${pw - 22}" height="28" fill="none" stroke="#4a3520" stroke-width="0.9"/>
    <text x="184" y="${ph - 25}" text-anchor="middle" font-size="10" font-weight="800" fill="#24190f">${capTextSvg}</text>
    <path d="${borderPath}" fill="none" stroke="#24190f" stroke-width="2.6" stroke-linejoin="round"/>
  </g>`;
}

/**
 * Pure self-contained SVG comic strip renderer styled strictly after the vintage
 * `.mnp` Morning Newspaper (zero external URLs, zero scripts, zero foreignObject).
 */
export function renderComicSvg(
  spec: ComicStripSpec,
  options: { layout?: "3x2" | "1x6" } = {}
): string {
  const layout = options.layout ?? "3x2";
  const width = layout === "1x6" ? 412 : 1200;
  const height = layout === "1x6" ? 1760 : 776;
  const coords =
    layout === "1x6"
      ? spec.panels.map((_, idx) => ({ x: 22, y: 126 + idx * 266 }))
      : spec.panels.map((_, idx) => ({
          x: 28 + (idx % 3) * 388,
          y: 126 + Math.floor(idx / 3) * 276,
        }));

  const panelsSvg = spec.panels
    .map((p, idx) => renderPanel(p, coords[idx]!.x, coords[idx]!.y, spec.shiftId))
    .join("\n  ");

  const editionLine = escapeXmlText(
    `${spec.subtitle} • SHIFT ${spec.shiftId.toUpperCase()} • ${spec.editionDate}`
  );
  const sourcesText =
    spec.allSourceEventIds.length > 0
      ? escapeXmlText(`LEDGER PROVENANCE: ${spec.allSourceEventIds.join(" · ")}`)
      : "LEDGER PROVENANCE: NONE RECORDED";

  const watermark = spec.hasSynthetic
    ? `<g transform="translate(${width - 142}, 34) rotate(-8)">
        <rect x="0" y="0" width="118" height="28" rx="4" fill="none" stroke="#84261a" stroke-width="2.5"/>
        <text x="59" y="19" text-anchor="middle" font-size="13" font-weight="900" fill="#84261a">SIMULATED</text>
      </g>`
    : "";

  const centerX = Math.round(width / 2);
  const footerY = height - 44;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-labelledby="vp-comic-title vp-comic-desc" style="display:block;font-family:'Trebuchet MS','Arial Narrow',ui-sans-serif,sans-serif">
  <title id="vp-comic-title">THE NIGHT SHIFT — Vegapunk Shift ${escapeXmlText(spec.shiftId)} Comic Strip</title>
  <desc id="vp-comic-desc">${escapeXmlText(spec.panels.map((p) => `${p.title}: ${p.caption}`).join(" | "))}</desc>
  <defs>
    <filter id="vp-paper-grain" x="0%" y="0%" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="2" stitchTiles="stitch" result="noise"/>
      <feColorMatrix type="matrix" values="0 0 0 0 0.25 0 0 0 0 0.17 0 0 0 0 0.10 0 0 0 0.06 0" in="noise" result="tint"/>
    </filter>
    <pattern id="vp-benday-ink" width="8" height="8" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1.1" fill="#4a3520" opacity="0.45"/>
      <circle cx="6" cy="6" r="1.1" fill="#4a3520" opacity="0.45"/>
    </pattern>
    <pattern id="vp-benday-red" width="8" height="8" patternUnits="userSpaceOnUse">
      <circle cx="3" cy="3" r="1.2" fill="#84261a" opacity="0.45"/>
    </pattern>
    <pattern id="vp-crosshatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <line x1="0" y1="0" x2="0" y2="8" stroke="#5a4e3c" stroke-width="1"/>
      <line x1="0" y1="4" x2="8" y2="4" stroke="#5a4e3c" stroke-width="0.7"/>
    </pattern>
    ${renderComicMascotSymbols()}
  </defs>
  <rect x="0" y="0" width="${width}" height="${height}" fill="#e8dcbd"/>
  <rect x="8" y="8" width="${width - 16}" height="${height - 16}" fill="#f6efdc" stroke="#4a3520" stroke-width="3"/>
  <rect x="13" y="13" width="${width - 26}" height="${height - 26}" fill="none" stroke="#4a3520" stroke-width="1"/>
  <rect x="8" y="8" width="${width - 16}" height="${height - 16}" filter="url(#vp-paper-grain)" pointer-events="none"/>
  <text x="${centerX + 2}" y="58" text-anchor="middle" font-family="Georgia,'Times New Roman',serif" font-size="${layout === "1x6" ? 30 : 42}" font-weight="900" letter-spacing="2" fill="#84261a" opacity="0.5">${escapeXmlText(spec.title)}</text>
  <text x="${centerX}" y="56" text-anchor="middle" font-family="Georgia,'Times New Roman',serif" font-size="${layout === "1x6" ? 30 : 42}" font-weight="900" letter-spacing="2" fill="#24190f">${escapeXmlText(spec.title)}</text>
  <line x1="28" y1="70" x2="${width - 28}" y2="70" stroke="#4a3520" stroke-width="2.5"/>
  <line x1="28" y1="74" x2="${width - 28}" y2="74" stroke="#4a3520" stroke-width="1"/>
  <text x="${centerX}" y="94" text-anchor="middle" font-size="11.5" font-weight="800" letter-spacing="1.2" fill="#4a3520">${editionLine}</text>
  <line x1="28" y1="104" x2="${width - 28}" y2="104" stroke="#4a3520" stroke-width="2"/>
  ${watermark}
  ${panelsSvg}
  <line x1="28" y1="${footerY - 14}" x2="${width - 28}" y2="${footerY - 14}" stroke="#4a3520" stroke-width="2.5"/>
  <line x1="28" y1="${footerY - 10}" x2="${width - 28}" y2="${footerY - 10}" stroke="#4a3520" stroke-width="1"/>
  <text x="32" y="${footerY + 8}" font-size="12" font-weight="900" letter-spacing="1.5" fill="#84261a">${escapeXmlText(spec.footerText)}</text>
  <text x="${width - 32}" y="${footerY + 8}" text-anchor="end" font-size="9.5" font-weight="700" fill="#4a3520">${escapeXmlText(trimToSingleLine(sourcesText, layout === "1x6" ? 42 : 120))}</text>
</svg>`;
}
