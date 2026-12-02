// Metode B (Hybrid Pose 1/5 + Lucas-Kanade):
// Deteksi bahu kiri (11) & bahu kanan (12) oleh MediaPipe hanya tiap 5 frame,
// sementara 4 frame sisanya (dan pergeseran antar-frame) dilacak OpenCV Lucas-Kanade.
// Noise jauh lebih rendah saat diam serta tahan pergeseran besar seketika.

import { ensureOpenCV } from "./tracker-farneback.js";

const VISION_BUNDLE_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";
const WASM_ROOT_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const MODEL_ASSET_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

const DETECT_INTERVAL = 5;
const TRACK_W = 320;
const TRACK_H = 240;

let poseInitPromise = null;

async function createPoseLandmarker() {
  const vision = await import(VISION_BUNDLE_URL);
  const { FilesetResolver, PoseLandmarker } = vision;
  const fileset = await FilesetResolver.forVisionTasks(WASM_ROOT_URL);

  try {
    return await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: MODEL_ASSET_URL,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  } catch {
    return await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: MODEL_ASSET_URL,
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }
}

function trimmedMean(arr) {
  const n = arr.length;
  if (!n) return 0;
  const sorted = Float64Array.from(arr).sort();
  const k = Math.floor(n * 0.2);
  const start = n - 2 * k >= 1 ? k : 0;
  const end = n - 2 * k >= 1 ? n - k : n;
  let sum = 0;
  for (let i = start; i < end; i++) {
    sum += sorted[i];
  }
  return sum / (end - start);
}

export class PoseTracker {
  constructor() {
    this.landmarker = null;
    this.cv = null;

    this.trackCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
    if (this.trackCanvas) {
      this.trackCanvas.width = TRACK_W;
      this.trackCanvas.height = TRACK_H;
      this.trackCtx = this.trackCanvas.getContext("2d", { willReadFrequently: true });
    } else {
      this.trackCtx = null;
    }

    this.prevGray = null;
    this.trackPoints = [];
    this.trackLeft = null;
    this.trackRight = null;
    this.emaWidthPx = null;
    this.frameCount = 0;
    this.detectCount = 0;
    this.lastTimestampMs = -1;
    this.prevTime = 0;
    this.emaVx = 0;
    this.emaVy = 0;
    this.emaScale = 0;
    this.emaTilt = 0;
    this.position = 0;
    this.freezeUntil = 0;
  }

  isReady() {
    return Boolean(this.landmarker && this.cv);
  }

  async init() {
    if (this.isReady()) return;
    if (!poseInitPromise) {
      poseInitPromise = createPoseLandmarker().catch((err) => {
        poseInitPromise = null;
        throw err;
      });
    }
    const [landmarker, cv] = await Promise.all([poseInitPromise, ensureOpenCV()]);
    this.landmarker = landmarker;
    this.cv = cv;
  }

  reset() {
    if (this.prevGray) {
      this.prevGray.delete();
      this.prevGray = null;
    }
    this.trackPoints = [];
    this.trackLeft = null;
    this.trackRight = null;
    this.emaWidthPx = null;
    this.frameCount = 0;
    this.detectCount = 0;
    this.prevTime = 0;
    this.emaVx = 0;
    this.emaVy = 0;
    this.emaScale = 0;
    this.emaTilt = 0;
    this.position = 0;
    this.freezeUntil = 0;
  }

  dispose() {
    this.reset();
  }

