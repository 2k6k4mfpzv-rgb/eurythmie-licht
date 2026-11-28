'use strict';
/*
 * Licht – PWA für die Beleuchtung beim Eurythmie-Stück.
 * Skript-PDF mit Licht-Cues am Rand, eigene Felder, Show-Modus.
 * Alles bleibt auf dem Gerät (IndexedDB), keine Konten, kein Server.
 */

// ---------- kleine Helfer ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#ffd9a0');
const DEFAULT_LIGHT = { color: '#ffd9a0', level: 70 };

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2800);
}

// ---------- Speicher (IndexedDB) ----------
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
  return {
    get: (k) => run('readonly', (s) => s.get(k)),
    set: (k, v) => run('readwrite', (s) => s.put(v, k)),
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
        { id: uid(), name: 'Pult (Szene / Speicher)', type: 'text' },
        { id: uid(), name: 'Überblendzeit (Sek.)', type: 'number' },
      ],
      areas: [{ id: uid(), name: 'Bühne' }],
      invertPdf: false,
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
  for (const k of ['triggers', 'fields', 'areas']) if (!Array.isArray(st[k])) st[k] = d.settings[k];
  const cues = Array.isArray(s.cues) ? s.cues : [];
  return {
    version: 1,
    pdfName: String(s.pdfName || ''),
    settings: st,
    cues: cues.map((c) => ({
      id: c.id || uid(),
      page: Math.max(1, parseInt(c.page, 10) || 1),
      y: clamp(Number(c.y) || 0, 0, 1),
      number: String(c.number ?? ''),
      trigger: String(c.trigger || ''),
      cue: String(c.cue || ''),
      values: c.values && typeof c.values === 'object' ? c.values : {},
      light: c.light && typeof c.light === 'object' ? c.light : {},
      note: String(c.note || ''),
    })),
  };
}

let state = defaultState();
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
}
function flush() {
  clearTimeout(saveTimer);
  return DB.set('state', state).catch((e) => toast('Speichern hat nicht geklappt: ' + e.message));
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
window.addEventListener('pagehide', flush);

const T = () => (state.settings.term || '').trim() || 'Cue';
const getCue = (id) => state.cues.find((c) => c.id === id);
const sorted = () => state.cues.slice().sort((a, b) => a.page - b.page || a.y - b.y);

function suggestNumber(page, y) {
  const s = sorted();
  const before = s.filter((c) => c.page < page || (c.page === page && c.y < y));
  const after = s.slice(before.length);
  const prev = before.length ? parseFloat(before[before.length - 1].number) : 0;
  const next = after.length ? parseFloat(after[0].number) : Infinity;
  if (Number.isNaN(prev)) return String(s.length + 1);
  let n = Math.floor(prev) + 1;
  if (!(n < next) && Number.isFinite(next) && next > prev) n = Math.round(((prev + next) / 2) * 10) / 10;
  if (n <= prev) n = Math.round((prev + 0.1) * 10) / 10;
  return String(n);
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
  document.body.classList.remove('nopdf');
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
    pages.push({ num: n, el, sheet: $('.sheet', el), canvas: $('canvas', el), margin: $('.margin', el), lines: $('.lines', el), width: null, busy: false, visible: false });
  }
  pages.forEach((p) => io.observe(p.el));
  renderMarkers();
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
  pages.forEach((p) => { if (p.visible) renderPage(p); });
  renderMarkers();
}
const relayoutSoon = () => requestAnimationFrame(() => requestAnimationFrame(relayout));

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
      `<button class="marker${cls}" data-id="${c.id}" style="top:${top}px"><i style="background:${brightest(c)}"></i><b>${esc(c.number)}</b><span>${esc(c.cue || c.trigger)}</span></button>`);
    p.lines.insertAdjacentHTML('beforeend', `<div class="cueline${cls}" style="top:${c.y * 100}%"></div>`);
  }
}

