// node scripts/screenshots.mjs : README screenshots with headless Chrome (fresh temporary profile).
// Serves docs/ (browser version) and build/webtest/ (plugin interface with a fake backend; run scripts/make-webtest.sh first).
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'screenshots');
mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const servers = [
  spawn('python3', ['-m', 'http.server', '8111', '--directory', join(ROOT, 'docs')], { stdio: 'ignore' }),
  spawn('python3', ['-m', 'http.server', '8112', '--directory', join(ROOT, 'build/webtest')], { stdio: 'ignore' }),
];
const profile = mkdtempSync(join(tmpdir(), 'peq-shots-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--no-first-run',
  '--hide-scrollbars', '--force-color-profile=srgb', '--lang=en-US', '--accept-lang=en-US', 'about:blank'],
  { env: { ...process.env, LANG: 'en_US.UTF-8' }, stdio: 'ignore' });

async function cdpTarget() {
  for (let i = 0; i < 50; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9333/json')).json(); const p = l.find((t) => t.type === 'page'); if (p) return p.webSocketDebuggerUrl; } catch {}
    await sleep(200);
  }
  throw new Error('Chrome did not start');
}
const ws = new WebSocket(await cdpTarget());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setLocaleOverride', { locale: 'en-US' });   // number fields use dots, whatever the Mac's language

async function shot(name, { url, width, height, dpr = 2, mobile = false, theme = 'dark', setup = '', clipTo = null }) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
  await send('Page.navigate', { url: 'http://127.0.0.1:8111/blank.html' }).catch(() => {});
  await send('Page.navigate', { url });
  await sleep(1500);
  await evaluate(`localStorage.setItem('peq-theme', '${theme}'); document.documentElement.dataset.theme = '${theme}'; window.EQ && window.EQ.S && (draw(), 0);`);
  if (setup) await evaluate(setup);
  await evaluate(`await document.fonts.ready; window.scrollTo(0, 0); resizeGraph(); draw();`);
  await sleep(900);
  let clip;
  if (clipTo) {
    const b = await evaluate(`const e = document.querySelector('${clipTo}').getBoundingClientRect(); return { bottom: e.bottom + window.scrollY };`);
    clip = { x: 0, y: 0, width, height: Math.ceil(b.bottom + 120), scale: 1 };   // room for the floating mode bar
    await send('Emulation.setDeviceMetricsOverride', { width, height: clip.height, deviceScaleFactor: dpr, mobile });
    await evaluate(`resizeGraph(); draw();`); await sleep(600);
  }
  // headless Chrome formats number fields with the Mac's language (0,7): show the same values as plain text (0.7)
  await evaluate(`
    if (!window.__numCss) {   // copy every number-field rule to [data-num] so the text fields look the same
      window.__numCss = true;
      const add = [];
      const walk = (rules) => { for (const r of rules) {
        if (r.cssRules && !r.selectorText) { const inner = []; for (const c of r.cssRules) if (c.selectorText && /type=["']?number/.test(c.selectorText)) inner.push(c.cssText.replace(/input\\[type=["']?number["']?\\]/g, 'input[data-num]')); if (inner.length && r.conditionText) add.push('@media ' + r.conditionText + ' {' + inner.join('') + '}'); }
        else if (r.selectorText && /type=["']?number/.test(r.selectorText)) add.push(r.cssText.replace(/input\\[type=["']?number["']?\\]/g, 'input[data-num]'));
      } };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch (e) {} }
      const st = document.createElement('style'); st.textContent = add.join('\\n'); document.head.appendChild(st);
    }
    document.querySelectorAll('input[type=number]').forEach((i) => { const v = i.value; i.type = 'text'; i.dataset.num = ''; i.value = v; });`);
  const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
  writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  console.log('saved', name);
}

// synthetic stereo test audio as WAV files (A: noise; B: brighter Mid, wider and darker Side)
const AUDIO = `
  const wav = (fn, secs = 8, sr = 48000) => { const n = secs * sr, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 4, true);
    for (let i = 0; i < n; i++) { const [l, r] = fn(i); dv.setInt16(44 + i * 4, Math.max(-1, Math.min(1, l)) * 12000, true); dv.setInt16(46 + i * 4, Math.max(-1, Math.min(1, r)) * 12000, true); }
    return new File([buf], 'track.wav', { type: 'audio/wav' }); };
  let s1 = 11; const rnd = () => { s1 = (s1 * 16807) % 2147483647; return s1 / 2147483647 * 2 - 1; };
  const bq = (t, f, g, q) => { const c = EQ.coeffs(t, f, g, q, 48000); let z1 = 0, z2 = 0; return (x) => { const y = c.b0 * x + z1; z1 = c.b1 * x - c.a1 * y + z2; z2 = c.b2 * x - c.a2 * y; return y; }; };
  const m1 = bq('HS', 4000, 4, 0.7), m2 = bq('PK', 300, -3, 1.2), m3 = bq('LS', 80, 2.5, 0.7), s1f = bq('HS', 6000, -5, 0.7), s2 = bq('PK', 1500, 3, 0.9);
  const A = wav(() => { const m = rnd() * 0.35, s = rnd() * 0.12; return [m + s, m - s]; });
  s1 = 11;
  const B = wav(() => { const m = m3(m2(m1(rnd() * 0.35))), s = s2(s1f(rnd() * 0.12)); return [m + s, m - s]; });
`;

