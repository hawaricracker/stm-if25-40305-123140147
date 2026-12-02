// DSP pipeline: exact JS port of Python SciPy Butterworth (0.1-0.7 Hz), MAD threshold,
// Peak Detection, and double-count-safe Breath Counter.

export const WINDOW_SEC = 30.0;
export const MIN_BPM_SEC = 15.0;
export const FS = 10.0;

// Precomputed scipy.signal.butter(2, [0.1, 0.7], btype='band', fs=10.0, output='sos')
const BUTTER_SOS = [
  [
    0.02785976611713602,
    0.05571953223427204,
    0.02785976611713602,
    1.0,
    -1.508924752924338,
    0.6360497210788614,
  ],
  [
    1.0,
    -2.0,
    1.0,
    1.0,
    -1.9180685547852867,
    0.9227572760595867,
  ],
];

function medianOf(arr) {
  if (!arr.length) return 0;
  const sorted = Float64Array.from(arr).sort();
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]
    : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export function resampleUniform(times, values, fs = FS) {
  const n = times.length;
  if (n < 2) return { tGrid: [], values: [] };

  const t0 = times[0];
  const tEnd = times[n - 1];
  const step = 1.0 / fs;
  const tGrid = [];
  const out = [];

  let j = 0;
  // Match np.arange(t0, tEnd, step) safely with floating tolerance
  for (let t = t0; t < tEnd - 1e-12; t += step) {
    while (j + 1 < n && times[j + 1] < t) {
      j++;
    }
    if (j + 1 >= n) {
      out.push(values[n - 1]);
    } else {
      const dt = times[j + 1] - times[j];
      const frac = dt > 1e-12 ? (t - times[j]) / dt : 0;
      out.push(values[j] + frac * (values[j + 1] - values[j]));
    }
    tGrid.push(t);
  }
  return { tGrid, values: out };
}

export function linearDetrend(x) {
  const n = x.length;
  if (n < 2) return Float64Array.from(x);

  let sumT = 0;
  let sumX = 0;
  for (let i = 0; i < n; i++) {
    sumT += i;
    sumX += x[i];
  }
  const meanT = sumT / n;
  const meanX = sumX / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dt = i - meanT;
    num += dt * (x[i] - meanX);
    den += dt * dt;
  }
  const slope = den > 1e-12 ? num / den : 0;
  const intercept = meanX - slope * meanT;

  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = x[i] - (slope * i + intercept);
  }
  return out;
}

function computeSosZi(sos) {
  const zi = [];
  let scale = 1.0;
  for (let s = 0; s < sos.length; s++) {
    const [b0, b1, b2, , a1, a2] = sos[s];
    const den = 1.0 + a1 + a2;
    const gain = Math.abs(den) > 1e-12 ? (b0 + b1 + b2) / den : 0.0;
    const z1Unit = b2 - a2 * gain;
    const z0Unit = b1 - a1 * gain + z1Unit;
    zi.push([z0Unit * scale, z1Unit * scale]);
    scale *= gain;
  }
  return zi;
}

function sosfiltPass(x, sos, ziBase) {
  const n = x.length;
  let buf = Float64Array.from(x);
  for (let s = 0; s < sos.length; s++) {
    const [b0, b1, b2, , a1, a2] = sos[s];
    let z0 = ziBase[s][0] * x[0];
    let z1 = ziBase[s][1] * x[0];
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const xi = buf[i];
      const yi = b0 * xi + z0;
      z0 = b1 * xi - a1 * yi + z1;
      z1 = b2 * xi - a2 * yi;
      next[i] = yi;
    }
    buf = next;
  }
  return buf;
}

export function sosfiltfilt(x, sos = BUTTER_SOS) {
  const n = x.length;
  if (n < 18) return Float64Array.from(x);

  const padlen = Math.min(3 * (2 * sos.length + 1), n - 1);
  const paddedLen = n + 2 * padlen;
  const padded = new Float64Array(paddedLen);

  // Odd-reflection boundary extension (matches scipy.signal.sosfiltfilt)
  for (let i = 0; i < padlen; i++) {
    padded[i] = 2 * x[0] - x[padlen - i];
  }
  for (let i = 0; i < n; i++) {
    padded[padlen + i] = x[i];
  }
  for (let i = 0; i < padlen; i++) {
    padded[padlen + n + i] = 2 * x[n - 1] - x[n - 2 - i];
  }

  const ziBase = computeSosZi(sos);
  const forward = sosfiltPass(padded, sos, ziBase);

  const reversed = new Float64Array(paddedLen);
  for (let i = 0; i < paddedLen; i++) {
    reversed[i] = forward[paddedLen - 1 - i];
  }
  const backward = sosfiltPass(reversed, sos, ziBase);

  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = backward[paddedLen - 1 - (padlen + i)];
  }
  return out;
}

export function butterworthBandpass(x) {
  return sosfiltfilt(linearDetrend(x), BUTTER_SOS);
}

export function computeMADSigma(values) {
  if (!values.length) return 0;
  const med = medianOf(values);
  const absDev = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    absDev[i] = Math.abs(values[i] - med);
  }
  return 1.4826 * medianOf(absDev);
}

