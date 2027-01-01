/* global icon, iconText, plainText, marked, DOMPurify, api, I18N, stripEmoji, mathProtect, mathRestore, mathTextHtml, V3, Reading, Shelf3d */
'use strict';

// `api` is provided by preload.js (window.api), `I18N` by i18n.js
const NO_CONTENT = '_(No study content on these pages.)_';

const S = {
  info: null,
  settings: null,
  ai: null, // status from the main process
  dl: {}, // model id -> { done, total } while downloading
  aiLoading: false,
  lang: 'tr',
  docs: [],
  adding: [], // [{ file, name, done, total }]
  currentId: null,
  doc: null, // { meta, notes, quizzes, busy }
  tab: 'read', // read, notes or test
  tabs: {}, // doc id -> the tab used last
  readAt: null, // page the PDF is to be opened at, from a link in the notes or in a test
  openQuizId: null,
  quizProgress: null,
  notesForm: null,
  quizForm: null,
  quizError: '',
  run: null, // { docId, startDone, elapsed, counts } for the time-left guess
  estSeconds: 0,
  settingsRefresh: null,
  search: '',
  shelf: null, // library overview: docs with notes status
  place: 0, // goes up whenever something is opened
  nbPos: {}, // doc id -> page the notebook was open at
  nbPlace: {}, // doc id -> the same as a place in the notes, left behind by the notebook in 3D (nbPlaceOf)
  scroll: {}, // doc id + tab -> how far it was scrolled
};

// ---------- texts ----------
function t(key, vars) {
  const dict = I18N[S.lang] || I18N.tr;
  let s = dict[key];
  if (s === undefined) s = I18N.en[key];
  if (s === undefined) return key;
  if (typeof s !== 'string') return s;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  return s;
}
function pagesText(n) { return n === 1 ? t('page1') : t('pages', { n }); }
function errText(code, detail) {
  if (!code) return t('err_error', { detail: detail || '' });
  const key = 'err_' + code;
  const dict = I18N[S.lang] || I18N.tr;
  if (dict[key] !== undefined) return t(key);
  return t('err_error', { detail: detail || code });
}
function fmtTime(sec) {
  sec = Math.max(0, sec || 0);
  if (sec < 60) return t('lessMinute');
  let min = Math.round(sec / 60);
  if (min > 15) min = Math.round(min / 5) * 5;
  const hrs = Math.floor(min / 60);
  const rest = min % 60;
  if (S.lang === 'tr') {
    if (!hrs) return `${min} dakika`;
    return rest ? `${hrs} saat ${rest} dakika` : `${hrs} saat`;
  }
  if (!hrs) return `${min} minute${min === 1 ? '' : 's'}`;
  const hp = `${hrs} hour${hrs === 1 ? '' : 's'}`;
  return rest ? `${hp} ${rest} min` : hp;
}
function fmtGB(bytes) {
  return (bytes / 1e9).toLocaleString(S.lang === 'tr' ? 'tr-TR' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + ' GB';
}
function fmtDate(ts) {
  return new Date(ts).toLocaleString(S.lang === 'tr' ? 'tr-TR' : undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function pctStr(n) { return S.lang === 'tr' ? `%${n}` : `${n}%`; }
function langLabel(l) { return l[S.lang] || l.en || l.id; }

// ---------- small helpers ----------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    if (c instanceof Node) el.append(c);
    else el.append(...iconText(String(c)));
  }
  return el;
}
const $ = (sel, root = document) => root.querySelector(sel);

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

marked.setOptions({ gfm: true, breaks: false });
// Notes never need raw HTML: show any HTML in the AI's answer as plain text instead of running it.
marked.use({ renderer: { html(token) { const text = esc(token.text || token.raw || ''); return token.block ? `<p>${text}</p>\n` : text; } } });
function mdToHtml(md) {
  // formulas are taken out first, so Markdown can't eat their backslashes, and drawn at the end
  let src = stripEmoji(String(md || ''));
  // a whole answer wrapped in a ```markdown block would show as raw text: unwrap it
  const fenced = src.match(/^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
  if (fenced) src = fenced[1];
  // "###Heading" (no space) is not a heading in Markdown, but the AI means one
  src = src.replace(/^( {0,3})(#{2,6})(?=[^\s#])/gm, '$1$2 ');
  const { text, list } = mathProtect(src);
  const clean = DOMPurify.sanitize(marked.parse(text), { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'img', 'form', 'input'], FORBID_ATTR: ['style'] });
  return mathRestore(clean, list);
}
function mt(text) { return h('span', { html: mathTextHtml(text) }); }
function mdEl(md, cls = '') {
  return h('div', { class: 'md ' + cls, html: mdToHtml(md) });
}

function toast(text, kind = '') {
  const el = h('div', { class: 'toast ' + kind }, text);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 9000 : 4500);
}

async function call(promise, { quiet = false } = {}) {
  let r;
  try { r = await promise; } catch (e) { r = { ok: false, error: String(e && e.message || e), code: 'error' }; }
  if (!r || !r.ok) {
    const code = r && r.code;
    const msg = errText(code, r && r.error);
    if (!quiet) toast(msg, 'bad');
    return { failed: true, error: msg, code, raw: (r && r.error) || '' };
  }
  return { value: r.value };
}

function debounce(fn, ms) {
  let tm; return (...a) => { clearTimeout(tm); tm = setTimeout(() => fn(...a), ms); };
}

// ---------- modal ----------
function openModal(build, onClose) {
  const root = $('#modalRoot');
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } });
  const box = h('div', { class: 'modal', role: 'dialog' });
  back.append(box);
  root.innerHTML = '';
  root.append(back);
  build(box, close);
  const first = box.querySelector('input, select, textarea, button.primary');
  if (first) first.focus();
  return close;
}

function confirmBox(title, text, okLabel, danger = false) {
  return new Promise((resolve) => {
    openModal((box, close) => {
      const done = (v) => { close(); resolve(v); };
      box.append(
        h('h2', null, title),
        h('p', { class: 'muted', style: 'line-height:1.5' }, text),
        h('div', { class: 'm-actions' },
          h('button', { class: 'btn', onclick: () => done(false) }, t('cancelBtn')),
          h('button', { class: 'btn primary' + (danger ? ' danger-bg' : ''), onclick: () => done(true) }, okLabel || t('ok'))),
      );
    });
  });
}

function promptBox(title, label, value, okLabel) {
  return new Promise((resolve) => {
    openModal((box, close) => {
      const input = h('input', { type: 'text', value: value || '', style: 'width:100%' });
      const done = (v) => { close(); resolve(v); };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value); });
      box.append(
        h('h2', null, title),
        h('div', { class: 'field', style: 'margin-top:12px' }, h('label', null, label), input),
        h('div', { class: 'm-actions' },
          h('button', { class: 'btn', onclick: () => done(null) }, t('cancelBtn')),
          h('button', { class: 'btn primary', onclick: () => done(input.value) }, okLabel || t('save'))),
      );
      setTimeout(() => { input.focus(); input.select(); }, 0);
    });
  });
}

// ---------- the AI (model download and status) ----------
function modelIds() { return S.ai ? Object.keys(S.ai.models) : []; }
function chosenModel() { return S.ai ? S.ai.chosen : ''; }
function aiReady() { const m = S.ai && S.ai.models[chosenModel()]; return !!(m && m.downloaded); }
function modelName(id) { return modelIds().indexOf(id) <= 0 ? t('modelBig') : t('modelSmall'); }
function modelDesc(id) { return modelIds().indexOf(id) <= 0 ? t('modelBigD') : t('modelSmallD'); }

async function refreshAi() {
  const r = await call(api.ai.status(), { quiet: true });
  if (r.failed) return;
  S.ai = r.value;
  for (const [id, m] of Object.entries(S.ai.models)) {
    if (m.downloading && !S.dl[id]) S.dl[id] = { done: m.done, total: m.bytes };
    if (!m.downloading && S.dl[id]) delete S.dl[id];
  }
}

async function startDownload(id) {
  if (!S.ai || S.dl[id]) return;
  const m = S.ai.models[id];
  S.dl[id] = { done: 0, total: m ? m.bytes : 0 };
  renderAiWidget();
  updateDlBars(id);
  if (S.settingsRefresh) S.settingsRefresh();
  if (!S.doc) render();
  await call(api.ai.download(id), { quiet: true }); // the result arrives as 'ai:download' events
}

function dlPercent(id) {
  const d = S.dl[id];
  return d && d.total ? Math.floor((d.done / d.total) * 100) : 0;
}