function scrollToCue(c, frac = 0.33) {
  const p = pages[c.page - 1];
  if (!p) return;
  const top = p.el.offsetTop + c.y * p.sheet.clientHeight - viewer.clientHeight * frac;
  viewer.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

// ---------- Cues setzen ----------
let placing = null; // {mode:'new'} oder {mode:'move', id}
let selectedId = null;

function startPlacing(mode, id) {
  placing = { mode, id };
  document.body.classList.add('placing');
  $('#btnPlace').classList.add('on');
  $('#hintText').textContent = mode === 'new'
    ? `Tippe im Skript auf die Stelle für den neuen ${T()}.`
    : `Tippe auf die neue Stelle für ${T()} ${getCue(id)?.number ?? ''}.`;
  $('#hint').classList.remove('hidden');
  if (window.innerWidth <= 1050) closePanel();
}
function stopPlacing() {
  placing = null;
  document.body.classList.remove('placing');
  $('#btnPlace').classList.remove('on');
  $('#hint').classList.add('hidden');
}

function createCue(page, y) {
  const s = sorted();
  const prev = s.filter((c) => c.page < page || (c.page === page && c.y <= y)).pop();
  const light = {};
  for (const a of state.settings.areas) light[a.id] = { ...(prev?.light?.[a.id] || DEFAULT_LIGHT) };
  const c = { id: uid(), page, y, number: suggestNumber(page, y), trigger: state.settings.triggers[0] || '', cue: '', values: {}, light, note: '' };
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
  if (placing.mode === 'new') return createCue(page, y);
  const c = getCue(placing.id);
  stopPlacing();
  if (c) { c.page = page; c.y = y; save(); openEdit(c.id); }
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
  if (focus) setTimeout(() => $('#panel textarea[data-k="cue"]')?.focus(), 50);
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
  const trig = S.triggers.includes(c.trigger) || !c.trigger ? S.triggers : [...S.triggers, c.trigger];
  return `
    <div class="phead"><h2>${esc(T())} <input data-k="number" value="${esc(c.number)}" aria-label="Nummer"></h2><button class="close" data-act="close" aria-label="Schließen">×</button></div>
    <label>Stichwort kommt aus
      <select data-k="trigger">${trig.map((t) => `<option ${t === c.trigger ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
    <label>Stichwort: wann genau?
      <textarea data-k="cue" rows="2" placeholder="z. B. „… und Scrooge öffnet die Tür“ oder „Musik setzt ein“">${esc(c.cue)}</textarea></label>
    ${S.fields.map((f) => f.type === 'long'
      ? `<label>${esc(f.name)}<textarea data-f="${f.id}" rows="3">${esc(c.values[f.id])}</textarea></label>`
      : `<label>${esc(f.name)}<input data-f="${f.id}" ${f.type === 'number' ? 'inputmode="decimal"' : ''} value="${esc(c.values[f.id])}"></label>`).join('')}
    <h3>Licht (Vorschau)</h3>
    ${stageHTML(c)}
    ${S.areas.map((a) => {
      const L = c.light[a.id] || { color: DEFAULT_LIGHT.color, level: 0 };
      return `<div class="arearow"><span class="an">${esc(a.name)}</span><input type="color" data-a="${a.id}" data-p="color" value="${safeColor(L.color)}"><input type="range" min="0" max="100" step="5" data-a="${a.id}" data-p="level" value="${L.level}"><span class="val">${L.level} %</span></div>`;
    }).join('') || '<p class="help">Noch keine Bereiche. In den Einstellungen anlegen.</p>'}
    <label style="margin-top:14px">Notiz
      <textarea data-k="note" rows="2" placeholder="z. B. Regie will es hier dunkler">${esc(c.note)}</textarea></label>
    <div class="row">
      <button data-act="move">Stelle ändern</button>
      <button data-act="dup">Duplizieren</button>
      <button class="danger" data-act="delete">Löschen</button>
    </div>
    <div class="meta">Seite ${c.page}${pages.length && c.page > pages.length ? ' (fehlt im PDF!)' : ''} · wird automatisch gespeichert</div>`;
}

function listHTML() {
  const s = sorted();
  return `
    <div class="phead"><h2>Liste (${s.length})</h2><button class="close" data-act="close" aria-label="Schließen">×</button></div>
    ${s.length ? `<div class="list">${s.map((c) => `
      <button class="li" data-act="open" data-id="${c.id}"><b>${esc(c.number)}</b>
        <span><span class="lt">${esc(c.cue) || '<span class="muted">ohne Stichwort</span>'}</span><span class="lm">Seite ${c.page}${c.trigger ? ' · ' + esc(c.trigger) : ''}</span></span>
        <i style="background:${brightest(c)}"></i></button>`).join('')}</div>`
      : `<p class="empty">Noch nichts eingetragen. Tippe oben auf „+ ${esc(T())} setzen“.</p>`}`;
}

function settingsHTML() {
  const S = state.settings;
  const typeSel = (f) => `<select data-s="ftype" data-id="${f.id}">${[['text', 'Text'], ['number', 'Zahl'], ['long', 'Langer Text']].map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  return `
    <div class="phead"><h2>Einstellungen</h2><button class="close" data-act="close" aria-label="Schließen">×</button></div>
    <p class="help">Richte die App so ein, wie du am Pult arbeitest. Alles lässt sich später ändern.</p>

    <h3>Wie heißt ein Lichtwechsel bei dir?</h3>
    <input data-s="term" value="${esc(S.term)}" placeholder="Cue">

    <h3>Felder pro ${esc(T())}</h3>
    <p class="help">Was du pro Lichtwechsel notieren willst, z. B. Speicherplatz, Regler, Zeit.</p>
    ${S.fields.map((f) => `<div class="srow"><input data-s="fname" data-id="${f.id}" value="${esc(f.name)}">${typeSel(f)}<button data-act="delfield" data-id="${f.id}" aria-label="Feld löschen">×</button></div>`).join('')}
    <button data-act="addfield">+ Feld</button>

    <h3>Woher kommt das Stichwort?</h3>
    ${S.triggers.map((t, i) => `<div class="srow"><input data-s="trig" data-i="${i}" value="${esc(t)}"><button data-act="deltrig" data-i="${i}" aria-label="Löschen">×</button></div>`).join('')}
    <button data-act="addtrig">+ Art</button>

    <h3>Bereiche für die Vorschau</h3>
    <p class="help">Teile die Bühne so auf, wie dein Licht aufgeteilt ist, z. B. Links / Mitte / Rechts oder Vorne / Hinten.</p>
    ${S.areas.map((a) => `<div class="srow"><input data-s="aname" data-id="${a.id}" value="${esc(a.name)}"><button data-act="delarea" data-id="${a.id}" aria-label="Bereich löschen">×</button></div>`).join('')}
    <button data-act="addarea">+ Bereich</button>

    <h3>Fürs dunkle Pult</h3>
    <label class="check"><input type="checkbox" data-s="invert" ${S.invertPdf ? 'checked' : ''}> Skript dunkel (weiße Schrift auf Schwarz)</label>
    <label class="check"><input type="checkbox" data-s="red" ${S.red ? 'checked' : ''}> Rotlicht (blendet am wenigsten)</label>
    <label>Bildschirm abdunkeln
      <input type="range" min="0" max="80" step="5" data-s="dim" value="${S.dim}"></label>

    <h3>Sichern und drucken</h3>
    <p class="help">Die Sicherung enthält alles inklusive PDF. Damit kommst du auch vom iPad aufs MacBook.</p>
    <div class="row" style="margin-top:0">
      <button data-act="export">Sicherung speichern</button>
      ${navigator.share ? '<button data-act="share">Teilen / AirDrop</button>' : ''}
      <button data-act="import">Sicherung laden</button>
      <button data-act="print">${esc(T())}-Liste drucken</button>
    </div>
    <div class="row">
      <button data-act="pdf">Anderes PDF laden</button>
      <button class="danger" data-act="reset">Alles löschen</button>
    </div>
    <p class="meta">Version 1 · Daten liegen nur auf diesem Gerät.</p>`;
}

function onPanelInput(e) {
  const t = e.target;
  if (panelMode === 'edit') {
    const c = getCue(selectedId);
    if (!c) return;
    if (t.dataset.k) c[t.dataset.k] = t.value;
    else if (t.dataset.f) c.values[t.dataset.f] = t.value;
    else if (t.dataset.a) {
      const L = c.light[t.dataset.a] || (c.light[t.dataset.a] = { color: DEFAULT_LIGHT.color, level: 0 });
      if (t.dataset.p === 'color') L.color = safeColor(t.value);
      else {
        L.level = clamp(Math.round(Number(t.value)), 0, 100);
        const v = t.parentElement.querySelector('.val');
        if (v) v.textContent = L.level + ' %';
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
    } else if (k === 'aname') {
      const a = S.areas.find((x) => x.id === t.dataset.id);
      if (a) a.name = t.value;
    } else if (k === 'invert') { S.invertPdf = t.checked; applyDisplay(); }
    else if (k === 'red') { S.red = t.checked; applyDisplay(); }
    else if (k === 'dim') { S.dim = Number(t.value); applyDisplay(); }
    else return;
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
    case 'open': { const x = getCue(b.dataset.id); if (x) { openEdit(x.id); scrollToCue(x); } break; }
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
      if (c && confirm(`${T()} ${c.number} wirklich löschen?`)) {
        state.cues = state.cues.filter((x) => x.id !== c.id);
        save();
        closePanel();
      }
      break;
    case 'addfield': S.fields.push({ id: uid(), name: 'Neues Feld', type: 'text' }); save(); renderPanel(); break;
    case 'delfield': {
      const f = S.fields.find((x) => x.id === b.dataset.id);
      const used = state.cues.some((x) => (x.values[b.dataset.id] ?? '') !== '');
      if (f && (!used || confirm(`„${f.name}“ ist schon ausgefüllt. Trotzdem löschen?`))) {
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
      if (a && confirm(`Bereich „${a.name}“ löschen? Die Licht-Werte dafür gehen in allen ${T()}s verloren.`)) {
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
      if (!state.cues.length || confirm(`Anderes PDF laden? Deine ${T()}s bleiben, hängen aber an denselben Seiten und Stellen. Passt nur, wenn das neue PDF gleich aufgebaut ist.`)) $('#pdfInput').click();
      break;
    case 'reset':
      if (confirm('Wirklich alles löschen, inklusive PDF? Ohne Sicherung ist das weg.') && confirm('Ganz sicher?')) {
        await DB.del('pdf');
        state = defaultState();
        await flush();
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
  if (b.dataset.wact === 'pdf') $('#pdfInput').click();
  else $('#importInput').click();
});

function updateLabels() {
  $('#btnPlace').textContent = `+ ${T()} setzen`;
}

function showWelcome() {
  document.body.classList.add('nopdf');
  viewer.classList.add('hidden');
  $('#welcome').classList.remove('hidden');
  $('#docname').textContent = '';
}

$('#pdfInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const buf = await f.arrayBuffer();
  const prevName = state.pdfName;
  state.pdfName = f.name;
  if (await openPdf(buf)) {
    await DB.set('pdf', buf);
    await flush();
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
  if (state.cues.length && !confirm('Sicherung laden? Das ersetzt alles, was gerade auf diesem Gerät ist.')) return;
  state = normalize(data.state);
  updateLabels();
  applyDisplay();
  closePanel();
  if (data.pdf) {
    const buf = await (await fetch('data:application/pdf;base64,' + data.pdf)).arrayBuffer();
    await DB.set('pdf', buf);
    await flush();
    await openPdf(buf);
  } else {
    await flush();
    const buf = await DB.get('pdf');
    if (buf) await openPdf(buf);
    else { showWelcome(); toast('Sicherung ohne PDF geladen. Bitte das Skript laden.'); return; }
  }
  toast('Sicherung geladen.');
});

function printList() {
  const S = state.settings;
  const s = sorted();
  $('#print').innerHTML = `
    <h1>${esc(T())}-Liste</h1>
    <p>${esc(state.pdfName)} · Stand ${new Date().toLocaleString('de-DE')} · ${s.length} Einträge</p>
    <table><thead><tr><th>Nr.</th><th>S.</th><th>Stichwort</th>${S.fields.map((f) => `<th>${esc(f.name)}</th>`).join('')}<th>Licht</th><th>Notiz</th></tr></thead>
    <tbody>${s.map((c) => `<tr><td><b>${esc(c.number)}</b></td><td>${c.page}</td><td>${c.trigger ? `<i>${esc(c.trigger)}</i><br>` : ''}${esc(c.cue)}</td>
      ${S.fields.map((f) => `<td>${esc(c.values[f.id])}</td>`).join('')}
      <td>${S.areas.map((a) => { const L = c.light[a.id]; return L && L.level > 0 ? `<span class="sw" style="background:${safeColor(L.color)}"></span>${esc(a.name)} ${L.level} %` : ''; }).filter(Boolean).join('<br>') || 'aus'}</td>
      <td>${esc(c.note)}</td></tr>`).join('')}</tbody></table>`;
  window.print();
}

// ---------- Darstellung ----------
function applyDisplay() {
  const S = state.settings;
  document.body.classList.toggle('invert', !!S.invertPdf);
  $('#redfilter').style.display = S.red ? 'block' : 'none';
  $('#dimmer').style.opacity = String(clamp(Number(S.dim) || 0, 0, 80) / 100);
}

// ---------- Show-Modus ----------
const show = { on: false, idx: -1, start: 0, timer: null, wake: null, lastGo: 0, script: true };
const showpanel = $('#showpanel');

function startShow() {
  if (!state.cues.length) return toast(`Noch keine ${T()}s eingetragen.`);
  stopPlacing();
  if (panelMode) closePanel();
  show.on = true;
  show.idx = -1;
  show.start = Date.now();
  document.body.classList.add('showing');
  document.body.classList.toggle('noscript', !show.script);
  showpanel.classList.remove('hidden');
  requestWake();
  show.timer = setInterval(updateClock, 1000);
  renderShow();
  relayoutSoon();
  setTimeout(() => { const s = sorted(); if (s[0] && show.script) scrollToCue(s[0]); }, 300);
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
  if (w) w.textContent = show.wake ? 'Bildschirm bleibt an' : 'Auto-Sperre am Gerät ausschalten!';
}
function updateClock() {
  const el = $('#clock');
  if (!el) return;
  const s = Math.floor((Date.now() - show.start) / 1000);
  el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function go(d) {
  const now = Date.now();
  if (now - show.lastGo < 350) return; // gegen versehentliches Doppeltippen
  show.lastGo = now;
  show.idx = clamp(show.idx + d, -1, sorted().length - 1);
  renderShow();
}
function jumpTo(id) {
  const i = sorted().findIndex((c) => c.id === id);
  if (i < 0) return;
  show.idx = i - 1;
  renderShow();
  toast(`${T()} ${getCue(id).number} ist jetzt als Nächstes dran.`);
}

function fieldsHTML(c) {
  return state.settings.fields
    .filter((f) => String(c.values[f.id] ?? '').trim() !== '')
    .map((f) => `<div class="kv"><span>${esc(f.name)}</span><b>${esc(c.values[f.id])}</b></div>`).join('');
}

function renderShow() {
  const s = sorted();
  const n = s.length;
  const cur = s[show.idx];
  const nxt = s[show.idx + 1];
  showpanel.innerHTML = `
    <div class="showtop">
      <span class="clock" id="clock">0:00</span>
      <span class="wake" id="wake"></span>
      <span class="grow"></span>
      <button data-sact="red" class="${state.settings.red ? 'on' : ''}">Rot</button>
      <button data-sact="script" class="${show.script ? 'on' : ''}">Skript</button>
      <button data-sact="exit">Beenden</button>
    </div>
    <div class="nextbox">
      <div class="lbl">Als Nächstes${nxt ? ` · ${show.idx + 2} von ${n}` : ''}</div>
      ${nxt ? `
        <div class="nexthead"><span class="bignum">${esc(nxt.number)}</span>${nxt.trigger ? `<span class="badge">${esc(nxt.trigger)}</span>` : ''}</div>
        <div class="cuetext">${esc(nxt.cue) || '<span class="muted">kein Stichwort eingetragen</span>'}</div>
        ${fieldsHTML(nxt)}
        ${stageHTML(nxt)}
        ${nxt.note ? `<div class="note">${esc(nxt.note)}</div>` : ''}`
        : `<div class="cuetext muted">Ende. Das war der letzte ${esc(T())}.</div>`}
    </div>
    <div class="nowbox">
      <div class="lbl">Jetzt</div>
      ${cur
        ? `<div class="nowrow"><b>${esc(T())} ${esc(cur.number)}</b> <span class="muted">${esc(cur.cue)}</span></div>${stageHTML(cur, 'small')}`
        : `<div class="muted">Noch nichts gefahren.</div>`}
    </div>
    <div class="showbtns">
      <button class="back" data-sact="back" ${show.idx < 0 ? 'disabled' : ''}>◀ Zurück</button>
      <button class="go" data-sact="go" ${nxt ? '' : 'disabled'}>GO</button>
    </div>
    <div class="keys">GO drücken, sobald du den nächsten ${esc(T())} am Pult gefahren hast · Leertaste oder → = GO, ← = zurück · Marker im Skript antippen = dorthin springen</div>`;
  updateClock();
  updateWake();
  renderMarkers();
  const target = nxt || cur;
  if (target && show.script) scrollToCue(target);
}

showpanel.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sact]');
  if (!b) return;
  b.blur();
  const a = b.dataset.sact;
  if (a === 'go') go(1);
  else if (a === 'back') go(-1);
  else if (a === 'red') { state.settings.red = !state.settings.red; applyDisplay(); save(); b.classList.toggle('on', state.settings.red); }
  else if (a === 'script') {
    show.script = !show.script;
    document.body.classList.toggle('noscript', !show.script);
    b.classList.toggle('on', show.script);
    relayoutSoon();
  } else if (a === 'exit') { if (confirm('Show beenden?')) stopShow(); }
});

document.addEventListener('keydown', (e) => {
  if (!show.on) {
    if (e.key === 'Escape' && placing) stopPlacing();
    return;
  }
  if (e.target.matches && e.target.matches('input, textarea, select')) return;
  // Bluetooth-Klicker und Fußpedale schicken meist Pfeiltasten oder Bild auf/ab.
  if ([' ', 'Enter', 'ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key)) { e.preventDefault(); go(1); }
  else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); go(-1); }
});

// ---------- Start ----------
(async function init() {
  try {
    state = normalize(await DB.get('state'));
  } catch (e) {
    console.error(e);
    toast('Gespeicherte Daten ließen sich nicht lesen.');
  }
  updateLabels();
  applyDisplay();
  let buf = null;
  try { buf = await DB.get('pdf'); } catch (e) { console.error(e); }
  if (buf) await openPdf(buf);
  else showWelcome();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
