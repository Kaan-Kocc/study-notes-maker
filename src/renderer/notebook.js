/* global h, t, mdToHtml, S, NO_CONTENT, renameDoc, $, coverFace, pageExtras */
'use strict';
// The notebook: shows the notes as a real notebook with a cover, a contents page and
// lined pages that turn with buttons, the arrow keys, or by dragging/swiping.

const NB = { view: null, anim: false, lastKey: '' };


function nbMode() { return localStorage.getItem('nbHand') === '0' ? 'plain' : 'hand'; }

const RECAP_RE = /📝|tekrar|recap|summary|özet|wiederholung|repaso|récap|riepilogo|resumo|samenvatting/i;

function numberHeading(el, num) {
  // remove a number the AI may have written itself ("1.", "2.3", "1)")
  const first = el.firstChild;
  if (first && first.nodeType === 3) first.textContent = first.textContent.replace(/^\s*\d+(\.\d+)*[.)]?\s+/, '');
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
    const tag = t('pagesTag', { from: s.from, to: s.to });
    if (s.status === 'done' && s.markdown && s.markdown !== NO_CONTENT) {
      blocks.push(h('div', { class: 'nb-tag' }, tag));
      for (let el of md(s.markdown)) {
        if (el.tagName === 'H1') { const e2 = h('h2', null); e2.innerHTML = el.innerHTML; el = e2; }
        if (el.tagName === 'H2') { n2++; n3 = 0; numberHeading(el, `${n2}.`); }
        else if (el.tagName === 'H3' && !RECAP_RE.test(el.textContent)) { if (!n2) n2 = 1; n3++; numberHeading(el, `${n2}.${n3}`); }
        if (el.tagName === 'BLOCKQUOTE') classifyNote(el);
        blocks.push(el);
      }
    } else if (s.status === 'skipped') {
      blocks.push(h('div', { class: 'nb-skip' }, tag + ' · ' + t('skippedPart')));
    } else if (s.status === 'failed') {
      blocks.push(h('div', { class: 'nb-skip bad' }, tag + ' · ' + t('partFailed')));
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
  const finish = () => { pages.push(cur); cur = []; m.body.innerHTML = ''; };
  const queue = blocks.slice();
  while (queue.length) {
    const el = queue.shift();
    m.body.append(el); cur.push(el);
    if (!m.over()) continue;
    m.body.removeChild(el); cur.pop();
    const sp = splitBlock(el, m.body, m.over);
    if (sp) { cur.push(sp.placed); queue.unshift(sp.rest); finish(); continue; }
    if (!cur.length) { m.body.append(el); cur.push(el); finish(); continue; } // taller than a page: the page scrolls
    // do not leave a heading alone at the bottom of a page
    const moved = [];
    while (cur.length > 1 && isHead(cur[cur.length - 1])) moved.unshift(cur.pop());
    finish();
    queue.unshift(...moved, el);
  }
  if (cur.length) pages.push(cur);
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
  contentPages.forEach((nodes) => pages.push({ kind: 'content', nodes }));
  const firstContent = 1 + tocCount;
  for (const e of entries) e.index = firstContent + e.page;
  if (!contentPages.length) pages.push({ kind: 'blank' });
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
      extra: h('button', { class: 'nb-rename', title: t('editName'), onclick: (e) => { e.stopPropagation(); renameDoc(); } }, '✏️'),
      foot: h('div', { class: 'nb-cover-foot' }, 'Study Notes Maker', h('small', null, d.toLocaleDateString(S.lang === 'tr' ? 'tr-TR' : undefined, { day: 'numeric', month: 'long', year: 'numeric' }))),
    });
    return face;
  }
  const body = h('div', { class: 'nb-body md' });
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
  } else {
    body.append(h('div', { class: 'nb-skip' }, t('emptyNotebook')));
  }
  return page;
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
  else el.textContent = t('pageOf', { n: vis.length > 1 ? `${vis[0]}–${vis[1]}` : String(vis[0]), total: last });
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

async function nbTurn(dir) {
  const v = NB.view;
  if (!v || NB.anim) return;
  const step = v.spread ? (dir > 0 ? (v.index === 0 ? 1 : 2) : (v.index <= 1 ? v.index : 2)) : 1;
  const target = nbNorm(v.index + dir * step);
  if (target === v.index) return;
  await nbGo(target, true);
}

