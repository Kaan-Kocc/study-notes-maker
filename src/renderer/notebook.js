/* global h, t, mdToHtml, S, NO_CONTENT, renameDoc, readPage, $, coverFace, coverBack, pageExtras, switch3d */
'use strict';
// The notebook: shows the notes as a real notebook with a cover, a contents page and
// lined pages that turn with buttons, the arrow keys, or by dragging/swiping.

const NB = { view: null, anim: null, drag: null, pending: 0, lastKey: '' };


function nbMode() { return localStorage.getItem('nbHand') === '0' ? 'plain' : 'hand'; }

const RECAP_RE = /📝|tekrar|recap|summary|özet|wiederholung|repaso|récap|riepilogo|resumo|samenvatting/i;

/**
 * Takes away the numbers the AI wrote before the headings of one part ("1.", "2)", "2.3"): the notebook has its own.
 * A number that belongs to the words stays: "1914 Olayları", "3 types of rock", "19. Yüzyıl", "1. Dünya Savaşı".
 */
function dropNumbers(heads) {
  const parts = heads.map((el) => /^\s*(\d+(?:\.\d+)+[.)]?|\d+[.)]?)\s+(\S[^]*)$/.exec(el.firstChild && el.firstChild.nodeType === 3 ? el.firstChild.textContent : ''));
  const counted = heads.length > 1 && parts.every((m, i) => m && parseInt(m[1], 10) === parseInt(parts[0][1], 10) + i)
    && new Set(heads.map((el, i) => el.textContent.trim().slice(parts[i][1].length).trim())).size === heads.length;
  heads.forEach((el, i) => {
    const m = parts[i];
    if (m && (counted || /^\d+\.\d|\)$/.test(m[1]))) el.firstChild.textContent = m[2];
  });
}
function numberHeading(el, num) {
  const first = el.firstChild;
  if (first && first.nodeType === 3 && first.textContent.trimStart().startsWith(num + ' ')) first.textContent = first.textContent.trimStart().slice(num.length + 1);
  el.prepend(h('span', { class: 'nb-num' }, num));
}

function classifyNote(bq) {
  const txt = bq.textContent.trim().toLowerCase();
  let k = 'tip';
  if (/^📌|^(tanım|definition|definición|définition|definizione|definição|definitie)/.test(txt)) k = 'def';
  else if (/^⚠|^(dikkat|watch out|achtung|atención|attention|attenzione|atenção|let op)/.test(txt)) k = 'warn';
  else if (/^✏|^(örnek|example|beispiel|ejemplo|exemple|esempio|exemplo|voorbeeld)/.test(txt)) k = 'ex';
  bq.classList.add('nb-note-' + k);
}

/** "PDF pages 3–5" over a part of the notes: a link that opens the PDF there. */
function pagesLink(s) {
  return h('a', { class: 'nb-src', role: 'link', tabindex: '0', 'data-pdf': s.from, title: t('openAtPage', { p: s.from }) }, t('pagesTag', { from: s.from, to: s.to }));
}

/** Turns the notes into a flat list of blocks (headings, lists, boxes …) in reading order. */
function nbBlocks(notes) {
  const blocks = [];
  const md = (text) => { const box = document.createElement('div'); box.innerHTML = mdToHtml(text); return Array.from(box.children); };
  const ov = notes.overview;
  if (ov && ov.status === 'done' && ov.markdown) {
    blocks.push(h('div', { class: 'nb-tag' }, t('overviewTag')));
    for (const el of md(ov.markdown)) {
      if (el.tagName === 'H1') { const e2 = h('h2', null); e2.innerHTML = el.innerHTML; blocks.push(e2); continue; }
      if (el.tagName === 'BLOCKQUOTE') classifyNote(el);
      blocks.push(el);
    }
  }
  let n2 = 0; let n3 = 0;
  for (const s of notes.sections) {
    const tag = pagesLink(s);
    if (s.status === 'done' && s.markdown && s.markdown !== NO_CONTENT) {
      blocks.push(h('div', { class: 'nb-tag' }, tag));
      const els = md(s.markdown);
      dropNumbers(els.filter((el) => /^H[12]$/.test(el.tagName)));
      let under = []; // the smaller headings below one main heading are counted together
      for (const el of [...els, null]) {
        if (el && el.tagName === 'H3' && !RECAP_RE.test(el.textContent)) under.push(el);
        else if (!el || /^H[12]$/.test(el.tagName)) { dropNumbers(under); under = []; }
      }
      for (let el of els) {
        if (el.tagName === 'H1') { const e2 = h('h2', null); e2.innerHTML = el.innerHTML; el = e2; }
        if (el.tagName === 'H2') { n2++; n3 = 0; numberHeading(el, `${n2}.`); }
        else if (el.tagName === 'H3' && !RECAP_RE.test(el.textContent)) { if (!n2) n2 = 1; n3++; numberHeading(el, `${n2}.${n3}`); }
        if (el.tagName === 'BLOCKQUOTE') classifyNote(el);
        blocks.push(el);
      }
    } else if (s.status === 'skipped') {
      blocks.push(h('div', { class: 'nb-skip' }, tag, ' · ' + t('skippedPart')));
    } else if (s.status === 'failed') {
      blocks.push(h('div', { class: 'nb-skip bad' }, tag, ' · ' + t('partFailed')));
    }
  }
  return blocks;
}

