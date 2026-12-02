import { WINDOW_SEC, MIN_BPM_SEC, analyzeWindow, updateCounter } from "./dsp.js";
import { FarnebackTracker } from "./tracker-farneback.js";
import { PoseTracker } from "./tracker-pose.js";
import { renderRawChart, renderFilteredChart, exportComparisonPng, invalidateChartCache } from "./chart.js";

const MIN_PROM_ABS = 0.15;
const FARNEBACK_MAX_VY = 25.0;
const FARNEBACK_MAX_VX = 12.5;
const POSE_MAX_VY = 9.5;
const POSE_MAX_VX = 7.5;
const POSE_MAX_SCALE = 20.0;
const POSE_MAX_TILT = 9.5;
const POSE_HARD_SPIKE = 18.0;

const els = {
  runtimeBadge: document.getElementById("runtime-badge"),
  runtimeBadgeText: document.getElementById("runtime-badge-text"),
  btnTheme: document.getElementById("btn-theme"),
  btnMethodA: document.getElementById("btn-method-a"),
  btnMethodB: document.getElementById("btn-method-b"),
  video: document.getElementById("webcam-video"),
  camCanvas: document.getElementById("camera-canvas"),
  overlay: document.getElementById("stage-overlay"),
  overlayTitle: document.getElementById("stage-overlay-title"),
  overlayDesc: document.getElementById("stage-overlay-desc"),
  btnCamera: document.getElementById("btn-camera"),
  btnCameraIcon: document.getElementById("btn-camera-icon"),
  btnCameraLabel: document.getElementById("btn-camera-label"),
  btnPause: document.getElementById("btn-pause"),
  btnResetCounter: document.getElementById("btn-reset-counter"),
  btnResetRoi: document.getElementById("btn-reset-roi"),
  btnExportPng: document.getElementById("btn-export-png"),
  methodHint: document.getElementById("method-hint"),
  fpsReadout: document.getElementById("fps-readout"),
  bpmPrimary: document.getElementById("bpm-primary"),
  bpmStatus: document.getElementById("bpm-status"),
  breathCounter: document.getElementById("breath-counter"),
  madReadout: document.getElementById("mad-readout"),
  velReadout: document.getElementById("vel-readout"),
  rawDuration: document.getElementById("raw-duration"),
  peaksCount: document.getElementById("peaks-count"),
  rawCanvas: document.getElementById("raw-canvas"),
  filteredCanvas: document.getElementById("filtered-canvas"),
};

const camCtx = els.camCanvas.getContext("2d");
const procCanvas = document.createElement("canvas");
procCanvas.width = 640;
procCanvas.height = 480;
const procCtx = procCanvas.getContext("2d", { willReadFrequently: true });

const farneback = new FarnebackTracker();
const pose = new PoseTracker();
const supportsVideoFrameCallback = typeof HTMLVideoElement !== "undefined" &&
  typeof HTMLVideoElement.prototype.requestVideoFrameCallback === "function";

const state = {
  method: "farneback", // "farneback" | "pose"
  cameraActive: false,
  paused: false,
  stream: null,
  rafId: 0,
  vfcId: 0,
  hasNewVideoFrame: false,
  lastVideoTime: -1,
  modelLoading: false,
  times: [],
  values: [],
  freezeFlags: [],
  lastAnalysis: null,
  lastDspMs: 0,
  lastBpmUpdate: 0,
  exportFeedbackUntil: 0,
  bpmPeakDisplay: null,
  counter: { totalNapas: 0, lastPeakTime: -10 },
  counterStartTime: performance.now() / 1000,
  fpsCount: 0,
  fpsStart: performance.now(),
  fpsDisplay: 0,
  lastPoseResult: null,
  lastFarnebackResult: null,
  dragMode: null, // "move" | "resize" | null
  dragOffset: { x: 0, y: 0 },
};