/** A progress bar that follows a model download. */
function dlBar(id) {
  const el = h('div', { class: 'dl-box', 'data-dl': id });
  fillDlBar(el, id);
  return el;
}
function fillDlBar(el, id) {
  const d = S.dl[id];
  el.innerHTML = '';
  if (!d) return;
  el.append(
    h('div', { class: 'small', style: 'display:flex;gap:10px;align-items:center' },
      h('span', { style: 'flex:1' }, t('downloadingAi', { done: fmtGB(d.done), total: fmtGB(d.total) }) + ` (${pctStr(dlPercent(id))})`),
      h('button', { class: 'btn small', onclick: () => api.ai.cancelDownload(id) }, t('cancel'))),
    h('div', { class: 'progress' }, h('div', { style: `width:${Math.max(2, dlPercent(id))}%` })));
}
function updateDlBars(id) {
  document.querySelectorAll(`[data-dl="${id}"]`).forEach((el) => fillDlBar(el, id));
}

function renderAiWidget() {
  const box = $('#aiStatus');
  if (!box) return;
  box.innerHTML = '';
  if (!S.ai) return;
  const id = chosenModel();
  if (S.dl[id]) {
    const p = dlPercent(id);
    box.append(h('div', { class: 'ai-line' }, h('span', { class: 'dot' }), t('aiDownloading', { p })),
      h('div', { class: 'progress' }, h('div', { style: `width:${Math.max(2, p)}%` })));
  } else if (aiReady()) {
    box.append(h('div', { class: 'ai-line ok' }, icon('led'), t('aiReady')));
  } else {
    box.append(h('div', { class: 'ai-line warn' }, icon('led'), t('aiNotInstalled'),
      h('button', { class: 'btn small primary', style: 'margin-left:auto', onclick: () => startDownload(id) }, t('install'))));
  }
}

/** Returns true (and offers the download) when the AI is not on this computer yet. */
async function needAi() {
  if (aiReady()) return false;
  const id = chosenModel();
  if (S.dl[id]) { toast(t('aiDownloading', { p: dlPercent(id) })); return true; }
  const size = fmtGB(S.ai.models[id].bytes);
  const ok = await confirmBox(t('aiNotInstalled'), t('needAiBanner') + ' ' + t('aiOnce', { size }), t('downloadAi', { size }));
  if (ok) startDownload(id);
  return true;
}

// ---------- settings ----------
function openSettings() {
  const pending = {
    uiLang: S.lang,
    language: S.settings.language || 'auto',
    model: chosenModel(),
    view3d: V3.on,
  };
  openModal((box, close) => {
    const fill = () => {
      box.innerHTML = '';
      const uiSel = h('select', { onchange: () => { pending.uiLang = uiSel.value; } },
        h('option', { value: 'tr', selected: pending.uiLang === 'tr' }, 'Türkçe'),
        h('option', { value: 'en', selected: pending.uiLang === 'en' }, 'English'));
      const langSel = h('select', { onchange: () => { pending.language = langSel.value; } },
        S.info.languages.map((l) => h('option', { value: l.id, selected: l.id === pending.language }, langLabel(l))));
      const rows = h('div', { class: 'model-list' });
      for (const id of modelIds()) {
        const m = S.ai.models[id];
        const radio = h('input', { type: 'radio', name: 'model', value: id, checked: pending.model === id });
        radio.addEventListener('change', () => { pending.model = id; });
        let state;
        if (S.dl[id]) state = dlBar(id);
        else if (m.downloaded) {
          state = h('div', { class: 'small', style: 'display:flex;gap:8px;align-items:center' },
            h('span', { class: 'good-text' }, t('downloaded')),
            S.ai.loaded === id ? h('span', { class: 'badge' }, t('inUse')) : null,
            h('button', {
              class: 'btn ghost small danger', onclick: async () => {
                const ok = await confirmBox(t('deleteModel') + ': ' + modelName(id), fmtGB(m.bytes), t('deleteModel'), true);
                // confirmBox replaced this modal; open settings again afterwards
                if (ok) { const r = await call(api.ai.remove(id)); if (!r.failed) await refreshAi(); }
                renderAiWidget();
                openSettings();
              },
            }, t('deleteModel')));
        } else {
          state = h('div', { class: 'small', style: 'display:flex;gap:8px;align-items:center' },
            h('span', { class: 'muted' }, t('notDownloaded')),
            h('button', { class: 'btn small', onclick: () => startDownload(id) }, t('download')));
        }
        rows.append(h('label', { class: 'model-row' + (pending.model === id ? ' on' : '') },
          radio,
          h('div', { style: 'flex:1' },
            h('div', { class: 'm-name' }, modelName(id), h('span', { class: 'muted small' }, ' · ' + fmtGB(m.bytes))),
            h('div', { class: 'muted small' }, modelDesc(id)),
            h('div', { style: 'margin-top:6px' }, state))));
      }
      const sw = h('button', { type: 'button', class: 'rd-3d switch-3d', role: 'switch', 'aria-checked': String(pending.view3d), 'aria-disabled': String(!V3.possible),
        'aria-labelledby': 'set3d', 'aria-describedby': 'set3dText', onclick: () => {
          if (V3.possible) pending.view3d = !pending.view3d;
          sw.setAttribute('aria-checked', String(pending.view3d));
        } }, h('i'));
      box.append(
        h('h2', null, t('settingsTitle')),
        h('p', { class: 'muted', style: 'margin:0 0 16px;line-height:1.5' }, t('freeNote')),
        h('div', { class: 'form-row' },
          h('div', { class: 'field', style: 'flex:1' }, h('label', null, t('uiLanguage')), uiSel),
          h('div', { class: 'field', style: 'flex:1' }, h('label', null, t('defaultLang')), langSel)),
        h('div', { class: 'set-3d' },
          h('div', null,
            h('div', { class: 'field-label', id: 'set3d' }, t('v3_setting')),
            h('div', { class: 'hint', id: 'set3dText' }, V3.possible ? t('v3_settingText') : V3.reason)),
          sw),
        h('div', { class: 'field', style: 'margin-top:8px' },
          h('div', { class: 'field-label' }, t('aiModel')),
          rows,
          h('div', { class: 'hint' }, t('ram', { gb: S.ai.ramGB }))),
        h('div', { class: 'm-actions' },
          h('button', { class: 'btn', onclick: close }, t('cancelBtn')),
          h('button', {
            class: 'btn primary',
            onclick: async () => {
              const r = await call(api.settings.save({ uiLang: pending.uiLang, language: pending.language, model: pending.model }));
              if (r.failed) return;
              S.settings = r.value;
              S.lang = pending.uiLang;
              S.notesForm = null; S.quizForm = null;
              await refreshAi();
              close();
              applyStaticTexts();
              toast(t('settingsSaved'), 'good');
              render();
              if (pending.view3d !== V3.on) V3.press(pending.view3d);
            },
          }, t('save'))),
      );
    };
    S.settingsRefresh = fill;
    fill();
  }, () => { S.settingsRefresh = null; });
}

// ---------- library ----------
async function loadDocs() {
  const r = await call(api.library.list());
  if (!r.failed) S.docs = r.value;
  renderSidebar();
}

async function addFiles(paths) {
  const pdfs = paths.filter((p) => p && /\.pdf$/i.test(p));
  if (paths.length && !pdfs.length) { toast(t('err_not_pdf'), 'bad'); return; }
  const several = pdfs.length > 1;
  if (several && S.doc) openLibrary();
  const place = S.place;
  const asking = () => $('#modalRoot').children.length > 0; // a question about the open book is waiting for its answer
  const added = [];
  for (const file of pdfs) {
    const name = file.split(/[\\/]/).pop().replace(/\.pdf$/i, '');
    const item = { file, name, done: 0, total: 0 };
    S.adding.push(item);
    renderSidebar();
    const r = await call(api.library.add(file), { quiet: true });
    S.adding = S.adding.filter((a) => a !== item);
    if (r.failed) {
      toast(t('addFailed', { name, why: r.error + (r.code === 'failed' && r.raw ? ` (${r.raw})` : '') }), 'bad');
      renderSidebar();
      continue;
    }
    added.push(r.value);
    await loadDocs();
    if (!several || S.doc) continue;
    if (Shelf3d.on) Shelf3d.added(r.value.id); else render();
  }
  if (added.length > 1) toast(t('addedMany', { n: added.length }), 'good');
  if (added.length !== 1) return;
  // the book opens at once, unless something else was opened while a big file was being read
  const [doc] = added;
  if (!several && S.place === place && !asking()) await openDoc(doc.id, { tab: 'read' }); else if (!S.doc) render();
  const poor = doc.chars < doc.numPages * 100;
  toast(t(poor ? 'addedScanned' : 'added', { name: doc.name }), 'good');
}

async function pickFiles() {
  const r = await call(api.library.pick());
  if (!r.failed && r.value.length) addFiles(r.value);
}

