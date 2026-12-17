'use strict';
/*
 * Licht – PWA für die Beleuchtung bei einem Schul-Theaterstück.
 * Skript-PDF mit Licht-Cues am Rand, eigene Felder, Show-Modus.
 * Alles bleibt auf dem Gerät (IndexedDB), keine Konten. Optionaler Abgleich
 * zwischen Geräten über Supabase (siehe SB_URL weiter unten).
 *
 * Copyright (c) 2026 Paul Andresen (https://github.com/2k6k4mfpzv-rgb)
 * Lizenz: MIT, siehe LICENSE. Dieser Hinweis muss in jeder Kopie erhalten bleiben.
 */

// ---------- kleine Helfer ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#ffd9a0');
const DEFAULT_LIGHT = { color: '#ffd9a0', level: 70 };

// Symbole (Linien-Icons, 24er Raster)
const ICONS = {
  x: 'M18 6 6 18M6 6l12 12',
  move: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 7.8a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 1 0 0-4.4',
  copy: 'M9 9h11v11H9zM5 15V5a1 1 0 0 1 1-1h10',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  plus: 'M12 5v14M5 12h14',
  chev: 'M9 6l6 6-6 6',
  back: 'M15 18l-6-6 6-6',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  share: 'M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7M16 7l-4-4-4 4M12 3v12',
  print: 'M7 9V3h10v6M7 18H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M7 14h10v7H7z',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5',
  doc: 'M5 4h14M5 9h14M5 14h9M5 19h6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  knob: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 12V6.5',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24"><path d="${ICONS[n]}"/></svg>`;

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2800);
}

// Eigener Bestätigungs-Dialog (window.confirm wird in manchen Browsern und installierten Apps unterdrückt)
function ask(text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dlg-wrap';
    wrap.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true"><p>${esc(text)}</p><div class="dlg-btns"><button data-r="0">Abbrechen</button><button class="${danger ? 'danger-solid' : 'primary'}" data-r="1">${esc(okLabel)}</button></div></div>`;
    const done = (v) => {
      document.removeEventListener('keydown', onKey, true);
      wrap.remove();
      resolve(v);
    };
    const onKey = (e) => {
      e.stopPropagation(); // Show-Tasten (Leertaste, Pfeile) wirken nicht, solange der Dialog offen ist
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      else if (e.key === 'Enter') { e.preventDefault(); done(true); }
    };
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]');
      if (b) done(b.dataset.r === '1');
      else if (e.target === wrap) done(false);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(wrap);
    setTimeout(() => wrap.querySelector('[data-r="1"]').focus(), 0);
  });
}

// ---------- Speicher (IndexedDB) ----------
const PAGE_ID = Math.random().toString(36).slice(2, 7); // dieses Fenster
const DB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('eurythmie-licht', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(req && req.result);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  };
  // Schreib-Protokoll für den Zustand: hilft, wenn mal etwas fehlt (letzte 30 Einträge)
  const logWrite = (v) => {
    try {
      const log = JSON.parse(localStorage.getItem('licht-writelog') || '[]');
      log.unshift({ t: Date.now(), page: PAGE_ID, cues: v && v.cues ? v.cues.length : null, pdf: v && v.pdfName, where: (new Error().stack || '').split('\n').slice(2, 6).map((s) => s.trim().replace(/^at /, '').replace(/https?:\/\/[^ )]*\//, '')).join(' < ') });
      localStorage.setItem('licht-writelog', JSON.stringify(log.slice(0, 30)));
    } catch (e) { /* egal */ }
  };
  return {
    get: (k) => run('readonly', (s) => s.get(k)),
    set: (k, v) => { if (k === 'state') logWrite(v); return run('readwrite', (s) => s.put(v, k)); },
    del: (k) => run('readwrite', (s) => s.delete(k)),
  };
})();

// ---------- Zustand ----------
function defaultState() {
  return {
    version: 1,
    pdfName: '',
    settings: {
      term: 'Cue',
      triggers: ['Text', 'Musik', 'Bewegung', 'Sonstiges'],
      fields: [
        { id: uid(), name: 'Überblendzeit (Sek.)', type: 'number' },
      ],
      areas: [{ id: uid(), name: 'Bühne' }],
      faders: [], // Namen für Regler, z. B. { id: 'M1', name: 'Grundlicht warm' }
      mCount: 36, // Anzahl M-Regler (gespeicherte Stimmungen)
      cCount: 48, // Anzahl C-Regler (Kanäle)
      invertPdf: false,
      fitPage: true, // ganze A4-Seite sichtbar
      red: false,
      dim: 0,
    },
    cues: [],
  };
}

function normalize(s) {
  const d = defaultState();
  if (!s || typeof s !== 'object') return d;
  const st = Object.assign({}, d.settings, s.settings || {});
  if (typeof st.fitPage !== 'boolean') st.fitPage = true;
  if (!(st.mCount >= 0)) st.mCount = 36;
  if (!(st.cCount >= 0)) st.cCount = 48;
  for (const k of ['triggers', 'fields', 'areas', 'faders']) if (!Array.isArray(st[k])) st[k] = d.settings[k];
  const cues = Array.isArray(s.cues) ? s.cues : [];
  return {
    version: 1,
    pdfName: String(s.pdfName || ''),
    settings: st,
    cues: cues.map((c) => ({
      id: c.id || uid(),
      page: Math.max(1, parseInt(c.page, 10) || 1),
      y: clamp(Number(c.y) || 0, 0, 1),
      x: c.x == null ? null : clamp(Number(c.x) || 0, 0, 1),
      number: String(c.number ?? ''),
      trigger: String(c.trigger || ''),
      cue: String(c.cue || ''),
      values: c.values && typeof c.values === 'object' ? c.values : {},
      faders: Array.isArray(c.faders) ? c.faders.map((r) => ({ id: r.id || uid(), f: normF(r.f), to: clamp(Math.round(Number(r.to) || 0), 0, 100) })) : [],
      light: c.light && typeof c.light === 'object' ? c.light : {},
      note: String(c.note || ''),
      u: Number(c.u) || 0, // zuletzt geändert (für den Abgleich zwischen Geräten)
    })),
    settingsU: Number(s.settingsU) || 0,
    deleted: s.deleted && typeof s.deleted === 'object' ? s.deleted : {}, // gelöschte Cues (id → Zeit), damit sie nicht zurückkommen
  };
}

let state = defaultState();
// Erst speichern, wenn die gespeicherten Daten sicher geladen sind.
// Sonst könnte ein leerer Anfangszustand beim Wegwechseln die echten Daten überschreiben.
let stateReady = false;
let saveTimer;
let dirty = false; // nur speichern, wenn sich wirklich etwas geändert hat
let lastSavedAt = 0; // Stand, den dieses Fenster zuletzt geladen oder geschrieben hat
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('licht') : null;
function save() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
}
// Speichern. Ist die App zweimal offen (zwei Tabs, Tab + App), wird nicht blind überschrieben:
// Hat ein anderes Fenster inzwischen gespeichert, werden beide Stände zusammengeführt.
async function flush(force, replace) {
  clearTimeout(saveTimer);
  if (!stateReady) return;
  const changed = stamp();
  if (changed) dirty = true;
  if (!dirty && !force) return;
  dirty = false;
  if (changed) scheduleSync();
  if (changed && Date.now() - histLast > 10 * 60 * 1000) snapshot('Zwischenstand');
  try {
    const stored = await DB.get('state');
    // immer mit dem gespeicherten Stand zusammenführen (außer beim bewussten Ersetzen)
    if (stored && !replace) {
      const merged = mergeStates(state, stored);
      merged.pdfName = state.pdfName || stored.pdfName;
      applyMerged(merged, true);
    }
  } catch (e) { console.error(e); }
  state.savedAt = Date.now();
  state.savedBy = PAGE_ID;
  lastSavedAt = state.savedAt;
  try {
    await DB.set('state', state);
    if (bc) bc.postMessage({ type: 'saved', page: PAGE_ID });
  } catch (e) { toast('Speichern hat nicht geklappt: ' + e.message); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
window.addEventListener('pagehide', () => flush());
// Ein anderes Fenster hat gespeichert → dessen Stand übernehmen (zusammenführen)
if (bc) bc.onmessage = async (e) => {
  const m = e.data || {};
  if (m.page === PAGE_ID || !stateReady) return;
  try {
    if (m.type === 'saved') {
      const stored = await DB.get('state');
      if (!stored || !(stored.savedAt > lastSavedAt)) return;
      stamp();
      const merged = mergeStates(state, stored);
      merged.pdfName = stored.pdfName || state.pdfName;
      lastSavedAt = stored.savedAt;
      applyMerged(merged, true);
    } else if (m.type === 'pdf') {
      const buf = await DB.get('pdf');
      if (buf) { localPdfHash = await sha256(buf); await openPdf(buf); }
    }
  } catch (err) { console.error(err); }
};

const T = () => (state.settings.term || '').trim() || 'Cue';
const Tn = (n) => `${n} ${T()}${n === 1 ? '' : 's'}`; // „1 Cue“, „3 Cues“
const getCue = (id) => state.cues.find((c) => c.id === id);
let appVersion = 0; // aus dem Cache-Namen, siehe showVersion
const sorted = () => state.cues.slice().sort((a, b) => a.page - b.page || a.y - b.y);

// Zerlegt "M12" in Vorsilbe "M" und Zahl 12 (auch "12", "LX 3.5")
function splitNum(s) {
  const m = String(s).trim().match(/^(.*?)(\d+(?:[.,]\d+)?)$/);
  return m ? { pre: m[1], n: parseFloat(m[2].replace(',', '.')) } : null;
}
function suggestNumber(page, y) {
  const s = sorted();
  const before = s.filter((c) => c.page < page || (c.page === page && c.y < y));
  const after = s.slice(before.length);
  const P = before.length ? splitNum(before[before.length - 1].number) : { pre: '', n: 0 };
  if (!P) return String(s.length + 1);
  const N = after.length ? splitNum(after[0].number) : null;
  const next = N && N.pre === P.pre ? N.n : Infinity;
  let n = Math.floor(P.n) + 1;
  if (!(n < next) && Number.isFinite(next) && next > P.n) n = Math.round(((P.n + next) / 2) * 10) / 10;
  if (n <= P.n) n = Math.round((P.n + 0.1) * 10) / 10;
  return P.pre + String(n);
}

// ---------- Regler am Pult (M = Speicher, C = Kanal) ----------
const normF = (s) => String(s || '').toUpperCase().replace(/\s+/g, '').slice(0, 6);
const SAAL = 'SAAL'; // Saallicht: eigener Drehregler am Pult
const faderName = (f) => state.settings.faders.find((x) => normF(x.id) === normF(f))?.name || (normF(f) === SAAL ? 'Saallicht' : '');
// Wo stand jeder Regler vor diesem Cue? Wie bei echten Pulten: Werte gelten weiter, bis sie geändert werden.
function trackFrom() {
  const level = {};
  const res = {};
  for (const c of sorted()) {
    const from = {};
    for (const r of c.faders) if (r.f) from[r.id] = level[r.f] ?? (r.f === SAAL ? 100 : 0); // Saallicht ist vor der Show an
    res[c.id] = from;
    for (const r of c.faders) if (r.f) level[r.f] = r.to;
  }
  return res;
}
const faderSummary = (c) => c.faders.filter((r) => r.f).map((r) => `${r.f === SAAL ? 'Saal' : r.f} ${r.to}`).join(' · ');
function suggestFader(c) {
  const s = sorted();
  const i = s.findIndex((x) => x.id === c.id);
  const own = c.faders.filter((r) => r.f !== SAAL);
  const ref = own[own.length - 1] || [...s.slice(0, i)].reverse().map((x) => x.faders.filter((r) => r.f !== SAAL)).find((l) => l.length)?.slice(-1)[0];
  if (!ref) return 'M1';
  const m = splitNum(ref.f);
  return m ? m.pre + (Math.floor(m.n) + 1) : 'M1';
}
// Eigene Regler-Auswahl: Raster mit allen M- und C-Reglern wie am Pult, dazu Eintippen
function openPicker(current, onPick) {
  const S = state.settings;
  const cur = normF(current);
  let tab = cur.startsWith('C') ? 'C' : 'M';
  const wrap = document.createElement('div');
  wrap.className = 'dlg-wrap';
  const count = (k) => clamp(parseInt(k === 'M' ? S.mCount : S.cCount, 10) || 0, 0, 200);
  const grid = () => {
    const n = count(tab);
    if (!n) return `<p class="help">Keine ${tab}-Regler eingestellt. Anzahl unter Einstellungen → Pult.</p>`;
    let h = '';
    for (let i = 1; i <= n; i++) {
      const id = tab + i;
      const nm = faderName(id);
      h += `<button class="pk${id === cur ? ' on' : ''}${nm ? ' named' : ''}" data-pick="${id}"><b>${id}</b>${nm ? `<span>${esc(nm)}</span>` : ''}</button>`;
    }
    return `<div class="pgrid">${h}</div>`;
  };
  const render = () => {
    wrap.innerHTML = `<div class="dlg picker" role="dialog" aria-modal="true">
      <div class="pk-head"><b>Regler wählen</b><button class="ghost icon" data-close title="Schließen">${icon('x')}</button></div>
      <div class="seg pk-seg">
        <button class="${tab === 'M' ? 'on' : ''}" data-tab="M">M · Speicher</button>
        <button class="${tab === 'C' ? 'on' : ''}" data-tab="C">C · Kanäle</button>
      </div>
      <div class="pk-body">${grid()}</div>
      <form class="pk-type"><input class="input" name="v" placeholder="Oder eintippen, z. B. M12" value="" autocapitalize="characters" autocomplete="off" spellcheck="false"><button class="primary" type="submit">Nehmen</button></form>
    </div>`;
  };
  const close = () => { document.removeEventListener('keydown', onKey, true); wrap.remove(); };
  const pick = (v) => { const f = normF(v); if (!f) return; close(); onPick(f); };
  const onKey = (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(); } };
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap || e.target.closest('[data-close]')) return close();
    const tb = e.target.closest('[data-tab]');
    if (tb) { tab = tb.dataset.tab; render(); return; }
    const pb = e.target.closest('[data-pick]');
    if (pb) pick(pb.dataset.pick);
  });
  wrap.addEventListener('submit', (e) => { e.preventDefault(); pick(e.target.v.value); });
  render();
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(wrap);
  // ausgewählten Regler sichtbar machen
  setTimeout(() => wrap.querySelector('.pk.on')?.scrollIntoView({ block: 'center' }), 0);
}