function setDockTileState(btn, isOn, stateText, nameText = null) {
  btn.classList.toggle("is-on", Boolean(isOn));
  if (btn.hasAttribute("aria-pressed")) {
    btn.setAttribute("aria-pressed", String(Boolean(isOn)));
  }
  const stateSpan = btn.querySelector(".dock-state");
  if (stateSpan && stateText !== null && stateSpan.textContent !== stateText) {
    stateSpan.textContent = stateText;
  }
  const nameSpan = btn.querySelector(".dock-name");
  if (nameSpan && nameText !== null && nameSpan.textContent !== nameText) {
    nameSpan.textContent = nameText;
  }
}

function setBadge(text, tone = "default") {
  els.runtimeBadgeText.textContent = text;
  els.runtimeBadge.classList.remove("is-live", "is-warn", "is-err");
  if (tone === "live") els.runtimeBadge.classList.add("is-live");
  else if (tone === "warn") els.runtimeBadge.classList.add("is-warn");
  else if (tone === "err") els.runtimeBadge.classList.add("is-err");
}

function setCameraButtonState(active) {
  els.btnCamera.classList.toggle("is-active", Boolean(active));
  if (els.btnCameraLabel) {
    els.btnCameraLabel.textContent = active ? "Matikan Kamera" : "Aktifkan Kamera";
  }
  if (els.btnCameraIcon) {
    els.btnCameraIcon.innerHTML = active
      ? '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/>'
      : '<path d="M7 4.8c0-.9.98-1.45 1.75-.98l11.2 6.8a1.15 1.15 0 0 1 0 1.96l-11.2 6.8A1.15 1.15 0 0 1 7 18.4V4.8z" fill="currentColor"/>';
  }
}

function showOverlay(title, desc) {
  els.overlayTitle.textContent = title;
  els.overlayDesc.textContent = desc;
  els.overlay.hidden = false;
}

function hideOverlay() {
  els.overlay.hidden = true;
}

function resetSignalBuffer() {
  const nowSec = performance.now() / 1000;
  state.times = [];
  state.values = [];
  state.freezeFlags = [];
  state.lastAnalysis = null;
  state.lastDspMs = 0;
  state.lastBpmUpdate = 0;
  state.exportFeedbackUntil = 0;
  state.bpmPeakDisplay = null;
  state.counter = { totalNapas: 0, lastPeakTime: nowSec };
  state.counterStartTime = nowSec;
  state.lastPoseResult = null;
  state.lastFarnebackResult = null;
  farneback.reset(true);
  pose.reset();
  updateReadoutUI(nowSec);
  redrawCharts();
}

function redrawCharts() {
  const emptyRawMsg = state.cameraActive
    ? "Merekam sampel awal dari webcam..."
    : "Aktifkan kamera untuk mulai merekam sinyal napas.";
  const emptyFilteredMsg = state.cameraActive
    ? "Menunggu durasi minimal 3 detik untuk preprocessing."
    : "Grafik sinyal bersih akan tampil setelah kamera aktif.";

  renderRawChart(els.rawCanvas, state.times, state.values, state.freezeFlags, emptyRawMsg);
  renderFilteredChart(els.filteredCanvas, state.lastAnalysis, emptyFilteredMsg);
}

