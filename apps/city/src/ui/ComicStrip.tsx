import { useMemo, useState } from "react";
import { buildComicSpec, renderComicSvg, type ReportData } from "@vegapunk/report";
import { exportComicSvgFile, exportComicSvgToPng } from "./comicExportShim.js";
import { renderVintageComicSvg, type VintagePanelCopy } from "./renderVintageComic.js";

export function triggerComicSvgExport(
  svg: string,
  shiftId: string,
  onExportSvg?: (svg: string, shiftId: string) => void
): void {
  if (onExportSvg) {
    onExportSvg(svg, shiftId);
    return;
  }
  exportComicSvgFile(svg, `comic-${shiftId}.svg`);
}

export async function triggerComicPngExport(
  svg: string,
  shiftId: string,
  onExportPng?: (svg: string, shiftId: string) => Promise<void> | void
): Promise<void> {
  if (onExportPng) {
    await onExportPng(svg, shiftId);
    return;
  }
  await exportComicSvgToPng(svg, `comic-${shiftId}.png`);
}

type Loose = Record<string, unknown>;
const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  const o = (v ?? {}) as Loose;
  return String(o.text ?? o.line ?? "");
};

/** Reads caption and balloon text from a spec panel; null if the panel has neither. */
export function readPanelCopy(panel: unknown): VintagePanelCopy | null {
  if (!panel || typeof panel !== "object") {
    return null;
  }
  const p = panel as Loose;
  const caption = textOf(p.caption ?? p.captionText);
  const raw = p.bubbles ?? p.balloons ?? p.dialogue ?? p.speech ?? p.bubble;
  const bubbles = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(textOf).filter(Boolean);
  return caption && bubbles.length ? { caption, bubbles } : null;
}

/**
 * Renders "THE NIGHT SHIFT" six-panel Sunday comic strip from `ReportData`,
 * in 3x2 desktop and 1x6 mobile broadsheet layouts with SVG/PNG export.
 */
export function ComicStrip({
  reportData,
  nightEdition = false,
  onExportSvg,
  onExportPng,
}: {
  reportData: ReportData;
  nightEdition?: boolean;
  onExportSvg?: (svg: string, shiftId: string) => void;
  onExportPng?: (svg: string, shiftId: string) => Promise<void> | void;
}) {
  const [exportingPng, setExportingPng] = useState(false);
  const spec = useMemo(() => buildComicSpec(reportData), [reportData]);

  const [desktopSvg, mobileSvg] = useMemo(() => {
    const panels = spec.panels.map(readPanelCopy);
    if (panels.some((p) => !p)) {
      console.warn("ComicStrip: panel text fields not found, using the plain renderer.", spec.panels[0]);
      return [renderComicSvg(spec, { layout: "3x2" }), renderComicSvg(spec, { layout: "1x6" })];
    }
    const copy = {
      panels: panels as VintagePanelCopy[],
      shiftId: spec.shiftId,
      editionDate: spec.editionDate,
      hasSynthetic: spec.hasSynthetic,
      provenance: `LEDGER PROVENANCE: ${spec.allSourceEventIds.join(" · ")}`,
    };
    return [
      renderVintageComicSvg(copy, "3x2", nightEdition),
      renderVintageComicSvg(copy, "1x6", nightEdition),
    ];
  }, [spec, nightEdition]);

  const toSrc = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const altSummary = spec.panels.map((p) => `${p.altTitle}: ${p.altDescription}`).join(" | ");

  const handlePngExport = async () => {
    setExportingPng(true);
    try {
      await triggerComicPngExport(desktopSvg, spec.shiftId, onExportPng);
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <section className="mnp-comic-wrap" id="comic" data-testid="comic-strip-section">
      <div className="bar">
        <h2>SUNDAY FUNNIES: THE NIGHT SHIFT</h2>
        <span>
          {spec.hasSynthetic ? "SIMULATED • " : ""}6 PANELS • {spec.shiftId.toUpperCase()}
        </span>
      </div>
      <div className="mnp-comic-toolbar">
        <span className="mnp-comic-meta">
          {nightEdition ? "MIDNIGHT BROADSHEET INK EDITION" : "VINTAGE BROADSHEET INK EDITION"} (
          {spec.editionDate})
        </span>
        <div className="row" style={{ marginTop: 0 }}>
          <button type="button" className="dark" data-testid="comic-export-svg" onClick={() => triggerComicSvgExport(desktopSvg, spec.shiftId, onExportSvg)}>
            EXPORT SVG
          </button>
          <button type="button" className="dark" data-testid="comic-export-png" disabled={exportingPng} onClick={() => void handlePngExport()}>
            {exportingPng ? "EXPORTING PNG..." : "EXPORT PNG (2400×1600)"}
          </button>
        </div>
      </div>
      <div className="mnp-comic-frame">
        <img src={toSrc(desktopSvg)} alt={altSummary} className="mnp-comic-img mnp-comic-desktop" data-testid="comic-img-desktop" />
        <img src={toSrc(mobileSvg)} alt={altSummary} className="mnp-comic-img mnp-comic-mobile" data-testid="comic-img-mobile" />
      </div>
      <div className="mnp-comic-sources" data-testid="comic-provenance">
        <b>SOURCE EVENT IDS:</b>{" "}
        {spec.allSourceEventIds.length > 0 ? spec.allSourceEventIds.join(" · ") : "NONE RECORDED"}
      </div>
    </section>
  );
}
