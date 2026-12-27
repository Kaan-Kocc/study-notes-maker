/* global h, t, S, plainText, coverStyle, bookSize, hashStr */
// The library as a 3D bookcase. The scene of shelf.js stands exactly where the flat bookcase stands, and a real
// button lies over every book, so mouse, keyboard and screen readers work as on any other page.
//
//   const library = await mountShelf({
//     stage, raster,             // the stage of stage.js, the module raster.js
//     host,                      // element of the flat bookcase: gets the height of the case and the buttons. A flat bookcase
//                                // that is still in it stays until all visible covers are ready, then it fades out
//     scroller, layer,           // #main and an empty element for the canvas, behind the text (z-index is up to the page).
//                                // As a child of the scroller it gets its place and size here, and the canvas rides along
//                                // with the page while the browser scrolls; anywhere else the canvas just fills it
//     books: [{ id, doc, face }], add,          // in shelf order; doc as in library:shelf; add: with a place for a new notebook
//     label(id) -> string, card(id) -> element, onOpen(id), onAdd(), night: 0..1, reducedMotion,
//   });
//   library.update({ books, add })                  search, new name, new status, removed, new book: only what is new is drawn
//   library.takeOut(id, { at }) -> Promise          the book comes to the reader; answers with the last picture (null: 3D is gone).
//                                                   picture.at = its place in the window; at: where the cover is to end up there
//   library.putBack(id), library.drop(id)           call them right after mountShelf() and update(): before that frame is drawn
//   library.setNight(0..1), library.destroy(), library.waiting (pictures still to come)
import { createShelf } from './shelf.js';

const SPARE = 80; // px of canvas above and below the window: the browser scrolls a moment before we can draw
const CASE_TOP = 20; // px from the top of the scene of shelf.js down to the top of the host: cornice and air
const CASE_MORE = 70; // px the scene is higher than the flat bookcase: cornice, foot and room for its shadow
const REST = 140; // ms without scrolling: now it stands still
const LEAN = (9 * Math.PI) / 180; // the last book of a shelf leans on its neighbour
const BIG = 1200; // px: height of the cover in the reader's hand
const MEMORY = 72e6; // bytes of pictures that are remembered: about 250 books
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

const STYLE = `
.shelf3d-canvas { position: absolute; top: 0; pointer-events: none; }
.shelf3d-canvas canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.shelf3d, .shelf3d-flat { position: absolute; inset: 0; }
.shelf3d-flat { pointer-events: none; }
.shelf3d > button { position: absolute; margin: 0; padding: 0; border: 0; background: none; cursor: pointer; border-radius: 5px; scroll-margin: 110px 0 60px; }
.shelf3d > button:focus-visible { outline: 3px solid var(--accent); outline-offset: 4px; box-shadow: 0 0 0 4px var(--panel); }
.shelf3d > .shelf3d-card { position: absolute; bottom: auto; transform: none; opacity: 1; transition: none; }
.shelf3d > .shelf3d-card::after { left: var(--tip); }
.shelf3d > .shelf3d-card.under::after { bottom: auto; top: -7px; transform: translateX(-50%) rotate(225deg); }`;

/* ---------- pictures that were drawn once ---------- */
const drawn = new Map(); // what a picture shows -> canvas; the one used last is at the end
let bytes = 0;
function recall(key, height = 0) {
  const canvas = drawn.get(key);
  if (!canvas || canvas.height < height * 0.8) return null;
  drawn.delete(key);
  drawn.set(key, canvas);
  return canvas;
}
function remember(key, canvas) {
  const size = (c) => (c ? c.width * c.height * 4 : 0);
  bytes += size(canvas) - size(drawn.get(key));
  drawn.delete(key);
  drawn.set(key, canvas);
  for (const [old, c] of drawn) {
    if (bytes <= MEMORY || old === key) break;
    drawn.delete(old);
    bytes -= size(c);
  }
  return canvas;
}