function updateReadoutUI(nowSec) {
  const elapsedCounter = Math.max(0, nowSec - state.counterStartTime);
  const analysis = state.lastAnalysis;
  const dur = analysis ? analysis.duration : 0;

  els.rawDuration.textContent = `${dur.toFixed(1)} / ${WINDOW_SEC.toFixed(0)}.0 dtk`;
  els.breathCounter.textContent = `${state.counter.totalNapas} (${elapsedCounter.toFixed(1)} dtk)`;
  const exportReady = Boolean(analysis && analysis.ready);
  if (els.btnExportPng.disabled !== !exportReady) {
    els.btnExportPng.disabled = !exportReady;
  }
  if (nowSec >= state.exportFeedbackUntil) {
    setDockTileState(els.btnExportPng, false, exportReady ? "Siap unduh" : "Butuh 3 dtk");
  }

  const lastResult = state.method === "farneback" ? state.lastFarnebackResult : state.lastPoseResult;
  const velUnit = state.method === "farneback" ? "px/dtk" : "%/dtk";
  if (lastResult && Number.isFinite(lastResult.vyPerSec)) {
    els.velReadout.textContent = `v: ${lastResult.vyPerSec >= 0 ? "+" : ""}${lastResult.vyPerSec.toFixed(1)} ${velUnit}`;
  } else {
    els.velReadout.textContent = `v: 0.0 ${velUnit}`;
  }

  if (!state.cameraActive) {
    els.bpmPrimary.textContent = "--";
    els.madReadout.textContent = "-- / --";
    els.peaksCount.textContent = "0 puncak";
    els.bpmStatus.textContent = "Menunggu kamera diaktifkan.";
    els.bpmStatus.classList.remove("is-warn");
    return;
  }

  if (state.paused) {
    els.bpmStatus.textContent = "Pelacakan dijeda oleh pengguna.";
    els.bpmStatus.classList.remove("is-warn");
    return;
  }

  if (!analysis || !analysis.ready) {
    els.bpmPrimary.textContent = "--";
    els.madReadout.textContent = "-- / --";
    els.peaksCount.textContent = "0 puncak";
    els.bpmStatus.textContent = `Mengumpulkan data (${dur.toFixed(0)} / ${MIN_BPM_SEC.toFixed(0)} dtk)...`;
    els.bpmStatus.classList.remove("is-warn");
    return;
  }

  els.madReadout.textContent = `${analysis.sigma.toFixed(2)} / ${analysis.promThr.toFixed(2)}`;
  els.peaksCount.textContent = `${analysis.peaks.length} puncak`;

  if (dur < MIN_BPM_SEC) {
    els.bpmPrimary.textContent = "--";
    els.bpmStatus.textContent = `Mengumpulkan data (${dur.toFixed(0)} / ${MIN_BPM_SEC.toFixed(0)} dtk)...`;
    els.bpmStatus.classList.remove("is-warn");
    return;
  }

  if (analysis.isFlat) {
    els.bpmPrimary.textContent = "0.0";
    els.bpmStatus.textContent = "Sinyal datar atau tidak ada napas terukur.";
    els.bpmStatus.classList.remove("is-warn");
    return;
  }

  els.bpmPrimary.textContent = state.bpmPeakDisplay !== null ? state.bpmPeakDisplay.toFixed(1) : "--";

  if (lastResult && lastResult.frozen) {
    els.bpmStatus.textContent = "Gerak badan besar terdeteksi, sinyal dibekukan sementara.";
    els.bpmStatus.classList.add("is-warn");
  } else {
    els.bpmStatus.textContent = "Menghitung stabil (jendela 30 detik).";
    els.bpmStatus.classList.remove("is-warn");
  }
}

function scheduleVideoFrameCallback() {
  if (!state.cameraActive || !supportsVideoFrameCallback) return;
  state.vfcId = els.video.requestVideoFrameCallback(() => {
    state.hasNewVideoFrame = true;
    scheduleVideoFrameCallback();
  });
}