function isHead(el) { return /^H[1-4]$/.test(el.tagName) || el.classList.contains('nb-tag'); }

/** Puts as much of a list or table on the page as fits. Returns { placed, rest } or null. */
function splitBlock(el, body, over) {
  if (el.tagName === 'UL' || el.tagName === 'OL') {
    const items = Array.from(el.children);
    if (items.length < 2) return null;
    const part = el.cloneNode(false);
    body.append(part);
    let k = 0;
    for (; k < items.length; k++) { part.append(items[k]); if (over()) { part.removeChild(items[k]); break; } }
    if (k === 0 || k === items.length) { body.removeChild(part); for (const it of items) el.append(it); return null; }
    const rest = el.cloneNode(false);
    for (let j = k; j < items.length; j++) rest.append(items[j]);
    if (el.tagName === 'OL') rest.setAttribute('start', String((parseInt(el.getAttribute('start') || '1', 10)) + k));
    return { placed: part, rest };
  }
  if (el.tagName === 'TABLE') {
    const head = el.querySelector('thead');
    const rows = Array.from(el.querySelectorAll('tbody > tr'));
    if (rows.length < 2) return null;
    const make = () => { const tb = el.cloneNode(false); if (head) tb.append(head.cloneNode(true)); const b = document.createElement('tbody'); tb.append(b); return [tb, b]; };
    const [part, pb] = make();
    body.append(part);
    let k = 0;
    for (; k < rows.length; k++) { pb.append(rows[k]); if (over()) { pb.removeChild(rows[k]); break; } }
    if (k === 0 || k === rows.length) {
      body.removeChild(part);
      const tb = el.querySelector('tbody') || el;
      for (const r of rows) tb.append(r);
      return null;
    }
    const [rest, rb] = make();
    for (let j = k; j < rows.length; j++) rb.append(rows[j]);
    return { placed: part, rest };
  }
  return null;
}

function measurePage(pw, ph, mode) {
  const body = h('div', { class: 'nb-body md' });
  const page = h('div', { class: `nb-page nb-paper nb-${mode} nb-measure`, style: `width:${pw}px;height:${ph}px` }, body);
  document.body.append(page);
  return { page, body, over: () => body.scrollHeight > body.clientHeight + 1 };
}

/** Splits the blocks into pages that fit exactly. */
function nbPaginate(blocks, pw, ph, mode) {
  const m = measurePage(pw, ph, mode);
  const pages = [];
  let cur = [];
  // which block (counted in reading order) each page starts with, to find a place again after a new layout
  let curStart = -1;
  const finish = () => { cur.start = curStart; pages.push(cur); cur = []; curStart = -1; m.body.innerHTML = ''; };
  const queue = blocks.map((el, i) => ({ el, i }));
  while (queue.length) {
    const item = queue.shift();
    const el = item.el;
    m.body.append(el); cur.push(el);
    if (curStart < 0) curStart = item.i;
    if (!m.over()) continue;
    m.body.removeChild(el); cur.pop();
    if (!cur.length) curStart = -1;
    const sp = splitBlock(el, m.body, m.over);
    if (sp) { if (curStart < 0) curStart = item.i; cur.push(sp.placed); queue.unshift({ el: sp.rest, i: item.i }); finish(); continue; }
    if (!cur.length) { m.body.append(el); cur.push(el); curStart = item.i; finish(); continue; } // taller than a page: the page scrolls
    // do not leave a heading alone at the bottom of a page
    const moved = [];
    while (cur.length > 1 && isHead(cur[cur.length - 1])) moved.unshift(cur.pop());
    const firstMoved = moved.length ? item.i - moved.length : item.i;
    finish();
    queue.unshift(...moved.map((e, k) => ({ el: e, i: firstMoved + k })), item);
  }
  if (cur.length) finish();
  m.page.remove();
  return pages;
}

