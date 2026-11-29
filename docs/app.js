'use strict';
/* ==========================================================================
   Parametric EQ Designer
   - RBJ cookbook biquads, exact digital magnitude response
   - Levenberg–Marquardt fitting of N filters to a target curve
   - Classic node editing, free-draw target, image → curve extraction
   ========================================================================== */

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const F_MIN = 20, F_MAX = 20000;
const LMIN = Math.log(F_MIN), LMAX = Math.log(F_MAX);
const MAX_FILTERS = 48, MAX_PER_CURVE = 24, MIN_FILTERS = 2;  // 24 per curve; two curves in Mid/Side or Left/Right matching
const G_MAX = 30;

// Fitting grid (log spaced)
const K = 240;
const GRID = new Float64Array(K);
for (let k = 0; k < K; k++) GRID[k] = Math.exp(LMIN + (LMAX - LMIN) * k / (K - 1));
// Display grid
const KD = 600;
const GRID_D = new Float64Array(KD);
for (let k = 0; k < KD; k++) GRID_D[k] = Math.exp(LMIN + (LMAX - LMIN) * k / (KD - 1));

const TYPES = {
  PK: { name: 'Peak',       gain: true,  apo: 'PK',  qMin: 0.1, qMax: 20, q0: 1 },
  LS: { name: 'Low Shelf',  gain: true,  apo: 'LSC', qMin: 0.3, qMax: 2.5, q0: 0.707 },
  HS: { name: 'High Shelf', gain: true,  apo: 'HSC', qMin: 0.3, qMax: 2.5, q0: 0.707 },
  HP: { name: 'High Pass',  gain: false, apo: 'HPQ', qMin: 0.3, qMax: 8, q0: 0.707 },
  LP: { name: 'Low Pass',   gain: false, apo: 'LPQ', qMin: 0.3, qMax: 8, q0: 0.707 },
  NO: { name: 'Notch',      gain: false, apo: 'NO',  qMin: 0.3, qMax: 50, q0: 4 },
  BP: { name: 'Band Pass',  gain: false, apo: 'BP',  qMin: 0.1, qMax: 20, q0: 1 },
};
const TYPE_ORDER = ['PK', 'LS', 'HS', 'HP', 'LP', 'NO', 'BP'];
const FIT_TYPES = ['AUTO', 'PK', 'LS', 'HS', 'HP', 'LP', 'NO'];

/* ---------------------------------- DSP ---------------------------------- */

function coeffs(type, f, g, q, fs) {
  f = clamp(f, 1, fs * 0.4999);
  const w0 = 2 * Math.PI * f / fs, cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = sw / (2 * q);
  const A = Math.pow(10, g / 40);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'PK':
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
    case 'LS': {
      const sa = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cw + sa); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sa);
      a0 = (A + 1) + (A - 1) * cw + sa; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sa; break;
    }
    case 'HS': {
      const sa = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cw + sa); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sa);
      a0 = (A + 1) - (A - 1) * cw + sa; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sa; break;
    }
    case 'LP':
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'HP':
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'NO':
      b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'BP':
      b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    default:
      return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

const trigCache = new Map();
function trigFor(freqs, fs) {
  const key = freqs === GRID ? 'g' + fs : freqs === GRID_D ? 'd' + fs : null;
  let t = key && trigCache.get(key);
  if (!t) {
    const n = freqs.length, c1 = new Float64Array(n), c2 = new Float64Array(n);
    for (let k = 0; k < n; k++) { const w = 2 * Math.PI * freqs[k] / fs; c1[k] = Math.cos(w); c2[k] = Math.cos(2 * w); }
    t = { c1, c2, n };
    if (key) trigCache.set(key, t);
  }
  return t;
}

function respDb(c, T, out, add) {
  const { b0, b1, b2, a1, a2 } = c;
  const nA = b0 * b0 + b1 * b1 + b2 * b2, nB = 2 * (b0 * b1 + b1 * b2), nC = 2 * b0 * b2;
  const dA = 1 + a1 * a1 + a2 * a2, dB = 2 * (a1 + a1 * a2), dC = 2 * a2;
  const { c1, c2, n } = T;
  for (let k = 0; k < n; k++) {
    const num = nA + nB * c1[k] + nC * c2[k];
    const den = dA + dB * c1[k] + dC * c2[k];
    const v = 10 * Math.log10(Math.max(num, 1e-30) / Math.max(den, 1e-30));
    out[k] = add ? out[k] + v : v;
  }
  return out;
}

const filterCoeffs = (fl, fs) => coeffs(fl.type, fl.f, TYPES[fl.type].gain ? fl.g : 0, fl.q, fs);

// Cut slopes: 12 dB/oct = one biquad; steeper slopes cascade Butterworth sections (n = slope / 6),
// odd orders add a first-order section. The band's Q shapes the most resonant section, so Q 0.707 = pure Butterworth.
const SLOPES = [12, 18, 24, 30, 36, 48, 72, 96];
// which slopes each shape offers (bell, notch and band pass are built from whole pairs of sections)
const SLOPES_BY_TYPE = { PK: [12, 24, 36, 48, 72, 96], HP: SLOPES, LP: SLOPES, LS: SLOPES, HS: SLOPES, NO: [12, 24, 36, 48, 72, 96], BP: [12, 24, 36, 48, 72, 96] };
const hasSlope = (t) => !!SLOPES_BY_TYPE[t];
const slopesFor = (t) => SLOPES_BY_TYPE[t] || [12];
const slopeOf = (fl) => (hasSlope(fl.type) && slopesFor(fl.type).includes(+fl.slope) ? +fl.slope : 12);
function firstOrder(type, f, fs) {
  const K = Math.tan(Math.PI * clamp(f, 1, fs * 0.4999) / fs), a1 = (K - 1) / (K + 1);
  return type === 'LP' ? { b0: K / (K + 1), b1: K / (K + 1), b2: 0, a1, a2: 0 } : { b0: 1 / (K + 1), b1: -1 / (K + 1), b2: 0, a1, a2: 0 };
}
// Butterworth second-order section Qs for order n (odd orders: angles kπ/n plus a first-order section)
function butterQs(n) {
  const qs = [], pairs = Math.floor(n / 2);
  for (let k = 1; k <= pairs; k++) {
    const th = n % 2 ? (k * Math.PI) / n : ((2 * k - 1) * Math.PI) / (2 * n);
    qs.push(1 / (2 * Math.cos(th)));
  }
  return qs.sort((a, b) => a - b);
}
// first-order shelf (6 dB/oct), gain in dB, mid-gain point at f (bilinear, pre-warped)
function firstOrderShelf(type, f, g, fs) {
  const K = Math.tan(Math.PI * clamp(f, 1, fs * 0.4999) / fs), A = Math.pow(10, g / 20), r = Math.sqrt(A);
  let b0, b1, a0, a1;
  if (type === 'LS') { b0 = 1 + r * K; b1 = -1 + r * K; a0 = 1 + K / r; a1 = -1 + K / r; }
  else { b0 = A + r * K; b1 = -A + r * K; a0 = 1 + r * K; a1 = -1 + r * K; }
  return { b0: b0 / a0, b1: b1 / a0, b2: 0, a1: a1 / a0, a2: 0 };
}
// how a band is built: a list of sections { type, f, g, q, order } (order 1 = first-order section)
function sectionSpecs(fl) {
  const slope = slopeOf(fl), g = TYPES[fl.type].gain ? fl.g : 0;
  if (slope === 12) return [{ type: fl.type, f: fl.f, g, q: fl.q, order: 2 }];
  const t = fl.type;
  if (t === 'HP' || t === 'LP' || t === 'LS' || t === 'HS') {
    // Butterworth-style cascade; shelves split the gain so the total boost/cut is unchanged
    const n = slope / 6, qs = butterQs(n), shelf = t === 'LS' || t === 'HS';
    qs[qs.length - 1] *= fl.q / Math.SQRT1_2;
    const out = qs.map((q) => ({ type: t, f: fl.f, g: shelf ? (g * 2) / n : 0, q, order: 2 }));
    if (n % 2) out.push({ type: t, f: fl.f, g: shelf ? g / n : 0, q: 0, order: 1 });
    return out;
  }
  // notch / band pass: m identical sections, Q widened so the −3 dB bandwidth stays the same
  const m = slope / 12;
  const q = t === 'NO' ? fl.q * Math.sqrt(Math.pow(2, -1 / m) / (1 - Math.pow(2, -1 / m))) : fl.q * Math.sqrt(Math.pow(2, 1 / m) - 1);
  return Array.from({ length: m }, () => ({ type: t, f: fl.f, g: 0, q, order: 2 }));
}
// Higher-order bell: a Butterworth-style low-shelf prototype (order n = slope/12, gain split like the shelves)
// moved to the bell's centre with the low-pass→band-pass transform s → Q(s/ω0 + ω0/s), then bilinear (pre-warped).
// n = 1 gives exactly the standard (RBJ) bell; higher n keeps the peak gain and Q-width but steepens the flanks.
function bellSections(fl, fs) {
  const n = slopeOf(fl) / 12, B = fl.q, K = Math.tan(Math.PI * clamp(fl.f, 1, fs * 0.4999) / fs);
  const C = (re, im = 0) => ({ re, im });
  const add = (a, b) => C(a.re + b.re, a.im + b.im), sub = (a, b) => C(a.re - b.re, a.im - b.im);
  const mul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
  const div = (a, b) => { const q = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / q, (a.im * b.re - a.re * b.im) / q); };
  const sqrtc = (a) => { const r = Math.hypot(a.re, a.im); const im = Math.sqrt(Math.max(0, (r - a.re) / 2)); return C(Math.sqrt(Math.max(0, (r + a.re) / 2)), a.im < 0 ? -im : im); };
  const quad = (a, b, c) => { const dd = b * b - 4 * a * c; if (dd >= 0) { const s = Math.sqrt(dd); return [C((-b + s) / (2 * a)), C((-b - s) / (2 * a))]; } const s = Math.sqrt(-dd); return [C(-b / (2 * a), s / (2 * a)), C(-b / (2 * a), -s / (2 * a))]; };
  // prototype roots (corner at 1 rad/s, monic, unity gain at s → ∞)
  const zs = [], ps = [];
  const gSec = n === 1 ? 0 : (fl.g * 2) / n;
  if (n >= 2) for (const q of butterQs(n)) {
    const A = Math.pow(10, gSec / 40), r = Math.sqrt(A) / q;
    zs.push(...quad(1, r, A)); ps.push(...quad(A, r, 1));
  }
  if (n % 2) { const g1 = n === 1 ? fl.g : fl.g / n, r = Math.pow(10, g1 / 40); zs.push(C(-r)); ps.push(C(-1 / r)); }
  // band-pass transform of each root r: s² − (r/B)s + 1 = 0 (normalised), then s = K·σ and z = (1 + s)/(1 − s)
  const toZ = (roots) => roots.flatMap((r) => {
    const c = div(r, C(B)), h = mul(c, C(0.5)), disc = sqrtc(sub(mul(h, h), C(1)));
    return [add(h, disc), sub(h, disc)].map((s) => { const sk = mul(s, C(K)); return div(add(C(1), sk), sub(C(1), sk)); });
  });
  const pairUp = (roots) => {   // conjugate pairs (and leftover reals) → [ [1, c1, c2] ]
    const left = roots.slice(), out = [];
    while (left.length) {
      const a = left.shift();
      let k = left.findIndex((b) => Math.abs(b.re - a.re) < 1e-7 && Math.abs(b.im + a.im) < 1e-7);
      if (k < 0) k = left.findIndex((b) => Math.abs(b.im) < 1e-9 && Math.abs(a.im) < 1e-9);
      if (k < 0) k = 0;
      const b = left.splice(k, 1)[0];
      out.push({ c1: -(a.re + b.re), c2: a.re * b.re - a.im * b.im, ang: Math.abs(Math.atan2(a.im, a.re)) });
    }
    return out.sort((x, y) => x.ang - y.ang);
  };
  const Zq = pairUp(toZ(zs)), Pq = pairUp(toZ(ps));
  const secs = Pq.map((p, i) => ({ b0: 1, b1: Zq[i].c1, b2: Zq[i].c2, a1: p.c1, a2: p.c2 }));
  // unity gain at DC (the bell's skirts sit at 0 dB)
  let num = 1, den = 1;
  for (const s of secs) { num *= s.b0 + s.b1 + s.b2; den *= 1 + s.a1 + s.a2; }
  const k = Math.abs(num) > 1e-300 ? den / num : 1;
  secs[0] = { ...secs[0], b0: secs[0].b0 * k, b1: secs[0].b1 * k, b2: secs[0].b2 * k };
  return secs;
}
function filterSections(fl, fs) {
  if (fl.type === 'PK' && slopeOf(fl) > 12) return bellSections(fl, fs);
  return sectionSpecs(fl).map((s) => (s.order === 1
    ? (s.type === 'LS' || s.type === 'HS' ? firstOrderShelf(s.type, s.f, s.g, fs) : firstOrder(s.type, s.f, fs))
    : coeffs(s.type, s.f, s.g, s.q, fs)));
}
// magnitude (dB) of a whole band, all its sections
function filterResp(fl, fs, T, out) {
  const secs = filterSections(fl, fs);
  respDb(secs[0], T, out, false);
  for (let i = 1; i < secs.length; i++) respDb(secs[i], T, out, true);
  return out;
}

// Channel placement per band. Processing order everywhere: Stereo → Mid/Side → Left/Right.
const PLACES = ['ST', 'L', 'R', 'M', 'S'];
const PLACE_NAME = { ST: 'Stereo', L: 'Left', R: 'Right', M: 'Mid', S: 'Side' };
const PLACE_COLOR = { L: '#4ea8ff', R: '#ff5d6c', M: '#b58cff', S: '#ffbf3c' };
const placeOf = (fl) => (PLACES.includes(fl.place) ? fl.place : 'ST');

/* -------------------------------- Fitting -------------------------------- */

function qBounds(type) { return [TYPES[type].qMin, TYPES[type].qMax]; }

function meanRange(arr, a, b) {
  let s = 0, n = 0;
  for (let k = 0; k < K; k++) if (GRID[k] >= a && GRID[k] <= b) { s += arr[k]; n++; }
  return n ? s / n : 0;
}

function smoothArr(a, passes = 1) {
  let x = Float64Array.from(a);
  for (let p = 0; p < passes; p++) {
    const y = new Float64Array(x.length);
    for (let k = 0; k < x.length; k++) {
      const l = x[Math.max(0, k - 1)], r = x[Math.min(x.length - 1, k + 1)];
      y[k] = 0.25 * l + 0.5 * x[k] + 0.25 * r;
    }
    x = y;
  }
  return x;
}

function placePeak(fl, res) {
  const r = smoothArr(res, 2);
  let best = -1, bv = 0;
  for (let k = 0; k < K; k++) { const v = Math.abs(r[k]); if (v > bv) { bv = v; best = k; } }
  if (best < 0 || bv < 0.05) { fl.g = 0; fl.q = 1; return; }
  const g = r[best], half = Math.abs(g) / 2, sgn = Math.sign(g);
  let kl = best, kr = best;
  while (kl > 0 && r[kl] * sgn > half) kl--;
  while (kr < K - 1 && r[kr] * sgn > half) kr++;
  const bw = Math.max(0.08, Math.log2(GRID[kr] / GRID[kl]));
  const p = Math.pow(2, bw);
  fl.f = GRID[best];
  fl.g = clamp(g, -G_MAX, G_MAX);
  fl.q = clamp(Math.sqrt(p) / (p - 1), 0.2, 12);
}

function modelOf(F, fs, freqs = GRID) {
  const T = trigFor(freqs, fs);
  const out = new Float64Array(T.n), tmp = new Float64Array(T.n);
  for (const fl of F) { filterResp(fl, fs, T, tmp); for (let k = 0; k < T.n; k++) out[k] += tmp[k]; }
  return out;
}

function initParams(types, target, fs, slopes = []) {
  const F = types.map((t, i) => ({ type: t, f: 1000, g: 0, q: TYPES[t].q0, slope: slopes[i] || 12 }));
  const model = new Float64Array(K);
  const T = trigFor(GRID, fs);
  const tmp = new Float64Array(K);
  const add = (fl) => { filterResp(fl, fs, T, tmp); for (let k = 0; k < K; k++) model[k] += tmp[k]; };
  const res = () => target.map((v, k) => v - model[k]);

  for (const fl of F) {
    if (fl.type === 'PK') continue;
    const r = res();
    switch (fl.type) {
      case 'LS': fl.f = 100; fl.g = clamp(meanRange(r, 20, 40), -G_MAX, G_MAX); break;
      case 'HS': fl.f = 8000; fl.g = clamp(meanRange(r, 14000, 20000), -G_MAX, G_MAX); break;
      case 'HP': {
        const ref = meanRange(r, 200, 1500); let f = 25;
        for (let k = 0; k < K; k++) if (r[k] > ref - 3) { f = GRID[k]; break; }
        fl.f = clamp(f, 15, 3000); break;
      }
      case 'LP': {
        const ref = meanRange(r, 500, 4000); let f = 19000;
        for (let k = K - 1; k >= 0; k--) if (r[k] > ref - 3) { f = GRID[k]; break; }
        fl.f = clamp(f, 300, 21000); break;
      }
      case 'NO': { let bi = 0; for (let k = 0; k < K; k++) if (r[k] < r[bi]) bi = k; fl.f = GRID[bi]; break; }
    }
    add(fl);
  }
  for (const fl of F) {
    if (fl.type !== 'PK') continue;
    placePeak(fl, res());
    add(fl);
  }
  return F;
}

// Cholesky solve of symmetric positive-definite system; returns null on failure
function cholSolve(A, b, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      if (i === j) { if (s <= 0) return null; L[i * n + i] = Math.sqrt(s); }
      else L[i * n + j] = s / L[j * n + j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]; y[i] = s / L[i * n + i]; }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
  return x;
}

function fitWeights() {
  const w = new Float64Array(K);
  for (let k = 0; k < K; k++) w[k] = GRID[k] > 16000 ? 0.4 : 1;
  return w;
}

const REG = 0.0003; // gain regularization (dB^2 per dB^2 of gain) – discourages opposing peak pairs

function gainLimit(target) {
  let mx = 0; for (let k = 0; k < K; k++) mx = Math.max(mx, Math.abs(target[k]));
  return clamp(mx * 1.5 + 4, 6, G_MAX);
}