// Answers live in the window first and reach the disk a moment later. When a document is
// read again from the disk, keep the tests that are already open here, so answers given in
// the last moment are not replaced by an older copy.
function keepLiveQuizzes(fresh) {
  if (!S.doc || !fresh || S.doc.meta.id !== fresh.meta.id) return fresh;
  const live = new Map(S.doc.quizzes.map((q) => [q.id, q]));
  fresh.quizzes = fresh.quizzes.map((q) => live.get(q.id) || q);
  return fresh;
}

/** The tab a document opens with: the book while there are no notes, then the one used last. */
function tabFor(id, notes = (S.shelf || []).some((d) => d.id === id && d.notes)) {
  return notes ? S.tabs[id] || 'notes' : 'read';
}

function rememberTabs() { localStorage.setItem('tabs', JSON.stringify(S.tabs)); }

function setTab(tab) {
  if (S.tab !== 'read') S.scroll[S.currentId + S.tab] = $('#main').scrollTop;
  S.tab = tab;
  S.tabs[S.currentId] = tab;
  rememberTabs();
  render();
  $('#main').scrollTop = S.scroll[S.currentId + tab] || 0;
}

async function openDoc(id, { tab = null } = {}) {
  const place = ++S.place;
  await flushQuizSaves(); // or a test would come back without the last answer
  const r = await call(api.library.get(id));
  if (r.failed || place !== S.place) return;
  if (!r.value) { toast(t('err_not_found'), 'bad'); await loadDocs(); S.currentId = null; S.doc = null; render(); return; }
  if (S.currentId !== id) {
    S.openQuizId = null; S.quizProgress = null; S.notesForm = null; S.quizForm = null; S.quizError = ''; S.readAt = null;
    S.tab = tab || tabFor(id, !!r.value.notes);
  } else if (tab) S.tab = tab;
  S.currentId = id;
  S.doc = keepLiveQuizzes(r.value);
  render();
  $('#main').scrollTop = 0;
}

function openLibrary() {
  S.place++;
  if (Reading.id) Shelf3d.comingBack(Reading.id);
  S.currentId = null; S.doc = null; S.openQuizId = null;
  render();
  $('#main').scrollTop = 0;
}

/** Opens the PDF of this document at a page: links in the notes and in a corrected test. */
function readPage(page) {
  S.readAt = page;
  setTab('read');
}

async function refreshDoc() {
  if (!S.currentId) return;
  const id = S.currentId;
  const r = await call(api.library.get(id), { quiet: true });
  if (!r.failed && r.value && S.currentId === id) { S.doc = keepLiveQuizzes(r.value); render(); }
}

// ---------- rendering ----------
function applyStaticTexts() {
  document.documentElement.lang = S.lang;
  $('.brand-sub').textContent = t('brandSub');
  $('#addBtn').replaceChildren(...iconText(t('addPdf')));
  $('.side-label').textContent = t('myDocs');
  $('#settingsBtn').title = t('settingsTitle');
  $('#settingsBtn').replaceChildren(icon('gear'));
  $('.s-ico').replaceChildren(icon('search'));
  $('#searchInput').placeholder = t('search');
  $('#searchKbd').textContent = navigator.platform && /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  $('#dropOverlay > div').textContent = t('dropOverlay');
  applyThemeButton();
}

// ---------- light / dark ----------
function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
function applyThemeButton() {
  const b = $('#themeBtn');
  b.replaceChildren(icon(isDark() ? 'sun' : 'moon'));
  b.title = isDark() ? t('themeLight') : t('themeDark');
}
function toggleTheme() {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  applyThemeButton();
  Reading.setTheme();
  Shelf3d.setNight();
}

function matches(name) {
  const q = S.search.trim().toLocaleLowerCase(S.lang === 'tr' ? 'tr-TR' : 'en-US');
  return !q || String(name).toLocaleLowerCase(S.lang === 'tr' ? 'tr-TR' : 'en-US').includes(q);
}

function render() {
  renderSidebar();
  renderAiWidget();
  const main = $('#main');
  const scroll = main.scrollTop;
  // the open book and the 3D bookcase are not drawn again, they only take what is new
  if (Reading.wanted) { Shelf3d.close(); Reading.show(); return; }
  Reading.close();
  if (!S.doc && S.docs.length && V3.on) { Shelf3d.show(); main.scrollTop = scroll; return; }
  Shelf3d.close();
  // someone typing an answer must not lose the cursor when the page is drawn again
  const act = document.activeElement;
  const typing = act && act.dataset && act.dataset.answer && main.contains(act)
    ? { key: act.dataset.answer, start: act.selectionStart, end: act.selectionEnd } : null;
  main.innerHTML = '';
  if (!aiReady() && !S.docs.length && !S.adding.length) main.append(renderWelcome());
  else if (!S.doc && !S.docs.length) main.append(renderEmpty());
  else if (!S.doc) main.append(renderLibrary());
  else main.append(renderDoc());
  main.scrollTop = scroll;
  if (typing) {
    const el = main.querySelector(`[data-answer="${CSS.escape(typing.key)}"]`);
    if (el && !el.disabled) {
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(typing.start, typing.end); } catch { /* ignore */ }
    }
  }
}

function renderSidebar() {
  const list = $('#docList');
  list.innerHTML = '';
  const lib = $('#libBtn');
  lib.className = 'nav-item' + (!S.doc ? ' active' : '');
  lib.innerHTML = '';
  lib.append(...iconText(t('library')), h('span', { class: 'count' }, S.docs.length));
  for (const a of S.adding) {
    list.append(h('div', { class: 'doc-item adding' },
      h('div', { class: 't' }, a.name),
      h('div', { class: 's' }, h('span', { class: 'dot' }), a.total ? t('readingPage', { done: a.done, total: a.total }) : t('opening'))));
  }
  for (const d of S.docs) {
    if (!matches(d.name)) continue;
    list.append(h('button', {
      class: 'doc-item' + (d.id === S.currentId ? ' active' : ''), title: d.name,
      onclick: () => openDoc(d.id),
    }, h('span', { class: 'spine', style: `--c:${coverColor(d.id)}` }),
    h('span', { class: 'di' }, h('span', { class: 't' }, d.name), h('span', { class: 's' }, pagesText(d.numPages)))));
  }
  if (!S.docs.length && !S.adding.length) list.append(h('div', { class: 'side-empty' }, t('noDocs')));
}

/** The first screen: reading needs nothing, notes need the AI. Neither has to wait for the other. */
function renderWelcome() {
  const id = chosenModel();
  const size = fmtGB(S.ai.models[id].bytes);
  const way = (ic, title, text, action) => h('section', { class: 'way' }, h('div', { class: 'way-ic' }, icon(ic)), h('h2', null, title), h('p', null, text), action);
  return h('div', { class: 'page' },
    h('div', { class: 'hero' },
      h('div', { class: 'big-emoji' }, icon('shelf')),
      h('h1', null, t('welcomeTitle')),
      h('p', null, t('welcomeText'))),
    h('div', { class: 'ways' },
      way('open', t('wayRead'), t('wayReadText'), h('button', { class: 'btn primary big', onclick: pickFiles }, t('addPdf'))),
      way('hand', t('wayNotes'), t('wayNotesText', { size }), S.dl[id] ? dlBar(id) : h('button', { class: 'btn primary big', onclick: () => startDownload(id) }, t('downloadAi', { size })))),
    h('p', { class: 'ways-note' }, t('waysNote')));
}

function aiBanner() {
  if (aiReady() || !S.ai) return null;
  const id = chosenModel();
  if (S.dl[id]) return h('div', { class: 'banner info', style: 'display:block' }, dlBar(id));
  const size = fmtGB(S.ai.models[id].bytes);
  return h('div', { class: 'banner warn' },
    h('div', { class: 'b-text' }, t('needAiBanner')),
    h('button', { class: 'btn small primary', onclick: () => startDownload(id) }, t('downloadAi', { size })));
}

function renderEmpty() {
  return h('div', { class: 'page' },
    aiBanner(),
    h('div', { class: 'hero' },
      h('div', { class: 'big-emoji' }, icon('pdf')),
      h('h1', null, S.docs.length ? t('chooseTitle') : t('emptyTitle')),
      h('p', null, S.docs.length ? t('chooseText') : t('emptyText'))),
    h('div', { class: 'dropzone', onclick: pickFiles },
      h('div', { style: 'font-size:34px' }, icon('down')),
      h('div', { style: 'font-size:17px;font-weight:700;margin-top:6px' }, t('dropHere')),
      h('div', { class: 'muted', style: 'margin-top:4px' }, t('dropMany'))));
}

/** The 3D switch of the library. The reader has its own in its strip of tools. */
function switch3d() {
  const b = h('button', { class: 'rd-3d switch-3d', role: 'switch', 'aria-checked': String(V3.on), 'aria-disabled': String(!V3.possible), 'aria-label': t('v3_setting'),
    title: V3.possible ? t('v3_settingText') : V3.reason, onclick: async () => {
      b.setAttribute('aria-busy', 'true');
      await V3.press(!V3.on);
      b.removeAttribute('aria-busy');
      const next = $('.lib-head .switch-3d');
      if (next && document.activeElement === document.body) next.focus({ focusVisible: false }); // the header was drawn again
    } }, h('span', null, '3D'), h('i'));
  return b;
}