/** Builds the whole notebook: cover, contents pages, note pages. */
function nbBuild(meta, notes, pw, ph, mode) {
  const contentPages = nbPaginate(nbBlocks(notes), pw, ph, mode);
  // contents entries: every main heading with its page
  const entries = [];
  contentPages.forEach((nodes, i) => {
    for (const el of nodes) {
      if (el.tagName === 'H2') entries.push({ text: el.textContent.trim().replace(/^(\d+\.)(?=\S)/, '$1 '), page: i, sub: false });
    }
  });
  // how many contents pages do we need?
  const m = measurePage(pw, ph, mode);
  m.body.append(h('div', { class: 'nb-toc-title' }, t('tocTitle')));
  const tocPages = [[]];
  for (const e of entries) {
    const a = h('a', null, h('span', { class: 'tt' }, e.text), h('span', { class: 'dots' }), h('span', { class: 'pn' }, '00'));
    m.body.append(a);
    if (m.over()) { m.body.innerHTML = ''; m.body.append(a); tocPages.push([]); }
    tocPages[tocPages.length - 1].push(e);
  }
  m.page.remove();
  const tocCount = entries.length ? tocPages.length : 0;
  const pages = [{ kind: 'cover' }];
  if (tocCount) tocPages.forEach((list, i) => pages.push({ kind: 'toc', entries: list, first: i === 0 }));
  contentPages.forEach((nodes) => pages.push({ kind: 'content', nodes, start: nodes.start }));
  const firstContent = 1 + tocCount;
  for (const e of entries) e.index = firstContent + e.page;
  if (!contentPages.length) pages.push({ kind: 'blank' });
  // the back cover closes the notebook; it must land on a left-hand page in the two-page view,
  // so an empty lined page goes before it when needed (real notebooks end with one too)
  if (pages.length % 2 === 0) pages.push({ kind: 'paper' });
  pages.push({ kind: 'back' });
  return { pages, firstContent };
}

function nbPageEl(view, i, side) {
  const p = view.pages[i];
  const meta = S.doc.meta;
  const notes = S.doc.notes;
  if (!p) return h('div', { class: 'nb-page nb-empty' });
  if (p.kind === 'cover') {
    const d = new Date(meta.addedAt);
    const face = coverFace(meta.id, meta.name, {
      cls: 'nb-page nb-cover',
      sub: t('coverPages', { from: notes.settings.from, to: notes.settings.to }),
      extra: h('button', { class: 'nb-rename', title: t('editName'), onclick: (e) => { e.stopPropagation(); renameDoc(); } }, '✎'),
      foot: h('div', { class: 'nb-cover-foot' }, 'Study Notes Maker', h('small', null, d.toLocaleDateString(S.lang === 'tr' ? 'tr-TR' : undefined, { day: 'numeric', month: 'long', year: 'numeric' }))),
    });
    return face;
  }
  const body = h('div', { class: 'nb-body md' });
  if (p.kind === 'back') return coverBack(meta.id);
  const page = h('div', { class: `nb-page nb-paper nb-${view.mode} ${side || ''}` },
    h('div', { class: 'nb-head' }, h('span', null, meta.name), h('span', null, p.kind === 'toc' ? '' : '')),
    body,
    h('div', { class: 'nb-foot' }, String(i)),
    ...pageExtras(meta.id, i));
  if (p.kind === 'toc') {
    if (p.first) body.append(h('div', { class: 'nb-toc-title' }, t('tocTitle')));
    const toc = h('div', { class: 'nb-toc' });
    for (const e of p.entries) {
      toc.append(h('a', { onclick: () => nbGo(e.index, true) }, h('span', { class: 'tt' }, e.text), h('span', { class: 'dots' }), h('span', { class: 'pn' }, String(e.index))));
    }
    body.append(toc);
  } else if (p.kind === 'content') {
    for (const n of p.nodes) body.append(n.cloneNode(true));
  } else if (p.kind === 'paper') {
    // an empty lined page before the back cover
  } else {
    body.append(h('div', { class: 'nb-skip' }, t('emptyNotebook')));
  }
  return page;
}