async function ensureActiveMethodReady() {
  const targetMethod = state.method;
  const alreadyReady =
    (targetMethod === "farneback" && farneback.cv) ||
    (targetMethod === "pose" && pose.isReady());
  if (alreadyReady) {
    if (state.cameraActive) {
      setBadge(state.paused ? "Dijeda" : "Kamera Aktif", state.paused ? "warn" : "live");
    }
    return;
  }

  state.modelLoading = true;
  try {
    if (targetMethod === "farneback") {
      setBadge("Memuat OpenCV.js...", "warn");
      await farneback.init();
    } else {
      setBadge("Memuat MediaPipe Pose...", "warn");
      await pose.init();
    }

    if (state.method === targetMethod) {
      if (state.cameraActive) {
        hideOverlay();
        setBadge(state.paused ? "Dijeda" : "Kamera Aktif", state.paused ? "warn" : "live");
      } else {
        setBadge("Siap", "default");
      }
    }
  } catch (err) {
    if (state.method === targetMethod) {
      setBadge("Gagal Muat Model", "err");
      showOverlay("Gagal Memuat Library Tracking", err.message || "Periksa koneksi internet lalu muat ulang halaman.");
    }
  } finally {
    const activeNowReady =
      (state.method === "farneback" && farneback.cv) ||
      (state.method === "pose" && pose.isReady());
    if (activeNowReady || state.method === targetMethod) {
      state.modelLoading = false;
    }
  }
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setBadge("Browser Tidak Mendukung", "err");
    showOverlay(
      "Akses Kamera Tidak Tersedia",
      "Browser ini tidak menyediakan getUserMedia atau halaman tidak dibuka melalui HTTPS / localhost."
    );
    return;
  }

  setBadge("Meminta Izin Kamera...", "warn");
  showOverlay("Meminta Izin Webcam", "Klik Izinkan pada jendela izin kamera browser.");
  els.btnCamera.disabled = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: "user" },
      audio: false,
    });
    state.stream = stream;
    els.video.srcObject = stream;
    await els.video.play();

    const vw = els.video.videoWidth || 640;
    const vh = els.video.videoHeight || 480;
    els.camCanvas.width = vw;
    els.camCanvas.height = vh;
    procCanvas.width = vw;
    procCanvas.height = vh;

    state.cameraActive = true;
    state.paused = false;
    state.lastVideoTime = -1;
    state.hasNewVideoFrame = true;

    setCameraButtonState(true);
    els.btnPause.disabled = false;
    setDockTileState(els.btnPause, false, "Berjalan", "Jeda");
    hideOverlay();

    resetSignalBuffer();
    state.fpsStart = performance.now();
    state.fpsCount = 0;

    scheduleVideoFrameCallback();
    loop();
    ensureActiveMethodReady();
  } catch (err) {
    const isInUse = err && err.name === "NotReadableError";
    setBadge(isInUse ? "Kamera Dipakai" : "Izin Kamera Ditolak", "err");
    showOverlay(
      "Kamera Gagal Dibuka",
      err && err.name === "NotAllowedError"
        ? "Izin kamera ditolak. Izinkan akses kamera di ikon gembok address bar lalu klik Aktifkan Kamera lagi."
        : `Tidak dapat mengakses webcam (${err && err.message ? err.message : "perangkat tidak ditemukan"}).`
    );
  } finally {
    els.btnCamera.disabled = false;
  }
}

function stopCamera() {
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
  if (state.vfcId && typeof els.video.cancelVideoFrameCallback === "function") {
    els.video.cancelVideoFrameCallback(state.vfcId);
    state.vfcId = 0;
  }
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }
  els.video.srcObject = null;
  state.cameraActive = false;
  state.paused = false;
  state.lastVideoTime = -1;
  state.hasNewVideoFrame = false;

  setCameraButtonState(false);
  els.btnPause.disabled = true;
  setDockTileState(els.btnPause, false, "Kamera mati", "Jeda");
  els.fpsReadout.textContent = "-- FPS";
  camCtx.clearRect(0, 0, els.camCanvas.width, els.camCanvas.height);
  setBadge("Kamera Mati", "default");
  showOverlay(
    "Kamera dimatikan",
    "Klik Aktifkan Kamera kapan saja untuk kembali melacak napas."
  );
  updateReadoutUI(performance.now() / 1000);
}