function libHead() {
  const none = S.search.trim() && !S.docs.some((d) => matches(d.name));
  return h('div', { class: 'lib-head' },
    h('div', null,
      h('h1', null, t('libraryTitle'), h('span', { class: 'lib-squiggle', html: '<svg viewBox="0 0 200 22" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"><path d="M4 12 q12 -12 24 0 t24 0 t24 0 t24 0 t24 0 t24 0 t24 0 t24 0"/></svg>' })),
      h('p', null, none && V3.on ? t('noResults') : t('librarySub'))),
    switch3d());
}

function renderLibrary() {
  const grid = h('div', { class: 'shelf', id: 'shelf' });
  const page = h('div', { class: 'page lib-page' }, libHead(), grid);
  // draw after the page is in the window, so the shelves know how wide they can be
  requestAnimationFrame(() => fillShelf(grid));
  api.library.shelf().then((r) => { if (r && r.ok) { S.shelf = r.value; if ($('#shelf') === grid) fillShelf(grid); } });
  if (!S.shelfObserver) {
    S.shelfObserver = new ResizeObserver(debounce(() => {
      const g = $('#shelf');
      if (g && !Shelf3d.on && g.dataset.w !== String(g.clientWidth)) fillShelf(g);
    }, 120));
  }
  S.shelfObserver.disconnect();
  S.shelfObserver.observe(grid);
  return page;
}

/** What the small card over a notebook says about it. */
function pillsOf(d) {
  const pills = [h('span', { class: 'pill' }, pagesText(d.numPages))];
  if (d.busy === 'notes') pills.push(h('span', { class: 'pill run' }, t('notesWorking')));
  else if (d.notes && d.notes.status === 'done') pills.push(h('span', { class: 'pill ok' }, t('notesReady')));
  else if (d.notes) pills.push(h('span', { class: 'pill' }, t('partsDone', { done: d.notes.done, total: d.notes.total })));
  else if ('notes' in d) pills.push(h('span', { class: 'pill' }, t('noNotesYet')));
  if (d.quizzes) pills.push(h('span', { class: 'pill' }, t('testsCount', { n: d.quizzes })));
  return pills;
}

function fillShelf(grid) {
  const byId = new Map((S.shelf || []).map((d) => [d.id, d]));
  const docs = S.docs.filter((d) => matches(d.name));
  const items = [];
  docs.forEach((d0, i) => {
    const d = byId.get(d0.id) || d0;
    const pills = pillsOf(d);
    const open = () => openDoc(d.id);
    // every fifth notebook stands face-out, like on a shop shelf
    if (i % 5 === 0) items.push({ kind: 'face', el: faceEl(d, pills, open), w: 158 });
    else items.push({ kind: 'spine', el: spineEl(d, pills, open), w: bookSize(d).w + 3 });
  });
  if (!S.search.trim()) {
    items.push({ kind: 'add', w: 150, el: h('button', { class: 'book-card add-card bk', title: plainText(t('addPdf')), onclick: pickFiles },
      h('span', { class: 'add-nb' }, h('span', { class: 'add-sticky' }, t('newNotebook')))) });
  }
  if (S.search.trim() && !docs.length) {
    grid.innerHTML = '';
    grid.append(h('div', { class: 'muted shelf-none' }, t('noResults')));
    return;
  }
  buildBookcase(grid, items);
}

function docTabs() {
  const { notes, quizzes, busy } = S.doc;
  const notesBadge = busy.notes ? h('span', { class: 'badge' }, t('working')) : (notes && notes.status === 'done' ? h('span', { class: 'badge' }, '✓') : null);
  const testBadge = busy.quiz ? h('span', { class: 'badge' }, t('working')) : (quizzes.length ? h('span', { class: 'badge' }, quizzes.length) : null);
  const tab = (id, text, badge) => h('button', { class: 'tab' + (S.tab === id ? ' active' : ''), onclick: () => { if (S.tab !== id) setTab(id); } }, text, badge);
  return h('div', { class: 'tabs' }, tab('read', t('tabRead')), tab('notes', t('tabNotes'), notesBadge), tab('test', t('tabTest'), testBadge));
}

function renderDoc() {
  const { meta } = S.doc;
  return h('div', { class: 'page wide' },
    h('div', { class: 'doc-head' },
      h('div', null, h('button', { class: 'link small', style: 'margin-bottom:6px', onclick: openLibrary }, t('backToLib')), h('h1', { class: 'title' }, meta.name)),
      h('div', { class: 'head-actions' },
        h('button', { class: 'btn ghost small', onclick: renameDoc }, t('rename')),
        h('button', { class: 'btn ghost small danger', onclick: removeDoc }, t('remove')))),
    h('div', { class: 'doc-sub' }, t('addedOn', { pages: pagesText(meta.numPages), date: fmtDate(meta.addedAt) })),
    aiBanner(),
    docTabs(),
    S.tab === 'notes' ? renderNotesTab() : renderTestTab());
}

// What a question is about is settled before it is asked: another book may be open by the time of the answer.
async function renameDoc() {
  const { id, name: old } = S.doc.meta;
  const name = await promptBox(t('renameTitle'), t('name'), old);
  if (name === null || !name.trim()) return;
  const r = await call(api.library.rename(id, name));
  if (r.failed) return;
  if (S.currentId === id && r.value) S.doc.meta = r.value;
  await loadDocs();
  render();
}

async function removeDoc() {
  const { id, name } = S.doc.meta;
  const ok = await confirmBox(t('removeTitle'), t('removeText', { name }), t('removeOk'), true);
  if (!ok) return;
  S.removing = id; // notes that are being written stop now, and that must not open the book again
  if (Reading.id === id) await Reading.close(); // the book is put away first, its file cannot be deleted while it is open
  const r = await call(api.library.remove(id));
  S.removing = null;
  if (r.failed) { render(); return; }
  Reading.forget(id);
  delete S.tabs[id];
  rememberTabs();
  if (S.currentId === id) { S.place++; S.currentId = null; S.doc = null; }
  await loadDocs();
  render();
}

// ----- page range + options shared by both forms -----
function pageRange(form, onChange) {
  const max = S.doc.meta.numPages;
  const fromI = h('input', { type: 'number', min: 1, max, value: form.from });
  const toI = h('input', { type: 'number', min: 1, max, value: form.to });
  const fix = () => {
    let a = parseInt(fromI.value, 10); let b = parseInt(toI.value, 10);
    if (!Number.isFinite(a)) a = 1; if (!Number.isFinite(b)) b = max;
    a = Math.max(1, Math.min(max, a)); b = Math.max(1, Math.min(max, b));
    if (a > b) [a, b] = [b, a];
    form.from = a; form.to = b;
    fromI.value = a; toI.value = b;
    onChange();
  };
  fromI.addEventListener('change', fix); toI.addEventListener('change', fix);
  return h('div', { class: 'field' },
    h('label', null, t('pagesLabel')),
    h('div', { class: 'range' }, t('from') || null, fromI, t('to'), toI,
      h('button', { class: 'link small', onclick: () => { fromI.value = 1; toI.value = max; fix(); } }, t('all'))),
    h('div', { class: 'hint' }, t('pagesHint', { n: max })));
}

function langSelect(form, onChange) {
  const sel = h('select', { onchange: () => { form.language = sel.value; onChange(); } },
    S.info.languages.map((l) => h('option', { value: l.id, selected: l.id === form.language }, langLabel(l))));
  return h('div', { class: 'field' }, h('label', null, t('language')), sel);
}

// ---------- notes tab ----------
function renderNotesTab() {
  const { notes, busy } = S.doc;
  if (!notes) return h('div', { style: 'max-width:980px' }, renderNotesForm());
  const wrap = h('div');
  const status = renderNotesStatus(notes, busy.notes);
  const isBanner = status.classList.contains('banner');
  if (isBanner) wrap.append(h('div', { style: 'max-width:980px;margin:0 auto' }, status));
  const anyDone = notes.sections.some((s) => s.status === 'done') || (notes.overview && notes.overview.status === 'done' && notes.overview.markdown);
  wrap.append(renderNotebookView(anyDone && !busy.notes ? notesActions() : []));
  if (!isBanner) { status.style.textAlign = 'center'; status.style.marginTop = '6px'; wrap.append(status); }
  if (busy.notes) wrap.append(h('div', { style: 'display:flex;justify-content:center;margin-top:18px' }, renderLive(notes)));
  return wrap;
}