/** A page as a place in the notes, the same for every size of the paper: its first block, or minus its number. */
function nbPlaceOf(pages, i) { return pages[i] && pages[i].start >= 0 ? pages[i].start : -i; }
function nbFind(pages, place) {
  if (place < 0) return Math.min(-place, pages.length - 1);
  return Math.max(0, pages.findLastIndex((p) => p.start <= place));
}

/** Where the flat notebook is open. Nobody has turned a page since it came from 3D: exactly the place it had there. */
function nbPlace() {
  const { pages, index, cameFrom } = NB.view;
  return cameFrom && cameFrom.index === index ? cameFrom.place : nbPlaceOf(pages, index);
}

/* ---------- showing and turning ---------- */
function nbNorm(i) {
  const v = NB.view;
  const max = v.pages.length - 1;
  i = Math.max(0, Math.min(max, i));
  if (v.spread && i > 0 && i % 2 === 0) i -= 1;
  return i;
}
function nbVisible(i) {
  const v = NB.view;
  if (!v.spread) return [i];
  return i === 0 ? [null, 0] : [i, i + 1];
}

function nbIndicator() {
  const v = NB.view;
  const el = $('#nbInd');
  if (!el) return;
  const last = v.pages.length - 1;
  const vis = nbVisible(v.index).filter((x) => x !== null && x <= last);
  if (vis.length === 1 && vis[0] === 0) el.textContent = t('cover');
  else if (vis.length === 1 && vis[0] === last && v.pages[last].kind === 'back') el.textContent = t('backCover');
  else el.textContent = t('pageOf', { n: vis.length > 1 ? `${vis[0]}–${vis[1]}` : String(vis[0]), total: last - 1 });
  const prev = $('#nbPrev'); const next = $('#nbNext');
  if (prev) prev.disabled = v.index === 0;
  if (next) next.disabled = nbNorm(v.index + (v.spread ? (v.index === 0 ? 1 : 2) : 1)) === v.index;
}

function nbSlot(view, i, pos) {
  const slot = h('div', { class: 'nb-slot ' + pos, style: `left:${pos === 'right' ? view.pw : 0}px;width:${view.pw}px;height:${view.ph}px` });
  slot.append(i === null ? h('div', { class: 'nb-page nb-empty' }) : nbPageEl(view, i, pos));
  return slot;
}

function nbDraw(slots) {
  const v = NB.view;
  const book = $('#nbBook');
  if (!book) return;
  book.innerHTML = '';
  if (v.spread) { book.append(nbSlot(v, slots[0], 'left'), nbSlot(v, slots[1], 'right')); } else book.append(nbSlot(v, slots[0], 'single'));
}

function nbShow() {
  const v = NB.view;
  const vis = nbVisible(v.index).map((x) => (x !== null && x < v.pages.length ? x : null));
  nbDraw(vis);
  nbIndicator();
}

// How far one turn goes from the current page in a direction (two pages in a spread).
function nbStepTarget(dir) {
  const v = NB.view;
  const step = v.spread ? (dir > 0 ? (v.index === 0 ? 1 : 2) : (v.index <= 1 ? v.index : 2)) : 1;
  return nbNorm(v.index + dir * step);
}

const TURN_MS = 380; // a normal turn
const FAST_MS = 200; // turns that were asked for while another was still moving

// Turns are never dropped: a turn asked for while a page is moving waits in line,
// and the moving page speeds up so the notebook keeps up with fast clicks or a held key.
function nbTurn(dir) {
  const v = NB.view;
  if (!v) return;
  nbUnstick();
  if (NB.anim) {
    NB.pending = Math.max(-4, Math.min(4, (NB.pending || 0) + dir));
    if (NB.anim.player) NB.anim.player.playbackRate = 2;
    return;
  }
  const target = nbStepTarget(dir);
  if (target === v.index) return;
  nbGo(target, true);
}