function lm(F, target, fs, maxIter = 150) {
  const T = trigFor(GRID, fs);
  const gLim = gainLimit(target);
  const W = fitWeights();
  const fHi = Math.min(22000, fs * 0.48);
  const P = [];
  F.forEach((fl, i) => { P.push({ i, k: 'f' }); if (TYPES[fl.type].gain) P.push({ i, k: 'g' }); P.push({ i, k: 'q' }); });
  const m = P.length;
  const getP = (fl, k) => (k === 'f' ? Math.log(fl.f) : k === 'g' ? fl.g : Math.log(fl.q));
  const setP = (fl, k, v) => {
    if (k === 'f') fl.f = clamp(Math.exp(v), fl.type === 'HP' || fl.type === 'LS' ? 10 : 20, fl.type === 'LP' || fl.type === 'HS' ? fHi : Math.min(fHi, 20000));
    else if (k === 'g') fl.g = clamp(v, -gLim, gLim);
    else { const [a, b] = qBounds(fl.type); fl.q = clamp(Math.exp(v), a, b); }
  };
  const gIdx = P.map((p, j) => (p.k === 'g' ? j : -1)).filter((j) => j >= 0);
  const curveOf = (fl, out) => filterResp(fl, fs, T, out);
  const lossOf = (curves, FF) => {
    let s = 0;
    for (let k = 0; k < K; k++) { let v = -target[k]; for (const c of curves) v += c[k]; s += W[k] * v * v; }
    for (const fl of FF) if (TYPES[fl.type].gain) s += K * REG * fl.g * fl.g;
    return s / K;
  };
  F.forEach((fl) => { if (TYPES[fl.type].gain) fl.g = clamp(fl.g, -gLim, gLim); });

  let curves = F.map((fl) => curveOf(fl, new Float64Array(K)));
  let loss = lossOf(curves, F);
  let lambda = 1e-2;
  const J = Array.from({ length: m }, () => new Float64Array(K));
  const tmpA = new Float64Array(K), tmpB = new Float64Array(K);
  let needJ = true, stall = 0;

  for (let it = 0; it < maxIter; it++) {
    if (needJ) {
      for (let j = 0; j < m; j++) {
        const { i, k } = P[j];
        const v = getP(F[i], k), h = k === 'g' ? 0.01 : 0.002;
        const fp = { ...F[i] }, fm = { ...F[i] };
        setP(fp, k, v + h); setP(fm, k, v - h);
        const dv = getP(fp, k) - getP(fm, k);
        if (dv === 0) { J[j].fill(0); continue; }
        curveOf(fp, tmpA); curveOf(fm, tmpB);
        for (let q = 0; q < K; q++) J[j][q] = (tmpA[q] - tmpB[q]) / dv;
      }
      needJ = false;
    }
    // residual
    const r = new Float64Array(K);
    for (let q = 0; q < K; q++) { let v = -target[q]; for (const c of curves) v += c[q]; r[q] = v; }
    const A = new Float64Array(m * m), g = new Float64Array(m);
    for (let a = 0; a < m; a++) {
      const Ja = J[a];
      let s = 0; for (let q = 0; q < K; q++) s += W[q] * Ja[q] * r[q]; g[a] = -s;
      for (let b = 0; b <= a; b++) {
        const Jb = J[b]; let t = 0;
        for (let q = 0; q < K; q++) t += W[q] * Ja[q] * Jb[q];
        A[a * m + b] = A[b * m + a] = t;
      }
    }
    for (const j of gIdx) { const fl = F[P[j].i]; A[j * m + j] += K * REG; g[j] -= K * REG * fl.g; }
    let improved = false;
    for (let tries = 0; tries < 8 && !improved; tries++) {
      const M = Float64Array.from(A);
      for (let d = 0; d < m; d++) M[d * m + d] += lambda * (A[d * m + d] + 1e-6) + 1e-9;
      const delta = cholSolve(M, g, m);
      if (!delta) { lambda *= 10; continue; }
      const Fc = F.map((fl) => ({ ...fl }));
      for (let j = 0; j < m; j++) { const { i, k } = P[j]; setP(Fc[i], k, getP(F[i], k) + delta[j]); }
      const cc = Fc.map((fl) => curveOf(fl, new Float64Array(K)));
      const lc = lossOf(cc, Fc);
      if (lc < loss) {
        const rel = (loss - lc) / Math.max(loss, 1e-12);
        for (let i = 0; i < F.length; i++) Object.assign(F[i], Fc[i]);
        curves = cc; loss = lc; lambda = Math.max(lambda / 3, 1e-7); improved = true; needJ = true;
        stall = rel < 1e-5 ? stall + 1 : 0;
      } else lambda *= 4;
    }
    if (!improved || stall > 4 || loss < 1e-6) break;
  }
  return loss;
}

function fitFilters(target, slots, fs, slopes = []) {
  // Candidate type sets for "Auto" slots: all peaks, + low shelf, + high shelf, + both
  const autos = slots.map((t, i) => (t === 'AUTO' ? i : -1)).filter((i) => i >= 0);
  const hasLow = slots.includes('LS') || slots.includes('HP');
  const hasHigh = slots.includes('HS') || slots.includes('LP');
  const base = slots.map((s) => (s === 'AUTO' ? 'PK' : s));
  const candidates = [base];
  const withShelves = (lo, hi) => {
    const t = base.slice(); let a = 0;
    if (lo) t[autos[a++]] = 'LS';
    if (hi) t[autos[a++]] = 'HS';
    return t;
  };
  if (autos.length >= 2 && !hasLow) candidates.push(withShelves(true, false));
  if (autos.length >= 2 && !hasHigh) candidates.push(withShelves(false, true));
  if (autos.length >= 3 && !hasLow && !hasHigh) candidates.push(withShelves(true, true));
  // quick screening pass, then full refinement on the best one or two
  const screened = candidates.map((types) => {
    const F = initParams(types, target, fs, slopes);
    return { types, F, L: lm(F, target, fs, 60) };
  }).sort((a, b) => a.L - b.L).slice(0, 2);

  let best = null;
  for (const sc of screened) {
    let F = sc.F;
    let L = lm(F, target, fs, 160);
    // Shelf restarts: shelves easily get trapped (e.g. at a Q bound) — try a few corner frequencies
    F.forEach((fl, i) => {
      if (fl.type !== 'LS' && fl.type !== 'HS') return;
      const cands = fl.type === 'LS' ? [60, 120, 250, 500] : [3000, 6000, 10000, 15000];
      for (const fc of cands) {
        if (Math.abs(Math.log(fc / F[i].f)) < 0.35) continue;
        const F2 = F.map((x) => ({ ...x }));
        F2[i].f = fc; F2[i].q = 0.707;
        const L2 = lm(F2, target, fs, 120);
        if (L2 < L * 0.98) { F = F2; L = L2; }
      }
    });
    // Refinement (basin hopping): move the least useful peak onto the largest remaining error, keep if better
    const W = fitWeights();
    const lossWithout = (F0, skip) => {
      const m = modelOf(F0.filter((_, j) => j !== skip), fs);
      let s = 0; for (let k = 0; k < K; k++) { const e = m[k] - target[k]; s += W[k] * e * e; } return s / K;  // ranking only
    };
    const tried = new Set();
    let fails = 0;
    const rounds = Math.min(10, 4 + Math.ceil(F.length / 4));
    for (let round = 0; round < rounds && fails < 3 && L > 1e-4; round++) {
      const peaks = F.map((fl, i) => i).filter((i) => F[i].type === 'PK');
      if (!peaks.length) break;
      const ranked = peaks.map((i) => ({ i, c: lossWithout(F, i) })).sort((a, b) => a.c - b.c);
      const pick = ranked.find((r) => !tried.has(r.i + ':' + Math.round(F[r.i].f)));
      if (!pick) break;
      tried.add(pick.i + ':' + Math.round(F[pick.i].f));
      const F2 = F.map((fl) => ({ ...fl }));
      const model = modelOf(F2.filter((_, j) => j !== pick.i), fs);
      placePeak(F2[pick.i], target.map((v, k) => v - model[k]));
      const L2 = lm(F2, target, fs, 160);
      if (L2 < L * 0.98) { F = F2; L = L2; fails = 0; } else fails++;
    }
    if (!best || L < best.L) best = { F, L };
  }
  return best;
}

/* --------------------------------- State --------------------------------- */

const S = {
  mode: 'classic',
  fs: 48000,
  range: 12,
  filters: [],
  target: null,       // Float64Array(K) or null
  targetSet: null,    // { basis: 'MS' | 'LR', curves: { M, S } | { L, R } } from audio matching, or null
  selected: -1,
  showTarget: true,
  showBands: true,
};

let nextId = 1;
function mkFilter(slot, f, g = 0, q) {
  const type = slot === 'AUTO' ? 'PK' : slot;
  return { id: nextId++, slot, type, f, g, q: q ?? TYPES[type].q0, on: true, slope: 12, place: 'ST' };
}

function defaultFilters() {
  return [
    mkFilter('LS', 90, 3, 0.7),
    mkFilter('PK', 250, -2.5, 1.2),
    mkFilter('PK', 1200, 1.5, 1.0),
    mkFilter('PK', 3800, 2.5, 2.2),
    mkFilter('HS', 10000, -2, 0.7),
  ];
}

const BAND_HUES = [12, 200, 45, 285, 150, 335, 222, 28, 175, 260, 95, 355];
function filterColor(i, a = 1) {
  const h = i < BAND_HUES.length ? BAND_HUES[i] : (i * 137.508 + 160) % 360;
  return `hsla(${h}, 88%, 55%, ${a})`;
}
// dark number on light hues (yellow, lime, green, cyan), white elsewhere
function filterInk(i) {
  const h = i < BAND_HUES.length ? BAND_HUES[i] : (i * 137.508 + 160) % 360;
  return h >= 38 && h <= 190 ? '#0c0d0d' : '#fff';
}

function activeFilters() { return S.filters.filter((f) => f.on); }

function usedChannels() { const s = new Set(activeFilters().map(placeOf)); return ['M', 'S', 'L', 'R'].filter((c) => s.has(c)); }
function channelFilters(ch) { return activeFilters().filter((f) => { const p = placeOf(f); return p === 'ST' || p === ch; }); }
function totalCurve(freqs) {
  return modelOf(usedChannels().length ? activeFilters().filter((f) => placeOf(f) === 'ST') : activeFilters(), S.fs, freqs);
}

function preampDb() {
  let mx = -Infinity;
  for (const c of [totalCurve(GRID_D), ...usedChannels().map((ch) => modelOf(channelFilters(ch), S.fs, GRID_D))]) for (const v of c) mx = Math.max(mx, v);
  return mx > 0 ? -mx : 0;
}

/* ------------------------------ Output gain ------------------------------ */
// One output level for the exports (Preamp / Output Level), the WAV download, With EQ playback and the plugin.
// Auto gain keeps the loudness (weighted by track A's spectrum when loaded, else pink noise); Preamp turns down by
// the biggest boost so nothing clips; Unity applies none. Dragging the slider switches to Manual; picking a rule again resets it.
const OUT = { mode: 'preamp', manual: 0, dragging: false };
const fmtDb = (db) => (db > 0.05 ? '+' : db < -0.05 ? '−' : '') + Math.abs(db).toFixed(1) + ' dB';
function autoGainDb() {
  const freqs = GRID, n = freqs.length, w = new Float64Array(n);
  const sp = typeof AUD !== 'undefined' ? AUD.spec : null, pw = sp ? (sp.kind === 'match' ? sp.pa : sp.sxx) : null;
  for (let k = 0; k < n; k++) {
    if (pw) { const bin = Math.min(pw.length - 1, Math.max(1, Math.round(freqs[k] * NFFT / AFS))); w[k] = pw[bin] * freqs[k]; }
    else w[k] = 1;   // log-spaced grid: equal weight per point = pink noise
  }
  const chans = usedChannels();
  let paths;
  if (!chans.length) paths = [[activeFilters(), 1]];
  else {
    const a = typeof AUD !== 'undefined' && AUD.slots.a;
    const side = a && a.sideDb !== undefined ? Math.pow(10, Math.max(-60, a.sideDb) / 10) : 0.06;
    paths = [];
    if (chans.includes('M') || chans.includes('S')) paths.push([channelFilters('M'), 1], [channelFilters('S'), side]);
    if (chans.includes('L') || chans.includes('R')) paths.push([channelFilters('L'), 0.5], [channelFilters('R'), 0.5]);
  }
  let e0 = 0, e1 = 0;
  for (const [list, pwt] of paths) {
    const h = modelOf(list, S.fs, freqs);
    for (let k = 0; k < n; k++) { e0 += pwt * w[k]; e1 += pwt * w[k] * Math.pow(10, h[k] / 10); }
  }
  return e0 > 0 && e1 > 0 ? clamp(-10 * Math.log10(e1 / e0), -24, 24) : 0;
}
function outputGainDb() {
  const db = OUT.mode === 'manual' ? OUT.manual : OUT.mode === 'auto' ? autoGainDb() : OUT.mode === 'preamp' ? preampDb() : 0;
  const sl = document.getElementById('outGainSlider');
  if (sl && !OUT.dragging) { sl.value = String(db); document.getElementById('outGainVal').textContent = fmtDb(db); }   // follows the rule until dragged
  return db;
}
function setOutGain(mode, manual) {
  if (['auto', 'preamp', 'unity', 'manual'].includes(mode)) OUT.mode = mode;
  if (typeof manual === 'number' && isFinite(manual)) OUT.manual = clamp(manual, -24, 24);
  const sel = document.getElementById('outGain'); if (sel) sel.value = OUT.mode;
  try { localStorage.setItem('peq-out', JSON.stringify({ mode: OUT.mode, manual: OUT.manual })); } catch (e) { /* storage unavailable */ }
  outputGainDb();
  if (typeof refreshAll === 'function' && S.filters) { draw(); renderOutput(); }
  if (typeof plLevels === 'function' && PLAY.n) plLevels();
}

/* --------------------------------- Graph --------------------------------- */

const cv = $('#graph');
const ctx = cv.getContext('2d');
const PAD = { l: 46, r: 26, t: 20, b: 32 }; // room for dB labels left, half of the "20k" label right, balanced top/bottom
let GW = 0, GH = 0;

function resizeGraph() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  GW = r.width; GH = r.height;
  draw();
}

const fx = (f) => PAD.l + (Math.log(f) - LMIN) / (LMAX - LMIN) * (GW - PAD.l - PAD.r);
const xf = (x) => Math.exp(LMIN + clamp((x - PAD.l) / (GW - PAD.l - PAD.r), 0, 1) * (LMAX - LMIN));
const dy = (d) => PAD.t + (S.range - d) / (2 * S.range) * (GH - PAD.t - PAD.b);
const yd = (y) => S.range - (y - PAD.t) / (GH - PAD.t - PAD.b) * 2 * S.range;

function fmtF(f) { return f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : Math.round(f) + ''; }