/** While notes are being written: the part the AI is writing right now. */
function renderLive(notes) {
  const box = h('div', { class: 'paper nb-live', id: 'nbLive' });
  const i = notes.sections.findIndex((s) => s.status === 'working');
  if (i < 0) { box.classList.add('hidden'); return box; }
  const s = notes.sections[i];
  box.append(h('div', { class: 'pages-tag' }, icon('hand'), ' ', t('nowWriting', { from: s.from, to: s.to })));
  if (s.markdown) box.append(mdEl(s.markdown));
  else box.append(h('div', { class: 'muted small' }, t('readingTheseP'), h('span', { class: 'typing' }, h('i'), h('i'), h('i'))));
  return box;
}

const relayoutSoon = debounce(() => nbLayout(), 600);

function renderSection(s, i) {
  const el = h('div', { class: 'section ' + s.status, id: 'sec-' + i });
  el.append(h('div', { class: 'pages-tag' }, t('pagesTag', { from: s.from, to: s.to })));
  if (s.status === 'done') {
    el.append(mdEl(s.markdown === NO_CONTENT || !s.markdown ? t('nothingHere') : s.markdown));
  } else if (s.status === 'working') {
    if (s.markdown) el.append(mdEl(s.markdown));
    el.append(h('div', { class: 'muted small' }, s.markdown ? '' : t('readingTheseP'), h('span', { class: 'typing' }, h('i'), h('i'), h('i'))));
  } else if (s.status === 'failed') {
    el.append(h('div', { class: 'placeholder' }, t('partFailed')));
  } else if (s.status === 'skipped') {
    el.append(h('div', { class: 'placeholder' }, t('skippedPart')));
  } else {
    el.append(h('div', { class: 'placeholder' }, t('waiting')));
  }
  return el;
}

function sectionCounts(notes) {
  const c = { total: 0, done: 0, left: 0 };
  for (const s of notes.sections) {
    if (s.status === 'skipped') continue;
    c.total++;
    if (s.status === 'done') c.done++;
    else c.left++;
  }
  return c;
}

/** A rough "time left" from how fast the finished parts went. */
function timeLeft(notes) {
  const c = sectionCounts(notes);
  const run = S.run && S.run.docId === S.currentId ? S.run : null;
  const ovLeft = notes.overview && notes.overview.status !== 'done' ? 0.6 : 0;
  if (run && run.elapsed > 0 && c.done > run.startDone) {
    const per = run.elapsed / (c.done - run.startDone);
    return per * (c.left + ovLeft);
  }
  if (S.estSeconds && c.total) return S.estSeconds * ((c.left + ovLeft) / (c.total + 0.6));
  return 0;
}

function renderNotesStatus(notes, running) {
  const c = sectionCounts(notes);
  if (running) {
    const pct = c.total ? Math.round((c.done / (c.total + 1)) * 100) : 0;
    let label;
    if (S.aiLoading) label = t('preparing');
    else if (c.done < c.total) label = t('writingNotes', { done: c.done, total: c.total });
    else label = t('writingOverview');
    const left = timeLeft(notes);
    return h('div', { class: 'banner info', id: 'notesStatus' },
      h('div', { class: 'b-text' },
        h('div', null, h('b', null, label)),
        h('div', { class: 'small muted' }, left ? (left < 60 ? t('timeLeftShort') : t('timeLeft', { time: fmtTime(left) })) + ' ' : '', t('keepReading')),
        h('div', { class: 'progress' + (S.aiLoading ? ' indeterminate' : '') }, h('div', { style: `width:${Math.max(4, pct)}%` }))),
      h('button', { class: 'btn small', onclick: () => api.notes.cancel(S.currentId) }, t('stop')));
  }
  if (notes.status === 'stopped' || notes.status === 'partial' || notes.status === 'working') {
    return h('div', { class: 'banner warn', id: 'notesStatus' },
      h('div', { class: 'b-text' }, errText(notes.error || 'parts_failed', notes.detail), h('div', { class: 'small' }, t('partsDone', { done: c.done, total: c.total }))),
      h('button', { class: 'btn primary small', onclick: () => startNotes({ mode: 'continue' }) }, t('continue')));
  }
  const skipped = notes.sections.filter((s) => s.status === 'skipped').length;
  return h('div', { class: 'small muted', id: 'notesStatus', style: 'margin-bottom:10px' },
    t('madeWith', { from: notes.settings.from, to: notes.settings.to, detail: (t('detailWord') || {})[notes.settings.detail] || '' }),
    skipped && !c.total ? h('div', { class: 'banner warn', style: 'margin-top:10px' }, h('div', { class: 'b-text' }, t('allScanned'))) : null);
}

function notesSize() { return parseInt(getComputedStyle(document.documentElement).getPropertyValue('--notes-size'), 10) || 16; }

/** Smaller and bigger letters for the notes. */
function sizeButtons() {
  const setSize = (d) => {
    const n = Math.max(12, Math.min(24, notesSize() + d));
    document.documentElement.style.setProperty('--notes-size', n + 'px');
    localStorage.setItem('notesSize', n);
    render();
  };
  return [
    h('button', { class: 'btn ghost small', title: t('smaller'), onclick: () => setSize(-1) }, 'A−'),
    h('button', { class: 'btn ghost small', title: t('bigger'), onclick: () => setSize(1) }, 'A+'),
  ];
}

/** What the reader offers for a notebook in 3D: the same as the toolbar of the flat one. */
function notebookTools() {
  const { from, to, detail } = S.doc.notes.settings;
  return {
    strip: [nbModeButton(), ...sizeButtons()],
    label: t('saveOrCopy'),
    note: plainText(t('madeWith', { from, to, detail: (t('detailWord') || {})[detail] || '' })),
    rows: [['savePdf', exportNotesPdf], ['copyAll', copyNotes], ['saveText', saveMarkdown], ['newNotes', redoNotes]].map(([key, run]) => ({ label: t(key), run })),
  };
}

function notesActions() {
  return [
    ...sizeButtons(),
    h('div', { class: 'spacer' }),
    h('button', { class: 'btn small', onclick: exportNotesPdf }, t('savePdf')),
    h('button', { class: 'btn small', onclick: copyNotes }, t('copyAll')),
    h('button', { class: 'btn small', onclick: saveMarkdown }, t('saveText')),
    h('button', { class: 'btn ghost small', onclick: redoNotes }, t('newNotes')),
  ];
}

function renderNotesForm() {
  const meta = S.doc.meta;
  if (!S.notesForm) S.notesForm = { from: 1, to: meta.numPages, detail: 'standard', language: S.settings.language || 'auto' };
  const f = S.notesForm;
  const est = h('div', { class: 'estimate' }, t('estimating'));
  const createBtn = h('button', { class: 'btn primary big', onclick: () => startNotes({ mode: 'new', ...f }) }, t('createNotes'));
  const update = debounce(async () => {
    const r = await call(api.notes.estimate(S.currentId, f), { quiet: true });
    if (r.failed) { est.textContent = ''; return; }
    const e = r.value;
    est.innerHTML = '';
    const textParts = e.parts - e.pdfParts;
    createBtn.disabled = textParts === 0;
    if (textParts === 0) {
      est.append(h('div', null, t('allScanned')));
      return;
    }
    S.estSeconds = e.seconds;
    est.append(
      t('estimate', { from: f.from, to: f.to, parts: textParts }),
      h('b', null, t('estimateTime', { time: fmtTime(e.seconds) })),
      t('estimateNote'),
      e.pdfPages ? h('div', { style: 'margin-top:4px' }, t('scannedWarn', { n: e.pdfPages })) : '');
  }, 250);
  const choice = (value, title, desc) => h('button', {
    class: 'choice' + (f.detail === value ? ' on' : ''),
    onclick: (e) => { f.detail = value; e.currentTarget.parentElement.querySelectorAll('.choice').forEach((c) => c.classList.remove('on')); e.currentTarget.classList.add('on'); update(); },
  }, h('div', { class: 'c-t' }, title), h('div', { class: 'c-d' }, desc));
  update();
  return h('div', { class: 'card' },
    h('h2', { style: 'margin:0 0 4px' }, t('makeNotes')),
    h('p', { class: 'muted', style: 'margin:0 0 18px' }, t('makeNotesText')),
    h('div', { class: 'form-row' }, pageRange(f, update), langSelect(f, update)),
    h('div', { class: 'field', style: 'margin-bottom:18px' },
      h('div', { class: 'field-label' }, t('howDetailed')),
      h('div', { class: 'choices' },
        choice('brief', t('short'), t('shortD')),
        choice('standard', t('standard'), t('standardD')),
        choice('detailed', t('detailed'), t('detailedD')))),
    est,
    h('div', { class: 'actions' }, createBtn));
}

async function startNotes(opts) {
  const id = S.currentId;
  if (await needAi()) return;
  const r = await call(api.notes.start(id, opts));
  if (r.failed) return;
  if (S.currentId === id) S.doc.busy.notes = true;
}

