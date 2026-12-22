import { useMemo, useState } from "react";
import {
  buildComicSpec,
  renderComicSvg,
  type ReportData,
} from "@vegapunk/report";
import { exportComicSvgFile, exportComicSvgToPng } from "./comicExportShim.js";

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

/**
 * Renders "THE NIGHT SHIFT" six-panel Sunday comic strip client-side from `ReportData`,
 * switching cleanly between 3x2 desktop and 1x6 mobile broadsheet layouts with SVG/PNG export.
 */
export function ComicStrip({
  reportData,
  onExportSvg,
  onExportPng,
}: {
  reportData: ReportData;
  onExportSvg?: (svg: string, shiftId: string) => void;
  onExportPng?: (svg: string, shiftId: string) => Promise<void> | void;
}) {
  const [exportingPng, setExportingPng] = useState(false);

  const spec = useMemo(() => buildComicSpec(reportData), [reportData]);
  const desktopSvg = useMemo(() => renderComicSvg(spec, { layout: "3x2" }), [spec]);
  const mobileSvg = useMemo(() => renderComicSvg(spec, { layout: "1x6" }), [spec]);

  const desktopSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(desktopSvg)}`;
  const mobileSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(mobileSvg)}`;
  const altSummary = spec.panels.map((p) => `${p.altTitle}: ${p.altDescription}`).join(" | ");

  const handleSvgExport = () => {
    triggerComicSvgExport(desktopSvg, spec.shiftId, onExportSvg);
  };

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
          {spec.hasSynthetic ? "SIMULATED • " : ""}
          6 PANELS • {spec.shiftId.toUpperCase()}
        </span>
      </div>
      <div className="mnp-comic-toolbar">
        <span className="mnp-comic-meta">
          VINTAGE BROADSHEET INK EDITION ({spec.editionDate})
        </span>
        <div className="row" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="dark"
            data-testid="comic-export-svg"
            onClick={handleSvgExport}
          >
            EXPORT SVG
          </button>
          <button
            type="button"
            className="dark"
            data-testid="comic-export-png"
            disabled={exportingPng}
            onClick={() => void handlePngExport()}
          >
            {exportingPng ? "EXPORTING PNG..." : "EXPORT PNG (2400×1600)"}
          </button>
        </div>
      </div>
      <div className="mnp-comic-frame">
        <img
          src={desktopSrc}
          alt={altSummary}
          className="mnp-comic-img mnp-comic-desktop"
          data-testid="comic-img-desktop"
        />
        <img
          src={mobileSrc}
          alt={altSummary}
          className="mnp-comic-img mnp-comic-mobile"
          data-testid="comic-img-mobile"
        />
      </div>
      <div className="mnp-comic-sources" data-testid="comic-provenance">
        <b>SOURCE EVENT IDS:</b>{" "}
        {spec.allSourceEventIds.length > 0 ? spec.allSourceEventIds.join(" · ") : "NONE RECORDED"}
      </div>
    </section>
  );
}