function brightest(c) {
  let best = null;
  for (const a of state.settings.areas) {
    const L = c.light[a.id];
    if (L && L.level > 0 && (!best || L.level > best.level)) best = L;
  }
  return best ? safeColor(best.color) : '#44444c';
}

// ---------- PDF ----------
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
let pdfDoc = null;
let pages = [];

const viewer = $('#viewer');
const io = new IntersectionObserver((entries) => {
  for (const en of entries) {
    const p = pages[Number(en.target.dataset.page) - 1];
    if (!p) continue;
    p.visible = en.isIntersecting;
    if (p.visible) renderPage(p);
    else releasePage(p);
  }
}, { root: viewer, rootMargin: '1200px 0px' });

async function openPdf(buf) {
  try {
    if (pdfDoc) { pdfDoc.destroy(); pdfDoc = null; }
    pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
  } catch (e) {
    console.error(e);
    toast('Das PDF ließ sich nicht öffnen.');
    showWelcome();
    return false;
  }
  document.body.classList.remove('nopdf', 'home');
  $('#welcome').classList.add('hidden');
  viewer.classList.remove('hidden');
  $('#docname').textContent = state.pdfName;
  await buildPages();
  return true;
}

async function buildPages() {
  io.disconnect();
  const wrap = $('#pages');
  wrap.innerHTML = '';
  pages = [];
  for (let n = 1; n <= pdfDoc.numPages; n++) {
    const pg = await pdfDoc.getPage(n);
    const vp = pg.getViewport({ scale: 1 });
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.page = n;
    el.innerHTML = `<div class="sheet" style="aspect-ratio:${vp.width} / ${vp.height}"><canvas></canvas><span class="pnum">${n}</span></div><div class="margin"></div><div class="lines"></div>`;
    wrap.appendChild(el);
    pages.push({ num: n, el, ratio: vp.width / vp.height, sheet: $('.sheet', el), canvas: $('canvas', el), margin: $('.margin', el), lines: $('.lines', el), width: null, busy: false, visible: false });
  }
  sizePages();
  pages.forEach((p) => io.observe(p.el));
  renderMarkers();
  updatePageNav();
}

// „Ganze Seite“: jede Seite so groß, dass sie komplett in den Bildschirm passt
const MARGIN_W = 136;
function sizePages() {
  const fit = state.settings.fitPage;
  const avail = viewer.clientWidth - 32;
  const h = viewer.clientHeight - 40;
  for (const p of pages) {
    const w = fit && h > 100 ? Math.min(avail, h * p.ratio + MARGIN_W) : Math.min(avail, 1000);
    p.el.style.width = Math.max(200, Math.floor(w)) + 'px';
  }
}

async function renderPage(p) {
  const w = p.sheet.clientWidth;
  if (!pdfDoc || p.busy || !w || p.width === w) return;
  p.busy = true;
  try {
    const pg = await pdfDoc.getPage(p.num);
    const base = pg.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = Math.min((w * dpr) / base.width, 1800 / base.width);
    const vp = pg.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width);
    c.height = Math.floor(vp.height);
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    releasePage(p);
    p.sheet.replaceChild(c, p.canvas);
    p.canvas = c;
    p.width = w;
  } catch (e) {
    console.error(e);
  } finally {
    p.busy = false;
  }
  if (p.visible && p.sheet.clientWidth !== p.width) renderPage(p);
}

// Seiten weit weg freigeben, sonst geht dem iPad bei langen Skripten der Speicher aus.
function releasePage(p) {
  if (p.busy) return;
  p.canvas.width = 0;
  p.canvas.height = 0;
  p.width = null;
}

let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(relayout, 200); });
function relayout() {
  const keep = show.on && show.script && pages.length ? pageNow() : 0;
  sizePages();
  if (keep) { show.settle = Date.now() + 400; scrollToPage(keep); }
  pages.forEach((p) => { if (p.visible) renderPage(p); });
  renderMarkers();
  updatePageNav();
}
const relayoutSoon = () => requestAnimationFrame(() => requestAnimationFrame(relayout));
window.addEventListener('orientationchange', () => setTimeout(relayout, 300));

function renderMarkers() {
  const s = sorted();
  const curId = show.on ? s[show.idx]?.id : null;
  const nextId = show.on ? s[show.idx + 1]?.id : null;
  const last = {};
  pages.forEach((p) => { p.margin.innerHTML = ''; p.lines.innerHTML = ''; });
  for (const c of s) {
    const p = pages[c.page - 1];
    if (!p) continue;
    const h = p.sheet.clientHeight;
    const top = Math.max(c.y * h - 15, (last[c.page] ?? -999) + 32);
    last[c.page] = top;
    const cls = (!show.on && c.id === selectedId ? ' sel' : '') + (c.id === curId ? ' cur' : '') + (c.id === nextId ? ' next' : '');
    p.margin.insertAdjacentHTML('beforeend',
      `<button class="marker${cls}" data-id="${c.id}" style="top:${top}px;--dot:${brightest(c)}"><span class="mk-num">${esc(c.number)}</span><span class="mk-txt">${esc(faderSummary(c) || c.cue || c.trigger)}</span></button>`);
    const left = c.x == null ? 0 : c.x * p.sheet.clientWidth;
    p.lines.insertAdjacentHTML('beforeend', `<div class="cueline${cls}${c.x == null ? '' : ' pinned'}" style="top:${c.y * 100}%;left:${left}px"></div>`);
  }
}

// ---------- Blättern (unabhängig von Cues) ----------
let curPage = 1;
let navLockUntil = 0; // während eines Sprungs gilt die Zielseite
function scrollToPage(n, smooth = false) {
  const p = pages[clamp(n, 1, pages.length) - 1];
  if (!p) return;
  curPage = p.num;
  navLockUntil = Date.now() + (smooth ? 900 : 150);
  viewer.scrollTo({ top: Math.max(0, p.el.offsetTop - 16), behavior: smooth ? 'smooth' : 'auto' });
  updatePageNav();
}
const pageNow = () => (Date.now() < navLockUntil ? curPage : currentPage());
function currentPage() {
  const y = viewer.scrollTop + viewer.clientHeight * 0.35;
  let n = 1;
  for (const p of pages) { if (p.el.offsetTop <= y) n = p.num; else break; }
  return n;
}
function updatePageNav() {
  const nav = $('#pagenav');
  if (!nav) return;
  if (Date.now() >= navLockUntil) curPage = pages.length ? currentPage() : 1;
  nav.classList.toggle('hidden', !pages.length);
  $('#pageLbl').textContent = `Seite ${curPage} / ${pages.length}`;
  $('#pagePrev').disabled = curPage <= 1;
  $('#pageNext').disabled = curPage >= pages.length;
  if (show.on) renderShowPage();
}
let navRaf = 0;
viewer.addEventListener('scroll', () => { if (!navRaf) navRaf = requestAnimationFrame(() => { navRaf = 0; updatePageNav(); }); }, { passive: true });
$('#pagePrev').addEventListener('click', (e) => { e.currentTarget.blur(); scrollToPage(pageNow() - 1); });
$('#pageNext').addEventListener('click', (e) => { e.currentTarget.blur(); scrollToPage(pageNow() + 1); });

function ensureVisible(c) {
  const p = pages[c.page - 1];
  if (!p) return;
  const y = p.el.offsetTop + c.y * p.sheet.clientHeight;
  if (y < viewer.scrollTop + 60 || y > viewer.scrollTop + viewer.clientHeight - 60) scrollToCue(c);
}
function scrollToCue(c, frac = 0.33) {
  const p = pages[c.page - 1];
  if (!p) return;
  if (state.settings.fitPage) { scrollToPage(c.page); return; } // ganze Seite zeigen, auf der der Cue steht
  const top = p.el.offsetTop + c.y * p.sheet.clientHeight - viewer.clientHeight * frac;
  curPage = p.num;
  navLockUntil = Date.now() + 900;
  viewer.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  updatePageNav();
}

// ---------- Cues setzen ----------
let placing = null; // {mode:'new'} oder {mode:'move', id}
let selectedId = null;

