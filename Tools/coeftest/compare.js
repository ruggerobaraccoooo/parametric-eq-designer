// node compare.js : JS filterSections (from the web tool) vs the C++ port (PeqCoefTest)
const fs = require('fs'), { execFileSync } = require('child_process'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../docs/app.js'), 'utf8');
const a = src.indexOf('const TYPES = {'), b = src.indexOf('// Channel placement per band');
const code = 'const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));\nconst GRID = null, GRID_D = null;\n' + src.slice(a, b) + '\nmodule.exports = { filterSections };';
const tmp = path.join(__dirname, '_dsp.js'); fs.writeFileSync(tmp, code);
const { filterSections } = require(tmp);
const types = ['PK', 'LS', 'HS', 'HP', 'LP', 'NO', 'BP'], even = [12, 24, 36, 48, 72, 96], all = [12, 18, 24, 30, 36, 48, 72, 96];
const bands = []; let i = 0;
for (const t of types) for (const s of (['PK', 'NO', 'BP'].includes(t) ? even : all)) for (const g of [7.5, -11.25]) {
  i++; bands.push({ type: t, f: 18 * Math.pow(1.13, i), g, q: 0.4 + (i % 7) * 0.5, slope: s });
}
bands.push({ type: 'PK', f: 19500, g: 6, q: 3, slope: 48 }, { type: 'HP', f: 12, g: 0, q: 0.707, slope: 96 }, { type: 'HS', f: 21000, g: -9, q: 1.2, slope: 30 }, { type: 'PK', f: 1000, g: 0, q: 1, slope: 96 });
fs.writeFileSync(path.join(__dirname, 'bands.json'), JSON.stringify(bands));
let worst = 0, worstMag = 0, n = 0;
for (const rate of [44100, 48000, 96000]) {
  const cpp = JSON.parse(execFileSync(process.argv[2], [path.join(__dirname, 'bands.json'), String(rate)]).toString());
  bands.forEach((bd, k) => {
    const js = filterSections(bd, rate);
    if (js.length !== cpp[k].length) { console.log('section count differs', bd, js.length, cpp[k].length); worst = Infinity; return; }
    js.forEach((c, j) => { [c.b0, c.b1, c.b2, c.a1, c.a2].forEach((v, m) => { worst = Math.max(worst, Math.abs(v - cpp[k][j][m])); n++; }); });
    // magnitude check on a log grid
    const mag = (secs, f) => { let db = 0; const w = 2 * Math.PI * f / rate; for (const s of secs) { const [b0, b1, b2, a1, a2] = Array.isArray(s) ? s : [s.b0, s.b1, s.b2, s.a1, s.a2];
      const nr = b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w), ni = -(b1 * Math.sin(w) + b2 * Math.sin(2 * w)), dr = 1 + a1 * Math.cos(w) + a2 * Math.cos(2 * w), di = -(a1 * Math.sin(w) + a2 * Math.sin(2 * w));
      db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di)); } return db; };
    for (let f = 20; f < rate / 2; f *= 1.05) { const d = Math.abs(mag(js, f) - mag(cpp[k], f)); if (isFinite(d)) worstMag = Math.max(worstMag, d); }
  });
}
console.log(`${bands.length} bands x 3 sample rates, ${n} coefficients: max |diff| ${worst.toExponential(2)}, max magnitude diff ${worstMag.toExponential(2)} dB`);
fs.unlinkSync(tmp);