// Puts a turning leaf on the book for a turn to `target`; at(p) gives its look at progress p (0..1).
function nbPrepare(target) {
  const v = NB.view;
  const book = $('#nbBook');
  const dir = target > v.index ? 1 : -1;
  const old = nbVisible(v.index).map((x) => (x !== null && x < v.pages.length ? x : null));
  const neu = nbVisible(target).map((x) => (x !== null && x < v.pages.length ? x : null));
  const face = (i, side) => { const f = h('div', { class: 'nb-face ' + side }); f.append(i === null ? h('div', { class: 'nb-page nb-empty' }) : nbPageEl(v, i, !v.spread ? '' : (side === 'back') === (dir > 0) ? 'left' : 'right')); return f; };
  let leaf; let at;
  if (v.spread) {
    if (dir > 0) {
      nbDraw([old[0], neu[1]]);
      leaf = h('div', { class: 'nb-leaf', style: `left:${v.pw}px;width:${v.pw}px;height:${v.ph}px;transform-origin:left center` }, face(old[1], 'front'), face(neu[0], 'back'));
      at = (p) => ({ transform: `rotateY(${(-180 * p).toFixed(2)}deg)` });
    } else {
      nbDraw([neu[0], old[1]]);
      leaf = h('div', { class: 'nb-leaf', style: `left:0;width:${v.pw}px;height:${v.ph}px;transform-origin:right center` }, face(old[0], 'front'), face(neu[1], 'back'));
      at = (p) => ({ transform: `rotateY(${(180 * p).toFixed(2)}deg)` });
    }
  } else if (dir > 0) {
    nbDraw([neu[0]]);
    leaf = h('div', { class: 'nb-leaf', style: `left:0;width:${v.pw}px;height:${v.ph}px;transform-origin:left center` }, face(old[0], 'front'));
    at = (p) => ({ transform: `rotateY(${(-100 * p).toFixed(2)}deg)`, opacity: String(1 - p) });
  } else {
    nbDraw([old[0]]);
    leaf = h('div', { class: 'nb-leaf', style: `left:0;width:${v.pw}px;height:${v.ph}px;transform-origin:left center` }, face(neu[0], 'front'));
    at = (p) => ({ transform: `rotateY(${(-100 * (1 - p)).toFixed(2)}deg)`, opacity: String(p) });
  }
  // a soft shadow that darkens the page as it lifts
  const shades = [...leaf.children].map((f) => { const sh = h('div', { class: 'nb-leaf-shade' }); f.append(sh); return sh; });
  const shade = { style: { get opacity() { return shades[0].style.opacity; } }, animate: (k, o) => shades.map((x) => x.animate(k, o)) };
  const set = (p) => { Object.assign(leaf.style, at(p)); for (const x of shades) x.style.opacity = String(Math.sin(Math.PI * p) * 0.9); };
  set(0);
  book.append(leaf);
  return { leaf, at, set, shade, dir, target, from: v.index, p: 0, player: null, t0: performance.now() };
}

// Moves a prepared leaf from where it is now to p = to (1 = turned, 0 = back where it was).
async function nbFinish(tr, to, ms, easing) {
  NB.anim = tr;
  tr.t0 = performance.now();
  try {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduce && ms > 0 && tr.leaf.isConnected) {
      const fr = [{ ...tr.at(tr.p) }, { ...tr.at(to) }];
      const sh = [{ opacity: tr.shade.style.opacity || '0' }, { opacity: '0' }];
      tr.player = tr.leaf.animate(fr, { duration: ms, easing: easing || 'cubic-bezier(.22,.75,.3,1)', fill: 'forwards' });
      if (NB.pending) tr.player.playbackRate = 2;
      tr.shade.animate(sh, { duration: ms, fill: 'forwards' });
      // never wait longer than the animation should take, even if the browser does not report the end
      await Promise.race([tr.player.finished.catch(() => {}), new Promise((r) => setTimeout(r, ms + 400))]);
    }
    const v = NB.view;
    if (v && to === 1 && NB.anim === tr) { v.index = tr.target; S.nbPos[S.currentId] = tr.target; }
  } finally {
    if (NB.anim === tr) NB.anim = null;
  }
  if (NB.anim) return; // something else took over meanwhile
  if (NB.view && $('#nbBook')) nbShow();
  // carry out turns that were asked for while this one was moving
  if (NB.pending && NB.view && $('#nbBook')) {
    const dir = Math.sign(NB.pending);
    NB.pending -= dir;
    const target = nbStepTarget(dir);
    if (target !== NB.view.index) { await nbFinish(nbPrepare(target), 1, FAST_MS, 'cubic-bezier(.3,.6,.4,1)'); return; }
  }
  NB.pending = 0;
}