function startPlacing(mode, id) {
  placing = { mode, id };
  document.body.classList.add('placing');
  $('#btnPlace').classList.add('on');
  $('#hintText').textContent = mode === 'new'
    ? 'Tippe auf die Stelle im Skript'
    : `Neue Stelle für ${T()} ${getCue(id)?.number ?? ''} antippen`;
  $('#hint').classList.remove('hidden');
  if (window.innerWidth <= 1050) closePanel();
}
// Vorschau-Linie folgt beim Setzen dem Zeiger
let ghostEl = null;
viewer.addEventListener('pointermove', (e) => {
  if (!placing) return;
  const sheet = e.target.closest && e.target.closest('.sheet');
  if (!ghostEl) { ghostEl = document.createElement('div'); ghostEl.className = 'cueline ghost pinned'; }
  if (!sheet) { ghostEl.remove(); return; }
  const r = sheet.getBoundingClientRect();
  sheet.parentElement.querySelector('.lines').appendChild(ghostEl);
  ghostEl.style.top = clamp((e.clientY - r.top) / r.height, 0, 1) * 100 + '%';
  ghostEl.style.left = clamp(e.clientX - r.left, 0, r.width) + 'px';
});
function stopPlacing() {
  if (ghostEl) ghostEl.remove();
  placing = null;
  document.body.classList.remove('placing');
  $('#btnPlace').classList.remove('on');
  $('#hint').classList.add('hidden');
}

function createCue(page, y, x = null) {
  const s = sorted();
  const prev = s.filter((c) => c.page < page || (c.page === page && c.y <= y)).pop();
  const light = {};
  for (const a of state.settings.areas) light[a.id] = { ...(prev?.light?.[a.id] || DEFAULT_LIGHT) };
  const c = { id: uid(), page, y, x, number: suggestNumber(page, y), trigger: state.settings.triggers[0] || '', cue: '', values: {}, faders: [], light, note: '' };
  state.cues.push(c);
  save();
  stopPlacing();
  openEdit(c.id, true);
}

$('#pages').addEventListener('click', (e) => {
  const m = e.target.closest('.marker');
  if (m) {
    if (show.on) jumpTo(m.dataset.id);
    else openEdit(m.dataset.id);
    return;
  }
  const sheet = e.target.closest('.sheet');
  if (!sheet || !placing) return;
  const page = Number(sheet.parentElement.dataset.page);
  const r = sheet.getBoundingClientRect();
  const y = clamp((e.clientY - r.top) / r.height, 0, 1);
  const x = clamp((e.clientX - r.left) / r.width, 0, 1);
  if (placing.mode === 'new') return createCue(page, y, x);
  const c = getCue(placing.id);
  stopPlacing();
  if (c) { c.page = page; c.y = y; c.x = x; save(); openEdit(c.id); }
});

// ---------- Seitenleiste ----------
let panelMode = null;
const panel = $('#panel');

function openPanel(mode) {
  panelMode = mode;
  panel.classList.remove('hidden');
  renderPanel();
  $('#btnList').classList.toggle('on', mode === 'list');
  $('#btnSettings').classList.toggle('on', mode === 'settings');
  relayoutSoon();
}
function closePanel() {
  panelMode = null;
  selectedId = null;
  panel.classList.add('hidden');
  $('#btnList').classList.remove('on');
  $('#btnSettings').classList.remove('on');
  renderMarkers();
  relayoutSoon();
}
function openEdit(id, focus) {
  const c = getCue(id);
  if (!c) return;
  selectedId = id;
  openPanel('edit');
  renderMarkers();
  setTimeout(() => ensureVisible(c), 260);
  if (focus) setTimeout(() => $('#panel textarea[data-k="cue"]')?.focus({ preventScroll: true }), 50);
}

function renderPanel() {
  if (panelMode === 'edit') panel.innerHTML = editHTML();
  else if (panelMode === 'list') panel.innerHTML = listHTML();
  else if (panelMode === 'settings') panel.innerHTML = settingsHTML();
}

function stageHTML(c, cls = '') {
  const areas = state.settings.areas;
  if (!areas.length || !c) return '';
  return `<div class="stage ${cls}">${areas.map((a) => {
    const L = c.light[a.id] || { color: '#000000', level: 0 };
    return `<div class="area" style="--c:${safeColor(L.color)};--l:${clamp(L.level, 0, 100) / 100}"><span>${esc(a.name)}</span><b>${L.level ? L.level + ' %' : 'aus'}</b></div>`;
  }).join('')}</div>`;
}