// canvas palette per theme (the image overlay keeps fixed colours: it is drawn over the photo)
const CANVAS_THEMES = {
  light: { gridMajor: 'rgba(12,13,13,.10)', gridMinor: 'rgba(12,13,13,.045)', zero: 'rgba(12,13,13,.35)', gridDb: 'rgba(12,13,13,.07)',
    label: '#73848c', target: '#73848c', curve: '#0c0d0d', fillA: 'rgba(12,13,13,.09)', fillB: 'rgba(12,13,13,.01)',
    shadow: 'rgba(12,13,13,.18)', off: '#b9c1c5', ring: 'rgba(255,255,255,.9)', ringSel: '#0c0d0d',
    chip: '#fff', chipText: '#0c0d0d', chipShadow: 'rgba(12,13,13,.1)', empty: 'rgba(115,132,140,.75)',
    specA: 'rgba(60,140,190,.55)', specB: 'rgba(235,120,50,.6)' },
  dark: { gridMajor: 'rgba(255,255,255,.10)', gridMinor: 'rgba(255,255,255,.04)', zero: 'rgba(255,255,255,.38)', gridDb: 'rgba(255,255,255,.07)',
    label: '#8d9ba2', target: '#9fb0b8', curve: '#f2f5f6', fillA: 'rgba(255,255,255,.10)', fillB: 'rgba(255,255,255,.01)',
    shadow: 'rgba(0,0,0,.5)', off: '#4b5458', ring: 'rgba(14,16,17,.9)', ringSel: '#f2f5f6',
    chip: '#2a2f32', chipText: '#eef1f2', chipShadow: 'rgba(0,0,0,.4)', empty: 'rgba(141,155,162,.8)',
    specA: 'rgba(200,237,255,.5)', specB: 'rgba(252,161,98,.6)' },
};
const CT = () => CANVAS_THEMES[document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'];

function handlePos(fl) {
  const x = fx(clamp(fl.f, F_MIN, F_MAX));
  let d;
  if (TYPES[fl.type].gain) d = fl.g;
  else if (fl.type === 'HP' || fl.type === 'LP') d = 20 * Math.log10(fl.q);
  else if (fl.type === 'NO') d = -S.range * 0.75;
  else d = 0;
  return { x, y: dy(clamp(d, -S.range, S.range)) };
}

function draw() {
  if (!GW) return;
  const P = CT();
  ctx.clearRect(0, 0, GW, GH);
  const x0 = PAD.l, x1 = GW - PAD.r, y0 = PAD.t, y1 = GH - PAD.b;

  // grid
  ctx.lineWidth = 1; ctx.font = '300 11px "Noto Sans", Arial, sans-serif'; ctx.textBaseline = 'middle';
  const decades = [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000];
  const labels = new Set([20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]);
  for (const f of decades) {
    const x = Math.round(fx(f)) + 0.5;
    ctx.strokeStyle = labels.has(f) ? P.gridMajor : P.gridMinor;
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke();
    if (labels.has(f)) { ctx.fillStyle = P.label; ctx.textAlign = 'center'; ctx.fillText(fmtF(f), x, y1 + 14); }
  }
  const step = S.range <= 6 ? 2 : S.range <= 12 ? 3 : 6;
  for (let d = -S.range; d <= S.range + 1e-9; d += step) {
    const y = Math.round(dy(d)) + 0.5;
    ctx.strokeStyle = d === 0 ? P.zero : P.gridDb;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    ctx.fillStyle = P.label; ctx.textAlign = 'right'; ctx.fillText((d > 0 ? '+' : '') + d, x0 - 6, y);
  }

  ctx.save();
  ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();

  // individual bands
  const T = trigFor(GRID_D, S.fs);
  const tmp = new Float64Array(KD);
  if (S.showBands) {
    S.filters.forEach((fl, i) => {
      if (!fl.on) return;
      filterResp(fl, S.fs, T, tmp);
      const sel = i === S.selected;
      ctx.beginPath();
      for (let k = 0; k < KD; k++) { const x = fx(GRID_D[k]), y = dy(clamp(tmp[k], -S.range * 3, S.range * 3)); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.strokeStyle = filterColor(i, sel ? 1 : 0.6); ctx.lineWidth = sel ? 2 : 1.2; ctx.stroke();
      if (sel) {
        ctx.lineTo(x1, dy(0)); ctx.lineTo(x0, dy(0)); ctx.closePath();
        ctx.fillStyle = filterColor(i, 0.16); ctx.fill();
      }
    });
  }

  // measured spectra (audio mode)
  if (S.mode === 'audio' && (AUD.view || AUD.slots.a)) drawMatchRange(P);
  if (S.mode === 'audio' && AUD.view) drawSpectra(P);

  // target
  if (S.target && S.showTarget) {
    ctx.beginPath();
    for (let k = 0; k < K; k++) { const x = fx(GRID[k]), y = dy(S.target[k]); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.setLineDash([2, 5]); ctx.lineCap = 'round'; ctx.strokeStyle = P.target; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'butt';
  }
  if (S.targetSet && S.showTarget) {
    for (const [ch, t] of Object.entries(S.targetSet.curves)) {
      ctx.beginPath();
      for (let k = 0; k < K; k++) { const x = fx(GRID[k]), y = dy(clamp(t[k], -S.range * 3, S.range * 3)); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.setLineDash([2, 5]); ctx.lineCap = 'round'; ctx.strokeStyle = PLACE_COLOR[ch]; ctx.globalAlpha = 0.85; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.setLineDash([]); ctx.lineCap = 'butt'; ctx.globalAlpha = 1;
    }
  }

  // total
  const tot = totalCurve(GRID_D);
  ctx.beginPath();
  for (let k = 0; k < KD; k++) { const x = fx(GRID_D[k]), y = dy(clamp(tot[k], -S.range * 3, S.range * 3)); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
  const grad = ctx.createLinearGradient(0, y0, 0, y1);
  grad.addColorStop(0, P.fillA); grad.addColorStop(0.5, P.fillB); grad.addColorStop(1, P.fillA);
  ctx.strokeStyle = P.curve; ctx.lineWidth = 2; ctx.stroke();
  ctx.lineTo(x1, dy(0)); ctx.lineTo(x0, dy(0)); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
  ctx.restore();

  // per-channel curves (only when some bands are not on Stereo)
  const usedCh = usedChannels();
  if (usedCh.length) {
    ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();
    for (const ch of usedCh) {
      const c = modelOf(channelFilters(ch), S.fs, GRID_D);
      ctx.beginPath();
      for (let k = 0; k < KD; k++) { const x = fx(GRID_D[k]), y = dy(clamp(c[k], -S.range * 3, S.range * 3)); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.strokeStyle = PLACE_COLOR[ch]; ctx.lineWidth = 1.8; ctx.setLineDash([7, 4]); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.restore();
    ctx.font = '400 11px ' + getComputedStyle(document.body).fontFamily; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    let lx = x0 + 12; const ly = y1 - 14;
    for (const ch of usedCh) {
      ctx.strokeStyle = PLACE_COLOR[ch]; ctx.lineWidth = 2; ctx.setLineDash([7, 4]);
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 18, ly); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = PLACE_COLOR[ch]; ctx.fillText(PLACE_NAME[ch], lx + 23, ly);
      lx += 30 + ctx.measureText(PLACE_NAME[ch]).width + 14;
    }
    ctx.fillStyle = '#8a99a1'; ctx.fillText('solid curve = Stereo bands', lx, ly);
  }

  // handles
  if (S.mode === 'classic' || S.filters.length) {
    S.filters.forEach((fl, i) => {
      const { x, y } = handlePos(fl);
      const sel = i === S.selected;
      const r = sel ? 11 : 9;
      ctx.save();
      ctx.shadowColor = P.shadow; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
      ctx.globalAlpha = fl.on ? (S.mode === 'classic' ? 1 : 0.7) : 0.45;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = fl.on ? filterColor(i) : P.off; ctx.fill();
      ctx.restore();
      ctx.beginPath(); ctx.arc(x, y, r - 0.5, 0, Math.PI * 2);
      ctx.lineWidth = sel ? 2.5 : 1.5; ctx.strokeStyle = sel ? P.ringSel : P.ring; ctx.stroke();
      ctx.fillStyle = fl.on ? filterInk(i) : '#fff'; ctx.font = '600 10px "Noto Sans", Arial, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), x, y + 0.5);
      if (placeOf(fl) !== 'ST') {   // channel badge next to the handle
        ctx.font = '700 9px ' + getComputedStyle(document.body).fontFamily; ctx.fillStyle = PLACE_COLOR[placeOf(fl)];
        ctx.textAlign = 'left'; ctx.fillText(placeOf(fl), x + r + 2, y - r + 1); ctx.textAlign = 'center';
      }
    });
  }

  // selected readout
  if (S.selected >= 0 && S.filters[S.selected]) {
    const fl = S.filters[S.selected];
    const txt = `${S.selected + 1} · ${TYPES[fl.type].name} · ${fmtF(fl.f)}Hz` + (TYPES[fl.type].gain ? ` · ${fl.g > 0 ? '+' : ''}${fl.g.toFixed(1)}dB` : '') + ` · Q ${fl.q.toFixed(2)}` + (hasSlope(fl.type) ? ` · ${slopeOf(fl)} dB/oct` : '') + (placeOf(fl) !== 'ST' ? ` · ${PLACE_NAME[placeOf(fl)]}` : '');
    ctx.font = '400 12px "Noto Sans", Arial, sans-serif'; ctx.textAlign = 'left';
    const w = ctx.measureText(txt).width + 24;
    ctx.save(); ctx.shadowColor = P.chipShadow; ctx.shadowBlur = 12; ctx.shadowOffsetY = 2;
    ctx.fillStyle = P.chip; ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x0 + 10, y0 + 10, w, 26, 13); else ctx.rect(x0 + 10, y0 + 10, w, 26);
    ctx.fill(); ctx.restore();
    ctx.fillStyle = P.chipText; ctx.fillText(txt, x0 + 22, y0 + 23.5);
  }
  if (S.mode === 'draw' && !S.target) {
    // up to 30 px, smaller when the graph is narrow (phones) so it never runs past the plot edges
    const msg = 'Draw your target curve here';
    ctx.font = '200 30px "Noto Sans", Arial, sans-serif';
    const size = Math.max(12, Math.min(30, Math.floor(30 * ((x1 - x0) * 0.86) / ctx.measureText(msg).width)));
    ctx.fillStyle = P.empty; ctx.font = `200 ${size}px "Noto Sans", Arial, sans-serif`; ctx.textAlign = 'center';
    ctx.fillText(msg, (x0 + x1) / 2, dy(S.range * 0.5));
  }
  updateStats(tot);
}

function updateStats() {
  const parts = [`<span>Filters <b>${activeFilters().length}</b></span>`];
  if (S.targetSet) {
    for (const [ch, t] of Object.entries(S.targetSet.curves)) {
      const m = modelOf(channelFilters(ch), S.fs);
      let s = 0; for (let k = 0; k < K; k++) { const e = m[k] - t[k]; s += e * e; }
      parts.push(`<span>${PLACE_NAME[ch]} RMS <b>${Math.sqrt(s / K).toFixed(2)} dB</b></span>`);
    }
  } else if (S.target) {
    const m = modelOf(activeFilters(), S.fs);
    let s = 0, mx = 0;
    for (let k = 0; k < K; k++) { const e = m[k] - S.target[k]; s += e * e; mx = Math.max(mx, Math.abs(e)); }
    parts.push(`<span>RMS err <b>${Math.sqrt(s / K).toFixed(2)} dB</b></span>`, `<span>Max err <b>${mx.toFixed(2)} dB</b></span>`);
  }
  parts.push(`<span>Output <b>${fmtDb(outputGainDb())}</b></span>`);
  $('#stats').innerHTML = parts.join('');
}

/* ------------------------------ Interaction ------------------------------ */

let drag = null; // {kind:'node', i} | {kind:'draw', lastF, lastD}

function evtPos(e, el) { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

let lastPointerType = 'mouse';
function hitNode(x, y) {
  const r = lastPointerType === 'touch' ? 24 : 14;   // fingers need a bigger target
  let best = -1, bd = r * r;
  S.filters.forEach((fl, i) => { const p = handlePos(fl); const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}

function ensureTarget() { S.targetSet = null; if (!S.target) S.target = new Float64Array(K); }

// write a straight segment (in log-f / dB space) into the target grid
function paintTarget(fA, dA, fB, dB) {
  ensureTarget();
  const kA = (Math.log(fA) - LMIN) / (LMAX - LMIN) * (K - 1);
  const kB = (Math.log(fB) - LMIN) / (LMAX - LMIN) * (K - 1);
  const lo = Math.max(0, Math.ceil(Math.min(kA, kB))), hi = Math.min(K - 1, Math.floor(Math.max(kA, kB)));
  if (hi < lo) { const k = clamp(Math.round(kB), 0, K - 1); S.target[k] = dB; return; }
  for (let k = lo; k <= hi; k++) {
    const t = kB === kA ? 1 : (k - kA) / (kB - kA);
    S.target[k] = dA + (dB - dA) * clamp(t, 0, 1);
  }
}

let lastTap = { t: 0, x: 0, y: 0 };
function addBandAt(x, y) {
  if (S.filters.length >= MAX_FILTERS) { toast(`Maximum ${MAX_FILTERS} filters`); return; }
  S.filters.push(mkFilter('PK', Math.round(xf(x)), Math.round(clamp(yd(y), -S.range, S.range) * 10) / 10, 1));
  S.selected = S.filters.length - 1;
  refreshAll();
}
cv.addEventListener('pointerdown', (e) => {
  lastPointerType = e.pointerType || 'mouse';
  const { x, y } = evtPos(e, cv);
  cv.setPointerCapture(e.pointerId);
  if (S.mode === 'classic') {
    const i = hitNode(x, y);
    // touch screens have no double-click: a quick second tap on empty space adds a band
    if (e.pointerType === 'touch' && i < 0) {
      const now = performance.now();
      if (now - lastTap.t < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) { lastTap.t = 0; addBandAt(x, y); return; }
      lastTap = { t: now, x, y };
    }
    S.selected = i;
    if (i >= 0) drag = { kind: 'node', i };
    renderTable(); draw();
  } else if (S.mode === 'draw' || S.mode === 'image') {
    const i = hitNode(x, y);
    if (S.mode === 'image' && i < 0) return; // image mode: graph only lets you tweak nodes
    if (i >= 0 && e.altKey === false && S.mode === 'image') { S.selected = i; drag = { kind: 'node', i }; renderTable(); draw(); return; }
    const f = xf(x), d = clamp(yd(y), -S.range, S.range);
    paintTarget(f, d, f, d);
    drag = { kind: 'draw', lastF: f, lastD: d };
    draw();
  }
});

cv.addEventListener('pointermove', (e) => {
  const { x, y } = evtPos(e, cv);
  if (!drag) {
    cv.style.cursor = (S.mode !== 'draw' && hitNode(x, y) >= 0) ? 'grab' : (S.mode === 'draw' ? 'crosshair' : 'default');
    return;
  }
  if (drag.kind === 'node') {
    const fl = S.filters[drag.i];
    fl.f = Math.round(clamp(xf(x), F_MIN, F_MAX) * 10) / 10;
    const d = clamp(yd(y), -S.range, S.range);
    if (TYPES[fl.type].gain) fl.g = Math.round(d * 10) / 10;
    else if (fl.type === 'HP' || fl.type === 'LP') { const [a, b] = qBounds(fl.type); fl.q = clamp(Math.pow(10, d / 20), a, b); }
    syncTable(); draw(); renderOutput();
  } else if (drag.kind === 'draw') {
    const f = xf(x), d = clamp(yd(y), -S.range, S.range);
    paintTarget(drag.lastF, drag.lastD, f, d);
    drag.lastF = f; drag.lastD = d;
    draw();
  }
});

function endDrag() {
  if (drag && drag.kind === 'draw' && $('#autoFit').checked) runFit();
  if (drag && drag.kind === 'node') renderTable();
  drag = null;
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);

cv.addEventListener('dblclick', (e) => {
  if (S.mode !== 'classic') return;
  const { x, y } = evtPos(e, cv);
  if (lastPointerType === 'touch' || hitNode(x, y) >= 0) return;   // touch uses the double-tap above
  addBandAt(x, y);
});

cv.addEventListener('wheel', (e) => {
  const { x, y } = evtPos(e, cv);
  let i = hitNode(x, y);
  if (i < 0) i = S.selected;
  if (i < 0 || S.mode === 'draw') return;
  e.preventDefault();
  const fl = S.filters[i];
  const [a, b] = qBounds(fl.type);
  fl.q = clamp(fl.q * Math.exp(-e.deltaY * 0.0025), a, b);
  S.selected = i;
  syncTable(); draw(); renderOutput();
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.matches('input, select, textarea')) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.selected >= 0) {
    S.filters.splice(S.selected, 1); S.selected = -1; refreshAll();
  }
});

/* ----------------------------- Filter table ------------------------------ */

const tbody = $('#ftable tbody');

function fmtNum(v, d) { return Number.isFinite(v) ? (+v.toFixed(d)).toString() : ''; }

function renderTable() {
  tbody.innerHTML = '';
  S.filters.forEach((fl, i) => {
    const tr = document.createElement('tr');
    tr.dataset.i = i;
    if (i === S.selected) tr.classList.add('sel');
    if (!fl.on) tr.classList.add('off');
    const typeOpts = FIT_TYPES.concat(['BP']).map((t) => `<option value="${t}" ${fl.slot === t ? 'selected' : ''}>${t === 'AUTO' ? (fl.slot === 'AUTO' ? `Auto (→ ${TYPES[fl.type].name})` : 'Auto') : TYPES[t].name}</option>`).join('');
    tr.innerHTML = `
      <td class="dot"><span class="dotc" style="background:${filterColor(i)};color:${filterInk(i)}">${i + 1}</span></td>
      <td><input type="checkbox" data-k="on" ${fl.on ? 'checked' : ''}></td>
      <td><select data-k="slot">${typeOpts}</select></td>
      <td class="num"><input type="number" data-k="f" step="1" min="10" max="24000" value="${fmtNum(fl.f, fl.f < 100 ? 1 : 0)}"></td>
      <td class="num"><input type="number" data-k="g" step="0.1" value="${fmtNum(fl.g, 1)}" ${TYPES[fl.type].gain ? '' : 'disabled'}></td>
      <td class="num"><input type="number" data-k="q" step="0.01" min="0.1" value="${fmtNum(fl.q, 2)}"></td>
      <td class="slope">${hasSlope(fl.type)
        ? `<select data-k="slope" title="Slope (dB/oct)">${slopesFor(fl.type).map((s) => `<option value="${s}" ${slopeOf(fl) === s ? 'selected' : ''}>${s}</option>`).join('')}</select>`
        : '<span class="na">—</span>'}</td>
      <td class="ch"><select data-k="place" title="Channel">${PLACES.map((p) => `<option value="${p}" ${placeOf(fl) === p ? 'selected' : ''}>${PLACE_NAME[p]}</option>`).join('')}</select></td>
      <td><button class="del" title="Remove">×</button></td>`;
    tbody.appendChild(tr);
  });
  $('#countLabel').textContent = S.filters.length;
  const c = clamp(S.targetSet ? perCurveCount() : S.filters.length, MIN_FILTERS, MAX_PER_CURVE);
  $('#count').value = c; $('#countVal').textContent = c;
  $('#fitBtn').disabled = !(S.target || S.targetSet);
  const lab = $('#count').parentElement.firstChild; if (lab && lab.nodeType === 3) lab.textContent = S.targetSet ? 'Filters per curve ' : 'Number of filters ';
}

function syncTable() {
  [...tbody.rows].forEach((tr) => {
    const fl = S.filters[+tr.dataset.i]; if (!fl) return;
    tr.classList.toggle('sel', +tr.dataset.i === S.selected);
    for (const inp of tr.querySelectorAll('input[type=number]')) {
      if (document.activeElement === inp) continue;
      const k = inp.dataset.k;
      inp.value = k === 'f' ? fmtNum(fl.f, fl.f < 100 ? 1 : 0) : k === 'g' ? fmtNum(fl.g, 1) : fmtNum(fl.q, 2);
    }
  });
}

tbody.addEventListener('input', (e) => {
  const tr = e.target.closest('tr'); if (!tr) return;
  const fl = S.filters[+tr.dataset.i], k = e.target.dataset.k;
  if (k === 'f' || k === 'g' || k === 'q') {
    const v = parseFloat(e.target.value); if (!Number.isFinite(v)) return;
    if (k === 'f') { fl.f = clamp(v, 10, 24000); if (fl.fixed) $('#aMonoFreq').value = Math.round(clamp(fl.f, 40, 500)); }
    if (k === 'g') fl.g = clamp(v, -G_MAX, G_MAX);
    if (k === 'q') fl.q = clamp(v, 0.05, 100);
    draw(); renderOutput();
  }
});
tbody.addEventListener('change', (e) => {
  const tr = e.target.closest('tr'); if (!tr) return;
  const i = +tr.dataset.i, fl = S.filters[i], k = e.target.dataset.k;
  if (k === 'on') fl.on = e.target.checked;
  if (k === 'slope') fl.slope = +e.target.value;
  if (k === 'place') fl.place = e.target.value;
  if (k === 'slot') {
    fl.slot = e.target.value;
    if (fl.slot !== 'AUTO') {
      const prev = fl.type; fl.type = fl.slot;
      if (prev !== fl.type) { const [a, b] = qBounds(fl.type); fl.q = clamp(TYPES[fl.type].q0, a, b); }
    }
  }
  refreshAll();
});
tbody.addEventListener('click', (e) => {
  const tr = e.target.closest('tr'); if (!tr) return;
  const i = +tr.dataset.i;
  if (e.target.classList.contains('del')) { S.filters.splice(i, 1); S.selected = -1; refreshAll(); return; }
  if (S.selected !== i) { S.selected = i; syncTable(); draw(); }
});

$('#setAll').innerHTML = '<option value="">—</option>' + FIT_TYPES.map((t) => `<option value="${t}">${t === 'AUTO' ? 'Auto' : TYPES[t].name}</option>`).join('');
$('#setAll').addEventListener('change', (e) => {
  const v = e.target.value; if (!v) return;
  for (const fl of S.filters) { fl.slot = v; if (v !== 'AUTO') { fl.type = v; const [a, b] = qBounds(v); fl.q = clamp(fl.q, a, b); } }
  e.target.value = '';
  if (S.target || S.targetSet) runFit(); else refreshAll();
});

// Back to a single Stereo curve: one set of n rows (taken from the first matched curve, keeping their
// type / slope choices) placed on Stereo; Mid/Side or Left/Right rows and the fixed low-end-mono band go.
function leaveMatchSet() {
  if (!S.targetSet) return;
  const n = clamp(+$('#count').value, MIN_FILTERS, MAX_PER_CURVE);
  const first = Object.keys(S.targetSet.curves)[0];
  const rows = S.filters.filter((f) => !f.fixed && placeOf(f) === first).slice(0, n);
  S.targetSet = null;
  S.filters = rows.map((f) => Object.assign(f, { place: 'ST' }));
  while (S.filters.length < n) S.filters.push(mkFilter('AUTO', Math.round(Math.exp(LMIN + (LMAX - LMIN) * ((S.filters.length * 0.618) % 1))), 0, 1));
  S.selected = -1;
}
const curveRows = (ch) => S.filters.filter((f) => !f.fixed && placeOf(f) === ch);
function perCurveCount() { return S.targetSet ? Math.max(...Object.keys(S.targetSet.curves).map((ch) => curveRows(ch).length), MIN_FILTERS) : S.filters.length; }
function ensureCurveRows(n) {   // exactly n editable rows on each matched curve (fixed rows, e.g. "keep low end mono", are kept)
  const out = [];
  for (const ch of Object.keys(S.targetSet.curves)) {
    const rows = curveRows(ch).slice(0, n);
    while (rows.length < n) rows.push(Object.assign(mkFilter('AUTO', Math.round(Math.exp(LMIN + (LMAX - LMIN) * ((rows.length * 0.618) % 1))), 0, 1), { place: ch }));
    out.push(...rows);
  }
  S.filters = [...out, ...S.filters.filter((f) => f.fixed)];
}
$('#count').addEventListener('input', (e) => {
  const n = +e.target.value;
  $('#countVal').textContent = n;
  if (S.targetSet) { ensureCurveRows(n); S.selected = -1; refreshAll(); return; }
  while (S.filters.length < n) {
    const i = S.filters.length;
    S.filters.push(mkFilter('AUTO', Math.round(Math.exp(LMIN + (LMAX - LMIN) * ((i * 0.618) % 1))), 0, 1));
  }
  while (S.filters.length > n) S.filters.pop();
  if (S.selected >= n) S.selected = -1;
  refreshAll();
});
$('#count').addEventListener('change', () => { if (S.target || S.targetSet) runFit(); });

function runFitMulti() {
  const t0 = performance.now(), n = clamp(+$('#count').value, MIN_FILTERS, MAX_PER_CURVE);
  ensureCurveRows(n);
  const fitted = [];
  for (const [ch, tgt] of Object.entries(S.targetSet.curves)) {
    const rows = curveRows(ch);
    const fixed = S.filters.filter((f) => f.fixed && f.on && placeOf(f) === ch);
    const fm = fixed.length ? modelOf(fixed, S.fs) : null;
    const res = fitFilters(fm ? tgt.map((v, k) => v - fm[k]) : tgt, rows.map((f) => f.slot), S.fs, rows.map((f) => slopeOf(f)));
    res.F.forEach((p, i) => { const fl = rows[i]; fl.type = p.type; fl.f = p.f; fl.g = TYPES[p.type].gain ? p.g : 0; fl.q = p.q; fl.on = true; fl.place = ch; });
    rows.sort((a, b) => a.f - b.f);
    fitted.push(...rows);
  }
  S.filters = [...fitted, ...S.filters.filter((f) => f.fixed)];
  S.selected = -1;
  refreshAll();
  const names = Object.keys(S.targetSet.curves).map((c) => PLACE_NAME[c]).join(' + ');
  $('#outInfo').textContent = `Fitted ${n} + ${n} filters (${names}) in ${Math.round(performance.now() - t0)} ms` +
    (S.filters.length > 24 ? ` · Pro-Q export saves one preset per channel (${names})` : '');
}

function runFit() {
  if (S.targetSet) return runFitMulti();
  if (!S.target) { toast('Draw or extract a target first'); return; }
  if (S.filters.length < MIN_FILTERS) {
    while (S.filters.length < MIN_FILTERS) S.filters.push(mkFilter('AUTO', 1000, 0, 1));
  }
  const t0 = performance.now();
  const res = fitFilters(S.target, S.filters.map((f) => f.slot), S.fs, S.filters.map((f) => slopeOf(f)));
  res.F.forEach((p, i) => {
    const fl = S.filters[i];
    fl.type = p.type; fl.f = p.f; fl.g = TYPES[p.type].gain ? p.g : 0; fl.q = p.q; fl.on = true;
  });
  S.filters.sort((a, b) => a.f - b.f);
  S.selected = -1;
  refreshAll();
  $('#outInfo').textContent = `Fitted ${res.F.length} filters in ${Math.round(performance.now() - t0)} ms`;
}
$('#fitBtn').addEventListener('click', runFit);

/* --------------------------------- Output -------------------------------- */

let outTab = 'eq';
const r1 = (v, d) => (+v.toFixed(d)).toFixed(d);

function eqText() {
  const fmt = $('#eqFormat').value;
  const pre = outputGainDb();
  const act = S.filters.map((fl, i) => ({ ...fl, n: i + 1 })).filter((f) => f.on);
  if (fmt === 'proq4' || fmt === 'proq3') {
    const groups = proqGroups(), make = fmt === 'proq4' ? proq4Text : proq3Text;
    if (groups.length === 1) return make(pre);
    return groups.map((g) => `===== ${g.name} preset (${Math.min(g.list.length, 24)} band${Math.min(g.list.length, 24) === 1 ? '' : 's'}) =====\n` + make(g.first ? pre : 0, g.list)).join('\n\n');
  }
  if (fmt === 'apo') {
    let num = 0;
    const fc = (fl) => (fl.f < 100 ? r1(fl.f, 1) : Math.round(fl.f));
    const filterLines = (fl) => {
      const t = TYPES[fl.type], slope = slopeOf(fl), specs = sectionSpecs(fl);
      const out = [];
      if (fl.type === 'PK' && slope > 12) {
        return [`# Bell ${fc(fl)} Hz is ${slope} dB/oct: Equalizer APO has no steeper bell, exported as a standard 12 dB/oct bell (use the Biquads tab for the exact filter)`,
          `Filter ${++num}: ON PK Fc ${fc(fl)} Hz Gain ${r1(fl.g, 1)} dB Q ${r1(fl.q, 2)}`];
      }
      for (const s of specs) {
        if (s.order === 2) out.push(`Filter ${++num}: ON ${t.apo} Fc ${fc(fl)} Hz` + (t.gain ? ` Gain ${r1(s.g, 2)} dB` : '') + ` Q ${r1(s.q, specs.length > 1 ? 3 : 2)}`);
        else if (s.type === 'LS' || s.type === 'HS') out.push(`Filter ${++num}: ON ${s.type} 6dB Fc ${fc(fl)} Hz Gain ${r1(s.g, 2)} dB`);
        else out.push(`# ${t.name} ${fc(fl)} Hz is ${slope} dB/oct: Equalizer APO has no first-order (6 dB/oct) cut, so this cut is ${slope - 6} dB/oct here`);
      }
      return out;
    };
    return apoLayout(act, pre, (list) => list.flatMap(filterLines)).join('\n');
  }
  if (fmt === 'table') {
    const pad = (s, n) => String(s).padEnd(n);
    const lines = [pad('#', 4) + pad('Type', 12) + pad('Freq (Hz)', 12) + pad('Gain (dB)', 11) + pad('Q', 8) + pad('dB/oct', 8) + 'Channel'];
    act.forEach((fl, j) => lines.push(pad(j + 1, 4) + pad(TYPES[fl.type].name, 12) + pad(r1(fl.f, fl.f < 100 ? 1 : 0), 12) +
      pad(TYPES[fl.type].gain ? r1(fl.g, 1) : '—', 11) + pad(r1(fl.q, 3), 8) + pad(hasSlope(fl.type) ? slopeOf(fl) : '—', 8) + PLACE_NAME[placeOf(fl)]));
    lines.push('', `Preamp: ${r1(pre, 1)} dB`);
    return lines.join('\n');
  }
  if (fmt === 'csv') {
    const lines = ['index,type,frequency_hz,gain_db,q,slope_db_oct,channel'];
    act.forEach((fl, j) => lines.push(`${j + 1},${TYPES[fl.type].name},${r1(fl.f, 2)},${TYPES[fl.type].gain ? r1(fl.g, 2) : 0},${r1(fl.q, 4)},${hasSlope(fl.type) ? slopeOf(fl) : ''},${PLACE_NAME[placeOf(fl)].toLowerCase()}`));
    lines.push(`preamp,,,${r1(pre, 2)},,,`);
    return lines.join('\n');
  }
  if (fmt === 'json') {
    return JSON.stringify({
      preamp_db: +pre.toFixed(2),
      sample_rate: S.fs,
      filters: act.map((fl) => ({ type: TYPES[fl.type].name, code: fl.type, frequency: +fl.f.toFixed(2), gain: TYPES[fl.type].gain ? +fl.g.toFixed(2) : 0, q: +fl.q.toFixed(4),
        ...(hasSlope(fl.type) ? { slope_db_oct: slopeOf(fl) } : {}), channel: PLACE_NAME[placeOf(fl)].toLowerCase() })),
    }, null, 2);
  }
  if (fmt === 'geq') {
    const n = 127, fr = [];
    for (let i = 0; i < n; i++) fr.push(Math.exp(LMIN + (LMAX - LMIN) * i / (n - 1)));
    const T = { c1: new Float64Array(n), c2: new Float64Array(n), n };
    fr.forEach((f, k) => { const w = 2 * Math.PI * f / S.fs; T.c1[k] = Math.cos(w); T.c2[k] = Math.cos(2 * w); });
    const geq = (list, withPre) => {
      if (!list.length) return [];
      const out = new Float64Array(n), tmp = new Float64Array(n);
      for (const fl of list) { filterResp(fl, S.fs, T, tmp); for (let k = 0; k < n; k++) out[k] += tmp[k]; }
      return ['GraphicEQ: ' + fr.map((f, k) => `${Math.round(f)} ${r1(out[k] + (withPre ? pre : 0), 1)}`).join('; ')];
    };
    if (!usedChannels().length) return geq(act, true).join('');
    return apoLayout(act, pre, (list, stage) => geq(list, false), true).join('\n');
  }
  return '';
}

function apoLayout(act, pre, emit, preLine = true) {
  const by = (p) => act.filter((f) => placeOf(f) === p);
  const L = [];
  if (preLine) L.push(`Preamp: ${r1(pre, 1)} dB`);
  L.push(...emit(by('ST'), 'ST'));
  const M = by('M'), Sd = by('S');
  if (M.length || Sd.length) {
    L.push('', '# Mid/Side: encode, filter, decode', 'Channel: all', 'Copy: L=0.5*L+0.5*R R=0.5*L-0.5*R');
    if (M.length) L.push('Channel: L', '# Mid', ...emit(M, 'M'));
    if (Sd.length) L.push('Channel: R', '# Side', ...emit(Sd, 'S'));
    L.push('Channel: all', 'Copy: L=L+R R=L-R');
  }
  for (const [p, name] of [['L', 'Left'], ['R', 'Right']]) {
    const list = by(p);
    if (list.length) L.push('', `Channel: ${p}`, `# ${name}`, ...emit(list, p));
  }
  if (L.some((l) => l.startsWith('Channel:'))) L.push('Channel: all');
  return L;
}

function bqText() {
  const fmt = $('#bqFormat').value, dig = +$('#bqDigits').value;
  const pre = outputGainDb();
  const fold = $('#foldPreamp').checked && pre !== 0;
  const actAll = S.filters.filter((f) => f.on);
  const lin = Math.pow(10, pre / 20);
  // one entry per biquad section, in processing order: Stereo → Mid → Side → Left → Right
  const order = ['ST', 'M', 'S', 'L', 'R'];
  const act = [], cs = [], chOf = [];
  for (const p of order) for (const fl of actAll.filter((f) => placeOf(f) === p)) {
    const secs = filterSections(fl, S.fs);
    secs.forEach((c, si) => { act.push({ ...fl, sec: secs.length > 1 ? `${si + 1}/${secs.length}` : '' }); cs.push(c); chOf.push(p); });
  }
  if (fold && cs.length) { cs[0] = { ...cs[0], b0: cs[0].b0 * lin, b1: cs[0].b1 * lin, b2: cs[0].b2 * lin }; }
  const multi = new Set(chOf).size > 1 || (chOf.length && chOf[0] !== 'ST');
  const chHead = (j) => (multi && (j === 0 || chOf[j] !== chOf[j - 1])
    ? `${PLACE_NAME[chOf[j]]} channel${chOf[j] === 'M' || chOf[j] === 'S' ? ' (M = (L+R)/2, S = (L−R)/2; decode L = M+S, R = M−S)' : ''}` : '');
  const n = (v) => {
    const s = v.toPrecision(dig);
    return s.includes('e') ? (+s).toExponential(dig - 1) : (+s).toFixed(Math.max(0, dig - Math.max(1, Math.floor(Math.log10(Math.abs(v) || 1)) + 1)));
  };
  const desc = (fl) => `${TYPES[fl.type].name} ${r1(fl.f, fl.f < 100 ? 1 : 0)} Hz` + (TYPES[fl.type].gain ? ` ${r1(fl.g, 1)} dB` : '') + ` Q ${r1(fl.q, 3)}` +
    (hasSlope(fl.type) && slopeOf(fl) !== 12 ? ` ${slopeOf(fl)} dB/oct` : '') + (fl.sec ? ` (section ${fl.sec})` : '') + (placeOf(fl) !== 'ST' ? ` [${PLACE_NAME[placeOf(fl)]}]` : '');
  const preNote = pre === 0 ? '' : fold ? `preamp ${r1(pre, 2)} dB folded into biquad 1` : `apply preamp ${r1(pre, 2)} dB (x${lin.toFixed(6)}) before the cascade`;
  const head = `Fs = ${S.fs} Hz, ${cs.length} biquad${cs.length === 1 ? '' : 's'}` + (preNote ? `, ${preNote}` : '');
  if (!cs.length) return '# no active filters';

  if (fmt === 'norm') {
    const L = [`# ${head}`, '# H(z) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2)', ''];
    cs.forEach((c, j) => {
      if (chHead(j)) L.push(`# ===== ${chHead(j)} =====`);
      L.push(`# Biquad ${j + 1}: ${desc(act[j])}`);
      L.push(`b0 = ${n(c.b0)}`, `b1 = ${n(c.b1)}`, `b2 = ${n(c.b2)}`, `a1 = ${n(c.a1)}`, `a2 = ${n(c.a2)}`, '');
    });
    return L.join('\n').trimEnd();
  }
  if (fmt === 'minidsp') {
    const L = [];
    cs.forEach((c, j) => {
      const last = j === cs.length - 1;
      if (chHead(j)) L.push(`# ${chHead(j)}`);
      L.push(`biquad${j + 1},`, `b0=${n(c.b0)},`, `b1=${n(c.b1)},`, `b2=${n(c.b2)},`, `a1=${n(-c.a1)},`, `a2=${n(-c.a2)}${last ? '' : ','}`);
    });
    return L.join('\n');
  }
  if (fmt === 'c') {
    const L = [`/* ${head} */`, '/* {b0, b1, b2, a1, a2}, a0 = 1, y = b0x + b1x1 + b2x2 - a1y1 - a2y2 */',
      `static const double eq_biquads[${cs.length}][5] = {`];
    cs.forEach((c, j) => { if (chHead(j)) L.push(`  /* ${chHead(j)} */`); L.push(`  { ${[c.b0, c.b1, c.b2, c.a1, c.a2].map(n).join(', ')} }${j < cs.length - 1 ? ',' : ''}  /* ${desc(act[j])} */`); });
    L.push('};');
    if (pre !== 0 && !fold) L.push(`static const double eq_preamp = ${n(lin)}; /* ${r1(pre, 2)} dB */`);
    return L.join('\n');
  }
  if (fmt === 'sos') {
    const L = [`# ${head}`, 'import numpy as np', 'sos = np.array(['];
    cs.forEach((c, j) => { if (chHead(j)) L.push(`    # ${chHead(j)}`); L.push(`    [${[c.b0, c.b1, c.b2, 1, c.a1, c.a2].map((v) => (v === 1 ? '1.0' : n(v))).join(', ')}],  # ${desc(act[j])}`); });
    L.push('])');
    if (pre !== 0 && !fold) L.push(`gain = ${n(lin)}  # ${r1(pre, 2)} dB`);
    return L.join('\n');
  }
  return '';
}

/* ------------------- FabFilter Pro-Q 4 preset (.ffp, FQ4p) ------------------ */
// Decoded from presets saved by Pro-Q 4:
//   Frequency = log2(Hz) · Gain = dB · Q = log2(Q / 0.025) / log2(1600)  (Q 0.025…40)
//   Shape: 0 Bell, 1 Low Shelf, 2 Low Cut, 3 High Shelf, 4 High Cut, 5 Notch (6 Band Pass: unverified)
//   Slope 2 = 12 dB/oct
const PROQ_SHAPE = { PK: 0, LS: 1, HP: 2, HS: 3, LP: 4, NO: 5, BP: 6 };
const PROQ_SLOPES = [6, 12, 18, 24, 30, 36, 48, 72, 96];          // Pro-Q 3 index; Pro-Q 4 = index + 1
const PROQ_PLACE = { L: 0, R: 1, ST: 2, M: 3, S: 4 };
const PROQ_PLACE_INV = { 0: 'L', 1: 'R', 2: 'ST', 3: 'M', 4: 'S' };
const proqSlopeIdx = (fl) => PROQ_SLOPES.indexOf(slopeOf(fl));
function proqSlopeFrom(idx) {   // nearest supported slope (6 dB/oct and brickwall are not available here)
  const v = PROQ_SLOPES[Math.round(idx)];
  return v === undefined ? { slope: 96, exact: false } : v === 6 ? { slope: 12, exact: false } : { slope: v, exact: true };
}
const PROQ_TYPE = { 0: 'PK', 1: 'LS', 2: 'HP', 3: 'HS', 4: 'LP', 5: 'NO', 6: 'BP' };
// Pro-Q's shelves and cuts use Q = 1 for the neutral (Butterworth) shape, where RBJ uses 0.707
const PROQ_QSCALE = { LS: Math.SQRT2, HS: Math.SQRT2, HP: Math.SQRT2, LP: Math.SQRT2 };
const proqQParam = (q) => clamp(Math.log2(q / 0.025) / Math.log2(1600), 0, 1);
const proqQ = (p) => 0.025 * Math.pow(1600, p);
const ffpNum = (v) => String(Number((+v).toPrecision(15)));

function proqBandLines(n, fl) {
  const used = !!fl;
  const p = used
    ? { Used: 1, Enabled: fl.on ? 1 : 0, Frequency: Math.log2(clamp(fl.f, 10, 30000)), Gain: TYPES[fl.type].gain ? clamp(fl.g, -30, 30) : 0,
        Q: proqQParam(fl.q * (PROQ_QSCALE[fl.type] || 1)), Shape: PROQ_SHAPE[fl.type] }
    : { Used: 0, Enabled: 1, Frequency: 9.96578407287598, Gain: 0, Q: 0.5, Shape: 0 };
  const rows = [
    ['Used', p.Used], ['Enabled', p.Enabled], ['Frequency', p.Frequency], ['Gain', p.Gain], ['Q', p.Q], ['Shape', p.Shape],
    ['Slope', used ? proqSlopeIdx(fl) + 1 : 2], ['Stereo Placement', used ? PROQ_PLACE[placeOf(fl)] : 2], ['Speakers', 1], ['Dynamic Range', 0], ['Dynamics Enabled', 1], ['Dynamics Auto', 1],
    ['Threshold', used ? 1 : 0.666666686534882], ['Attack', 50], ['Release', 50], ['External Side Chain', 0], ['Side Chain Filtering', 0],
    ['Side Chain Low Frequency', used ? 6.64385604858398 : 3.32192802429199],
    ['Side Chain High Frequency', used ? 11.5507469177246 : 14.287712097168],
    ['Side Chain Audition', 0], ['Spectral Enabled', 0], ['Spectral Density', 50], ['Solo', 0],
  ];
  return rows.map(([k, v]) => `Band ${n} ${k}=${ffpNum(v)}`);
}

// Pro-Q holds 24 bands. Up to 24: one preset. More: one preset per channel (Mid / Side, Left / Right…),
// each band keeping its placement; Stereo bands and the preamp go in the first preset only (never applied twice).
// Fixed bands ("keep low end mono" Side high-pass) join a preset with room for them, otherwise get their own preset.
function proqGroups() {
  const all = S.filters;
  if (all.length <= 24) return [{ name: '', list: all, first: true }];
  const free = all.filter((f) => !f.fixed), fixed = all.filter((f) => f.fixed);
  let groups;
  const order = ['M', 'S', 'L', 'R'].filter((p) => free.some((f) => placeOf(f) === p));
  if (free.length <= 24 || !order.length) groups = [{ name: '', list: free.slice(), first: true }];
  else groups = order.map((p, i) => ({
    name: PLACE_NAME[p], place: p,
    list: free.filter((f) => placeOf(f) === p || (i === 0 && placeOf(f) === 'ST')),
    first: i === 0,
  }));
  const extra = [];
  for (const f of fixed) {
    const home = groups.find((g) => (!g.place || g.place === placeOf(f)) && g.list.length < 24);
    if (home) home.list.push(f); else extra.push(f);
  }
  if (extra.length) {
    if (groups.length === 1 && !groups[0].name) groups[0].name = order.length ? order.map((p) => PLACE_NAME[p]).join(' + ') : 'Main';
    groups.push({ name: 'Low end mono', list: extra, first: false });
  }
  return groups;
}
const proqOverflow = (groups) => groups.filter((g) => g.list.length > 24).map((g) => `${g.name || 'preset'}: ${g.list.length - 24} band(s) over 24 left out`);

function proq4Text(pre, list = S.filters) {
  const bands = list.slice(0, 24);
  const L = ['[Preset]', 'Signature=FQ4p', 'Version=4', 'Author=Parametric EQ Designer', 'Tags=EQ Designer', '', '[Parameters]'];
  for (let n = 1; n <= 24; n++) L.push(...proqBandLines(n, bands[n - 1]));
  const globals = [
    ['Processing Mode', 0], ['Processing Resolution', 1], ['Character', 0], ['Gain Scale', 1], ['Output Level', +pre.toFixed(2)],
    ['Output Pan', 0], ['Output Pan Mode', 0], ['Bypass', 0], ['Output Invert Phase', 0], ['Auto Gain', 0],
    ['Analyzer Show Pre-Processing', 1], ['Analyzer Show Post-Processing', 1], ['Analyzer Show External Spectrum', 0],
    ['Analyzer External Spectrum', -1], ['Analyzer Range', 1], ['Analyzer Resolution', 2], ['Analyzer Speed', 2], ['Analyzer Tilt', 3],
    ['Analyzer Freeze', 0], ['Analyzer Show Collisions', 1], ['Spectrum Grab', 1], ['Display Range', 2], ['Receive Midi', 0], ['Solo Gain', 0],
  ];
  for (const [k, v] of globals) L.push(`${k}=${ffpNum(v)}`);
  for (let n = 1; n <= 24; n++) L.push(`Band ${n} Spectral Tilt=${n <= bands.length ? 1 : 0}`);
  return L.join('\n');
}

/* ------------------- FabFilter Pro-Q 3 preset (.ffp, binary FQ3p) ------------------ */
// Decoded from presets saved by Pro-Q 3:
//   "FQ3p" · int32 version (4) · int32 count (358) · count × float32 (little-endian)
//   24 bands × 13: Used, Enabled, Frequency, Gain, Dynamic Range, Dynamics Enabled, Threshold, Q, Shape, Slope,
//                  Stereo Placement, Speakers, Solo — same encodings as Pro-Q 4, but Slope 1 = 12 dB/oct
//   then global settings (copied from a default preset); index 315 = Output Level (dB, assumed)
const PQ3_COUNT = 358, PQ3_BAND = 13;
const PQ3_GLOBALS = [0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, -1, 1, 2, 2, 3, 0, 1, 1, 2];
const PQ3_OUTPUT_LEVEL = 24 * PQ3_BAND + 3;

function buildProQ3(pre, list = S.filters) {
  const vals = new Float32Array(PQ3_COUNT);
  const bands = list.slice(0, 24);
  for (let n = 0; n < 24; n++) {
    const fl = bands[n];
    vals.set(fl
      ? [1, fl.on ? 1 : 0, Math.log2(clamp(fl.f, 10, 30000)), TYPES[fl.type].gain ? clamp(fl.g, -30, 30) : 0, 0, 1, 1,
         proqQParam(fl.q * (PROQ_QSCALE[fl.type] || 1)), PROQ_SHAPE[fl.type], proqSlopeIdx(fl), PROQ_PLACE[placeOf(fl)], 1, 0]
      : [0, 1, 9.96578407287598, 0, 0, 1, 1, 0.5, 0, 1, 2, 1, 0], n * PQ3_BAND);
  }
  vals.set(PQ3_GLOBALS, 24 * PQ3_BAND);
  vals[PQ3_OUTPUT_LEVEL] = +pre.toFixed(2);
  const buf = new ArrayBuffer(12 + PQ3_COUNT * 4), dv = new DataView(buf);
  'FQ3p'.split('').forEach((ch, i) => dv.setUint8(i, ch.charCodeAt(0)));
  dv.setInt32(4, 4, true); dv.setInt32(8, PQ3_COUNT, true);
  vals.forEach((v, i) => dv.setFloat32(12 + i * 4, v, true));
  return buf;
}

function proq3Text(pre, list = S.filters) {
  const bands = list.slice(0, 24);
  const L = ['# FabFilter Pro-Q 3 preset (binary .ffp) — use Download to save the file', `# ${bands.length} band${bands.length === 1 ? '' : 's'} · output level ${r1(pre, 1)} dB`, ''];
  bands.forEach((fl, i) => {
    const qp = fl.q * (PROQ_QSCALE[fl.type] || 1);
    L.push(`Band ${String(i + 1).padStart(2)}  ${(fl.on ? 'on ' : 'off')}  ${TYPES[fl.type].name.padEnd(10)}  ${r1(fl.f, fl.f < 100 ? 1 : 0).padStart(7)} Hz` +
      (TYPES[fl.type].gain ? `  ${r1(fl.g, 1).padStart(6)} dB` : (hasSlope(fl.type) ? `  ${String(slopeOf(fl)).padStart(2)} dB/oct` : '           ')) + `  Pro-Q Q ${r1(qp, 2)}` +
      (placeOf(fl) !== 'ST' ? `  ${PLACE_NAME[placeOf(fl)]}` : ''));
  });
  if (list.length > 24) L.push('', `# ${list.length - 24} band(s) beyond 24 are not exported`);
  return L.join('\n');
}

function parseProQ3(buf) {
  const dv = new DataView(buf);
  const count = dv.getInt32(8, true);
  if (count < 24 * PQ3_BAND || buf.byteLength < 12 + count * 4) throw new Error('Pro-Q 3 preset looks truncated');
  const f = (i) => dv.getFloat32(12 + i * 4, true);
  const out = [], skipped = [], approx = [];
  for (let n = 0; n < 24; n++) {
    const o = n * PQ3_BAND;
    if (f(o) !== 1) continue;
    const type = PROQ_TYPE[Math.round(f(o + 8))];
    if (!type) { skipped.push(n + 1); continue; }
    const sl = proqSlopeFrom(f(o + 9));
    if (hasSlope(type) && !sl.exact) approx.push(n + 1);
    const fl = mkFilter(type, Math.pow(2, f(o + 2)), TYPES[type].gain ? +f(o + 3).toFixed(4) : 0, proqQ(f(o + 7)) / (PROQ_QSCALE[type] || 1));
    fl.on = f(o + 1) === 1;
    if (hasSlope(type)) fl.slope = sl.slope;
    fl.place = PROQ_PLACE_INV[Math.round(f(o + 10))] || 'ST';
    out.push(fl);
  }
  return { filters: out, skipped, approx, outputLevel: count > PQ3_OUTPUT_LEVEL ? f(PQ3_OUTPUT_LEVEL) : 0 };
}

function parseProQ4(text) {
  const kv = {};
  for (const line of text.split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  if (kv.Signature !== 'FQ4p') throw new Error(kv.Signature ? `Unsupported preset (${kv.Signature})` : 'Not a Pro-Q 3 or Pro-Q 4 preset');
  const out = [], skipped = [], approx = [];
  for (let n = 1; n <= 24; n++) {
    const g = (k) => parseFloat(kv[`Band ${n} ${k}`]);
    if (g('Used') !== 1) continue;
    const type = PROQ_TYPE[g('Shape')];
    if (!type) { skipped.push(n); continue; }
    const sl = proqSlopeFrom(g('Slope') - 1);
    if (hasSlope(type) && !sl.exact) approx.push(n);
    const fl = mkFilter(type, Math.pow(2, g('Frequency')), TYPES[type].gain ? g('Gain') : 0, proqQ(g('Q')) / (PROQ_QSCALE[type] || 1));
    fl.on = g('Enabled') === 1;
    if (hasSlope(type)) fl.slope = sl.slope;
    fl.place = PROQ_PLACE_INV[Math.round(g('Stereo Placement'))] || 'ST';
    out.push(fl);
  }
  return { filters: out, skipped, approx, outputLevel: parseFloat(kv['Output Level']) || 0 };
}

function renderOutput() {
  if (typeof plEqChanged === 'function') plEqChanged();
  $('#output').textContent = outTab === 'eq' ? eqText() : bqText();
}

$('#outTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  outTab = b.dataset.out;
  $$('#outTabs button').forEach((x) => x.classList.toggle('active', x === b));
  $('#optsEq').hidden = outTab !== 'eq'; $('#optsBq').hidden = outTab !== 'bq';
  renderOutput();
});
['#eqFormat', '#bqFormat', '#bqDigits', '#foldPreamp'].forEach((s) => $(s).addEventListener('change', renderOutput));

$('#copyBtn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#output').textContent); toast('Copied to clipboard'); }
  catch { toast('Copy failed – select the text manually'); }
});
$('#dlBtn').addEventListener('click', () => {
  let name, type = 'text/plain';
  const fmtNow = $('#eqFormat').value;
  if (outTab === 'eq' && (fmtNow === 'proq3' || fmtNow === 'proq4')) {
    const pre = outputGainDb(), groups = proqGroups(), v = fmtNow === 'proq3' ? 3 : 4;
    groups.forEach((g, i) => setTimeout(() => {   // spaced out: browsers may drop back-to-back downloads
      const data = v === 3 ? buildProQ3(g.first ? pre : 0, g.list) : proq4Text(g.first ? pre : 0, g.list) + '\n';
      const blob = new Blob([data], { type: v === 3 ? 'application/octet-stream' : 'text/plain' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `EQ Designer (Pro-Q ${v})${g.name ? ' - ' + g.name : ''}.ffp`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    }, i * 400));
    if (groups.length > 1) {
      const over = proqOverflow(groups);
      $('#outInfo').textContent = `Saved ${groups.length} Pro-Q presets (${groups.map((g) => g.name).join(', ')}): load each in its own Pro-Q instance` + (over.length ? ` · ${over.join(' · ')}` : '');
      toast(`${groups.length} presets saved: ${groups.map((g) => g.name).join(' + ')}`);
    }
    return;
  }
  if (outTab === 'eq') {
    const f = $('#eqFormat').value;
    name = { apo: 'ParametricEQ.txt', table: 'eq-table.txt', csv: 'eq.csv', json: 'eq.json', geq: 'GraphicEQ.txt' }[f];
    if (f === 'json') type = 'application/json';
  } else {
    const f = $('#bqFormat').value;
    name = { norm: `biquads-${S.fs}.txt`, minidsp: `minidsp-biquads-${S.fs}.txt`, c: `eq_biquads_${S.fs}.h`, sos: `eq_sos_${S.fs}.py` }[f];
  }
  const blob = new Blob([$('#output').textContent + '\n'], { type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#ffpFile').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    const magic = String.fromCharCode(...new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
    const res = magic === 'FQ3p' ? parseProQ3(buf) : parseProQ4(new TextDecoder().decode(buf));
    if (!res.filters.length) { toast('No active bands in this preset'); return; }
    S.filters = res.filters; S.selected = -1;
    refreshAll();
    const notes = [];
    if (res.skipped.length) notes.push(`skipped band ${res.skipped.join(', ')} (unsupported shape)`);
    if (res.approx.length) notes.push(`band ${res.approx.join(', ')}: slope not available here, nearest used`);
    $('#outInfo').textContent = `Imported ${res.filters.length} bands from ${file.name}` + (notes.length ? ' · ' + notes.join(' · ') : '');
    toast(`Imported ${res.filters.length} bands`);
  } catch (err) { toast(err.message); }
});

/* ------------------------------ Image mode ------------------------------- */

const IMG = {
  img: null, natW: 0, natH: 0,
  off: document.createElement('canvas'), octx: null,
  rect: null,          // {l,t,r,b} natural px
  color: [255, 59, 59],
  picking: false,
  pts: [],             // extracted points in natural px
  scale: 1,
};
IMG.octx = IMG.off.getContext('2d', { willReadFrequently: true });
const icv = $('#imgCanvas'), ictx = icv.getContext('2d');

function loadImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  const im = new Image();
  im.onload = () => { setImage(im); URL.revokeObjectURL(url); };
  im.src = url;
}

function setImage(im) {
  const maxW = 2400, s = Math.min(1, maxW / im.naturalWidth);
  IMG.natW = Math.round(im.naturalWidth * s); IMG.natH = Math.round(im.naturalHeight * s);
  IMG.off.width = IMG.natW; IMG.off.height = IMG.natH;
  IMG.octx.drawImage(im, 0, 0, IMG.natW, IMG.natH);
  IMG.img = im;
  IMG.rect = { l: IMG.natW * 0.08, t: IMG.natH * 0.08, r: IMG.natW * 0.95, b: IMG.natH * 0.9 };
  IMG.pts = [];
  $('#dropMsg').hidden = true;
  autoDetectColor(true);
  layoutImage();
}

function layoutImage() {
  if (!IMG.img) { icv.width = 0; icv.height = 0; return; }
  const stage = $('#imgStage');
  const availW = stage.clientWidth - 2, maxH = 520;
  let w = availW, h = w * IMG.natH / IMG.natW;
  if (h > maxH) { h = maxH; w = h * IMG.natW / IMG.natH; }
  const dpr = window.devicePixelRatio || 1;
  icv.style.width = w + 'px'; icv.style.height = h + 'px';
  icv.width = Math.round(w * dpr); icv.height = Math.round(h * dpr);
  ictx.setTransform(dpr, 0, 0, dpr, 0, 0);
  IMG.scale = w / IMG.natW;
  drawImage();
}

function cal() {
  return {
    fL: +$('#calFL').value || 20, fR: +$('#calFR').value || 20000,
    dT: +$('#calDT').value, dB: +$('#calDB').value, log: $('#calLog').checked,
  };
}
function imgToFD(x, y) {
  const c = cal(), R = IMG.rect;
  const t = (x - R.l) / (R.r - R.l), u = (y - R.t) / (R.b - R.t);
  const f = c.log ? Math.exp(Math.log(c.fL) + t * (Math.log(c.fR) - Math.log(c.fL))) : c.fL + t * (c.fR - c.fL);
  return { f, d: c.dT + u * (c.dB - c.dT) };
}
function fdToImg(f, d) {
  const c = cal(), R = IMG.rect;
  const t = c.log ? (Math.log(f) - Math.log(c.fL)) / (Math.log(c.fR) - Math.log(c.fL)) : (f - c.fL) / (c.fR - c.fL);
  const u = (d - c.dT) / (c.dB - c.dT);
  return { x: R.l + t * (R.r - R.l), y: R.t + u * (R.b - R.t) };
}

function drawImage() {
  if (!IMG.img) return;
  const s = IMG.scale, W = IMG.natW * s, H = IMG.natH * s;
  ictx.clearRect(0, 0, W, H);
  ictx.drawImage(IMG.off, 0, 0, W, H);
  const R = IMG.rect;
  // dim outside rect
  ictx.fillStyle = 'rgba(0,0,0,.45)';
  ictx.fillRect(0, 0, W, R.t * s); ictx.fillRect(0, R.b * s, W, H - R.b * s);
  ictx.fillRect(0, R.t * s, R.l * s, (R.b - R.t) * s); ictx.fillRect(R.r * s, R.t * s, W - R.r * s, (R.b - R.t) * s);
  ictx.strokeStyle = '#fff'; ictx.lineWidth = 1.5; ictx.setLineDash([5, 4]);
  ictx.strokeRect(R.l * s, R.t * s, (R.r - R.l) * s, (R.b - R.t) * s); ictx.setLineDash([]);

  const clip = () => { ictx.save(); ictx.beginPath(); ictx.rect(R.l * s, R.t * s, (R.r - R.l) * s, (R.b - R.t) * s); ictx.clip(); };
  // overlay: target + fitted EQ mapped back onto the image
  if (S.target) {
    clip();
    ictx.beginPath();
    for (let k = 0; k < K; k++) { const p = fdToImg(GRID[k], S.target[k]); k ? ictx.lineTo(p.x * s, p.y * s) : ictx.moveTo(p.x * s, p.y * s); }
    ictx.strokeStyle = 'rgba(0,0,0,.7)'; ictx.lineWidth = 4; ictx.setLineDash([6, 5]); ictx.stroke();
    ictx.strokeStyle = '#fff'; ictx.lineWidth = 2; ictx.stroke(); ictx.setLineDash([]);
    const m = totalCurve(GRID);
    ictx.beginPath();
    for (let k = 0; k < K; k++) { const p = fdToImg(GRID[k], m[k]); k ? ictx.lineTo(p.x * s, p.y * s) : ictx.moveTo(p.x * s, p.y * s); }
    ictx.strokeStyle = '#ff3fd2'; ictx.lineWidth = 2; ictx.stroke();
    ictx.restore();
  }
  // corner handles + labels
  const c = cal();
  const corners = [[R.l, R.t], [R.r, R.t], [R.l, R.b], [R.r, R.b]];
  for (const [x, y] of corners) {
    ictx.fillStyle = '#fff'; ictx.strokeStyle = '#0c0d0d'; ictx.lineWidth = 2;
    ictx.beginPath(); ictx.arc(x * s, y * s, 6, 0, Math.PI * 2); ictx.fill(); ictx.stroke();
  }
  ictx.font = '400 11px "Noto Sans", Arial, sans-serif'; ictx.fillStyle = '#fff';
  ictx.textAlign = 'left'; ictx.fillText(`${c.dT} dB`, R.l * s + 9, R.t * s + 14);
  ictx.fillText(`${c.dB} dB`, R.l * s + 9, R.b * s - 8);
  ictx.textAlign = 'right'; ictx.fillText(`${fmtF(c.fR)} Hz`, R.r * s - 9, R.b * s - 8);
  ictx.textAlign = 'left'; ictx.fillText(`${fmtF(c.fL)} Hz`, R.l * s + 9, R.b * s - 22);
}

let idrag = null;
function hitRect(x, y) {
  const s = IMG.scale, R = IMG.rect, tol = 12;
  const near = (a, b) => Math.abs(a - b) < tol;
  const L = R.l * s, T = R.t * s, Rr = R.r * s, B = R.b * s;
  if (near(x, L) && near(y, T)) return 'lt'; if (near(x, Rr) && near(y, T)) return 'rt';
  if (near(x, L) && near(y, B)) return 'lb'; if (near(x, Rr) && near(y, B)) return 'rb';
  const inY = y > T && y < B, inX = x > L && x < Rr;
  if (near(x, L) && inY) return 'l'; if (near(x, Rr) && inY) return 'r';
  if (near(y, T) && inX) return 't'; if (near(y, B) && inX) return 'b';
  if (inX && inY) return 'move';
  return null;
}

icv.addEventListener('pointerdown', (e) => {
  if (!IMG.img) return;
  const { x, y } = evtPos(e, icv);
  const nx = x / IMG.scale, ny = y / IMG.scale;
  icv.setPointerCapture(e.pointerId);
  if (IMG.picking) {
    IMG.color = sampleColor(nx, ny);
    IMG.picking = false; $('#pickBtn').classList.remove('on');
    updateSwatch(); toast('Curve colour set');
    return;
  }
  const h = hitRect(x, y);
  if ($('#traceMode').checked && h === 'move') {
    const p = imgToFD(nx, ny);
    paintTarget(clamp(p.f, F_MIN, F_MAX), p.d, clamp(p.f, F_MIN, F_MAX), p.d);
    idrag = { kind: 'trace', last: p };
    draw(); drawImage();
    return;
  }
  if (h) idrag = { kind: h, sx: nx, sy: ny, R0: { ...IMG.rect } };
});
icv.addEventListener('pointermove', (e) => {
  if (!IMG.img) return;
  const { x, y } = evtPos(e, icv);
  const nx = x / IMG.scale, ny = y / IMG.scale;
  if (!idrag) {
    const h = IMG.picking ? null : hitRect(x, y);
    icv.style.cursor = IMG.picking ? 'crosshair' : ($('#traceMode').checked && h === 'move') ? 'crosshair' :
      ({ lt: 'nwse-resize', rb: 'nwse-resize', rt: 'nesw-resize', lb: 'nesw-resize', l: 'ew-resize', r: 'ew-resize', t: 'ns-resize', b: 'ns-resize', move: 'move' }[h] || 'default');
    return;
  }
  if (idrag.kind === 'trace') {
    const p = imgToFD(nx, ny);
    paintTarget(clamp(idrag.last.f, F_MIN, F_MAX), idrag.last.d, clamp(p.f, F_MIN, F_MAX), p.d);
    idrag.last = p; draw(); drawImage(); return;
  }
  const R = IMG.rect, R0 = idrag.R0, dx = nx - idrag.sx, dyy = ny - idrag.sy, k = idrag.kind;
  if (k === 'move') { R.l = R0.l + dx; R.r = R0.r + dx; R.t = R0.t + dyy; R.b = R0.b + dyy; }
  else {
    if (k.includes('l')) R.l = Math.min(R0.l + dx, R.r - 10);
    if (k.includes('r')) R.r = Math.max(R0.r + dx, R.l + 10);
    if (k.includes('t')) R.t = Math.min(R0.t + dyy, R.b - 10);
    if (k.includes('b')) R.b = Math.max(R0.b + dyy, R.t + 10);
  }
  drawImage();
});
const endIDrag = () => {
  if (idrag && idrag.kind === 'trace' && $('#autoFit').checked) runFit();
  idrag = null;
};
icv.addEventListener('pointerup', endIDrag);
icv.addEventListener('pointercancel', endIDrag);

function sampleColor(nx, ny) {
  const d = IMG.octx.getImageData(Math.max(0, Math.round(nx) - 1), Math.max(0, Math.round(ny) - 1), 3, 3).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}
function updateSwatch() { $('#swatch').style.background = `rgb(${IMG.color.join(',')})`; }

function rgb2hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h /= 6; if (h < 0) h += 1; }
  return [h, mx ? d / mx : 0, mx];
}

function rectData() {
  const R = IMG.rect;
  const l = clamp(Math.round(Math.min(R.l, R.r)), 0, IMG.natW - 1), r = clamp(Math.round(Math.max(R.l, R.r)), 1, IMG.natW);
  const t = clamp(Math.round(Math.min(R.t, R.b)), 0, IMG.natH - 1), b = clamp(Math.round(Math.max(R.t, R.b)), 1, IMG.natH);
  return { l, t, w: r - l, h: b - t, data: IMG.octx.getImageData(l, t, r - l, b - t).data };
}

function autoDetectColor(silent) {
  if (!IMG.img) return;
  const { w, h, data } = rectData();
  const bins = new Map(); let total = 0;
  const lum = [];
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (y * w + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    total++;
    lum.push(0.299 * r + 0.587 * g + 0.114 * b);
    const [hh, s, v] = rgb2hsv(r, g, b);
    if (s < 0.35 || v < 0.3) continue;
    const key = Math.round(hh * 24) % 24;
    const e = bins.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b; bins.set(key, e);
  }
  const cand = [...bins.values()].filter((e) => e.n < total * 0.4 && e.n > total * 0.002).sort((a, b) => b.n - a.n);
  if (cand.length) {
    const e = cand[0];
    IMG.color = [Math.round(e.r / e.n), Math.round(e.g / e.n), Math.round(e.b / e.n)];
  } else {
    lum.sort((a, b) => a - b);
    const bgDark = lum[Math.floor(lum.length / 2)] < 110;
    IMG.color = bgDark ? [245, 245, 245] : [20, 20, 20];
  }
  updateSwatch();
  if (!silent) toast('Detected curve colour');
}

function extractCurve() {
  if (!IMG.img) { toast('Upload an image first'); return; }
  const { l, t, w, h, data } = rectData();
  const tol = +$('#tol').value, tol2 = tol * tol;
  const [cr, cg, cb] = IMG.color;
  const pts = [];
  let prevY = null;
  for (let x = 0; x < w; x++) {
    const runs = []; let start = -1;
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      const dr = data[i] - cr, dg = data[i + 1] - cg, db = data[i + 2] - cb;
      const m = dr * dr + dg * dg + db * db <= tol2;
      if (m && start < 0) start = y;
      if (!m && start >= 0) { runs.push([start, y - 1]); start = -1; }
    }
    if (start >= 0) runs.push([start, h - 1]);
    if (!runs.length) continue;
    let best;
    if (prevY == null) best = runs.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
    else best = runs.reduce((a, b) => (Math.abs((b[0] + b[1]) / 2 - prevY) < Math.abs((a[0] + a[1]) / 2 - prevY) ? b : a));
    const cy = (best[0] + best[1]) / 2;
    if (prevY != null && Math.abs(cy - prevY) > h * 0.35) continue; // reject jumps (legend text etc.)
    prevY = cy;
    pts.push({ x: l + x, y: t + cy });
  }
  if (pts.length < 8) {
    $('#extractInfo').textContent = 'Could not find the curve. Pick its colour from the image or raise the tolerance.';
    toast('No curve found with this colour'); return;
  }
  IMG.pts = pts;
  // to (f, dB), median-filter, resample on fitting grid
  let fd = pts.map((p) => imgToFD(p.x, p.y)).filter((p) => p.f > 0).sort((a, b) => a.f - b.f);
  const med = fd.map((p, i) => {
    const win = fd.slice(Math.max(0, i - 2), i + 3).map((q) => q.d).sort((a, b) => a - b);
    return { f: p.f, d: win[Math.floor(win.length / 2)] };
  });
  fd = med;
  const tgt = new Float64Array(K);
  let j = 0;
  for (let k = 0; k < K; k++) {
    const f = GRID[k];
    if (f <= fd[0].f) { tgt[k] = fd[0].d; continue; }
    if (f >= fd[fd.length - 1].f) { tgt[k] = fd[fd.length - 1].d; continue; }
    while (j < fd.length - 2 && fd[j + 1].f < f) j++;
    const a = fd[j], b = fd[j + 1];
    const u = (Math.log(f) - Math.log(a.f)) / (Math.log(b.f) - Math.log(a.f) || 1);
    tgt[k] = a.d + (b.d - a.d) * clamp(u, 0, 1);
  }
  S.targetSet = null;
  S.target = smoothArr(tgt, 1);
  const c = cal();
  const rng = Math.max(Math.abs(c.dT), Math.abs(c.dB));
  const fitRange = [6, 12, 18, 24, 30].find((r) => r >= rng) || 30;
  if (fitRange > S.range) { S.range = fitRange; $('#range').value = String(fitRange); }
  $('#extractInfo').textContent = `Extracted ${pts.length} points between ${fmtF(fd[0].f)} Hz and ${fmtF(fd[fd.length - 1].f)} Hz. Dashed = extracted target, magenta = fitted EQ.`;
  runFit();
}

$('#imgFile').addEventListener('change', (e) => loadImageFile(e.target.files[0]));
const stage = $('#imgStage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('drag'); });
stage.addEventListener('dragleave', () => stage.classList.remove('drag'));
stage.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('drag'); loadImageFile(e.dataTransfer.files[0]); });
window.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (!item) return;
  setMode('image');
  loadImageFile(item.getAsFile());
});
$('#pickBtn').addEventListener('click', () => {
  if (!IMG.img) { toast('Upload an image first'); return; }
  IMG.picking = !IMG.picking; $('#pickBtn').classList.toggle('on', IMG.picking);
  if (IMG.picking) toast('Click on the curve in the image');
});
$('#autoColorBtn').addEventListener('click', () => autoDetectColor(false));
$('#tol').addEventListener('input', (e) => { $('#tolVal').textContent = e.target.value; });
$('#extractBtn').addEventListener('click', extractCurve);
['#calFL', '#calFR', '#calDT', '#calDB', '#calLog'].forEach((s) => $(s).addEventListener('input', drawImage));

