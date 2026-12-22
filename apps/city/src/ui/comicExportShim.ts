/**
 * Thin browser-only DOM & Canvas helpers for downloading comic SVG and 2400x1600 PNG files.
 */
function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportComicSvgFile(svg: string, fileName: string): void {
  if (typeof document === "undefined") {
    return;
  }
  download(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), fileName);
}

export async function exportComicSvgToPng(svg: string, fileName: string): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to rasterize comic SVG."));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });

  const canvas = document.createElement("canvas");
  canvas.width = 2400;
  canvas.height = 1600;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  ctx.fillStyle = "#e8dcbd";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Keep the strip's proportions and centre it on the paper.
  const scale = img.width && img.height ? Math.min(2400 / img.width, 1600 / img.height) : 0;
  const w = scale ? img.width * scale : 2400;
  const h = scale ? img.height * scale : 1600;
  ctx.drawImage(img, (2400 - w) / 2, (1600 - h) / 2, w, h);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
  if (blob) {
    download(blob, fileName);
  }
}