async function nbGo(target, animate) {
  const v = NB.view;
  if (v) nbUnstick();
  if (!v || NB.anim) return;
  target = nbNorm(target);
  if (target === v.index) return;
  const book = $('#nbBook');
  if (!animate || !book) {
    v.index = target;
    S.nbPos[S.currentId] = target;
    nbShow();
    return;
  }
  await nbFinish(nbPrepare(target), 1, TURN_MS);
}

// Dragging a page: the page follows the mouse or finger and turns (or falls back) when let go.
// A short click on the left or right part of the notebook turns the page too.
// Ends the current press or drag: the page turns if it was pulled far or fast enough, otherwise it
// falls back. A short click (no drag) on the outer part of a page turns it.
function nbDragEnd(e, cancelled) {
  const s = NB.drag;
  if (!s) return;
  NB.drag = null;
  if (s.tr) {
    if (performance.now() - s.lastT > 90) s.vx = 0; // the mouse stopped before letting go
    const fling = -s.tr.dir * s.vx; // px per ms in the turning direction
    const done = !cancelled && (s.tr.p > 0.3 || fling > 0.35);
    const left = done ? 1 - s.tr.p : s.tr.p;
    s.tr.dragging = false;
    NB.anim = null;
    nbFinish(s.tr, done ? 1 : 0, Math.max(120, left * TURN_MS), 'cubic-bezier(.2,.8,.3,1)');
    return;
  }
  if (cancelled || !e || !NB.view) return;
  const dx = e.clientX - s.x0; const dy = e.clientY - s.y0;
  if (Math.abs(dx) > 6 || Math.abs(dy) > 6 || performance.now() - s.t0 > 500) return;
  const r = s.book.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width;
  if (NB.view.spread ? fx > 0.5 : fx > 0.62) nbTurn(1);
  else if (NB.view.spread ? fx < 0.5 : fx < 0.38) nbTurn(-1);
}

// If a turn ever gets stuck (it should not), drop it so the notebook keeps working.
function nbUnstick() {
  const a = NB.anim;
  if (!a) return false;
  if (a.dragging && NB.drag && NB.drag.tr === a && NB.drag.book.isConnected) return false; // a real drag in progress
  if (!a.dragging && performance.now() - (a.t0 || 0) < 2500) return false; // still moving normally
  try { if (a.player) a.player.cancel(); } catch { /* ignore */ }
  NB.anim = null; NB.drag = null; NB.pending = 0;
  if (NB.view && $('#nbBook')) nbShow();
  return true;
}
window.addEventListener('blur', () => { if (NB.drag) nbDragEnd(null, true); });