function drawVideoAndOverlay(width, height) {
  procCtx.save();
  procCtx.translate(width, 0);
  procCtx.scale(-1, 1);
  procCtx.drawImage(els.video, 0, 0, width, height);
  procCtx.restore();

  camCtx.drawImage(procCanvas, 0, 0, width, height);

  if (state.method === "farneback") {
    const roi = farneback.getRoi();
    const rx = Math.round(roi.x * width);
    const ry = Math.round(roi.y * height);
    const rw = Math.round(roi.w * width);
    const rh = Math.round(roi.h * height);
    const frozen = state.lastFarnebackResult && state.lastFarnebackResult.frozen;

    camCtx.strokeStyle = frozen ? "#FDBA74" : "#E2AE76";
    camCtx.lineWidth = 2.5;
    camCtx.strokeRect(rx, ry, rw, rh);

    camCtx.fillStyle = frozen ? "#FDBA74" : "#E2AE76";
    camCtx.fillRect(rx + rw - 10, ry + rh - 10, 10, 10);

    camCtx.fillStyle = "rgba(27, 19, 16, 0.88)";
    camCtx.fillRect(rx, Math.max(0, ry - 24), 110, 22);
    camCtx.fillStyle = "#FBF6EE";
    camCtx.font = '600 12px "IBM Plex Sans", sans-serif';
    camCtx.fillText("ROI Bahu (Geser)", rx + 6, Math.max(15, ry - 9));

    if (state.lastFarnebackResult) {
      const cx = rx + rw / 2;
      const cy = ry + rh / 2;
      const dyArrow = Math.max(-32, Math.min(32, state.lastFarnebackResult.vyScaled * 25));
      camCtx.strokeStyle = frozen ? "#FDBA74" : "#FBBF24";
      camCtx.lineWidth = 3;
      camCtx.beginPath();
      camCtx.moveTo(cx, cy);
      camCtx.lineTo(cx, cy + dyArrow);
      camCtx.stroke();
    }
  } else if (state.lastPoseResult && state.lastPoseResult.detected) {
    const { left, right, frozen, trackPoints = [], pointCount = 0 } = state.lastPoseResult;
    const lx = left.x * width;
    const ly = left.y * height;
    const rx = right.x * width;
    const ry = right.y * height;

    if (trackPoints.length) {
      camCtx.fillStyle = frozen ? "#FDBA74" : "rgba(253, 230, 138, 0.90)";
      for (let i = 0; i < trackPoints.length; i++) {
        const pt = trackPoints[i];
        camCtx.beginPath();
        camCtx.arc(pt.x * width, pt.y * height, 2.5, 0, Math.PI * 2);
        camCtx.fill();
      }
    }

    camCtx.strokeStyle = frozen ? "#FDBA74" : "#E2AE76";
    camCtx.lineWidth = 3;
    camCtx.beginPath();
    camCtx.moveTo(lx, ly);
    camCtx.lineTo(rx, ry);
    camCtx.stroke();

    const drawPoint = (px, py, label) => {
      camCtx.fillStyle = frozen ? "#FDBA74" : "#E2AE76";
      camCtx.beginPath();
      camCtx.arc(px, py, 6, 0, Math.PI * 2);
      camCtx.fill();
      camCtx.strokeStyle = "#1B1310";
      camCtx.lineWidth = 2;
      camCtx.stroke();

      camCtx.fillStyle = "rgba(27, 19, 16, 0.88)";
      camCtx.fillRect(px - 14, py - 26, 28, 18);
      camCtx.fillStyle = "#FBF6EE";
      camCtx.font = '600 11px "IBM Plex Mono", monospace';
      camCtx.textAlign = "center";
      camCtx.fillText(label, px, py - 13);
      camCtx.textAlign = "left";
    };

    drawPoint(lx, ly, "11");
    drawPoint(rx, ry, "12");

    camCtx.fillStyle = "rgba(27, 19, 16, 0.88)";
    camCtx.fillRect(12, 12, 172, 24);
    camCtx.fillStyle = "#FBF6EE";
    camCtx.font = '600 11px "IBM Plex Mono", monospace';
    camCtx.fillText(`Pose 1/24 + LK (${pointCount} ttk)`, 20, 28);
  } else if (state.method === "pose" && pose.isReady()) {
    camCtx.fillStyle = "rgba(27, 19, 16, 0.90)";
    camCtx.fillRect(12, 12, Math.min(width - 24, 340), 32);
    camCtx.fillStyle = "#FDBA74";
    camCtx.font = '600 13px "IBM Plex Sans", sans-serif';
    camCtx.fillText("Bahu belum terlihat jelas (titik 11 & 12)", 22, 33);
  }

  const waitingModel =
    (state.method === "farneback" && !farneback.cv) ||
    (state.method === "pose" && !pose.isReady());
  if (waitingModel) {
    camCtx.fillStyle = "rgba(27, 19, 16, 0.90)";
    camCtx.fillRect(12, 12, Math.min(width - 24, 270), 32);
    camCtx.fillStyle = "#FBF6EE";
    camCtx.font = '600 13px "IBM Plex Sans", sans-serif';
    camCtx.fillText(
      state.method === "farneback" ? "Memuat OpenCV.js..." : "Memuat MediaPipe Pose...",
      22,
      33
    );
  }

  const activeRes = state.method === "farneback" ? state.lastFarnebackResult : state.lastPoseResult;
  if (activeRes && activeRes.frozen) {
    camCtx.fillStyle = "rgba(61, 34, 20, 0.94)";
    camCtx.fillRect(12, height - 42, 260, 30);
    camCtx.fillStyle = "#FDBA74";
    camCtx.font = '600 13px "IBM Plex Sans", sans-serif';
    camCtx.fillText("GERAK BESAR - DIABAIKAN (freeze)", 22, height - 22);
  }
}

