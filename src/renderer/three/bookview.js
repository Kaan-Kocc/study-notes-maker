// The 3D view of the reader: a real book on the desk. It behaves like flatview.js, so the reader needs to know nothing.
//
//   const view = await createBookView({ ...options of a view, stage, look, cover, opening, from });
//
// `goal` says how many leaves have to lie on the left. Whoever turns or jumps only moves the goal, and the reader is told
// at once; chase() then sends leaves into the air until the book has arrived, so no key press is ever lost.
// At rest a leaves lie on the left, and from leaf b on they lie on the right. Those between are in the air, in book order.
// With two pages leaf k carries the pages 2k+1 and 2k+2. With one page at a time it carries page k+1 on its front only.
import * as THREE from './engine.js';
import { createDesk } from './desk.js';
import { pageSize } from './bookmesh.js';
import { Turner, MESH, writeMesh } from './page-turn.js';

const MARGIN = 22; // MARGIN and READABLE as in flatview.js: both views choose one or two pages in the same way
const READABLE = 420;
const LOW = 440; // height of the quick first picture, device px
const SHARP = 4096; // the highest picture a source draws
const KEEP = 10; // pages with a picture in memory
const MAX_ZOOM = 5;
const EDGE = 0.14; // outer part of a page where a click turns it (the reader uses the same share)
const MOST = 7; // leaves in the air at once
const RIFFLE = 2.4; // speed of the leaves when the book goes to a page far away
const FADE = 150; // ms, instead of a flight when the system asks for less motion
const NIGHTFALL = 0.4; // seconds

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const makeCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

/** Whether `decorate` would paint anything on this page. Most pages have no marks, and they need no second picture. */
function marked(decorate, n, w, h) {
  let yes = false;
  const paper = new Proxy({}, {
    get: (o, k) => (k in o ? o[k] : /^(?:fill|stroke|draw|put)/.test(String(k)) ? () => { yes = true; } : () => {}),
  });
  try { decorate(paper, n, w, h); } catch { return true; }
  return yes;
}