try {
  // 1. Classic (hero)
  await shot('classic.png', { url: 'http://127.0.0.1:8111/index.html', width: 1440, height: 900,
    setup: `EQ.S.selected = 2; refreshAll();` });

  // 2. Draw: a drawn target, fitted with 8 filters (light theme)
  await shot('draw.png', { url: 'http://127.0.0.1:8111/index.html', width: 1440, height: 900, theme: 'light', setup: `
    setMode('draw');
    const G = EQ.GRID, t = new Float64Array(G.length);
    for (let k = 0; k < G.length; k++) { const x = Math.log10(G[k]); t[k] = 4.5 / (1 + Math.exp((x - 1.9) * 9)) - 3.2 * Math.exp(-((x - 2.55) ** 2) / 0.03) + 2.6 * Math.exp(-((x - 3.45) ** 2) / 0.05) - 6 / (1 + Math.exp(-(x - 4.15) * 10)); }
    EQ.S.target = t; EQ.S.range = 12;
    document.getElementById('count').value = 8; document.getElementById('countVal').textContent = 8;
    while (EQ.S.filters.length < 8) EQ.S.filters.push(mkFilter('AUTO', 1000, 0, 1));
    EQ.S.filters.length = 8; EQ.S.filters.forEach((f) => { f.slot = 'AUTO'; });
    EQ.runFit();` });

  // 3. Audio: Mid/Side match
  await shot('audio-match.png', { url: 'http://127.0.0.1:8111/index.html', width: 1440, height: 900, clipTo: '.audio-controls', setup: `
    setMode('audio'); ${AUDIO}
    document.querySelector('#audioBasis button[data-basis="MS"]').click();
    document.getElementById('aLow').value = 60; document.getElementById('aHigh').value = 20000;
    await EQ.loadAudio('a', A); await EQ.loadAudio('b', B);
    while (EQ.AUD.busy) await new Promise((r) => setTimeout(r, 200));
    document.getElementById('slotAFile').textContent = 'Your mix.wav · 0:08 · stereo';
    document.getElementById('slotBFile').textContent = 'Reference.wav · 0:08 · stereo';` });

  // 4. Plugin interface: capture from another track, Listen controls, Auto gain (fake plugin backend)
  await shot('plugin.png', { url: 'http://127.0.0.1:8112/test.html', width: 1440, height: 900, clipTo: '.listen', setup: `
    ${AUDIO}
    const a = await A.arrayBuffer(), b = await B.arrayBuffer();
    const dec = async (buf) => { const c = new OfflineAudioContext(2, 1, 48000); return await c.decodeAudioData(buf); };
    const da = await dec(a), db = await dec(b), n = da.length;
    const bin = new Float32Array(4 * n); bin.set(da.getChannelData(0), 0); bin.set(da.getChannelData(1), n); bin.set(db.getChannelData(0), 2 * n); bin.set(db.getChannelData(1), 3 * n);
    __mock.captureBin = bin.buffer;
    setMode('audio');
    const cnt = document.getElementById('count'); cnt.value = 5; cnt.dispatchEvent(new Event('input'));
    __mock.fire('peqRefs', { list: [{ id: 3, name: 'Reference Mix' }, { id: 5, name: 'Drum Bus' }, { id: -1, name: 'Sidechain input', enabled: false }] });
    document.querySelector('#audioBasis button[data-basis="MS"]').click();
    __mock.fire('peqCaptured', { fsA: 48000, fsB: 48000, aLen: n, bLen: n, nameA: 'Lead Vocal Bus', nameB: 'Reference Mix' });
    await new Promise((r) => setTimeout(r, 500));
    while (EQ.AUD.busy) await new Promise((r) => setTimeout(r, 200));
    document.querySelector('#lsMon button[data-v="S"]').click();` });

  // 5. Phone
  await shot('phone.png', { url: 'http://127.0.0.1:8111/index.html', width: 390, height: 844, dpr: 3, mobile: true });
} finally {
  chrome.kill(); servers.forEach((s) => s.kill());
  await sleep(300); rmSync(profile, { recursive: true, force: true });
}