  _seedPoints(grayMat, lx, ly, rx, ry, sw) {
    const cv = this.cv;
    const bw = Math.max(22, Math.min(56, Math.round(0.28 * sw)));
    const bh = Math.max(20, Math.min(48, Math.round(0.28 * sw)));
    const pts = [];
    const shoulders = [
      [0, lx, ly],
      [1, rx, ry],
    ];

    for (const [side, px, py] of shoulders) {
      const x0 = Math.max(0, Math.min(TRACK_W - 8, Math.round(px - bw * 0.5)));
      const y0 = Math.max(0, Math.min(TRACK_H - 8, Math.round(py - bh * 0.55)));
      const rw = Math.max(8, Math.min(TRACK_W - x0, bw));
      const rh = Math.max(8, Math.min(TRACK_H - y0, bh));

      let roi = null;
      let corners = null;
      let added = 0;
      try {
        roi = grayMat.roi(new cv.Rect(x0, y0, rw, rh));
        corners = new cv.Mat();
        cv.goodFeaturesToTrack(roi, corners, 12, 0.03, 4);
        const data = corners.data32F;
        const count = data ? Math.floor(data.length / 2) : corners.rows;
        for (let i = 0; i < count; i++) {
          pts.push({
            x: data[i * 2] + x0,
            y: data[i * 2 + 1] + y0,
            side,
          });
          added += 1;
        }
      } finally {
        if (roi) roi.delete();
        if (corners) corners.delete();
      }

      if (added < 4) {
        for (let gyi = 0; gyi < 3; gyi++) {
          const gy = y0 + 3 + ((rh - 6) * gyi) / 2;
          for (let gxi = 0; gxi < 3; gxi++) {
            const gx = x0 + 3 + ((rw - 6) * gxi) / 2;
            pts.push({ x: gx, y: gy, side });
          }
        }
      }
    }

    return pts;
  }

  _trackLK(prevGray, currGray, points) {
    const cv = this.cv;
    const flat = new Float32Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      flat[i * 2] = points[i].x;
      flat[i * 2 + 1] = points[i].y;
    }

    let prevPts = null;
    let nextPts = null;
    let status = null;
    let err = null;
    let winSize = null;
    let criteria = null;

