/* Plugin bridge: runs after app.js inside the VST3 / AU window.
   - restores the interface saved with the DAW session (state.json, served by the plugin)
   - sends the bands to the audio engine whenever they change, and the interface state for saving
   - routes downloads (save dialog) and Copy (clipboard) through the plugin, since the WebView has neither */
(function () {
  const backend = window.__JUCE__ && window.__JUCE__.backend;
  if (!backend) return;   // opened in a normal browser: nothing to do
  const $q = (sel) => document.querySelector(sel);
  const $id = (id) => document.getElementById(id);
  let uiDue = 0;
  const emit = (id, payload) => { try { backend.emitEvent(id, payload); } catch (e) { /* page closing */ } };

  document.documentElement.classList.add('in-plugin');
  const css = document.createElement('style');
  css.textContent = `
    .in-plugin #player { display: none !important; }   /* the DAW plays the audio */
    .in-plugin .slot input[type=file] { display: none !important; }
    .in-plugin .slot { cursor: default; }
    .in-plugin .cap-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 18px 0 14px; }
    .in-plugin .cap-row .cap-status { font-size: 13px; color: var(--muted, #888); min-width: 0; }
    .in-plugin .cap-row .cap-status.warn { color: #ff9f43; }
    .in-plugin .listen { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: -4px 0 14px; }
    .in-plugin .listen .muted { font-size: 13px; }
    .in-plugin .slot { grid-template-columns: auto minmax(0, 1fr); align-content: start; }   /* titles and sub labels line up in A and B */
    .in-plugin .slot select { grid-column: 2; grid-row: 3; justify-self: stretch; width: 100%; min-width: 0; max-width: 100%; margin-top: 8px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .in-plugin #capBtn.rec { background: #ff4d5e; border-color: #ff4d5e; color: #fff; }
  `;
  document.head.appendChild(css);
  /* ---------- downloads → native save dialog ---------- */
  const toB64 = (buf) => {
    const bytes = new Uint8Array(buf); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && /^(blob|data):/.test(this.href)) {
      const name = this.download;
      fetch(this.href).then((r) => r.arrayBuffer()).then((buf) => emit('peqSave', { name, b64: toB64(buf) }));
      return;
    }
    return origClick.call(this);
  };

  /* ---------- clipboard ---------- */
  const writeText = async (t) => { emit('peqCopy', String(t)); };
  try {
    if (navigator.clipboard) navigator.clipboard.writeText = writeText;
    else Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  } catch (e) { Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true }); }

  /* ---------- Audio mode in the plugin: A = this track, B = another track (instance) or the sidechain ---------- */
  const on = (id, fn) => { try { backend.addEventListener(id, fn); } catch (e) { /* old JUCE */ } };
  const slotA = $q('#slotA'), slotB = $q('#slotB'), player = $q('#player');
  const refSel = document.createElement('select');
  refSel.id = 'refSel';
  refSel.innerHTML = '<option value="">Looking for tracks…</option>';
  let refs = [], wantedRef = '';
  slotB.appendChild(refSel);
  ['click', 'mousedown'].forEach((ev) => refSel.addEventListener(ev, (e) => e.stopPropagation()));
  refSel.addEventListener('focus', () => emit('peqRefsGet', ''));
  refSel.addEventListener('change', () => { const r = refs.find((x) => String(x.id) === refSel.value); wantedRef = r ? r.name : ''; uiDue = performance.now(); });
  for (const sl of [slotA, slotB]) sl.addEventListener('click', (e) => { if (e.target !== refSel) e.preventDefault(); });

  const capRow = document.createElement('div');
  capRow.className = 'cap-row';
  capRow.innerHTML = '<button class="primary" id="capBtn" type="button">● Capture</button><span class="cap-status" id="capStatus"></span>';
  player.after(capRow);
  const capBtn = $q('#capBtn'), capStatus = $q('#capStatus');
  const IDLE = 'Press Capture, play the song in your DAW (30 s or more is best), then press Stop.';
  capStatus.textContent = IDLE;
  let recording = false, recStart = 0;

  on('peqRefs', (d) => {
    refs = (d && d.list) || [];
    const keep = refSel.value;
    const tracks = refs.filter((r) => r.id !== -1), sc = refs.find((r) => r.id === -1);
    let html = tracks.length ? '' : '<option value="">No other track has this plugin</option>';
    html += tracks.map((r) => `<option value="${r.id}">${r.name.replace(/</g, '&lt;')}</option>`).join('');
    if (sc) html += `<option value="-1">Sidechain input${sc.enabled ? '' : ' (not routed)'}</option>`;
    refSel.innerHTML = html;
    const byName = wantedRef && refs.find((r) => r.name === wantedRef);
    if (byName) refSel.value = String(byName.id);
    else if (keep && refs.some((r) => String(r.id) === keep)) refSel.value = keep;
    else if (tracks.length) refSel.value = String(tracks[0].id);
    else if (sc && sc.enabled) refSel.value = '-1';
  });
  setInterval(() => { if (S.mode === 'audio' && !recording && document.activeElement !== refSel) emit('peqRefsGet', ''); }, 3000);
  emit('peqRefsGet', '');

  const t = (s) => fmtTime(s || 0);
  capBtn.addEventListener('click', () => {
    if (recording) { emit('peqCapStop', ''); capStatus.textContent = 'Stopping…'; return; }
    if (refSel.value === '') { toast('Pick a reference first'); capStatus.textContent = 'Add Parametric EQ Designer to the reference track (or route it to the sidechain input) and pick it as B.'; return; }
    emit('peqCapStart', { ref: +refSel.value });
  });
  on('peqCapError', (msg) => { toast(String(msg)); emit('peqRefsGet', ''); });
  on('peqCapStatus', (st) => {
    if (!recording) { recording = true; recStart = performance.now(); capBtn.textContent = '■ Stop & match'; capBtn.classList.add('rec'); refSel.disabled = true; }
    const quietA = st.a > 3 && st.aSignal < 0.2, quietB = st.b > 3 && st.bSignal < 0.2;
    capStatus.classList.toggle('warn', quietA || quietB);
    capStatus.textContent = `Recording · this track ${t(st.aSignal)} · reference ${t(st.bSignal)} (max ${t(st.max)})` +
      (quietA ? ' · no signal on this track: is the DAW playing?' : quietB ? ' · no signal from the reference: is its track playing? (muting is fine in most DAWs, but some stop processing muted tracks)' : '');
    if (!st.recording) emit('peqCapStop', '');   // full
  });
  const toSlot = async (L, R, fsIn, name) => {
    let ab;
    if (fsIn === AFS) { ab = new AudioBuffer({ length: L.length, numberOfChannels: 2, sampleRate: AFS }); ab.copyToChannel(L, 0); ab.copyToChannel(R, 1); }
    else {
      const ctx = new OfflineAudioContext(2, Math.max(1, Math.round(L.length * AFS / fsIn)), AFS);
      const b = ctx.createBuffer(2, L.length, fsIn); b.copyToChannel(L, 0); b.copyToChannel(R, 1);
      const src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); src.start();
      ab = await ctx.startRendering();
    }
    const l = ab.getChannelData(0), r = ab.getChannelData(1), mono = new Float32Array(ab.length);
    for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (l[i] + r[i]);
    return { name, pcm: mono, buffer: ab, seconds: ab.length / AFS, truncated: false };
  };
  on('peqCaptured', async (d) => {
    recording = false; capBtn.textContent = '● Capture'; capBtn.classList.remove('rec'); refSel.disabled = false; capStatus.classList.remove('warn');
    if (!d.aLen || !d.bLen) { capStatus.textContent = (d.aLen ? 'Nothing came from the reference.' : 'Nothing was recorded.') + ' ' + IDLE; return; }
    capStatus.textContent = 'Preparing the captured audio…';
    try {
      const buf = await (await fetch('capture.bin?t=' + Date.now())).arrayBuffer();
      const f = new Float32Array(buf), a = d.aLen, b = d.bLen;
      AUD.slots.a = await toSlot(f.subarray(0, a), f.subarray(a, 2 * a), d.fsA, d.nameA + ' (captured)');
      AUD.slots.b = await toSlot(f.subarray(2 * a, 2 * a + b), f.subarray(2 * a + b, 2 * a + 2 * b), d.fsB, d.nameB + ' (captured)');
      AUD.spec = null; AUD.specs = null; AUD.view = null;
      capStatus.textContent = `Captured ${t(a / d.fsA)}. Capture again to replace it.`;
      updateAudioUi();
      await analyseAudio();
    } catch (e) { capStatus.textContent = 'Could not read the capture: ' + e.message; }
  });

  // slot texts for the plugin (the web version talks about files)
  const baseUpdate = updateAudioUi;
  updateAudioUi = function () {
    baseUpdate.apply(this, arguments);
    const pair = AUD.sub === 'pair';
    $q('#slotATitle').textContent = pair ? 'Before: this track' : 'This track';
    $q('#slotBTitle').textContent = pair ? 'After' : 'Reference';
    if (!AUD.slots.a) $q('#slotAFile').textContent = 'The audio going into this plugin (or drop a file)';
    if (!AUD.slots.b) $q('#slotBFile').textContent = 'A track with this plugin on it, or the sidechain';
  };
  updateAudioUi();

  /* ---------- Listen (through the DAW): Original / With EQ and Stereo / Mid / Side / Left / Right ---------- */
  const listen = document.createElement('div');
  listen.className = 'listen';
  listen.innerHTML = '<span class="muted">Listen</span>' +
    '<div class="tabs" id="lsSrc"><button type="button" data-v="orig">Original</button><button type="button" data-v="eq" class="active">With EQ</button></div>' +
    '<div class="tabs" id="lsMon"><button type="button" data-v="st" class="active">Stereo</button><button type="button" data-v="M">Mid</button><button type="button" data-v="S">Side</button><button type="button" data-v="L">Left</button><button type="button" data-v="R">Right</button></div>';
  capRow.after(listen);
  const mon = { src: 'eq', ch: 'st' };
  const sendMon = () => {
    $q('#lsSrc').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === mon.src));
    $q('#lsMon').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === mon.ch));
    emit('peqMonitor', { original: mon.src === 'orig', mon: mon.ch });
  };
  $q('#lsSrc').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { mon.src = b.dataset.v; sendMon(); } });
  $q('#lsMon').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { mon.ch = b.dataset.v; sendMon(); } });
  // listening aids only while in Audio mode: back to normal when leaving it
  const baseSetMode = setMode;
  setMode = function (m) {
    baseSetMode.apply(this, arguments);
    if (m !== 'audio' && (mon.src !== 'eq' || mon.ch !== 'st')) { mon.src = 'eq'; mon.ch = 'st'; sendMon(); }
  };
  sendMon();

  /* ---------- plugin output level: the tool's Output control (header); the plugin defaults to Auto gain ---------- */
  OUT.defaultMode = 'auto';
  const outEl = $id('outGain');
  if (outEl) outEl.closest('.out-gain').title = 'Plugin output level: Auto gain keeps the loudness, Preamp avoids clipping, Unity applies none; drag for Manual';
  if ($id('outGainVal')) $id('outGainVal').title = 'Double-click: back to Auto gain';

  /* ---------- state ---------- */
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const arr = (a) => (a ? Array.from(a, r3) : null);

  function dspState() {
    return JSON.stringify({
      pre: r3(outputGainDb()),
      bands: S.filters.map((f) => ({ type: f.type, f: f.f, g: TYPES[f.type].gain ? f.g : 0, q: f.q, slope: slopeOf(f), place: placeOf(f), on: !!f.on })),
    });
  }
  function uiState() {
    const layout = document.querySelector('.layout');
    return JSON.stringify({
      v: 1,
      mode: S.mode, fs: S.fs, range: S.range, showTarget: S.showTarget, showBands: S.showBands,
      filters: S.filters,
      target: arr(S.target),
      targetSet: S.targetSet ? { basis: S.targetSet.basis, curves: Object.fromEntries(Object.entries(S.targetSet.curves).map(([k, v]) => [k, arr(v)])) } : null,
      count: $id('count') ? +$id('count').value : null,
      usePreamp: $id('usePreamp') ? $id('usePreamp').checked : true,
      autoFit: $id('autoFit') ? $id('autoFit').checked : true,
      theme: document.documentElement.dataset.theme,
      collapsed: layout ? layout.classList.contains('collapsed') : false,
      gain: OUT.mode, manualDb: OUT.manual,
      refName: wantedRef || (refs.find((r) => String(r.id) === refSel.value) || {}).name || '',
    });
  }

  function setInput(id, value, prop = 'value') {
    const el = $id(id); if (el && value !== undefined && value !== null) el[prop] = prop === 'value' ? String(value) : value;
  }
  function restore(st) {
    if (!st || st.v !== 1 || !Array.isArray(st.filters)) return;
    S.filters = st.filters.map((f) => Object.assign(mkFilter(f.slot || f.type || 'PK', f.f || 1000, f.g || 0, f.q), f));
    nextId = S.filters.reduce((m, f) => Math.max(m, (f.id | 0) + 1), nextId);
    S.fs = st.fs || S.fs; S.range = st.range || S.range;
    S.showTarget = st.showTarget !== false; S.showBands = st.showBands !== false;
    S.target = st.target ? Float64Array.from(st.target) : null;
    S.targetSet = st.targetSet ? { basis: st.targetSet.basis, curves: Object.fromEntries(Object.entries(st.targetSet.curves).map(([k, v]) => [k, Float64Array.from(v)])) } : null;
    S.selected = -1;
    setInput('fs', S.fs); setInput('range', S.range);
    setInput('showTarget', S.showTarget, 'checked'); setInput('showBands', S.showBands, 'checked');
    setInput('usePreamp', st.usePreamp !== false, 'checked'); setInput('autoFit', st.autoFit !== false, 'checked');
    if (st.count) { setInput('count', st.count); if ($id('countVal')) $id('countVal').textContent = st.count; }
    if (S.targetSet && typeof AUD !== 'undefined') { AUD.basis = S.targetSet.basis; if (typeof updateAudioUi === 'function') updateAudioUi(); }
    if (st.theme === 'light' || st.theme === 'dark') {
      document.documentElement.dataset.theme = st.theme;
      const t = $id('themeToggle'); if (t) t.setAttribute('aria-checked', String(st.theme === 'dark'));
    }
    const layout = document.querySelector('.layout'), btn = $id('panelToggle');
    if (layout && btn && !window.matchMedia('(max-width: 1100px)').matches && layout.classList.contains('collapsed') !== !!st.collapsed) btn.click();
    if (st.refName) wantedRef = st.refName;
    if (['auto', 'preamp', 'unity', 'manual'].includes(st.gain)) setOutGain(st.gain, typeof st.manualDb === 'number' ? st.manualDb : undefined);
    else setOutGain(st.usePreamp === false ? 'unity' : 'auto');   // sessions saved before the Output control
    setMode(st.mode || 'classic');
    refreshAll();
  }

  let lastDsp = '', lastUi = '';
  function sync() {
    const d = dspState();
    if (d !== lastDsp) { lastDsp = d; emit('peqDsp', d); uiDue = performance.now() + 400; }
    if (uiDue && performance.now() >= uiDue) {
      uiDue = 0;
      const u = uiState();
      if (u !== lastUi) { lastUi = u; emit('peqUi', u); }
    }
  }
  // interface-only changes (mode, theme, target, panels) are saved too
  ['click', 'change', 'input', 'pointerup', 'keyup'].forEach((ev) => window.addEventListener(ev, () => { uiDue = performance.now() + 400; }, true));
  window.addEventListener('pagehide', () => emit('peqUi', uiState()));

  fetch('state.json').then((r) => r.json()).catch(() => null).then((st) => {
    try { restore(st); } catch (e) { console.error('restore failed', e); }
    lastUi = st ? uiState() : '';
    if (!st) { S.filters = []; S.selected = -1; setOutGain('auto'); refreshAll(); uiDue = performance.now(); }   // a new instance starts flat, Auto gain
    setInterval(sync, 40);
    sync();
  });
})();