/* ------------------------------ Audio mode ------------------------------- */
// A: match your track (a) to a reference (b) → target = smoothed(b) − smoothed(a)
// B: before (a) / after (b) of the same audio → target = |Σ Y·X*| / Σ |X|²  (transfer function, after time alignment)
const AFS = 48000;           // every file is decoded/resampled to this rate
const NFFT = 8192;           // 5.9 Hz bins at 48 kHz
const MAX_FRAMES = 1600;     // frames analysed per file (spread evenly over the whole file)
const MAX_SECONDS = 15 * 60; // longer files are truncated

const AUD = {
  sub: 'match',
  basis: 'ST',                  // ST | MS | LR  (what the match is computed on)
  specs: null,                  // { ST } or { M, S } or { L, R }: raw accumulations per curve
  hint: '',
  slots: { a: null, b: null },  // { name, pcm: Float32Array, seconds }
  spec: null,                   // raw per-bin accumulations for the current pair
  view: null,                   // { a, b } smoothed spectra on the grid, for display
  busy: false,
};

// iterative radix-2 FFT (in place), size must be a power of two
const fftCache = new Map();
function fftPlan(n) {
  let p = fftCache.get(n);
  if (p) return p;
  const rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
  p = { rev, cos, sin }; fftCache.set(n, p); return p;
}
function fft(re, im, inverse = false) {
  const n = re.length, { rev, cos, sin } = fftPlan(n);
  for (let i = 0; i < n; i++) { const r = rev[i]; if (r > i) { let t = re[i]; re[i] = re[r]; re[r] = t; t = im[i]; im[i] = im[r]; im[r] = t; } }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = inverse ? -sin[k * step] : sin[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const HANN = (() => { const w = new Float64Array(NFFT); for (let i = 0; i < NFFT; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NFFT); return w; })();
const tick = () => new Promise((r) => setTimeout(r, 0));

async function decodeAudio(file) {
  const buf = await file.arrayBuffer();
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Ctx(1, 1, AFS);  // decodeAudioData resamples to the context rate
  const ab = await new Promise((res, rej) => { const p = ctx.decodeAudioData(buf, res, rej); if (p && p.then) p.then(res, rej); });
  const len = Math.min(ab.length, MAX_SECONDS * AFS);
  const mono = new Float32Array(len);
  for (let ch = 0; ch < ab.numberOfChannels; ch++) {
    const d = ab.getChannelData(ch);
    for (let i = 0; i < len; i++) mono[i] += d[i] / ab.numberOfChannels;
  }
  return { name: file.name, pcm: mono, buffer: ab, seconds: len / AFS, truncated: ab.length > len };
}

// per-slot channel signals at 48 kHz: mid (= the mono mix already kept), side, left, right
function chan(slot, which) {
  const s = AUD.slots[slot];
  if (which === 'mid') return s.pcm;
  s.cache = s.cache || {};
  if (s.cache[which]) return s.cache[which];
  const b = s.buffer, len = s.pcm.length, L = b.getChannelData(0), R = b.numberOfChannels > 1 ? b.getChannelData(1) : L;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = which === 'side' ? 0.5 * (L[i] - R[i]) : which === 'left' ? L[i] : R[i];
  return (s.cache[which] = out);
}
const rmsOf = (x) => { let e = 0; const step = Math.max(1, Math.floor(x.length / 400000)); let n = 0; for (let i = 0; i < x.length; i += step) { e += x[i] * x[i]; n++; } return Math.sqrt(e / Math.max(1, n)); };
// how much Side a file has, relative to its Mid (dB); very negative = (near) mono
const sideLevel = (slot) => 20 * Math.log10((rmsOf(chan(slot, 'side')) + 1e-12) / (rmsOf(chan(slot, 'mid')) + 1e-12));
// "mono", "dual mono" (L = R) or "stereo, Side −18 dB"
function stereoLabel(slot) {
  const s = AUD.slots[slot];
  if (!s) return '';
  if (s.buffer.numberOfChannels < 2) return 'mono';
  if (s.sideDb === undefined) s.sideDb = sideLevel(slot);
  return s.sideDb < -60 ? 'dual mono (L = R)' : s.sideDb < -40 ? `almost mono (Side ${Math.round(s.sideDb)} dB)` : `stereo, Side ${Math.round(s.sideDb)} dB`;
}
const BASIS_CURVES = { ST: [['ST', 'mid']], MS: [['M', 'mid'], ['S', 'side']], LR: [['L', 'left'], ['R', 'right']] };

function frameStarts(len) {
  const hop = NFFT / 2, total = Math.max(0, Math.floor((len - NFFT) / hop) + 1);
  const n = Math.min(total, MAX_FRAMES), out = [];
  for (let i = 0; i < n; i++) out.push(Math.round(i * (total - 1) / Math.max(1, n - 1)) * hop);
  return out;
}
const frameRms = (x, s) => { let e = 0; for (let i = 0; i < NFFT; i += 4) e += x[s + i] * x[s + i]; return Math.sqrt(e / (NFFT / 4)); };

// long-term average power spectrum (Welch, Hann, silent frames skipped)
async function welchPower(x) {
  const nb = NFFT / 2 + 1, pow = new Float64Array(nb), re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  let used = 0;
  for (const [fi, s] of frameStarts(x.length).entries()) {
    if (frameRms(x, s) < 1e-4) continue;  // below about −80 dBFS
    for (let i = 0; i < NFFT; i++) { re[i] = x[s + i] * HANN[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < nb; k++) pow[k] += re[k] * re[k] + im[k] * im[k];
    used++;
    if (fi % 64 === 63) await tick();
  }
  if (!used) throw new Error('the file is silent');
  for (let k = 0; k < nb; k++) pow[k] /= used;
  return { pow, frames: used };
}

// find the delay of y relative to x (in samples) by FFT cross-correlation on a 5.5 s excerpt
function alignLag(x, y) {
  const L = 1 << 18, N = L * 2, maxLag = AFS;  // ±1 s search
  const start = Math.max(0, Math.min(Math.floor(Math.min(x.length, y.length) * 0.25), Math.min(x.length, y.length) - L));
  const xr = new Float64Array(N), xi = new Float64Array(N), yr = new Float64Array(N), yi = new Float64Array(N);
  for (let i = 0; i < L; i++) { xr[i] = x[start + i] || 0; yr[i] = y[start + i] || 0; }
  fft(xr, xi); fft(yr, yi);
  for (let k = 0; k < N; k++) {   // conj(X)·Y
    const r = xr[k] * yr[k] + xi[k] * yi[k], i = xr[k] * yi[k] - xi[k] * yr[k];
    xr[k] = r; xi[k] = i;
  }
  fft(xr, xi, true);
  let best = 0, bv = -Infinity;
  for (let d = -maxLag; d <= maxLag; d++) { const v = xr[(d + N) % N]; if (v > bv) { bv = v; best = d; } }
  return best;
}

// averaged cross spectrum for the before/after pair
async function crossSpectrum(x, y) {
  const nb = NFFT / 2 + 1, sxx = new Float64Array(nb), syy = new Float64Array(nb), cr = new Float64Array(nb), ci = new Float64Array(nb);
  const xr = new Float64Array(NFFT), xi = new Float64Array(NFFT), yr = new Float64Array(NFFT), yi = new Float64Array(NFFT);
  let used = 0;
  const len = Math.min(x.length, y.length);
  for (const [fi, s] of frameStarts(len).entries()) {
    if (frameRms(x, s) < 1e-4) continue;
    for (let i = 0; i < NFFT; i++) { xr[i] = x[s + i] * HANN[i]; xi[i] = 0; yr[i] = y[s + i] * HANN[i]; yi[i] = 0; }
    fft(xr, xi); fft(yr, yi);
    for (let k = 0; k < nb; k++) {
      sxx[k] += xr[k] * xr[k] + xi[k] * xi[k];
      syy[k] += yr[k] * yr[k] + yi[k] * yi[k];
      cr[k] += yr[k] * xr[k] + yi[k] * xi[k];  // Y·conj(X)
      ci[k] += yi[k] * xr[k] - yr[k] * xi[k];
    }
    used++;
    if (fi % 48 === 47) await tick();
  }
  if (!used) throw new Error('the "before" file is silent');
  return { sxx, syy, cr, ci, frames: used };
}

// sum per-bin values over a fractional-octave band centred on each grid frequency
function bandSum(arr, f, width) {
  const binHz = AFS / NFFT, nb = arr.length;
  const lo = f * Math.pow(2, -width / 2) / binHz, hi = f * Math.pow(2, width / 2) / binHz;
  let a = Math.max(1, Math.floor(lo)), b = Math.min(nb - 1, Math.ceil(hi));
  if (b - a < 1) { const k = clamp(Math.round(f / binHz), 1, nb - 1); return arr[k]; }
  let s = 0; for (let k = a; k <= b; k++) s += arr[k];
  return s / (b - a + 1);
}

function audioSettings() {
  return {
    amount: +$('#aAmount').value / 100, width: +$('#aSmooth').value,
    boost: Math.max(0, +$('#aBoost').value || 0), cut: Math.max(0, +$('#aCut').value || 0),
    ...matchRange(),
    level: $('#aLevel').checked,
  };
}

// the frequency range that is matched; outside it the EQ eases back to 0 dB ("flat") or carries the edge value on
function matchRange() {
  let low = clamp(+$('#aLow').value || 20, 20, 19000), high = clamp(+$('#aHigh').value || 20000, 25, 20000);
  if (high < low * 1.5) high = Math.min(20000, low * 1.5);   // at least ~half an octave
  return { low, high, flat: $('#aOutside').value !== 'edge' };
}

// smoothed spectra + raw difference for one curve
function curveData(sp, width) {
  const da = new Float64Array(K), db = new Float64Array(K), diff = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    const f = GRID[k];
    if (sp.kind === 'match') {
      da[k] = 10 * Math.log10(bandSum(sp.pa, f, width) + 1e-20);
      db[k] = 10 * Math.log10(bandSum(sp.pb, f, width) + 1e-20);
      diff[k] = db[k] - da[k];
    } else {
      const sxx = bandSum(sp.sxx, f, width), syy = bandSum(sp.syy, f, width);
      const re = bandSum(sp.cr, f, width), im = bandSum(sp.ci, f, width);
      da[k] = 10 * Math.log10(sxx + 1e-20); db[k] = 10 * Math.log10(syy + 1e-20);
      diff[k] = 20 * Math.log10(Math.hypot(re, im) / (sxx + 1e-20) + 1e-12);
    }
  }
  return { da, db, diff };
}
// trust weights: ignore near-silent bands (more than 60 dB under each file's loudest band) and fade out of the range
function curveWeights(cd, st, lowCut) {
  const w = new Float64Array(K), maxA = Math.max(...cd.da), maxB = Math.max(...cd.db);
  const lo = Math.max(st.low, lowCut || 0);
  for (let k = 0; k < K; k++) {
    const f = GRID[k];
    let wk = Math.min(1, Math.max(0, (cd.da[k] - (maxA - 60)) / 10), Math.max(0, (cd.db[k] - (maxB - 60)) / 10));
    wk *= clamp(Math.log2(f / lo) * 3 + 1, 0, 1) * clamp(Math.log2(st.high / f) * 3 + 1, 0, 1);
    w[k] = wk;
  }
  return w;
}
// weighted mean difference over 100 Hz – 8 kHz (the overall level difference); a range outside that window uses the whole range
function levelOffset(cd, w) {
  let s = 0, n = 0;
  for (let k = 0; k < K; k++) if (GRID[k] >= 100 && GRID[k] <= 8000 && w[k] > 0.5) { s += cd.diff[k]; n++; }
  if (!n) for (let k = 0; k < K; k++) if (w[k] > 0.5) { s += cd.diff[k]; n++; }
  return n ? s / n : 0;
}
// outside the range / in empty bands, hold the nearest trusted value instead of forcing 0 dB
function finishTarget(cd, w, off, amount, cut, boost, range) {
  const raw = cd.diff.map((v) => (v - off) * amount);
  const valid = []; for (let k = 0; k < K; k++) if (w[k] >= 0.5) valid.push(k);
  if (!valid.length) return null;
  const tgt = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    let nk = valid[0]; for (const v of valid) if (Math.abs(v - k) < Math.abs(nk - k)) nk = v;
    tgt[k] = clamp(w[k] * raw[k] + (1 - w[k]) * raw[nk], -cut, boost);
  }
  if (range && range.flat) return flattenOutside(smoothArr(tgt, 1), range);
  return smoothArr(tgt, 1);
}
function setView(cd) {   // display spectra: +3 dB/oct tilt around 1 kHz, each centred on its mid band
  const tilt = (arr) => arr.map((v, k) => v + 3 * Math.log2(GRID[k] / 1000));
  const centre = (arr) => { let s = 0, n = 0; for (let k = 0; k < K; k++) if (GRID[k] >= 200 && GRID[k] <= 5000) { s += arr[k]; n++; } return s / n; };
  const ta = tilt(cd.da), tb = tilt(cd.db), ca = centre(ta), cb = centre(tb);
  AUD.view = { a: ta.map((v) => v - ca), b: tb.map((v) => v - cb) };
}
// Side is quieter and noisier: coarser smoothing, at most 6 dB boost, and ignored below 120 Hz (bass is normally mono)
const SIDE_LOW = 120, SIDE_MAX_BOOST = 6;
const monoLowFreq = () => clamp(Math.round(+$('#aMonoFreq').value || 120), 40, 500);

// all curves for the current basis → { ST: tgt } or { M, S } / { L, R }
function audioTargets() {
  const sp = AUD.specs, st = audioSettings();
  if (!sp) return null;
  const chs = Object.keys(sp), cds = {}, ws = {};
  for (const ch of chs) {
    cds[ch] = curveData(sp[ch], ch === 'S' ? Math.max(st.width, 1 / 3) : st.width);
    ws[ch] = curveWeights(cds[ch], st, ch === 'S' ? SIDE_LOW : 0);
  }
  // one shared level reference, so a width (M/S) or balance (L/R) difference survives
  let off = 0;
  if (st.level) off = AUD.basis === 'MS' ? levelOffset(cds.M, ws.M) : AUD.basis === 'LR' ? (levelOffset(cds.L, ws.L) + levelOffset(cds.R, ws.R)) / 2 : levelOffset(cds.ST, ws.ST);
  const out = {};
  for (const ch of chs) {
    const t = finishTarget(cds[ch], ws[ch], off, st.amount, st.cut, ch === 'S' ? Math.min(st.boost, SIDE_MAX_BOOST) : st.boost, st);
    if (!t) return null;
    out[ch] = t;
  }
  const show = AUD.basis === 'ST' ? 'ST' : ($('#aSpec').value in cds ? $('#aSpec').value : chs[0]);
  setView(cds[show]); AUD.viewCh = show;
  return out;
}
// kept for tests/back-compat: the single (stereo) target
function audioTarget() { const t = audioTargets(); return t ? (t.ST || Object.values(t)[0]) : null; }

// Leave everything outside the match range alone: the target eases out over the last 1/6 octave inside each edge
// and is 0 dB from the edge on, so e.g. 200 Hz – 16 kHz means no EQ below 200 Hz or above 16 kHz.
function flattenOutside(tgt, range) {
  const w = Math.min(1 / 6, Math.log2(range.high / range.low) / 4);   // narrow ranges: a quarter of the range at each side
  const out = Float64Array.from(tgt), lo1 = range.low * Math.pow(2, w), hi0 = range.high / Math.pow(2, w);
  for (let k = 0; k < K; k++) {
    const f = GRID[k];
    let g = 1;
    // an edge at the end of the spectrum (20 Hz / 20 kHz) has nothing beyond it to protect: no fade there
    const fadeLo = range.low > LMIN_HZ * 1.15, fadeHi = range.high < LMAX_HZ / 1.15;
    if ((fadeLo && f <= range.low) || (fadeHi && f >= range.high)) g = 0;
    else if (fadeLo && f < lo1) g = 0.5 * (1 - Math.cos(Math.PI * Math.log2(f / range.low) / w));
    else if (fadeHi && f > hi0) g = 0.5 * (1 - Math.cos(Math.PI * Math.log2(range.high / f) / w));
    out[k] *= g;
  }
  return out;
}
const LMIN_HZ = Math.exp(LMIN), LMAX_HZ = Math.exp(LMAX);

// Audio mode: dim the frequencies outside the match range, with the edges marked
function drawMatchRange(P) {
  const r = matchRange(), x0 = PAD.l, x1 = GW - PAD.r, xl = clamp(fx(r.low), x0, x1), xh = clamp(fx(r.high), x0, x1), top = PAD.t, h = GH - PAD.t - PAD.b;
  ctx.save();
  ctx.fillStyle = document.documentElement.dataset.theme === 'dark' ? 'rgba(0,0,0,0.38)' : 'rgba(255,255,255,0.55)';
  if (xl > x0) ctx.fillRect(x0, top, xl - x0, h);
  if (xh < x1) ctx.fillRect(xh, top, x1 - xh, h);
  ctx.strokeStyle = P.label; ctx.globalAlpha = 0.5; ctx.setLineDash([3, 4]); ctx.lineWidth = 1;
  for (const x of [xl, xh]) if (x > x0 && x < x1) { ctx.beginPath(); ctx.moveTo(x + 0.5, top); ctx.lineTo(x + 0.5, top + h); ctx.stroke(); }
  ctx.restore();
}

function drawSpectra(P) {
  const draw1 = (arr, color) => {
    ctx.beginPath();
    for (let k = 0; k < K; k++) { const x = fx(GRID[k]), y = dy(clamp(arr[k], -S.range * 1.2, S.range * 1.2)); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
  };
  draw1(AUD.view.a, P.specA); draw1(AUD.view.b, P.specB);
  // legend
  const sfx = AUD.viewCh && AUD.viewCh !== 'ST' ? ` (${PLACE_NAME[AUD.viewCh]})` : '';
  const names = (AUD.sub === 'match' ? ['A · your track', 'B · reference'] : ['A · before', 'B · after']).map((t) => t + sfx);
  ctx.font = '400 11px "Noto Sans", Arial, sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  const x1 = GW - PAD.r - 10;
  [[names[1], P.specB], [names[0], P.specA]].forEach(([t, c], i) => {
    const y = PAD.t + 14 + i * 16;
    ctx.fillStyle = P.label; ctx.fillText(t, x1, y);
    const tw = ctx.measureText(t).width;
    ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x1 - tw - 22, y); ctx.lineTo(x1 - tw - 6, y); ctx.stroke();
  });
}

function setAudioInfo(t) { $('#audioInfo').textContent = t; }

function updateAudioUi() {
  if (typeof plUi === 'function') setTimeout(plUi, 0);
  const pair = AUD.sub === 'pair';
  $('#slotATitle').textContent = pair ? 'Before (unprocessed)' : 'Your track';
  $('#slotBTitle').textContent = pair ? 'After (processed)' : 'Reference';
  $('#audioSubHint').textContent = pair ? 'Recovers the EQ that turned A into B' : 'EQ that makes A sound tonally like B';
  for (const s of ['a', 'b']) {
    const slot = AUD.slots[s], el = $('#slot' + s.toUpperCase());
    el.classList.toggle('loaded', !!slot);
    $('#slot' + s.toUpperCase() + 'File').textContent = slot ? `${slot.name} · ${fmtTime(slot.seconds)}${slot.truncated ? ' (first 15 min)' : ''} · ${stereoLabel(s)}` : 'Drop or choose an audio file';
  }
  $('#analyseBtn').disabled = !(AUD.slots.a && AUD.slots.b) || AUD.busy;
  $$('#audioTabs button').forEach((b) => b.classList.toggle('active', b.dataset.sub === AUD.sub));
  $$('#audioBasis button').forEach((b) => b.classList.toggle('active', b.dataset.basis === AUD.basis));
  const multi = AUD.basis !== 'ST';
  $('#specRow').hidden = !multi; $('#monoRow').hidden = AUD.basis !== 'MS';
  const opts = AUD.basis === 'MS' ? [['M', 'Mid'], ['S', 'Side']] : [['L', 'Left'], ['R', 'Right']];
  if (multi && $('#aSpec').dataset.basis !== AUD.basis) { $('#aSpec').innerHTML = opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join(''); $('#aSpec').dataset.basis = AUD.basis; }
}
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

async function loadAudio(slot, file) {
  if (!file) return;
  if (typeof plStop === 'function' && PLAY.playing) { plStop(); }
  PLAY.offset = 0;
  setAudioInfo(`Decoding ${file.name}…`);
  try {
    AUD.slots[slot] = await decodeAudio(file);
    AUD.spec = null; AUD.specs = null; AUD.view = null;
    updateAudioUi();
    if (AUD.slots.a && AUD.slots.b) await analyseAudio();
    else setAudioInfo(`Loaded ${file.name}. Now load ${slot === 'a' ? 'B' : 'A'}.`);
  } catch (err) {
    AUD.slots[slot] = null; updateAudioUi();
    setAudioInfo(`Could not decode ${file.name}: ${err && err.message ? err.message : 'unsupported format'}`);
    toast('Could not decode this audio file');
  }
}

async function measureCurves(basis, onlyChs) {
  const a = AUD.slots.a, b = AUD.slots.b, specs = {};
  const list = BASIS_CURVES[basis].filter(([ch]) => !onlyChs || onlyChs.includes(ch));
  let info = '';
  if (AUD.sub === 'match') {
    let frames = 0;
    for (const [ch, w] of list) {
      const pa = await welchPower(chan('a', w)), pb = await welchPower(chan('b', w));
      specs[ch] = { kind: 'match', pa: pa.pow, pb: pb.pow }; frames = pa.frames + pb.frames;
    }
    info = `Compared ${frames} frames per curve`;
  } else {
    const lag = alignLag(a.pcm, b.pcm);
    let frames = 0;
    for (const [ch, w] of list) {
      const xa = chan('a', w), yb = chan('b', w);
      const x = lag >= 0 ? xa : xa.subarray(-lag), y = lag >= 0 ? yb.subarray(lag) : yb;
      const cs = await crossSpectrum(x, y);
      specs[ch] = { kind: 'pair', ...cs }; frames = cs.frames;
    }
    info = `Aligned (B is ${lag >= 0 ? 'late' : 'early'} by ${(Math.abs(lag) / AFS * 1000).toFixed(1)} ms) · ${frames} frames per curve`;
  }
  return { specs, info };
}

async function analyseAudio() {
  const a = AUD.slots.a, b = AUD.slots.b;
  if (!a || !b || AUD.busy) return;
  AUD.busy = true; AUD.hint = ''; updateAudioUi();
  const t0 = performance.now();
  try {
    if (AUD.basis === 'MS') {
      const sa = sideLevel('a'), sb = sideLevel('b');
      if (Math.min(sa, sb) < -40) throw new Error(`${sa < -40 ? 'A' : 'B'} is (almost) mono, so it has no Side to match. Use Stereo.`);
    }
    if (AUD.basis === 'LR' && (a.buffer.numberOfChannels < 2 || b.buffer.numberOfChannels < 2)) AUD.hint = 'One file is mono: Left and Right are identical.';
    setAudioInfo(AUD.sub === 'match' ? 'Measuring spectra…' : 'Aligning and measuring…'); await tick();
    const m = await measureCurves(AUD.basis);
    AUD.specs = m.specs;
    AUD.spec = m.specs.ST || m.specs.M || m.specs.L;   // the player's loudness match uses the main curve
    setAudioInfo((AUD.note ? AUD.note + ' ' : '') + `${m.info} · ${((performance.now() - t0) / 1000).toFixed(1)} s.` + (AUD.hint ? ' ' + AUD.hint : ''));
    AUD.note = '';
    applyAudioTarget(true);
    if (AUD.basis === 'ST') suggestMidSide();   // in the background
  } catch (err) {
    setAudioInfo(`Analysis failed: ${err.message}`);
    toast(err.message.length < 90 ? err.message : 'Analysis failed');
    if (AUD.basis !== 'ST' && /mono/i.test(err.message)) {   // nothing to match on: return to Stereo so bands and target agree
      AUD.basis = 'ST'; AUD.note = err.message.replace('Use Stereo.', 'Switched back to Stereo.');
      leaveMatchSet();
      setTimeout(() => { updateAudioUi(); refreshAll(); if (typeof plUi === 'function') plUi(); analyseAudio(); }, 0);
    }
  } finally {
    AUD.busy = false; updateAudioUi();
  }
}

// After a Stereo analysis: measure Side too and suggest Mid/Side when Mid and Side really differ (> 1 dB RMS)
async function suggestMidSide() {
  try {
    if (!AUD.slots.a || !AUD.slots.b || Math.min(sideLevel('a'), sideLevel('b')) < -40) return;
    const keepBasis = AUD.basis, keepSpecs = AUD.specs;
    const m = await measureCurves('MS', ['S']);
    if (AUD.basis !== keepBasis || AUD.specs !== keepSpecs) return;     // something changed meanwhile
    const st = audioSettings();
    const cdM = curveData(keepSpecs.ST, st.width), cdS = curveData(m.specs.S, Math.max(st.width, 1 / 3));
    const wM = curveWeights(cdM, st, 0), wS = curveWeights(cdS, st, SIDE_LOW), off = levelOffset(cdM, wM);
    let s = 0, n = 0;
    for (let k = 0; k < K; k++) if (GRID[k] >= 150 && GRID[k] <= 12000 && wM[k] > 0.5 && wS[k] > 0.5) { const e = (cdM.diff[k] - off) - (cdS.diff[k] - off); s += e * e; n++; }
    const rms = n ? Math.sqrt(s / n) : 0;
    if (rms > 1) { AUD.hint = `Mid and Side differ by ${rms.toFixed(1)} dB RMS: try matching on Mid/Side.`; setAudioInfo($('#audioInfo').textContent + ' ' + AUD.hint); }
  } catch (e) { /* the suggestion is optional */ }
}

function applyAudioTarget(fit) {
  const ts = audioTargets();
  if (!ts) {
    const what = AUD.basis === 'MS' ? 'Mid/Side' : AUD.basis === 'LR' ? 'Left/Right' : 'this';
    setAudioInfo(`No usable ${what} curve: A and B have no frequency range in common with enough level. Try Stereo, or check the files.`);
    toast(`Could not match on ${what}`);
    return;
  }
  let mx = 0; for (const t of Object.values(ts)) for (const v of t) mx = Math.max(mx, Math.abs(v));   // before any fixed band is folded in
  if (AUD.basis === 'ST') { leaveMatchSet(); S.target = ts.ST; }
  else {
    const fresh = !S.targetSet || S.targetSet.basis !== AUD.basis;
    S.target = null; S.targetSet = { basis: AUD.basis, curves: ts };
    if (fresh) { S.filters = S.filters.filter((f) => !f.fixed); ensureCurveRows(clamp(+$('#count').value, MIN_FILTERS, MAX_PER_CURVE)); }
    // "keep low end mono": a fixed Side high-pass, not counted or fitted
    // (keeps the Q / slope of the previous one, so edits made in the table survive a re-analysis)
    const prev = S.filters.find((f) => f.fixed);
    S.filters = S.filters.filter((f) => !f.fixed);
    if (AUD.basis === 'MS' && $('#aMonoLow').checked) {
      const hp = Object.assign(mkFilter('HP', monoLowFreq(), 0, prev ? prev.q : Math.SQRT1_2), { place: 'S', slope: prev ? slopeOf(prev) : 24, fixed: true });
      S.filters.push(hp);
      const hm = modelOf([hp], S.fs);
      S.targetSet.curves.S = ts.S.map((v, k) => v + hm[k]);
    }
  }
  const need = [6, 12, 18, 24, 30].find((r) => r >= mx + 1) || 30;
  if (need > S.range) { S.range = need; $('#range').value = String(need); }
  if (fit && $('#autoFit').checked) runFit(); else refreshAll();
}

$$('.slot').forEach((el) => {
  const slot = el.dataset.slot, input = el.querySelector('input');
  input.addEventListener('change', (e) => { loadAudio(slot, e.target.files[0]); e.target.value = ''; });
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drag'); });
  el.addEventListener('dragleave', () => el.classList.remove('drag'));
  el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('drag'); loadAudio(slot, e.dataTransfer.files[0]); });
});
$('#audioTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || b.dataset.sub === AUD.sub) return;
  AUD.sub = b.dataset.sub; AUD.spec = null; AUD.specs = null; AUD.view = null;
  $('#amountRow').style.opacity = 1;
  updateAudioUi(); draw();
  if (AUD.slots.a && AUD.slots.b) analyseAudio();
});
$('#analyseBtn').addEventListener('click', analyseAudio);
$('#audioBasis').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || b.dataset.basis === AUD.basis) return;
  AUD.basis = b.dataset.basis; AUD.specs = null; AUD.spec = null; AUD.view = null;
  if (AUD.basis === 'ST') leaveMatchSet();
  updateAudioUi(); refreshAll(); if (typeof plUi === 'function') plUi();
  if (AUD.slots.a && AUD.slots.b) analyseAudio();
});
let audioDeb;
['#aAmount', '#aSmooth', '#aBoost', '#aCut', '#aLow', '#aHigh', '#aOutside', '#aLevel', '#aSpec', '#aMonoLow', '#aMonoFreq'].forEach((s) => $(s).addEventListener('input', () => {
  $('#aAmountVal').textContent = $('#aAmount').value + '%';
  if (!AUD.specs) return;
  clearTimeout(audioDeb);
  applyAudioTarget(false);                       // instant preview of the target
  audioDeb = setTimeout(() => applyAudioTarget(true), 350);  // refit once the control settles
}));
updateAudioUi();