function nbAttachPointer(book) {
  const blocked = (el) => el && el.closest && el.closest('a, button, input, textarea, select, .nb-rename');
  book.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !NB.view || blocked(e.target)) return;
    const d = NB.drag;
    if (d) {
      if (d.id !== e.pointerId && d.tr) return; // a second finger while one is dragging: ignore it
      nbDragEnd(null, true); // an old press whose release never arrived
    }
    NB.drag = { book, x0: e.clientX, y0: e.clientY, t0: performance.now(), id: e.pointerId, tr: null, lastX: e.clientX, lastT: performance.now(), vx: 0 };
  });
  book.addEventListener('pointermove', (e) => {
    const g = NB.drag;
    if (!g || e.pointerId !== g.id || g.book !== book) return;
    // the button was let go somewhere we did not hear about: finish the drag now
    if (e.pointerType === 'mouse' && e.buttons === 0) { nbDragEnd(e, false); return; }
    const dx = e.clientX - g.x0; const dy = e.clientY - g.y0;
    const now = performance.now();
    const dt = Math.max(1, now - g.lastT);
    g.vx = 0.7 * g.vx + 0.3 * ((e.clientX - g.lastX) / dt);
    g.lastX = e.clientX; g.lastT = now;
    if (!g.tr) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) || NB.anim) return;
      const dir = dx < 0 ? 1 : -1;
      const target = nbStepTarget(dir);
      if (target === NB.view.index) return;
      g.tr = nbPrepare(target);
      g.tr.dragging = true;
      NB.anim = g.tr; // keeps keys and buttons from starting another turn meanwhile
      try { book.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    const span = NB.view.spread ? NB.view.pw * 1.6 : NB.view.pw * 0.9;
    g.tr.p = Math.max(0, Math.min(1, (-g.tr.dir * dx) / span));
    g.tr.set(g.tr.p);
  });
  const end = (e, cancelled) => {
    const g = NB.drag;
    if (!g || e.pointerId !== g.id) return;
    nbDragEnd(e, cancelled);
  };
  book.addEventListener('pointerup', (e) => end(e, false));
  book.addEventListener('pointercancel', (e) => end(e, true));
  book.addEventListener('lostpointercapture', (e) => end(e, false));
  // the mouse wheel turns pages too, unless the page under the mouse can still scroll
  let acc = 0; let accT = 0;
  book.addEventListener('wheel', (e) => {
    if (!NB.view || e.ctrlKey) return;
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const body = e.target.closest && e.target.closest('.nb-body');
    if (body && body.scrollHeight > body.clientHeight + 2 && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      const atEnd = d > 0 ? body.scrollTop + body.clientHeight >= body.scrollHeight - 2 : body.scrollTop <= 0;
      if (!atEnd) return;
    }
    e.preventDefault();
    const now = performance.now();
    if (now - accT > 250) acc = 0;
    accT = now;
    acc += e.deltaMode === 1 ? d * 30 : d;
    if (Math.abs(acc) >= 60) { nbTurn(acc > 0 ? 1 : -1); acc = 0; }
  }, { passive: false });
}

/** Sizes the notebook to the window and (re)builds the pages when needed. */
function nbLayout() {
  const host = $('#nbHost');
  if (!host || !S.doc || !S.doc.notes) return;
  const main = $('#main');
  const availW = host.clientWidth;
  const top = host.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
  const availH = main.clientHeight - top - 64 - 40; // toolbar and hint

  let ph = Math.round(Math.min(900, Math.max(500, availH)));
  let pw = Math.round(ph * 0.72);
  const spread = availW >= pw * 2 + 20;
  if (!spread && pw > availW - 10) { pw = Math.max(320, availW - 10); ph = Math.round(pw / 0.72); }
  const mode = nbMode();
  const notes = S.doc.notes;
  const sig = notes.sections.map((s) => s.status[0] + (s.markdown || '').length).join(',') + '|' + ((notes.overview && notes.overview.markdown) || '').length;
  const key = [S.currentId, sig, pw, ph, mode, getComputedStyle(document.documentElement).getPropertyValue('--notes-size'), S.lang, S.doc.meta.name].join('#');
  if (!NB.view || NB.lastKey !== key) {
    const built = nbBuild(S.doc.meta, notes, pw, ph, mode);
    let keep = S.nbPos[S.currentId] || 0;
    const place = S.nbPlace[S.currentId];
    if (place !== undefined) { keep = nbFind(built.pages, place); delete S.nbPlace[S.currentId]; }
    const old = NB.view && NB.view.docId === S.currentId ? NB.view : null;
    if (old) {
      keep = old.index;
      // the same notes were laid out again (bigger letters, another window size …): stay at the
      // same place in the notes instead of the same page number, which now holds other notes
      const was = old.pages[old.index];
      if (old.sig === sig && was && was.kind === 'content' && was.start >= 0) {
        let k = built.firstContent;
        for (let j = built.firstContent; j < built.pages.length; j++) {
          const p = built.pages[j];
          if (p.kind !== 'content') break;
          if (p.start <= was.start) k = j; else break;
        }
        keep = k;
      } else if (old.sig === sig && was && was.kind === 'back') keep = built.pages.length - 1;
    }
    NB.view = { docId: S.currentId, sig, pages: built.pages, firstContent: built.firstContent, pw, ph, spread, mode, index: 0 };
    NB.view.index = nbNorm(keep);
    if (place !== undefined) NB.view.cameFrom = { index: NB.view.index, place };
    S.nbPos[S.currentId] = NB.view.index;
    NB.lastKey = key;
  } else {
    NB.view.spread = spread;
    NB.view.index = nbNorm(NB.view.index);
  }
  const book = $('#nbBook');
  book.className = 'nb-book' + (spread ? ' spread' : '');
  book.style.width = (spread ? pw * 2 : pw) + 'px';
  book.style.height = ph + 'px';
  nbShow();
}