function loop() {
  if (!state.cameraActive) return;
  state.rafId = requestAnimationFrame(loop);

  if (state.paused || els.video.readyState < 2) {
    return;
  }

  // Gate eksekusi hanya pada frame webcam baru agar dt akurat dan vyPerSec tidak terlipat ganda
  if (supportsVideoFrameCallback) {
    if (!state.hasNewVideoFrame) return;
    state.hasNewVideoFrame = false;
  } else {
    const ct = els.video.currentTime;
    if (ct === state.lastVideoTime) return;
    state.lastVideoTime = ct;
  }

  const width = els.camCanvas.width;
  const height = els.camCanvas.height;
  const tNow = performance.now() / 1000;

  state.fpsCount += 1;
  const nowMs = performance.now();
  if (nowMs - state.fpsStart >= 500) {
    state.fpsDisplay = (state.fpsCount * 1000) / (nowMs - state.fpsStart);
    state.fpsStart = nowMs;
    state.fpsCount = 0;
    els.fpsReadout.textContent = `${state.fpsDisplay.toFixed(0)} FPS`;
  }

  drawVideoAndOverlay(width, height);

  let tracked = false;
  let position = 0;
  let frozen = false;

  if (state.method === "farneback" && farneback.cv) {
    const res = farneback.process(procCtx, width, height, tNow, {
      maxVyPerSec: FARNEBACK_MAX_VY,
      maxVxPerSec: FARNEBACK_MAX_VX,
    });
    state.lastFarnebackResult = res;
    if (res.ready) {
      tracked = true;
      position = res.position;
      frozen = res.frozen;
    }
  } else if (state.method === "pose" && pose.isReady()) {
    const res = pose.process(procCanvas, tNow, {
      maxVyPerSec: POSE_MAX_VY,
      maxVxPerSec: POSE_MAX_VX,
      maxScalePerSec: POSE_MAX_SCALE,
      maxTiltPerSec: POSE_MAX_TILT,
      hardSpikePerSec: POSE_HARD_SPIKE,
    });
    state.lastPoseResult = res;
    if (res.detected) {
      tracked = true;
      position = res.position;
      frozen = res.frozen;
    }
  }

  if (tracked) {
    state.times.push(tNow);
    state.values.push(position);
    state.freezeFlags.push(frozen ? 1 : 0);

    while (state.times.length && tNow - state.times[0] > WINDOW_SEC) {
      state.times.shift();
      state.values.shift();
      state.freezeFlags.shift();
    }
  }

  // Evaluasi DSP & render grafik dibatasi ke 10 Hz (selaras FS = 10 Hz di dsp.js) agar pratinjau tetap ringan
  if (nowMs - state.lastDspMs >= 100 || (tracked && !state.lastAnalysis)) {
    state.lastDspMs = nowMs;

    if (state.times.length >= 2) {
      const analysis = analyzeWindow(state.times, state.values, state.freezeFlags, {
        minPromAbs: MIN_PROM_ABS,
        useButterworth: true,
      });
      state.lastAnalysis = analysis;

      if (analysis.ready) {
        state.counter = updateCounter(
          analysis.tGrid,
          analysis.peaks,
          tNow,
          analysis.isFlat,
          state.counter
        );

        if (analysis.duration >= MIN_BPM_SEC && tNow - state.lastBpmUpdate >= 1.0) {
          state.bpmPeakDisplay = analysis.bpmPeak;
          state.lastBpmUpdate = tNow;
        }
      }
    }

    updateReadoutUI(tNow);
    redrawCharts();
  }
}