export async function createBookView(options) {
  const {
    host, source, stage, decorate, onShow, onPaper, t = (key) => key, reducedMotion = false, look = 'book', opening = 'open', from = null,
  } = options;
  const { size, numPages } = source;
  const own = !!source.hotspots; // a notebook: its pages look different for one page or two, and by day or night
  const me = {}; // the desk belongs to one view at a time
  let mode = options.pages || 'auto';
  let main = clamp(Math.round(options.page) || 1, 1, numPages);
  let dead = false;

  const el = document.createElement('div');
  el.className = 'rd-book';
  el.style.cssText = 'position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;background:#6b4526';
  el.setAttribute('aria-hidden', 'true'); // the reader offers the text of the pages to screen readers
  const glass = document.createElement('div'); // lies over the canvas and takes the pointer
  glass.style.cssText = 'position:absolute;inset:0;z-index:2';
  el.append(glass);
  host.append(el);
  let veil = null; // a picture that lies over the canvas and fades away
  if (from) cover(from);

  if (stage.closed) throw new Error('The 3D view is closed.');
  await document.fonts.load("600 27px 'Familjen Grotesk'").catch(() => {}); // the numbers on the mat are painted once
  const desk = stage.keep('desk', () => createDesk({
    renderer: stage.renderer, invalidate: stage.invalidate, quality: stage.quality, leafMesh: MESH,
  }));
  desk.user = me;
  const alive = () => !dead && !stage.closed && desk.user === me;

  // ---------- one page or two, and which leaf carries which page ----------
  function columns() {
    if (mode !== 'auto' || numPages < 2) return mode === 'two' && numPages > 1 ? 2 : 1;
    const w = Math.max(80, host.clientWidth - 2 * MARGIN);
    const h = Math.max(80, host.clientHeight - 2 * MARGIN);
    return size.h >= size.w && Math.min(w / 2, (h * size.w) / size.h) >= READABLE ? 2 : 1;
  }
  let cols = columns();
  const leavesFor = (page) => (cols === 2 ? page >> 1 : page - 1);
  const onLeft = (k) => (cols === 2 && k > 0 ? 2 * k : null);
  const onRight = (k) => { const n = cols === 2 ? 2 * k + 1 : k + 1; return n <= numPages ? n : null; };
  const pageOn = (side) => (side === 'left' ? onLeft(goal) : onRight(goal));
  const sideOf = (page) => (page && page === onRight(goal) ? 'right' : page && page === onLeft(goal) ? 'left' : null);
  const shown = () => ({ left: onLeft(goal), right: onRight(goal), main });
  const visible = () => [onLeft(goal), onRight(goal)].filter(Boolean);

  let goal = leavesFor(main);
  let a = goal;
  let b = goal;
  let air = []; // { leaf, mesh, p, q }: it carries the leaves p .. q-1 of the book, more than one while riffling
  let spare = []; // meshes that wait for the next turn
  let turner = null;
  let held = null; // the page in the reader's hand
  let swinging = false; // the cover is opening
  let laid = 0; // counts how often the book was put on the desk
  const { width: W, height: H } = pageSize(size.w, size.h); // cm
  // No book is as narrow or as wide as some PDFs. Such a page lies in the middle of its paper: { x, y, w, h } in parts of the paper.
  const area = (() => {
    const k = (size.w / size.h) / (W / H);
    const [w, h] = Math.abs(k - 1) < 1e-6 ? [1, 1] : [Math.min(1, k), Math.min(1, 1 / k)];
    return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  })();
  const toPaper = (x, y) => [area.x + x * area.w, area.y + y * area.h];
  const toPage = (x, y) => [(x - area.x) / area.w, (y - area.y) / area.h];

  // ---------- pictures of the pages ----------
  const pages = new Map(); // page -> { n, pic, ink, face, have, stop, want, job, stale, late }
  let round = 0; // counts requests for pictures; an older round stops by itself
  let timer = 0;
  let warming = 0;
  let lastDir = 1;
  let lastShow = -1000;
  let zoom = 1;
  let tall = 800; // height of a page in CSS px at zoom 1
  let wideAt1 = 560; // and its width
  let repaint = false; // marks have changed on a page that can be seen

  const ratio = () => self.Support3D.pixelRatioFor(stage.quality, el.clientWidth, el.clientHeight, window.devicePixelRatio || 1, false);
  // Finer than the screen, or small print looks uneven on paper that is seen at an angle; less so on a fine screen.
  const pixels = (z) => { const r = ratio(); return Math.min(SHARP, Math.round(tall * z * r * clamp(1.9 - 0.3 * r, 1.25, 1.6))); };
  const face = (n) => (n && pages.has(n) ? pages.get(n).face : null);

  /** How large a page is on the screen, measured where it lies nearest to the reader. */
  function measure() {
    if (desk.moving) return;
    const p = desk.onScreen('right', 0.5, 0.9);
    const q = desk.onScreen('right', 0.9, 0.9);
    wideAt1 = Math.hypot(q.left - p.left, q.top - p.top) / 0.4 / desk.zoom;
    tall = wideAt1 * (H / W) * area.h;
  }

  function pageOf(n) {
    if (!pages.has(n)) pages.set(n, { n, pic: null, ink: null, face: null, have: 0, want: 0, stop: null, job: null, stale: false, late: false });
    return pages.get(n);
  }
  function drop(p) {
    if (p.stop) p.stop.abort();
    for (const c of [p.pic, p.ink]) if (c) c.width = c.height = 0; // gives the memory back at once
    p.pic = p.ink = p.face = null;
    pages.delete(p.n);
  }
  // Pages that lie on the desk or fly over it, and those the reader is going to.
  const inUse = () => new Set([onLeft(a), onRight(b), ...air.flatMap((e) => [onRight(e.p), onLeft(e.q)]), ...visible()].filter(Boolean));

  /** A new picture of the whole paper, with the drawn page on it. */
  function onSheet({ canvas, width, height }) {
    // always a new canvas: the graphics chip cannot change the size of a picture it has
    const pic = makeCanvas(Math.round(width / area.w), Math.round(height / area.h));
    const ctx = pic.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, pic.width, pic.height);
    ctx.drawImage(canvas, Math.round(area.x * pic.width), Math.round(area.y * pic.height), width, height);
    return pic;
  }
  function sorry(h) { // white paper with a line of text, for a page that cannot be drawn
    const w = Math.round((h * W) / H);
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#7b8a85'; ctx.textAlign = 'center'; ctx.font = `${Math.round(h / 40)}px 'Familjen Grotesk', sans-serif`;
    ctx.fillText(t('rd_page_failed'), w / 2, h / 2, w * 0.86);
    return c;
  }

  function draw(p, height, priority) {
    if (dead) return null;
    if (p.have && p.have > height * 0.94 && p.have < height * 1.5) return null; // near enough, and much too large would only waste memory
    if (p.stop && p.want === height) return p.job;
    if (p.stop) p.stop.abort();
    const stop = new AbortController();
    p.stop = stop;
    p.want = height;
    p.job = (async () => {
      try {
        const got = await source.draw(p.n, { height, priority, signal: stop.signal, single: cols === 1 });
        if (stop.signal.aborted || dead) return;
        const pic = got.broken ? sorry(Math.round(got.height / area.h)) : onSheet(got);
        if (got.canvas.close) got.canvas.close(); // an ImageBitmap: free its memory now
        arrived(p, pic, height);
      } catch (e) {
        if (e.name !== 'AbortError' && !stop.signal.aborted && !dead && !p.have) arrived(p, sorry(LOW), 1);
      } finally {
        if (p.stop === stop) p.stop = null;
      }
    })();
    return p.job;
  }
  function arrived(p, pic, height) {
    p.pic = pic;
    p.have = height;
    // A sharper picture of a page that is already there waits until nothing flies: sending it to the chip takes time.
    if (air.length && p.face) { p.late = true; return; }
    paint(p);
    if (inUse().has(p.n)) dress();
  }

  /** Makes the picture that the book shows: the page, and the reader's marks on a copy of it. */
  function paint(p) {
    p.stale = p.late = false;
    if (!p.pic) return;
    const { width, height } = p.pic;
    const [w, h] = [width * area.w, height * area.h];
    if (!marked(decorate, p.n, w, h)) { p.face = p.pic; p.ink = null; return; }
    if (!p.ink || p.ink.width !== width || p.ink.height !== height) p.ink = makeCanvas(width, height);
    const ctx = p.ink.getContext('2d', { alpha: false });
    ctx.drawImage(p.pic, 0, 0);
    ctx.save();
    ctx.translate(area.x * width, area.y * height);
    decorate(ctx, p.n, w, h);
    ctx.restore();
    p.face = p.ink;
    if (alive()) desk.repaint(p.ink);
  }
  function freshen() { // everything on the desk that is out of date
    let any = false;
    for (const n of inUse()) { const p = pages.get(n); if (p && (p.stale || (p.late && !air.length))) { paint(p); any = true; } }
    if (any) dress();
  }

  // Pages to have ready, the most likely first: the next ones, one back, then further on.
  function nearby() {
    const out = [];
    for (const k of [1, -1, 2, 3, -2]) {
      const at = goal + k * lastDir;
      if (at < 0) continue;
      for (const n of [onLeft(at), onRight(at)]) if (n && n <= numPages) out.push(n);
    }
    return out.slice(0, KEEP - visible().length);
  }
  // A page that is not in the picture needs no sharp picture.
  function inSight(n) {
    if (zoom === 1 || !alive()) return true;
    const side = sideOf(n);
    const box = el.getBoundingClientRect();
    const [x, y] = [desk.onScreen(side, 0, 0.5).left, desk.onScreen(side, 1, 0.5).left];
    return Math.max(x, y) > box.left && Math.min(x, y) < box.right;
  }

  // First something to see, then sharp, then the pages around. While leafing fast the sharp pictures wait.
  function work(delay) {
    const mine = ++round;
    clearTimeout(timer);
    const near = new Set([...inUse(), ...nearby()]);
    for (const p of [...pages.values()]) if (!near.has(p.n)) { if (p.stop) p.stop.abort(); if (!p.have) drop(p); }
    const quick = visible().map((n) => (pageOf(n).have || pixels(zoom) <= LOW ? null : draw(pageOf(n), LOW, 0)));
    timer = setTimeout(async () => {
      await Promise.all(quick);
      if (mine !== round || dead) return;
      await Promise.all(visible().map((n) => draw(pageOf(n), pixels(inSight(n) ? zoom : 1), 0)));
      if (mine !== round || dead) return;
      const keep = new Set([...inUse(), ...nearby()]);
      for (const p of [...pages.values()]) if (!keep.has(p.n)) drop(p);
      warmUp();
      for (const n of nearby()) {
        await draw(pageOf(n), pixels(1), 1);
        if (mine !== round || dead) return;
        warmUp();
      }
    }, delay);
    return Promise.all(quick);
  }

  // Sends the next and the previous pages to the graphics chip while nothing moves, one at a time.
  function warmUp() {
    clearTimeout(warming);
    const list = nearby().slice(0, 2 * cols);
    const next = () => {
      if (!alive() || air.length || swinging) return; // again when the book rests
      const n = list.shift();
      if (!n) return;
      const p = pages.get(n);
      if (p && (p.stale || p.late)) paint(p);
      if (p && p.face) desk.warm(p.face);
      warming = setTimeout(next, 20);
    };
    warming = setTimeout(next, 20);
  }

  // ---------- the book ----------
  const share = () => (cols === 2 ? 1 : 0.5); // with one page at a time the book is as thick as it really is
  const total = () => (cols === 2 ? Math.ceil(numPages / 2) : numPages);
  const pile = { left: 0, right: 0 }; // leaves on each side as they are drawn; they follow a and b softly

  function putBook() {
    laid += 1;
    air = []; spare = []; held = null; swinging = false;
    a = b = goal;
    desk.setView({ kind: cols === 2 ? 'two' : 'one', side: 'right', zoom: 1, insets: {} });
    desk.setBook({ width: size.w, height: size.h, pages: cols === 2 ? numPages : Math.ceil(numPages / 2), oneSided: cols === 1, look, cover: clothes });
    turner = null;
    settle(1);
    turner = new Turner({ gsm: 80, aspect: H / W, rest: desk.rest() });
    spare.push(desk.addLeaf()); // so that its shader is ready before the first turn
    if (zoom > 1) desk.setView({ zoom });
    measure();
    dress();
  }
  /**
   * A page that lands makes its pile thicker and the other one is thinner since it left. All at once, the print would
   * jump by a hair each time, so the piles grow and shrink over a few frames. True while they do. part: 1 = at once.
   */
  function settle(part) {
    const [l, r] = [a - pile.left, total() - b - pile.right];
    if (!l && !r && turner) return false;
    const near = part === 1 || Math.abs(l) + Math.abs(r) < 0.02;
    pile.left += near ? l : l * part;
    pile.right += near ? r : r * part;
    desk.open(pile.left * share(), (total() - pile.left - pile.right) * share());
    if (turner) turner.setRest(desk.rest());
    return !near;
  }
  /** Puts the pictures on the pages that can be seen. */
  function dress() {
    if (!alive()) return;
    desk.setPage('left', face(onLeft(a)));
    desk.setPage('right', face(onRight(b)));
    for (const e of air) e.mesh.setPictures({ front: face(onRight(e.p)), back: face(onLeft(e.q)) });
  }

  const P = new Float32Array(MESH.nx * MESH.ny * 3);
  const N = new Float32Array(P.length);
  function pose(e) { writeMesh(e.leaf, P, N); e.mesh.update(P, N); }

  /** A leaf leaves its pile. take: how many leaves of the book it stands for. */
  function lift(leaf, dir, take) {
    const e = { leaf, mesh: spare.pop() || desk.addLeaf(), p: dir > 0 ? b : a - take, q: dir > 0 ? b + take : a };
    if (dir > 0) { air.push(e); b = e.q; } else { air.unshift(e); a = e.p; }
    return e;
  }
  // Where the book will lie when everything has landed.
  const landing = () => { const e = air.findLast((o) => o.leaf.side === 'left'); return e ? e.q : a; };

  /** Sends leaves into the air until the book is on its way to the goal. */
  function chase(parts = 1, beat = 0) {
    if (!alive() || swinging || held) return;
    let changed = false;
    // The goal lies inside a bunch of leaves that fly as one: that bunch ends there from now on.
    const i = air.findIndex((e) => e.p < goal && goal < e.q);
    if (i >= 0) { air[i].q = goal; if (air[i + 1]) air[i + 1].p = goal; else b = goal; changed = true; }
    const pace = parts > 1 ? RIFFLE : clamp(1 + 0.35 * air.length, 1, 3.2);
    for (let at = landing(), k = 0; at !== goal; k++) {
      const dir = goal > at ? 1 : -1;
      let e = dir > 0 ? air.find((o) => o.leaf.side === 'right') : air.findLast((o) => o.leaf.side === 'left');
      if (!e && air.length >= MOST) break; // the rest follows when one has landed
      const leaf = turner.turn(dir, { hurry: pace, delay: k * beat });
      if (!e) {
        e = lift(leaf, dir, Math.ceil(Math.abs(goal - at) / Math.max(1, Math.min(parts - k, MOST - air.length))));
        changed = true;
      }
      at = dir > 0 ? e.q : e.p;
    }
    for (const e of air) e.leaf.speed = Math.max(e.leaf.speed, pace); // pages cannot overtake each other
    if (changed) { dress(); air.forEach(pose); }
    stage.invalidate();
  }

  /** One step of everything in the air. A page that has landed lies where the page under it takes over, in the same moment. */
  function fly(dt) {
    turner.step(dt);
    const down = air.filter((e) => e.leaf.landed);
    for (const e of down) {
      if (e.leaf.side === 'left') a = Math.max(a, e.q); else b = Math.min(b, e.p);
      turner.remove(e.leaf);
      putAway(e);
    }
    if (down.length) {
      air = air.filter((e) => !down.includes(e));
      dress();
      if (landing() !== goal) chase();
      if (!air.length) { freshen(); warmUp(); }
    }
    air.forEach(pose);
  }
  function putAway(e) {
    e.mesh.visible = false;
    e.mesh.setPictures({ front: null, back: null });
    spare.push(e.mesh);
  }

  /** The book lies open at the goal at once. */
  function jump() {
    held = null;
    for (const e of air) { turner.remove(e.leaf); putAway(e); }
    air = [];
    a = b = goal;
    settle(1);
    dress();
    freshen();
  }

  // ---------- moving ----------
  function show(page, { animate = true } = {}) {
    if (dead) return;
    if (held) letGo(false);
    main = clamp(Math.round(page) || 1, 1, numPages);
    const c = columns();
    if (c !== cols) {
      const old = cols;
      if (alive() && old) blend(FADE);
      cols = c;
      goal = leavesFor(main);
      if (own) outdate();
      for (const p of pages.values()) p.stale = true; // a page may lie on the other side now, and its bookmark hangs outside
      for (const n of visible()) if (pages.has(n)) paint(pages.get(n));
      if (alive()) putBook();
      onShow(shown());
      work(0);
      return;
    }
    const to = leavesFor(main);
    if (to === goal) { onShow(shown()); return; }
    const far = Math.abs(to - goal);
    lastDir = Math.sign(to - goal);
    goal = to;
    for (const n of visible()) { const p = pages.get(n); if (p && p.stale) paint(p); }
    if (alive() && !swinging) {
      if (!animate || reducedMotion) { if (animate) blend(FADE); jump(); } else if (far > 1) chase(far < 4 ? far : far < 12 ? 4 : 5, 0.045); else chase();
      if (zoom > 1) toTop(lastDir);
    }
    const now = performance.now();
    const hurried = now - lastShow < 260;
    lastShow = now;
    onShow(shown());
    work(hurried ? 110 : 0);
  }
  function turn(dir) {
    if (held) letGo(false);
    const { left, right } = shown();
    const at = cols === 1 ? right : (left || 0);
    const to = at + dir * cols;
    if (to > numPages || to < (cols === 1 ? 1 : 0)) return;
    show(Math.max(1, to));
  }
  const canTurn = (dir) => (dir > 0 ? landing() < leavesFor(numPages) : landing() > 0);

  /** The present picture stays for a moment and fades, so that a sudden change looks soft. */
  function blend(ms) { if (!veil && alive() && stage.scene === scene) { cover(stage.snapshot()); uncover(ms); } }
  function cover(picture) {
    veil = picture;
    veil.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;z-index:1';
    glass.before(veil);
  }
  function uncover(ms) {
    if (!veil) return;
    const v = veil;
    const over = () => { v.remove(); if (veil === v) veil = null; };
    const fade = v.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, fill: 'forwards', easing: 'ease-out' });
    fade.onfinish = fade.oncancel = over;
  }

  // A notebook page has its holes on the side of the binding, and dark paper in the dark theme: draw it again then.
  function outdate() {
    for (const p of pages.values()) {
      if (p.stop) { p.stop.abort(); p.stop = null; } // it would come with the old look
      if (p.have) p.have = 1;
    }
  }

  // ---------- zoom ----------
  let glide = null; // { x, y }: CSS px that a zoomed page still has to move
  const moved = () => el.dispatchEvent(new Event('scroll')); // the reader moves its pop-up along
  function lookAt(at, ms = 0) {
    glide = null;
    desk.setView({ at }, { ms: reducedMotion ? 0 : ms });
    moved();
    work(ms + 120);
  }
  const toTop = (dir) => lookAt({ side: cols === 2 && onLeft(goal) && (dir > 0 || !onRight(goal)) ? 'left' : 'right', x: 0.5, y: 0 }, 300);

  /** The place on the paper in the middle of the picture. */
  function centre() {
    const r = el.getBoundingClientRect();
    const at = desk.pointAt(r.left + r.width / 2, r.top + r.height / 2);
    return at && at.on === 'page' ? at : { side: 'right', x: cols === 2 ? 0 : 0.5, y: 0.5 };
  }
  function setZoom(z, at = null) {
    const next = clamp(z, 1, MAX_ZOOM);
    if (Math.abs(next - zoom) < 0.0005) return;
    zoom = next < 1.02 ? 1 : next;
    if (!alive() || swinging) return;
    const side = at && sideOf(at.page);
    const [x, y] = side ? toPaper(at.x, at.y) : [];
    const keep = side ? { side, x, y } : centre();
    glide = null;
    desk.setView({ zoom, at: { side: keep.side, x: keep.x, y: keep.y }, under: desk.onScreen(keep.side, keep.x, keep.y) });
    moved();
    work(170);
  }
  /** CSS px of the page that are still hidden above (dir -1) or below (dir 1) the window. */
  function hidden(dir) {
    const r = el.getBoundingClientRect();
    const y = desk.onScreen('right', 0.5, dir > 0 ? 1 : 0).top;
    return dir > 0 ? y - r.bottom : r.top - y;
  }
  function pan(dx, dy) {
    if (!desk.panBy(dx, dy)) return false;
    moved();
    return true;
  }
  /** Moves a zoomed page by a part of the window. False when there is nothing more in that direction. */
  function scroll(dir, part = 0.86) {
    if (zoom <= 1 || !alive() || swinging) return false;
    const rest = hidden(dir) + (glide ? glide.y * dir : 0);
    if (rest > 2) {
      const far = Math.min(rest + 24, el.clientHeight * part);
      if (reducedMotion) pan(0, -dir * far); else glide = { x: 0, y: (glide ? glide.y : 0) - dir * far };
      stage.invalidate();
      work(400);
      return true;
    }
    const other = dir > 0 ? 'right' : 'left'; // two pages: go on at the top of the other one
    if (cols !== 2 || !pageOn(other)) return false;
    const r = el.getBoundingClientRect();
    const edge = desk.onScreen(other, dir > 0 ? 1 : 0, 0.5).left;
    if ((dir > 0 ? edge - r.right : r.left - edge) < r.width * 0.3) return false;
    lookAt({ side: other, x: 0.5, y: dir > 0 ? 0 : 1 }, 250);
    return true;
  }
  /** Brings a place on a zoomed page into sight; does nothing when it is already there. */
  function reveal(page, rect) {
    const side = sideOf(page);
    if (!side || zoom <= 1 || !alive()) return;
    const q = rectOnScreen(page, rect);
    const r = el.getBoundingClientRect();
    if (q.left > r.left + 12 && q.left + q.width < r.right - 12 && q.top > r.top + 12 && q.top + q.height < r.bottom - 12) return;
    const [x, y] = toPaper(rect[0] + rect[2] / 2, rect[1] + rect[3] / 2);
    lookAt({ side, x, y }, 220);
  }
  /** The box around a place on the bent page, in client px. */
  function rectOnScreen(page, [x, y, w, h]) {
    const side = sideOf(page);
    if (!side || !alive()) return null;
    const all = [];
    for (let i = 0; i <= 6; i++) for (const v of [y, y + h]) all.push(desk.onScreen(side, ...toPaper(clamp(x + (w * i) / 6, 0, 1), v)));
    const left = Math.min(...all.map((p) => p.left));
    const top = Math.min(...all.map((p) => p.top));
    return { left, top, width: Math.max(...all.map((p) => p.left)) - left, height: Math.max(...all.map((p) => p.top)) - top };
  }

  // ---------- pointer ----------
  const eye = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  /** The line from the reader's eye through a point of the screen, in page widths. */
  function ray(clientX, clientY) {
    const r = el.getBoundingClientRect();
    eye.copy(desk.camera.position);
    ahead.set((2 * (clientX - r.left)) / r.width - 1, 1 - (2 * (clientY - r.top)) / r.height, 0.5).unproject(desk.camera).sub(eye).normalize();
    eye.divideScalar(W);
  }
  function atHeight(y) { const k = (y - eye.y) / ahead.y; return [eye.x + k * ahead.x, y, eye.z + k * ahead.z]; }

  /** The page under a point of the screen, or null. page: always this one, also when the pointer has left it. */
  function paperAt(clientX, clientY, page = null) {
    const at = desk.pointAt(clientX, clientY);
    const n = at && at.on === 'page' ? pageOn(at.side) : null;
    if (n && (!page || n === page)) { const [x, y] = toPage(at.x, at.y); return { page: n, x, y }; }
    const side = page && sideOf(page);
    if (!side) return null;
    ray(clientX, clientY);
    const [x, , z] = atHeight(turner.rest.top);
    const [far, y] = toPage(side === 'right' ? x : 1 + x, (z * W) / H + 0.5);
    return { page, x: clamp(far, -0.2, 1.2), y };
  }

  // Which way a click beside the pages would turn, or on their outer part (part > 0); 0 = nowhere.
  function beside(e, part = 0) {
    if (zoom > 1) return 0;
    const l = desk.onScreen(cols === 2 ? 'left' : 'right', 0, 0.5).left;
    const r = desk.onScreen('right', 1, 0.5).left;
    const w = ((r - l) / cols) * part;
    if (e.clientX < l + w) return canTurn(-1) ? -1 : 0;
    if (e.clientX > r - w) return canTurn(1) ? 1 : 0;
    return 0;
  }

  let drag = null;
  function onDown(e) {
    if (e.button !== 0 || drag || !alive()) return;
    const busy = air.length > 0 || swinging; // what lies under the pointer is about to change
    const at = busy ? null : paperAt(e.clientX, e.clientY);
    const taken = !busy && onPaper({ type: 'down', ...(at || { page: null, x: 0, y: 0 }), event: e });
    drag = { id: e.pointerId, taken, busy, page: at && at.page, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, moved: false };
    glide = null;
    glass.setPointerCapture(e.pointerId);
  }
  function onMove(e) {
    if (!alive()) return;
    if (!drag) { hover(e); return; }
    if (e.pointerId !== drag.id) return;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5) drag.moved = true;
    if (drag.taken) {
      if (drag.page) onPaper({ type: 'move', ...paperAt(e.clientX, e.clientY, drag.page), event: e });
      return;
    }
    if (!drag.moved || swinging) return;
    if (zoom > 1) {
      glass.style.cursor = 'grabbing';
      pan(e.clientX - drag.px, e.clientY - drag.py);
      drag.px = e.clientX; drag.py = e.clientY;
      return;
    }
    if (!drag.pulled) { drag.pulled = true; take(e); }
    if (held) pull(e);
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const was = drag;
    drag = null;
    glass.style.cursor = '';
    if (!alive()) return;
    if (held) { letGo(e.type !== 'pointercancel'); return; }
    if (was.moved && zoom > 1 && !was.taken) work(120);
    if (was.busy) { // a quick second click on the edge turns one page more
      const dir = was.moved || e.type === 'pointercancel' ? 0 : beside(e, EDGE);
      if (dir) turn(dir);
      return;
    }
    const at = was.page ? paperAt(e.clientX, e.clientY, was.page) : null;
    if (at && (was.taken || !was.moved) && onPaper({ type: 'up', ...at, event: e })) return;
    if (was.taken || was.moved || e.type === 'pointercancel' || at) return;
    const dir = beside(e);
    if (dir) turn(dir);
  }
  // The cursor shows what a press would do. On text and marks the reader chooses it.
  function hover(e) {
    const busy = air.length > 0 || swinging;
    const at = busy ? null : paperAt(e.clientX, e.clientY);
    onPaper(at ? { type: 'hover', ...at, event: e } : { type: 'leave', page: null, x: 0, y: 0, event: e });
    const dir = at ? 0 : beside(e, busy ? EDGE : 0);
    const free = at && (cols === 1 ? canTurn(1) || canTurn(-1) : canTurn(sideOf(at.page) === 'right' ? 1 : -1));
    el.style.cursor = zoom > 1 || free ? 'grab' : dir ? (dir > 0 ? 'e-resize' : 'w-resize') : '';
  }
  const onLeave = (e) => { if (!drag && alive()) onPaper({ type: 'leave', page: null, x: 0, y: 0, event: e }); };

  // ---------- a page in the hand ----------
  /** The press has become a pull: takes the page at the place where it was pressed. */
  function take(e) {
    ray(drag.x, drag.y);
    const [x, , z] = atHeight(turner.rest.top);
    const dir = cols === 1 ? Math.sign(drag.x - e.clientX) || 1 : x > 0 ? 1 : -1;
    if (!canTurn(dir)) return;
    const s = cols === 1 && dir < 0 ? 0.95 : clamp(Math.abs(x), 0.1, 1); // the page before lies outside the picture
    const grip = turner.grab(dir, s, clamp((z * W) / H + 0.5, 0.02, 0.98));
    const known = air.find((o) => o.leaf === grip.leaf);
    const rest = turner.rest[dir > 0 ? 'right' : 'left'];
    held = { grip, e: known || lift(grip.leaf, dir, 1), dir, from: x, reach: Math.max(0.1, s * 0.985), root: [rest.x[0], rest.y[0]], at: null };
    dress();
    glass.style.cursor = 'grabbing';
  }
  /** The held point has to stay under the pointer: it goes where the pointer's line meets the arc that the paper can reach. */
  function pull(e) {
    ray(e.clientX, e.clientY);
    const [x0, y0] = held.root;
    const ox = eye.x - x0;
    const oy = eye.y - y0;
    const A = ahead.x ** 2 + ahead.y ** 2;
    const B = ox * ahead.x + oy * ahead.y;
    const D = B * B - A * (ox * ox + oy * oy - held.reach ** 2);
    let at = null;
    if (D > 0) {
      const k = (-B - Math.sqrt(D)) / A;
      const p = [eye.x + k * ahead.x, eye.y + k * ahead.y, eye.z + k * ahead.z];
      if (p[1] > turner.rest.height(p[0])) at = p;
    }
    held.at = at || atHeight(turner.rest.top);
    held.grip.move(...held.at);
    stage.invalidate();
  }
  /** decide: the way and the speed say to which side it falls. Otherwise it falls back. */
  function letGo(decide) {
    const { grip, dir, from: x0, at, e: { leaf } } = held;
    held = null;
    glass.style.cursor = '';
    if (at) {
      const need = cols === 2 ? 0.42 : 0.22; // this far, or a quick flick
      grip.move(decide ? at[0] - x0 + dir * need : dir * 9, at[1], at[2]);
    }
    grip.release();
    // Paper that stands nearly upright takes long to fall. A hand carries it over, as when a key turns the page.
    const way = leaf.side === 'left' ? 1 : -1;
    if (way * (leaf.lean - Math.PI / 2) < 0.1) { leaf.head(-way); turner.turn(way, { hurry: 1.1 }); }
    const to = landing();
    if (to !== goal) {
      lastDir = Math.sign(to - goal);
      goal = to;
      main = cols === 1 ? onRight(goal) : onLeft(goal) || 1;
      onShow(shown());
      work(0);
    }
    stage.invalidate();
  }

  // ---------- wheel and touch pad, with the same feel as the flat view ----------
  const wheel = { at: 0, sum: 0, spent: false, low: Infinity, turned: 0, edge: false };
  function onWheel(e) {
    e.preventDefault();
    if (!alive()) return;
    const px = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * [1, 33, 400][e.deltaMode];
    if (e.ctrlKey || e.metaKey) { // also a pinch on a touch pad
      setZoom(zoom * Math.exp(-px * (Math.abs(px) < 50 ? 0.01 : 0.0022)), air.length ? null : paperAt(e.clientX, e.clientY));
      return;
    }
    const now = e.timeStamp;
    if (now - wheel.at > 160) { // a new push
      Object.assign(wheel, { sum: 0, spent: false, low: Infinity, edge: zoom === 1 || hidden(Math.sign(px)) < 2 });
    }
    wheel.at = now;
    if (zoom > 1 && !wheel.edge) { // plain scrolling; turning needs a new push at the end of the page
      const [dx, dy] = [e.deltaX, e.deltaY].map((d) => -d * [1, 33, 400][e.deltaMode]);
      if (Math.abs(px) < 80 || reducedMotion) { glide = null; pan(dx, dy); } else { glide = { x: (glide ? glide.x : 0) + dx, y: (glide ? glide.y : 0) + dy }; stage.invalidate(); }
      work(250);
      return;
    }
    const go = (dir) => { turn(dir); if (zoom > 1 && dir < 0) lookAt({ side: onRight(goal) ? 'right' : 'left', x: 0.5, y: 1 }, 300); };
    if (e.deltaMode || Math.abs(px) >= 80) { // a wheel with notches: one page each, but no racing
      if (now - wheel.turned > 110) { wheel.turned = now; go(Math.sign(px)); }
      return;
    }
    // Touch pad: one page for one swipe. Its tail only gets weaker; a new swipe makes it stronger again.
    const force = Math.abs(px);
    if (wheel.spent) {
      if (force <= wheel.low * 2 + 5) { wheel.low = Math.min(wheel.low, force); return; }
      Object.assign(wheel, { spent: false, sum: 0 });
    }
    wheel.sum += px;
    if (Math.abs(wheel.sum) > 45) { go(Math.sign(wheel.sum)); Object.assign(wheel, { spent: true, low: force }); }
  }

  glass.addEventListener('pointerdown', onDown);
  glass.addEventListener('pointermove', onMove);
  glass.addEventListener('pointerup', onUp);
  glass.addEventListener('pointercancel', onUp);
  glass.addEventListener('pointerleave', onLeave);
  glass.addEventListener('wheel', onWheel, { passive: false });

  // ---------- light, clock and size ----------
  let night = options.theme === 'dark' ? 1 : 0;
  let evening = night; // where the light is going
  function setTheme(theme) {
    evening = theme === 'dark' ? 1 : 0;
    if (own) { outdate(); for (const p of pages.values()) p.stale = true; repaint = true; }
    if (!alive()) return;
    if (reducedMotion && night !== evening) { night = evening; desk.setNight(night); }
    stage.invalidate();
    work(0);
  }

  const first = Promise.withResolvers(); // settled by the first picture on the canvas
  let compiled = 0;
  const scene = {
    step(dt) {
      if (!alive()) return false;
      let more = desk.step(dt);
      if (desk.moving) moved();
      if (repaint) { repaint = false; freshen(); }
      if (!swinging && settle(1 - Math.exp(-dt / 0.045))) more = true;
      if (air.length) { fly(dt); more = air.length > 0 || more; }
      if (night !== evening) {
        night = evening > night ? Math.min(1, night + dt / NIGHTFALL) : Math.max(0, night - dt / NIGHTFALL);
        desk.setNight(night);
        more = true;
      }
      if (glide) {
        const k = 1 - Math.exp(-dt / 0.055);
        const [x, y] = [glide.x * k, glide.y * k];
        glide.x -= x; glide.y -= y;
        if (!pan(x, y) || Math.abs(glide.x) + Math.abs(glide.y) < 0.5) glide = null;
        more = true;
      }
      return more;
    },
    draw(moving) {
      if (!alive()) return;
      desk.draw(moving);
      first.resolve();
      if (compiled !== laid) { compiled = laid; stage.renderer.compile(desk.scene, desk.camera); } // the loose leaf, before the first turn
    },
    refine: () => alive() && desk.refine(),
    resize(w, h, dpr) {
      if (!alive()) return;
      const other = w !== scene.w || h !== scene.h;
      scene.w = w; scene.h = h;
      desk.resize(w, h, dpr);
      if (other && !swinging) { measure(); moved(); work(120); }
    },
    setQuality(level) { if (alive()) desk.setQuality(level); },
  };
  function resize() {
    if (dead || !host.clientWidth || !host.clientHeight) return;
    if (columns() !== cols) show(main, { animate: false }); // the rest is done by the stage, which watches the size
  }

  // ---------- the start ----------
  let clothes = {};
  desk.resize(el.clientWidth, el.clientHeight, ratio());
  desk.setNight(night);
  const dressed = Promise.resolve(options.cover).then((c) => c || {}, () => ({}));
  const late = await Promise.race([dressed.then((c) => { clothes = c; return false; }), wait(1200).then(() => true)]);
  if (!alive()) { el.remove(); throw new Error('The 3D view is closed.'); }
  putBook();
  if (opening === 'fromClosed' && !reducedMotion) { swinging = true; desk.close(); }
  const quick = work(0);
  if (!swinging) await Promise.race([quick, wait(300)]); // something to see at once, but never later than a blink
  if (alive()) {
    Object.assign(stage.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    stage.show(scene, el);
    await Promise.race([first.promise, wait(500)]);
  }
  if (!alive()) { destroy(); throw new Error('The 3D view is closed.'); }
  uncover(200);
  if (swinging) openUp();
  if (late) dressed.then((c) => { clothes = c; whenStill(() => putBook()); });

  async function openUp() {
    const mine = laid;
    await desk.openTo(a * share(), { ms: 760 });
    if (mine !== laid || !alive()) return;
    swinging = false;
    dress();
    freshen();
    measure();
    if (zoom > 1) desk.setView({ zoom });
    if (goal !== a) { const far = Math.abs(goal - a); chase(far < 4 ? far : 5, 0.045); }
    work(0);
  }
  function whenStill(act) {
    if (!alive()) return;
    if (air.length || swinging || drag) setTimeout(() => whenStill(act), 200); else act();
  }

  function destroy() {
    if (dead) return;
    const mine = alive();
    dead = true;
    round++;
    clearTimeout(timer);
    clearTimeout(warming);
    for (const p of [...pages.values()]) if (p.stop) p.stop.abort();
    if (mine) { desk.user = null; desk.clear(); }
    if (!stage.closed) stage.hide(scene);
    for (const p of [...pages.values()]) drop(p);
    air = []; spare = []; held = null;
    if (veil) veil.remove();
    el.remove();
  }

  return {
    kind: '3d',
    el,
    show,
    turn,
    shown,
    scroll,
    setPages(next) { mode = next; show(main, { animate: false }); },
    setTheme,
    get zoom() { return zoom; },
    // the zoom at which one page is as wide as the window
    get zoomWidth() { return clamp((el.clientWidth - 2 * MARGIN) / (wideAt1 * area.w), 1, MAX_ZOOM); },
    get twoPages() { return cols === 2; },
    setZoom,
    refresh(list = null) {
      for (const p of pages.values()) if (!list || list.includes(p.n)) p.stale = true;
      repaint = true;
      if (alive()) { stage.invalidate(); warmUp(); }
    },
    reveal,
    rectOnScreen,
    resize,
    destroy,
  };
}