/* ------------------------------ Audio player ------------------------------ */
// Track A feeds two paths: dry (Original) and through the current EQ (With EQ); track B plays in sync.
// Switching source only crossfades gains, so the playhead never jumps. The EQ uses IIR filter nodes with
// exactly the biquad coefficients the tool exports, recomputed for the audio device's sample rate.
const PLAY = { ctx: null, master: null, n: null, playing: false, src: 'eq', t0: 0, offset: 0, raf: 0, eqTimer: 0 };

// Monitor matrix on the output (listening only, never rendered):
// out L = ll*L + rl*R, out R = lr*L + rr*R. Mid and Side solo play in mono on both ears;
// Left and Right solo stay on their own side (the other speaker is silent).
const MONITOR = {
  st: [1, 0, 0, 1],
  M: [0.5, 0.5, 0.5, 0.5],      // (L+R)/2
  S: [0.5, -0.5, 0.5, -0.5],    // (L-R)/2
  L: [1, 0, 0, 0],             // left channel, left speaker only
  R: [0, 0, 0, 1],             // right channel, right speaker only
};
function buildMonitor(ac, input) {
  const up = ac.createGain();   // force two channels so a mono file becomes L = R
  up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers';
  const split = ac.createChannelSplitter(2), merge = ac.createChannelMerger(2);
  input.connect(up); up.connect(split);
  const g = [0, 1, 2, 3].map(() => { const n = ac.createGain(); n.channelCount = 1; n.channelCountMode = 'explicit'; return n; });
  split.connect(g[0], 0); g[0].connect(merge, 0, 0);   // L -> out L
  split.connect(g[1], 1); g[1].connect(merge, 0, 0);   // R -> out L
  split.connect(g[2], 0); g[2].connect(merge, 0, 1);   // L -> out R
  split.connect(g[3], 1); g[3].connect(merge, 0, 1);   // R -> out R
  const set = (mode, instant) => {
    const m = MONITOR[mode] || MONITOR.st, now = ac.currentTime;
    g.forEach((n, i) => { n.gain.cancelScheduledValues(now); if (instant) n.gain.value = m[i]; else n.gain.setTargetAtTime(m[i], now, 0.012); });
  };
  set('st', true);
  return { out: merge, set, gains: g };
}

