// Metode A (Klasik): Dense Optical Flow Farneback via OpenCV.js
// Tanpa model pose/deep learning: lacak gerak piksel vertikal & horizontal dalam ROI bahu.

const OPENCV_CDN_URL = "https://docs.opencv.org/4.10.0/opencv.js";

let openCvPromise = null;

function stripEmscriptenThenable(cvObj) {
  if (cvObj && typeof cvObj.then === "function") {
    try {
      delete cvObj.then;
    } catch {
      // Abaikan jika properti then tidak bisa dihapus
    }
  }
  return cvObj;
}

function getReadyCv() {
  if (window.cv && typeof window.cv.Mat === "function") {
    return stripEmscriptenThenable(window.cv);
  }
  return null;
}

function resolveCvRuntime() {
  const readyNow = getReadyCv();
  if (readyNow) {
    return Promise.resolve(readyNow);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("Gagal memuat OpenCV.js dalam 30 detik. Periksa koneksi internet."));
      }
    }, 30000);

    const finish = (cvObj) => {
      if (settled) return;
      const clean = stripEmscriptenThenable(cvObj);
      if (!clean || typeof clean.Mat !== "function") return;
      settled = true;
      clearTimeout(timeoutId);
      window.cv = clean;
      resolve(clean);
    };

    const hookRuntime = () => {
      if (settled) return;
      const ready = getReadyCv();
      if (ready) {
        finish(ready);
        return;
      }
      if (window.cv && typeof window.cv === "object") {
        if (typeof window.cv.then === "function") {
          window.cv.then((resolved) => {
            finish(resolved || window.cv);
          });
        }
        const prevCb = window.cv.onRuntimeInitialized;
        window.cv.onRuntimeInitialized = () => {
          if (typeof prevCb === "function") prevCb();
          finish(window.cv);
        };
      }
    };

    hookRuntime();

    const poll = () => {
      if (settled) return;
      const ready = getReadyCv();
      if (ready) {
        finish(ready);
        return;
      }
      if (window.cv && typeof window.cv === "object" && !window.cv.__hookedByTracker) {
        window.cv.__hookedByTracker = true;
        hookRuntime();
      }
      setTimeout(poll, 80);
    };
    setTimeout(poll, 80);
  });
}

export function ensureOpenCV() {
  const readyNow = getReadyCv();
  if (readyNow) {
    return Promise.resolve(readyNow);
  }
  if (openCvPromise) return openCvPromise;

  openCvPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${OPENCV_CDN_URL}"]`);
    if (existing) {
      resolveCvRuntime().then(resolve).catch((err) => {
        openCvPromise = null;
        reject(err);
      });
      return;
    }

    const script = document.createElement("script");
    script.src = OPENCV_CDN_URL;
    script.async = true;
    script.onload = () => {
      resolveCvRuntime().then(resolve).catch((err) => {
        openCvPromise = null;
        reject(err);
      });
    };
    script.onerror = () => {
      openCvPromise = null;
      reject(new Error("Tidak dapat mengunduh OpenCV.js dari CDN."));
    };
    document.body.appendChild(script);
  });

  return openCvPromise;
}

export const DEFAULT_ROI = { x: 0.58, y: 0.74, w: 0.22, h: 0.22 };

export class FarnebackTracker {
  constructor() {
    this.cv = null;
    this.roi = { ...DEFAULT_ROI };
    this.prevRoi = null;
    this.prevTime = 0;
    this.position = 0;
    this.freezeUntil = 0;
  }

  async init() {
    this.cv = await ensureOpenCV();
  }

  getRoi() {
    return { ...this.roi };
  }

  setRoi(nextRoi) {
    const w = Math.max(0.08, Math.min(0.65, nextRoi.w));
    const h = Math.max(0.08, Math.min(0.65, nextRoi.h));
    const x = Math.max(0.0, Math.min(1.0 - w, nextRoi.x));
    const y = Math.max(0.0, Math.min(1.0 - h, nextRoi.y));
    this.roi = { x, y, w, h };
    this.reset(true);
  }

  resetRoi() {
    this.roi = { ...DEFAULT_ROI };
    this.reset(true);
  }

  reset(keepRoi = true) {
    if (!keepRoi) {
      this.roi = { ...DEFAULT_ROI };
    }
    if (this.prevRoi) {
      this.prevRoi.delete();
      this.prevRoi = null;
    }
    this.prevTime = 0;
    this.position = 0;
    this.freezeUntil = 0;
  }

  dispose() {
    this.reset(true);
  }

  process(procCtx, width, height, tNow, options = {}) {
    if (!this.cv || !width || !height) {
      return { ready: false, position: this.position, vxPerSec: 0, vyPerSec: 0, frozen: false, vyScaled: 0 };
    }

    const {
      maxVyPerSec = 25.0,
      maxVxPerSec = 12.5,
    } = options;

    const cv = this.cv;
    const rx = Math.max(0, Math.min(width - 16, Math.round(this.roi.x * width)));
    const ry = Math.max(0, Math.min(height - 16, Math.round(this.roi.y * height)));
    const rw = Math.max(16, Math.min(width - rx, Math.round(this.roi.w * width)));
    const rh = Math.max(16, Math.min(height - ry, Math.round(this.roi.h * height)));

    const imgData = procCtx.getImageData(rx, ry, rw, rh);

    let rgba = null;
    let gray = null;
    let resized = null;
    let blurred = null;
    let flow = null;

    try {
      rgba = cv.matFromImageData(imgData);
      gray = new cv.Mat();
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);

      resized = new cv.Mat();
      cv.resize(gray, resized, new cv.Size(96, 72), 0, 0, cv.INTER_AREA);

      blurred = new cv.Mat();
      cv.GaussianBlur(resized, blurred, new cv.Size(3, 3), 0);

      if (!this.prevRoi) {
        this.prevRoi = blurred.clone();
        this.prevTime = tNow;
        return {
          ready: false,
          position: this.position,
          vxPerSec: 0,
          vyPerSec: 0,
          frozen: false,
          vyScaled: 0,
        };
      }

      const dt = Math.max(tNow - this.prevTime, 1e-3);
      this.prevTime = tNow;

      flow = new cv.Mat();
      cv.calcOpticalFlowFarneback(this.prevRoi, blurred, flow, 0.5, 3, 15, 3, 5, 1.2, 0);

      const data = flow.data32F;
      const totalPixels = flow.rows * flow.cols;
      let sumVx = 0;
      let sumVy = 0;
      for (let i = 0; i < totalPixels; i++) {
        sumVx += data[i * 2];
        sumVy += data[i * 2 + 1];
      }

      const meanVx = sumVx / totalPixels;
      const meanVy = sumVy / totalPixels;
      const vxPerSec = meanVx / dt;
      const vyPerSec = meanVy / dt;

      if (Math.abs(vyPerSec) > maxVyPerSec || Math.abs(vxPerSec) > maxVxPerSec) {
        this.freezeUntil = tNow + 0.4;
      }

      const frozen = tNow < this.freezeUntil;
      if (!frozen) {
        this.position -= meanVy;
      }

      this.prevRoi.delete();
      this.prevRoi = blurred.clone();

      return {
        ready: true,
        position: this.position,
        vxPerSec,
        vyPerSec,
        frozen,
        vyScaled: meanVy,
      };
    } finally {
      if (rgba) rgba.delete();
      if (gray) gray.delete();
      if (resized) resized.delete();
      if (blurred) blurred.delete();
      if (flow) flow.delete();
    }
  }
}