/** Switches between handwriting and plain letters. */
function nbModeButton() {
  const hand = nbMode() === 'hand';
  return h('button', { class: 'btn small', onclick: () => { localStorage.setItem('nbHand', hand ? '0' : '1'); render(); } }, hand ? t('plainText') : t('handwriting'));
}

/** The notebook view (toolbar + book). extra: more toolbar buttons. */
function renderNotebookView(extra) {
  const wrap = h('div', { class: 'nb-wrap', id: 'nbHost' });
  const book = h('div', { class: 'nb-book', id: 'nbBook' });
  nbAttachPointer(book);
  // the pages are copies, so their links are looked after here
  const follow = (e) => { const a = e.target.closest('[data-pdf]'); if (a) readPage(Number(a.dataset.pdf)); };
  book.addEventListener('click', follow);
  book.addEventListener('keydown', (e) => { if (e.key === 'Enter') follow(e); });
  wrap.append(
    h('div', { class: 'toolbar nb-toolbar' },
      h('button', { class: 'btn nb-turn', id: 'nbPrev', title: t('prevPage'), onclick: () => nbTurn(-1) }, icon('left')),
      h('button', { class: 'nb-ind', id: 'nbInd', title: t('goToPageHint'), onclick: () => nbAskPage('') }, ''),
      h('button', { class: 'btn nb-turn', id: 'nbNext', title: t('nextPage'), onclick: () => nbTurn(1) }, icon('right')),
      h('div', { class: 'sep' }),
      nbModeButton(),
      ...(extra || []), switch3d()),
    book,
    h('div', { class: 'nb-hint' }, t('swipeHint')));
  setTimeout(nbLayout, 0);
  return wrap;
}

/** Turns the page indicator into a small box where a page number can be typed. */
function nbAskPage(start) {
  const v = NB.view; const ind = $('#nbInd');
  if (!v || !ind || $('#nbGoto')) return;
  const total = v.pages.length - 2;
  const input = h('input', { id: 'nbGoto', class: 'nb-goto', type: 'text', inputmode: 'numeric', maxlength: '5', placeholder: '1–' + total, 'aria-label': t('goToPage') });
  input.value = start;
  const box = h('form', { class: 'nb-ind nb-ind-edit' }, h('span', null, t('goToPage')), input, h('span', { class: 'nb-goto-total' }, '/ ' + total));
  let done = false;
  const close = (go) => {
    if (done) return; done = true;
    const n = parseInt(input.value, 10);
    box.replaceWith(ind);
    nbIndicator();
    if (go && n > 0) nbGo(Math.min(n, total), true);
  };
  box.addEventListener('submit', (e) => { e.preventDefault(); close(true); });
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, ''); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); } });
  input.addEventListener('blur', () => close(false));
  ind.replaceWith(box);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function nbKey(e) {
  if (!NB.view || !$('#nbBook')) return false;
  if ($('#modalRoot').children.length) return false;
  const tag = (e.target && e.target.tagName) || '';
  if (/INPUT|TEXTAREA|SELECT/.test(tag)) return false;
  const map = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 };
  if (map[e.key]) { nbTurn(map[e.key]); return true; }
  if (e.key === 'Home') { nbGo(0, true); return true; }
  if (e.key === 'End') { nbGo(NB.view.pages.length - 1, true); return true; }
  if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { nbAskPage(e.key); return true; }
  if (e.key.toLowerCase() === 'g' && (e.ctrlKey || e.metaKey)) { nbAskPage(''); return true; }
  return false;
}
