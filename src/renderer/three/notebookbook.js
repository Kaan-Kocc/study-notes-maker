/* global nbBuild, nbPageEl, nbMode, S */
// The AI's notebook as a book for the reader: the pages the flat notebook shows, as pictures.
// Page 1 is the first page after the cover; the covers themselves come from raster.js.
import { prepare, measured, hurry } from './raster.js';

const READY = 6; // pages kept ready to be drawn again at another size
const PICTURE = '.nb-page{border-radius:0!important}.nb-body{overflow:hidden!important}';
const EMPTY = { sections: [] }; // a notebook whose first notes are still to come

const pause = () => new Promise((resolve) => { setTimeout(resolve); });
// How words are compared: the reader's own way when it is there, otherwise without case and accents.
let folding = null;
function loadFold() {
  folding ||= import('../read/pagetext.js').then((m) => m.fold).catch(() => null)
    .then((fold) => fold || ((s) => Array.from(s, (c) => c.normalize('NFD')[0].toLowerCase().replace('ı', 'i')[0].padEnd(c.length)).join('')));
  return folding;
}

/**
 * meta, notes: as in S.doc. mode: 'hand' or 'plain'. ph: height of the paper in CSS pixels, which decides
 * how much fits on a page (the flat notebook uses 500 to 900).
 */
