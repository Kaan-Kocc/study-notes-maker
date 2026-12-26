/* global coverFace, coverBack, spineEl, bookSize, t, h, S */
// Covers, spines and notebook pages as pictures, for the 3D view.
// The browser draws the app's own HTML inside an SVG picture, so a book looks the same in 3D and flat.
// An SVG picture cannot load anything: the style rules and fonts it needs are written into it.

/* ---------- reading the app's own style sheets and fonts ---------- */
const files = new Map(); // name -> promise of its text (style sheet) or data URL (font)
// The window itself may not read files (connect-src 'none'): the main process gives these, and nothing else.
function readOwn(name) {
  if (!files.has(name)) {
    files.set(name, window.api.ownFile(name).then((r) => {
      if (r.ok) return r.value;
      files.delete(name);
      throw new Error(`Could not read ${name}: ${r.error}`);
    }));
  }
  return files.get(name);
}

/* ---------- style rules ---------- */
const NEVER = /:(?:hover|focus|focus-visible|focus-within|active|disabled|checked)\b/; // a picture is never in these states

// Cuts a style sheet into [selector, body]. Texts in quotes are skipped: data URLs may hold any character.
function cutRules(css) {
  const out = [];
  let start = 0; let open = 0; let depth = 0;
  for (const m of css.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[{}]/g)) {
    if (m[0] === '{') { if (!depth++) open = m.index; }
    if (m[0] === '}' && !--depth) { out.push([css.slice(start, open).trim(), css.slice(open + 1, m.index)]); start = m.index + 1; }
  }
  return out;
}

