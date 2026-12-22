export type ComicCharacterId =
  | "shaka"
  | "edison"
  | "pythagoras"
  | "lilith"
  | "york"
  | "atlas";

export type ComicExpression = "neutral" | "alarmed";

function mouthPath(expr: ComicExpression, cx: number, cy: number): string {
  if (expr === "alarmed") {
    return `<ellipse cx="${cx}" cy="${cy + 2}" rx="5" ry="4" fill="#84261a" stroke="#24190f" stroke-width="1.5"/>`;
  }
  return `<path d="M ${cx - 6} ${cy} Q ${cx} ${cy + 5} ${cx + 6} ${cy}" fill="none" stroke="#24190f" stroke-width="1.8" stroke-linecap="round"/>`;
}

function buildShakaSymbol(expr: ComicExpression): string {
  const id = `vp-char-shaka-${expr}`;
  const brows =
    expr === "alarmed"
      ? `<path d="M 30 27 L 38 30 M 50 27 L 42 30" stroke="#84261a" stroke-width="2.2" stroke-linecap="round"/>`
      : `<line x1="31" y1="30" x2="49" y2="30" stroke="#f6efdc" stroke-width="2" stroke-linecap="round"/>`;
  return `<symbol id="${id}" viewBox="0 0 80 96">
    <title>Shaka calm coordinator with clipboard</title>
    <path d="M 24 88 L 28 52 L 52 52 L 56 88 Z" fill="#334e68" stroke="#24190f" stroke-width="2.2"/>
    <circle cx="40" cy="31" r="16" fill="#24190f" stroke="#24190f" stroke-width="2"/>
    <rect x="27" y="24" width="26" height="12" rx="4" fill="#4a3520" stroke="#f6efdc" stroke-width="1.3"/>
    ${brows}
    <rect x="49" y="54" width="18" height="24" rx="2" fill="#f6efdc" stroke="#24190f" stroke-width="1.8"/>
    <rect x="54" y="51" width="8" height="4" fill="#84261a" stroke="#24190f" stroke-width="1.2"/>
    <line x1="52" y1="60" x2="64" y2="60" stroke="#4a3520" stroke-width="1.4"/>
    <line x1="52" y1="65" x2="64" y2="65" stroke="#4a3520" stroke-width="1.4"/>
    <line x1="52" y1="70" x2="61" y2="70" stroke="#4a3520" stroke-width="1.4"/>
  </symbol>`;
}

function buildEdisonSymbol(expr: ComicExpression): string {
  const id = `vp-char-edison-${expr}`;
  const bulbGlow = expr === "alarmed" ? "#84261a" : "#e8dcbd";
  const grin =
    expr === "alarmed"
      ? `<path d="M 32 41 L 48 41 L 46 47 L 34 47 Z" fill="#f6efdc" stroke="#24190f" stroke-width="1.6"/>`
      : `<path d="M 30 39 Q 40 49 50 39 Z" fill="#f6efdc" stroke="#24190f" stroke-width="1.8"/>`;
  return `<symbol id="${id}" viewBox="0 0 80 96">
    <title>Edison inventor with goggles and lightbulb</title>
    <line x1="40" y1="12" x2="40" y2="19" stroke="#24190f" stroke-width="2"/>
    <circle cx="40" cy="9" r="5" fill="${bulbGlow}" stroke="#24190f" stroke-width="1.8"/>
    <path d="M 30 5 L 26 2 M 50 5 L 54 2 M 40 1 L 40 3" stroke="#84261a" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M 24 88 L 28 53 L 52 53 L 56 88 Z" fill="#2d482a" stroke="#24190f" stroke-width="2.2"/>
    <circle cx="40" cy="34" r="15" fill="#f6efdc" stroke="#24190f" stroke-width="2.2"/>
    <circle cx="34" cy="31" r="6" fill="#d9cfb8" stroke="#24190f" stroke-width="1.8"/>
    <circle cx="46" cy="31" r="6" fill="#d9cfb8" stroke="#24190f" stroke-width="1.8"/>
    <circle cx="34" cy="31" r="2" fill="#24190f"/>
    <circle cx="46" cy="31" r="2" fill="#24190f"/>
    ${grin}
  </symbol>`;
}

function buildPythagorasSymbol(expr: ComicExpression): string {
  const id = `vp-char-pythagoras-${expr}`;
  const eye =
    expr === "alarmed"
      ? `<circle cx="40" cy="31" r="6.5" fill="#f6efdc" stroke="#84261a" stroke-width="2"/><circle cx="40" cy="31" r="2" fill="#84261a"/>`
      : `<rect x="33" y="29" width="14" height="4" fill="#24190f"/><circle cx="40" cy="31" r="2" fill="#f6efdc"/>`;
  return `<symbol id="${id}" viewBox="0 0 80 96">
    <title>Pythagoras verifier with ruler and magnifier</title>
    <rect x="25" y="50" width="30" height="38" rx="4" fill="#e8dcbd" stroke="#24190f" stroke-width="2.2"/>
    <circle cx="40" cy="32" r="16" fill="#cdb185" stroke="#24190f" stroke-width="2.2"/>
    ${eye}
    <rect x="13" y="45" width="7" height="34" fill="#f6efdc" stroke="#24190f" stroke-width="1.6"/>
    <line x1="13" y1="53" x2="17" y2="53" stroke="#24190f" stroke-width="1.3"/>
    <line x1="13" y1="61" x2="17" y2="61" stroke="#24190f" stroke-width="1.3"/>
    <line x1="13" y1="69" x2="17" y2="69" stroke="#24190f" stroke-width="1.3"/>
    <circle cx="62" cy="57" r="7" fill="#f6efdc" stroke="#24190f" stroke-width="2"/>
    <line x1="67" y1="62" x2="73" y2="70" stroke="#24190f" stroke-width="2.4" stroke-linecap="round"/>
  </symbol>`;
}