async function setMethod(nextMethod) {
  if (state.method === nextMethod) return;
  state.method = nextMethod;

  const isA = nextMethod === "farneback";
  els.btnMethodA.classList.toggle("is-active", isA);
  els.btnMethodA.setAttribute("aria-pressed", String(isA));
  els.btnMethodB.classList.toggle("is-active", !isA);
  els.btnMethodB.setAttribute("aria-pressed", String(!isA));

  els.btnResetRoi.disabled = !isA;

  els.methodHint.textContent = isA
    ? "Mode Klasik: geser kotak ke batas atas bahu dan latar agar kontras. Tahan stabil 15 dtk untuk angka laju napas."
    : "Mode Pose: MediaPipe deteksi bahu 11 & 12 tiap 24 frame, 23 frame sisanya dilacak Lucas-Kanade agar stabil saat diam. Tahan stabil 15 dtk.";

  state.lastVideoTime = -1;
  state.hasNewVideoFrame = true;
  resetSignalBuffer();
  if (state.cameraActive) {
    await ensureActiveMethodReady();
  }
}

function getNormalizedCanvasPoint(clientX, clientY) {
  const rect = els.camCanvas.getBoundingClientRect();
  return {
    nx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
    ny: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
  };
}

// Pointer drag untuk memindah / mengubah ukuran kotak ROI di Metode A
els.camCanvas.addEventListener("pointerdown", (e) => {
  if (state.method !== "farneback") return;
  e.preventDefault();
  els.camCanvas.focus();
  const { nx, ny } = getNormalizedCanvasPoint(e.clientX, e.clientY);
  const roi = farneback.getRoi();
  const nearCorner = Math.abs(nx - (roi.x + roi.w)) < 0.05 && Math.abs(ny - (roi.y + roi.h)) < 0.05;

  if (nearCorner) {
    state.dragMode = "resize";
  } else {
    state.dragMode = "move";
    const inside = nx >= roi.x && nx <= roi.x + roi.w && ny >= roi.y && ny <= roi.y + roi.h;
    state.dragOffset = inside ? { x: nx - roi.x, y: ny - roi.y } : { x: roi.w * 0.5, y: roi.h * 0.5 };
    if (!inside) {
      farneback.setRoi({ ...roi, x: nx - roi.w * 0.5, y: ny - roi.h * 0.5 });
      resetSignalBuffer();
    }
  }
  els.camCanvas.setPointerCapture(e.pointerId);
});

els.camCanvas.addEventListener("pointermove", (e) => {
  if (!state.dragMode || state.method !== "farneback") return;
  const { nx, ny } = getNormalizedCanvasPoint(e.clientX, e.clientY);
  const roi = farneback.getRoi();

  if (state.dragMode === "resize") {
    farneback.setRoi({ ...roi, w: nx - roi.x, h: ny - roi.y });
  } else {
    farneback.setRoi({ ...roi, x: nx - state.dragOffset.x, y: ny - state.dragOffset.y });
  }
});

const endDrag = () => {
  if (state.dragMode) {
    state.dragMode = null;
    resetSignalBuffer();
  }
};
els.camCanvas.addEventListener("pointerup", endDrag);
els.camCanvas.addEventListener("pointercancel", endDrag);