function plCtx() {
  if (!PLAY.ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    PLAY.ctx = new C();
    PLAY.master = PLAY.ctx.createGain();
    PLAY.monitor = buildMonitor(PLAY.ctx, PLAY.master);
    PLAY.monitor.out.connect(PLAY.ctx.destination);
    PLAY.monitor.set(PLAY.mon || 'st', true);
  }
  return PLAY.ctx;
}
function plSetMonitor(mode) {
  PLAY.mon = mode;
  if (mode !== 'st' && AUD.slots.a) {
    const quiet = (slot) => AUD.slots[slot] && (AUD.slots[slot].buffer.numberOfChannels < 2 || stereoLabel(slot).includes('mono'));
    const which = ['a', 'b'].filter(quiet).map((x) => x.toUpperCase());
    if (which.length && (mode === 'S' || mode === 'L' || mode === 'R'))
      toast(mode === 'S' ? `${which.join(' and ')} ${which.length > 1 ? 'have' : 'has'} (almost) no Side: it will be silent` : `${which.join(' and ')} ${which.length > 1 ? 'are' : 'is'} mono: Left and Right sound the same`);
  }
  if (PLAY.monitor) PLAY.monitor.set(mode, false);
  const key = mode === 'st' ? 'st' : (mode === 'M' || mode === 'L' ? 'a' : 'b');
  document.querySelectorAll('#plMon button').forEach((b) => b.classList.toggle('active', b.dataset.mon === key));
}

