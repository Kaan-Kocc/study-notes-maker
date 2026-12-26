// A PDF as a book: pictures of its pages, the places of its words, its contents and search.
//
// This file runs in three places. The window imports openPdf(). In a worker it becomes the "painter": there pdf.js
// draws, so a heavy page never makes the window stutter. The painter starts the "parser", the worker of pdf.js that
// reads and decodes. Workers are started from a blob and not from a file, because a worker from a file ignores the
// window's Content-Security-Policy. They can not open files or reach the internet: every byte comes from the window.
import { pageText, queryForm, searchForm, findAll, snippet } from './pagetext.js';

const MAX_HEIGHT = 4096;
const MAX_PIXELS = 16e6; // 64 MB for one page picture
const TEXTS_KEPT = 16;
const MB = 1024 * 1024;

const problem = (code, message) => Object.assign(new Error(message), { code });
const abortError = () => new DOMException('The request was aborted.', 'AbortError');
// The start of both workers: a blob that loads this file again. The name of the worker says what it has to do.
const codeUrl = () => URL.createObjectURL(new Blob([`await import(${JSON.stringify(import.meta.url)});`], { type: 'text/javascript' }));

// ---------- window ----------

/** Starts a painter. serve(name, args) answers its questions. */
function startPainter(serve) {
  const start = codeUrl();
  const worker = new Worker(start, { type: 'module', name: 'pdf-painter' });
  const waiting = new Map();
  const ready = Promise.withResolvers();
  let last = 0;
  let over = null;

  function stop(reason) {
    if (over) return;
    over = reason;
    worker.terminate(); // frees everything the painter and pdf.js hold
    URL.revokeObjectURL(start);
    ready.reject(reason);
    for (const w of waiting.values()) w.reject(reason);
    waiting.clear();
  }

  async function answer({ id, ask, args }) {
    try {
      const value = await serve(ask, args);
      if (!over) worker.postMessage({ answer: id, value }, [value.buffer]);
    } catch (err) {
      if (!over) worker.postMessage({ answer: id, error: err.message, code: err.code || 'failed' });
    }
  }

  ready.promise.catch(() => {});
  worker.onerror = (e) => { e.preventDefault(); stop(problem('failed', 'The PDF reader stopped: ' + (e.message || 'it could not start'))); };
  worker.onmessage = ({ data }) => {
    if (data.ready) { ready.resolve(); return; }
    if (data.ask) { answer(data); return; }
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (!w) data.value?.bitmap?.close();
    else if (data.error) w.reject(problem(data.code, data.error));
    else w.resolve(data.value);
  };

  return {
    stop,
    async call(name, ...args) {
      await ready.promise;
      if (over) throw over;
      const id = ++last;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker.postMessage({ call: name, id, args });
      });
    },
  };
}

// The same PDF can be open twice for a moment, while one view replaces another. The file is closed after the last one.
const readers = new Map();

/**
 * Opens a PDF of the library. api: window.api.pdf = { open, read, close, asset, pages }, each answering
 * { ok: true, value } or { ok: false, error, code }.
 * Fails with an Error whose `code` is 'password', 'damaged', 'missing' or 'failed'.
 */