// The tags and classes a selector asks for: '.cv > span' -> ['.cv', 'span']
function namesIn(selector) {
  return selector.replace(/\[[^\]]*\]|::?[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?/g, ' ').match(/[.#]?-?[A-Za-z_][\w-]*/g) || [];
}

function readFace(body, folder) {
  const get = (p) => (new RegExp(`(?:^|[;\\s])${p}\\s*:\\s*([^;]+)`).exec(body) || ['', ''])[1].trim();
  const weight = (get('font-weight') || '400').replace('normal', '400').replace('bold', '700');
  const range = get('unicode-range');
  const file = /url\(["']?([^"')]+\.woff2)/.exec(body);
  return file && {
    family: get('font-family').replace(/["']/g, ''),
    file: folder + file[1],
    style: get('font-style') || 'normal',
    weight,
    from: +weight.split(' ')[0],
    to: +weight.split(' ').pop(),
    range,
    codes: (range || 'U+0-10FFFF').split(',').map((r) => r.trim().slice(2).split('-')).map(([a, b]) => [parseInt(a, 16), parseInt(b || a, 16)]),
  };
}

let sheets = null; // { rules: [{ parts: [{ selector, names }], body }], faces }
function readSheets() {
  sheets ||= (async () => {
    const base = new URL('../', import.meta.url).href;
    const names = [...document.styleSheets].map((s) => s.href || '').filter((u) => u.startsWith(base)).map((u) => u.slice(base.length));
    const texts = await Promise.all(names.map(readOwn));
    const rules = []; const faces = [];
    const add = (css, folder) => {
      for (const [selector, body] of cutRules(css)) {
        if (selector.startsWith('@font-face')) { const f = readFace(body, folder); if (f) faces.push(f); continue; }
        if (selector.startsWith('@media')) { if (window.matchMedia(selector.slice(6).trim()).matches) add(body, folder); continue; }
        if (selector.startsWith('@')) continue; // movement and window widths mean nothing in a picture
        const parts = selector.split(/,(?![^(]*\))/).map((s) => ({ selector: s.trim(), names: namesIn(s) }))
          .filter((p) => !NEVER.test(p.selector) && !(p.selector.startsWith(':root') && !p.names.length)); // variables: see below
        if (parts.length) rules.push({ parts, body: body.trim() });
      }
    };
    texts.forEach((css, i) => add(css.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\/\*[\s\S]*?\*\//g, '$1'), names[i].replace(/[^/]*$/, '')));
    return { rules, faces };
  })().catch((e) => { sheets = null; throw e; });
  return sheets;
}

const ruleTexts = new Map(); // which tags and classes there are -> the rules that can touch them
function rulesFor(box, rules) {
  const have = new Set();
  for (const el of [box, ...box.querySelectorAll('*')]) { have.add(el.localName); for (const c of el.classList) have.add('.' + c); }
  const key = [...have].sort().join(' ');
  if (ruleTexts.has(key)) return ruleTexts.get(key);
  let css = '';
  for (const { parts, body } of rules) {
    const fit = parts.filter((p) => p.names.every((n) => have.has(n)));
    if (fit.length) css += `${fit.map((p) => p.selector).join(',')}{${body}}\n`;
  }
  if (ruleTexts.size > 100) ruleTexts.clear();
  ruleTexts.set(key, css);
  return css;
}

// Colours and textures come from variables on the root element: their values for the theme of this moment.
function variablesFor(css) {
  const root = getComputedStyle(document.documentElement);
  let out = '';
  for (const name of new Set(Array.from(css.matchAll(/var\(\s*(--[\w-]+)/g), (m) => m[1]))) {
    const value = root.getPropertyValue(name);
    if (value) out += `${name}:${value};`;
  }
  return out;
}

// The font files that the texts in this element are really written with.
function facesFor(box, faces) {
  const texts = new Map(); // how it is written -> characters
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = walk.currentNode.data;
    if (!text.trim()) continue;
    const s = getComputedStyle(walk.currentNode.parentElement);
    const key = [s.fontFamily, s.fontWeight, s.fontStyle].join('|');
    if (!texts.has(key)) texts.set(key, new Set());
    const set = texts.get(key);
    for (const c of text + text.toLocaleUpperCase(document.documentElement.lang || 'en')) set.add(c.codePointAt(0));
  }
  const used = new Set();
  for (const [key, codes] of texts) {
    const [families, weight, style] = key.split('|');
    const lists = families.split(',').map((f) => f.trim().replace(/["']/g, '')).map((f) => faces.filter((x) => x.family === f)).filter((l) => l.length);
    const far = (f) => (f.style === style ? 0 : 1000) + Math.max(0, f.from - weight, weight - f.to);
    for (const code of codes) {
      for (const list of lists) {
        const best = list.filter((f) => f.codes.some(([a, b]) => code >= a && code <= b)).sort((a, b) => far(a) - far(b))[0];
        if (best) { used.add(best); break; }
      }
    }
  }
  return [...used];
}

async function faceRule(f) {
  const range = f.range ? `unicode-range:${f.range};` : '';
  const file = await readOwn(f.file);
  return `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};${range}src:url(${file})}\n`;
}

/* ---------- taking turns ---------- */
// Work is cut into steps of a few milliseconds, so the window can draw and answer in between.
// The step with the lowest priority number goes first, and older work before newer work.
const steps = []; // { job: { priority, signal, order }, resolve, reject }
let planned = false;
let held = false;
let count = 0;
function nextStep() {
  const before = (a, b) => a.job.priority - b.job.priority || a.job.order - b.job.order;
  return steps.filter((s) => !held || s.job.priority < 1).sort(before)[0];
}
function plan() {
  const next = nextStep();
  planned = !!next;
  if (!next) return;
  scheduler.postTask(() => {
    const step = nextStep();
    if (step) {
      steps.splice(steps.indexOf(step), 1);
      const { signal } = step.job;
      if (signal && signal.aborted) step.reject(signal.reason); else step.resolve();
    }
    plan();
  }, { priority: next.job.priority > 1 ? 'background' : 'user-visible' });
}
function myTurn(job) {
  return new Promise((resolve, reject) => {
    steps.push({ job, resolve, reject });
    if (!planned) plan();
  });
}
/** Work that waits already is wanted sooner now. */
export function hurry(job, priority) {
  job.priority = Math.min(job.priority ?? priority, priority);
  for (const s of steps) if (s.job.order === job.order) s.job.priority = Math.min(s.job.priority, priority); // its pictures too
  if (!planned) plan();
}
/** true while something moves on the screen (a page turns, a book flies): then only work of priority 0 goes on. */
export function holdPictures(on) {
  held = on;
  if (!planned) plan();
}

/* ---------- from element to picture ---------- */
// Elements are laid out in a room that nobody sees, with the live styles of the app.
let room = null;
const GAP = 4;
/**
 * Puts things ({ el, w, h, cls, host }) next to each other, each in a box of w x h px, runs `look(base)` while
 * their sizes can be measured, and takes them out again.
 */
export function measured(things, look) {
  if (!room || !room.isConnected) {
    room = document.createElement('div');
    room.setAttribute('aria-hidden', 'true');
    room.style.cssText = 'position:fixed;left:-30000px;top:0;width:9000px;height:4000px;contain:strict;visibility:hidden;pointer-events:none';
    document.body.append(room);
  }
  const base = document.createElement('div');
  let x = 0;
  for (const thing of things) {
    // cqw units on a cover itself count from the box around it: about two covers wide, like the open notebook
    const holder = document.createElement('div');
    holder.style.cssText = `position:absolute;left:${x}px;top:0;width:${thing.host || 2 * thing.w}px;height:${thing.h}px;container-type:inline-size`;
    const box = document.createElement('div');
    box.className = thing.cls || '';
    box.style.cssText = `position:absolute;left:0;top:0;width:${thing.w}px;height:${thing.h}px;overflow:hidden`;
    box.append(thing.el);
    holder.append(box);
    base.append(holder);
    thing.x = x;
    x += thing.w + GAP;
  }
  base.style.cssText = `position:relative;width:${x}px;height:${Math.max(...things.map((o) => o.h))}px;line-height:normal`;
  room.append(base);
  try { return look(base); } finally { base.remove(); }
}

const BAD_IN_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g; // eslint-disable-line no-control-regex

/**
 * Gets things ({ el, w, h, cls, host, css, fit }) ready to be drawn at any size, together in one SVG picture.
 * fit(el): last changes while its sizes can be measured. job: { priority, signal }; the priority may change while it waits.
 * Returns { draw(thing, scale, { priority, signal }) -> Promise<canvas>, drop() }.
 */
export async function prepare(things, job = {}) {
  job.priority ??= 1;
  job.order = ++count;
  const { rules, faces } = await readSheets();
  await myTurn(job);
  const root = document.documentElement;
  const zoom = window.devicePixelRatio; // text breaks its lines the way it does in this window
  const made = measured(things, (base) => {
    for (const thing of things) if (thing.fit) thing.fit(thing.el);
    const used = facesFor(base, faces);
    const rule = rulesFor(base, rules) + [...new Set(things.map((o) => o.css || ''))].join('');
    const [w, high] = [parseFloat(base.style.width), parseFloat(base.style.height)];
    const body = getComputedStyle(document.body);
    base.style.cssText += `;zoom:${zoom};font:${body.fontWeight} ${body.fontSize}/normal ${body.fontFamily};color:${body.color}`;
    return { used, rule, w, high, html: new XMLSerializer().serializeToString(base) };
  });
  const fonts = await Promise.all(made.used.map(faceRule));
  await myTurn(job);
  const wobble = /\b(?:nb|cv)-/.test(made.html) ? new XMLSerializer().serializeToString(document.getElementById('wobble')) : '';
  const [vw, vh] = [made.w * zoom, made.high * zoom];
  const style = `${fonts.join('')}:root{${variablesFor(made.rule + made.html)}}\n${made.rule}`;
  const size = `width="${Math.round(vw)}" height="${Math.round(vh)}" viewBox="0 0 ${vw} ${vh}" preserveAspectRatio="none"`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${size} lang="${root.lang}" data-theme="${root.dataset.theme || 'light'}">`
    + `<style><![CDATA[${style}]]></style>${wobble}<foreignObject width="${vw}" height="${vh}">${made.html}</foreignObject></svg>`;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + svg.replace(BAD_IN_XML, '').replace(/[%#\n\r\t]/g, encodeURIComponent);
  await img.decode();
  return {
    draw(thing, scale, when = {}) {
      const [kx, ky] = [img.naturalWidth / made.w, img.naturalHeight / made.high];
      const from = { x: thing.x * kx, w: thing.w * kx, h: thing.h * ky };
      const px = (length) => Math.max(1, Math.round(length * scale));
      return drawPicture(img, from, px(thing.w), px(thing.h), { priority: job.priority, signal: job.signal, ...when, order: job.order });
    },
    drop() { img.src = ''; },
  };
}

// Draws the picture in bands of a few milliseconds each. The canvas lives in ordinary memory: many small
// pictures would fill the graphics chip, and they must outlive it if it fails.
async function drawPicture(img, from, W, H, job) {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let rows = Math.max(24, Math.round(60000 / W));
  for (let y = 0; y < H; ) {
    await myTurn(job);
    const n = Math.min(rows, H - y);
    const t0 = performance.now();
    ctx.drawImage(img, from.x, (y / H) * from.h, from.w, (n / H) * from.h, 0, y, W, n);
    ctx.getImageData(0, y, 1, 1); // draw it now, not everything at once later
    const ms = performance.now() - t0;
    rows = Math.max(16, Math.round(n * Math.min(1.5, Math.max(0.3, 5 / ms)))); // slowly up: a sticker costs more than plain paper
    y += n;
  }
  return canvas;
}

// Covers and spines come in numbers. Several share one SVG picture, a tray: the fonts in it are read once for all.
// That is faster, and the browser keeps the memory of every font it has read for a long time.
const orders = [];
let serving = null; // the job of the tray that is being filled
async function serve() {
  serving = {};
  await null; // whoever asks for many pictures asks for them in one go: let them all arrive
  while (orders.length) {
    orders.sort((a, b) => a.priority - b.priority);
    const tray = [];
    let left = 1;
    while (orders.length && orders[0].share <= left + 0.001 && orders[0].priority === (tray[0] || orders[0]).priority) {
      const next = orders.shift();
      if (next.signal && next.signal.aborted) { next.reject(next.signal.reason); continue; }
      tray.push(next);
      left -= next.share;
    }
    if (tray.length) await fill(tray);
  }
  serving = null;
}
async function fill(tray) {
  serving = { priority: Math.min(tray[0].priority, ...orders.map((o) => o.priority)) };
  let made;
  try { made = await prepare(tray, serving); } catch (e) {
    if (tray.length === 1) { tray[0].reject(e); return; }
    for (const one of tray) await fill([one]); // one that cannot be drawn must not spoil the others
    return;
  }
  for (const o of tray) await made.draw(o, o.scale, { signal: o.signal, priority: serving.priority }).then(o.resolve, o.reject);
  made.drop();
}

/**
 * A picture of any element of the app, w x h px large, drawn `scale` times as large.
 * options: w, h, cls (classes of the box around it), host (width of the box that cqw units count from), css (more rules),
 * fit(el), share (how much of a tray it takes: 1 = alone), priority, signal.
 */
export function elementPicture(el, { scale = 1, share = 1, priority = 1, signal = null, ...thing }) {
  return new Promise((resolve, reject) => {
    orders.push({ ...thing, el, scale, share, priority, signal, resolve, reject });
    if (!serving) serve();
    else hurry(serving, priority); // something urgent waits behind this tray
  });
}

/* ---------- covers and spines ---------- */
// The corners stay square: the shape of the 3D book cuts them.
const SQUARE = '.cv,.cv-flip,.bk-body{border-radius:0!important}.bk-body{transition:none!important}.bk-status{animation:none!important}';
const COVER = { w: 518, h: 720 }; // the notebook in a window of ordinary size
const MINI = { w: 150, h: 200 }; // a notebook that stands face-out on the shelf

/** The front cover, as on the open notebook. mini: with the larger letters it has on the shelf. */
export function frontPicture(doc, { height, mini = false, ...when }) {
  const { from, to } = (doc.notes && doc.notes.settings) || { from: 1, to: doc.numPages };
  const day = { day: 'numeric', month: 'long', year: 'numeric' };
  const date = doc.addedAt ? new Date(doc.addedAt).toLocaleDateString(S.lang === 'tr' ? 'tr-TR' : undefined, day) : '';
  const el = mini ? coverFace(doc.id, doc.name, { cls: 'cv-mini' }) : coverFace(doc.id, doc.name, {
    cls: 'nb-page nb-cover',
    sub: t('coverPages', { from, to }),
    foot: h('div', { class: 'nb-cover-foot' }, 'Study Notes Maker', h('small', null, date)),
  });
  const size = mini ? MINI : COVER;
  return elementPicture(el, { ...size, scale: height / size.h, css: SQUARE, share: 1 / 2, ...when });
}

/** The back cover. */
export function backPicture(doc, { height, ...when }) {
  return elementPicture(coverBack(doc.id), { ...COVER, scale: height / COVER.h, css: SQUARE, share: 1 / 3, ...when });
}

/** The spine with the whole name on it, in the proportions of bookSize(doc). */
export function spinePicture(doc, { height, ...when }) {
  const size = bookSize(doc);
  const el = spineEl(doc, [], null);
  el.querySelector('.bk-peek').remove();
  return elementPicture(el, { ...size, scale: height / size.h, css: SQUARE, fit: fitName, share: 1 / 4, ...when });
}

// The flat shelf cuts a long name with "..." and shows it when the mouse is over the notebook.
// Here the letters get smaller, or the name goes on in a second or third line.
function fitName(spine) {
  const name = spine.querySelector('.bk-name');
  if (name.scrollHeight <= name.clientHeight + 1) return;
  const body = spine.querySelector('.bk-body');
  const sticker = spine.querySelector('.bk-sticker');
  const end = sticker ? sticker.offsetTop - 2 : body.clientHeight * (spine.classList.contains('cv-leather') ? 0.87 : 0.95);
  const size = parseFloat(getComputedStyle(name).fontSize);
  const fits = () => name.scrollHeight <= name.clientHeight + 1 && name.offsetWidth <= body.clientWidth - 2;
  const shrink = (to) => {
    for (let px = size; px >= to; px -= 0.5) { name.style.fontSize = px + 'px'; if (fits()) return true; }
    return false;
  };
  Object.assign(name.style, { maxHeight: end - name.offsetTop + 'px', textOverflow: 'clip' });
  if (shrink(size * 0.8)) return;
  Object.assign(name.style, { whiteSpace: 'normal', textWrap: 'balance', textAlign: 'center', lineHeight: '1' });
  if (parseFloat(getComputedStyle(name).borderTopLeftRadius) > 12) name.style.borderRadius = '12px'; // a round label would cut the corners of the text
  // a dash stays at the end of its line; file names have no spaces and may break after _ - and .
  const breaks = (text) => text.replace(/ ([-\u2013\u2014]) /g, '\u00a0$1 ').replace(/[_.-](?=\w)/g, '$&\u200b');
  const words = name.textContent.split(/\s+/);
  name.textContent = breaks(words.join(' '));
  if (!shrink(9)) {
    name.style.overflowWrap = 'anywhere'; // last of all: inside a word, or without the last words
    if (!shrink(8)) while (words.length > 1 && !fits()) { words.pop(); name.textContent = breaks(words.join(' ')) + '\u2026'; }
  }
  // the label ends where the longest line ends
  const lines = document.createRange();
  lines.selectNodeContents(name);
  const s = getComputedStyle(name);
  const edges = parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) + name.offsetHeight - name.clientHeight;
  name.style.height = Math.ceil(Math.max(...Array.from(lines.getClientRects(), (r) => r.height)) + edges) + 1 + 'px';
  if (!fits()) name.style.height = '';
}