export function findPeaks(sig, { distance = 1, height = -Infinity, prominence = 0 } = {}) {
  const n = sig.length;
  if (n < 3) return [];

  // Step 1: local maxima (handling flat plateaus by midpoint)
  const candidates = [];
  let i = 1;
  while (i < n - 1) {
    if (sig[i - 1] < sig[i]) {
      let iAhead = i;
      while (iAhead + 1 < n && sig[iAhead] === sig[iAhead + 1]) {
        iAhead++;
      }
      if (iAhead + 1 < n && sig[iAhead + 1] < sig[iAhead]) {
        candidates.push((i + iAhead) >> 1);
      }
      i = iAhead + 1;
    } else {
      i++;
    }
  }

  // Step 2: height + prominence filters
  const filtered = [];
  for (let k = 0; k < candidates.length; k++) {
    const p = candidates[k];
    if (sig[p] < height) continue;

    let leftMin = sig[p];
    for (let l = p - 1; l >= 0; l--) {
      if (sig[l] > sig[p]) break;
      if (sig[l] < leftMin) leftMin = sig[l];
    }

    let rightMin = sig[p];
    for (let r = p + 1; r < n; r++) {
      if (sig[r] > sig[p]) break;
      if (sig[r] < rightMin) rightMin = sig[r];
    }

    const prom = sig[p] - Math.max(leftMin, rightMin);
    if (prom >= prominence) {
      filtered.push(p);
    }
  }

  if (distance <= 1 || filtered.length <= 1) return filtered;

  // Step 3: greedy distance suppression by peak amplitude descending
  const order = filtered.map((_, idx) => idx);
  order.sort((a, b) => sig[filtered[b]] - sig[filtered[a]]);

  const keep = new Uint8Array(filtered.length);
  keep.fill(1);
  for (let oi = 0; oi < order.length; oi++) {
    const idx = order[oi];
    if (!keep[idx]) continue;
    const p = filtered[idx];
    for (let other = 0; other < filtered.length; other++) {
      if (other !== idx && keep[other] && Math.abs(filtered[other] - p) < distance) {
        keep[other] = 0;
      }
    }
  }

  const out = [];
  for (let k = 0; k < filtered.length; k++) {
    if (keep[k]) out.push(filtered[k]);
  }
  return out;
}

export function analyzeWindow(
  times,
  values,
  freezeFlags,
  { minPromAbs = 0.15, useButterworth = true } = {}
) {
  const n = times.length;
  if (n < 2) {
    return {
      ready: false,
      duration: 0,
      tGrid: [],
      processed: [],
      freezeMask: [],
      peaks: [],
      bpmPeak: null,
      sigma: 0,
      heightThr: minPromAbs * 0.4,
      promThr: minPromAbs,
      isFlat: true,
    };
  }

  const duration = times[n - 1] - times[0];
  if (duration < 3.0) {
    return {
      ready: false,
      duration,
      tGrid: [],
      processed: [],
      freezeMask: [],
      peaks: [],
      bpmPeak: null,
      sigma: 0,
      heightThr: minPromAbs * 0.4,
      promThr: minPromAbs,
      isFlat: true,
    };
  }

  const { tGrid, values: rawUniform } = resampleUniform(times, values, FS);
  if (tGrid.length < 30) {
    return {
      ready: false,
      duration,
      tGrid: [],
      processed: [],
      freezeMask: [],
      peaks: [],
      bpmPeak: null,
      sigma: 0,
      heightThr: minPromAbs * 0.4,
      promThr: minPromAbs,
      isFlat: true,
    };
  }

  const { values: freezeUniform } = resampleUniform(times, freezeFlags, FS);
  const freezeMask = freezeUniform.map((v) => v > 0.2);

  const processed = useButterworth
    ? butterworthBandpass(rawUniform)
    : linearDetrend(rawUniform);

  const nonFrozen = [];
  for (let i = 0; i < processed.length; i++) {
    if (!freezeMask[i]) nonFrozen.push(processed[i]);
  }
  const scaleSource = nonFrozen.length >= 30 ? nonFrozen : processed;
  const sigma = computeMADSigma(scaleSource);

  const minSigma = minPromAbs * 0.6;
  const heightThr = Math.max(minPromAbs * 0.4, 0.25 * sigma);
  const promThr = Math.max(minPromAbs, 0.50 * sigma);

  if (sigma < minSigma) {
    return {
      ready: true,
      duration,
      tGrid,
      processed,
      freezeMask,
      peaks: [],
      bpmPeak: null,
      sigma,
      heightThr,
      promThr,
      isFlat: true,
    };
  }

  const rawPeaks = findPeaks(processed, {
    distance: Math.floor(1.4 * FS),
    height: heightThr,
    prominence: promThr,
  });
  const peaks = rawPeaks.filter((p) => !freezeMask[p]);

  const validIntervals = [];
  for (let k = 0; k < peaks.length - 1; k++) {
    const p1 = peaks[k];
    const p2 = peaks[k + 1];
    let crossesFreeze = false;
    for (let idx = p1; idx <= p2; idx++) {
      if (freezeMask[idx]) {
        crossesFreeze = true;
        break;
      }
    }
    if (!crossesFreeze) {
      validIntervals.push((p2 - p1) / FS);
    }
  }

  const bpmPeak = validIntervals.length >= 1
    ? 60.0 / medianOf(validIntervals)
    : null;

  return {
    ready: true,
    duration,
    tGrid,
    processed,
    freezeMask,
    peaks,
    bpmPeak,
    sigma,
    heightThr,
    promThr,
    isFlat: false,
  };
}

export function updateCounter(tGrid, peaks, tNow, isFlat, state) {
  if (isFlat || !tGrid.length) return state;
  let { totalNapas, lastPeakTime } = state;
  for (let k = 0; k < peaks.length; k++) {
    const idx = peaks[k];
    const tPeak = tGrid[idx];
    if (tPeak <= tNow - 0.6 && tPeak > lastPeakTime + 1.2) {
      totalNapas += 1;
      lastPeakTime = tPeak;
    }
  }
  return { totalNapas, lastPeakTime };
}