// Fallback keyboard untuk menggeser kotak ROI tanpa mouse (R-32)
els.camCanvas.addEventListener("keydown", (e) => {
  if (state.method !== "farneback") return;
  const step = e.shiftKey ? 0.05 : 0.02;
  const roi = farneback.getRoi();
  let moved = true;
  if (e.key === "ArrowLeft") farneback.setRoi({ ...roi, x: roi.x - step });
  else if (e.key === "ArrowRight") farneback.setRoi({ ...roi, x: roi.x + step });
  else if (e.key === "ArrowUp") farneback.setRoi({ ...roi, y: roi.y - step });
  else if (e.key === "ArrowDown") farneback.setRoi({ ...roi, y: roi.y + step });
  else moved = false;

  if (moved) {
    e.preventDefault();
    resetSignalBuffer();
  }
});

// Event listeners UI
els.btnCamera.addEventListener("click", () => {
  if (state.cameraActive) stopCamera();
  else startCamera();
});

els.btnPause.addEventListener("click", () => {
  if (!state.cameraActive) return;
  state.paused = !state.paused;
  setDockTileState(
    els.btnPause,
    state.paused,
    state.paused ? "Dijeda" : "Berjalan",
    state.paused ? "Lanjut" : "Jeda"
  );
  setBadge(state.paused ? "Dijeda" : "Kamera Aktif", state.paused ? "warn" : "live");
  updateReadoutUI(performance.now() / 1000);
});

els.btnResetCounter.addEventListener("click", () => {
  const nowSec = performance.now() / 1000;
  state.counter = { totalNapas: 0, lastPeakTime: nowSec };
  state.counterStartTime = nowSec;
  updateReadoutUI(nowSec);
});

els.btnResetRoi.addEventListener("click", () => {
  farneback.resetRoi();
  resetSignalBuffer();
});

els.btnMethodA.addEventListener("click", () => setMethod("farneback"));
els.btnMethodB.addEventListener("click", () => setMethod("pose"));

els.btnExportPng.addEventListener("click", () => {
  if (!state.lastAnalysis || !state.lastAnalysis.ready) return;
  const nowSec = performance.now() / 1000;
  const bpmText = state.bpmPeakDisplay !== null
    ? state.bpmPeakDisplay.toFixed(1)
    : els.bpmPrimary.textContent;
  try {
    exportComparisonPng(els.rawCanvas, els.filteredCanvas, {
      methodKey: state.method,
      methodLabel: state.method === "farneback" ? "Farneback (Klasik)" : "MediaPipe Pose (11 & 12)",
      filterLabel: "Butterworth 0,1-0,7 Hz + Detrend + MAD",
      bpmPeak: bpmText,
      count: state.counter.totalNapas,
      elapsed: `${Math.max(0, nowSec - state.counterStartTime).toFixed(0)} dtk`,
    });
    state.exportFeedbackUntil = nowSec + 1.5;
    setDockTileState(els.btnExportPng, true, "Tersimpan!");
    setTimeout(() => {
      if (performance.now() / 1000 >= state.exportFeedbackUntil) {
        const readyNow = Boolean(state.lastAnalysis && state.lastAnalysis.ready);
        setDockTileState(els.btnExportPng, false, readyNow ? "Siap unduh" : "Butuh 3 dtk");
      }
    }, 1600);
  } catch {
    setDockTileState(els.btnExportPng, false, "Gagal ekspor");
  }
});

els.btnTheme.addEventListener("click", () => {
  const html = document.documentElement;
  const nextDark = html.getAttribute("data-theme") !== "dark";
  html.setAttribute("data-theme", nextDark ? "dark" : "light");
  els.btnTheme.textContent = nextDark ? "Tema Terang" : "Tema Gelap";
  els.btnTheme.setAttribute("aria-pressed", String(nextDark));
  invalidateChartCache();
  redrawCharts();
});

document.addEventListener("keydown", (e) => {
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.key === "r" || e.key === "R") {
    els.btnResetCounter.click();
  } else if (e.key === " " && state.cameraActive && tag !== "BUTTON") {
    e.preventDefault();
    els.btnPause.click();
  }
});

window.addEventListener("resize", () => {
  invalidateChartCache();
  redrawCharts();
});

// Inisialisasi tampilan awal
redrawCharts();
updateReadoutUI(performance.now() / 1000);
