// Canvas renderer untuk sinyal mentah dan sinyal terfilter (area fill + kurva halus)
// Membaca CSS custom properties aktif agar kontras di tema terang & gelap tetap terjaga.

let cachedPalette = null;
let canvasSizeCache = new WeakMap();

export function invalidateChartCache() {
  cachedPalette = null;
  canvasSizeCache = new WeakMap();
}

function readPalette() {
  if (cachedPalette) return cachedPalette;
  const s = getComputedStyle(document.documentElement);
  const get = (name, fallback) => s.getPropertyValue(name).trim() || fallback;
  cachedPalette = {
    bg: get("--surface", "#FFFFFF"),
    surface2: get("--surface-2", "#EFE5D6"),
    text: get("--text", "#2A1E19"),
    muted: get("--muted", "#5A4539"),
    border: get("--border", "#7F6656"),
    raw: get("--trace-raw", "#8F572B"),
    filtered: get("--accent", "#5A392B"),
    fillTop: get("--trace-fill-top", "rgba(90, 57, 43, 0.24)"),
    fillBottom: get("--trace-fill-bottom", "rgba(90, 57, 43, 0.02)"),
    peak: get("--trace-peak", "#B42318"),
    thr: get("--trace-thr", "#9A4D16"),
    freezeFill: get("--trace-freeze", "rgba(180, 35, 24, 0.14)"),
  };
  return cachedPalette;
}

