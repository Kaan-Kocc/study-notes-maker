// The reader: every tool for reading a PDF or a notebook (contents, search, bookmarks, marker, page number).
// How the pages look and turn is up to the view, so the flat and the 3D view share all of this.
// `r` is the reader at work; the functions below each look after one part of it.
//
// A view may offer a little more than it must; without these the reader does something simpler:
//   scroll(dir, part) -> boolean   moves a zoomed page by a part of the window; false at its end, then the page turns
//   reveal(page, rect)             brings a place on a zoomed page into sight
//   zoomWidth, twoPages            the zoom that fills the width; whether two pages are shown side by side
// It should also pass on the 'up' of a press the reader did not take: a click near the outer edge turns the page here.
// A press beside the pages comes as a 'down' with page null; true then means that it only closed something.
//
// A notebook (a source with `hotspots`) is read only: it is written anew by the AI, so nobody can mark in it. The app
// passes `tools` for it: { strip: [elements for the strip], label, note, rows: [{ label, run }] }, the last ones as a menu.
import { wordAt, selectBetween, findOnPage, placeOfHit } from './pagetext.js';

const COLORS = ['yellow', 'green', 'pink', 'blue'];
const INKS = { yellow: '#ffe45e', green: '#aeee9a', pink: '#ffb9cf', blue: '#a9ddff' };
const OUTER = 0.14; // outer part of a page: a click there turns it
const BAND = 0.022; // height of a free mark drawn along a line of a scan
const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5];
const LIMIT = 500; // search results
const MAC = /Mac/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl ';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const txt = (s) => document.createTextNode(s);
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- icons in the style of icons.js that only the reader needs ----------
const LINES = {
  list: '<path d="M9 6.500h11M9 12h11M9 17.500h11M4.500 6.500h.01M4.500 12h.01M4.500 17.500h.01"/>',
  flag: '<path d="M7 3.500h10v17l-5-4.300-5 4.300z"/>',
  one: '<path d="M7 4h10v16H7z"/>',
  two: '<path d="M3 5h9v14H3zM12 5h9v14h-9z"/>',
  minus: '<path d="M5 12h14"/>',
  more: '<path d="M5.500 12h.01M12 12h.01M18.500 12h.01" stroke-width="3"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  small: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
  undo: '<path d="M8.500 5 4.500 9l4 4M4.500 9H14a5.500 5.500 0 0 1 0 11h-4"/>',
  again: '<path d="m15.500 5 4 4-4 4M19.500 9H10a5.500 5.500 0 0 0 0 11h4"/>',
  return: '<path d="M9 6.500 4.500 11 9 15.500M4.500 11H15a4.500 4.500 0 0 1 4.500 4.500V19"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
};
function glyph(r, name) {
  const el = r.ui.icon(name);
  if (LINES[name]) {
    el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"
      stroke-linejoin="round">${LINES[name]}</svg>`;
  }
  return el;
}
// A highlighter standing in the strip, tip up.
const PEN = `<svg viewBox="0 0 18 44" aria-hidden="true">
  <path d="M6 9V4.500L12 1v8z" fill="var(--ink-c)"/><path d="M6 9V4.500L8 3.300V9z" fill="#fff" opacity=".45"/>
  <path d="M4.800 8.500h8.400L15 15H3z" fill="#33413c"/><path d="M4.800 8.500h2.400L6 15H3z" fill="#5b6b65"/>
  <path d="M2 15h14v29H2z" fill="var(--pen-c)"/><path d="M2 15h4v29H2z" fill="#fff" opacity=".38"/>
  <path d="M13 15h3v29h-3z" fill="#000" opacity=".14"/><path d="M2 20h14v2H2z" fill="#fff" opacity=".7"/></svg>`;

// ---------- what is kept ----------
function cleanState(raw, total) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const isPage = (n) => Number.isInteger(n) && n >= 1 && n <= total;
  const isRect = (q) => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite);
  const list = (v) => (Array.isArray(v) ? v : []);
  const isMark = (m) => m && isPage(m.page) && INKS[m.color] && list(m.rects).length && m.rects.every(isRect);
  return {
    v: 1,
    page: isPage(s.page) ? s.page : 1,
    pages: s.pages === 'one' || s.pages === 'two' ? s.pages : 'auto',
    bookmarks: [...new Set(list(s.bookmarks).filter(isPage))].sort((a, b) => a - b),
    marks: list(s.marks).filter(isMark),
  };
}
function changed(r) {
  r.dirty = true;
  clearTimeout(r.saveTimer);
  r.saveTimer = setTimeout(() => flush(r), 700);
}
function flush(r) {
  clearTimeout(r.saveTimer);
  if (!r.dirty) return;
  r.dirty = false;
  if (r.on.save) r.on.save(structuredClone(r.st));
}

// Marks and bookmarks are never changed in place, so a step back is just the earlier lists.
function edit(r, next, pages) {
  r.past.push({ marks: r.st.marks, bookmarks: r.st.bookmarks, pages });
  if (r.past.length > 100) r.past.shift();
  r.future = [];
  Object.assign(r.st, next);
  afterEdit(r, pages);
}
function step(r, from, to) {
  const last = from.pop();
  if (!last) return false;
  to.push({ marks: r.st.marks, bookmarks: r.st.bookmarks, pages: last.pages });
  Object.assign(r.st, { marks: last.marks, bookmarks: last.bookmarks });
  closePop(r);
  if (!last.pages.some((n) => n === r.at.left || n === r.at.right)) jump(r, last.pages[0]);
  afterEdit(r, last.pages);
  return true;
}
const undo = (r) => step(r, r.past, r.future);
const redo = (r) => step(r, r.future, r.past);
function afterEdit(r, pages) {
  changed(r);
  r.view.refresh(pages);
  syncTools(r);
  drawFlags(r);
  if (r.side === 'marks') fillMarks(r);
  if (r.side === 'pages') for (const n of pages) paintThumb(r, n);
}

// ---------- chapters ----------
function chaptersOf(outline, total) {
  let level = outline.filter((i) => i.page);
  while (level.length === 1 && level[0].items && level[0].items.some((i) => i.page)) level = level[0].items.filter((i) => i.page);
  level = [...level].sort((a, b) => a.page - b.page).filter((c, i, all) => !i || c.page !== all[i - 1].page);
  return level.map((c, i) => ({ title: c.title, from: c.page, to: level[i + 1] ? level[i + 1].page - 1 : total }));
}
const chapterAt = (r, page) => r.chapters.findLast((c) => c.from <= page) || null;

// ---------- buttons and their tooltips ----------
function setTip(b, label, key = '') {
  b.dataset.tip = label;
  if (key) b.dataset.key = key; else delete b.dataset.key;
  b.setAttribute('aria-label', label);
}
function tool(r, name, label, key, onclick, cls = '') {
  const b = r.h('button', { type: 'button', class: `rd-tool ${cls}`, onclick }, glyph(r, name));
  setTip(b, label, key);
  return b;
}
const press = (b, on) => b.setAttribute('aria-pressed', String(!!on));

function watchTips(r) {
  let timer = 0;
  let target = null;
  const hide = () => { clearTimeout(timer); target = null; r.tip.hidden = true; };
  const show = (b) => {
    if (!b.isConnected || r.dead) return;
    r.tip.replaceChildren(txt(b.dataset.tip), ...(b.dataset.key ? [r.h('kbd', null, txt(b.dataset.key))] : []));
    r.tip.hidden = false;
    place(r, r.tip, b.getBoundingClientRect(), { above: b.closest('.rd-foot, .rd-pop'), gap: 7 });
  };
  const over = (e) => {
    const b = e.target.closest('[data-tip]');
    if (b === target) return;
    hide();
    target = b;
    if (b) timer = setTimeout(() => show(b), 420);
  };
  r.el.addEventListener('pointerover', over);
  r.el.addEventListener('pointerleave', hide);
  r.el.addEventListener('pointerdown', () => { clearTimeout(timer); r.tip.hidden = true; });
  r.el.addEventListener('focusin', (e) => { if (e.target.matches('[data-tip]:focus-visible:not(input)')) show(e.target); });
  r.el.addEventListener('focusout', hide);
  r.hideTip = hide;
}

// Puts a small box next to a place on the screen (client px), always inside the reader.
function place(r, box, at, { above = false, gap = 6, align = 'middle' } = {}) {
  const base = r.el.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const x = { left: at.left, right: at.left + at.width - w, middle: at.left + at.width / 2 - w / 2 }[align] - base.left;
  const up = at.top - base.top - h - gap;
  const down = at.top + at.height - base.top + gap;
  const room = base.height - 6;
  const y = above ? (up >= 6 ? up : down) : (down + h <= room ? down : up);
  box.style.left = `${Math.round(clamp(x, 6, Math.max(6, base.width - w - 6)))}px`;
  box.style.top = `${Math.round(clamp(y, 6, Math.max(6, room - h)))}px`;
  box.classList.toggle('over', y === up);
}

// Up and down move through the rows of a list or menu.
function rowKeys(box, rows) {
  box.addEventListener('keydown', (e) => {
    const dir = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!dir || e.target.matches('input')) return;
    const all = [...box.querySelectorAll(rows)].filter((b) => b.offsetParent);
    const next = all[clamp(all.indexOf(document.activeElement) + dir, 0, all.length - 1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  });
}

// ---------- tool strip ----------
function buildStrip(r) {
  const { h, t, parts: p } = r;
  p.side = tool(r, 'list', t('rd_side'), 'C', () => openSide(r, r.side && r.side !== 'search' ? null : r.lastTab));
  p.find = tool(r, 'search', t('rd_search'), `${MOD}F`, () => openSide(r, r.side === 'search' ? null : 'search'));
  p.flag = tool(r, 'flag', t('rd_bookmark_add'), 'B', () => toggleBookmark(r), 'rd-flag');
  p.pens = COLORS.map((c) => {
    const b = h('button', { type: 'button', class: `rd-pen rd-${c}`, onclick: () => takeMarker(r, r.marker === c ? null : c), html: PEN });
    setTip(b, t(`rd_marker_${c}`), 'H');
    return b;
  });
  p.more = tool(r, 'more', t('rd_more'), 'M', () => openMore(r), 'rd-more');
  p.more.setAttribute('aria-haspopup', 'true');
  p.sw3d = h('button', { type: 'button', role: 'switch', class: 'rd-3d', onclick: () => switch3d(r) }, h('span', null, '3D'), h('i'));
  p.full = tool(r, 'full', t('rd_full'), 'F', () => setFull(r, !r.full));
  p.notes = h('button', { type: 'button', class: 'rd-pencil', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openNotes(r) },
    h('span', null, t('rd_notes')));
  setTip(p.notes, t('rd_notes_tip'), 'N');
  p.notes.setAttribute('aria-label', t('rd_notes'));
  p.sw3d.hidden = !r.on.switch3d;
  p.full.hidden = !r.on.fullWindow;
  p.notes.hidden = !r.on.makeNotes; // a notebook is made of notes already
  const { tools } = r;
  p.save = h('button', { type: 'button', class: 'btn small rd-save', 'aria-haspopup': 'menu', 'aria-expanded': 'false', hidden: !tools, onclick: () => openSave(r) },
    tools ? tools.label : '');
  return h('div', { class: 'rd-strip', role: 'toolbar', 'aria-label': t('rd_tools') },
    h('div', { class: 'rd-group' }, p.side, p.find),
    r.readOnly ? h('div', { class: 'rd-group' }, tools ? tools.strip : null)
      : h('div', { class: 'rd-group' }, p.flag, h('div', { class: 'rd-pens', role: 'group', 'aria-label': t('rd_marker') }, p.pens)),
    r.readOnly ? null : h('div', { class: 'rd-wide' }, undoTools(r)),
    h('div', { class: 'rd-wide' }, pageTools(r)),
    h('div', { class: 'rd-wide' }, zoomTools(r)),
    h('div', { class: 'rd-name' }, txt(r.doc.name ?? r.source.title ?? '')),
    p.more, p.sw3d, p.full, p.notes, p.save);
}
// These three stand in the strip, or in the "more" menu of a narrow window. Each knows how to bring itself up to date.
function undoTools(r) {
  const back = tool(r, 'undo', r.t('rd_undo'), `${MOD}Z`, () => undo(r));
  const again = tool(r, 'again', r.t('rd_redo'), `${MOD}${MAC ? '⇧' : 'Shift '}Z`, () => redo(r));
  const el = r.h('div', { class: 'rd-group' }, back, again);
  el.sync = () => { back.disabled = !r.past.length; again.disabled = !r.future.length; };
  return el;
}
function pageTools(r) {
  const one = tool(r, 'one', r.t('rd_one'), 'V', () => setPages(r, 'one'));
  const two = tool(r, 'two', r.t('rd_two'), 'V', () => setPages(r, 'two'));
  const el = r.h('div', { class: 'rd-group rd-pair' }, one, two);
  el.sync = () => { press(one, !isTwo(r)); press(two, isTwo(r)); two.disabled = r.total < 2; };
  return el;
}
function zoomTools(r) {
  const out = tool(r, 'minus', r.t('rd_zoom_out'), `${MOD}−`, () => zoomBy(r, -1));
  const into = tool(r, 'plus', r.t('rd_zoom_in'), `${MOD}+`, () => zoomBy(r, 1));
  const label = r.h('button', { type: 'button', class: 'rd-zoom', onclick: () => fitZoom(r) });
  const el = r.h('div', { class: 'rd-group rd-zooms' }, out, label, into);
  el.sync = () => {
    const z = r.view ? r.view.zoom : 1;
    label.textContent = r.t('rd_percent', { n: Math.round(z * 100) });
    const wider = z === 1 && r.view && r.view.zoomWidth > 1.05;
    setTip(label, r.t(wider ? 'rd_zoom_width' : 'rd_zoom_fit'), wider ? 'W' : `${MOD}0`);
    out.disabled = z <= 1;
    into.disabled = z >= ZOOMS.at(-1);
  };
  return el;
}

const isTwo = (r) => !!r.view && (r.view.twoPages ?? !!(r.at.left && r.at.right));
const openPages = (r) => [r.at.left, r.at.right].filter(Boolean);
const flagged = (r) => openPages(r).filter((n) => r.st.bookmarks.includes(n));

function syncTools(r) {
  const { t, parts: p } = r;
  const on = flagged(r).length > 0;
  press(p.flag, on);
  setTip(p.flag, t(on ? 'rd_bookmark_remove' : 'rd_bookmark_add'), 'B');
  p.pens.forEach((b, i) => {
    press(b, r.marker === COLORS[i]);
    b.dataset.key = COLORS[i] === r.lastColor ? 'H' : MAC ? '⇧H' : 'Shift H'; // H takes the pen used last, Shift+H the next one
  });
  press(p.side, r.side && r.side !== 'search');
  press(p.find, r.side === 'search');
  press(p.full, r.full);
  setTip(p.full, t(r.full ? 'rd_full_leave' : 'rd_full'), 'F');
  const { possible, why } = r.view3d;
  p.sw3d.setAttribute('aria-checked', String(!!r.view3d.on));
  p.sw3d.setAttribute('aria-disabled', String(!possible));
  setTip(p.sw3d, possible ? t('rd_3d') : why || t('rd_3d'), possible ? 'D' : '');
  p.sw3d.setAttribute('aria-label', possible || !why ? t('rd_3d') : `${t('rd_3d')}: ${why}`);
  for (const g of r.el.querySelectorAll('.rd-group')) if (g.sync) g.sync();
}

function setPages(r, mode) {
  r.st.pages = mode;
  r.view.setPages(mode);
  syncTools(r);
  changed(r);
}
function zoomBy(r, dir) {
  const z = r.view.zoom;
  r.view.setZoom(dir > 0 ? ZOOMS.find((v) => v > z + 0.01) || ZOOMS.at(-1) : ZOOMS.findLast((v) => v < z - 0.01) || 1);
  syncTools(r);
}
// From the whole page to the full width of the window, and back.
function fitZoom(r) {
  r.view.setZoom(r.view.zoom === 1 ? r.view.zoomWidth || 1 : 1);
  syncTools(r);
}
function setFull(r, on) {
  r.full = on;
  r.parts.full.replaceChildren(glyph(r, on ? 'small' : 'full'));
  syncTools(r);
  r.on.fullWindow(on);
}
function switch3d(r) {
  if (!r.view3d.possible) { if (r.view3d.why) r.ui.toast(r.view3d.why); return; }
  r.on.switch3d(!r.view3d.on);
}
function takeMarker(r, color) {
  r.marker = color;
  if (color) r.lastColor = color;
  dropSelection(r);
  closePop(r);
  r.stage.dataset.marker = color || '';
  r.stage.dataset.cursor = '';
  syncTools(r);
}
function toggleBookmark(r, page = null) {
  const on = page ? r.st.bookmarks.filter((n) => n === page) : flagged(r);
  const n = page || r.at.main;
  const bookmarks = on.length ? r.st.bookmarks.filter((b) => !on.includes(b)) : [...r.st.bookmarks, n].sort((a, b) => a - b);
  edit(r, { bookmarks }, on.length ? on : [n]);
}

// ---------- menus ----------
function openMenu(r, button, cls, align, ...content) {
  const again = r.menu && r.menu.button === button;
  closeMenu(r);
  if (again) return null;
  closePop(r);
  r.hideTip();
  const box = r.h('div', { class: `rd-menu ${cls}` }, content);
  r.el.append(box);
  button.setAttribute('aria-expanded', 'true');
  r.menu = { box, button };
  place(r, box, button.getBoundingClientRect(), { align });
  rowKeys(box, 'button');
  const firstItem = box.querySelector('button:not(:disabled)');
  if (firstItem) firstItem.focus({ focusVisible: false });
  return box;
}
function closeMenu(r) {
  if (!r.menu) return false;
  const { box, button } = r.menu;
  r.menu = null;
  const inside = box.contains(document.activeElement);
  box.remove();
  button.setAttribute('aria-expanded', 'false');
  if (inside) button.focus({ focusVisible: false });
  return true;
}
function openMore(r) {
  const row = (label, el) => r.h('div', { class: 'rd-more-row' }, r.h('span', null, r.t(label)), el);
  const rows = [row('rd_zoom', zoomTools(r)), row('rd_tab_pages', pageTools(r)), r.readOnly ? null : row('rd_tab_marks', undoTools(r))];
  if (openMenu(r, r.parts.more, 'rd-menu-more', 'right', rows)) syncTools(r);
}
function openSave(r) {
  const { note, rows } = r.tools;
  openMenu(r, r.parts.save, 'rd-menu-notes', 'right', note ? r.h('p', null, txt(note)) : null,
    rows.map(({ label, run }) => r.h('button', { type: 'button', class: 'rd-note-row', onclick: () => { closeMenu(r); run(); } }, r.h('span', { class: 'rd-what' }, label))));
}
function openNotes(r) {
  const { t, h } = r;
  const pages = openPages(r);
  const chapter = chapterAt(r, r.at.main);
  const pick = (from, to) => () => { closeMenu(r); r.on.makeNotes({ from, to }); };
  const item = (label, sub, from, to) => h('button', { type: 'button', class: 'rd-note-row', onclick: pick(from, to) },
    h('span', { class: 'rd-what' }, label, sub ? h('small', null, txt(sub)) : null),
    h('span', { class: 'rd-pn' }, from === to ? String(from) : `${from}–${to}`));
  const a = pages[0];
  const b = pages.at(-1);
  openMenu(r, r.parts.notes, 'rd-menu-notes', 'right', h('p', null, t('rd_notes_from')),
    item(t(a === b ? 'rd_notes_page' : 'rd_notes_pages'), '', a, b),
    chapter ? item(t('rd_notes_chapter'), chapter.title, chapter.from, chapter.to) : null,
    item(t('rd_notes_all'), '', 1, r.total));
}

// ---------- side panel ----------
function buildSide(r) {
  const { h, t, parts: p } = r;
  const tab = (k) => h('button', { type: 'button', class: 'rd-tab', role: 'tab', 'data-k': k, onclick: () => openSide(r, k) }, t(`rd_tab_${k}`));
  p.tabs = (r.readOnly ? ['contents', 'pages'] : ['contents', 'pages', 'marks']).map(tab);
  p.query = h('input', { type: 'text', class: 'rd-query', placeholder: t('rd_search_ph'), 'aria-label': t('rd_search'),
    autocomplete: 'off', spellcheck: 'false' });
  p.count = h('span', { class: 'rd-count', role: 'status' });
  p.hitPrev = tool(r, 'left', t('rd_hit_prev'), 'Shift Enter', () => nextHit(r, -1));
  p.hitNext = tool(r, 'right', t('rd_hit_next'), 'Enter', () => nextHit(r, 1));
  p.list = h('div', { class: 'rd-list' });
  let timer = 0;
  p.query.addEventListener('input', () => {
    clearTimeout(timer);
    r.sideEl.classList.remove('folded');
    timer = setTimeout(() => runSearch(r, p.query.value), 220);
  });
  for (const name of ['focus', 'pointerdown']) p.query.addEventListener(name, () => r.sideEl.classList.remove('folded'));
  p.query.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(timer);
    if (p.query.value.trim() !== r.search.query) { runSearch(r, p.query.value); return; }
    nextHit(r, e.shiftKey ? -1 : 1);
    if (r.search.results.length) stepAside(r);
  });
  rowKeys(p.list, 'button.rd-row');
  p.list.addEventListener('keydown', (e) => {
    const line = e.key === 'Delete' && e.target.closest('.rd-marks .rd-line');
    if (!line) return;
    e.preventDefault();
    const rows = () => [...p.list.querySelectorAll('.rd-marks .rd-row')];
    const i = rows().indexOf(line.querySelector('.rd-row'));
    line.querySelector('.rd-wipe').click();
    const next = rows()[Math.min(i, rows().length - 1)];
    if (next) next.focus();
  });
  const shut = () => tool(r, 'close', t('rd_close'), 'Esc', () => openSide(r, null), 'rd-close');
  r.sideEl = h('aside', { class: 'rd-side', hidden: true },
    h('div', { class: 'rd-tabs', role: 'tablist' }, p.tabs, shut()),
    h('div', { class: 'rd-find', role: 'search' }, h('div', { class: 'rd-find-in' }, glyph(r, 'search'), p.query, shut()),
      h('div', { class: 'rd-find-nav' }, p.count, p.hitPrev, p.hitNext)),
    p.list);
  return r.sideEl;
}

function openSide(r, what) {
  const { parts: p } = r;
  const was = r.side;
  if (r.thumbs) { r.thumbs.stop(); r.thumbs = null; }
  r.side = what;
  r.sideEl.hidden = !what;
  r.sideEl.classList.remove('folded');
  r.sideEl.classList.toggle('finding', what === 'search');
  r.el.classList.toggle('with-side', !!what);
  if (what && what !== 'search') r.lastTab = what;
  for (const b of p.tabs) b.setAttribute('aria-selected', String(b.dataset.k === what));
  p.list.replaceChildren();
  p.list.scrollTop = 0;
  if (what === 'contents') fillContents(r);
  if (what === 'pages') fillPages(r);
  if (what === 'marks') fillMarks(r);
  if (what === 'search') { fillSearch(r); p.query.focus(); p.query.select(); }
  if ((was === 'search') !== (what === 'search')) r.view.refresh();
  if (!what && r.el.contains(document.activeElement)) document.activeElement.blur();
  r.view.resize(); // now, not with the next frame: a key may come before that
  syncTools(r);
}
const empty = (r, title, hint) => r.h('div', { class: 'rd-empty' }, r.h('p', null, txt(title)),
  hint ? r.h('p', { class: 'rd-hint' }, txt(hint)) : null);
// On a narrow window the panel lies over the page, so it makes way once a place is chosen.
function stepAside(r) {
  const over = r.side && getComputedStyle(r.sideEl).position === 'absolute' && !r.sideEl.classList.contains('folded');
  if (over && r.side === 'search') r.sideEl.classList.add('folded'); // the search field stays, the list goes
  else if (over) openSide(r, null);
  return over;
}

function fillContents(r) {
  const { h, t, parts: p } = r;
  if (!r.outline.length) { p.list.append(empty(r, t('rd_no_outline'), t('rd_no_outline_hint'))); return; }
  r.toc = [];
  const count = (items) => items.reduce((n, i) => n + 1 + count(i.items || []), 0);
  const openAll = count(r.outline) <= 30;
  const level = (items, parent) => h('ul', { class: 'rd-toc' }, items.map((it) => {
    const kids = it.items && it.items.length;
    const li = h('li', { class: openAll ? 'is-open' : '' });
    const row = h('button', { type: 'button', class: 'rd-row', disabled: !it.page, onclick: () => { jump(r, it.page); stepAside(r); } },
      h('span', { class: 'rd-tt' }, txt(it.title || '')), h('span', { class: 'rd-pn' }, it.page ? String(it.page) : ''));
    const flip = () => twist.setAttribute('aria-expanded', String(li.classList.toggle('is-open')));
    const twist = !kids ? null : h('button', { type: 'button', class: 'rd-twist', onclick: flip,
      'aria-label': t('rd_open_section'), 'aria-expanded': String(openAll) }, glyph(r, 'right'));
    r.toc.push({ page: it.page, li, row, twist, parent });
    li.append(h('div', { class: 'rd-line' }, twist, row));
    if (kids) li.append(level(it.items, r.toc.at(-1)));
    return li;
  }));
  p.list.append(level(r.outline, null));
  markContents(r);
}
function markContents(r) {
  if (r.side !== 'contents' || !r.toc) return;
  const last = Math.max(...openPages(r));
  const now = r.toc.filter((c) => c.page && c.page <= last).reduce((a, c) => (!a || c.page >= a.page ? c : a), null);
  for (const c of r.toc) { c.row.classList.toggle('is-now', c === now); c.row.removeAttribute('aria-current'); }
  if (!now) return;
  now.row.setAttribute('aria-current', 'location');
  for (let c = now.parent; c; c = c.parent) { c.li.classList.add('is-open'); if (c.twist) c.twist.setAttribute('aria-expanded', 'true'); }
  now.row.scrollIntoView({ block: 'nearest' });
}

// Small pictures, drawn only while they are in sight.
function fillPages(r) {
  const { h, t, source, parts: p } = r;
  const wide = source.size.w > source.size.h;
  const grid = h('div', { class: `rd-thumbs ${wide ? 'rd-one-row' : ''}`, style: `--shape: ${source.size.w} / ${source.size.h}` },
    wide ? null : h('span')); // page 1 stands on the right, as in a book
  const all = new Map();
  for (let n = 1; n <= r.total; n++) {
    const paper = h('span', { class: 'rd-leaf' });
    const go = () => { jump(r, n); stepAside(r); };
    const b = h('button', { type: 'button', class: 'rd-row rd-thumb', 'data-n': n, 'aria-label': t('rd_page', { n }), onclick: go },
      paper, h('span', { class: 'rd-num' }, String(n)));
    all.set(n, { n, b, paper, stop: null, pic: null });
    grid.append(b);
  }
  p.list.append(grid);
  const drawn = [];
  const forget = (one) => {
    if (one.pic.canvas.close) one.pic.canvas.close();
    one.pic = null;
    one.paper.replaceChildren();
    look.unobserve(one.b); look.observe(one.b); // drawn again when it comes back into sight
  };
  const look = new IntersectionObserver((seen) => {
    for (const e of seen) {
      const one = all.get(+e.target.dataset.n);
      if (!e.isIntersecting) { if (one.stop) one.stop.abort(); continue; }
      if (one.pic || one.stop) continue;
      one.stop = new AbortController();
      const height = Math.round(one.paper.clientHeight * window.devicePixelRatio) || 160;
      source.draw(one.n, { height, priority: 2, signal: one.stop.signal }).then((got) => {
        if (r.thumbs !== mine) return;
        one.pic = got;
        drawn.push(one);
        paintThumb(r, one.n);
        if (drawn.length > 80) forget(drawn.shift());
      }).catch(() => {}).finally(() => { one.stop = null; });
    }
  }, { root: p.list, rootMargin: '120px' });
  const mine = { all, stop() {
    look.disconnect();
    for (const one of all.values()) { if (one.stop) one.stop.abort(); if (one.pic && one.pic.canvas.close) one.pic.canvas.close(); }
  } };
  r.thumbs = mine;
  for (const one of all.values()) look.observe(one.b);
  markThumbs(r, 'center');
}
function paintThumb(r, n) {
  const one = r.thumbs && r.thumbs.all.get(n);
  if (!one) return;
  one.b.classList.toggle('is-flagged', r.st.bookmarks.includes(n));
  if (!one.pic) return;
  const { canvas, width, height } = one.pic;
  const c = one.paper.querySelector('canvas') || one.paper.appendChild(document.createElement('canvas'));
  c.width = width; c.height = height;
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0, width, height);
  decorate(r, ctx, n, width, height, true);
}
function markThumbs(r, block = 'nearest') {
  if (!r.thumbs) return;
  const now = openPages(r);
  for (const one of r.thumbs.all.values()) {
    one.b.classList.toggle('is-now', now.includes(one.n));
    one.b.classList.toggle('is-flagged', r.st.bookmarks.includes(one.n));
  }
  r.thumbs.all.get(r.at.main).b.scrollIntoView({ block });
}

function fillMarks(r) {
  const { h, t, st, parts: p } = r;
  const pages = [...new Set([...st.bookmarks, ...st.marks.map((m) => m.page)])].sort((a, b) => a - b);
  const top = p.list.scrollTop;
  p.list.replaceChildren(...(pages.length ? [] : [empty(r, t('rd_no_marks'), t('rd_no_marks_hint'))]));
  const line = (go, content, cls, remove, label) => {
    const wipe = h('button', { type: 'button', class: 'rd-wipe', onclick: remove }, glyph(r, 'eraser'));
    setTip(wipe, label, 'Del');
    const row = h('button', { type: 'button', class: `rd-row ${cls}`, onclick: () => { go(); stepAside(r); } }, content);
    return h('div', { class: 'rd-line' }, row, wipe);
  };
  for (const n of pages) {
    const group = h('section', { class: 'rd-marks' }, h('h3', null, t('rd_page', { n })));
    if (st.bookmarks.includes(n)) {
      group.append(line(() => jump(r, n), [glyph(r, 'flag'), t('rd_bookmark')], 'rd-flagrow',
        () => toggleBookmark(r, n), t('rd_bookmark_remove')));
    }
    const byPlace = (a, b) => a.rects[0][1] - b.rects[0][1] || a.rects[0][0] - b.rects[0][0];
    for (const m of st.marks.filter((k) => k.page === n).sort(byPlace)) {
      const words = h('span', { class: m.text ? '' : 'rd-area' }, txt(m.text ? m.text.replace(/\s+/g, ' ') : t('rd_area')));
      group.append(line(() => jump(r, n, { rect: m.rects[0] }), words, `rd-markrow rd-${m.color}`,
        () => removeMark(r, m.id), t('rd_remove_mark')));
    }
    p.list.append(group);
  }
  p.list.scrollTop = top;
}

// ---------- search ----------
async function runSearch(r, value) {
  const s = r.search;
  if (s.stop) s.stop.abort();
  const stop = new AbortController();
  Object.assign(s, { query: value.trim(), results: [], index: -1, place: null, stop, state: value.trim() ? 'busy' : '' });
  s.pages.clear();
  fillSearch(r);
  r.view.refresh();
  if (!s.query) return;
  try {
    const found = await r.source.search(s.query, { signal: stop.signal, limit: LIMIT });
    if (stop.signal.aborted || r.dead) return;
    s.results = found;
    s.state = found.length ? 'found' : (await isScan(r)) ? 'scan' : 'none';
  } catch (e) {
    if (e.name === 'AbortError' || stop.signal.aborted) return;
    s.state = 'failed';
  }
  if (stop.signal.aborted || r.dead) return;
  fillSearch(r);
  if (!s.results.length) return;
  const here = Math.min(...openPages(r));
  const next = s.results.findIndex((q) => q.page >= here);
  showHit(r, next < 0 ? 0 : next, false);
}
// No text on a handful of pages spread over the book: a scan.
async function isScan(r) {
  if (r.source.hasText) return !(await r.source.hasText());
  if (r.source.hotspots) return false; // a notebook: searched, but its words have no places
  const pick = [...new Set([1, 2, 3, Math.ceil(r.total / 2), r.total])].filter((n) => n <= r.total);
  const got = await Promise.all(pick.map((n) => loadText(r, n)));
  return got.every((v) => !v || !v.words.length);
}
function fillSearch(r) {
  const { h, t, search: s, parts: p } = r;
  if (r.side !== 'search') return;
  s.rows = [];
  const n = s.results.length;
  r.sideEl.classList.toggle('blank', !n);
  const say = {
    busy: [t('rd_searching')],
    none: [t('rd_no_hits', { q: s.query }), t('rd_no_hits_hint')],
    scan: [t('rd_scan'), t('rd_scan_hint')],
    failed: [t('rd_search_failed')],
  }[s.state];
  p.list.replaceChildren(...(say ? [empty(r, ...say)] : []));
  let page = 0;
  let group = null;
  s.results.forEach((q, i) => {
    if (q.page !== page) {
      page = q.page;
      group = h('section', { class: 'rd-hits' }, h('h3', null, t('rd_page', { n: page })));
      p.list.append(group);
    }
    const row = h('button', { type: 'button', class: 'rd-row rd-hit', onclick: () => { showHit(r, i); stepAside(r); } },
      h('span', null, txt(q.before), h('mark', null, txt(q.match)), txt(q.after)));
    s.rows.push(row);
    group.append(row);
  });
  p.hitPrev.disabled = p.hitNext.disabled = !n;
  countHits(r);
}
function countHits(r) {
  const { t, search: s, parts: p } = r;
  const n = s.results.length;
  const all = n >= LIMIT ? t('rd_hits_first', { n }) : n === 1 ? t('rd_hit1') : t('rd_hits', { n });
  p.count.textContent = !n ? '' : s.index >= 0 && n > 1 ? t('rd_hit_of', { i: s.index + 1, n: n >= LIMIT ? `${n}+` : n }) : all;
}
function showHit(r, i, remember = true) {
  const s = r.search;
  const q = s.results[i];
  if (!q) return;
  const before = s.rows[s.index];
  if (before) before.classList.remove('is-now');
  s.index = i;
  if (s.rows[i]) { s.rows[i].classList.add('is-now'); s.rows[i].scrollIntoView({ block: 'nearest' }); }
  countHits(r);
  jump(r, q.page, { remember });
  s.place = null;
  loadText(r, q.page).then((text) => {
    if (r.dead || s.results[s.index] !== q || !text) return;
    s.place = placeOfHit(text, s.query, q);
    if (s.place && r.view.reveal) r.view.reveal(q.page, s.place.rects[0]);
    r.view.refresh([q.page]);
  });
  r.view.refresh();
}
function nextHit(r, dir) {
  const { results, index } = r.search;
  if (results.length) showHit(r, (index + dir + results.length) % results.length);
}
function hitsOn(r, n) {
  const s = r.search;
  if (r.side !== 'search' || !s.query) return [];
  const text = textOf(r, n);
  if (text === undefined) return [];
  if (!s.pages.has(n)) s.pages.set(n, text ? findOnPage(text, s.query) : []);
  return s.pages.get(n);
}

// ---------- text of the pages ----------
const textOf = (r, n) => (r.texts.has(n) ? r.texts.get(n).value : undefined); // undefined: not read yet, null: a page without text
function loadText(r, n) {
  if (!r.texts.has(n)) {
    r.texts.set(n, { value: undefined });
    readText(r, n);
    if (r.texts.size > 60) r.texts.delete(r.texts.keys().next().value);
  }
  return r.texts.get(n).ready;
}
// The places of the words are exact only once the page has been drawn, so an open page is asked for again.
function readText(r, n) {
  const slot = r.texts.get(n);
  slot.ready = r.source.text(n).catch(() => slot.value).then((v) => {
    if (slot.value !== undefined && slot.value !== v) r.search.pages.delete(n);
    slot.value = v || null;
    return slot.value;
  });
  return slot.ready;
}
// The open pages as plain text for screen readers.
async function tellPages(r) {
  const pages = openPages(r);
  const texts = await Promise.all(pages.map((n) => (r.texts.has(n) ? readText(r, n) : loadText(r, n))));
  if (r.dead || pages.join() !== openPages(r).join()) return;
  r.sr.replaceChildren(...pages.map((n, i) => r.h('section', null, r.h('h2', null, r.t('rd_page_of', { n, total: r.total })),
    r.h('p', null, txt(texts[i] && texts[i].str ? texts[i].str : r.t('rd_no_text'))))));
  if (r.side === 'search' && r.search.query) r.view.refresh();
}

// ---------- marks on the paper ----------
// Drawn over a page picture by both views. Ink darkens the paper like a real marker, so the text stays readable.
function decorate(r, ctx, n, w, h, small = false) {
  ctx.save();
  const dark = r.theme === 'dark' && !!r.source.hotspots; // the notebook has dark paper then: ink has to shine on it
  ctx.globalCompositeOperation = dark ? 'source-over' : 'multiply';
  if (dark) ctx.globalAlpha = 0.34;
  for (const m of r.st.marks) if (m.page === n) for (const q of m.rects) stroke(ctx, q, INKS[m.color], w, h);
  const sel = r.sel && r.sel.page === n ? r.sel : null;
  if (sel && sel.color) for (const q of sel.rects) stroke(ctx, q, INKS[sel.color], w, h);
  if (sel && !sel.color) { ctx.fillStyle = '#b5d8cc'; for (const q of sel.rects) ctx.fillRect(q[0] * w, q[1] * h, q[2] * w, q[3] * h); }
  const s = r.search;
  const now = !small && s.results[s.index];
  if (!small) {
    hitsOn(r, n).forEach((hit) => {
      const current = now && now.page === n && s.place && s.place.from === hit.from;
      for (const [x, y, qw, qh] of hit.rects) {
        ctx.fillStyle = current ? '#ffab47' : '#ffdcae';
        ctx.fillRect(x * w - 1, y * h - 1, qw * w + 2, qh * h + 2);
        if (!current) continue;
        ctx.strokeStyle = '#a14a00';
        ctx.lineWidth = Math.max(1, h / 620);
        ctx.strokeRect(x * w - 1.5, y * h - 1.5, qw * w + 3, qh * h + 3);
      }
    });
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const picked = !small && r.picked && r.st.marks.find((m) => m.id === r.picked && m.page === n);
  if (picked) {
    ctx.strokeStyle = 'rgba(23, 48, 42, .6)'; ctx.lineWidth = Math.max(1, h / 800); ctx.setLineDash([h / 180, h / 240]);
    for (const [x, y, qw, qh] of picked.rects) ctx.strokeRect(x * w - 3, y * h - 2, qw * w + 6, qh * h + 4);
    ctx.setLineDash([]);
  }
  if (!small && r.st.bookmarks.includes(n)) ribbon(ctx, isTwo(r) && n % 2 === 0, w, h);
  if (r.flash && r.flash.page === n) {
    const wide = h / 130;
    ctx.strokeStyle = `rgba(246, 187, 48, ${r.flash.light})`;
    ctx.lineWidth = wide;
    ctx.strokeRect(wide / 2, wide / 2, w - wide, h - wide);
  }
  ctx.restore();
}
// One pull of a highlighter: slanted ends, a little higher than the letters.
function stroke(ctx, [x, y, qw, qh], color, w, h) {
  const lift = Math.min(qh * h * 0.1, h * 0.004);
  const lean = Math.min(qh * h * 0.16, h * 0.006);
  const [x0, x1, y0, y1] = [x * w - lean * 0.6, (x + qw) * w + lean * 0.6, y * h - lift, (y + qh) * h + lift];
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0 + lean, y0); ctx.lineTo(x1 + lean, y0 + lift * 0.4); ctx.lineTo(x1 - lean, y1); ctx.lineTo(x0 - lean, y1 - lift * 0.4);
  ctx.fill();
}
function ribbon(ctx, left, w, h) {
  const rw = h * 0.022;
  const x = left ? h * 0.03 : w - h * 0.03 - rw;
  ctx.fillStyle = '#e0526c';
  ctx.beginPath();
  ctx.moveTo(x, 0); ctx.lineTo(x + rw, 0); ctx.lineTo(x + rw, h * 0.05); ctx.lineTo(x + rw / 2, h * 0.04); ctx.lineTo(x, h * 0.05);
  ctx.fill();
}

const markAt = (r, page, x, y) => r.st.marks.findLast((m) => m.page === page
  && m.rects.some(([a, b, w, h]) => x >= a - 0.004 && x <= a + w + 0.004 && y >= b - 0.003 && y <= b + h + 0.003)) || null;
const round5 = (v) => Math.round(v * 1e5) / 1e5;

function addMark(r, sel, color) {
  const mark = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, page: sel.page, color, from: sel.from, to: sel.to,
    rects: sel.rects.map((q) => q.map(round5)), text: sel.str, at: Date.now() };
  // Marking over a mark replaces it; it does not pile up ink.
  const covered = (m) => m.page === sel.page && m.from !== null && sel.from !== null && m.from >= sel.from && m.to <= sel.to;
  edit(r, { marks: [...r.st.marks.filter((m) => !covered(m)), mark] }, [sel.page]);
}
// The selection becomes a mark; its colour is the one H takes next time.
function markSelection(r, color) {
  const { sel } = r;
  r.sel = null;
  r.lastColor = color;
  addMark(r, sel, color);
  closePop(r);
}
function removeMark(r, id) {
  const m = r.st.marks.find((k) => k.id === id);
  if (m) edit(r, { marks: r.st.marks.filter((k) => k !== m) }, [m.page]);
}
function recolor(r, id, color) {
  const m = r.st.marks.find((k) => k.id === id);
  if (m && m.color !== color) edit(r, { marks: r.st.marks.map((k) => (k === m ? { ...m, color } : k)) }, [m.page]);
}

// ---------- the pointer on the paper ----------
// The view asks here first. True = this press belongs to the reader; otherwise the view may turn or move the page.
function onPaper(r, e) {
  if (!r.view) return false;
  if (e.type === 'down') return pressed(r, e);
  if (e.type === 'move') return dragged(r, e);
  if (e.type === 'up') return released(r, e);
  hovered(r, e);
  return false;
}
// -1 or 1 where a click turns the page, 0 elsewhere
function outerSide(r, page, x, share = OUTER) {
  const two = isTwo(r);
  if (x < share && (!two || page === r.at.left)) return page > 1 ? -1 : 0;
  if (x > 1 - share && (!two || page === r.at.right)) return page < r.total ? 1 : 0;
  return 0;
}
// A notebook has places that do something: its contents, the pages of the PDF a part was made from, links.
function spotAt(r, page, x, y) {
  if (!r.source.hotspots) return null;
  // finding them means laying the page out, too much work for every move of the pointer
  if (!r.spots.has(page)) r.spots.set(page, r.source.hotspots(page, { single: !isTwo(r) }));
  const inside = ({ rect: [a, b, w, h] }) => x >= a && x <= a + w && y >= b && y <= b + h;
  return r.spots.get(page).find(inside) || null;
}
function follow(r, { action, el }) {
  if (action.kind === 'page') jump(r, action.page);
  else if (r.on.follow) r.on.follow(action, el);
}
function pressed(r, { page, x, y }) {
  const closed = closePop(r) || closeMenu(r) || stepAside(r); // the press that closes something does nothing else
  dropSelection(r);
  const a = document.activeElement;
  if (a && a !== document.body && r.el.contains(a)) a.blur();
  if (!page) return closed;
  const text = textOf(r, page);
  const word = !!text && wordAt(text, x, y) >= 0;
  let mode = word ? 'select' : null;
  if (r.marker && (word || !outerSide(r, page, x, OUTER / 2))) mode = 'mark';
  r.press = { page, x, y, mode, closed, moved: false, free: mode === 'mark' && (!text || wordAt(text, x, y, 0.025) < 0) };
  return !!mode || !!markAt(r, page, x, y);
}
function dragged(r, { page, x, y }) {
  const p = r.press;
  if (!p || !p.mode) return false;
  if (!p.moved && Math.hypot(x - p.x, y - p.y) < 0.008) return true;
  p.moved = true;
  const text = textOf(r, page);
  const got = p.free ? { from: null, to: null, str: '', rects: [band(p, x, y)] }
    : text && selectBetween(text, p, { x: clamp(x, 0, 1), y: clamp(y, 0, 1) });
  r.sel = got ? { ...got, page, color: p.mode === 'mark' ? r.marker : null } : null;
  r.view.refresh([page]);
  return true;
}
function band(p, x, y) {
  const x0 = clamp(Math.min(p.x, x), 0, 1);
  const x1 = clamp(Math.max(p.x, x), 0, 1);
  const flat = Math.abs(y - p.y) < BAND;
  const y0 = clamp(flat ? p.y - BAND / 2 : Math.min(p.y, y), 0, 1);
  const y1 = clamp(flat ? p.y + BAND / 2 : Math.max(p.y, y), 0, 1);
  return [x0, y0, x1 - x0, y1 - y0];
}
function released(r, { x, y }) {
  const p = r.press;
  r.press = null;
  if (!p) return false;
  if (!p.moved) return Math.hypot(x - p.x, y - p.y) < 0.015 ? clicked(r, p) : false;
  if (!r.sel || !r.sel.rects.length) return true;
  if (p.mode === 'mark') { const sel = r.sel; r.sel = null; addMark(r, sel, sel.color); } else openPop(r);
  return true;
}
function clicked(r, p) {
  const { page, x, y } = p;
  const last = r.lastClick;
  r.lastClick = { page, x, y, at: performance.now() };
  if (p.closed) return true;
  const mark = markAt(r, page, x, y);
  if (mark) { r.picked = mark.id; r.view.refresh([page]); openPop(r, mark); return true; }
  const spot = spotAt(r, page, x, y);
  if (spot) { follow(r, spot); return true; }
  const text = textOf(r, page);
  const word = !!text && wordAt(text, x, y, 0) >= 0;
  const side = outerSide(r, page, x, word ? OUTER / 2 : OUTER);
  if (side) { r.view.turn(side); return true; }
  const twice = last && last.page === page && performance.now() - last.at < 400 && Math.hypot(last.x - x, last.y - y) < 0.01;
  if (twice && word) {
    r.sel = { ...selectBetween(text, p, p), page, color: r.marker };
    if (r.marker) { const sel = r.sel; r.sel = null; addMark(r, sel, r.marker); } else { r.view.refresh([page]); openPop(r); }
  }
  return true;
}
function hovered(r, { type, page, x, y }) {
  let cursor = '';
  if (type === 'hover') {
    const text = textOf(r, page);
    const word = !!text && wordAt(text, x, y) >= 0;
    const side = outerSide(r, page, x, word || r.marker ? OUTER / 2 : OUTER);
    if (markAt(r, page, x, y) || spotAt(r, page, x, y)) cursor = 'mark';
    else if (side) cursor = side < 0 ? 'prev' : 'next';
    else if (r.marker) cursor = 'marker';
    else if (word) cursor = 'text';
  }
  if (r.stage.dataset.cursor !== cursor) r.stage.dataset.cursor = cursor;
}
function dropSelection(r) {
  if (!r.sel) return false;
  const { page } = r.sel;
  r.sel = null;
  if (r.view) r.view.refresh([page]);
  return true;
}

// ---------- pop-up over a selection or a mark ----------
function openPop(r, mark = null) {
  const { h, t } = r;
  const what = mark || r.sel;
  const text = mark ? mark.text : what.str;
  const inks = COLORS.map((c) => {
    const b = h('button', { type: 'button', class: `rd-swatch rd-${c}`, onclick: () => {
      if (!mark) { markSelection(r, c); return; }
      recolor(r, mark.id, c);
      closePop(r);
    } }, h('i'));
    setTip(b, t(`rd_color_${c}`), !mark && c === r.lastColor ? 'H' : '');
    press(b, mark && mark.color === c);
    return b;
  });
  const act = (icon, label, key, onclick, cls = '') => {
    const b = h('button', { type: 'button', class: `rd-act ${cls}`, onclick }, glyph(r, icon), t(label));
    if (key) setTip(b, t(label), key);
    return b;
  };
  const box = h('div', { class: 'rd-pop', role: 'dialog', 'aria-label': t(mark ? 'rd_mark' : 'rd_selection') }, inks,
    text ? act('copy', 'rd_copy', `${MOD}C`, () => { copy(r, text); closePop(r); }) : null,
    mark ? act('eraser', 'rd_remove', 'Del', () => { removeMark(r, mark.id); closePop(r); }, 'rd-wipe') : null);
  if (r.pop) r.pop.box.remove();
  r.el.append(box);
  r.pop = { box, page: what.page, rects: what.rects, text, mark: mark && mark.id };
  placePop(r);
}
function placePop(r) {
  if (!r.pop) return;
  const { box, page, rects } = r.pop;
  const all = rects.map((q) => r.view.rectOnScreen(page, q)).filter(Boolean);
  if (!all.length) { closePop(r); return; }
  const left = Math.min(...all.map((q) => q.left));
  const right = Math.max(...all.map((q) => q.left + q.width));
  const top = Math.min(...all.map((q) => q.top));
  const bottom = Math.max(...all.map((q) => q.top + q.height));
  place(r, box, { left, top, width: right - left, height: bottom - top }, { above: true, gap: 9 });
}
function closePop(r) {
  const had = !!r.pop;
  if (had) { r.pop.box.remove(); r.pop = null; r.hideTip(); }
  if (r.picked) { r.picked = null; r.view.refresh(); }
  return dropSelection(r) || had;
}
async function copy(r, text) {
  try {
    await navigator.clipboard.writeText(text.replace(/-\n/g, '').replace(/\s*\n\s*/g, ' '));
    r.ui.toast(r.t('rd_copied'));
  } catch { r.ui.toast(r.t('rd_copy_failed'), 'bad'); }
}

// ---------- foot: page number and the ruler ----------
const PAD = 18; // wood left of the first and right of the last page
function buildFoot(r) {
  const { h, t, parts: p } = r;
  p.prev = tool(r, 'left', t('rd_prev'), '←', () => r.view.turn(-1));
  p.next = tool(r, 'right', t('rd_next'), '→', () => r.view.turn(1));
  p.field = h('input', { class: 'rd-field', type: 'text', inputmode: 'numeric', maxlength: '11', autocomplete: 'off' });
  setTip(p.field, t('rd_goto'));
  p.back = h('button', { type: 'button', class: 'rd-back', hidden: true, onclick: () => goBack(r) }, glyph(r, 'return'), h('span'));
  p.field.addEventListener('focus', () => { r.hideTip(); if (!p.field.dataset.typed) p.field.select(); });
  p.field.addEventListener('blur', () => { delete p.field.dataset.typed; syncFoot(r); });
  p.field.addEventListener('input', () => { p.field.value = p.field.value.replace(/\D/g, ''); p.field.dataset.typed = '1'; });
  p.field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); goTyped(r); return; }
    // an untouched field does not swallow the arrow keys
    if (!p.field.dataset.typed && /^(Arrow|Page|Home|End)/.test(e.key)) { p.field.blur(); if (key(r, e)) e.preventDefault(); }
  });
  p.ticks = h('canvas');
  p.flags = h('div', { class: 'rd-flags' });
  p.slide = h('div', { class: 'rd-slide' });
  p.bubble = h('div', { class: 'rd-bubble', hidden: true });
  r.ruler = h('div', { class: 'rd-ruler', role: 'slider', tabindex: '0', hidden: r.total < 2, 'aria-label': t('rd_ruler'),
    'aria-valuemin': '1', 'aria-valuemax': String(r.total) }, p.ticks, p.flags, p.slide, p.bubble);
  ruleEvents(r);
  const total = h('span', { class: 'rd-total' }, `/ ${r.total}`);
  return h('div', { class: 'rd-foot' }, h('div', { class: 'rd-where' }, p.prev, p.field, total, p.next, p.back), r.ruler);
}
function goTyped(r) {
  const { field } = r.parts;
  const n = parseInt(field.value, 10);
  if (n >= 1 && n <= r.total) { field.blur(); jump(r, n); return; }
  r.ui.toast(r.t('rd_goto_range', { total: r.total }));
  field.select();
}
function syncFoot(r) {
  const { t, parts: p, at } = r;
  const pages = openPages(r);
  const label = pages.join('–');
  if (document.activeElement !== p.field) p.field.value = label;
  p.field.style.width = `${Math.max(3, `${r.total}`.length * (isTwo(r) ? 2 : 1) + 1.6)}ch`;
  p.prev.disabled = pages[0] <= 1;
  p.next.disabled = pages.at(-1) >= r.total;
  p.back.hidden = !r.backTo || pages.includes(r.backTo);
  if (!p.back.hidden) {
    p.back.lastChild.textContent = t('rd_page_short', { n: r.backTo });
    setTip(p.back, t('rd_back_to', { n: r.backTo }), MAC ? '⌥←' : 'Alt ←');
  }
  const x0 = pageX(r, pages[0]);
  const x1 = pageX(r, pages.at(-1));
  const wide = Math.max(24, x1 - x0 + 24);
  p.slide.style.width = `${wide}px`;
  p.slide.style.transform = `translateX(${(x0 + x1) / 2 - wide / 2}px)`;
  r.ruler.setAttribute('aria-valuenow', String(at.main));
  const chapter = chapterAt(r, at.main);
  r.ruler.setAttribute('aria-valuetext', t('rd_page_of', { n: label, total: r.total }) + (chapter ? `, ${chapter.title}` : ''));
}
const pageX = (r, n) => PAD + ((n - 1) / Math.max(1, r.total - 1)) * (r.ruler.clientWidth - 2 * PAD);

// Ticks for the pages, numbers where there is room, and the chapters as pieces of an inlaid strip.
function drawRuler(r) {
  const { ticks } = r.parts;
  const w = r.ruler.clientWidth;
  const h = r.ruler.clientHeight;
  if (!w) return;
  const dpr = window.devicePixelRatio || 1;
  ticks.width = Math.round(w * dpr); ticks.height = Math.round(h * dpr);
  const ctx = ticks.getContext('2d');
  const css = getComputedStyle(r.ruler);
  const color = (name) => css.getPropertyValue(name).trim();
  ctx.scale(dpr, dpr);
  const line = (x, len, wide = 1) => ctx.fillRect(Math.round(x * dpr) / dpr, 0, wide, len);
  const gap = (w - 2 * PAD) / Math.max(1, r.total - 1);
  const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const numbers = nice.find((v) => v * gap >= 44) || 1000;
  const small = nice.find((v) => v * gap >= 5) || 1000;
  const now = chapterAt(r, r.at.main);
  r.chapters.forEach((c, i) => {
    const x = pageX(r, c.from) - gap / 2;
    const end = c.to >= r.total ? w - 4 : pageX(r, c.to) + gap / 2;
    ctx.fillStyle = color(c === now ? '--rl-now' : i % 2 ? '--rl-b' : '--rl-a');
    ctx.fillRect(Math.max(4, x) + 0.75, h - 7, Math.max(1.5, end - Math.max(4, x) - 1.5), 4);
  });
  ctx.fillStyle = color('--rl-ink');
  ctx.font = `600 10.5px ${getComputedStyle(r.el).fontFamily}`;
  ctx.textAlign = 'center';
  let lastText = -100;
  for (let n = 1; n <= r.total; n++) {
    const big = n === 1 || n % numbers === 0;
    if (!big && n % small) continue;
    const x = pageX(r, n);
    line(x, big ? 9 : numbers % 2 === 0 && n % (numbers / 2) === 0 ? 7 : 4.5);
    if (!big || x - lastText < 26) continue;
    ctx.fillText(String(n), x + 0.5, 19.5);
    lastText = x;
  }
}
function drawFlags(r) {
  r.parts.flags.replaceChildren(...r.st.bookmarks.map((n) => r.h('i', { style: `left: ${Math.round(pageX(r, n))}px` })));
}
function ruleEvents(r) {
  const { bubble } = r.parts;
  const pageOf = (e) => {
    const box = r.ruler.getBoundingClientRect();
    return clamp(Math.round(((e.clientX - box.left - PAD) / Math.max(1, box.width - 2 * PAD)) * (r.total - 1)) + 1, 1, r.total);
  };
  const tell = (n) => {
    const chapter = chapterAt(r, n);
    bubble.replaceChildren(r.h('b', null, r.t('rd_page', { n })), ...(chapter ? [r.h('span', null, txt(chapter.title))] : []));
    bubble.hidden = false;
    const half = bubble.offsetWidth / 2;
    bubble.style.left = `${clamp(pageX(r, n), half - 8, r.ruler.clientWidth - half + 4)}px`;
  };
  let held = null;
  let frame = 0;
  r.ruler.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    held = { start: r.at.main, page: pageOf(e) };
    r.ruler.setPointerCapture(e.pointerId);
    r.ruler.classList.add('held');
    tell(held.page);
    r.view.show(held.page, { animate: false });
  });
  r.ruler.addEventListener('pointermove', (e) => {
    const n = pageOf(e);
    tell(n);
    if (!held || held.page === n) return;
    held.page = n;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (held) r.view.show(held.page, { animate: false }); });
  });
  const drop = () => {
    if (!held) return;
    const { start, page } = held;
    held = null;
    r.ruler.classList.remove('held');
    r.view.show(page, { animate: false });
    if (Math.abs(page - start) > 2) { r.backTo = start; syncFoot(r); }
  };
  r.ruler.addEventListener('pointerup', drop);
  r.ruler.addEventListener('pointercancel', drop);
  r.ruler.addEventListener('pointerleave', () => { if (!held) bubble.hidden = true; });
}

// ---------- moving about ----------
// A jump remembers where it came from: "Back to page 12" next to the page number.
function jump(r, page, { flash = false, rect = null, remember = true } = {}) {
  const from = r.at.main;
  if (remember && !openPages(r).includes(page) && Math.abs(page - from) > 2) r.backTo = from;
  r.view.show(page);
  if (rect && r.view.reveal) r.view.reveal(page, rect);
  if (flash) glow(r, page, 1);
  syncFoot(r);
}
// "Here it is": a frame of pencil yellow that fades in a few steps, so that a 3D view has little to redraw.
function glow(r, page, light) {
  clearTimeout(r.flashTimer);
  if (r.dead) return;
  r.flash = light > 0 ? { page, light } : null;
  r.view.refresh([page]);
  if (light > 0) r.flashTimer = setTimeout(() => glow(r, page, light - 0.25), light === 1 ? 900 : 90);
}
function goBack(r) {
  if (!r.backTo) return false;
  const to = r.backTo;
  r.backTo = r.at.main;
  r.view.show(to);
  syncFoot(r);
  return true;
}
function onShown(r, s) {
  const moved = s.left !== r.at.left || s.right !== r.at.right;
  const chapter = chapterAt(r, r.at.main);
  r.at = s;
  if (r.st.page !== s.main) { r.st.page = s.main; changed(r); }
  if (moved) {
    r.spots.clear();
    closePop(r);
    clearTimeout(r.tellTimer);
    r.tellTimer = setTimeout(() => {
      r.live.textContent = r.t('rd_page_of', { n: openPages(r).join('–'), total: r.total });
      tellPages(r);
      r.tellTimer = setTimeout(() => tellPages(r), 1200);
    }, 250);
    for (const n of openPages(r)) loadText(r, n);
  }
  if (chapter !== chapterAt(r, s.main)) drawRuler(r);
  syncFoot(r);
  syncTools(r);
  markContents(r);
  markThumbs(r);
}

// ---------- keyboard ----------
function key(r, e) {
  if (e.defaultPrevented || e.isComposing || r.dead || !r.view) return false;
  const done = act(r, e);
  if (done) e.preventDefault();
  return done;
}
function act(r, e) {
  const on = e.target && e.target.closest ? e.target : document.body;
  const typing = !!on.closest('input, textarea, select, [contenteditable]');
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if ((e.ctrlKey || e.metaKey) && !e.altKey) return withCtrl(r, k, e.shiftKey, typing);
  if (k === 'Escape') return closeTop(r);
  if (typing) return false;
  if (e.altKey) return k === 'ArrowLeft' && goBack(r);
  if ((k === ' ' || k === 'Enter') && on.closest('button, a, [role=switch]')) return false;
  if (/^\d$/.test(k)) { // digits, then Enter
    const { field } = r.parts;
    field.dataset.typed = '1';
    field.focus();
    field.value = k;
    return true;
  }
  const { view } = r;
  const read = (dir, part) => (view.scroll && view.scroll(dir, part)) || view.turn(dir);
  const keys = {
    ArrowRight: () => view.turn(1),
    ArrowLeft: () => view.turn(-1),
    ArrowDown: () => read(1, 0.16),
    ArrowUp: () => read(-1, 0.16),
    PageDown: () => read(1),
    PageUp: () => read(-1),
    ' ': () => read(e.shiftKey ? -1 : 1),
    Home: () => jump(r, 1),
    End: () => jump(r, r.total),
    Delete: () => { if (r.picked) { const id = r.picked; closePop(r); removeMark(r, id); } },
    b: () => toggleBookmark(r),
    h: () => {
      if (r.pop && r.sel) markSelection(r, r.lastColor);
      else if (e.shiftKey) takeMarker(r, COLORS[(COLORS.indexOf(r.marker || r.lastColor) + 1) % 4]);
      else takeMarker(r, r.marker ? null : r.lastColor);
    },
    c: () => r.parts.side.click(),
    v: () => setPages(r, isTwo(r) ? 'one' : 'two'),
    d: () => { if (r.on.switch3d) switch3d(r); },
    f: () => { if (r.on.fullWindow) setFull(r, !r.full); },
    w: () => fitZoom(r),
    n: () => { if (r.on.makeNotes) openNotes(r); },
    m: () => { if (r.parts.more.offsetParent) openMore(r); },
  };
  if (!Object.hasOwn(keys, k) || (r.readOnly && 'bh'.includes(k))) return false;
  keys[k]();
  return true;
}
function withCtrl(r, k, shift, typing) {
  if (k === 'f') { openSide(r, 'search'); return true; }
  if (k === '+' || k === '=') { zoomBy(r, 1); return true; }
  if (k === '-') { zoomBy(r, -1); return true; }
  if (k === '0') { r.view.setZoom(1); syncTools(r); return true; }
  if (typing) return false;
  if (k === 'z') { if (shift) redo(r); else undo(r); return true; }
  if (k === 'y') { redo(r); return true; }
  if (k === 'c' && r.pop && r.pop.text) { copy(r, r.pop.text); return true; }
  return false;
}
// Esc closes one thing at a time, the top-most first.
function closeTop(r) {
  const { field } = r.parts;
  if (closeMenu(r) || closePop(r)) return true;
  if (document.activeElement === field) { field.blur(); return true; }
  if (r.side === 'search') { openSide(r, null); return true; }
  if (r.marker) { takeMarker(r, null); return true; }
  if (r.side) { openSide(r, null); return true; }
  if (r.full) { setFull(r, false); return true; }
  return false;
}

// ---------- views ----------
async function useView(r, createView) {
  const mine = ++r.viewRound;
  const { theme } = r;
  const box = r.h('div', { class: 'rd-view' });
  r.stage.append(box); // waits behind the present view until it can show something
  r.parts.sw3d.setAttribute('aria-busy', 'true');
  let view = null;
  try {
    view = await createView({
      host: box, source: r.source, page: r.st.page, pages: r.st.pages, theme: r.theme, reducedMotion: reduced(), t: r.t,
      decorate: (ctx, n, w, h) => decorate(r, ctx, n, w, h),
      onShow: (s) => { if (view && view === r.view) onShown(r, s); },
      onPaper: (e) => !!view && view === r.view && onPaper(r, e),
    });
  } catch (e) {
    box.remove();
    if (mine === r.viewRound) r.parts.sw3d.removeAttribute('aria-busy');
    if (!r.view || r.dead) throw e;
    if (mine === r.viewRound) r.ui.toast(r.t('rd_view_failed'), 'bad');
    return false;
  }
  if (r.dead || mine !== r.viewRound) { view.destroy(); box.remove(); return false; }
  const old = r.view;
  closePop(r);
  r.view = view;
  if (r.theme !== theme) view.setTheme(r.theme); // changed while the view was getting ready
  if (old) { old.destroy(); r.viewBox.remove(); }
  r.viewBox = box;
  box.classList.add('ready');
  r.view3d = { ...r.view3d, on: view.kind === '3d' };
  r.parts.sw3d.removeAttribute('aria-busy');
  // the page may have been turned while the new view was getting ready
  if (view.shown().main !== r.st.page) view.show(r.st.page, { animate: false });
  onShown(r, view.shown());
  view.refresh();
  return true;
}

export async function openReader(options) {
  const { host, doc, source, createView, ui } = options;
  const r = {
    ui, h: ui.h, t: ui.t, doc, source, on: options.on || {}, view3d: options.view3d || { on: false, possible: false, why: '' },
    readOnly: !!source.hotspots, tools: options.tools || null,
    theme: options.theme || 'light', total: source.numPages, st: cleanState(options.state, source.numPages),
    view: null, viewBox: null, viewRound: 0, at: null, parts: {}, texts: new Map(), spots: new Map(), outline: [], chapters: [],
    side: null, lastTab: 'contents', full: false, menu: null, pop: null,
    marker: null, lastColor: 'yellow', press: null, sel: null, picked: null,
    search: { query: '', results: [], index: -1, place: null, state: '', pages: new Map(), rows: [], stop: null },
    past: [], future: [], backTo: null, flash: null, dirty: false, dead: false, hideTip() {},
  };
  if (options.page) r.st.page = clamp(options.page, 1, r.total);
  r.at = { left: null, right: r.st.page, main: r.st.page };

  const strip = buildStrip(r);
  r.stage = r.h('div', { class: 'rd-stage' });
  r.sr = r.h('div', { class: 'rd-sr', role: 'document' });
  r.live = r.h('div', { class: 'rd-sr', 'aria-live': 'polite' });
  r.tip = r.h('div', { class: 'rd-tip', 'aria-hidden': 'true', hidden: true });
  const body = r.h('div', { class: 'rd-body' }, buildSide(r), r.stage, r.sr);
  r.el = r.h('div', { class: 'rd', lang: ui.lang }, strip, body, buildFoot(r), r.live, r.tip);
  r.el.inert = true; // until there is a view
  host.append(r.el);
  watchTips(r);
  // A click on a tool leaves the focus alone, so Space and the arrows keep turning pages.
  r.el.addEventListener('mousedown', (e) => { if (e.button === 0 && !e.target.closest('input')) e.preventDefault(); });
  r.el.addEventListener('pointerdown', (e) => {
    const inside = [r.menu && r.menu.box, r.menu && r.menu.button, r.stage]; // a press on the stage closes it by itself
    if (r.menu && !inside.some((el) => el.contains(e.target))) closeMenu(r);
  });
  // Zooming and scrolling happen inside the view; the label and the pop-up follow.
  let frame = 0;
  const follow = () => {
    frame ||= requestAnimationFrame(() => { frame = 0; if (!r.dead && r.view) { syncTools(r); placePop(r); } });
  };
  r.stage.addEventListener('wheel', follow, { passive: true });
  r.stage.addEventListener('scroll', follow, { capture: true, passive: true });
  r.stage.addEventListener('pointerdown', () => { closePop(r); closeMenu(r); }); // also when a view does not report the press
  const saveNow = () => flush(r);
  window.addEventListener('pagehide', saveNow);

  try { await useView(r, createView); } catch (e) {
    r.dead = true;
    window.removeEventListener('pagehide', saveNow);
    r.el.remove();
    throw e;
  }
  r.el.inert = false;

  const watch = new ResizeObserver(() => {
    if (r.dead) return;
    closeMenu(r);
    r.view.resize();
    drawRuler(r);
    drawFlags(r);
    syncFoot(r);
    syncTools(r);
    placePop(r);
  });
  watch.observe(r.stage);
  watch.observe(r.ruler);
  document.fonts.ready.then(() => { if (!r.dead) drawRuler(r); });
  source.outline().catch(() => []).then((items) => {
    if (r.dead) return;
    r.outline = items || [];
    r.chapters = chaptersOf(r.outline, r.total);
    drawRuler(r);
    syncFoot(r);
    if (r.side === 'contents') { r.parts.list.replaceChildren(); fillContents(r); }
  });

  return {
    el: r.el,
    get state() { return structuredClone(r.st); },
    goTo: (page, { flash = false } = {}) => jump(r, clamp(Math.round(page) || 1, 1, r.total), { flash }),
    key: (e) => key(r, e),
    setFull: (on) => { if (r.full !== on) setFull(r, on); },
    setTheme(theme) { r.theme = theme; r.view.setTheme(theme); drawRuler(r); },
    useView: (create) => useView(r, create),
    destroy() {
      if (r.dead) return;
      flush(r);
      r.dead = true;
      for (const id of [r.flashTimer, r.tellTimer]) clearTimeout(id);
      if (r.search.stop) r.search.stop.abort();
      if (r.thumbs) r.thumbs.stop();
      watch.disconnect();
      window.removeEventListener('pagehide', saveNow);
      if (r.view) r.view.destroy();
      r.el.remove();
    },
  };
}