export async function openPdf({ id, title = '', api }) {
  const ask = async (name, ...args) => {
    const r = await api[name](...args);
    if (!r.ok) throw problem(r.code || 'failed', r.error || 'Reading the PDF failed.');
    return r.value;
  };
  let gone = null; // set when the book is closed
  readers.set(id, (readers.get(id) || 0) + 1);
  const painter = startPainter((name, args) => (name === 'read' ? ask('read', id, ...args) : ask('asset', ...args)));

  function close(reason) {
    painter.stop(reason);
    const left = readers.get(id) - 1;
    if (left) readers.set(id, left); else readers.delete(id);
    return left ? null : Promise.resolve(api.close(id)).catch(() => {});
  }

  let info;
  try {
    const { size } = await ask('open', id);
    info = await painter.call('open', size);
  } catch (err) {
    await close(err);
    throw err;
  }

  // ----- drawing: what is on screen first, two pages at once at most -----
  const queue = [];
  const running = new Set();

  function next() {
    while (running.size < 2 && queue.length) {
      const job = queue.reduce((a, b) => (b.priority < a.priority ? b : a));
      // the second place is kept free for the page the reader is looking at
      if (job.priority > 0 && running.size) return;
      queue.splice(queue.indexOf(job), 1);
      run(job);
    }
  }

  async function run(job) {
    running.add(job);
    try {
      const { bitmap, broken } = await painter.call('draw', job.key, job.n, job.width, job.height);
      if (job.done) bitmap.close();
      else job.finish('resolve', { canvas: bitmap, width: bitmap.width, height: bitmap.height, broken });
    } catch (err) {
      job.finish('reject', err);
    }
    running.delete(job);
    next();
  }

  let drawings = 0;

  /**
   * canvas is an ImageBitmap: draw it, then call its close() to free the memory at once.
   * broken: the PDF has no readable page here, the picture is white paper.
   */
  function draw(n, { height, priority = 1, signal } = {}) {
    if (!Number.isInteger(n) || n < 1 || n > info.numPages || !(height > 0)) return Promise.reject(problem('bad_request', 'No such page.'));
    if (gone || signal?.aborted) return Promise.reject(abortError());
    const shape = info.size.w / info.size.h;
    const h = Math.max(1, Math.round(Math.min(height, MAX_HEIGHT, Math.sqrt(MAX_PIXELS / shape))));
    return new Promise((resolve, reject) => {
      const job = {
        key: ++drawings, n, height: h, width: Math.max(1, Math.round(h * shape)), priority, done: false,
        finish(how, value) {
          if (job.done) return;
          job.done = true;
          signal?.removeEventListener('abort', job.abort);
          (how === 'resolve' ? resolve : reject)(value);
        },
        abort() {
          const i = queue.indexOf(job);
          if (i >= 0) queue.splice(i, 1);
          else if (running.has(job) && !gone) painter.call('cancel', job.key).catch(() => {});
          job.finish('reject', abortError());
        },
      };
      signal?.addEventListener('abort', job.abort, { once: true });
      queue.push(job);
      next();
    });
  }

  // ----- text -----
  const texts = new Map();

  function text(n) {
    if (!Number.isInteger(n) || n < 1 || n > info.numPages) return Promise.reject(problem('bad_request', 'No such page.'));
    if (gone) return Promise.reject(abortError());
    let t = texts.get(n);
    if (t) texts.delete(n); // the last one used goes to the end
    t ??= painter.call('text', n).then((r) => {
      if (!r.exact) texts.delete(n); // the fonts were not there yet: measure again next time
      return r.text;
    }, (err) => { texts.delete(n); throw err; });
    texts.set(n, t);
    if (texts.size > TEXTS_KEPT) texts.delete(texts.keys().next().value);
    return t;
  }

  // ----- search: over the text saved when the PDF was added -----
  let saved = null;
  const savedPages = () => (saved ??= ask('pages', id).then((pages) => pages.map((p) => ({ n: p.n, text: p.text || '', form: null })),
    (err) => { saved = null; throw err; }));

  /** index counts the hits of a page from 0. To find the hit on the page: placeOfHit(await text(page), query, hit). */
  async function search(query, { signal, limit = 500 } = {}) {
    const q = queryForm(query);
    const hits = [];
    const pages = q ? await savedPages() : [];
    let since = performance.now();
    for (const p of pages) {
      if (performance.now() - since > 8) { await scheduler.yield(); since = performance.now(); }
      if (gone || signal?.aborted) throw abortError();
      p.form ??= searchForm(p.text);
      if (!p.form.includes(q)) continue;
      findAll(p.text, query).slice(0, limit - hits.length).forEach(([from, to], index) => {
        hits.push({ page: p.n, index, ...snippet(p.text, from, to) });
      });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  let contents = null;

  return {
    id, title, numPages: info.numPages, size: info.size, draw, text, search,
    outline: () => (contents ??= painter.call('outline')),
    /** false for a scan: there is nothing to search or to select. */
    hasText: async () => (await savedPages()).some((p) => /\S/.test(p.text)),
    destroy() {
      if (gone) return gone;
      const reason = abortError();
      gone = Promise.resolve(close(reason));
      for (const job of [...queue, ...running]) job.finish('reject', reason);
      queue.length = 0;
      texts.clear();
      saved = null;
      return gone;
    },
  };
}

// ---------- painter ----------

function listen() {
  const asked = new Map();
  let last = 0;
  const painter = createPainter((name, ...args) => new Promise((resolve, reject) => {
    asked.set(++last, { resolve, reject });
    postMessage({ ask: name, id: last, args });
  }));
  self.onmessage = async ({ data }) => {
    if (data.answer) {
      const a = asked.get(data.answer);
      asked.delete(data.answer);
      if (data.error) a.reject(problem(data.code, data.error)); else a.resolve(data.value);
      return;
    }
    try {
      const value = await painter[data.call](...data.args);
      postMessage({ id: data.id, value }, value?.bitmap ? [value.bitmap] : []);
    } catch (err) {
      postMessage({ id: data.id, error: err.message || String(err), code: err.code || 'failed' });
    }
  };
  postMessage({ ready: true });
}

const LIBRARY = new URL('../vendor/pdfjs/', import.meta.url).href;
const PIECE = 65536; // small pieces, so that a book of 300 MB opens after reading a few of them
const MAX_READ = MB; // pdf-source.js gives no more at once
const CACHE = 64 * MB; // decoded pictures of pages that may be drawn again
const REST = 3000;

// The same choices as in pdf.js's own drawing worker (pdf.renderer.mjs): plain canvases, and no SVG filters, which
// need a document. pdf.js then works out soft masks and colour curves by itself.
class Canvases {
  create(width, height) {
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  reset(entry, width, height) { entry.canvas.width = width; entry.canvas.height = height; }
  destroy(entry) { entry.canvas.width = entry.canvas.height = 0; entry.canvas = entry.context = null; }
  getNoAlphaContext(canvas) { return canvas.getContext('2d', { alpha: false, willReadFrequently: true }); }
}
class Filters {
  addFilter() { return 'none'; }
  addHCMFilter() { return 'none'; }
  addAlphaFilter() { return 'none'; }
  addLuminosityFilter() { return 'none'; }
  addKnockoutFilter() { return 'none'; }
  addHighlightHCMFilter() { return 'none'; }
  destroy() {}
}
const FATAL = ['missing', 'closed', 'failed'];
const FOLDERS = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

function createPainter(ask) {
  let doc = null;
  let size = null;
  const lost = Promise.withResolvers(); // fails when the file can not be read any more, or the parser has died
  lost.promise.catch(() => {});
  const orLost = (promise) => Promise.race([promise, lost.promise]);

  async function readRange(begin, end) {
    if (end - begin <= MAX_READ) return ask('read', begin, end);
    const whole = new Uint8Array(end - begin);
    for (let at = begin; at < end; at += MAX_READ) whole.set(await ask('read', at, Math.min(end, at + MAX_READ)), at - begin);
    return whole;
  }

  async function startParser() {
    const start = codeUrl();
    const port = new Worker(start, { type: 'module', name: 'pdf-parser' });
    await new Promise((resolve, reject) => {
      port.addEventListener('message', resolve, { once: true });
      port.addEventListener('error', (e) => {
        const err = problem('failed', 'The PDF reader stopped: ' + e.message);
        reject(err);
        lost.reject(err);
      });
    });
    URL.revokeObjectURL(start);
    return port;
  }

  async function open(length) {
    const [pdfjs, port] = await Promise.all([import(LIBRARY + 'pdf.min.mjs'), startParser()]);
    class Pieces extends pdfjs.PDFDataRangeTransport {
      requestDataRange(begin, end) { readRange(begin, end).then((bytes) => this.onDataRange(begin, bytes), lost.reject); }
    }
    class Assets { fetch({ kind, filename }) { return ask('asset', FOLDERS[kind], filename); } }
    const task = pdfjs.getDocument({
      range: new Pieces(length, null), rangeChunkSize: PIECE, disableStream: true, disableAutoFetch: true, worker: new pdfjs.PDFWorker({ port }),
      ownerDocument: { fonts: self.fonts }, CanvasFactory: Canvases, FilterFactory: Filters,
      BinaryDataFactory: Assets, useWorkerFetch: false, cMapUrl: 'cmaps/', standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/',
      useSystemFonts: true, isOffscreenCanvasSupported: true, isImageDecoderSupported: true, verbosity: 0,
    });
    try {
      doc = await orLost(task.promise);
    } catch (err) {
      if (err.name === 'PasswordException') throw problem('password', 'This PDF is protected with a password.');
      if (FATAL.includes(err.code)) throw err;
      throw problem('damaged', 'This file could not be read as a PDF. It may be damaged.');
    }
    size = await orLost(findPaper());
    return { numPages: doc.numPages, size };
  }

  /**
   * The most common page shape, scaled to points of a real book. Looking at a page of a 300 MB file means a dozen reads,
   * so a long book is judged by a few pages, and by more only when those differ.
   */
  async function findPaper() {
    const n = doc.numPages;
    const spread = (count) => Array.from({ length: count }, (_, i) => 1 + Math.floor((i * n) / count));
    let shapes = await shapesOf(n > 40 ? [2, 3, ...spread(6)] : spread(n));
    const most = (list) => list.reduce((a, b) => (b.count > a.count ? b : a));
    if (n > 40 && (!shapes.length || most(shapes).count < 6)) shapes = await shapesOf(spread(40));
    if (!shapes.length) return { w: 595, h: 842 };
    const { w, h } = most([...most(shapes).sizes.values()]);
    // some scans count pixels as points, which would make a book as big as a table: give those the area of A4
    const k = Math.max(w, h) > 1300 || Math.max(w, h) < 250 ? Math.sqrt((595 * 842) / (w * h)) : 1;
    return { w: w * k, h: h * k };
  }

  async function shapesOf(numbers) {
    const shapes = [];
    for (const p of await Promise.allSettled(numbers.map((n) => doc.getPage(n)))) {
      if (p.status === 'rejected') continue;
      const { width: w, height: h } = p.value.getViewport({ scale: 1 });
      let like = shapes.find((s) => Math.abs(Math.log((s.w / s.h) / (w / h))) < 0.03);
      if (!like) shapes.push(like = { w, h, count: 0, sizes: new Map() });
      like.count++;
      const key = `${Math.round(w)} ${Math.round(h)}`;
      if (!like.sizes.has(key)) like.sizes.set(key, { w, h, count: 0 });
      like.sizes.get(key).count++;
    }
    return shapes;
  }

  /** How a page lies on the paper: as large as possible, in the middle. In points of the paper. */
  function placeOf(page) {
    const { width, height } = page.getViewport({ scale: 1 });
    // pages of a scan differ by a hair: stretch those, or they would get white strips along their edges
    if (Math.abs(Math.log((width / height) / (size.w / size.h))) < 0.03) {
      return { scale: size.h / height, wide: (size.w / width) / (size.h / height), x: 0, y: 0, w: size.w, h: size.h };
    }
    const scale = Math.min(size.w / width, size.h / height);
    const w = width * scale;
    const h = height * scale;
    return { scale, wide: 1, x: (size.w - w) / 2, y: (size.h - h) / 2, w, h };
  }

  // ----- drawing -----
  const tasks = new Map(); // key -> { n, task }
  const stopped = new Set(); // keys cancelled before pdf.js began
  const kept = new Map(); // n -> { page, bytes }, oldest first: pages pdf.js can draw again without reading them again
  let drawnSince = 0;
  let resting = null;
  let timer = null;
  let reading = 0;

  async function draw(key, n, width, height) {
    clearTimeout(timer);
    tasks.set(key, { n, task: null });
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    let page = null;
    let broken = false;
    try {
      await resting;
      page = await orLost(doc.getPage(n));
      if (stopped.has(key)) throw problem('cancelled', 'cancelled');
      const place = placeOf(page);
      const k = height / size.h;
      const x = Math.round(place.x * k);
      const y = Math.round(place.y * k);
      if (x || y) { // what lies beyond the edge of a smaller page must not show on the paper around it
        ctx.beginPath();
        ctx.rect(x, y, Math.ceil(place.w * k), Math.ceil(place.h * k));
        ctx.clip();
      }
      const viewport = page.getViewport({ scale: place.scale * k, offsetX: x, offsetY: y });
      const task = page.render({ canvas, viewport, transform: place.wide === 1 ? null : [place.wide, 0, 0, 1, 0, 0] });
      tasks.set(key, { n, task });
      await orLost(task.promise);
    } catch (err) {
      if (stopped.has(key)) throw problem('cancelled', 'cancelled');
      if (FATAL.includes(err.code)) throw err;
      broken = true;
    } finally {
      tasks.delete(key);
      stopped.delete(key);
      if (page) keep(n, page);
      timer = setTimeout(rest, REST);
    }
    return { bitmap: canvas.transferToImageBitmap(), broken };
  }

  function cancel(key) {
    if (!tasks.has(key)) return;
    stopped.add(key);
    tasks.get(key).task?.cancel();
  }

  function keep(n, page) {
    let bytes = 0;
    for (const [, o] of page.objs) bytes += o?.bitmap ? o.bitmap.width * o.bitmap.height * 4 : o?.data?.byteLength || 0;
    kept.delete(n);
    kept.set(n, { page, bytes });
    drawnSince++;
    forget(2); // the two pages of an opening are often drawn again at once, sharper
  }

  /** Frees the pages that were drawn longest ago. The last `least` stay, whatever their size. */
  function forget(least) {
    let total = 0;
    for (const k of kept.values()) total += k.bytes;
    for (const [n, k] of kept) {
      if (kept.size <= least || (kept.size <= 6 && total <= CACHE)) return;
      if ([...tasks.values()].some((t) => t.n === n) || !k.page.cleanup()) continue;
      kept.delete(n);
      total -= k.bytes;
    }
  }

  /** Nothing to do for a while: give back what a long walk through the book has piled up (fonts, shared pictures). */
  async function rest() {
    if (tasks.size || resting) return;
    if (reading) { timer = setTimeout(rest, REST); return; }
    forget(0);
    if (drawnSince < 24) return;
    drawnSince = 0;
    kept.clear();
    resting = doc.cleanup().catch(() => {}).finally(() => { resting = null; widths.clear(); });
  }

  // ----- text -----
  const ruler = new OffscreenCanvas(1, 1).getContext('2d');
  const widths = new Map(); // font family -> Map(character -> width)

  async function text(n) {
    reading++;
    try {
      await resting;
      return await readText(n);
    } finally {
      reading--;
    }
  }

  async function readText(n) {
    const page = await orLost(doc.getPage(n));
    const content = await orLost(page.getTextContent());
    const place = placeOf(page);
    let exact = true;
    // Fonts arrive when a page is drawn. Before that a font of the same kind (serif, sans-serif) has to do.
    function familyOf(font, kind) {
      if (!page.commonObjs.has(font)) { exact = false; return kind || 'serif'; }
      const f = page.commonObjs.get(font);
      const name = f.systemFontInfo?.loadedName || f.loadedName;
      return name && !f.isType3Font && (f.systemFontInfo || !f.missingFile) ? `"${name}", ${kind || 'serif'}` : kind || 'serif';
    }
    function measure(font, string, kind) {
      const family = familyOf(font, kind);
      if (!widths.has(family)) widths.set(family, new Map());
      const known = widths.get(family);
      ruler.font = `200px ${family}`;
      return Array.from({ length: string.length }, (_, i) => {
        const c = string[i];
        if (!known.has(c)) known.set(c, ruler.measureText(c).width / 200);
        return known.get(c);
      });
    }
    const [a, b, c, d, e, f] = page.getViewport({ scale: place.scale, offsetX: place.x, offsetY: place.y }).transform;
    const matrix = [a * place.wide, b, c * place.wide, d, e * place.wide, f];
    return { text: pageText(content, { page: n, matrix, w: size.w, h: size.h, measure }), exact };
  }

  // ----- contents -----
  async function outline() {
    const numbers = new Map(); // "12R" -> Promise of the page number
    async function numberOf(dest) {
      const to = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      const target = Array.isArray(to) ? to[0] : null;
      if (Number.isInteger(target)) return target + 1;
      if (!target || typeof target !== 'object') return null;
      const key = `${target.num}R${target.gen}`;
      if (!numbers.has(key)) numbers.set(key, doc.getPageIndex(target).then((i) => i + 1));
      return numbers.get(key);
    }
    async function read(items, depth) {
      const out = await Promise.all((items || []).map(async (item) => {
        const [page, inside] = await Promise.all([numberOf(item.dest).catch(() => null), depth < 8 ? read(item.items, depth + 1) : []]);
        const title = String(item.title || '').replace(/[\s\u0000-\u001f]+/g, ' ').trim();
        const at = page >= 1 && page <= doc.numPages ? page : inside[0]?.page;
        return title && at ? { title, page: at, items: inside } : null;
      }));
      return out.filter(Boolean);
    }
    return orLost(read(await orLost(doc.getOutline()), 0).catch(() => []));
  }

  return { open, draw, cancel, text, outline };
}

// ---------- parser: the worker of pdf.js itself ----------

// pdf.js decodes JPEG pictures with Chromium's ImageDecoder. That keeps up to 512 MB of shared memory, even after the
// book is closed. createImageBitmap() is as quick and frees everything, so pdf.js gets it under the same name.
class PictureDecoder {
  static async isTypeSupported(type) { return type === 'image/jpeg' || type === 'image/bmp'; }
  constructor({ data, type, desiredWidth: resizeWidth, desiredHeight: resizeHeight }) {
    const size = resizeWidth && resizeHeight ? { resizeWidth, resizeHeight, resizeQuality: 'medium' } : {};
    this.image = createImageBitmap(new Blob([data], { type }), { imageOrientation: 'none', ...size });
  }
  async decode() { return { image: await this.image }; }
  close() {}
}

const inWorker = typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope;
if (inWorker && self.name === 'pdf-painter') listen();
if (inWorker && self.name === 'pdf-parser') {
  self.ImageDecoder = PictureDecoder;
  await import(LIBRARY + 'pdf.worker.min.mjs');
}