function editHTML() {
  const c = getCue(selectedId);
  if (!c) return '';
  const S = state.settings;
  const trig = S.triggers.filter((t) => t.trim());
  if (c.trigger && !trig.includes(c.trigger)) trig.push(c.trigger);
  const missing = pages.length && c.page > pages.length;
  const tf = trackFrom()[c.id] || {};
  return `
    <div class="phead">
      <h2><input class="numinput" data-k="number" value="${esc(c.number)}" aria-label="Nummer" style="width:${Math.max(2, c.number.length + 0.6)}ch"><span class="pg${missing ? ' warn' : ''}">${esc(T())} · Seite ${c.page}${missing ? ' fehlt' : ''}</span></h2>
      <button class="ghost icon" data-act="move" title="Stelle im Skript ändern">${icon('move')}</button>
      <button class="ghost icon" data-act="dup" title="Duplizieren">${icon('copy')}</button>
      <button class="ghost icon danger" data-act="delete" title="Löschen">${icon('trash')}</button>
      <button class="ghost icon" data-act="close" title="Schließen">${icon('x')}</button>
    </div>
    <div class="pbody">
      <div class="eyebrow">Stichwort</div>
      ${trig.length ? `<div class="chips">${trig.map((t) => `<button class="chip${t === c.trigger ? ' on' : ''}" data-act="trigger" data-v="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      <div class="group"><div class="cell stack"><textarea data-k="cue" rows="2" placeholder="Wann genau? z. B. „Musik setzt ein“">${esc(c.cue)}</textarea></div></div>

      <div class="eyebrow">Regler am Pult</div>
      <div class="group" id="faderRows">
        ${c.faders.map((r) => faderRowHTML(r, tf[r.id] ?? 0)).join('')}
        <div class="addrows">
          <button class="addrow" data-act="addrow">${icon('plus')}Regler</button>
          ${c.faders.some((r) => r.f === SAAL) ? '' : `<button class="addrow" data-act="addsaal">${icon('knob')}Saallicht</button>`}
        </div>
      </div>
      <p class="help">Welcher Regler wohin, z. B. M2 auf 80. Saallicht ist der Drehregler (0 = aus, 50 = halb, 100 = an). Den Wert davor rechnet die App selbst aus.</p>

      ${S.fields.length ? `<div class="eyebrow">Mehr</div><div class="group">${S.fields.map((f) => f.type === 'long'
        ? `<label class="cell stack"><span class="k">${esc(f.name)}</span><textarea data-f="${f.id}" rows="2" placeholder="–">${esc(c.values[f.id])}</textarea></label>`
        : `<label class="cell"><span class="k">${esc(f.name)}</span><input data-f="${f.id}" ${f.type === 'number' ? 'inputmode="decimal"' : ''} placeholder="–" value="${esc(c.values[f.id])}"></label>`).join('')}</div>` : ''}

      <div class="eyebrow">Licht</div>
      ${stageHTML(c)}
      ${S.areas.length ? `<div class="group">${S.areas.map((a) => {
        const L = c.light[a.id] || { color: DEFAULT_LIGHT.color, level: 0 };
        return `<div class="cell light"><input type="color" data-a="${a.id}" data-p="color" value="${safeColor(L.color)}" title="Farbe"><span class="an">${esc(a.name)}</span><input type="range" min="0" max="100" step="5" data-a="${a.id}" data-p="level" value="${L.level}" style="--p:${L.level}%;--fill:${safeColor(L.color)}"><span class="val">${L.level}</span></div>`;
      }).join('')}</div>` : '<p class="help">Lege in den Einstellungen unter „Bühne“ Bereiche an.</p>'}

      <div class="eyebrow">Notiz</div>
      <div class="group"><div class="cell stack"><textarea data-k="note" rows="2" placeholder="z. B. Regie will es hier dunkler">${esc(c.note)}</textarea></div></div>
      <div class="saved">Wird automatisch gespeichert</div>
    </div>`;
}

function faderRowHTML(r, from) {
  const saal = r.f === SAAL;
  return `<div class="cell frow${saal ? ' saalrow' : ''}" data-row="${r.id}">
    ${saal
      ? `<span class="fid saal" title="Saallicht (Drehregler)">${icon('knob')}</span>`
      : `<button class="fid pickbtn" data-act="pick" data-id="${r.id}" title="Regler wählen">${esc(r.f) || '–'}</button>`}
    <span class="fn">${esc(faderName(r.f))}</span>
    <input type="range" min="0" max="100" step="5" data-r="${r.id}" data-p="to" value="${r.to}" style="--p:${r.to}%">
    <span class="fval"><span class="muted">${from} →</span> <b>${r.to}</b></span>
    <button class="ghost icon del" data-act="delrow" data-id="${r.id}" title="Regler entfernen">${icon('x')}</button>
  </div>`;
}

function listHTML() {
  const s = sorted();
  return `
    <div class="phead"><h2>Alle ${esc(T())}s <span class="count">${s.length}</span></h2><button class="ghost icon" data-act="close" title="Schließen">${icon('x')}</button></div>
    ${s.length ? `<div class="rows">${s.map((c) => `
      <button class="rowi${c.id === selectedId ? ' sel' : ''}" data-act="open" data-id="${c.id}">
        <span class="n">${esc(c.number)}</span>
        <span><span class="t">${esc(c.cue) || '<span class="muted">Ohne Stichwort</span>'}</span><span class="m">Seite ${c.page}${c.trigger ? ' · ' + esc(c.trigger) : ''}${c.faders.length ? ' · ' + esc(faderSummary(c)) : ''}</span></span>
        <span class="d" style="background:${brightest(c)}"></span>
      </button>`).join('')}</div>`
      : `<div class="empty"><b>Noch leer</b>Tippe oben auf „+ ${esc(T())}“ und dann auf die Stelle im Skript.</div>`}`;
}

let settingsTab = 'felder';
const demoStage = () => stageHTML({ light: Object.fromEntries(state.settings.areas.map((a) => [a.id, { color: DEFAULT_LIGHT.color, level: 70 }])) });
function settingsHTML() {
  const S = state.settings;
  const tabs = [['felder', 'Felder'], ['pult', 'Pult'], ['buehne', 'Bühne'], ['anzeige', 'Anzeige'], ['daten', 'Daten']];
  let body = '';
  if (settingsTab === 'felder') {
    const typeSel = (f) => `<select data-s="ftype" data-id="${f.id}">${[['text', 'Text'], ['number', 'Zahl'], ['long', 'Langer Text']].map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    body = `
      <div class="eyebrow">Name für einen Lichtwechsel</div>
      <div class="group"><div class="cell"><input class="l" data-s="term" value="${esc(S.term)}" placeholder="Cue"></div></div>
      <p class="help">Zum Beispiel Cue, LX oder Stimmung.</p>

      <div class="eyebrow">Felder am Pult</div>
      <div class="group">
        ${S.fields.map((f) => `<div class="cell"><input class="l" data-s="fname" data-id="${f.id}" value="${esc(f.name)}" placeholder="Feldname">${typeSel(f)}<button class="ghost icon del" data-act="delfield" data-id="${f.id}" title="Löschen">${icon('x')}</button></div>`).join('')}
        <button class="addrow" data-act="addfield">${icon('plus')}Feld hinzufügen</button>
      </div>
      <p class="help">Was du pro ${esc(T())} notierst, z. B. Speicherplatz, Regler oder Zeit.</p>

      <div class="eyebrow">Woher kommt das Stichwort?</div>
      <div class="group">
        ${S.triggers.map((t, i) => `<div class="cell"><input class="l" data-s="trig" data-i="${i}" value="${esc(t)}" placeholder="z. B. Musik"><button class="ghost icon del" data-act="deltrig" data-i="${i}" title="Löschen">${icon('x')}</button></div>`).join('')}
        <button class="addrow" data-act="addtrig">${icon('plus')}Art hinzufügen</button>
      </div>`;
  } else if (settingsTab === 'pult') {
    body = `
      <div class="eyebrow">Speicher und Kanäle benennen</div>
      <div class="group">
        ${S.faders.map((f, i) => `<div class="cell"><input class="fid" data-s="fdid" data-i="${i}" value="${esc(f.id)}" placeholder="M1" autocapitalize="characters" spellcheck="false"><input class="l" data-s="fdname" data-i="${i}" value="${esc(f.name)}" placeholder="z. B. Grundlicht warm"><button class="ghost icon del" data-act="delfd" data-i="${i}" title="Löschen">${icon('x')}</button></div>`).join('')}
        <button class="addrow" data-act="addfd">${icon('plus')}Name hinzufügen</button>
      </div>
      <p class="help">M sind die gespeicherten Stimmungen, C die einzelnen Kanäle. Gib ihnen Namen wie auf deinem Klebeband, dann stehen sie überall dabei, auch in der Show.</p>
      <div class="eyebrow">Wie viele Regler hat das Pult?</div>
      <div class="group">
        <label class="cell"><span class="k">M-Regler (Speicher)</span><input data-s="mcount" inputmode="numeric" value="${esc(S.mCount)}"></label>
        <label class="cell"><span class="k">C-Regler (Kanäle)</span><input data-s="ccount" inputmode="numeric" value="${esc(S.cCount)}"></label>
      </div>
      <p class="help">So viele erscheinen in der Auswahl, wenn du einen Regler antippst.</p>`;
  } else if (settingsTab === 'buehne') {
    body = `
      <div class="eyebrow">Vorschau</div>
      ${demoStage()}
      <div class="eyebrow">Bereiche</div>
      <div class="group">
        ${S.areas.map((a) => `<div class="cell"><input class="l" data-s="aname" data-id="${a.id}" value="${esc(a.name)}" placeholder="Bereich"><button class="ghost icon del" data-act="delarea" data-id="${a.id}" title="Löschen">${icon('x')}</button></div>`).join('')}
        <button class="addrow" data-act="addarea">${icon('plus')}Bereich hinzufügen</button>
      </div>
      <p class="help">Teil die Bühne so auf, wie dein Licht aufgeteilt ist, z. B. Links, Mitte, Rechts. Pro ${esc(T())} stellst du dann Farbe und Helligkeit je Bereich ein.</p>`;
  } else if (settingsTab === 'anzeige') {
    body = `
      <div class="eyebrow">Fürs dunkle Pult</div>
      <div class="group">
        <label class="cell"><span class="k">Ganze Seite zeigen</span><input type="checkbox" class="switch" data-s="fitpage" ${S.fitPage ? 'checked' : ''}></label>
        <label class="cell"><span class="k">Skript dunkel</span><input type="checkbox" class="switch" data-s="invert" ${S.invertPdf ? 'checked' : ''}></label>
        <label class="cell"><span class="k">Rotlicht</span><input type="checkbox" class="switch" data-s="red" ${S.red ? 'checked' : ''}></label>
        <div class="cell light"><span class="an" style="width:auto;flex:none">Abdunkeln</span><input type="range" min="0" max="80" step="5" data-s="dim" value="${S.dim}" style="--p:${(S.dim / 80) * 100}%"><span class="val">${S.dim}</span></div>
      </div>
      <p class="help">Rotlicht blendet im Dunkeln am wenigsten. Im Show-Modus lässt es sich auch direkt umschalten.</p>
      <div class="eyebrow">Bedienung in der Show</div>
      <p class="help" style="margin-top:0">GO: Leertaste, Pfeil rechts oder ein Bluetooth-Klicker bzw. Fußpedal. Zurück: Pfeil links. Einen Marker im Skript antippen setzt ihn als Nächstes.</p>`;
  } else {
    body = `
      <div class="eyebrow">Geräte verbinden</div>
      ${syncSettingsHTML()}
      <div class="eyebrow">Sicherung</div>
      <div class="group">
        <button class="action" data-act="export">${icon('download')}<span class="grow">Sicherung speichern</span><span class="chev">${icon('chev')}</span></button>
        ${navigator.share ? `<button class="action" data-act="share">${icon('share')}<span class="grow">Teilen oder AirDrop</span><span class="chev">${icon('chev')}</span></button>` : ''}
        <button class="action" data-act="import">${icon('upload')}<span class="grow">Sicherung öffnen</span><span class="chev">${icon('chev')}</span></button>
      </div>
      <p class="help">Enthält alles inklusive Skript. So kommst du auch vom iPad aufs MacBook.</p>
      <div class="group" style="margin-top:10px"><button class="action" data-act="restore">${icon('back')}<span class="grow">Verlauf (frühere Stände)</span><span class="chev">${icon('chev')}</span></button></div>
      <p class="help">Falls aus Versehen etwas gelöscht wurde: Im Verlauf auf dem Startbildschirm lassen sich frühere Stände zurückholen.</p>
      <div class="eyebrow">Skript</div>
      <div class="group">
        <button class="action" data-act="print">${icon('print')}<span class="grow">${esc(T())}-Liste drucken</span><span class="chev">${icon('chev')}</span></button>
        <button class="action" data-act="pdf">${icon('file')}<span class="grow">Anderes PDF laden</span><span class="chev">${icon('chev')}</span></button>
      </div>
      <div class="eyebrow">Gefahrenzone</div>
      <div class="group"><button class="action danger" data-act="reset">${icon('trash')}<span class="grow">Alles löschen</span></button></div>
      <p class="help">${sync.code
        ? 'Löscht nur auf diesem Gerät und trennt es vom Code. Die Kopie auf dem Server und auf anderen Geräten bleibt erhalten.'
        : 'Alle Daten liegen nur auf diesem Gerät.'}</p>
      <p class="help">Entwickelt von Paul Andresen${appVersion ? ` · Version ${appVersion}` : ''} · MIT-Lizenz</p>`;
  }
  return `
    <div class="phead"><h2>Einstellungen</h2><button class="ghost icon" data-act="close" title="Schließen">${icon('x')}</button></div>
    <div class="pbody">
      <div class="seg">${tabs.map(([k, l]) => `<button class="${k === settingsTab ? 'on' : ''}" data-act="tab" data-tab="${k}">${l}</button>`).join('')}</div>
      ${body}
    </div>`;
}

function onPanelInput(e) {
  const t = e.target;
  if (panelMode === 'edit') {
    const c = getCue(selectedId);
    if (!c) return;
    if (t.dataset.k) {
      c[t.dataset.k] = t.value;
      if (t.dataset.k === 'number') t.style.width = Math.max(2, t.value.length + 0.6) + 'ch';
    }
    else if (t.dataset.f) c.values[t.dataset.f] = t.value;
    else if (t.dataset.r) {
      const r = c.faders.find((x) => x.id === t.dataset.r);
      if (!r) return;
      const row = t.closest('.frow');
      if (t.dataset.p === 'f') {
        r.f = normF(t.value);
        if (e.type === 'change') t.value = r.f;
        row.querySelector('.fn').textContent = faderName(r.f);
      } else {
        r.to = clamp(Math.round(Number(t.value)), 0, 100);
        t.style.setProperty('--p', r.to + '%');
      }
      const from = trackFrom()[c.id]?.[r.id] ?? 0;
      row.querySelector('.fval').innerHTML = `<span class="muted">${from} →</span> <b>${r.to}</b>`;
    }
    else if (t.dataset.a) {
      const L = c.light[t.dataset.a] || (c.light[t.dataset.a] = { color: DEFAULT_LIGHT.color, level: 0 });
      const range = t.parentElement.querySelector('input[type=range]');
      if (t.dataset.p === 'color') {
        L.color = safeColor(t.value);
        if (range) range.style.setProperty('--fill', L.color);
      } else {
        L.level = clamp(Math.round(Number(t.value)), 0, 100);
        t.style.setProperty('--p', L.level + '%');
        const v = t.parentElement.querySelector('.val');
        if (v) v.textContent = L.level;
      }
      const st = $('#panel .stage');
      if (st) st.outerHTML = stageHTML(c);
    }
    save();
    renderMarkers();
  } else if (panelMode === 'settings') {
    const S = state.settings;
    const k = t.dataset.s;
    if (k === 'term') { S.term = t.value; updateLabels(); }
    else if (k === 'trig') S.triggers[Number(t.dataset.i)] = t.value;
    else if (k === 'fname' || k === 'ftype') {
      const f = S.fields.find((x) => x.id === t.dataset.id);
      if (f) f[k === 'fname' ? 'name' : 'type'] = t.value;
    } else if (k === 'mcount' || k === 'ccount') {
      S[k === 'mcount' ? 'mCount' : 'cCount'] = clamp(parseInt(t.value, 10) || 0, 0, 200);
    } else if (k === 'fdid' || k === 'fdname') {
      const f = S.faders[Number(t.dataset.i)];
      if (f) { if (k === 'fdid') { f.id = normF(t.value); } else f.name = t.value; }
    } else if (k === 'aname') {
      const a = S.areas.find((x) => x.id === t.dataset.id);
      if (a) a.name = t.value;
    } else if (k === 'fitpage') { S.fitPage = t.checked; applyDisplay(); relayout(); }
    else if (k === 'invert') { S.invertPdf = t.checked; applyDisplay(); }
    else if (k === 'red') { S.red = t.checked; applyDisplay(); }
    else if (k === 'dim') {
      S.dim = Number(t.value);
      t.style.setProperty('--p', (S.dim / 80) * 100 + '%');
      const v = t.parentElement.querySelector('.val');
      if (v) v.textContent = S.dim;
      applyDisplay();
    } else return;
    if (k === 'aname') { const st = $('#panel .stage'); if (st) st.outerHTML = demoStage(); }
    save();
  }
}
panel.addEventListener('input', onPanelInput);
panel.addEventListener('change', onPanelInput);

panel.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const S = state.settings;
  const act = b.dataset.act;
  const c = getCue(selectedId);
  switch (act) {
    case 'close': closePanel(); break;
    case 'tab': settingsTab = b.dataset.tab; renderPanel(); break;
    case 'trigger':
      if (c) {
        c.trigger = c.trigger === b.dataset.v ? '' : b.dataset.v;
        save();
        panel.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x.dataset.v === c.trigger));
        renderMarkers();
      }
      break;
    case 'open': { const x = getCue(b.dataset.id); if (x) { openEdit(x.id); setTimeout(() => scrollToCue(x), 260); } break; }
    case 'move': if (c) startPlacing('move', c.id); break;
    case 'dup': {
      if (!c) break;
      const d = JSON.parse(JSON.stringify(c));
      d.id = uid();
      d.y = clamp(c.y + 0.02, 0, 1);
      d.number = suggestNumber(d.page, d.y);
      state.cues.push(d);
      save();
      openEdit(d.id);
      toast('Kopie direkt darunter angelegt. Mit „Stelle ändern“ verschieben.');
      break;
    }
    case 'delete':
      if (c && await ask(`${T()} ${c.number} wirklich löschen?`, 'Löschen', true)) {
        state.cues = state.cues.filter((x) => x.id !== c.id);
        save();
        closePanel();
      }
      break;
    case 'addfd': {
      const used = new Set(S.faders.map((f) => normF(f.id)));
      let n = 1;
      while (used.has('M' + n)) n++;
      S.faders.push({ id: 'M' + n, name: '' });
      save();
      renderPanel();
      panel.querySelectorAll('[data-s="fdname"]').forEach((el, i, all) => { if (i === all.length - 1) el.focus(); });
      break;
    }
    case 'delfd': S.faders.splice(Number(b.dataset.i), 1); save(); renderPanel(); break;
    case 'addrow': {
      if (!c) break;
      const r = { id: uid(), f: suggestFader(c), to: 100 };
      c.faders.push(r);
      save();
      renderPanel();
      renderMarkers();
      openPicker(r.f, (f) => { r.f = f; save(); renderPanel(); renderMarkers(); });
      break;
    }
    case 'pick': {
      const r = c && c.faders.find((x) => x.id === b.dataset.id);
      if (r) openPicker(r.f, (f) => { r.f = f; save(); renderPanel(); renderMarkers(); });
      break;
    }
    case 'addsaal': {
      if (!c) break;
      const i = sorted().findIndex((x) => x.id === c.id);
      // Vorschlag: beim ersten Cue halb (wie „Anfang halbe Halle“), sonst aus
      c.faders.push({ id: uid(), f: SAAL, to: i === 0 ? 50 : 0 });
      save();
      renderPanel();
      renderMarkers();
      break;
    }
    case 'delrow':
      if (c) { c.faders = c.faders.filter((r) => r.id !== b.dataset.id); save(); renderPanel(); renderMarkers(); }
      break;
    case 'addfield': S.fields.push({ id: uid(), name: 'Neues Feld', type: 'text' }); save(); renderPanel(); break;
    case 'delfield': {
      const f = S.fields.find((x) => x.id === b.dataset.id);
      const used = state.cues.some((x) => (x.values[b.dataset.id] ?? '') !== '');
      if (f && (!used || await ask(`„${f.name}“ ist schon ausgefüllt. Trotzdem löschen?`, 'Löschen', true))) {
        S.fields = S.fields.filter((x) => x.id !== f.id);
        save();
        renderPanel();
      }
      break;
    }
    case 'addtrig': S.triggers.push(''); save(); renderPanel(); break;
    case 'deltrig': S.triggers.splice(Number(b.dataset.i), 1); save(); renderPanel(); break;
    case 'addarea': {
      const a = { id: uid(), name: 'Bereich ' + (S.areas.length + 1) };
      S.areas.push(a);
      save();
      renderPanel();
      break;
    }
    case 'delarea': {
      const a = S.areas.find((x) => x.id === b.dataset.id);
      if (a && await ask(`Bereich „${a.name}“ löschen? Die Licht-Werte dafür gehen in allen ${T()}s verloren.`, 'Löschen', true)) {
        S.areas = S.areas.filter((x) => x.id !== a.id);
        state.cues.forEach((x) => { delete x.light[a.id]; });
        save();
        renderPanel();
        renderMarkers();
      }
      break;
    }
    case 'export': exportData(false); break;
    case 'share': exportData(true); break;
    case 'import': $('#importInput').click(); break;
    case 'print': printList(); break;
    case 'pdf':
      if (!state.cues.length || await ask(`Anderes PDF laden? Deine ${T()}s bleiben an denselben Seiten und Stellen. Das passt nur, wenn das neue PDF gleich aufgebaut ist.`, 'PDF wählen')) $('#pdfInput').click();
      break;
    case 'restore': showHome(); break;
    case 'sync-new': syncCreate(); break;
    case 'sync-join': syncJoin(); break;
    case 'sync-now': syncNow(true); break;
    case 'sync-copy':
      try { await navigator.clipboard.writeText(sync.code); toast('Code kopiert.'); } catch { toast('Code: ' + sync.code); }
      break;
    case 'sync-off':
      if (await ask('Dieses Gerät vom Projekt trennen? Deine Daten bleiben hier und auf dem anderen Gerät erhalten.', 'Trennen')) { await syncDisconnect(); renderPanel(); }
      break;
    case 'reset':
      if (await ask('Wirklich alles löschen, inklusive Skript? Ohne Sicherung ist das weg.', 'Weiter', true) && await ask('Ganz sicher? Das lässt sich nicht rückgängig machen.', 'Alles löschen', true)) {
        await DB.del('pdf');
        await syncDisconnect(true);
        const gone = state.cues.map((c) => c.id);
        state = defaultState();
        gone.forEach((id) => { state.deleted[id] = Date.now(); });
        initHashes();
        await flush(true, true);
        closePanel();
        pdfDoc = null;
        pages = [];
        $('#pages').innerHTML = '';
        showWelcome();
        updateLabels();
        applyDisplay();
      }
      break;
  }
});

// ---------- Oben, Willkommen, Dateien ----------
$('#btnPlace').addEventListener('click', () => (placing ? stopPlacing() : startPlacing('new')));
$('#hintCancel').addEventListener('click', stopPlacing);
$('#btnList').addEventListener('click', () => (panelMode === 'list' ? closePanel() : openPanel('list')));
$('#btnSettings').addEventListener('click', () => (panelMode === 'settings' ? closePanel() : openPanel('settings')));
$('#btnShow').addEventListener('click', startShow);
$('#welcome').addEventListener('click', (e) => {
  const b = e.target.closest('[data-wact]');
  if (!b) return;
  if (b.dataset.wact === 'resume') hideHome();
  else if (b.dataset.wact === 'hist') restoreSnapshot(Number(b.dataset.i));
  else if (b.dataset.wact === 'pdf') {
    if (pdfDoc && state.cues.length) {
      ask(`Anderes Skript laden? Deine ${state.cues.length} ${T()}s bleiben an denselben Seiten und Stellen. Das passt nur, wenn das neue PDF gleich aufgebaut ist.`, 'PDF wählen').then((ok) => { if (ok) $('#pdfInput').click(); });
    } else $('#pdfInput').click();
  } else if (b.dataset.wact === 'join') syncJoin();
  else $('#importInput').click();
});

function updateLabels() {
  $('#placeLbl').textContent = T();
}

function showWelcome() {
  document.body.classList.add('nopdf');
  document.body.classList.remove('home');
  viewer.classList.add('hidden');
  $('#welcome').classList.remove('hidden');
  $('#resume').classList.add('hidden');
  $('#hist').classList.add('hidden');
  $('[data-wact="pdf"]').textContent = 'Skript laden (PDF)';
  $('#docname').textContent = '';
  $('#wJoin').classList.toggle('hidden', !SYNC_AVAILABLE);
}
// Start-Bildschirm, wenn schon ein Skript da ist: weitermachen oder etwas anderes laden
// Versionsnummer aus dem Cache-Namen der installierten App (licht-v17 → Version 17)
async function showVersion() {
  try {
    if (!navigator.serviceWorker?.controller) return; // nur in der echten, installierten App
    const v = Math.max(0, ...(await caches.keys()).filter((n) => /^licht-v\d+$/.test(n)).map((n) => Number(n.slice(7))));
    if (v) { appVersion = v; $('#appVersion').textContent = ` · Version ${v}`; }
  } catch {}
}
showVersion();

function showHome() {
  if (!pdfDoc) return showWelcome();
  stopPlacing();
  if (panelMode) closePanel();
  document.body.classList.add('home');
  viewer.classList.add('hidden');
  $('#welcome').classList.remove('hidden');
  $('#resume').classList.remove('hidden');
  $('#resumeName').textContent = state.pdfName || 'Skript';
  $('#resumeMeta').textContent = Tn(state.cues.length) + (sync.code ? ` · Sync an (${sync.code})` : ' · nur auf diesem Gerät');
  $('#wJoin').classList.toggle('hidden', !!sync.code || !SYNC_AVAILABLE);
  $('[data-wact="pdf"]').textContent = 'Anderes Skript laden';
  renderHistory();
}
function hideHome() {
  document.body.classList.remove('home');
  $('#hist').classList.add('hidden');
  $('#welcome').classList.add('hidden');
  viewer.classList.remove('hidden');
  relayoutSoon();
}
$('#btnHome').addEventListener('click', showHome);

$('#pdfInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const buf = await f.arrayBuffer();
  const prevName = state.pdfName;
  state.pdfName = f.name;
  if (await openPdf(buf)) {
    await DB.set('pdf', buf);
    await flush(true);
    if (bc) bc.postMessage({ type: 'pdf', page: PAGE_ID });
    localPdfHash = await sha256(buf);
    scheduleSync(100);
    toast('Skript geladen.');
  } else {
    state.pdfName = prevName;
  }
});

function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

async function exportData(share) {
  await flush();
  const pdf = await DB.get('pdf');
  const data = {
    app: 'eurythmie-licht',
    format: 1,
    exported: new Date().toISOString(),
    state,
    pdf: pdf ? await blobToBase64(new Blob([pdf], { type: 'application/pdf' })) : null,
  };
  const d = new Date();
  const name = `Licht-Sicherung ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}-${String(d.getMinutes()).padStart(2, '0')}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  if (share) {
    try {
      const file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        return;
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  toast('Sicherung gespeichert.');
}

$('#importInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let data;
  try {
    data = JSON.parse(await f.text());
  } catch {
    return toast('Das ist keine gültige Sicherung.');
  }
  if (!data || data.app !== 'eurythmie-licht') return toast('Das ist keine Sicherung aus dieser App.');
  if (state.cues.length && !(await ask('Sicherung öffnen? Das ersetzt alles, was gerade auf diesem Gerät ist.', 'Ersetzen', true))) return;
  await snapshot('Vor dem Öffnen einer Sicherung');
  const goneImp = state.cues.map((c) => c.id);
  state = normalize(data.state);
  goneImp.forEach((id) => { if (!state.cues.some((c) => c.id === id)) state.deleted[id] = Date.now(); });
  hashes = {}; // alles gilt als neu und wird beim nächsten Abgleich hochgeladen
  updateLabels();
  applyDisplay();
  closePanel();
  if (data.pdf) {
    const buf = await (await fetch('data:application/pdf;base64,' + data.pdf)).arrayBuffer();
    await DB.set('pdf', buf);
    await flush(true, true);
    await openPdf(buf);
  } else {
    await flush(true, true);
    const buf = await DB.get('pdf');
    if (buf) await openPdf(buf);
    else { showWelcome(); toast('Sicherung ohne PDF geladen. Bitte das Skript laden.'); return; }
  }
  toast('Sicherung geladen.');
});

function printList() {
  const S = state.settings;
  const s = sorted();
  const tf = trackFrom();
  $('#print').innerHTML = `
    <h1>${esc(T())}-Liste</h1>
    <p>${esc(state.pdfName)} · Stand ${new Date().toLocaleString('de-DE')} · ${s.length} Einträge</p>
    <table><thead><tr><th>Nr.</th><th>S.</th><th>Stichwort</th><th>Regler</th>${S.fields.map((f) => `<th>${esc(f.name)}</th>`).join('')}<th>Licht</th><th>Notiz</th></tr></thead>
    <tbody>${s.map((c) => `<tr><td><b>${esc(c.number)}</b></td><td>${c.page}</td><td>${c.trigger ? `<i>${esc(c.trigger)}</i><br>` : ''}${esc(c.cue)}</td>
      <td>${c.faders.filter((r) => r.f).map((r) => `<b>${esc(r.f)}</b> ${tf[c.id]?.[r.id] ?? 0}→${r.to}`).join('<br>')}</td>
      ${S.fields.map((f) => `<td>${esc(c.values[f.id])}</td>`).join('')}
      <td>${S.areas.map((a) => { const L = c.light[a.id]; return L && L.level > 0 ? `<span class="sw" style="background:${safeColor(L.color)}"></span>${esc(a.name)} ${L.level} %` : ''; }).filter(Boolean).join('<br>') || 'aus'}</td>
      <td>${esc(c.note)}</td></tr>`).join('')}</tbody></table>`;
  window.print();
}

// ---------- Darstellung ----------
function applyDisplay() {
  const S = state.settings;
  document.body.classList.toggle('invert', !!S.invertPdf);
  document.body.classList.toggle('fit', !!S.fitPage);
  $('#redfilter').style.display = S.red ? 'block' : 'none';
  $('#dimmer').style.opacity = String(clamp(Number(S.dim) || 0, 0, 80) / 100);
}

// ---------- Show-Modus ----------
const show = { on: false, idx: -1, start: 0, timer: null, wake: null, lastGo: 0, script: true, page: 0, settle: 0 };
const showpanel = $('#showpanel');

function startShow() {
  if (!state.cues.length) return toast(`Noch keine ${T()}s eingetragen.`);
  stopPlacing();
  if (panelMode) closePanel();
  show.on = true;
  show.idx = -1;
  show.curId = null;
  show.start = Date.now();
  show.settle = Date.now() + 700; // bis der erste Cue angezeigt wird, nichts nach der Seite ausrichten
  snapshot('Vor der Show');
  document.body.classList.add('showing');
  document.body.classList.toggle('noscript', !show.script);
  showpanel.classList.remove('hidden');
  requestWake();
  show.timer = setInterval(updateClock, 1000);
  renderShow();
  relayoutSoon();
  setTimeout(() => { const s = sorted(); if (s[0] && show.script) { scrollToCue(s[0]); renderShow(false); } }, 300);
}

function stopShow() {
  show.on = false;
  clearInterval(show.timer);
  if (show.wake) { show.wake.release().catch(() => {}); show.wake = null; }
  document.body.classList.remove('showing', 'noscript');
  showpanel.classList.add('hidden');
  relayoutSoon();
}

async function requestWake() {
  try {
    if ('wakeLock' in navigator) {
      show.wake = await navigator.wakeLock.request('screen');
      show.wake.addEventListener('release', () => { show.wake = null; updateWake(); });
    }
  } catch { show.wake = null; }
  updateWake();
}
document.addEventListener('visibilitychange', () => {
  if (show.on && document.visibilityState === 'visible' && !show.wake) requestWake();
});

function updateWake() {
  const w = $('#wake');
  if (!w) return;
  w.textContent = show.wake ? '' : 'Bildschirm kann ausgehen';
  w.title = show.wake ? '' : 'Dieses Gerät hält den Bildschirm nicht selbst an. Bitte die automatische Sperre in den Geräte-Einstellungen ausschalten.';
}
function updateClock() {
  const el = $('#clock');
  if (!el) return;
  const s = Math.floor((Date.now() - show.start) / 1000);
  el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Weiter und zurück gehen Cues und Seiten der Reihe nach durch (Pfeil rechts/links, GO, Pedal):
// steht der nächste Cue auf der sichtbaren Seite, kommt er dran, sonst wird umgeblättert.
// Pfeil hoch/runter blättert nur. Die Vorschau richtet sich immer nach der sichtbaren Seite.
function step(d) {
  const now = Date.now();
  if (now - show.lastGo < 350) return; // gegen versehentliches Doppeltippen
  show.lastGo = now;
  const s = sorted();
  if (!show.script || !pages.length) { // ohne Skript nur Cues
    show.idx = clamp(show.idx + d, -1, s.length - 1);
    show.curId = s[show.idx]?.id || null;
    return renderShow();
  }
  const view = pageNow();
  if (d > 0) {
    const nxt = s[show.idx + 1];
    if (nxt && nxt.page <= view) { show.idx++; show.curId = nxt.id; renderShow(); }
    else if (view < pages.length) scrollToPage(view + 1);
  } else {
    const cur = s[show.idx];
    if (cur && cur.page >= view) { show.idx--; show.curId = s[show.idx]?.id || null; renderShow(); }
    else if (view > 1) scrollToPage(view - 1);
  }
}
// Nach dem Blättern: Cues auf übersprungenen Seiten gelten als gefahren, beim Zurückblättern wieder als offen.
function syncShow() {
  const s = sorted();
  const p = pageNow();
  let i = show.idx;
  while (s[i + 1] && s[i + 1].page < p) i++;
  while (i >= 0 && s[i].page > p) i--;
  if (i === show.idx) return false;
  show.idx = i;
  show.curId = s[i]?.id || null;
  return true;
}
function renderShowPage() {
  if (!show.on) return;
  const ready = show.script && pages.length && Date.now() >= show.settle;
  const changed = ready && syncShow();
  if (changed || (ready && pageNow() !== show.page)) return renderShow(false);
  const l = $('#showPageLbl');
  if (l) l.textContent = `Seite ${pageNow()} / ${pages.length}`;
}
function jumpTo(id) {
  const i = sorted().findIndex((c) => c.id === id);
  if (i < 0) return;
  show.idx = i - 1;
  show.curId = sorted()[show.idx]?.id || null;
  renderShow();
  if (show.script) scrollToCue(getCue(id));
  toast(`${T()} ${getCue(id).number} ist jetzt als Nächstes dran.`);
}

function consoleHTML(c, from) {
  const rows = c.faders.filter((r) => r.f);
  if (!rows.length) return '';
  return `<div class="console">${rows.map((r) => {
    const f0 = from[r.id] ?? (r.f === SAAL ? 100 : 0);
    const dir = r.to > f0 ? 'up' : r.to < f0 ? 'down' : 'same';
    const nm = faderName(r.f);
    if (r.f === SAAL) {
      const word = (v) => (v === 0 ? 'aus' : v === 100 ? 'an' : v === 50 ? 'halb' : v);
      return `<div class="fd knobfd ${dir}" title="Saallicht">
        <div class="dial" style="--p:${r.to};--f:${f0}"><span class="from"></span><i></i></div>
        <span class="fl">Saal</span>
        <span class="fv">${word(f0)} → <b>${word(r.to)}</b></span>
        <span class="fname">Drehregler</span>
      </div>`;
    }
    return `<div class="fd ${dir}" title="${esc(nm)}">
      <div class="track" style="--to:${r.to}%;--from:${f0}%"><i></i><span class="from"></span><span class="cap"></span></div>
      <span class="fl">${esc(r.f)}</span>
      <span class="fv">${f0} → <b>${r.to}</b></span>
      ${nm ? `<span class="fname">${esc(nm)}</span>` : ''}
    </div>`;
  }).join('')}</div>`;
}

function specsHTML(c) {
  const items = state.settings.fields.filter((f) => String(c.values[f.id] ?? '').trim() !== '');
  if (!items.length) return '';
  return `<div class="specs">${items.map((f) => `<div class="spec"><span>${esc(f.name)}</span><b>${esc(c.values[f.id])}</b></div>`).join('')}</div>`;
}

function renderShow(scroll = true) {
  const s = sorted();
  const n = s.length;
  const cur = s[show.idx];
  const nxt = s[show.idx + 1];
  const done = show.idx + 1;
  const view = pageNow();
  show.page = view;
  const flip = show.script && pages.length && (!nxt || nxt.page > view); // nächster Schritt ist Umblättern
  const canBack = show.idx >= 0 || (show.script && view > 1);
  showpanel.innerHTML = `
    <div class="sbar">
      <span class="rec" id="clock">0:00</span>
      <span class="scount">${done} / ${n}</span>
      <span class="grow"></span>
      <button class="ghost${state.settings.red ? ' on' : ''}" data-sact="red" title="Rotlicht"><span class="reddot"></span>Rot</button>
      <button class="ghost${show.script ? ' on' : ''}" data-sact="script" title="Skript ein/aus">${icon('doc')}Skript</button>
      <button data-sact="exit" title="Show beenden">${icon('x')}Beenden</button>
    </div>
    <div class="progress"><i style="width:${n ? (done / n) * 100 : 0}%"></i></div>
    <div class="wake" id="wake"></div>
    <div class="nextcard">
      ${nxt ? `
        <div class="slabel">Als Nächstes</div>
        <div class="next-top"><span class="next-num">${esc(nxt.number)}</span>${nxt.trigger ? `<span class="tag">${esc(nxt.trigger)}</span>` : ''}<span class="tag pgtag">Seite ${nxt.page}${show.script && nxt.page > view ? ' · erst umblättern' : ''}</span></div>
        <div class="next-cue${nxt.cue ? '' : ' empty-cue'}">${esc(nxt.cue) || 'Kein Stichwort eingetragen'}</div>
        ${consoleHTML(nxt, trackFrom()[nxt.id] || {})}
        ${specsHTML(nxt)}
        ${stageHTML(nxt)}
        ${nxt.note ? `<div class="snote">${esc(nxt.note)}</div>` : ''}`
        : `<div class="end"><b>Ende</b>Alle ${n} ${esc(T())}s sind gefahren.</div>`}
    </div>
    <div class="now">
      <span class="k">Jetzt</span>
      ${cur
        ? `<span class="v"><b>${esc(cur.number)}</b>${esc(faderSummary(cur) || cur.cue)} <span class="muted">· S. ${cur.page}</span></span>${stageHTML(cur, 'small')}`
        : `<span class="v">Bereit. Pfeil rechts, Leertaste oder Pedal = weiter</span>`}
    </div>
    <div class="pagerow">
      <button class="ghost" data-sact="pprev" title="Vorige Seite (Pfeil hoch)">${icon('back')}Seite</button>
      <span id="showPageLbl">Seite ${view} / ${pages.length}</span>
      <button class="ghost" data-sact="pnext" title="Nächste Seite (Pfeil runter)">Seite${icon('chev')}</button>
    </div>
    <div class="controls">
      <button class="back" data-sact="back" title="Zurück (Pfeil links)" ${canBack ? '' : 'disabled'}>${icon('back')}</button>
      ${!flip && nxt ? '<button class="go" data-sact="go" title="GO (Pfeil rechts)">GO</button>'
        : `<button class="go gopage" data-sact="go" title="Umblättern (Pfeil rechts)" ${view >= pages.length ? 'disabled' : ''}>Nächste Seite</button>`}
    </div>`;
  updateClock();
  updateWake();
  renderMarkers();
  // nur innerhalb der sichtbaren Seite zum nächsten Cue rücken, umgeblättert wird erst beim nächsten Schritt
  if (scroll && show.script && nxt && nxt.page === view) scrollToCue(nxt);
}

showpanel.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-sact]');
  if (!b) return;
  b.blur();
  const a = b.dataset.sact;
  if (a === 'go') step(1);
  else if (a === 'back') step(-1);
  else if (a === 'pnext') { scrollToPage(pageNow() + 1); renderShowPage(); }
  else if (a === 'pprev') { scrollToPage(pageNow() - 1); renderShowPage(); }
  else if (a === 'red') { state.settings.red = !state.settings.red; applyDisplay(); save(); b.classList.toggle('on', state.settings.red); }
  else if (a === 'script') {
    show.script = !show.script;
    document.body.classList.toggle('noscript', !show.script);
    b.classList.toggle('on', show.script);
    relayoutSoon();
    show.settle = Date.now() + 500;
    if (show.script) setTimeout(() => { const s = sorted(); const x = s[show.idx + 1] || s[show.idx]; if (x) scrollToCue(x); renderShow(false); }, 100);
    else renderShow(false);
  } else if (a === 'exit') { if (await ask('Show beenden?', 'Beenden')) stopShow(); }
});

document.addEventListener('keydown', (e) => {
  const typing = e.target.matches && e.target.matches('input, textarea, select');
  // Blättern geht immer: Pfeil runter / Bild runter = nächste Seite, Pfeil hoch / Bild hoch = vorige
  if (!typing && pages.length && !document.body.classList.contains('home') && !$('.dlg-wrap')) {
    if (['ArrowDown', 'PageDown'].includes(e.key)) { e.preventDefault(); scrollToPage(pageNow() + 1); return; }
    if (['ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); scrollToPage(pageNow() - 1); return; }
  }
  if (!show.on) {
    if (e.key === 'Escape' && !typing) {
      if (placing) stopPlacing();
      else if (panelMode) closePanel();
    }
    return;
  }
  if (typing) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    ask('Show beenden?', 'Beenden').then((ok) => { if (ok) stopShow(); });
    return;
  }
  // Weiter (Cue oder Seite): Leertaste, Enter, Pfeil rechts. Zurück: Pfeil links.
  if ([' ', 'Enter', 'ArrowRight'].includes(e.key)) { e.preventDefault(); step(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
});

// ---------- Verlauf: frühere Stände auf diesem Gerät ----------
// Merkt sich Stände beim Öffnen, vor der Show, vor dem Zurückholen und alle 10 Minuten beim Arbeiten.
const HIST_MAX = 40;
let histLast = 0;
function stateSig(s) {
  const x = forServer(s);
  const str = JSON.stringify(canon({ settings: x.settings, cues: x.cues.map((c) => ({ ...c, u: 0 })).sort((p, q) => (p.id < q.id ? -1 : 1)) }));
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return h + ':' + str.length;
}
async function snapshot(reason, src = state) {
  if (!stateReady || !src || !src.cues || !src.cues.length) return;
  try {
    const list = (await DB.get('history')) || [];
    const sig = stateSig(src);
    histLast = Date.now();
    if (list[0] && list[0].sig === sig) return; // nichts geändert seit dem letzten Eintrag
    list.unshift({ at: Date.now(), n: src.cues.length, name: src.pdfName || '', pdf: src === state ? localPdfHash : '', reason, sig, state: JSON.parse(JSON.stringify(src)) });
    list.length = Math.min(list.length, HIST_MAX);
    await DB.set('history', list);
  } catch (e) { console.error(e); }
}
// Gehört ein Verlaufs-Eintrag zu einem anderen Skript? Der Verlauf merkt sich nur die Cues, nicht das PDF.
// Mit Prüfsumme (pdf) sicher, bei älteren Einträgen über den Dateinamen.
function otherScript(h) {
  if (h.pdf && localPdfHash) return h.pdf !== localPdfHash;
  return !!(h.name && state.pdfName && h.name !== state.pdfName);
}
function whenText(ts) {
  const d = new Date(ts);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return 'Heute, ' + time;
  if (d.toDateString() === y.toDateString()) return 'Gestern, ' + time;
  return d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + ', ' + time;
}
async function renderHistory() {
  const box = $('#hist');
  if (!box) return;
  const list = (await DB.get('history').catch(() => null)) || [];
  if (!list.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const curSig = stateSig(state);
  box.innerHTML = `<div class="hist-head">Verlauf</div><div class="hist-list">${list.map((h, i) => {
    const isNow = h.sig === curSig;
    const other = !isNow && otherScript(h);
    return `<div class="hrow${isNow ? ' now' : ''}${other ? ' other' : ''}">
      <div class="hinfo"><b>${esc(whenText(h.at))}${other ? ' <em class="hold">altes Skript</em>' : ''}</b><span>${esc(Tn(h.n))} · ${esc(h.reason)}${h.name && h.name !== state.pdfName ? ' · ' + esc(h.name) : ''}</span></div>
      ${isNow ? '<span class="hnow">aktuell</span>' : `<button class="ghost" data-wact="hist" data-i="${i}">Zurückholen</button>`}
    </div>`;
  }).join('')}</div>
  <p class="tip">Frühere Stände dieses Geräts. Zurückholen ersetzt den aktuellen Stand, der vorher selbst im Verlauf landet.</p>`;
}
async function restoreSnapshot(i) {
  const list = (await DB.get('history').catch(() => null)) || [];
  const h = list[i];
  if (!h) return;
  const msg = otherScript(h)
    ? `Achtung: Dieser Stand gehört zu einem anderen Skript${h.name ? ' („' + h.name + '“)' : ''}. Das jetzige Skript bleibt, aber die ${h.n} ${T()}s springen an ihre alten Stellen und stehen dann oft neben dem falschen Wort. Trotzdem zurückholen?`
    : `Stand von ${whenText(h.at)} mit ${h.n} Einträgen zurückholen? Der jetzige Stand bleibt im Verlauf.`;
  if (!(await ask(msg, 'Zurückholen', otherScript(h)))) return;
  await snapshot('Vor dem Zurückholen');
  const keep = {};
  LOCAL_ONLY.forEach((k) => { keep[k] = state.settings[k]; });
  const now = Date.now();
  const pdfName = state.pdfName;
  const goneRes = state.cues.map((c) => c.id);
  state = normalize(h.state);
  Object.assign(state.settings, keep);
  state.pdfName = pdfName || state.pdfName;
  state.cues.forEach((c) => { c.u = now; }); // gilt als neueste Änderung, damit der Abgleich ihn übernimmt
  state.settingsU = now;
  for (const id of Object.keys(state.deleted)) if (state.cues.some((c) => c.id === id)) delete state.deleted[id];
  // was im zurückgeholten Stand fehlt, auch in anderen Fenstern und auf anderen Geräten entfernen
  goneRes.forEach((id) => { if (!state.cues.some((c) => c.id === id)) state.deleted[id] = now; });
  initHashes();
  await flush(true, true);
  scheduleSync(100);
  updateLabels();
  renderMarkers();
  hideHome();
  toast('Stand zurückgeholt.');
}

// ---------- Abgleich zwischen Geräten (Sync mit Code) ----------
// Erst lokal: Die App läuft immer mit den Daten auf dem Gerät. Ist ein Code verbunden,
// gleicht sie im Hintergrund mit dem Server ab (Supabase), sobald Internet da ist.
// Beide leer lassen = Abgleich aus, die App läuft dann nur lokal.
// Eigene Datenbank: Supabase-Projekt anlegen, schema.sql ausführen, hier URL und Publishable Key eintragen.
const SB_URL = 'https://svqaezlvjxkbjwkuykyc.supabase.co';
const SB_KEY = 'sb_publishable_jmEoglUBlYXbjqaZbHv1XQ_57yxx39h'; // öffentlicher Schlüssel, darf im Code stehen
const SYNC_AVAILABLE = !!(SB_URL && SB_KEY);
const sync = { code: '', version: 0, pdfHash: '', last: 0, status: 'off', busy: false, timer: null, poll: null };
let localPdfHash = '';
let hashes = {}; // letzter bekannter Inhalt pro Cue, um Änderungen zu erkennen
let settingsHash = '';

const LOCAL_ONLY = ['invertPdf', 'red', 'dim', 'fitPage']; // Anzeige ist pro Gerät
const settingsForSync = (s) => { const o = { ...s }; LOCAL_ONLY.forEach((k) => delete o[k]); return o; };
const cueKey = (c) => JSON.stringify({ ...c, u: 0 });

function initHashes() {
  hashes = {};
  for (const c of state.cues) hashes[c.id] = cueKey(c);
  settingsHash = JSON.stringify(settingsForSync(state.settings));
}
// Merkt sich, was sich seit dem letzten Mal geändert hat (Zeitstempel pro Cue)
function stamp() {
  const now = Date.now();
  let changed = false;
  const seen = new Set();
  for (const c of state.cues) {
    seen.add(c.id);
    const k = cueKey(c);
    if (hashes[c.id] !== k) { c.u = now; hashes[c.id] = k; changed = true; }
  }
  for (const id of Object.keys(hashes)) {
    if (!seen.has(id)) { state.deleted[id] = now; delete hashes[id]; changed = true; }
  }
  const sh = JSON.stringify(settingsForSync(state.settings));
  if (sh !== settingsHash) { state.settingsU = now; settingsHash = sh; changed = true; }
  return changed;
}

// Zwei Stände zusammenführen: pro Cue gewinnt die neuere Änderung
function mergeStates(L, R) {
  R = normalize(R);
  const del = { ...R.deleted };
  for (const [id, ts] of Object.entries(L.deleted)) del[id] = Math.max(del[id] || 0, ts);
  const byId = {};
  for (const c of R.cues) byId[c.id] = c;
  for (const c of L.cues) if (!byId[c.id] || (c.u || 0) >= (byId[c.id].u || 0)) byId[c.id] = c;
  const cues = Object.values(byId).filter((c) => !(del[c.id] >= (c.u || 0)));
  const old = Date.now() - 60 * 864e5; // Lösch-Merker nach 60 Tagen vergessen
  for (const id of Object.keys(del)) if (del[id] < old) delete del[id];
  const useR = R.settingsU > L.settingsU;
  const settings = useR ? { ...R.settings } : { ...L.settings };
  LOCAL_ONLY.forEach((k) => { settings[k] = L.settings[k]; });
  return {
    version: 1,
    pdfName: L.pdfName || R.pdfName,
    settings,
    settingsU: Math.max(L.settingsU, R.settingsU),
    cues,
    deleted: del,
  };
}
const forServer = (s) => { const o = { ...s, settings: settingsForSync(s.settings) }; delete o.savedAt; delete o.savedBy; return o; };
// Inhalt vergleichen, egal in welcher Reihenfolge die Daten stehen
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') return Object.keys(v).sort().reduce((o, k) => { o[k] = canon(v[k]); return o; }, {});
  return v;
}
const sameState = (a, b) => {
  const f = (s) => { const x = forServer(s); return JSON.stringify(canon({ ...x, cues: x.cues.slice().sort((p, q) => (p.id < q.id ? -1 : 1)) })); };
  return f(a) === f(b);
};

async function rpc(fn, args) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json' };
  if (!SB_KEY.startsWith('sb_')) headers.Authorization = 'Bearer ' + SB_KEY;
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  if (!r.ok) throw new Error('Server antwortet nicht (' + r.status + ')');
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}
async function sha256(buf) {
  if (!buf || !crypto.subtle) return '';
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const saveSync = () => DB.set('sync', { code: sync.code, version: sync.version, pdfHash: sync.pdfHash, last: sync.last }).catch(() => {});

function setSyncStatus(st, msg) {
  sync.status = st;
  const d = $('#syncdot');
  if (d) {
    d.className = 'syncdot ' + st;
    d.title = msg || { ok: 'Abgeglichen', busy: 'Gleicht ab …', off: '', err: 'Nicht abgeglichen' }[st] || '';
  }
  const s = $('#syncstate');
  if (s) s.textContent = syncStateText();
}
function syncStateText() {
  if (sync.status === 'busy') return 'Gleicht ab …';
  if (sync.status === 'err') return navigator.onLine ? 'Abgleich hat nicht geklappt, nächster Versuch gleich' : 'Offline. Änderungen werden später abgeglichen';
  if (!sync.last) return 'Noch nicht abgeglichen';
  return 'Abgeglichen um ' + new Date(sync.last).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

function scheduleSync(ms = 1500) {
  if (!sync.code) return;
  clearTimeout(sync.timer);
  sync.timer = setTimeout(() => syncNow(), ms);
}

// Kern: holen, zusammenführen, zurückschreiben, Skript abgleichen
async function syncNow(manual = false) {
  if (!sync.code || sync.busy) return;
  if (!navigator.onLine) { setSyncStatus('err'); return; }
  sync.busy = true;
  setSyncStatus('busy');
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await rpc('licht_get', { p_code: sync.code });
      if (!r) {
        clearInterval(sync.poll);
        setSyncStatus('err', 'Code nicht gefunden');
        toast('Der Sync-Code wurde auf dem Server nicht gefunden. Einstellungen → Daten → trennen und neu verbinden.');
        return;
      }
      stamp();
      const merged = mergeStates(state, r.state || {});
      applyMerged(merged);
      let ok = true;
      if (!r.state || !r.state.settings || !sameState(merged, normalize(r.state))) {
        const v = await rpc('licht_put_state', { p_code: sync.code, p_state: forServer(merged), p_version: r.version });
        if (v == null) { ok = false; continue; } // jemand anderes war schneller → nochmal holen
        sync.version = v;
      } else sync.version = r.version;
      if (ok) {
        await syncPdf(r);
        break;
      }
    }
    sync.last = Date.now();
    await saveSync();
    setSyncStatus('ok');
    if (manual) toast('Abgeglichen.');
  } catch (e) {
    console.error(e);
    setSyncStatus('err');
    if (manual) toast(e.message);
  } finally {
    sync.busy = false;
  }
}

async function syncPdf(r) {
  const remote = r.pdf_hash || '';
  if (localPdfHash && localPdfHash !== sync.pdfHash && localPdfHash !== remote) {
    // Skript wurde hier geändert → hochladen
    const buf = await DB.get('pdf');
    const b64 = await blobToBase64(new Blob([buf], { type: 'application/pdf' }));
    await rpc('licht_put_pdf', { p_code: sync.code, p_name: state.pdfName || 'Skript.pdf', p_hash: localPdfHash, p_b64: b64 });
    sync.pdfHash = localPdfHash;
  } else if (remote && remote !== localPdfHash) {
    // Skript kam vom anderen Gerät → herunterladen
    const b64 = await rpc('licht_get_pdf', { p_code: sync.code });
    if (!b64) return;
    const buf = await (await fetch('data:application/pdf;base64,' + b64)).arrayBuffer();
    await DB.set('pdf', buf);
    localPdfHash = remote;
    sync.pdfHash = remote;
    if (r.pdf_name) state.pdfName = r.pdf_name;
    await DB.set('state', state);
    await openPdf(buf);
    toast('Skript vom anderen Gerät übernommen.');
  } else {
    sync.pdfHash = remote || sync.pdfHash;
  }
}

// Ergebnis anzeigen, ohne beim Tippen zu stören
function applyMerged(merged, noWrite) {
  const same = sameState(state, merged) && state.pdfName === merged.pdfName;
  state = merged;
  initHashes();
  if (same) return;
  if (!noWrite) DB.set('state', state).catch(() => {});
  updateLabels();
  renderMarkers();
  const typing = panel.contains(document.activeElement) && document.activeElement.matches('input, textarea');
  if (panelMode === 'edit' && !getCue(selectedId)) closePanel();
  else if (panelMode && !typing) renderPanel();
  if (show.on) {
    const i = show.curId ? sorted().findIndex((c) => c.id === show.curId) : -1;
    show.idx = i;
    renderShow();
  }
}

function makeCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = new Uint32Array(8);
  crypto.getRandomValues(r);
  const s = [...r].map((x) => abc[x % abc.length]).join('');
  return s.slice(0, 4) + '-' + s.slice(4);
}
const normCode = (s) => { const x = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return x.length === 8 ? x.slice(0, 4) + '-' + x.slice(4) : ''; };

async function syncCreate() {
  if (!SYNC_AVAILABLE) return;
  if (!navigator.onLine) return toast('Dafür braucht es kurz Internet.');
  try {
    let code = '';
    for (let i = 0; i < 5 && !code; i++) {
      const c = makeCode();
      if (await rpc('licht_create', { p_code: c })) code = c;
    }
    if (!code) throw new Error('Kein Code bekommen, bitte nochmal.');
    Object.assign(sync, { code, version: 0, pdfHash: '', last: 0 });
    await saveSync();
    startPolling();
    await syncNow();
    renderPanel();
    toast('Sync ist an. Gib den Code auf dem anderen Gerät ein.');
  } catch (e) { toast(e.message); }
}

async function syncJoin() {
  if (!SYNC_AVAILABLE) return;
  const raw = await askText('Code vom anderen Gerät eingeben (steht dort unter Einstellungen → Daten).', 'ABCD-1234', 'Verbinden');
  if (raw == null) return;
  const code = normCode(raw);
  if (!code) return toast('Der Code hat 8 Zeichen, z. B. ABCD-1234.');
  if (!navigator.onLine) return toast('Dafür braucht es kurz Internet.');
  try {
    const r = await rpc('licht_get', { p_code: code });
    if (!r) return toast('Diesen Code gibt es nicht. Bitte nochmal prüfen.');
    if (state.cues.length && !(await ask(`Auf diesem Gerät sind schon ${state.cues.length} Einträge. Sie werden durch das Projekt ersetzt.`, 'Ersetzen', true))) return;
    await snapshot('Vor dem Verbinden');
    // Projekt übernehmen, Anzeige-Einstellungen dieses Geräts behalten
    const keep = {};
    LOCAL_ONLY.forEach((k) => { keep[k] = state.settings[k]; });
    const prevName = state.pdfName;
    state = normalize(r.state || {});
    Object.assign(state.settings, keep);
    if (!r.pdf_hash && !state.pdfName) state.pdfName = prevName; // eigenes Skript behalten, wenn das Projekt noch keins hat
    initHashes();
    await DB.set('state', state);
    localPdfHash = '';
    Object.assign(sync, { code, version: r.version, pdfHash: '', last: 0 });
    await saveSync();
    updateLabels();
    applyDisplay();
    if (!r.pdf_hash) { const buf = await DB.get('pdf'); if (buf) localPdfHash = await sha256(buf); }
    startPolling();
    await syncNow();
    if (!r.pdf_hash && !localPdfHash) showWelcome();
    renderMarkers();
    if (panelMode) renderPanel();
    toast('Verbunden. Änderungen gleichen sich jetzt automatisch ab.');
  } catch (e) { toast(e.message); }
}

async function syncDisconnect(silent) {
  clearInterval(sync.poll);
  clearTimeout(sync.timer);
  Object.assign(sync, { code: '', version: 0, pdfHash: '', last: 0 });
  await DB.del('sync').catch(() => {});
  setSyncStatus('off');
  if (!silent) toast('Getrennt. Dieses Gerät gleicht nicht mehr ab.');
}

function startPolling() {
  clearInterval(sync.poll);
  sync.poll = setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 20000);
}
window.addEventListener('online', () => scheduleSync(300));
window.addEventListener('offline', () => { if (sync.code) setSyncStatus('err'); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(300); });

function syncSettingsHTML() {
  if (!SYNC_AVAILABLE) {
    return `<p class="help" style="margin-top:0">In dieser Fassung ist der Abgleich zwischen Geräten aus, alles bleibt auf diesem Gerät. Wie man ihn mit einer eigenen Datenbank wieder einschaltet, steht in der Anleitung. Von Gerät zu Gerät geht es auch mit „Sicherung speichern“ und „Sicherung öffnen“.</p>`;
  }
  if (!sync.code) {
    return `<div class="group">
        <button class="action" data-act="sync-new">${icon('plus')}<span class="grow">Sync einschalten (neuer Code)</span><span class="chev">${icon('chev')}</span></button>
        <button class="action" data-act="sync-join">${icon('link')}<span class="grow">Mit Code verbinden</span><span class="chev">${icon('chev')}</span></button>
      </div>
      <p class="help">Damit sind iPad und MacBook immer auf demselben Stand, inklusive Skript. Ohne Internet läuft alles weiter und gleicht sich später ab.</p>`;
  }
  return `<div class="group">
      <div class="cell codecell"><span class="k">Code</span><b class="code">${esc(sync.code)}</b><button class="ghost icon" data-act="sync-copy" title="Kopieren">${icon('copy')}</button></div>
      <div class="cell"><span class="k" id="syncstate">${esc(syncStateText())}</span><button class="ghost" data-act="sync-now">Jetzt abgleichen</button></div>
      <button class="action danger" data-act="sync-off">${icon('x')}<span class="grow">Dieses Gerät trennen</span></button>
    </div>
    <p class="help">Auf dem anderen Gerät: Einstellungen → Daten → „Mit Code verbinden“ und diesen Code eingeben. Wer den Code hat, kann alles ändern, also nur an Leute geben, die mitarbeiten.</p>`;
}

// Eingabe-Dialog (wie ask, mit Textfeld)
function askText(text, placeholder, okLabel) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dlg-wrap';
    wrap.innerHTML = `<form class="dlg"><p>${esc(text)}</p><input class="input codeinput" name="v" placeholder="${esc(placeholder)}" autocapitalize="characters" autocomplete="off" spellcheck="false"><div class="dlg-btns"><button type="button" data-r="0">Abbrechen</button><button class="primary" type="submit">${esc(okLabel)}</button></div></form>`;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
    const onKey = (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); done(null); } };
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-r="0"]')) done(null); });
    wrap.addEventListener('submit', (e) => { e.preventDefault(); done(e.target.v.value); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(wrap);
    setTimeout(() => wrap.querySelector('input').focus(), 0);
  });
}