function sizeCanvas(canvas) {
  let cached = canvasSizeCache.get(canvas);
  if (!cached) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(220, Math.round(rect.width));
    const h = Math.max(72, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    cached = { w, h, dpr };
    canvasSizeCache.set(canvas, cached);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(cached.dpr, 0, 0, cached.dpr, 0, 0);
  return { ctx, w: cached.w, h: cached.h };
}

export function renderRawChart(canvas, times, values, freezeFlags, emptyMessage) {
  const { ctx, w, h } = sizeCanvas(canvas);
  const pal = readPalette();

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  if (!values || values.length < 2) {
    ctx.fillStyle = pal.muted;
    ctx.font = '500 12px "IBM Plex Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(emptyMessage || "Aktifkan kamera untuk merekam sinyal mentah.", w / 2, h / 2);
    return;
  }

  const pad = { left: 40, right: 12, top: 8, bottom: 18 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] < minV) minV = values[i];
    if (values[i] > maxV) maxV = values[i];
  }
  if (maxV - minV < 1e-4) {
    minV -= 0.5;
    maxV += 0.5;
  } else {
    const margin = (maxV - minV) * 0.1;
    minV -= margin;
    maxV += margin;
  }

  const t0 = times[0];
  const tSpan = Math.max(times[times.length - 1] - t0, 1.0);
  const toX = (i) => pad.left + ((times[i] - t0) / tSpan) * plotW;
  const toY = (v) => pad.top + plotH - ((v - minV) / (maxV - minV)) * plotH;

  ctx.fillStyle = pal.freezeFill;
  for (let i = 0; i < values.length; i++) {
    if (freezeFlags[i] > 0.2) {
      const x1 = toX(i);
      const x2 = i + 1 < values.length ? toX(i + 1) : x1 + 4;
      ctx.fillRect(x1, pad.top, Math.max(2, x2 - x1), plotH);
    }
  }

  if (minV < 0 && maxV > 0) {
    const y0 = toY(0);
    ctx.strokeStyle = pal.surface2;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad.left, y0);
    ctx.lineTo(w - pad.right, y0);
    ctx.stroke();
  }

  ctx.fillStyle = pal.muted;
  ctx.font = '10px "IBM Plex Mono", monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(maxV.toFixed(1), pad.left - 5, pad.top);
  ctx.textBaseline = "bottom";
  ctx.fillText(minV.toFixed(1), pad.left - 5, pad.top + plotH);

  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(`-${tSpan.toFixed(0)} dtk`, pad.left, pad.top + plotH + 3);
  ctx.textAlign = "right";
  ctx.fillText("Sekarang", w - pad.right, pad.top + plotH + 3);

  ctx.strokeStyle = pal.raw;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (let i = 0; i < values.length; i++) {
    const x = toX(i);
    const y = toY(values[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

export function renderFilteredChart(canvas, analysis, emptyMessage) {
  const { ctx, w, h } = sizeCanvas(canvas);
  const pal = readPalette();

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  if (!analysis || !analysis.ready || !analysis.processed.length) {
    ctx.fillStyle = pal.muted;
    ctx.font = '500 12px "IBM Plex Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const dur = analysis ? analysis.duration : 0;
    const msg = dur > 0
      ? `Mengumpulkan sampel awal (${dur.toFixed(1)} / 3.0 dtk)...`
      : (emptyMessage || "Menunggu sinyal stabil untuk preprocessing.");
    ctx.fillText(msg, w / 2, h / 2);
    return;
  }

  const { processed, freezeMask, peaks, heightThr, tGrid } = analysis;
  const n = processed.length;
  const pad = { left: 40, right: 12, top: 10, bottom: 20 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  let maxAbs = Math.max(heightThr * 1.5, 0.5);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(processed[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const minV = -maxAbs;
  const maxV = maxAbs;

  const toX = (i) => pad.left + (i / (n - 1)) * plotW;
  const toY = (v) => pad.top + plotH - ((v - minV) / (maxV - minV)) * plotH;

  // Zona freeze (gerak besar diabaikan)
  ctx.fillStyle = pal.freezeFill;
  const stepW = Math.max(2, plotW / (n - 1));
  for (let i = 0; i < n; i++) {
    if (freezeMask[i]) {
      ctx.fillRect(toX(i) - stepW * 0.5, pad.top, stepW + 1, plotH);
    }
  }

  // Garis nol tengah
  const yZero = toY(0);
  ctx.strokeStyle = pal.surface2;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad.left, yZero);
  ctx.lineTo(w - pad.right, yZero);
  ctx.stroke();

  // Area fill gradien di bawah kurva bersih terhadap garis nol
  const areaGrad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
  areaGrad.addColorStop(0, pal.fillTop);
  areaGrad.addColorStop(0.5, pal.fillBottom);
  areaGrad.addColorStop(1, pal.fillTop);
  ctx.fillStyle = areaGrad;
  ctx.beginPath();
  ctx.moveTo(toX(0), yZero);
  for (let i = 0; i < n; i++) {
    ctx.lineTo(toX(i), toY(processed[i]));
  }
  ctx.lineTo(toX(n - 1), yZero);
  ctx.closePath();
  ctx.fill();

  // Garis threshold (heightThr)
  if (heightThr < maxV) {
    const yThr = toY(heightThr);
    ctx.save();
    ctx.strokeStyle = pal.thr;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.left, yThr);
    ctx.lineTo(w - pad.right, yThr);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = pal.thr;
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(`thr ${heightThr.toFixed(2)}`, w - pad.right - 2, Math.max(pad.top + 11, yThr - 2));
  }

  // Label sumbu Y & X
  ctx.fillStyle = pal.muted;
  ctx.font = '10px "IBM Plex Mono", monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(`+${maxV.toFixed(1)}`, pad.left - 5, pad.top);
  ctx.textBaseline = "bottom";
  ctx.fillText(`-${maxV.toFixed(1)}`, pad.left - 5, pad.top + plotH);

  const span = tGrid[tGrid.length - 1] - tGrid[0];
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(`-${span.toFixed(0)} dtk`, pad.left, pad.top + plotH + 4);
  ctx.textAlign = "right";
  ctx.fillText("Sekarang", w - pad.right, pad.top + plotH + 4);

  // Kurva sinyal bersih
  ctx.strokeStyle = pal.filtered;
  ctx.lineWidth = 2.25;
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = toX(i);
    const y = toY(processed[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Titik puncak napas valid
  ctx.fillStyle = pal.peak;
  for (let k = 0; k < peaks.length; k++) {
    const idx = peaks[k];
    if (idx < 0 || idx >= n) continue;
    const px = toX(idx);
    const py = toY(processed[idx]);
    ctx.beginPath();
    ctx.arc(px, py, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function dataUrlToPngBlob(dataUrl) {
  const parts = dataUrl.split(",");
  const byteString = atob(parts[1]);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) {
    bytes[i] = byteString.charCodeAt(i);
  }
  return new Blob([bytes], { type: "image/png" });
}

export function exportComparisonPng(rawCanvas, filteredCanvas, meta) {
  const pal = readPalette();
  const out = document.createElement("canvas");
  const w = 1040;
  const h = 640;
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = pal.text;
  ctx.font = '700 20px "IBM Plex Sans", sans-serif';
  ctx.fillText("Perbandingan Sinyal Napas (Sebelum vs Sesudah Preprocessing)", 28, 32);

  ctx.fillStyle = pal.muted;
  ctx.font = '13px "IBM Plex Mono", monospace';
  ctx.fillText(`Metode: ${meta.methodLabel} | Filter: ${meta.filterLabel}`, 28, 54);
  ctx.fillText(
    `Laju Napas: ${meta.bpmPeak} napas/mnt | Counter Napas: ${meta.count} (${meta.elapsed})`,
    28,
    72
  );

  ctx.fillStyle = pal.text;
  ctx.font = '600 14px "IBM Plex Sans", sans-serif';
  ctx.fillText("1. Sinyal Mentah (Posisi Vertikal Bahu)", 28, 104);
  if (rawCanvas.width > 0 && rawCanvas.height > 0) {
    ctx.drawImage(rawCanvas, 28, 114, w - 56, 228);
  }
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(28, 114, w - 56, 228);

  ctx.fillText(`2. Setelah Preprocessing (${meta.filterLabel})`, 28, 372);
  if (filteredCanvas.width > 0 && filteredCanvas.height > 0) {
    ctx.drawImage(filteredCanvas, 28, 382, w - 56, 232);
  }
  ctx.strokeRect(28, 382, w - 56, 232);

  const filename = `respirasi_${meta.methodKey}_${Date.now()}.png`;
  const blob = dataUrlToPngBlob(out.toDataURL("image/png"));
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return filename;
}