export async function openNotebook({ meta, notes, mode = nbMode(), ph = 720 }) {
  const pw = Math.round(ph * 0.72);
  let view = null;
  let looks = []; // each page as text, to see which pages changed
  let ready = new Map(); // page|side|look -> prepared picture

  function build() {
    const { pages } = nbBuild(meta, notes || EMPTY, pw, ph, mode);
    pages.pop(); // the back cover
    view = { pages, pw, ph, mode };
    ready = new Map();
    looks = pages.map((p, i) => (i ? pageEl(i, false).outerHTML : ''));
  }

  // The page as the flat notebook makes it. With one page at a time every page is a right-hand page.
  function pageEl(n, single) {
    const shown = S.doc;
    S.doc = { ...shown, meta, notes: notes || EMPTY }; // nbPageEl looks there, and another document may be open
    try { return nbPageEl(view, n, sideOf(n, single)); } finally { S.doc = shown; }
  }
  const sideOf = (n, single) => (single || n % 2 ? 'right' : 'left');

  // A page in the room, with everything on it that has to be seen: paper in a book cannot scroll.
  // What is taller than the paper is written smaller, on narrower lines; wide formulas and tables get smaller too.
  function fit(page) {
    const body = page.querySelector('.nb-body');
    for (const el of body.querySelectorAll('pre')) { // a long line of code would become a hairline, so it goes on below
      el.style.whiteSpace = 'pre-wrap';
      el.style.overflowWrap = 'anywhere';
    }
    for (const el of body.querySelectorAll('.katex-display, pre, table')) {
      const wide = Math.max(el.scrollWidth, el.offsetWidth);
      const free = Math.min(el.clientWidth || wide, el.parentElement.clientWidth);
      if (wide > free + 1) el.style.zoom = (free / wide) * 0.99;
    }
    const size = parseFloat(getComputedStyle(body).getPropertyValue('--notes-size')) || 16;
    const over = () => body.scrollHeight / body.clientHeight;
    let k = 1;
    for (let i = 0; i < 12 && over() > 1 + 2 / body.clientHeight; i++) {
      k *= Math.min(0.97, Math.sqrt(1 / over()) * 1.02);
      page.style.setProperty('--notes-size', `${size * k}px`);
    }
  }

  const onPaper = (n, single) => ({ el: pageEl(n, single), w: pw, h: ph, cls: 'nb-slot ' + sideOf(n, single), css: PICTURE, fit });
  function atPage(n, single, look) {
    const page = onPaper(n, single);
    return measured([page], () => { fit(page.el); return look(page.el); });
  }

  function textOf(n) {
    const page = pageEl(n, false);
    for (const el of page.querySelectorAll('p, li, tr, td, th, h1, h2, h3, h4, blockquote, pre, br, div, .dots, .katex-display')) el.append(' ');
    return page.querySelector('.nb-body').textContent.replace(/[\u200b\u2060-\u2064]/g, '').replace(/\s+/g, ' ').trim();
  }

  // Headings of the notes with their pages: h2, and under each its h3
  function contents() {
    const list = [];
    view.pages.forEach((p, page) => {
      for (const el of p.nodes || []) {
        const entry = { title: el.textContent.trim().replace(/^(\d+(?:\.\d+)*\.?)(?=[^\s\d.])/, '$1 '), page, items: [] };
        if (el.tagName === 'H2') list.push(entry);
        if (el.tagName === 'H3') (list.length ? list.at(-1).items : list).push(entry);
      }
    });
    return list;
  }

  build();
  const source = {
    id: meta.id,
    title: meta.name,
    numPages: view.pages.length - 1,
    size: { w: pw * 0.75, h: ph * 0.75 }, // points
    get pages() { return view.pages; }, // as nbBuild makes them; page 0 is the cover

    /** single: the page stands alone, so its holes are on the left like on a right-hand page. */
    async draw(n, { height, priority = 1, signal = null, single = false }) {
      if (signal) signal.throwIfAborted();
      if (n < 1 || !view.pages[n]) throw new RangeError('No page ' + n);
      const root = document.documentElement;
      const key = [n, sideOf(n, single), root.dataset.theme, root.lang, window.devicePixelRatio].join('|');
      const kept = ready;
      let page = kept.get(key);
      if (page) {
        hurry(page.job, priority); // asked for as a next page, wanted at once now
      } else {
        const [job, thing] = [{ priority }, onPaper(n, single)];
        page = { job, thing, made: prepare([thing], job) };
      }
      kept.delete(key); // back in at the end: the page not used for longest goes first
      kept.set(key, page);
      if (kept.size > READY) kept.delete(kept.keys().next().value);
      let made;
      try { made = await page.made; } catch (e) { kept.delete(key); throw e; }
      const canvas = await made.draw(page.thing, Math.min(height, 4096) / ph, { priority, signal });
      return { canvas, width: canvas.width, height: canvas.height };
    },

    async text() { return null; },

    async outline() { return contents(); },

    async search(query, { signal = null, limit = 500 } = {}) {
      const fold = await loadFold();
      const find = fold(query.trim());
      const hits = [];
      for (let n = 1; find && n < view.pages.length && hits.length < limit; n++) {
        if (view.pages[n].kind !== 'content') continue; // the contents page only repeats the headings
        const str = textOf(n);
        const plain = fold(str);
        for (let at = plain.indexOf(find), index = 0; at >= 0 && hits.length < limit; at = plain.indexOf(find, at + find.length), index++) {
          const end = at + find.length;
          hits.push({ page: n, index, before: str.slice(Math.max(0, at - 40), at), match: str.slice(at, end), after: str.slice(end, end + 60) });
        }
        await pause();
        if (signal) signal.throwIfAborted();
      }
      return hits;
    },

    /**
     * Places on a page that do something, in paper units: [{ rect, el, action }].
     * action: { kind: 'page', page } | { kind: 'pdf', from, to } | { kind: 'link', href } | { kind: 'button' }
     */
    hotspots(n, { single = false } = {}) {
      if (!view.pages[n]) return [];
      return atPage(n, single, (page) => {
        const paper = page.getBoundingClientRect();
        const out = [];
        const add = (el, rects, action) => {
          for (const r of rects) {
            if (r.width < 1 || r.height < 1) continue;
            const [x, y] = [(r.left - paper.left) / paper.width, (r.top - paper.top) / paper.height];
            out.push({ rect: [x, y, r.width / paper.width, r.height / paper.height], el, action });
          }
        };
        page.querySelectorAll('.nb-toc a').forEach((a, i) => add(a, [a.getBoundingClientRect()], { kind: 'page', page: view.pages[n].entries[i].index }));
        for (const tag of page.querySelectorAll('.nb-tag, .nb-skip')) {
          const range = /(\d+)\s*–\s*(\d+)/.exec(tag.textContent.split('·')[0]);
          if (!range) continue;
          const words = document.createRange();
          words.selectNodeContents(tag);
          add(tag, words.getClientRects(), { kind: 'pdf', from: +range[1], to: +range[2] });
        }
        for (const a of page.querySelectorAll('.nb-body a[href]')) add(a, a.getClientRects(), { kind: 'link', href: a.href });
        for (const b of page.querySelectorAll('button')) add(b, [b.getBoundingClientRect()], { kind: 'button' });
        return out;
      });
    },

    /**
     * New notes, another way of writing, or another size of the letters or language of the app.
     * Returns the pages that look different now, so that only those are drawn again.
     */
    update(newNotes = notes, { mode: newMode = mode } = {}) {
      const before = looks;
      const same = newMode === mode;
      notes = newNotes; mode = newMode;
      build();
      source.numPages = view.pages.length - 1;
      const changed = looks.map((x, n) => n).filter((n) => n && (!same || looks[n] !== before[n]));
      return { numPages: source.numPages, changed };
    },

    destroy() { ready = new Map(); },
  };
  return source;
}