async function redoNotes() {
  const id = S.currentId;
  const ok = await confirmBox(t('newNotesTitle'), t('newNotesText'), t('newNotesOk'), true);
  if (!ok) return false;
  const r = await call(api.notes.remove(id));
  if (r.failed || S.currentId !== id) return false;
  S.doc.notes = null; S.notesForm = null;
  render();
  return true;
}

/** The pencil in the reader: the notes form with these pages filled in. */
async function notesFromPages({ from, to }) {
  if (S.doc.busy.notes) { toast(t('err_busy')); return; }
  if (S.doc.notes && !(await redoNotes())) return;
  S.notesForm = { from, to, detail: 'standard', language: S.settings.language || 'auto' };
  setTab('notes');
}

function notesPrintHtml() {
  const { meta, notes } = S.doc;
  const parts = [`<h1>${esc(meta.name)}</h1><div class="sub">${esc(t('printNotes'))} · ${esc(t('pagesTag', { from: notes.settings.from, to: notes.settings.to }))}</div>`];
  if (notes.overview && notes.overview.markdown) parts.push(`<div class="overview">${mdToHtml(notes.overview.markdown)}</div>`);
  for (const s of notes.sections) {
    if (s.status !== 'done' || !s.markdown || s.markdown === NO_CONTENT) continue;
    parts.push(`<div class="pages-tag">${esc(t('pagesTag', { from: s.from, to: s.to }))}</div>${mdToHtml(s.markdown)}`);
  }
  return parts.join('\n');
}

async function exportNotesPdf() {
  const name = `${S.doc.meta.name} - ${t('printNotes')}`;
  const r = await call(api.exportPdf(name, notesPrintHtml(), name));
  if (!r.failed && r.value) toast(t('saved', { path: r.value }), 'good');
}
async function copyNotes() {
  const html = notesPrintHtml();
  const md = await call(api.notes.markdown(S.currentId));
  if (md.failed) return;
  const r = await call(api.copyRich(html, md.value));
  if (!r.failed) toast(t('copied'), 'good');
}
async function saveMarkdown() {
  const r = await call(api.exportMarkdown(S.currentId, t('printNotes')));
  if (!r.failed && r.value) toast(t('saved', { path: r.value }), 'good');
}

// ---------- test tab ----------
function typeName(tp) { return (t('types') || {})[tp] || tp; }
function diffName(d) { return (t('diff') || {})[d] || d; }

function renderTestTab() {
  const quiz = S.openQuizId && S.doc.quizzes.find((q) => q.id === S.openQuizId);
  if (quiz) return renderQuiz(quiz);
  const wrap = h('div');
  wrap.append(renderQuizForm());
  if (S.doc.quizzes.length) {
    wrap.append(h('h3', { style: 'margin:26px 0 10px' }, t('yourTests')));
    const list = h('div', { class: 'test-list' });
    for (const q of S.doc.quizzes) {
      let pill = null;
      if (q.submitted && q.score) {
        const pct = q.score.total ? q.score.right / q.score.total : 0;
        pill = h('span', { class: 'score-pill ' + (pct >= 0.7 ? '' : pct >= 0.4 ? 'mid' : 'low') }, `${q.score.right} / ${q.score.total}`);
      } else if (Object.keys(q.answers || {}).length) {
        pill = h('span', { class: 'badge' }, t('inProgress'));
      }
      list.append(h('div', { class: 'test-item' },
        h('div', { class: 'ti-ico' }, icon('sheet')),
        h('div', { class: 'ti-main' },
          h('div', { class: 'ti-t' }, t('testLine', { n: q.questions.length, from: q.settings.from, to: q.settings.to })),
          h('div', { class: 'ti-s' }, `${fmtDate(q.createdAt)} · ${q.settings.types.map(typeName).join(', ')} · ${diffName(q.settings.difficulty)}`)),
        pill,
        h('button', { class: 'btn primary small', onclick: () => { S.openQuizId = q.id; render(); $('#main').scrollTop = 0; } }, q.submitted ? t('review') : t('open')),
        h('button', { class: 'btn ghost small danger', title: t('deleteTest'), onclick: () => deleteQuiz(q) }, icon('eraser'))));
    }
    wrap.append(list);
  }
  return wrap;
}