    try {
      prevPts = cv.matFromArray(points.length, 1, cv.CV_32FC2, flat);
      nextPts = new cv.Mat();
      status = new cv.Mat();
      err = new cv.Mat();
      winSize = new cv.Size(15, 15);
      const termType = (cv.TermCriteria_EPS ?? 2) | (cv.TermCriteria_COUNT ?? 1);
      criteria = new cv.TermCriteria(termType, 15, 0.03);

      cv.calcOpticalFlowPyrLK(prevGray, currGray, prevPts, nextPts, status, err, winSize, 2, criteria);

      const pData = nextPts.data32F;
      const sData = status.data;
      const eData = err.data32F;

      const nextPoints = [];
      const dxList = [];
      const dyList = [];
      const sideList = [];

      for (let i = 0; i < points.length; i++) {
        const st = sData[i];
        const er = eData ? eData[i] : 0;
        const nx = pData[i * 2];
        const ny = pData[i * 2 + 1];
        if (
          st === 1 &&
          er < 20.0 &&
          Number.isFinite(nx) &&
          Number.isFinite(ny) &&
          nx >= 2 &&
          nx <= TRACK_W - 2 &&
          ny >= 2 &&
          ny <= TRACK_H - 2
        ) {
          nextPoints.push({ x: nx, y: ny, side: points[i].side });
          dxList.push(nx - points[i].x);
          dyList.push(ny - points[i].y);
          sideList.push(points[i].side);
        }
      }

      return { nextPoints, dxList, dyList, sideList };
    } finally {
      if (prevPts) prevPts.delete();
      if (nextPts) nextPts.delete();
      if (status) status.delete();
      if (err) err.delete();
      if (winSize && typeof winSize.delete === "function") winSize.delete();
      if (criteria && typeof criteria.delete === "function") criteria.delete();
    }
  }

  process(sourceCanvas, tNow, options = {}) {
    if (!this.isReady() || !this.trackCtx) {
      return {
        detected: false,
        mode: "idle",
        position: this.position,
        vxPerSec: 0,
        vyPerSec: 0,
        scalePerSec: 0,
        tiltPerSec: 0,
        frozen: false,
        trackPoints: [],
        pointCount: 0,
      };
    }

    const {
      maxVyPerSec = 9.5,
      maxVxPerSec = 7.5,
      maxScalePerSec = 20.0,
      maxTiltPerSec = 9.5,
      hardSpikePerSec = 18.0,
      maxAnchorErrPct = 10.0,
      cooldownSec = 0.45,
    } = options;

    this.trackCtx.drawImage(sourceCanvas, 0, 0, TRACK_W, TRACK_H);
    const imgData = this.trackCtx.getImageData(0, 0, TRACK_W, TRACK_H);

    const cv = this.cv;
    let rgba = null;
    let gray = null;
    let blurred = null;

    try {
      rgba = cv.matFromImageData(imgData);
      gray = new cv.Mat();
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      blurred = new cv.Mat();
      cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0);

      const dt = this.prevTime > 0 ? Math.max(tNow - this.prevTime, 1e-3) : (1.0 / 30.0);
      this.prevTime = tNow;
      const dtClamped = Math.min(dt, 0.25);

      let mode = "lk";
      let hasLkStep = false;
      let validCount = 0;
      let dyPct = 0;

      // Langkah A: Lucas-Kanade antar-frame
      if (this.prevGray && this.trackLeft && this.trackPoints.length >= 3 && this.emaWidthPx) {
        const tracked = this._trackLK(this.prevGray, blurred, this.trackPoints);
        validCount = tracked.nextPoints.length;
        if (validCount >= 3) {
          const dxLArr = [];
          const dyLArr = [];
          const dxRArr = [];
          const dyRArr = [];
          for (let i = 0; i < validCount; i++) {
            if (tracked.sideList[i] === 0) {
              dxLArr.push(tracked.dxList[i]);
              dyLArr.push(tracked.dyList[i]);
            } else {
              dxRArr.push(tracked.dxList[i]);
              dyRArr.push(tracked.dyList[i]);
            }
          }

          const dxL = dxLArr.length >= 2 ? trimmedMean(dxLArr) : trimmedMean(tracked.dxList);
          const dyL = dyLArr.length >= 2 ? trimmedMean(dyLArr) : trimmedMean(tracked.dyList);
          const dxR = dxRArr.length >= 2 ? trimmedMean(dxRArr) : trimmedMean(tracked.dxList);
          const dyR = dyRArr.length >= 2 ? trimmedMean(dyRArr) : trimmedMean(tracked.dyList);

          this.trackLeft = {
            x: Math.max(0, Math.min(TRACK_W, this.trackLeft.x + dxL)),
            y: Math.max(0, Math.min(TRACK_H, this.trackLeft.y + dyL)),
          };
          this.trackRight = {
            x: Math.max(0, Math.min(TRACK_W, this.trackRight.x + dxR)),
            y: Math.max(0, Math.min(TRACK_H, this.trackRight.y + dyR)),
          };

          dyPct = -(0.5 * (dyL + dyR) / this.emaWidthPx) * 100.0;
          const dxPct = (0.5 * (dxL + dxR) / this.emaWidthPx) * 100.0;
          const dScalePct = ((dxR - dxL) / this.emaWidthPx) * 100.0;
          const dTiltPct = ((dyL - dyR) / this.emaWidthPx) * 100.0;

          const instVy = dyPct / dt;
          const instVx = dxPct / dt;
          const instScale = dScalePct / dt;
          const instTilt = dTiltPct / dt;

          const alphaVel = 1.0 - Math.exp(-dtClamped / 0.10);
          this.emaVy = alphaVel * instVy + (1.0 - alphaVel) * this.emaVy;
          this.emaVx = alphaVel * instVx + (1.0 - alphaVel) * this.emaVx;
          this.emaScale = alphaVel * instScale + (1.0 - alphaVel) * this.emaScale;
          this.emaTilt = alphaVel * instTilt + (1.0 - alphaVel) * this.emaTilt;

          const sustained =
            Math.abs(this.emaVy) > maxVyPerSec ||
            Math.abs(this.emaVx) > maxVxPerSec ||
            Math.abs(this.emaScale) > maxScalePerSec ||
            Math.abs(this.emaTilt) > maxTiltPerSec;
          const hardSpike =
            Math.abs(instVy) > hardSpikePerSec ||
            Math.abs(instVx) > hardSpikePerSec;

          if (sustained || hardSpike) {
            this.freezeUntil = tNow + cooldownSec;
          }

          this.trackPoints = tracked.nextPoints;
          hasLkStep = true;
        }
      }

      // Langkah B: Deteksi MediaPipe tiap 5 frame (atau saat inisialisasi / titik hilang)
      let missingLeft = null;
      let missingRight = null;
      let poseVisible = true;
      if (this.frameCount % DETECT_INTERVAL === 0 || !this.trackLeft || validCount < 4) {
        mode = "detect";
        const tsMs = Math.max(Math.round(tNow * 1000), this.lastTimestampMs + 1);
        this.lastTimestampMs = tsMs;
        const result = this.landmarker.detectForVideo(sourceCanvas, tsMs);
        const landmarks = result && result.landmarks && result.landmarks[0];

        if (!landmarks || landmarks.length <= 12) {
          poseVisible = false;
        } else {
          const left = landmarks[11];
          const right = landmarks[12];
          const visLeft = left.visibility ?? 1.0;
          const visRight = right.visibility ?? 1.0;

          if (visLeft < 0.4 || visRight < 0.4) {
            poseVisible = false;
            missingLeft = left;
            missingRight = right;
          } else {
            const mlx = left.x * TRACK_W;
            const mly = left.y * TRACK_H;
            const mrx = right.x * TRACK_W;
            const mry = right.y * TRACK_H;
            const mw = Math.max(Math.hypot(mrx - mlx, mry - mly), 24.0);
            this.emaWidthPx = this.emaWidthPx === null ? mw : 0.10 * mw + 0.90 * this.emaWidthPx;
            this.detectCount += 1;

            if (!this.trackLeft) {
              this.trackLeft = { x: mlx, y: mly };
              this.trackRight = { x: mrx, y: mry };
              this.trackPoints = this._seedPoints(blurred, mlx, mly, mrx, mry, this.emaWidthPx);
            } else {
              const errL = (Math.hypot(mlx - this.trackLeft.x, mly - this.trackLeft.y) / this.emaWidthPx) * 100.0;
              const errR = (Math.hypot(mrx - this.trackRight.x, mry - this.trackRight.y) / this.emaWidthPx) * 100.0;

              if (Math.max(errL, errR) > maxAnchorErrPct || validCount < 4) {
                this.freezeUntil = tNow + cooldownSec;
                this.trackLeft = { x: mlx, y: mly };
                this.trackRight = { x: mrx, y: mry };
                this.trackPoints = this._seedPoints(blurred, mlx, mly, mrx, mry, this.emaWidthPx);
              } else {
                this.trackLeft = {
                  x: 0.90 * this.trackLeft.x + 0.10 * mlx,
                  y: 0.90 * this.trackLeft.y + 0.10 * mly,
                };
                this.trackRight = {
                  x: 0.90 * this.trackRight.x + 0.10 * mrx,
                  y: 0.90 * this.trackRight.y + 0.10 * mry,
                };
                if (validCount < 8 || this.detectCount % 3 === 0) {
                  this.trackPoints = this._seedPoints(
                    blurred,
                    this.trackLeft.x,
                    this.trackLeft.y,
                    this.trackRight.x,
                    this.trackRight.y,
                    this.emaWidthPx
                  );
                }
              }
            }
          }
        }
      }

      if (this.prevGray) this.prevGray.delete();
      this.prevGray = blurred.clone();
      this.frameCount += 1;

      const frozen = tNow < this.freezeUntil;
      if (!poseVisible || !this.trackLeft || !this.trackRight) {
        this.trackPoints = [];
        this.trackLeft = null;
        this.trackRight = null;
        return {
          detected: false,
          left: missingLeft || undefined,
          right: missingRight || undefined,
          mode,
          position: this.position,
          vxPerSec: 0,
          vyPerSec: 0,
          scalePerSec: 0,
          tiltPerSec: 0,
          frozen,
          trackPoints: [],
          pointCount: 0,
        };
      }

      // Langkah C: Akumulasi sinyal napas hanya dari displacement Lucas-Kanade yang terverifikasi
      if (!frozen && hasLkStep) {
        this.position += dyPct;
      }

      return {
        detected: true,
        left: { x: this.trackLeft.x / TRACK_W, y: this.trackLeft.y / TRACK_H },
        right: { x: this.trackRight.x / TRACK_W, y: this.trackRight.y / TRACK_H },
        trackPoints: this.trackPoints.map((p) => ({ x: p.x / TRACK_W, y: p.y / TRACK_H })),
        pointCount: this.trackPoints.length,
        mode,
        position: this.position,
        vxPerSec: this.emaVx,
        vyPerSec: this.emaVy,
        scalePerSec: this.emaScale,
        tiltPerSec: this.emaTilt,
        frozen,
      };
    } finally {
      if (rgba) rgba.delete();
      if (gray) gray.delete();
      if (blurred) blurred.delete();
    }
  }
}
