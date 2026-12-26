// The flat view: pages as clean sheets on a quiet surface. One page or two, a short slide when turning, zoom to the pointer.
// The reader decides what a press on the paper means (onPaper); this file only shows pages and moves them.

const MARGIN = 22; // free space around the pages, CSS px
const READABLE = 420; // two pages side by side only when each is at least this wide
const LOW = 440; // height of the quick first picture, device px
const SHARP = 4096; // the highest picture a source draws
const INK = 2400; // marks are simple shapes: their layer never needs more
const KEEP = 8; // pages with a picture in memory
const MAX_ZOOM = 5;
const TURN_MS = 160;
const EDGE = 0.14; // outer part of a page where a click turns it (the reader uses the same share)

const div = (cls) => { const el = document.createElement('div'); el.className = cls; return el; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export async function createFlatView(options) {
  const { host, source, decorate, onShow, onPaper, t = (key) => key } = options;
  const { size, numPages } = source;
  const sheets = new Map(); // page -> its sheet: element, picture, layer for marks
  let mode = options.pages || 'auto';
  let main = clamp(options.page || 1, 1, numPages);
  let zoom = 1;
  let spread = null; // what lies there now: { left, right, cols, el }
  let sliding = null; // the spread that is being covered
  let round = 0; // counts requests for pictures; an older round stops by itself
  let timer = 0;
  let lastDir = 1;
  let lastShow = -1000;
  let drag = null;
  let dead = false;

  const el = div('rd-flat');
  el.setAttribute('aria-hidden', 'true'); // the reader offers the text of the pages to screen readers
  el.tabIndex = -1; // a zoomed page scrolls, but it is no stop for the Tab key
  const room = div('rd-flat-room');
  const hints = div('rd-flat-hints');
  hints.innerHTML = ['m14.5 5-7 7 7 7', 'm9.5 5 7 7-7 7'].map((d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`).join('');
  el.append(room);
  host.append(el, hints);

  // ---------- where things lie ----------
  const dpr = () => window.devicePixelRatio || 1;
  // Height of a page in CSS px at zoom 1 when `cols` pages stand side by side.
  function fitHeight(cols) {
    const w = Math.max(80, host.clientWidth - 2 * MARGIN);
    const h = Math.max(80, host.clientHeight - 2 * MARGIN);
    return Math.min(h, (w / cols) * (size.h / size.w));
  }
  function columns() {
    if (mode !== 'auto' || numPages < 2) return mode === 'two' && numPages > 1 ? 2 : 1;
    return size.h >= size.w && fitHeight(2) * (size.w / size.h) >= READABLE ? 2 : 1;
  }
  function pagesFor(page, cols) {
    if (cols === 1) return { left: null, right: page, cols };
    const left = page - (page % 2);
    return { left: left || null, right: left < numPages ? left + 1 : null, cols };
  }
  const first = (s) => s.left || s.right;
  const alone = () => !spread.left || !spread.right; // a cover, or an even last page: it lies in the middle
  const visible = () => [spread.left, spread.right].filter(Boolean).map(sheet);
  const pixels = (z) => Math.min(SHARP, Math.round(fitHeight(spread.cols) * z * dpr()));

  // Whole device pixels everywhere, or the text turns soft.
  function place() {
    const r = dpr();
    const h = Math.round(fitHeight(spread.cols) * zoom * r);
    const w = Math.round((h * size.w) / size.h);
    const box = { w: (w * spread.cols) / r, h: h / r };
    room.style.width = `${box.w + 2 * MARGIN}px`;
    room.style.height = `${box.h + 2 * MARGIN}px`;
    spread.el.style.width = `${box.w}px`;
    spread.el.style.height = `${box.h}px`;
    spread.el.style.left = `${Math.round(((room.offsetWidth - box.w) / 2) * r) / r}px`;
    spread.el.style.top = `${Math.round(((room.offsetHeight - box.h) / 2) * r) / r}px`;
    for (const s of visible()) {
      s.el.style.width = `${w / r}px`;
      s.el.style.height = `${h / r}px`;
      s.el.style.left = `${alone() ? Math.round(((spread.cols - 1) * w) / 2) / r : s.n === spread.right ? w / r : 0}px`;
    }
    el.classList.toggle('zoomed', zoom > 1);
  }

  // ---------- sheets and their pictures ----------
  function sheet(n) {
    if (sheets.has(n)) return sheets.get(n);
    const canvas = () => document.createElement('canvas');
    const s = { n, el: div('rd-sheet'), pic: canvas(), ink: canvas(), have: 0, stop: null }; // have: height of its picture, 0 = none
    const number = div('rd-sheet-n');
    number.textContent = n; // seen while leafing fast, before the page is drawn
    s.el.dataset.page = n;
    s.pic.className = 'rd-pic'; s.ink.className = 'rd-ink';
    s.pic.width = s.ink.width = 0;
    s.el.append(number, s.pic, s.ink);
    sheets.set(n, s);
    return s;
  }
  function drop(s) {
    if (s.stop) s.stop.abort();
    s.pic.width = s.ink.width = 0;
    s.el.remove();
    sheets.delete(s.n);
  }

  function fail(s, on) {
    s.el.classList.toggle('failed', on);
    s.el.dataset.text = on ? t('rd_page_failed') : '';
  }

  async function draw(s, height, priority) {
    if (s.have === height || dead) return;
    if (s.stop) s.stop.abort();
    const stop = new AbortController();
    s.stop = stop;
    try {
      const got = await source.draw(s.n, { height, priority, signal: stop.signal, single: spread.cols === 1 });
      if (stop.signal.aborted || dead) return;
      s.pic.width = got.width; s.pic.height = got.height;
      s.pic.getContext('2d', { alpha: false }).drawImage(got.canvas, 0, 0, got.width, got.height);
      if (got.canvas.close) got.canvas.close(); // an ImageBitmap: free its memory now
      s.have = height;
      s.el.classList.add('drawn');
      fail(s, !!got.broken);
    } catch (e) {
      if (e.name !== 'AbortError' && !stop.signal.aborted && !dead && !s.have) fail(s, true);
    } finally {
      if (s.stop === stop) s.stop = null;
    }
  }

  // Pages to have ready, the most likely first: the next ones, one back, then further on.
  function nearby() {
    const step = spread.cols;
    const from = first(spread) - (spread.cols === 2 && !spread.left ? 1 : 0);
    const out = [];
    for (const k of [1, -1, 2, 3, -2]) {
      for (let i = 0; i < step; i++) {
        const n = from + k * lastDir * step + i;
        if (n >= 1 && n <= numPages && !out.includes(n)) out.push(n);
      }
    }
    return out.slice(0, KEEP - visible().length);
  }

  // First something to see, then sharp, then the pages around. While leafing fast the sharp pictures wait.
  function work(wait) {
    const mine = ++round;
    clearTimeout(timer);
    const near = new Set([...visible().map((s) => s.n), ...nearby()]);
    for (const s of sheets.values()) if (!near.has(s.n)) { if (s.stop) s.stop.abort(); if (!s.have) drop(s); }
    const quick = visible().map((s) => (s.have || pixels(zoom) <= LOW ? null : draw(s, LOW, 0)));
    timer = setTimeout(async () => {
      await Promise.all(quick);
      if (mine !== round || dead) return;
      await Promise.all(visible().map((s) => draw(s, pixels(zoom), 0)));
      if (mine !== round || dead) return;
      for (const s of [...sheets.values()]) if (!near.has(s.n) && !(sliding && sliding.contains(s.el))) drop(s);
      for (const n of nearby()) {
        await draw(sheet(n), pixels(1), 1);
        if (mine !== round || dead) return;
      }
    }, wait);
    return Promise.all(quick);
  }

  // A notebook page has its holes on the side of the binding, and dark paper in the dark theme: draw it again then.
  const own = !!source.hotspots;
  function outdate() { if (own) for (const s of sheets.values()) if (s.have) s.have = 1; }

  // ---------- marks ----------
  const stale = new Set();
  let frame = 0;
  function paint(s) {
    const h = Math.min(INK, pixels(zoom));
    const w = Math.round((h * size.w) / size.h);
    if (s.ink.width !== w || s.ink.height !== h) { s.ink.width = w; s.ink.height = h; }
    const ctx = s.ink.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    decorate(ctx, s.n, w, h);
  }
  function refresh(pages = null) {
    for (const s of visible()) if (!pages || pages.includes(s.n)) stale.add(s.n);
    if (frame || !stale.size) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (dead) return;
      for (const s of visible()) if (stale.has(s.n)) paint(s);
      stale.clear();
    });
  }

  // ---------- moving ----------
  const shown = () => ({ left: spread.left, right: spread.right, main });

  // The page asked for counts at once; the slide is only decoration, so no key press is ever lost.
  function show(page, { animate = true } = {}) {
    main = clamp(Math.round(page) || 1, 1, numPages);
    const want = pagesFor(main, columns());
    if (spread && ['left', 'right', 'cols'].every((k) => spread[k] === want[k])) { onShow(shown()); return; }
    const old = spread;
    const dir = old ? Math.sign(first(want) - first(old)) : 0;
    if (sliding) sliding.remove();
    sliding = old && old.el;
    if (old && old.cols !== want.cols) outdate();
    spread = { ...want, el: div(`rd-spread cols-${want.cols}`) };
    for (const side of ['left', 'right']) {
      if (!want[side]) continue;
      const s = sheet(want[side]);
      s.el.dataset.side = alone() ? 'single' : side;
      spread.el.append(s.el);
    }
    room.append(spread.el);
    place();
    visible().forEach(paint);
    slide(old && animate && old.cols === want.cols ? dir : 0);
    if (dir) lastDir = dir;
    if (zoom > 1 && dir) { el.scrollTop = 0; el.scrollLeft = dir > 0 || want.cols === 1 ? 0 : el.scrollWidth; }
    const now = performance.now();
    const hurried = now - lastShow < 260;
    lastShow = now;
    onShow(shown());
    work(hurried ? 110 : 0);
  }

  function slide(dir) {
    const under = sliding;
    if (!under) return;
    if (!dir || options.reducedMotion) { under.remove(); sliding = null; return; }
    // The new pages come in over the old ones, which stay put: nothing flickers.
    const steps = [{ transform: `translateX(${dir * 46}px)`, opacity: 0 }, { opacity: 1, offset: 0.6 }, { transform: 'none', opacity: 1 }];
    const move = spread.el.animate(steps, { duration: TURN_MS, easing: 'cubic-bezier(.2, .7, .3, 1)' });
    const done = () => { under.remove(); if (sliding === under) sliding = null; };
    move.onfinish = done;
    move.oncancel = done;
  }

  function turn(dir) {
    const from = spread.cols === 1 ? spread.right : (spread.left || 0);
    const to = from + dir * spread.cols;
    if (to > numPages || to < (spread.cols === 1 ? 1 : 0)) return;
    show(Math.max(1, to));
  }

  // Scrolls a zoomed page by a part of the window. False when there is nothing more in that direction.
  function scroll(dir, part = 0.86) {
    if (zoom <= 1) return false;
    const room2 = dir > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
    if (room2 > 2) { el.scrollBy({ top: dir * el.clientHeight * part, behavior: options.reducedMotion ? 'auto' : 'smooth' }); return true; }
    const side = dir > 0 ? el.scrollWidth - el.clientWidth - el.scrollLeft : el.scrollLeft;
    if (spread.cols !== 2 || side < el.clientWidth * 0.3) return false;
    el.scrollLeft = dir > 0 ? el.scrollWidth : 0; // two pages: go on at the top of the other one
    el.scrollTop = dir > 0 ? 0 : el.scrollHeight;
    return true;
  }

  // ---------- zoom ----------
  function onScreen(at) {
    const s = sheets.get(at.page);
    const r = (s && s.el.isConnected ? s.el : spread.el).getBoundingClientRect();
    return { x: r.left + at.x * r.width, y: r.top + at.y * r.height };
  }
  function centre() {
    const box = el.getBoundingClientRect();
    return paperAt(box.left + el.clientWidth / 2, box.top + el.clientHeight / 2, true);
  }
  function setZoom(z, at = null) {
    const next = clamp(z, 1, MAX_ZOOM);
    if (Math.abs(next - zoom) < 0.0005) return;
    const keep = at || centre();
    const before = onScreen(keep);
    zoom = next < 1.02 ? 1 : next;
    place();
    const after = onScreen(keep);
    el.scrollLeft += after.x - before.x;
    el.scrollTop += after.y - before.y;
    refresh();
    work(170);
  }

  // Brings a place on a zoomed page into sight; does nothing when it is already there.
  function reveal(page, [x, y, w, h]) {
    const s = visible().find((v) => v.n === page);
    if (!s || zoom <= 1) return;
    const r = s.el.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const [left, top] = [r.left + x * r.width - box.left, r.top + y * r.height - box.top];
    const [wide, high] = [w * r.width, h * r.height];
    if (left < 12 || left + wide > el.clientWidth - 12) el.scrollLeft += left + wide / 2 - el.clientWidth / 2;
    if (top < 12 || top + high > el.clientHeight - 12) el.scrollTop += top + high / 2 - el.clientHeight / 2;
  }

  // ---------- pointer ----------
  // The place on the paper under a point of the screen; `loose` also takes the nearest page.
  function paperAt(clientX, clientY, loose = false, page = null) {
    let best = null;
    for (const s of page ? [sheets.get(page)] : visible()) {
      if (!s) continue;
      const r = s.el.getBoundingClientRect();
      const x = (clientX - r.left) / r.width;
      const y = (clientY - r.top) / r.height;
      if (page || (x >= 0 && x <= 1 && y >= 0 && y <= 1)) return { page: s.n, x, y };
      const far = Math.max(-x, x - 1, 0);
      if (loose && (!best || far < best.far)) best = { page: s.n, x, y, far };
    }
    return best && { page: best.page, x: best.x, y: best.y };
  }
  function onBar(e) {
    const r = el.getBoundingClientRect();
    return e.clientX - r.left > el.clientWidth || e.clientY - r.top > el.clientHeight;
  }

  // Which way a click beside the pages, or on their outer part, would turn; 0 = nowhere.
  function sideOf(e) {
    if (zoom > 1) return 0;
    const all = visible().map((s) => s.el.getBoundingClientRect());
    const w = all[0].width;
    const left = Math.min(...all.map((r) => r.left));
    const right = Math.max(...all.map((r) => r.right));
    if (e.clientX < left + w * EDGE) return first(spread) > 1 ? -1 : 0;
    if (e.clientX > right - w * EDGE) return Math.max(spread.left || 0, spread.right || 0) < numPages ? 1 : 0;
    return 0;
  }

  function onDown(e) {
    if (e.button !== 0 || onBar(e)) return;
    const at = paperAt(e.clientX, e.clientY);
    const taken = onPaper({ type: 'down', ...(at || { page: null, x: 0, y: 0 }), event: e });
    drag = { id: e.pointerId, taken, page: at && at.page, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
    el.setPointerCapture(e.pointerId);
  }
  function onMove(e) {
    if (!drag) {
      const at = paperAt(e.clientX, e.clientY);
      hints.dataset.side = sideOf(e) || '';
      onPaper(at ? { type: 'hover', ...at, event: e } : { type: 'leave', page: null, x: 0, y: 0, event: e });
      return;
    }
    if (e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 5) drag.moved = true;
    if (drag.taken) {
      if (drag.page) onPaper({ type: 'move', ...paperAt(e.clientX, e.clientY, false, drag.page), event: e });
      return;
    }
    if (!drag.moved) return;
    el.classList.add('held');
    if (zoom > 1) { el.scrollLeft = drag.left - dx; el.scrollTop = drag.top - dy; return; }
    spread.el.style.transform = `translateX(${clamp(dx * 0.45, -70, 70)}px)`;
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const was = drag;
    drag = null;
    el.classList.remove('held');
    if (spread) spread.el.style.transform = '';
    const at = was.page ? paperAt(e.clientX, e.clientY, false, was.page) : null;
    if (at && (was.taken || !was.moved) && onPaper({ type: 'up', ...at, event: e })) return;
    if (was.taken || e.type === 'pointercancel') return;
    const dx = e.clientX - was.x;
    if (was.moved) { if (zoom === 1 && Math.abs(dx) > 40) turn(dx < 0 ? 1 : -1); return; }
    if (!at) { const side = sideOf(e); if (side) turn(side); }
  }
  const onLeave = (e) => { hints.dataset.side = ''; if (!drag) onPaper({ type: 'leave', page: null, x: 0, y: 0, event: e }); };

  // ---------- wheel and touch pad ----------
  const wheel = { at: 0, sum: 0, spent: false, low: Infinity, turned: 0, edge: false };
  function onWheel(e) {
    const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const px = d * [1, 33, 400][e.deltaMode];
    if (e.ctrlKey || e.metaKey) { // also a pinch on a touch pad
      e.preventDefault();
      setZoom(zoom * Math.exp(-px * (Math.abs(px) < 50 ? 0.01 : 0.0022)), paperAt(e.clientX, e.clientY, true));
      return;
    }
    const now = e.timeStamp;
    const down = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (now - wheel.at > 160) { // a new push
      Object.assign(wheel, { sum: 0, spent: false, low: Infinity, edge: zoom === 1 || (px > 0 ? down < 2 : el.scrollTop < 2) });
    }
    wheel.at = now;
    if (zoom > 1 && !wheel.edge) return; // plain scrolling; turning needs a new push at the end of the page
    e.preventDefault();
    const go = (dir) => { turn(dir); if (zoom > 1 && dir < 0) el.scrollTop = el.scrollHeight; };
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

  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  el.addEventListener('pointerleave', onLeave);
  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('dragstart', (e) => e.preventDefault());

  function resize() {
    if (dead || !host.clientWidth || !host.clientHeight) return;
    if (columns() !== spread.cols) { show(main, { animate: false }); return; }
    place();
    refresh();
    work(120);
  }
  // The window moved to a screen with another pixel ratio.
  let ratio = null;
  function watchRatio() {
    if (ratio) ratio.removeEventListener('change', watchRatio);
    if (dead) return;
    if (ratio) resize();
    ratio = window.matchMedia(`(resolution: ${dpr()}dppx)`);
    ratio.addEventListener('change', watchRatio);
  }
  watchRatio();

  function setTheme(theme) {
    el.classList.toggle(own ? 'own-dark' : 'dark', theme === 'dark');
    if (!spread) return;
    outdate();
    refresh();
    work(0);
  }
  setTheme(options.theme);
  show(main, { animate: false });
  // Ready when there is something to see, but never later than a blink.
  await Promise.race([work(0), new Promise((r) => { setTimeout(r, 300); })]);

  return {
    kind: 'flat',
    el,
    show,
    turn,
    shown,
    scroll,
    setPages(next) { mode = next; show(main, { animate: false }); },
    setTheme,
    get zoom() { return zoom; },
    // the zoom at which one page is as wide as the window
    get zoomWidth() { return clamp((el.clientWidth - 2 * MARGIN) / (fitHeight(spread.cols) * (size.w / size.h)), 1, MAX_ZOOM); },
    get twoPages() { return spread.cols === 2; },
    setZoom,
    refresh,
    reveal,
    rectOnScreen(page, [x, y, w, h]) {
      const s = visible().find((v) => v.n === page);
      if (!s) return null;
      const r = s.el.getBoundingClientRect();
      return { left: r.left + x * r.width, top: r.top + y * r.height, width: w * r.width, height: h * r.height };
    },
    resize,
    destroy() {
      dead = true;
      round++;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      watchRatio();
      for (const s of [...sheets.values()]) drop(s);
      el.remove();
      hints.remove();
    },
  };
}