function renderQuizForm() {
  const meta = S.doc.meta;
  if (!S.quizForm) S.quizForm = { from: 1, to: meta.numPages, count: 10, types: ['multiple_choice', 'true_false'], difficulty: 'mixed', language: S.settings.language || 'auto' };
  const f = S.quizForm;
  const running = S.doc.busy.quiz;
  const card = h('div', { class: 'card' });
  card.append(h('h2', { style: 'margin:0 0 4px' }, t('makeTest')),
    h('p', { class: 'muted', style: 'margin:0 0 18px' }, t('makeTestText')));
  if (running) {
    const p = S.quizProgress;
    const pct = p && p.total ? Math.round((p.done / p.total) * 100) : 0;
    const known = p && p.total && !S.aiLoading;
    card.append(h('div', { class: 'banner info' },
      h('div', { class: 'b-text' },
        h('b', null, S.aiLoading || !p ? t('preparing') : t('writingQs', { done: p.done, total: p.total })),
        h('div', { class: 'progress' + (known && pct > 0 ? '' : ' indeterminate') }, h('div', { style: `width:${Math.max(4, pct)}%` }))),
      h('button', { class: 'btn small', onclick: () => api.quiz.cancel(S.currentId) }, t('stop'))));
    return card;
  }
  if (S.quizError) card.append(h('div', { class: 'banner bad' }, h('div', { class: 'b-text' }, S.quizError)));
  const est = h('div', { class: 'estimate' }, '…');
  const update = debounce(async () => {
    const r = await call(api.quiz.estimate(S.currentId, f), { quiet: true });
    if (r.failed) { est.textContent = ''; return; }
    est.innerHTML = '';
    if (!r.value.parts) { est.append(t('allScanned')); return; }
    est.append(h('b', null, t('testEstimate', { time: fmtTime(r.value.seconds) })), t('estimateNote'));
  }, 250);
  const countSel = h('select', { onchange: () => { f.count = parseInt(countSel.value, 10); update(); } },
    [5, 10, 15, 20, 30, 40, 50].map((n) => h('option', { value: n, selected: n === f.count }, t('nQuestions', { n }))));
  const diffSel = h('select', { onchange: () => { f.difficulty = diffSel.value; } },
    ['mixed', 'easy', 'medium', 'hard'].map((v) => h('option', { value: v, selected: v === f.difficulty }, diffName(v))));
  const typeBox = (tp) => {
    const cb = h('input', { type: 'checkbox', checked: f.types.includes(tp) });
    cb.addEventListener('change', () => {
      if (cb.checked) { if (!f.types.includes(tp)) f.types.push(tp); } else f.types = f.types.filter((x) => x !== tp);
    });
    return h('label', null, cb, typeName(tp));
  };
  update();
  card.append(
    h('div', { class: 'form-row' }, pageRange(f, update), h('div', { class: 'field' }, h('label', null, t('howMany')), countSel), h('div', { class: 'field' }, h('label', null, t('difficulty')), diffSel), langSelect(f, update)),
    h('div', { class: 'field', style: 'margin-bottom:18px' }, h('div', { class: 'field-label' }, t('qTypes')),
      h('div', { class: 'checks' }, typeBox('multiple_choice'), typeBox('true_false'), typeBox('short_answer'))),
    est,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary big', onclick: createQuiz }, t('createTest'))));
  return card;
}

async function createQuiz() {
  if (await needAi()) return;
  const f = S.quizForm;
  if (!f.types.length) { toast(t('chooseType'), 'bad'); return; }
  const docId = S.currentId;
  S.quizError = '';
  S.quizProgress = null;
  S.doc.busy.quiz = true;
  render();
  const r = await call(api.quiz.create(docId, { ...f }), { quiet: true });
  if (S.currentId !== docId) {
    if (r.failed) { if (r.code !== 'cancelled') toast(r.error, 'bad'); } else toast(t('testReady'), 'good');
    return;
  }
  S.quizProgress = null;
  if (r.failed) {
    S.quizError = r.code === 'cancelled' ? '' : r.error;
    if (r.code === 'busy' || r.code === 'no_model') S.doc.busy.quiz = false;
    await refreshDoc();
    return;
  }
  await refreshDoc();
  if (r.value.made < f.count) toast(t('fewerQs', { made: r.value.made }), 'bad');
  if (S.openQuizId) { toast(t('testReady'), 'good'); return; } // in the middle of another test: that one stays open
  S.openQuizId = r.value.id;
  if (S.tab !== 'test') { toast(t('testReady'), 'good'); return; }
  render();
  $('#main').scrollTop = 0;
}

async function deleteQuiz(q) {
  const docId = S.currentId;
  const ok = await confirmBox(t('deleteTestTitle'), t('deleteTestText'), t('delete'), true);
  if (!ok) return;
  const r = await call(api.quiz.remove(docId, q.id));
  if (r.failed) return;
  if (S.openQuizId === q.id) S.openQuizId = null;
  await refreshDoc();
}

// one timer per test, so answers in one test are not lost when another test is opened quickly
const quizSaveTimers = new Map(); // test -> { timer, save }
function saveQuizSoon(docId, quiz) {
  const key = docId + '/' + quiz.id;
  clearTimeout(quizSaveTimers.get(key)?.timer);
  const save = () => {
    clearTimeout(quizSaveTimers.get(key)?.timer);
    quizSaveTimers.delete(key);
    return api.quiz.save(docId, { id: quiz.id, answers: quiz.answers, submitted: quiz.submitted, score: quiz.score });
  };
  quizSaveTimers.set(key, { save, timer: setTimeout(save, 400) });
}
/** Saves now what would be saved in a moment: the window closes, or the tests are read again from the disk. */
function flushQuizSaves() { return Promise.allSettled([...quizSaveTimers.values()].map((q) => q.save())); }
window.addEventListener('pagehide', flushQuizSaves);

function scoreOf(quiz) {
  let right = 0; let total = 0; let unmarked = 0;
  quiz.questions.forEach((q, i) => {
    const a = quiz.answers[i] || {};
    total++;
    if (q.type === 'short_answer') {
      if (a.self === 'right') right++;
      else if (a.self !== 'wrong') unmarked++;
    } else if (a.choice === q.correct) right++;
  });
  return { right, total, unmarked };
}

function tfLetter(q, k) {
  const o = String(q.options[k] || '').trim();
  return o ? o[0].toLocaleUpperCase(S.lang === 'tr' ? 'tr-TR' : 'en-US') : (k === 0 ? 'D' : 'Y');
}

function renderQuiz(quiz) {
  const docId = S.currentId;
  quiz.answers = quiz.answers || {};
  const wrap = h('div');
  const letters = 'ABCDEF';
  wrap.append(h('div', { class: 'toolbar' },
    h('button', { class: 'btn ghost small', onclick: () => { S.openQuizId = null; render(); } }, t('allTests')),
    h('div', { class: 'spacer' }),
    h('button', { class: 'btn small', onclick: () => exportQuizPdf(quiz) }, t('savePdf')),
    quiz.submitted ? h('button', { class: 'btn small', onclick: () => { quiz.answers = {}; quiz.submitted = false; quiz.score = null; saveQuizSoon(docId, quiz); render(); $('#main').scrollTop = 0; } }, t('tryAgain')) : null));

  if (quiz.submitted) {
    const sc = scoreOf(quiz);
    quiz.score = { right: sc.right, total: sc.total };
    const pct = Math.round((sc.right / Math.max(1, sc.total)) * 100);
    const msg = pct >= 85 ? t('msg85') : pct >= 65 ? t('msg65') : pct >= 40 ? t('msg40') : t('msg0');
    wrap.append(h('div', { class: 'card score-card', style: 'margin-bottom:14px' },
      h('div', { class: 'score-big' }, `${sc.right} / ${sc.total}`),
      h('div', null, h('div', { style: 'font-weight:700;font-size:16px' }, `${pctStr(pct)} · ${msg}`),
        sc.unmarked ? h('div', { class: 'muted small', style: 'margin-top:3px' }, t('markShort', { n: sc.unmarked })) : null)));
  } else {
    wrap.append(h('div', { class: 'muted', style: 'margin-bottom:12px' }, t('intro', { n: quiz.questions.length, from: quiz.settings.from, to: quiz.settings.to })));
  }

  quiz.questions.forEach((q, i) => {
    const a = quiz.answers[i] || {};
    const box = h('div', { class: 'q' });
    box.append(h('div', { class: 'q-head' }, h('div', { class: 'q-num' }, i + 1), h('div', { class: 'q-text', html: mathTextHtml(q.question) }), h('div', { class: 'q-type' }, typeName(q.type))));
    const pageNote = q.page ? h('div', { style: 'margin-top:4px' },
      h('button', { class: 'link small', title: t('openAtPage', { p: q.page }), onclick: () => readPage(q.page) }, icon('open'), t('seePage', { p: q.page }))) : null;
    if (q.type === 'short_answer') {
      const ta = h('textarea', { placeholder: t('typeAnswer'), disabled: quiz.submitted, 'data-answer': quiz.id + '/' + i });
      ta.value = a.text || '';
      ta.addEventListener('input', () => { quiz.answers[i] = { ...(quiz.answers[i] || {}), text: ta.value }; saveQuizSoon(docId, quiz); });
      box.append(ta);
      if (quiz.submitted) {
        box.append(h('div', { class: 'feedback' + (a.self === 'right' ? ' right' : a.self === 'wrong' ? ' wrong' : '') },
          h('div', { class: 'fb-t' }, a.self === 'right' ? t('markedRight') : a.self === 'wrong' ? t('markedWrong') : t('modelAnswer')),
          h('div', null, h('b', null, t('answer')), mt(q.answer)),
          q.explanation ? h('div', { class: 'muted', style: 'margin-top:4px', html: mathTextHtml(q.explanation) }) : null,
          pageNote,
          h('div', { class: 'self' },
            h('button', { class: 'btn small', onclick: () => { quiz.answers[i] = { ...a, self: 'right' }; saveQuizSoon(docId, quiz); render(); } }, t('gotRight')),
            h('button', { class: 'btn small', onclick: () => { quiz.answers[i] = { ...a, self: 'wrong' }; saveQuizSoon(docId, quiz); render(); } }, t('gotWrong')))));
      }
    } else {
      const opts = h('div', { class: 'opts' + (q.type === 'true_false' ? ' row' : '') });
      q.options.forEach((o, k) => {
        let cls = 'opt';
        if (quiz.submitted) {
          if (k === q.correct) cls += ' right';
          else if (a.choice === k) cls += ' wrong';
        } else if (a.choice === k) cls += ' sel';
        opts.append(h('button', {
          class: cls, disabled: quiz.submitted,
          onclick: () => { quiz.answers[i] = { choice: k }; saveQuizSoon(docId, quiz); opts.querySelectorAll('.opt').forEach((b, kk) => b.classList.toggle('sel', kk === k)); },
        }, h('span', { class: 'letter' }, q.type === 'true_false' ? tfLetter(q, k) : letters[k]), h('span', { html: mathTextHtml(o) })));
      });
      box.append(opts);
      if (quiz.submitted) {
        const ok = a.choice === q.correct;
        const unanswered = a.choice === undefined;
        box.append(h('div', { class: 'feedback ' + (ok ? 'right' : 'wrong') },
          h('div', { class: 'fb-t' }, ok ? t('correct') : unanswered ? t('notAnswered') : t('notQuite')),
          !ok ? h('div', null, h('b', null, t('correctAnswer')), mt(q.options[q.correct])) : null,
          q.explanation ? h('div', { style: 'margin-top:3px', html: mathTextHtml(q.explanation) }) : null,
          pageNote));
      }
    }
    wrap.append(box);
  });

  if (!quiz.submitted) {
    wrap.append(h('div', { class: 'sticky-bottom' },
      h('button', {
        class: 'btn primary big',
        onclick: async () => {
          const unanswered = quiz.questions.filter((q, i) => {
            const a = quiz.answers[i] || {};
            return q.type === 'short_answer' ? !(a.text || '').trim() : a.choice === undefined;
          }).length;
          if (unanswered) {
            const go = await confirmBox(t('checkAnyway'), t('unanswered', { n: unanswered }), t('check'));
            if (!go) return;
          }
          quiz.submitted = true;
          const sc = scoreOf(quiz);
          quiz.score = { right: sc.right, total: sc.total };
          await api.quiz.save(docId, { id: quiz.id, answers: quiz.answers, submitted: true, score: quiz.score });
          render();
          $('#main').scrollTop = 0;
        },
      }, t('checkAnswers')),
      h('span', { class: 'muted small' }, t('autosaved'))));
  } else {
    saveQuizSoon(docId, quiz);
  }
  return wrap;
}

function quizPrintHtml(quiz) {
  const letters = 'ABCDEF';
  const name = S.doc.meta.name;
  const parts = [`<h1>${esc(name)} – ${esc(t('printTest'))}</h1><div class="sub">${esc(t('testLine', { n: quiz.questions.length, from: quiz.settings.from, to: quiz.settings.to }))}</div>`];
  quiz.questions.forEach((q, i) => {
    let body = '';
    if (q.type === 'short_answer') body = '<div class="lines"></div><div class="lines"></div><div class="lines"></div>';
    else body = '<ul class="q-opts">' + q.options.map((o, k) => `<li>${q.type === 'true_false' ? '☐' : letters[k] + ')'} ${mathTextHtml(o)}</li>`).join('') + '</ul>';
    parts.push(`<div class="q"><div class="q-text">${i + 1}. ${mathTextHtml(q.question)}</div>${body}</div>`);
  });
  parts.push(`<div class="key"><h2>${esc(t('answerKey'))}</h2>`);
  quiz.questions.forEach((q, i) => {
    const ans = q.type === 'short_answer' ? q.answer : (q.type === 'true_false' ? q.options[q.correct] : `${letters[q.correct]}) ${q.options[q.correct]}`);
    parts.push(`<div class="item"><b>${i + 1}.</b> ${mathTextHtml(ans)}${q.explanation ? `<div class="exp">${mathTextHtml(q.explanation)}${q.page ? ` (${esc(t('seePage', { p: q.page }))})` : ''}</div>` : ''}</div>`);
  });
  parts.push('</div>');
  return parts.join('\n');
}

async function exportQuizPdf(quiz) {
  const name = `${S.doc.meta.name} - ${t('printTest')}`;
  const r = await call(api.exportPdf(name, quizPrintHtml(quiz), name));
  if (!r.failed && r.value) toast(t('saved', { path: r.value }), 'good');
}

// ---------- live updates from the app ----------
function rerenderNotesStatus() {
  if (!S.doc || !S.doc.notes || S.tab !== 'notes') return;
  const st = document.getElementById('notesStatus');
  if (st) st.replaceWith(renderNotesStatus(S.doc.notes, S.doc.busy.notes));
}

async function onDownloadEvent(p) {
  if (p.finished || p.failed) {
    delete S.dl[p.id];
    await refreshAi();
    if (p.finished) toast(t('downloadDone'), 'good');
    else if (p.code !== 'cancelled') {
      const why = t('dl_' + p.code) !== 'dl_' + p.code ? t('dl_' + p.code, { size: fmtGB((S.ai.models[p.id] || {}).bytes || 0) }) : '';
      toast(t('downloadFailed', { why }), 'bad');
    }
    if (S.settingsRefresh) S.settingsRefresh();
    render();
    return;
  }
  S.dl[p.id] = { done: p.done, total: p.total };
  renderAiWidget();
  updateDlBars(p.id);
}

function onEvent(channel, p) {
  if (channel === 'menu') {
    if (p === 'add-pdf') pickFiles();
    if (p === 'settings') openSettings();
    return;
  }
  if (channel === 'gpu') { V3.onGpu(p); return; }
  if (channel === 'ai:download') { onDownloadEvent(p); return; }
  if (channel === 'ai:loading') {
    S.aiLoading = !!p.loading;
    if (!p.loading) refreshAi().then(renderAiWidget);
    if (S.doc && S.doc.busy.notes) rerenderNotesStatus();
    if (S.doc && S.doc.busy.quiz && S.tab === 'test' && !S.openQuizId) render();
    return;
  }
  if (channel === 'library:progress') {
    const a = S.adding.find((x) => x.file === p.file);
    if (a) { a.done = p.done; a.total = p.total; renderSidebar(); }
    return;
  }
  // the work could not start at all (for example the AI did not load). The notes on the disk know nothing of it.
  if (channel === 'notes:state' && !p.counts) { toast(errText(p.error, p.detail), 'bad'); return; }
  if (!S.doc || p.docId !== S.currentId) {
    if (channel === 'job' && !p.running && p.kind === 'notes') notesEndedElsewhere(p.docId);
    // the shelf shows which notebook is being written: bring it up to date
    if (channel === 'job' && Shelf3d.on) Shelf3d.news();
    if (channel === 'job' && !S.doc && $('#shelf') && !$('#modalRoot').children.length) render();
    return;
  }
  if (channel === 'job') {
    S.doc.busy[p.kind] = p.running;
    if (!p.running) S.aiLoading = false;
    if (p.kind === 'notes' && !p.running) {
      S.run = null;
      refreshDoc();
      if (S.tab !== 'notes') notesEndedElsewhere(p.docId);
      return;
    }
    if (S.tab === 'read' || S.tab === (p.kind === 'notes' ? 'notes' : 'test')) render();
    return;
  }
  if (channel === 'notes:reset') {
    S.doc.notes = p.notes;
    S.run = { docId: p.docId, startDone: sectionCounts(p.notes).done, elapsed: 0 };
    if (S.tab === 'notes') render();
    return;
  }
  if (channel === 'notes:section') {
    if (!S.doc.notes || !S.doc.notes.sections[p.index]) return;
    S.doc.notes.sections[p.index] = p.section;
    if (S.tab !== 'notes') return;
    const live = document.getElementById('nbLive');
    if (live) live.replaceWith(renderLive(S.doc.notes));
    if (p.section.status !== 'working') { rerenderNotesStatus(); relayoutSoon(); }
    return;
  }
  if (channel === 'notes:state') {
    if (!S.doc.notes) { refreshDoc(); return; }
    Object.assign(S.doc.notes, { status: p.status, error: p.error, detail: p.detail });
    if (p.overview) S.doc.notes.overview = p.overview;
    if (S.run && S.run.docId === p.docId && typeof p.elapsed === 'number') S.run.elapsed = p.elapsed;
    if (S.tab !== 'notes') return;
    rerenderNotesStatus();
    if (p.overview && p.overview.status === 'done') relayoutSoon();
    return;
  }
  if (channel === 'quiz:progress') {
    S.quizProgress = { done: p.done, total: p.total };
    if (S.tab === 'test' && !S.openQuizId) render();
  }
}

// Notes that nobody is looking at right now have stopped: only say "ready" when they really are.
async function notesEndedElsewhere(docId) {
  const r = await call(api.library.get(docId), { quiet: true });
  if (r.failed || !r.value || !r.value.notes) return; // removed meanwhile
  const name = r.value.meta.name;
  if (r.value.notes.status === 'done') toast(t('notesFinished', { name }), 'good');
  else if (r.value.notes.error !== 'stopped') toast(t('notesUnfinished', { name }), 'bad');
}

// ---------- drag and drop ----------
function setupDrop() {
  const overlay = $('#dropOverlay');
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) { depth++; overlay.classList.remove('hidden'); } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) overlay.classList.add('hidden'); });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0; overlay.classList.add('hidden');
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    const paths = files.map((f) => api.pathForFile(f)).filter(Boolean);
    if (paths.length) addFiles(paths);
  });
}