async function nbGo(target, animate) {
  const v = NB.view;
  if (!v || NB.anim) return;
  target = nbNorm(target);
  if (target === v.index) return;
  const dir = target > v.index ? 1 : -1;
  const old = nbVisible(v.index).map((x) => (x !== null && x < v.pages.length ? x : null));
  const neu = nbVisible(target).map((x) => (x !== null && x < v.pages.length ? x : null));
  v.index = target;
  S.nbPos[S.currentId] = target;
  const book = $('#nbBook');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!animate || !book || reduce) { nbShow(); return; }
  NB.anim = true;
  try {
    let leaf; let frames;
    const face = (i, side) => { const f = h('div', { class: 'nb-face ' + side }); f.append(i === null ? h('div', { class: 'nb-page nb-empty' }) : nbPageEl(v, i, side === 'back' ? (dir > 0 ? 'left' : 'right') : '')); return f; };
    if (v.spread) {
      if (dir > 0) {
        nbDraw([old[0], neu[1]]);
        leaf = h('div', { class: 'nb-leaf', style: `left:${v.pw}px;width:${v.pw}px;height:${v.ph}px;transform-origin:left center` }, face(old[1], 'front'), face(neu[0], 'back'));
        frames = [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(-180deg)' }];
      } else {
        nbDraw([neu[0], old[1]]);
        leaf = h('div', { class: 'nb-leaf', style: `left:0;width:${v.pw}px;height:${v.ph}px;transform-origin:right center` }, face(old[0], 'front'), face(neu[1], 'back'));
        frames = [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }];
      }
    } else if (dir > 0) {
      nbDraw([neu[0]]);
      leaf = h('div', { class: 'nb-leaf', style: `left:0;width:${v.pw}px;height:${v.ph}px;transform-origin:left center` }, face(old[0], 'front'));
      frames = [{ transform: 'rotateY(0deg)', opacity: 1 }, { transform: 'rotateY(-100deg)', opacity: 0 }];
    } else {
      nbDraw([old[0]]);
      leaf = h('div', { class: 'nb-leaf', style: `left:0;width:${v.pw}px;height:${v.ph}px;transform-origin:left center` }, face(neu[0], 'front'));
      frames = [{ transform: 'rotateY(-100deg)', opacity: 0 }, { transform: 'rotateY(0deg)', opacity: 1 }];
    }
    book.append(leaf);
    await leaf.animate(frames, { duration: 620, easing: 'cubic-bezier(.45,.05,.3,1)' }).finished.catch(() => {});
  } finally {
    NB.anim = false;
    nbShow();
  }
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
    const keep = NB.view && NB.view.docId === S.currentId ? NB.view.index : (S.nbPos[S.currentId] || 0);
    NB.view = { docId: S.currentId, pages: built.pages, firstContent: built.firstContent, pw, ph, spread, mode, index: 0 };
    NB.view.index = nbNorm(keep);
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

/** The notebook view (toolbar + book). extra: more toolbar buttons. */
function renderNotebookView(extra) {
  const wrap = h('div', { class: 'nb-wrap', id: 'nbHost' });
  const mode = nbMode();
  const book = h('div', { class: 'nb-book', id: 'nbBook' });
  let x0 = null; let y0 = null;
  book.addEventListener('pointerdown', (e) => { if (e.button === 0) { x0 = e.clientX; y0 = e.clientY; } });
  book.addEventListener('pointerup', (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0; const dy = e.clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) nbTurn(dx < 0 ? 1 : -1);
  });
  book.addEventListener('pointercancel', () => { x0 = null; });
  wrap.append(
    h('div', { class: 'toolbar nb-toolbar' },
      h('button', { class: 'btn nb-turn', id: 'nbPrev', title: t('prevPage'), onclick: () => nbTurn(-1) }, '‹'),
      h('div', { class: 'nb-ind', id: 'nbInd' }, ''),
      h('button', { class: 'btn nb-turn', id: 'nbNext', title: t('nextPage'), onclick: () => nbTurn(1) }, '›'),
      h('div', { class: 'sep' }),
      h('button', { class: 'btn small', onclick: () => { localStorage.setItem('nbHand', mode === 'hand' ? '0' : '1'); render(); } }, mode === 'hand' ? t('plainText') : t('handwriting')),
      ...(extra || [])),
    book,
    h('div', { class: 'nb-hint' }, t('swipeHint')));
  setTimeout(nbLayout, 0);
  return wrap;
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
  return false;
}