// filter network for the active bands, from `input`; returns { out, nodes }
// order: Stereo bands → (M/S encode → Mid / Side bands → decode) → Left / Right bands
function eqChain(ac, input, rate) {
  const nodes = [];
  const keep = (x) => { nodes.push(x); return x; };
  const gain = (v, mono) => { const g = keep(ac.createGain()); g.gain.value = v; if (mono) { g.channelCount = 1; g.channelCountMode = 'explicit'; } return g; };
  const run = (node, list) => {
    for (const fl of list) for (const c of filterSections(fl, rate)) {
      const f = keep(c.b2 === 0 && c.a2 === 0 ? ac.createIIRFilter([c.b0, c.b1], [1, c.a1]) : ac.createIIRFilter([c.b0, c.b1, c.b2], [1, c.a1, c.a2]));
      node.connect(f); node = f;
    }
    return node;
  };
  const by = (p) => activeFilters().filter((f) => placeOf(f) === p);
  let node = run(input, by('ST'));
  const M = by('M'), Sd = by('S'), Lf = by('L'), Rf = by('R');
  if (!M.length && !Sd.length && !Lf.length && !Rf.length) return { out: node, nodes };
  // force two channels (a mono file becomes L = R)
  const up = gain(1); up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers';
  node.connect(up); node = up;
  if (M.length || Sd.length) {
    const split = keep(ac.createChannelSplitter(2)); node.connect(split);
    const mid = gain(1, true), side = gain(1, true);
    const lM = gain(0.5, true), rM = gain(0.5, true), lS = gain(0.5, true), rS = gain(-0.5, true);
    split.connect(lM, 0); split.connect(rM, 1); lM.connect(mid); rM.connect(mid);
    split.connect(lS, 0); split.connect(rS, 1); lS.connect(side); rS.connect(side);
    const midOut = run(mid, M), sideOut = run(side, Sd);
    const sumL = gain(1, true), sumR = gain(1, true), negS = gain(-1, true);
    midOut.connect(sumL); sideOut.connect(sumL);
    midOut.connect(sumR); sideOut.connect(negS); negS.connect(sumR);
    const merge = keep(ac.createChannelMerger(2)); sumL.connect(merge, 0, 0); sumR.connect(merge, 0, 1);
    node = merge;
  }
  if (Lf.length || Rf.length) {
    const split = keep(ac.createChannelSplitter(2)); node.connect(split);
    const l = gain(1, true), r = gain(1, true);
    split.connect(l, 0); split.connect(r, 1);
    const lOut = run(l, Lf), rOut = run(r, Rf);
    const merge = keep(ac.createChannelMerger(2)); lOut.connect(merge, 0, 0); rOut.connect(merge, 0, 1);
    node = merge;
  }
  return { out: node, nodes };
}