// ---------- start ----------
async function start() {
  const savedSize = parseInt(localStorage.getItem('notesSize'), 10);
  if (savedSize >= 12 && savedSize <= 24) document.documentElement.style.setProperty('--notes-size', savedSize + 'px');
  const info = await call(api.info());
  const st = await call(api.settings.get());
  S.info = info.value;
  S.settings = st.value;
  // Turkish unless the user picked English in Settings
  S.lang = S.settings.uiLang === 'en' ? 'en' : 'tr';
  await refreshAi();
  applyStaticTexts();
  api.onEvent(onEvent);
  $('#addBtn').addEventListener('click', pickFiles);
  $('#settingsBtn').addEventListener('click', () => openSettings());
  $('#themeBtn').addEventListener('click', toggleTheme);
  $('#libBtn').addEventListener('click', openLibrary);
  try { S.tabs = JSON.parse(localStorage.getItem('tabs')) || {}; } catch { /* start again */ }
  V3.listen(() => { Reading.follow3d(); if (!S.doc || S.tab === 'notes') render(); });
  const search = $('#searchInput');
  search.addEventListener('input', () => {
    S.search = search.value;
    renderSidebar();
    const grid = $('#shelf');
    if (Shelf3d.on) Shelf3d.show();
    else if (grid) fillShelf(grid);
    else if (S.search.trim() && S.doc) { openLibrary(); }
  });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { search.value = ''; S.search = ''; search.blur(); render(); } });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); Reading.leaveFull(); search.focus(); search.select(); return; }
    if ($('#modalRoot').children.length) return;
    // fields outside the book keep their keys
    const field = e.target.closest && e.target.closest('input, textarea, select');
    if (Reading.wanted) { if (!field || Reading.owns(field)) Reading.key(e); return; }
    if (S.doc && S.tab === 'notes' && nbKey(e)) e.preventDefault();
  });
  window.addEventListener('resize', debounce(() => { if ($('#nbBook')) nbLayout(); }, 200));
  setupDrop();
  await Promise.all([
    document.fonts.load('16px "Patrick Hand"', 'Aaçğışöü'),
    document.fonts.load('700 24px Caveat', 'Aaçğışöü'),
    document.fonts.load('16px "Familjen Grotesk"', 'Aaçğışöü'),
    document.fonts.load('16px KaTeX_Main', 'x=1'),
    document.fonts.load('italic 16px KaTeX_Math', 'x'),
  ]).catch(() => {});
  await Promise.all([loadDocs(), V3.init().catch((e) => console.warn('3D view:', e))]);
  render();
}

start();