// ---------- Start ----------
(async function init() {
  let loaded = null;
  for (let i = 0; i < 3 && !stateReady; i++) {
    try {
      loaded = await DB.get('state');
      stateReady = true;
    } catch (e) {
      console.error(e);
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (!stateReady) {
    // Nichts überschreiben: App zeigt nur einen Hinweis, Daten bleiben unangetastet
    toast('Gespeicherte Daten ließen sich nicht lesen. Bitte die App neu öffnen, es wird nichts überschrieben.');
  }
  state = normalize(loaded);
  lastSavedAt = (loaded && loaded.savedAt) || 0;
  // Verlauf: Stand beim Öffnen merken (alte Einzel-Sicherung übernehmen)
  if (stateReady) {
    const old = await DB.get('state-backup').catch(() => null);
    if (old && old.state) { await snapshot('Geöffnet', normalize(old.state)); DB.del('state-backup').catch(() => {}); }
    await snapshot('Geöffnet');
  }
  updateLabels();
  applyDisplay();
  let buf = null;
  try { buf = await DB.get('pdf'); } catch (e) { console.error(e); }
  if (buf) await openPdf(buf);
  else showWelcome();
  initHashes();
  if (buf) localPdfHash = await sha256(buf);
  try {
    const sv = SYNC_AVAILABLE ? await DB.get('sync') : null;
    if (sv && sv.code) {
      Object.assign(sync, sv);
      setSyncStatus(navigator.onLine ? 'busy' : 'err');
      startPolling();
      syncNow();
    }
  } catch (e) { console.error(e); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