// loudness compensation (linear gains) so A, A+EQ and B are compared at equal energy
const binFreqs = (() => { const f = []; for (let k = 1; k <= NFFT / 2; k++) { const hz = k * AFS / NFFT; if (hz > 20000) break; if (hz >= 20) f.push(hz); } return Float64Array.from(f); })();
function plComp() {
  if (!$('#plMatch').checked) return { eq: Math.pow(10, outputGainDb() / 20), b: 1 };   // what the export / WAV will sound like
  const sp = AUD.spec;
  if (!sp) return { eq: Math.pow(10, autoGainDb() / 20), b: 1 };   // only A loaded: at least avoid boosts sounding louder
  const pa = sp.kind === 'match' ? sp.pa : sp.sxx, pb = sp.kind === 'match' ? sp.pb : sp.syy;
  const h = modelOf(activeFilters(), AFS, binFreqs);
  let ea = 0, eeq = 0, eb = 0;
  binFreqs.forEach((hz, i) => {
    const k = Math.round(hz * NFFT / AFS);
    ea += pa[k]; eb += pb[k]; eeq += pa[k] * Math.pow(10, h[i] / 10);
  });
  return { eq: Math.sqrt(ea / (eeq || 1)), b: Math.sqrt(ea / (eb || 1)) };
}

function plLevels(instant) {
  const n = PLAY.n; if (!n) return;
  const comp = plComp(), now = PLAY.ctx.currentTime, tc = instant ? 0.001 : 0.012;
  const set = (g, v) => { g.gain.cancelScheduledValues(now); g.gain.setTargetAtTime(v, now, tc); };
  set(n.gA, PLAY.src === 'a' ? 1 : 0);
  set(n.gW, PLAY.src === 'eq' ? comp.eq : 0);
  if (n.gB) set(n.gB, PLAY.src === 'b' ? comp.b : 0);
}

const plDur = () => (AUD.slots.a ? AUD.slots.a.buffer.duration : 0);
function plPos() {
  if (!PLAY.playing) return PLAY.offset;
  let p = PLAY.offset + (PLAY.ctx.currentTime - PLAY.t0);
  const d = plDur();
  if ($('#plLoop').checked && d) p %= d;
  return Math.min(p, d);
}

function plStart() {
  const A = AUD.slots.a; if (!A) return;
  const ac = plCtx(); if (ac.state === 'suspended') ac.resume();
  if (PLAY.offset >= A.buffer.duration - 0.05) PLAY.offset = 0;
  const srcA = ac.createBufferSource(); srcA.buffer = A.buffer; srcA.loop = $('#plLoop').checked;
  const gA = ac.createGain(), gW = ac.createGain();
  gA.gain.value = 0; gW.gain.value = 0;
  srcA.connect(gA); gA.connect(PLAY.master);
  const chain = eqChain(ac, srcA, ac.sampleRate); chain.out.connect(gW); gW.connect(PLAY.master);
  let srcB = null, gB = null;
  if (AUD.slots.b) {
    srcB = ac.createBufferSource(); srcB.buffer = AUD.slots.b.buffer; srcB.loop = true;
    gB = ac.createGain(); gB.gain.value = 0; srcB.connect(gB); gB.connect(PLAY.master);
  }
  PLAY.n = { srcA, srcB, gA, gW, gB, chain };
  const t = ac.currentTime + 0.03;
  srcA.start(t, PLAY.offset);
  if (srcB) srcB.start(t, PLAY.offset % AUD.slots.b.buffer.duration);
  PLAY.t0 = t; PLAY.playing = true;
  plLevels(true);
  srcA.onended = () => { if (PLAY.n && PLAY.n.srcA === srcA && PLAY.playing) { PLAY.offset = 0; plStop(); plUi(); } };
  plTick();
}

function plStop() {
  const n = PLAY.n;
  if (PLAY.playing) PLAY.offset = plPos();
  PLAY.playing = false; cancelAnimationFrame(PLAY.raf);
  if (!n) return;
  PLAY.n = null;
  const now = PLAY.ctx.currentTime;
  [n.gA, n.gW, n.gB].forEach((g) => g && g.gain.setTargetAtTime(0, now, 0.008));
  setTimeout(() => {
    for (const s of [n.srcA, n.srcB]) if (s) { s.onended = null; try { s.stop(); } catch (e) { /* already stopped */ } s.disconnect(); }
    [n.gA, n.gW, n.gB, ...n.chain.nodes].forEach((x) => x && x.disconnect());
  }, 60);
}

// rebuild the EQ path while playing (crossfade old → new), throttled
function plEqChanged() {
  if (!PLAY.playing || !PLAY.n) return;
  clearTimeout(PLAY.eqTimer);
  PLAY.eqTimer = setTimeout(() => {
    const n = PLAY.n; if (!n) return;
    const ac = PLAY.ctx, old = { gW: n.gW, nodes: n.chain.nodes };
    const gW = ac.createGain(); gW.gain.value = 0;
    const chain = eqChain(ac, n.srcA, ac.sampleRate); chain.out.connect(gW); gW.connect(PLAY.master);
    n.gW = gW; n.chain = chain;
    const now = ac.currentTime;
    old.gW.gain.cancelScheduledValues(now); old.gW.gain.setTargetAtTime(0, now, 0.01);
    plLevels(false);
    setTimeout(() => { old.gW.disconnect(); old.nodes.forEach((x) => x.disconnect()); }, 120);
  }, 30);
}

function plSetSource(s) {
  if (s === 'b' && !AUD.slots.b) return;
  PLAY.src = s; plLevels(false); plUi();
}

function plTick() {
  cancelAnimationFrame(PLAY.raf);
  const step = () => {
    const d = plDur(), p = plPos();
    if (document.activeElement !== $('#plSeek')) $('#plSeek').value = d ? Math.round(p / d * 1000) : 0;
    $('#plTime').textContent = `${fmtTime(p)} / ${fmtTime(d)}`;
    if (PLAY.playing) PLAY.raf = requestAnimationFrame(step);
  };
  step();
}

function plUi() {
  const hasA = !!AUD.slots.a, hasB = !!AUD.slots.b, pair = AUD.sub === 'pair';
  $('#plPlay').disabled = !hasA; $('#plSeek').disabled = !hasA; $('#plRender').disabled = !hasA;
  $('#plPlay').classList.toggle('playing', PLAY.playing);
  $('#plPlay').setAttribute('aria-label', PLAY.playing ? 'Pause' : 'Play');
  const labels = pair ? ['Before', 'With EQ', 'After'] : ['Original', 'With EQ', 'Reference'];
  $$('#plSrc button').forEach((b, i) => {
    b.textContent = labels[i];
    b.classList.toggle('active', b.dataset.src === PLAY.src);
    b.disabled = b.dataset.src === 'b' ? !hasB : !hasA;
  });
  if (!hasB && PLAY.src === 'b') PLAY.src = 'eq';
  // Listen: Stereo / Mid / Side (or Left / Right), only when matching on two curves
  const basis = AUD.basis, multi = basis === 'MS' || basis === 'LR';
  $('#plMonRow').hidden = !multi;
  const names = basis === 'LR' ? ['Left', 'Right'] : ['Mid', 'Side'];
  $('#plMon [data-mon=a]').textContent = names[0]; $('#plMon [data-mon=b]').textContent = names[1];
  const valid = multi ? ['st', ...(basis === 'LR' ? ['L', 'R'] : ['M', 'S'])] : ['st'];
  if (!valid.includes(PLAY.mon || 'st')) plSetMonitor('st');
  plTick();
}

$('#plPlay').addEventListener('click', () => { if (PLAY.playing) plStop(); else plStart(); plUi(); });
$('#plSrc').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) plSetSource(b.dataset.src); });
$('#plSeek').addEventListener('input', (e) => {
  const d = plDur(); if (!d) return;
  const was = PLAY.playing;
  if (was) plStop();
  PLAY.offset = +e.target.value / 1000 * d;
  if (was) plStart();
  plTick();
});
$('#plLoop').addEventListener('change', (e) => { if (PLAY.n) PLAY.n.srcA.loop = e.target.checked; });
$('#plMatch').addEventListener('change', () => plLevels(false));
$('#plMon').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const lr = AUD.basis === 'LR';
  plSetMonitor(b.dataset.mon === 'st' ? 'st' : b.dataset.mon === 'a' ? (lr ? 'L' : 'M') : (lr ? 'R' : 'S'));
});
window.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.matches('input:not([type=range]):not([type=checkbox]), select, textarea')) return;
  if (!AUD.slots.a || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ' && S.mode === 'audio') { e.preventDefault(); $('#plPlay').click(); }
  else if (S.mode === 'audio' && (e.key === '1' || e.key === '2' || e.key === '3')) plSetSource(['a', 'eq', 'b'][+e.key - 1]);
});

/* processed WAV: track A through the current EQ and the Output gain, 24-bit, original channel count */
function encodeWav24(buf) {
  const ch = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate, bps = 3;
  const out = new ArrayBuffer(44 + len * ch * bps), dv = new DataView(out);
  const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); dv.setUint32(4, 36 + len * ch * bps, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true); dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * ch * bps, true); dv.setUint16(32, ch * bps, true); dv.setUint16(34, 24, true);
  str(36, 'data'); dv.setUint32(40, len * ch * bps, true);
  const data = []; for (let c = 0; c < ch; c++) data.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) {
    const v = Math.round(clamp(data[c][i], -1, 1 - 1 / 8388608) * 8388608);
    dv.setUint8(o, v & 255); dv.setUint8(o + 1, (v >> 8) & 255); dv.setUint8(o + 2, (v >> 16) & 255); o += 3;
  }
  return out;
}

async function renderProcessed() {
  const A = AUD.slots.a; if (!A) return;
  const btn = $('#plRender'), label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Rendering…';
  try {
    const b = A.buffer, len = Math.min(b.length, MAX_SECONDS * b.sampleRate);
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const oc = new Ctx(usedChannels().length ? Math.max(2, b.numberOfChannels) : b.numberOfChannels, len, b.sampleRate);
    const s = oc.createBufferSource(); s.buffer = b;
    const chain = eqChain(oc, s, b.sampleRate);
    const g = oc.createGain();
    const pre = outputGainDb();
    g.gain.value = Math.pow(10, pre / 20);
    chain.out.connect(g); g.connect(oc.destination);
    s.start();
    const out = await oc.startRendering();
    let peak = 0;
    for (let c = 0; c < out.numberOfChannels; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; } }
    const blob = new Blob([encodeWav24(out)], { type: 'audio/wav' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = A.name.replace(/\.[^.]+$/, '') + ' (EQ).wav'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    const pk = 20 * Math.log10(peak || 1e-9);
    setAudioInfo(`Rendered ${fmtTime(len / b.sampleRate)} at ${b.sampleRate} Hz, 24-bit, ${b.numberOfChannels === 1 ? 'mono' : 'stereo'} · output ${fmtDb(pre)} · peak ${pk.toFixed(1)} dBFS` + (peak > 1 ? ' (clipped: set Output to Preamp)' : ''));
    if (peak > 1) toast('The processed file clips: set Output to Preamp (no clipping) and render again');
    return { peak, length: len, rate: b.sampleRate, channels: b.numberOfChannels, bytes: blob.size };
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}
$('#plRender').addEventListener('click', renderProcessed);

/* ---------------------------------- Modes -------------------------------- */

const HINTS = {
  classic: window.matchMedia && matchMedia('(pointer: coarse)').matches
    ? 'Double-tap to add a band · drag to move · edit Q in the table'
    : 'Double-click to add a band · drag to move · scroll to change Q · Delete to remove',
  draw: 'Drag to draw a target curve; the filters are fitted when you release',
  image: 'Upload an EQ image, align the box with the plot, set the axis values and extract',
  audio: 'Load your track + a reference, or a before/after pair of the same audio',
};

function setMode(m) {
  S.mode = m;
  $$('#modes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  $$('[data-show]').forEach((el) => { el.hidden = !el.dataset.show.split(' ').includes(m); });
  $('#hint').textContent = HINTS[m];
  if (m === 'image') requestAnimationFrame(layoutImage);
  draw();
}
$('#modes').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });

/* ----------------------------- Misc controls ----------------------------- */

$('#range').addEventListener('change', (e) => { S.range = +e.target.value; draw(); });
$('#outGain').addEventListener('change', (e) => setOutGain(e.target.value, e.target.value === 'manual' ? +$('#outGainSlider').value : undefined));
$('#outGainSlider').addEventListener('input', (e) => { OUT.dragging = true; $('#outGain').value = 'manual'; OUT.mode = 'manual'; OUT.manual = +e.target.value; $('#outGainVal').textContent = fmtDb(OUT.manual); });
$('#outGainSlider').addEventListener('change', (e) => { OUT.dragging = false; setOutGain('manual', +e.target.value); });
$('#outGainVal').addEventListener('dblclick', () => setOutGain(OUT.defaultMode || 'preamp'));
try {   // remembered choice (applied without redrawing: the graph is not set up yet)
  const o = JSON.parse(localStorage.getItem('peq-out') || 'null');
  if (o && ['auto', 'preamp', 'unity', 'manual'].includes(o.mode)) { OUT.mode = o.mode; OUT.manual = clamp(+o.manual || 0, -24, 24); $('#outGain').value = OUT.mode; }
} catch (e) { /* storage unavailable */ }
$('#fs').addEventListener('change', (e) => { S.fs = +e.target.value; draw(); renderOutput(); });
$('#showTarget').addEventListener('change', (e) => { S.showTarget = e.target.checked; draw(); });
$('#showBands').addEventListener('change', (e) => { S.showBands = e.target.checked; draw(); });
$('#flattenBtn').addEventListener('click', () => { S.filters.forEach((f) => { f.g = 0; }); refreshAll(); });
$('#clearBtn').addEventListener('click', () => { S.filters = []; S.selected = -1; refreshAll(); });
$('#smoothBtn').addEventListener('click', () => {
  if (S.targetSet) { for (const ch of Object.keys(S.targetSet.curves)) S.targetSet.curves[ch] = smoothArr(S.targetSet.curves[ch], 4); }
  else if (S.target) S.target = smoothArr(S.target, 4); else return;
  if ($('#autoFit').checked) runFit(); else refreshAll();
});
$('#resetTargetBtn').addEventListener('click', () => { S.target = null; S.targetSet = null; refreshAll(); });

let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1800);
}

function refreshAll() { renderTable(); draw(); renderOutput(); if (S.mode === 'image') drawImage(); }

new ResizeObserver(resizeGraph).observe(cv);
new ResizeObserver(() => { if (S.mode === 'image') layoutImage(); }).observe($('#imgStage'));

S.filters = defaultFilters();
resizeGraph();
updateSwatch();
setMode('classic');
refreshAll();

// expose for debugging / tests
window.EQ = { OUT, setOutGain, outputGainDb, autoGainDb, proqGroups, buildMonitor, plSetMonitor, audioTargets, runFitMulti, filterSections, filterResp, slopeOf, placeOf, usedChannels, eqText, bqText, eqChain, PLAY, plStart, plStop, plSetSource, plComp, renderProcessed, AUD, loadAudio, analyseAudio, audioTarget, S, IMG, proq4Text, parseProQ4, buildProQ3, parseProQ3, proq3Text, fitFilters, coeffs, modelOf, setImage, extractCurve, runFit, setMode, GRID };

// redraw canvases once the web font has loaded
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { draw(); if (S.mode === 'image') drawImage(); });

/* ---------- collapsible side panels ---------- */
// Desktop: the side column collapses so the graph gets the full width (remembered).
// Narrow screens (≤ 1100 px): two views side by side; the toggle slides the main view out to the left
// and the panels in from the right, and back.
(function () {
  const btn = $('#panelToggle'), layout = $('.layout'), label = btn.querySelector('.pt-label');
  const mq = window.matchMedia('(max-width: 1100px)');
  let collapsed = false, panelsOpen = false;   // desktop state / narrow-screen state
  try { collapsed = localStorage.getItem('peq-panels-collapsed') === '1'; } catch (e) { /* storage unavailable */ }
  const keepCrisp = () => {
    const t0 = performance.now();
    const tick = () => { resizeGraph(); if (S.mode === 'image') layoutImage(); if (performance.now() - t0 < 650) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  const render = () => {
    const narrow = mq.matches;
    layout.classList.toggle('collapsed', !narrow && collapsed);
    layout.classList.toggle('m-panels', narrow && panelsOpen);
    const shown = narrow ? panelsOpen : !collapsed;
    btn.setAttribute('aria-expanded', String(shown));
    btn.classList.toggle('narrow', narrow);
    const text = narrow ? (panelsOpen ? 'Back to graph' : 'Show filters & export') : (collapsed ? 'Show filters & export' : 'Hide filters & export');
    btn.title = text + (narrow ? '' : ' (\\)');
    btn.setAttribute('aria-label', text);   // the label text is hidden on phones
    keepCrisp();
  };
  const toggle = () => {
    if (mq.matches) { panelsOpen = !panelsOpen; window.scrollTo({ top: 0, behavior: 'smooth' }); }
    else { collapsed = !collapsed; try { localStorage.setItem('peq-panels-collapsed', collapsed ? '1' : '0'); } catch (e) { /* storage unavailable */ } }
    render();
  };
  render();
  btn.addEventListener('click', toggle);
  (mq.addEventListener ? mq.addEventListener.bind(mq, 'change') : mq.addListener.bind(mq))(render);
  let wasNarrow = mq.matches;   // some browsers skip the media-query event when resizing across the breakpoint
  window.addEventListener('resize', () => { if (mq.matches !== wasNarrow) { wasNarrow = mq.matches; render(); } });
  window.addEventListener('keydown', (e) => {
    if (e.key !== '\\' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target instanceof Element && e.target.matches('input, select, textarea')) return;
    toggle();
  });
})();

/* ---------- light / dark theme ---------- */
(function () {
  const btn = $('#themeToggle');
  const sync = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    btn.setAttribute('aria-checked', String(dark));
    btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  };
  const set = (theme, save) => {
    document.documentElement.dataset.theme = theme;
    if (save) { try { localStorage.setItem('peq-theme', theme); } catch (e) { /* storage unavailable */ } }
    sync(); draw(); if (S.mode === 'image') drawImage();
  };
  btn.addEventListener('click', () => set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));
  sync();
})();