function buildLilithSymbol(expr: ComicExpression): string {
  const id = `vp-char-lilith-${expr}`;
  const glint = expr === "alarmed" ? 2.8 : 2;
  return `<symbol id="${id}" viewBox="0 0 80 96">
    <title>Lilith hooded red-team inspector with lens</title>
    <path d="M 20 88 L 27 46 L 53 46 L 60 88 Z" fill="#24190f" stroke="#24190f" stroke-width="2"/>
    <path d="M 22 47 Q 40 8 58 47 Z" fill="#4a3520" stroke="#24190f" stroke-width="2.2"/>
    <circle cx="40" cy="36" r="11" fill="#f6efdc" stroke="#24190f" stroke-width="1.8"/>
    <circle cx="36" cy="34" r="${glint}" fill="#84261a"/>
    <circle cx="44" cy="34" r="${glint}" fill="#84261a"/>
    ${mouthPath(expr, 40, 41)}
    <circle cx="62" cy="56" r="8" fill="#d9cfb8" stroke="#84261a" stroke-width="2"/>
    <line x1="56" y1="62" x2="50" y2="71" stroke="#24190f" stroke-width="2.4" stroke-linecap="round"/>
  </symbol>`;
}

function buildYorkSymbol(expr: ComicExpression): string {
  const id = `vp-char-york-${expr}`;
  const eyes =
    expr === "alarmed"
      ? `<circle cx="35" cy="31" r="3" fill="#f6efdc" stroke="#24190f" stroke-width="1.5"/><circle cx="45" cy="31" r="3" fill="#f6efdc" stroke="#24190f" stroke-width="1.5"/>`
      : `<circle cx="35" cy="31" r="2" fill="#24190f"/><circle cx="45" cy="31" r="2" fill="#24190f"/>`;
  return `<symbol id="${id}" viewBox="0 0 80 96">
    <title>York accountant with coin purse and calculator</title>
    <ellipse cx="40" cy="69" rx="19" ry="20" fill="#e8dcbd" stroke="#24190f" stroke-width="2.2"/>
    <circle cx="40" cy="33" r="14" fill="#f6efdc" stroke="#24190f" stroke-width="2.2"/>
    ${eyes}
    ${mouthPath(expr, 40, 39)}
    <circle cx="19" cy="66" r="8" fill="#cdb185" stroke="#24190f" stroke-width="1.8"/>
    <text x="19" y="70" text-anchor="middle" font-size="10" font-weight="900" fill="#24190f">$</text>
    <rect x="53" y="57" width="14" height="19" rx="2" fill="#334e68" stroke="#24190f" stroke-width="1.8"/>
    <rect x="55" y="60" width="10" height="5" fill="#f6efdc"/>
  </symbol>`;
}

function buildAtlasSymbol(expr: ComicExpression): string {
  const id = `vp-char-atlas-${expr}`;
  return `<symbol id="${id}" viewBox="0 0 80 96">
    <title>Atlas broad-shouldered enforcer with REVERT stamp</title>
    <path d="M 16 88 L 19 48 L 61 48 L 64 88 Z" fill="#84261a" stroke="#24190f" stroke-width="2.4"/>
    <rect x="29" y="21" width="22" height="24" rx="5" fill="#f6efdc" stroke="#24190f" stroke-width="2.2"/>
    <rect x="32" y="28" width="16" height="5" fill="#24190f"/>
    ${mouthPath(expr, 40, 38)}
    <rect x="53" y="56" width="21" height="10" fill="#4a3520" stroke="#24190f" stroke-width="1.8"/>
    <rect x="55" y="66" width="17" height="5" fill="#84261a" stroke="#24190f" stroke-width="1.4"/>
    <text x="63" y="63" text-anchor="middle" font-size="6" font-weight="900" fill="#f6efdc">REV</text>
  </symbol>`;
}

/** Emits all twelve reusable SVG `<symbol>` mascot glyphs for the six satellites. */
export function renderComicMascotSymbols(): string {
  return [
    buildShakaSymbol("neutral"),
    buildShakaSymbol("alarmed"),
    buildEdisonSymbol("neutral"),
    buildEdisonSymbol("alarmed"),
    buildPythagorasSymbol("neutral"),
    buildPythagorasSymbol("alarmed"),
    buildLilithSymbol("neutral"),
    buildLilithSymbol("alarmed"),
    buildYorkSymbol("neutral"),
    buildYorkSymbol("alarmed"),
    buildAtlasSymbol("neutral"),
    buildAtlasSymbol("alarmed"),
  ].join("\n    ");
}
