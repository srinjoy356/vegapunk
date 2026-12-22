import { COMIC_ART } from "./comicArt.js";

export interface VintagePanelCopy {
  caption: string;
  bubbles: string[];
}

export interface VintageComicCopy {
  panels: VintagePanelCopy[];
  shiftId: string;
  editionDate: string;
  provenance: string;
  hasSynthetic?: boolean;
}

type Box = readonly [x: number, y: number, w: number, h: number];
/** Balloon positions, matched to the artwork (panel coordinates, 404x280). */
const BALLOONS: readonly (readonly Box[])[] = [
  [[106, 60, 181, 45]],
  [[22, 58, 164, 37], [199, 58, 164, 37]],
  [[115, 56, 198, 47]],
  [[25, 58, 125, 38], [180, 57, 169, 40]],
  [[126, 56, 185, 38]],
  [[32, 54, 220, 44]],
];

const esc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function textBlock(text: string, [x, y, w, h]: Box, size = 12, fill = "#1d150d"): string {
  const max = Math.floor(w / (size * 0.55));
  const lines: string[] = [""];
  for (const word of text.trim().split(/\s+/)) {
    const next = `${lines[lines.length - 1]} ${word}`.trim();
    if (next.length <= max || !lines[lines.length - 1]) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  const fits = lines.length * size * 1.2 <= h - 4 && lines.every((l) => l.length <= max);
  if (!fits && size > 7) return textBlock(text, [x, y, w, h], size - 0.5, fill);
  const top = y + h / 2 - ((lines.length - 1) * size * 1.2) / 2 + size * 0.35;
  return lines
    .map(
      (l, i) =>
        `<text x="${x + w / 2}" y="${top + i * size * 1.2}" font-size="${size}" text-anchor="middle" fill="${fill}">${esc(l)}</text>`
    )
    .join("");
}

function panel(i: number, copy: VintagePanelCopy, all: VintagePanelCopy[], night: boolean): string {
  const balloons = BALLOONS[i]!
    .map(([x, y, w, h], b) =>
      copy.bubbles[b]
        ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${i === 5 ? 14 : 11}" fill="${night ? "#efe7d2" : "#fdf8ea"}" stroke="#1d150d" stroke-width="1.6"/>${textBlock(copy.bubbles[b]!, [x, y, w, h], 11.5, "#1d150d")}`
        : ""
    )
    .join("");
  let props = "";
  if (i === 4) {
    const key = /AaK[A-Za-z0-9_-]{1,32}/.exec(copy.caption)?.[0];
    props = `<rect x="244" y="156" width="74" height="34" fill="#bdbcae"/>${textBlock(key ? `R.I.P. ${key.slice(0, 8)}…` : "R.I.P.", [244, 156, 74, 34], 11, "#1d150d")}`;
  }
  if (i === 5) {
    const merged = /(\d{1,6})\s{0,4}MERGED/i.exec(copy.caption)?.[1];
    const tried = /(\d{1,6})\s{0,4}CANDIDATES/i.exec(all[0]?.caption ?? "")?.[1];
    const label = merged ? `${merged}${tried ? `/${tried}` : ""} MERGED` : "EXTRA";
    props = `<g transform="rotate(-2.8 195 171)"><rect x="145" y="160" width="100" height="23" rx="1" fill="#ebe1c5"/>${textBlock(label, [145, 160, 100, 23], 10.5, "#1d150d")}</g>`;
  }
  const capFill = night ? "#151e30" : "#f6eed6";
  const capStroke = night ? "#94a3b8" : "#1d150d";
  const capText = night ? "#e5dec9" : "#1d150d";
  const frameBorder = night ? `<rect x="0" y="0" width="404" height="280" fill="none" stroke="#64748b" stroke-width="1.5"/>` : "";
  return `<image href="${COMIC_ART[i]}" width="404" height="280" opacity="${night ? "0.92" : "1"}"/>${frameBorder}${balloons}${props}<rect x="11" y="231" width="382" height="42" fill="${capFill}" stroke="${capStroke}" stroke-width="1.6"/><rect x="14" y="234" width="376" height="36" fill="none" stroke="${capStroke}" stroke-width=".8"/>${textBlock(copy.caption, [14, 234, 376, 36], 11, capText)}`;
}

export function renderVintageComicSvg(
  copy: VintageComicCopy,
  layout: "3x2" | "1x6",
  nightEdition = false
): string {
  const wide = layout === "3x2";
  const width = wide ? 1344 : 448;
  const height = wide ? 776 : 150 + 6 * 296 + 50;
  const cx = width / 2;
  const ink = nightEdition ? "#e5dec9" : "#1d150d";
  const borderStroke = nightEdition ? "#94a3b8" : "#3a2b1c";
  const gradInner = nightEdition ? "#1e293b" : "#f4ecd6";
  const gradOuter = nightEdition ? "#0f172a" : "#dcc99f";
  const shadowInk = nightEdition ? "#38bdf8" : "#9c6b5a";
  const accentInk = nightEdition ? "#f87171" : "#7b2d20";
  const stampInk = nightEdition ? "#f87171" : "#84261a";

  const panels = copy.panels
    .slice(0, 6)
    .map((p, i) => {
      const x = wide ? 52 + (i % 3) * 422.5 : 22;
      const y = wide ? 147 + Math.floor(i / 3) * 300 : 135 + i * 296;
      return `<g transform="translate(${x} ${y})">${panel(i, p, copy.panels, nightEdition)}</g>`;
    })
    .join("");
  const rules = (y: number) =>
    `<path d="M${wide ? 52 : 22} ${y}H${width - (wide ? 44 : 22)}" stroke="${borderStroke}" stroke-width="2.5"/><path d="M${wide ? 52 : 22} ${y + 5}H${width - (wide ? 44 : 22)}" stroke="${borderStroke}"/>`;
  const sub = `SHIFT ${copy.shiftId.replace(/^shift\s*/i, "").toUpperCase()} • ${copy.editionDate}`;
  const stamp = copy.hasSynthetic
    ? `<g transform="translate(${width - 148}, 34) rotate(-8)"><rect x="0" y="0" width="118" height="28" rx="4" fill="none" stroke="${stampInk}" stroke-width="2.5"/><text x="59" y="19" text-anchor="middle" font-size="13" font-weight="900" fill="${stampInk}">SIMULATED</text></g>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'Trebuchet MS','Oswald',sans-serif" font-weight="700" fill="${ink}">
<defs><radialGradient id="p" r=".75"><stop offset=".55" stop-color="${gradInner}"/><stop offset="1" stop-color="${gradOuter}"/></radialGradient></defs>
<rect width="${width}" height="${height}" fill="url(#p)"/>
<g fill="none" stroke="${borderStroke}"><rect x="8" y="8" width="${width - 16}" height="${height - 36}" stroke-width="1"/><rect x="18" y="18" width="${width - 36}" height="${height - 56}" stroke-width="3"/><rect x="24" y="24" width="${width - 48}" height="${height - 68}" stroke-width=".8" opacity="${wide ? 0.7 : 0}"/></g>
<g font-family="'Playfair Display',Georgia,serif" font-weight="900" font-size="${wide ? 52 : 38}" text-anchor="middle"><text x="${cx + 2.5}" y="${wide ? 74 : 72}" fill="${shadowInk}" opacity="${nightEdition ? "0.45" : "1"}">THE NIGHT SHIFT</text><text x="${cx}" y="${wide ? 72 : 70}">THE NIGHT SHIFT</text></g>
${rules(84)}
<text x="${cx}" y="114" font-size="${wide ? 15 : 10}" letter-spacing="${wide ? 1.4 : 0.4}" text-anchor="middle">${esc(wide ? `EGGHEAD NIGHTLY — SUNDAY BROADSHEET COMIC SUPPLEMENT • ${sub}` : sub)}</text>
${rules(wide ? 126 : 122)}
${stamp}
${panels}
<text x="${wide ? 56 : 28}" y="${height - 9}" font-size="13" letter-spacing="2" fill="${accentInk}">TO BE CONTINUED...</text>
${wide ? `<text x="${width - 46}" y="${height - 9}" font-size="11" font-weight="400" text-anchor="end">${esc(copy.provenance.slice(0, 120))}</text>` : ""}
</svg>`;
}