export async function mountShelf(options) {
  const { stage, raster, host, scroller, layer, label, card, onOpen, onAdd, reducedMotion = false } = options;
  if (!document.adoptedStyleSheets.some((s) => s.shelf3d)) {
    const sheet = Object.assign(new CSSStyleSheet(), { shelf3d: true });
    sheet.replaceSync(STYLE);
    document.adoptedStyleSheets.push(sheet);
  }
  // the scene stays with the stage: coming back to the library needs no new pictures
  const kept = stage.keep('shelf', () => {
    const shelf = createShelf({ renderer: stage.renderer, invalidate: stage.invalidate, quality: stage.quality, reducedMotion });
    return { shelf, places: new Map(), note: '', out: null, dispose: () => shelf.dispose() };
  });
  const { shelf, places } = kept; // places: part + id -> { height, shows }: the pictures on the books now
  const stop = new AbortController();
  const holder = h('div', { class: 'shelf3d-canvas' });
  const room = h('div', { class: 'shelf3d' });
  const rides = layer.parentNode === scroller;
  const before = { host: host.style.height, layer: layer.style.cssText };
  const view = { w: 1, h: 1, left: 0, top: 0, hostTop: 0, lead: 0, spare: 0, ratio: 1 };
  let wish = { books: options.books || [], add: !!options.add };
  let books = new Map(); // id -> { id, doc, face, button }
  let width = 0;
  let gone = false;
  let shown = false;
  let planned = 0;
  let held = false; // update() waits: a new book is getting its cover
  let scrolling = 0; // timer
  let flights = 0;
  let busy = false;
  let near = null; // the book under the mouse or with the focus
  let cardEl = null;
  let night = Number(options.night) || 0;
  let dusk = night; // what it is on the way to `night`
  let taking = null;
  const alive = () => !gone && !stage.closed;

  /* ---------- the case and its place on the page ---------- */
  function build() {
    width = host.clientWidth;
    const list = wish.books.map(({ id, doc, face }) => {
      const style = coverStyle(id);
      const { w, h: high } = bookSize(doc);
      const color = style.kind === 'riso' ? '#f5efe2' : style.c;
      return { id, face: !!face, kind: style.kind, color, seed: hashStr(id), pages: doc.numPages, w, h: high };
    });
    shelf.build({ books: list, add: wish.add, width });
    for (const { id, part, height } of shelf.missing()) places.set(part + id, { height, shows: '' });
    const old = books;
    books = new Map(wish.books.map((b) => [b.id, { ...b, face: !!b.face, button: old.get(b.id)?.button }]));
    if (wish.add) books.set('add', { id: 'add', button: old.get('add')?.button });
    makeButtons();
    for (const [id, book] of old) if (!books.has(id)) book.button.remove();
    holder.hidden = !books.size; // nothing found: the page says so
    if (shown) host.style.height = caseHeight();
  }
  const caseHeight = () => (books.size ? shelf.height - CASE_MORE + 'px' : '0');
  function makeButtons() {
    let at = room.firstChild;
    for (const book of books.values()) {
      const name = book.id === 'add' ? plainText(t('addPdf')) : label(book.id);
      const cls = book.id === 'add' ? 'book-card add-card' : 'book-card';
      book.button ||= h('button', { type: 'button', class: cls, 'data-id': book.id });
      book.button.setAttribute('aria-label', name);
      if (book.button === at) at = at.nextSibling;
      else if (book.button.isConnected && room.moveBefore) room.moveBefore(book.button, at); // keeps the focus
      else room.insertBefore(book.button, at);
    }
  }
  function measure() {
    const [outer, box] = [scroller, layer].map((el) => el.getBoundingClientRect());
    const at = host.getBoundingClientRect();
    Object.assign(view, { left: outer.left + scroller.clientLeft, top: outer.top + scroller.clientTop, w: scroller.clientWidth, h: scroller.clientHeight });
    view.hostTop = at.top - view.top + scroller.scrollTop;
    view.lead = rides ? 0 : box.top - view.top;
    view.spare = rides ? SPARE : 0;
    const [left, w, high] = rides ? [view.left, view.w, view.h + 2 * SPARE] : [box.left, box.width, box.height];
    // the middle of the canvas is the middle of the case
    const middle = at.left + at.width / 2 - left;
    const half = Math.round(Math.max(middle, w - middle));
    view.x = Math.round(middle - half);
    view.dx = left + view.x - at.left; // from the canvas to the host
    view.wide = 2 * half;
    Object.assign(holder.style, { left: view.x + 'px', width: view.wide + 'px', height: high + 'px' });
    if (rides) {
      // as high as the page, so that the spare part of the canvas does not make the page longer
      const page = pageOf();
      const all = Math.max(view.h, page.offsetTop + page.offsetHeight);
      Object.assign(layer.style, { position: 'absolute', left: 0, top: 0, right: 'auto', bottom: 'auto', margin: 0, overflow: 'clip', pointerEvents: 'none' });
      Object.assign(layer.style, { width: view.w + 'px', height: all + 'px' });
    }
    shelf.resize(view.wide, high, view.ratio);
    follow();
  }
  const pageOf = () => { let el = host; while (el.parentNode !== scroller) el = el.parentNode; return el; };
  /** The camera goes where the page is scrolled to. */
  function follow() {
    const top = scroller.scrollTop + view.lead - view.spare;
    if (rides) holder.style.transform = `translateY(${top}px)`;
    view.dy = top - view.hostTop;
    shelf.setScroll(view.dy + CASE_TOP);
  }
  /** The buttons go exactly over the books. Their places move a little with the page, because of the perspective. */
  function lay() {
    for (const { id, button, face } of books.values()) {
      const r = shelf.rectOf(id);
      if (!r) continue;
      let [w, high] = [r.width, r.height];
      const leans = id !== 'add' && !face && r.width > r.height * 0.36;
      if (leans) { // the box around a leaning book -> the book itself
        const [c, s] = [Math.cos(LEAN), Math.sin(LEAN)];
        [w, high] = [(w * c - high * s) / (c * c - s * s), (high * c - w * s) / (c * c - s * s)];
      }
      const left = r.left + view.dx + (r.width - w) / 2, top = r.top + view.dy + (r.height - high) / 2;
      const px = (n) => n.toFixed(1) + 'px';
      button.style.cssText = `left:${px(left)};top:${px(top)};width:${px(w)};height:${px(high)};${leans ? 'transform:rotate(-9deg)' : ''}`;
    }
  }
  /** Something about the list or the window has changed. */
  function plan() { planned ||= requestAnimationFrame(renew); }
  function renew(always = false) {
    cancelAnimationFrame(planned);
    planned = 0;
    if (!alive() || held || !host.isConnected || !host.clientWidth) return;
    if (always === true || wish.changed || host.clientWidth !== width) { wish.changed = false; build(); }
    measure();
    lay();
    fill();
    if (cardEl) reach(near, true);
  }

  /* ---------- pictures ---------- */
  const lang = () => S.lang + (document.documentElement.dataset.theme || '');
  function keyOf({ id, doc }, part) {
    const status = part !== 'spine' ? '' : doc.busy === 'notes' ? 'run' : doc.notes && doc.notes.status === 'done' ? 'ok' : '';
    return [part, id, part === 'back' ? '' : doc.name, doc.numPages, status, lang()].join('\n');
  }
  function draw({ doc }, part, height, when) {
    const how = { height, signal: stop.signal, ...when };
    if (part === 'spine') return raster.spinePicture(doc, how);
    if (part === 'back') return raster.backPicture(doc, how);
    return raster.frontPicture(doc, { mini: true, ...how });
  }
  /** What is missing or out of date: first what can be seen, then the nearest shelves; sides that hardly show come last. */
  function todo() {
    const list = [];
    for (const book of books.values()) {
      if (book.id === 'add') continue;
      const r = shelf.rectOf(book.id);
      const far = Math.max(0, view.spare - r.top - r.height, r.top - view.spare - view.h); // px outside the window
      for (const part of ['spine', 'front', 'back']) {
        const place = places.get(part + book.id);
        const key = keyOf(book, part);
        if (!place || place.shows === key) continue;
        const faces = part === (book.face ? 'front' : 'spine');
        list.push({ book, part, place, key, visible: !far && faces, rank: far + (faces ? 0 : 1e6) });
      }
    }
    return list.sort((a, b) => a.rank - b.rank);
  }
  const asked = new Map(); // key -> { visible, quit }
  let later = 0;
  let allSeen;
  const firstPictures = new Promise((done) => { allSeen = done; });
  function fill() {
    clearTimeout(later);
    later = 0;
    if (!alive()) return;
    if (wish.add) note();
    const list = todo();
    const ready = list.filter((p) => recall(p.key, p.place.height));
    const open = list.filter((p) => !ready.includes(p));
    // every new picture means a new frame: those out of sight go up together
    let put = ready.filter((p) => p.visible);
    if (!put.length && !busy && (ready.length >= 40 || !open.length)) put = ready.slice(0, 24);
    for (const p of put) {
      shelf.setPictures(p.book.id, { [p.part]: recall(p.key) });
      p.place.shows = p.key;
    }
    if (put.length < ready.length && (!open.length || ready.length >= 40)) soon();
    const seen = open.filter((p) => p.visible);
    if (!seen.length && !asked.has('note')) allSeen();
    for (const p of seen.length ? seen : open.slice(0, Math.max(0, 8 - asked.size))) ask(p);
  }
  function ask({ book, part, place, key, visible }) {
    const before = asked.get(key);
    if (before && (before.visible || !visible)) return;
    if (before) before.quit.abort(); // it was asked for as something for later, but now it is in sight
    const job = { visible, quit: new AbortController() };
    asked.set(key, job);
    draw(book, part, place.height, { priority: visible ? 0 : 2, signal: AbortSignal.any([stop.signal, job.quit.signal]) })
      .then((canvas) => remember(key, canvas), (e) => { if (e.name !== 'AbortError') place.shows = key; }) // it stays plain
      .finally(() => { if (asked.get(key) === job) asked.delete(key); soon(); });
  }
  function soon() { if (!later && alive()) later = setTimeout(fill, busy ? 120 : 30); }
  /** The yellow note on the place for a new notebook. */
  function note() {
    const key = 'note\n' + lang();
    if (kept.note === key || asked.has('note')) return;
    const ready = recall(key);
    if (ready) { shelf.setPictures('add', { front: ready }); kept.note = key; return; }
    asked.set('note', {});
    const css = '.add-sticky{box-sizing:border-box;width:112px!important;min-height:112px;transform:none!important;box-shadow:none!important;'
      + 'display:grid!important;align-content:center;font-size:23px!important;padding:14px 5px 18px!important}';
    const el = h('span', { class: 'add-sticky' }, h('span', null, t('newNotebook')));
    raster.elementPicture(el, { w: 112, h: 120, scale: 3, css: css + '.add-sticky{height:120px}', priority: 0, signal: stop.signal })
      .then((canvas) => remember(key, canvas), () => { kept.note = key; })
      .finally(() => { asked.delete('note'); soon(); });
  }
  /** The whole cover, large, for the way to the reader. A book that shows its cover keeps the large letters it has there. */
  function bigFront(book) {
    const key = keyOf(book, 'big') + book.face;
    const ready = recall(key);
    if (ready) return Promise.resolve(ready);
    if (!book.big) {
      book.big = raster.frontPicture(book.doc, { height: BIG, mini: book.face, priority: 0, signal: stop.signal })
        .then((canvas) => remember(key, canvas), () => null)
        .finally(() => { book.big = null; });
    }
    return book.big;
  }

  /* ---------- mouse, keyboard, the small card ---------- */
  let resting = 0;
  function reach(id, again = false) {
    if (id === near && !again) return;
    near = id;
    clearTimeout(resting);
    if (cardEl) { cardEl.remove(); cardEl = null; }
    if (!alive()) return;
    const calm = !scrolling && !flights;
    const book = calm && books.get(id);
    shelf.setHover(book ? id : null);
    if (!book || id === 'add') return;
    showCard(book, again);
    resting = setTimeout(() => { if (near === id && alive()) bigFront(book); }, 60); // very likely the next one to be opened
  }
  function showCard(book, again) {
    cardEl = card(book.id);
    if (!cardEl) return;
    cardEl.classList.add('shelf3d-card');
    cardEl.setAttribute('aria-hidden', 'true'); // the button says it all
    room.append(cardEl);
    const at = book.button.getBoundingClientRect();
    const home = room.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: high } = cardEl;
    const [low, high2] = [view.left + 8, view.left + view.w - 8 - w];
    const middle = at.left + at.width / 2;
    const left = Math.max(low, Math.min(high2, middle - w / 2));
    // above the book; if the window ends there, below it; if there is no room either, at the edge
    let top = at.top - 26 - high;
    if (top < view.top + 8) {
      const under = at.bottom + 14;
      const fits = under + high < view.top + view.h - 8;
      cardEl.classList.toggle('under', fits);
      top = fits ? under : view.top + 8;
    }
    const tip = Math.max(16, Math.min(w - 16, middle - left));
    cardEl.style.cssText = `left:${left - home.left}px;top:${top - home.top}px;--tip:${tip}px`;
    if (!again) cardEl.animate([{ opacity: 0, translate: reducedMotion ? '0' : '0 8px' }, { opacity: 1, translate: '0' }], { duration: 180, easing: 'ease-out' });
  }
  /** After a movement: what is under the mouse now, or has the focus? */
  function look() {
    const there = room.querySelector('button:hover') || room.querySelector('button:focus-visible');
    near = null;
    reach(there ? there.dataset.id : null);
  }
  const idAt = (e) => { const b = e.target.closest && e.target.closest('.shelf3d > button'); return b ? b.dataset.id : null; };
  room.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') reach(idAt(e)); });
  room.addEventListener('pointerleave', () => reach(null));
  room.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) reach(idAt(e)); });
  room.addEventListener('focusout', () => { if (alive()) look(); });
  room.addEventListener('click', (e) => {
    const id = idAt(e);
    if (!id || gone || taking) return;
    const go = () => { if (!gone) { if (id === 'add') onAdd(); else onOpen(id); } };
    if (!flights) { go(); return; }
    shelf.step(10); // a book that comes back or in lands now, nobody has to wait for it
    setTimeout(go);
  });
  function onScroll() {
    if (!alive()) return;
    clearTimeout(scrolling);
    const first = !scrolling;
    scrolling = setTimeout(() => {
      scrolling = 0;
      if (!alive()) return;
      lay();
      look();
      stage.invalidate();
    }, REST);
    if (first) { reach(null); stage.invalidate(); }
    follow();
    soon();
  }

  /* ---------- the scene on the stage ---------- */
  const scene = {
    resize(w, high, ratio) { view.ratio = ratio; shelf.resize(w, high, ratio); },
    step(dt) {
      let moving = shelf.step(dt);
      if (dusk !== night) {
        const by = reducedMotion ? 1 : dt / 0.25;
        dusk = dusk < night ? Math.min(night, dusk + by) : Math.max(night, dusk - by);
        shelf.setNight(dusk);
        moving = true;
      }
      moving = moving || !!scrolling;
      if (moving !== busy) {
        busy = moving;
        raster.holdPictures(busy); // drawing pictures must not make a movement stutter
        if (!busy) soon();
      }
      return moving;
    },
    draw: shelf.draw,
    refine: shelf.refine,
    sleep: shelf.sleep,
  };
  /** The picture on the canvas now, cut to the window. */
  function picture() {
    if (!alive() || stage.scene !== scene) return null;
    const all = stage.snapshot();
    const k = all.width / view.wide;
    const [x, y, w, high] = rides ? [-view.x, view.spare, view.w, view.h] : [0, 0, view.wide, holder.clientHeight];
    const cut = h('canvas', { width: Math.round(w * k), height: Math.round(high * k) });
    cut.getContext('2d').drawImage(all, Math.round(-x * k), Math.round(-y * k));
    cut.at = { left: view.left + view.x + x, top: view.top + view.lead, width: w, height: high };
    return cut;
  }
  /** While a book is in the air it passes in front of the heading. */
  function lift(on) {
    flights += on ? 1 : -1;
    layer.style.zIndex = flights ? '5' : (/z-index:\s*(-?\d+)/.exec(before.layer) || ['', ''])[1];
    if (on) reach(null); else if (alive()) look();
  }
  /** Where the cover ends up, in px on the canvas. at: a place in the window. */
  function handPlace(at) {
    if (at) return { left: at.left - view.left - view.x, top: at.top - view.top - view.lead + view.spare, width: at.width, height: at.height };
    const high = Math.min(view.h * 0.82, (view.w * 0.8) / 0.75);
    return { left: (view.wide - high * 0.75) / 2, top: view.spare - view.lead + (view.h - high) / 2, width: high * 0.75, height: high };
  }
  /** Scrolls to a book that is outside the window. */
  function reveal(id) {
    const r = shelf.rectOf(id);
    if (!r) return;
    const top = r.top - view.spare + view.lead;
    if (top < 8 || top + r.height > view.h - 8) scroller.scrollTop += top + r.height / 2 - view.h / 2;
    follow();
    lay();
  }

  async function takeOut(id, { at = null } = {}) {
    if (planned) renew();
    const book = books.get(id);
    if (!alive() || !book || id === 'add') return null;
    if (reducedMotion) return picture();
    lift(true);
    kept.out = id;
    const big = bigFront(book);
    const front = await Promise.race([big, wait(350)]); // usually it was drawn while the mouse was over the book
    if (!alive()) return null;
    const there = shelf.takeOut(id, { front: front || null, at: handPlace(at) });
    if (!front) big.then((late) => { if (late && alive() && kept.out === id) shelf.setPictures(id, { front: late }); });
    await there;
    return picture();
  }
  async function putBack(id) {
    if (planned) renew();
    const book = books.get(id);
    if (!alive() || !book || id === 'add') return;
    reveal(id);
    if (!reducedMotion) {
      if (kept.out !== id || !flights) lift(true);
      kept.out = id;
      shelf.takeOut(id, { front: recall(keyOf(book, 'big') + book.face), at: handPlace() });
      shelf.step(10); // it is in the reader's hand at once
      const back = shelf.putBack(id);
      bigFront(book).then((late) => { if (late && alive() && kept.out === id && flights) shelf.setPictures(id, { front: late }); });
      await back;
      kept.out = null;
      if (gone) return;
      lift(false);
    }
    const { activeElement } = document;
    if (alive() && (!activeElement || activeElement === document.body)) book.button.focus({ preventScroll: true });
  }
  async function drop(id) {
    const book = wish.books.find((b) => b.id === id);
    if (!alive() || !book) return;
    if (!reducedMotion) {
      // first its cover, then it comes in
      held = true;
      const part = book.face ? 'front' : 'spine';
      const key = keyOf(book, part);
      const height = Math.ceil(book.face ? 480 : bookSize(book.doc).h * 2.2);
      const cover = recall(key, height) || draw(book, part, height, { priority: 0 }).then((c) => remember(key, c), () => null);
      await Promise.race([cover, wait(500)]);
      held = false;
      if (!alive()) return;
    }
    renew(true);
    if (!books.has(id) || !host.isConnected) return;
    reveal(id);
    fill();
    if (reducedMotion) return;
    lift(true);
    await shelf.drop(id);
    if (!gone) lift(false);
  }

  function destroy() {
    if (gone) return;
    gone = true;
    stop.abort();
    clearTimeout(later);
    clearTimeout(scrolling);
    clearTimeout(resting);
    cancelAnimationFrame(planned);
    watch.disconnect();
    scroller.removeEventListener('scroll', onScroll);
    raster.holdPictures(false);
    if (!stage.closed) {
      shelf.setHover(null);
      shelf.step(10); // whatever is in the air lands now, and whoever waits for it goes on
    }
    stage.hide(scene);
    room.remove();
    holder.remove();
    host.style.height = before.host;
    layer.style.cssText = before.layer;
  }

  const watch = new ResizeObserver(plan);
  const library = {
    update(next) {
      wish = { books: next.books || [], add: !!next.add, changed: true };
      plan();
    },
    takeOut: (id, how) => (taking ||= takeOut(id, how).finally(() => { taking = null; })),
    putBack,
    drop,
    setNight(v) {
      night = Number(v) || 0;
      if (!alive()) return;
      soon(); // the covers of the other theme
      stage.invalidate();
    },
    destroy,
    get waiting() { return alive() ? todo().length + asked.size : 0; },
  };

  /* ---------- opening ---------- */
  if (!host.clientWidth) await new Promise((done) => { requestAnimationFrame(done); }); // the page is just being put together
  if (!alive() || !host.isConnected) { destroy(); return library; }
  const flat = [...host.childNodes];
  shelf.setNight(night);
  layer.append(holder);
  build();
  if (kept.out) shelf.putBack(kept.out, { animate: false });
  kept.out = null;
  measure();
  fill();
  if (flat.length) await Promise.race([firstPictures, wait(2500)]); // no plain books: the flat library is still there to look at
  if (!alive() || !host.isConnected) { destroy(); return library; }
  shown = true;
  if (flat.length) {
    const old = h('div', { class: 'shelf3d-flat', inert: true }, flat);
    for (const el of old.querySelectorAll('.book-card')) el.classList.remove('book-card'); // only the new buttons are books now
    host.append(old);
    old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' }).finished.finally(() => old.remove());
  }
  host.append(room);
  host.style.height = caseHeight();
  measure();
  lay();
  stage.show(scene, holder);
  scroller.addEventListener('scroll', onScroll, { passive: true });
  for (const el of new Set([scroller, host, pageOf()])) watch.observe(el);
  return library;
}
