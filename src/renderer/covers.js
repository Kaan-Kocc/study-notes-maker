/* global h, t, S */
'use strict';
// Hand-made looking notebook covers, stickers, doodles and the wooden bookcase.
// Every notebook gets its own look, picked from its id, so it stays the same every time.
// Everything is drawn here with CSS and inline SVG: no pictures, nothing from the internet.

/* ---------- a small seeded random generator ---------- */
function hashStr(s) {
  let x = 2166136261;
  for (const c of String(s)) { x ^= c.charCodeAt(0); x = Math.imul(x, 16777619) >>> 0; }
  return x >>> 0;
}
function rng(seed) {
  let a = typeof seed === 'number' ? seed : hashStr(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t2 = a;
    t2 = Math.imul(t2 ^ (t2 >>> 15), t2 | 1);
    t2 ^= t2 + Math.imul(t2 ^ (t2 >>> 7), t2 | 61);
    return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length) % arr.length];
const between = (r, a, b) => a + (b - a) * r();
function shuffle(r, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/* ---------- the cover kinds ---------- */
const COVER_KINDS = {
  kraft: { colors: ['#c99d6c', '#b98a5b', '#d4ae80', '#bf9467'], stickers: [1, 2], doodles: [2, 4], coffee: 0.5 },
  compo: { colors: ['#17171b', '#1c2a4d', '#5b1e27', '#1d3a2b', '#3b2a50'], stickers: [1, 2], doodles: [1, 3], coffee: 0.35 },
  leather: { colors: ['#6e2430', '#244a3a', '#1f3150', '#8a4b22', '#40304f', '#5c3a25'], stickers: [0, 1], doodles: [0, 0], coffee: 0 },
  dots: { colors: ['#ffd3de', '#cfe6ff', '#d7f2cf', '#fff0b3', '#e5dbff', '#ffdcc4'], stickers: [3, 4], doodles: [1, 2], coffee: 0 },
  canvas: { colors: ['#8ea889', '#d1a23a', '#c57a84', '#4f6d8f', '#a8876b', '#6c8f8b'], stickers: [1, 2], doodles: [1, 2], coffee: 0.3 },
  spiral: { colors: ['#ff6b5b', '#25b0a0', '#ffad1f', '#5b7cfa', '#e85d9c', '#73c466'], stickers: [2, 3], doodles: [1, 3], coffee: 0.15 },
  grid: { colors: ['#f4f0e4', '#e8f1f8', '#fbede4', '#edf5e8'], stickers: [1, 3], doodles: [2, 4], coffee: 0.4 },
  riso: { colors: ['#ff48b0|#0078bf', '#ffe14a|#ff6c2f', '#00a95c|#ff48b0', '#0078bf|#ffe14a', '#ff6c2f|#3fb7d9', '#7b5cd6|#ffb000'], stickers: [0, 1], doodles: [0, 1], coffee: 0 },
};
const KIND_ORDER = ['kraft', 'compo', 'dots', 'leather', 'spiral', 'canvas', 'grid', 'riso'];
// light covers get dark ink, dark covers get light ink
function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 150;
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + amt * (amt < 0 ? v : 255 - v))));
  return '#' + [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

const STYLE_CACHE = new Map();
function coverStyle(id) {
  if (STYLE_CACHE.has(id)) return STYLE_CACHE.get(id);
  const r = rng('cover:' + id);
  const kind = KIND_ORDER[hashStr('kind:' + id) % KIND_ORDER.length];
  const K = COVER_KINDS[kind];
  const [c, c2raw] = pick(r, K.colors).split('|');
  const light = kind === 'riso' || isLight(c);
  const st = {
    id, kind, c,
    c2: c2raw || (kind === 'dots' ? shade(c, -0.28) : kind === 'grid' ? pick(r, ['#7fb2e5', '#ef9a9a', '#8fcf9b', '#c3a6f0']) : shade(c, light ? -0.25 : 0.25)),
    ink: light ? '#2a2530' : '#fbf7ef',
    pen: pick(r, ['#1d3d8f', '#26242b', '#3557c4', '#b0303c']),
    tape: pick(r, ['washi-dots', 'washi-stripe', 'washi-grid', 'masking']),
    tapeColor: pick(r, ['#ffb3c7', '#9fd8f5', '#ffe08a', '#b6e3a8', '#d7c4ff', '#ffc59e']),
    tilt: between(r, -3.2, 3.2),
    labelTop: between(r, 22, 32),
    stickers: [], doodles: [],
    coffee: r() < K.coffee ? { x: between(r, 52, 82), y: between(r, 4, 70), s: between(r, 30, 42), rot: between(r, 0, 360) } : null,
    pencil: (kind === 'kraft' || kind === 'grid' || kind === 'canvas') && r() < 0.35,
    word: null,
  };
  // free spots around the label (percent of the cover)
  const spots = shuffle(r, [
    [9, 6], [64, 5], [72, 64], [12, 70], [46, 82], [38, 7], [80, 80], [3, 63],
  ]);
  const ns = Math.round(between(r, K.stickers[0], K.stickers[1] + 0.49));
  const names = shuffle(r, STICKER_NAMES);
  for (let i = 0; i < ns; i++) {
    const [x, y] = spots.shift();
    st.stickers.push({ name: names[i], x: x + between(r, -3, 3), y: y + between(r, -2, 3), s: between(r, 14, 21), rot: between(r, -22, 22) });
  }
  const nd = Math.round(between(r, K.doodles[0], K.doodles[1] + 0.49));
  const dn = shuffle(r, DOODLE_NAMES);
  for (let i = 0; i < nd && spots.length; i++) {
    const [x, y] = spots.shift();
    st.doodles.push({ name: dn[i], x: x + between(r, -3, 3), y: y + between(r, -2, 3), s: between(r, 8, 12), rot: between(r, -25, 25) });
  }
  if (r() < 0.45 && kind !== 'leather' && kind !== 'riso' && spots.length) {
    const [x, y] = spots.shift();
    st.word = { n: Math.floor(r() * 1000), x: Math.min(x, 62), y, rot: between(r, -12, 12) };
  }
  STYLE_CACHE.set(id, st);
  return st;
}
// the main colour of a notebook (used for the small spines in the sidebar)
function coverColor(id) {
  const st = coverStyle(id);
  if (st.kind === 'grid' || st.kind === 'dots') return st.c2;
  if (st.kind === 'compo') return st.c === '#17171b' ? '#3a3a44' : st.c;
  return st.c;
}

/* ---------- stickers (die-cut with a white edge) ---------- */
function polyStar(cx, cy, n, ro, ri, rot = -90) {
  const p = [];
  for (let i = 0; i < n * 2; i++) {
    const a = ((rot + (i * 180) / n) * Math.PI) / 180;
    const rr = i % 2 ? ri : ro;
    p.push((cx + rr * Math.cos(a)).toFixed(1) + ',' + (cy + rr * Math.sin(a)).toFixed(1));
  }
  return p.join(' ');
}
const OL = '#2b2433';
// each sticker: list of shapes [tag, attributes]; the white border is made from the same shapes
const STICKERS = {
  star: [['polygon', { points: polyStar(32, 34, 5, 27, 12), fill: '#ffd23f' }], ['path', { d: 'M22 28 l4 -3', stroke: '#fff7c2', 'stroke-width': 3, 'stroke-linecap': 'round', fill: 'none', _noBorder: 1 }]],
  heart: [['path', { d: 'M32 55 C11 41 5 27 13 18 C20 10 29 13 32 21 C35 13 44 10 51 18 C59 27 53 41 32 55Z', fill: '#ff5d8f' }], ['path', { d: 'M18 24 q2 -6 8 -6', stroke: '#ffd0df', 'stroke-width': 3, fill: 'none', 'stroke-linecap': 'round', _noBorder: 1 }]],
  bolt: [['polygon', { points: '37,4 13,37 29,37 23,61 51,24 35,24 43,4', fill: '#ffcf33' }]],
  smiley: [['circle', { cx: 32, cy: 32, r: 25, fill: '#ffd84d' }], ['circle', { cx: 24, cy: 27, r: 3.2, fill: OL, _noBorder: 1 }], ['circle', { cx: 40, cy: 27, r: 3.2, fill: OL, _noBorder: 1 }], ['path', { d: 'M21 37 q11 11 22 0', stroke: OL, 'stroke-width': 3, fill: 'none', 'stroke-linecap': 'round', _noBorder: 1 }], ['circle', { cx: 18, cy: 36, r: 3.5, fill: '#ff9db5', _noBorder: 1, stroke: 'none' }], ['circle', { cx: 46, cy: 36, r: 3.5, fill: '#ff9db5', _noBorder: 1, stroke: 'none' }]],
  flower: [...[0, 1, 2, 3, 4, 5].map((i) => ['circle', { cx: (32 + 15 * Math.cos((i * Math.PI) / 3)).toFixed(1), cy: (32 + 15 * Math.sin((i * Math.PI) / 3)).toFixed(1), r: 10, fill: '#ff9ec7' }]), ['circle', { cx: 32, cy: 32, r: 9, fill: '#ffd23f' }]],
  planet: [['circle', { cx: 32, cy: 32, r: 17, fill: '#9b7bff' }], ['path', { d: 'M23 26 q4 -5 10 -5', stroke: '#c9b8ff', 'stroke-width': 3, fill: 'none', 'stroke-linecap': 'round', _noBorder: 1 }], ['ellipse', { cx: 32, cy: 34, rx: 29, ry: 8, transform: 'rotate(-18 32 34)', fill: 'none', stroke: '#ffb84d', 'stroke-width': 4.5 }]],
  rainbow: [['path', { d: 'M7 46 A25 25 0 0 1 57 46', fill: 'none', stroke: '#ff6b6b', 'stroke-width': 7 }], ['path', { d: 'M14 46 A18 18 0 0 1 50 46', fill: 'none', stroke: '#ffd23f', 'stroke-width': 7 }], ['path', { d: 'M21 46 A11 11 0 0 1 43 46', fill: 'none', stroke: '#5bc0eb', 'stroke-width': 7 }]],
  rocket: [['path', { d: 'M32 5 C45 16 46 34 40 46 L24 46 C18 34 19 16 32 5Z', fill: '#f3f2f8' }], ['path', { d: 'M24 34 L13 48 L25 45Z M40 34 L51 48 L39 45Z', fill: '#ff5d5d' }], ['circle', { cx: 32, cy: 24, r: 5.5, fill: '#5bc0eb' }], ['path', { d: 'M26 47 Q32 64 38 47Z', fill: '#ffad1f' }]],
  cat: [['path', { d: 'M12 55 C7 41 9 31 14 25 L12 8 L26 18 C30 17 34 17 38 18 L52 8 L50 25 C55 31 57 41 52 55 Z', fill: '#ffa94d' }], ['circle', { cx: 24, cy: 35, r: 3, fill: OL, _noBorder: 1 }], ['circle', { cx: 40, cy: 35, r: 3, fill: OL, _noBorder: 1 }], ['path', { d: 'M30 41 h4 l-2 3z M32 44 q-3 4 -7 2 M32 44 q3 4 7 2 M6 40 l12 2 M6 46 l12 -1 M58 40 l-12 2 M58 46 l-12 -1', stroke: OL, 'stroke-width': 1.8, fill: 'none', 'stroke-linecap': 'round', _noBorder: 1 }]],
  aplus: [['polygon', { points: polyStar(32, 32, 14, 28, 23), fill: '#ff6b6b' }], ['text', { x: 32, y: 41, 'text-anchor': 'middle', 'font-family': 'Nunito, sans-serif', 'font-weight': 900, 'font-size': 23, fill: '#fff', _noBorder: 1, stroke: 'none', _text: 'A+' }]],
  mushroom: [['path', { d: 'M8 34 C8 14 56 14 56 34 Z', fill: '#ff5d5d' }], ['path', { d: 'M24 34 L22 54 Q32 58 42 54 L40 34Z', fill: '#fff3dc' }], ['circle', { cx: 22, cy: 25, r: 4, fill: '#fff', _noBorder: 1 }], ['circle', { cx: 37, cy: 21, r: 3, fill: '#fff', _noBorder: 1 }], ['circle', { cx: 46, cy: 29, r: 2.5, fill: '#fff', _noBorder: 1 }]],
  cherry: [['path', { d: 'M22 42 Q26 20 40 8 M44 44 Q42 22 40 8', stroke: '#4f8a3a', 'stroke-width': 3.5, fill: 'none', 'stroke-linecap': 'round' }], ['path', { d: 'M40 8 q12 -4 16 6 q-12 2 -16 -6z', fill: '#6cc04a' }], ['circle', { cx: 20, cy: 46, r: 11, fill: '#e8364f' }], ['circle', { cx: 45, cy: 47, r: 11, fill: '#e8364f' }], ['circle', { cx: 16, cy: 42, r: 3, fill: '#ff9aa8', _noBorder: 1, stroke: 'none' }], ['circle', { cx: 41, cy: 43, r: 3, fill: '#ff9aa8', _noBorder: 1, stroke: 'none' }]],
  atom: [['circle', { cx: 32, cy: 32, r: 27, fill: '#1f2a52' }], ['ellipse', { cx: 32, cy: 32, rx: 20, ry: 7.5, fill: 'none', stroke: '#7fd3ff', 'stroke-width': 2.6, _noBorder: 1 }], ['ellipse', { cx: 32, cy: 32, rx: 20, ry: 7.5, transform: 'rotate(60 32 32)', fill: 'none', stroke: '#7fd3ff', 'stroke-width': 2.6, _noBorder: 1 }], ['ellipse', { cx: 32, cy: 32, rx: 20, ry: 7.5, transform: 'rotate(-60 32 32)', fill: 'none', stroke: '#7fd3ff', 'stroke-width': 2.6, _noBorder: 1 }], ['circle', { cx: 32, cy: 32, r: 4, fill: '#ffd23f', _noBorder: 1 }]],
  coffee: [['path', { d: 'M12 22 H46 L42 54 Q41 58 37 58 H21 Q17 58 16 54 Z', fill: '#fff6ea' }], ['path', { d: 'M46 28 q12 0 10 10 q-2 8 -12 6', fill: 'none', stroke: '#fff6ea', 'stroke-width': 5 }], ['path', { d: 'M15 33 H43 L41 46 H17Z', fill: '#c98b5a', _noBorder: 1, stroke: 'none' }], ['path', { d: 'M24 16 q-4 -5 0 -10 M33 16 q-4 -5 0 -10', stroke: '#b9b2c4', 'stroke-width': 2.5, fill: 'none', 'stroke-linecap': 'round', _noBorder: 1 }]],
  leaf: [['path', { d: 'M10 54 C10 26 28 10 56 8 C54 36 38 54 10 54Z', fill: '#6cc04a' }], ['path', { d: 'M12 52 C24 40 34 28 48 16', stroke: '#3f7f2a', 'stroke-width': 2.5, fill: 'none', 'stroke-linecap': 'round', _noBorder: 1 }]],
};
const STICKER_NAMES = Object.keys(STICKERS);

function attrStr(a) {
  return Object.entries(a).filter(([k]) => !k.startsWith('_')).map(([k, v]) => `${k}="${v}"`).join(' ');
}
function shapeSvg(tag, a) {
  return tag === 'text' ? `<text ${attrStr(a)}>${a._text}</text>` : `<${tag} ${attrStr(a)}/>`;
}
const SVG_CACHE = new Map();
function stickerSvg(name) {
  if (SVG_CACHE.has('s:' + name)) return SVG_CACHE.get('s:' + name);
  const shapes = STICKERS[name] || STICKERS.star;
  const border = shapes.filter(([, a]) => !a._noBorder).map(([tag, a]) => {
    const b = { ...a, stroke: '#fff', 'stroke-width': (Number(a['stroke-width']) || 0) + 9, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
    if (a.fill !== 'none') b.fill = '#fff';
    return shapeSvg(tag, b);
  }).join('');
  const main = shapes.map(([tag, a]) => {
    const m = { ...a };
    if (!m.stroke) { m.stroke = OL; m['stroke-width'] = 2.2; m['stroke-linejoin'] = 'round'; }
    return shapeSvg(tag, m) + (a.fill === 'none' && !a._noBorder ? '' : '');
  }).join('');
  const svg = `<svg viewBox="-6 -6 76 76" xmlns="http://www.w3.org/2000/svg">${border}${main}</svg>`;
  SVG_CACHE.set('s:' + name, svg);
  return svg;
}

/* ---------- pen doodles ---------- */
const DOODLES = {
  star: `<polygon points="${polyStar(32, 33, 5, 26, 11)}"/>`,
  spiral: '<path d="M32 32 m0 -2 a3 3 0 1 1 -3 4 a7 7 0 1 1 10 -8 a12 12 0 1 1 -20 12 a17 17 0 1 1 30 -14"/>',
  arrow: '<path d="M6 44 C18 14 38 10 54 26"/><path d="M42 24 L55 27 L52 14"/>',
  sparkle: '<path d="M32 6 C34 24 40 30 58 32 C40 34 34 40 32 58 C30 40 24 34 6 32 C24 30 30 24 32 6Z"/><path d="M52 8 v8 M48 12 h8"/>',
  heart: '<path d="M32 52 C14 40 8 28 15 20 C21 14 29 16 32 23 C35 16 43 14 49 20 C56 28 50 40 32 52Z"/>',
  cloud: '<path d="M14 44 C4 44 4 30 15 30 C14 20 28 16 33 24 C37 16 52 18 50 30 C60 30 60 44 50 44 Z"/><path d="M20 52 l-3 6 M32 52 l-3 6 M44 52 l-3 6"/>',
  squiggle: '<path d="M4 34 q6 -12 12 0 t12 0 t12 0 t12 0 t12 0"/>',
  sun: '<circle cx="32" cy="32" r="11"/><path d="M32 6 v9 M32 49 v9 M6 32 h9 M49 32 h9 M14 14 l6 6 M44 44 l6 6 M50 14 l-6 6 M20 44 l-6 6"/>',
  crown: '<path d="M10 46 L8 18 L22 32 L32 12 L42 32 L56 18 L54 46 Z"/><path d="M10 54 h44"/>',
  bang: '<path d="M22 10 L20 40 M42 10 L40 40"/><circle cx="19.5" cy="51" r="2.5"/><circle cx="39.5" cy="51" r="2.5"/>',
  smile: '<circle cx="32" cy="32" r="24"/><path d="M23 26 v3 M41 26 v3 M21 38 q11 10 22 0"/>',
  flowerd: '<circle cx="32" cy="24" r="6"/><path d="M32 18 c-6 -12 -16 0 -6 6 c-12 2 -6 16 6 6 c0 12 14 8 6 -2 c12 2 12 -14 0 -10 c4 -12 -10 -12 -6 0"/><path d="M32 30 C30 42 34 50 32 60 M32 48 c6 -6 12 -4 14 -2 c-4 4 -10 4 -14 2"/>',
  tri: '<path d="M32 8 L58 54 L6 54 Z"/><path d="M32 22 L46 47 L18 47 Z"/>',
};
const DOODLE_NAMES = Object.keys(DOODLES);
function doodleSvg(name) {
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${DOODLES[name] || DOODLES.star}</svg>`;
}

/* ---------- small helpers that make elements ---------- */
function svgEl(cls, svg, style) { return h('span', { class: cls, style, html: svg, 'aria-hidden': 'true' }); }
function placeSticker(sk) {
  return svgEl('cv-sticker', stickerSvg(sk.name), `left:${sk.x.toFixed(1)}%;top:${sk.y.toFixed(1)}%;--s:${sk.s.toFixed(1)};--rot:${sk.rot.toFixed(1)}deg`);
}
function placeDoodle(dd) {
  return svgEl('cv-doodle', doodleSvg(dd.name), `left:${dd.x.toFixed(1)}%;top:${dd.y.toFixed(1)}%;--s:${dd.s.toFixed(1)};--rot:${dd.rot.toFixed(1)}deg`);
}
const WORDS = {
  tr: ['Süper!', 'Hadi!', 'Az kaldı', 'Bunu öğren!', 'Sınav ✓', 'Kolay!'],
  en: ['Wow!', 'Let’s go!', 'Almost there', 'You got this', 'Exam ✓', 'Easy!'],
};
const PENCIL_SVG = '<svg viewBox="0 0 200 24" xmlns="http://www.w3.org/2000/svg"><path d="M2 12 L26 3 L26 21 Z" fill="#f2d3a2" stroke="#2b2433" stroke-width="1.6" stroke-linejoin="round"/><path d="M2 12 L10 9 L10 15 Z" fill="#3a3340"/><rect x="26" y="3" width="140" height="18" fill="#ffc531" stroke="#2b2433" stroke-width="1.6"/><path d="M26 9 H166 M26 15 H166" stroke="#e3a514" stroke-width="1.4"/><rect x="166" y="3" width="14" height="18" fill="#c9c9d2" stroke="#2b2433" stroke-width="1.6"/><path d="M170 3 V21 M175 3 V21" stroke="#9a9aa6" stroke-width="1.2"/><rect x="180" y="3" width="17" height="18" rx="5" fill="#ff8fa3" stroke="#2b2433" stroke-width="1.6"/></svg>';

// the art layers of a cover: background texture, kind-specific details, stickers, doodles
function coverArt(st) {
  const parts = [h('span', { class: 'cv-tex' })];
  if (st.kind === 'compo') parts.push(h('span', { class: 'cv-bind' }));
  if (st.kind === 'leather') parts.push(h('span', { class: 'cv-stitch' }), h('span', { class: 'cv-elastic' }), h('span', { class: 'cv-ribbon' }));
  if (st.kind === 'canvas') parts.push(h('span', { class: 'cv-stitch' }));
  if (st.kind === 'spiral') parts.push(h('span', { class: 'cv-coil' }));
  if (st.kind === 'riso') parts.push(svgEl('cv-riso', risoSvg(st)));
  if (st.kind === 'grid') parts.push(h('span', { class: `cv-washi ${st.tape} tl`, style: `--tc:${st.tapeColor}` }), h('span', { class: `cv-washi ${st.tape} br`, style: `--tc:${st.tapeColor}` }));
  if (st.coffee) parts.push(h('span', { class: 'cv-coffee', style: `left:${st.coffee.x}%;top:${st.coffee.y}%;--s:${st.coffee.s};--rot:${st.coffee.rot}deg` }));
  for (const dd of st.doodles) parts.push(placeDoodle(dd));
  for (const sk of st.stickers) parts.push(placeSticker(sk));
  if (st.pencil) parts.push(svgEl('cv-pencil', PENCIL_SVG));
  if (st.word !== null) {
    const list = WORDS[S.lang === 'tr' ? 'tr' : 'en'];
    parts.push(h('span', { class: 'cv-word', style: `left:${st.word.x.toFixed(1)}%;top:${st.word.y.toFixed(1)}%;--rot:${st.word.rot.toFixed(1)}deg` }, list[st.word.n % list.length]));
  }
  parts.push(h('span', { class: 'cv-wear' }));
  return parts;
}
function risoSvg(st) {
  const [a, b] = [st.c, st.c2];
  const r = rng('riso:' + st.id);
  const v = Math.floor(r() * 3);
  const shapes = [
    `<circle cx="70" cy="40" r="26" fill="${a}"/><path d="M0 110 Q25 92 50 110 T100 110 V140 H0Z" fill="${b}"/><path d="M0 122 Q25 104 50 122 T100 122 V140 H0Z" fill="${a}" opacity=".85"/>`,
    `<rect x="-10" y="18" width="70" height="70" transform="rotate(-14 25 53)" fill="${b}"/><circle cx="66" cy="96" r="30" fill="${a}"/>`,
    `<path d="M0 0 H100 V22 Q50 52 0 22Z" fill="${a}"/><path d="M10 140 L50 70 L90 140Z" fill="${b}"/><circle cx="78" cy="56" r="12" fill="${a}"/>`,
  ][v];
  return `<svg viewBox="0 0 100 140" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg"><g style="mix-blend-mode:multiply">${shapes}</g></svg>`;
}

// the label with the course name: looks different for each kind of cover
function coverLabel(st, name, sub, extra) {
  const k = { kraft: 'lb-tape', compo: 'lb-compo', leather: 'lb-foil', dots: 'lb-sticky', canvas: 'lb-patch', spiral: 'lb-torn', grid: 'lb-marker', riso: 'lb-riso' }[st.kind];
  return h('div', { class: `nb-label ${k}`, style: `--tilt:${st.tilt.toFixed(2)}deg;top:${st.labelTop.toFixed(1)}%;--pen:${st.pen}` },
    h('div', { class: 'nb-label-k' }, t('coverSub')),
    h('div', { class: 'nb-label-t' }, name),
    sub ? h('div', { class: 'nb-label-s' }, sub) : null,
    extra || null);
}

// a whole cover (used big inside the notebook and small on the shelf)
function coverFace(id, name, opts = {}) {
  const st = coverStyle(id);
  const el = h('div', { class: `cv cv-${st.kind} ${opts.cls || ''}`, style: `--c:${st.c};--c2:${st.c2};--cink:${st.ink};--tc:${st.tapeColor}` },
    ...coverArt(st),
    coverLabel(st, name, opts.sub, opts.extra),
    opts.foot || null);
  return el;
}

// the back cover: same material as the front, mirrored, with nothing on it
function coverBack(id) {
  const st = coverStyle(id);
  const layers = [h('span', { class: 'cv-tex' })];
  if (st.kind === 'compo') layers.push(h('span', { class: 'cv-bind' }));
  if (st.kind === 'leather') layers.push(h('span', { class: 'cv-stitch' }), h('span', { class: 'cv-elastic' }));
  if (st.kind === 'canvas') layers.push(h('span', { class: 'cv-stitch' }));
  if (st.kind === 'spiral') layers.push(h('span', { class: 'cv-coil' }));
  if (st.kind === 'riso') layers.push(svgEl('cv-riso', risoSvg(st)));
  layers.push(h('span', { class: 'cv-wear' }));
  return h('div', { class: `cv cv-${st.kind} nb-page nb-backcover`, style: `--c:${st.c};--c2:${st.c2};--cink:${st.cink || st.ink};--tc:${st.tapeColor}`, 'aria-label': t('backCover') },
    h('div', { class: 'cv-flip' }, ...layers));
}

/* ---------- doodles on notebook pages ---------- */
function pageExtras(id, i) {
  const r = rng(`page:${id}:${i}`);
  const out = [];
  if (r() < 0.3) out.push(svgEl('nb-doodle', doodleSvg(pick(r, ['star', 'sparkle', 'heart', 'smile', 'arrow', 'cloud', 'sun', 'flowerd'])), `--rot:${between(r, -20, 20).toFixed(1)}deg`));
  if (hashStr('coffee:' + id) % 9 === i) out.push(h('span', { class: 'nb-coffee', style: `--rot:${Math.floor(r() * 360)}deg` }));
  return out;
}

/* ---------- the wooden bookcase ---------- */
const DECOR = {
  plant: { w: 78, svg: '<svg viewBox="0 0 78 120" xmlns="http://www.w3.org/2000/svg"><g stroke="#2b2433" stroke-width="2" stroke-linejoin="round"><path d="M39 78 C30 60 14 58 6 44 C22 44 34 54 39 70" fill="#5fae55"/><path d="M39 78 C46 56 62 54 74 38 C58 38 44 52 39 72" fill="#4c9a47"/><path d="M39 80 C36 58 26 40 30 18 C42 34 44 56 39 80" fill="#6cc04a"/><path d="M39 80 C44 60 54 46 52 26 C40 40 37 60 39 80" fill="#5fae55"/><path d="M16 78 H62 L56 116 H22 Z" fill="#d9774b"/><path d="M13 76 H65 V86 H13 Z" fill="#e88a5c"/></g><path d="M24 96 q15 6 30 0" stroke="#fff" stroke-width="2" fill="none" opacity=".5"/></svg>' },
  cactus: { w: 58, svg: '<svg viewBox="0 0 58 110" xmlns="http://www.w3.org/2000/svg"><g stroke="#2b2433" stroke-width="2" stroke-linejoin="round"><path d="M22 76 V30 C22 18 36 18 36 30 V76 Z" fill="#5fae55"/><path d="M22 56 H14 C9 56 8 50 8 46 V38 C8 33 15 33 15 38 V46 H22" fill="#5fae55"/><path d="M36 50 H43 C48 50 50 46 50 42 V34 C50 29 43 29 43 34 V42 H36" fill="#5fae55"/><path d="M29 22 c-3 -6 3 -10 5 -6 c2 -4 7 0 3 5 Z" fill="#ff7aa8"/><path d="M10 76 H48 L44 106 H14 Z" fill="#7aa7e0"/><path d="M8 74 H50 V82 H8 Z" fill="#8fb8ec"/></g><g stroke="#2b2433" stroke-width="1.2"><path d="M27 34 l-2 -1 M31 44 l2 -1 M27 54 l-2 -1 M31 64 l2 -1"/></g><circle cx="22" cy="94" r="2.5" fill="#fff"/><circle cx="30" cy="96" r="2.5" fill="#fff"/><circle cx="38" cy="94" r="2.5" fill="#fff"/></svg>' },
  pencils: { w: 56, svg: '<svg viewBox="0 0 56 120" xmlns="http://www.w3.org/2000/svg"><g stroke="#2b2433" stroke-width="1.8" stroke-linejoin="round"><path d="M14 64 L8 20 L13 10 L16 20 L20 62" fill="#ffc531"/><path d="M26 64 L28 14 L32 4 L35 14 L33 64" fill="#5b7cfa"/><path d="M36 64 L44 24 L50 16 L50 27 L42 66" fill="#ff6b5b"/><path d="M20 66 L18 30 L21 26 L24 30 L25 66" fill="#73c466"/><path d="M6 62 H50 L46 116 H10 Z" fill="#f4efe6"/><path d="M8 78 H48 M9 92 H47" stroke="#e3a2b4" stroke-width="3"/></g></svg>' },
  clock: { w: 64, svg: '<svg viewBox="0 0 64 90" xmlns="http://www.w3.org/2000/svg"><g stroke="#2b2433" stroke-width="2" stroke-linejoin="round"><circle cx="14" cy="22" r="9" fill="#ff6b5b"/><circle cx="50" cy="22" r="9" fill="#ff6b5b"/><path d="M14 80 L8 88 M50 80 L56 88" stroke-width="3" stroke-linecap="round"/><circle cx="32" cy="52" r="28" fill="#ff6b5b"/><circle cx="32" cy="52" r="21" fill="#fffaf0"/><path d="M32 52 V38 M32 52 L42 58" stroke-width="3" stroke-linecap="round"/></g><circle cx="32" cy="52" r="2.5" fill="#2b2433"/><g fill="#2b2433"><circle cx="32" cy="35" r="1.5"/><circle cx="32" cy="69" r="1.5"/><circle cx="15" cy="52" r="1.5"/><circle cx="49" cy="52" r="1.5"/></g></svg>' },
  stack: { w: 112, svg: '<svg viewBox="0 0 112 62" xmlns="http://www.w3.org/2000/svg"><g stroke="#2b2433" stroke-width="1.8" stroke-linejoin="round"><rect x="4" y="42" width="104" height="18" rx="2" fill="#3a86d4"/><rect x="12" y="24" width="92" height="18" rx="2" fill="#e8913a"/><rect x="2" y="8" width="96" height="16" rx="2" fill="#8e5bd6" transform="rotate(-3 50 16)"/></g><path d="M14 51 H100 M22 33 H94" stroke="#fff" stroke-width="2" opacity=".5"/><path d="M84 44 v14 M90 44 v14" stroke="#ffd23f" stroke-width="2.5"/><path d="M28 26 v14" stroke="#fff" stroke-width="3" opacity=".7"/></svg>' },
  polaroid: { w: 74, svg: '<svg viewBox="0 0 74 92" xmlns="http://www.w3.org/2000/svg"><g transform="rotate(-6 37 46)"><rect x="6" y="4" width="62" height="78" rx="2" fill="#fffdf6" stroke="#2b2433" stroke-width="1.8"/><rect x="12" y="10" width="50" height="50" fill="#9fd8f5"/><path d="M12 60 L28 38 L38 50 L46 42 L62 60 Z" fill="#5fae55"/><circle cx="50" cy="22" r="6" fill="#ffd23f"/><path d="M18 70 q8 -4 16 0 t16 0" stroke="#3557c4" stroke-width="1.8" fill="none" stroke-linecap="round"/><rect x="26" y="-2" width="22" height="10" fill="#ffb3c7" opacity=".85" transform="rotate(4 37 3)"/></g></svg>' },
  globe: { w: 66, svg: '<svg viewBox="0 0 66 110" xmlns="http://www.w3.org/2000/svg"><g stroke="#2b2433" stroke-width="2" stroke-linejoin="round"><path d="M33 86 V98 M16 104 Q33 94 50 104 Z" fill="#c99d6c"/><path d="M8 46 A26 26 0 0 0 58 52" fill="none" stroke-width="3"/><circle cx="33" cy="44" r="24" fill="#6ec6f2"/><path d="M18 32 c6 -4 12 2 10 8 c-2 6 6 8 4 14 c-6 2 -14 -4 -16 -10 Z M38 24 c8 0 14 6 12 12 c-6 2 -10 -2 -14 -2 c-2 -4 -2 -8 2 -10 Z M40 52 c6 -2 10 2 8 8 c-4 2 -8 -2 -8 -8 Z" fill="#73c466"/></g></svg>' },
};
const DECOR_ORDER = ['plant', 'stack', 'pencils', 'polaroid', 'cactus', 'clock', 'globe'];
const ROW_H = 252; // height of one shelf, plank included

function bookSize(doc) {
  const r = rng('size:' + doc.id);
  const pages = doc.numPages || 20;
  return {
    w: Math.round(Math.max(30, Math.min(62, 24 + Math.sqrt(pages) * 2.6))),
    h: Math.round(between(r, 168, 212)),
  };
}

// a notebook standing on the shelf, showing its spine
function spineEl(doc, pills, onOpen) {
  const st = coverStyle(doc.id);
  const { w, h: hgt } = bookSize(doc);
  const r = rng('spine:' + doc.id);
  const status = doc.busy === 'notes' ? 'run' : doc.notes && doc.notes.status === 'done' ? 'ok' : '';
  const inner = [h('span', { class: 'cv-tex' })];
  if (st.kind === 'leather') inner.push(h('span', { class: 'bk-bands' }));
  if (st.kind === 'spiral') inner.push(h('span', { class: 'bk-coil' }));
  if (st.kind === 'grid' || st.kind === 'canvas') inner.push(h('span', { class: `bk-washi ${st.tape}`, style: `top:${between(r, 8, 18).toFixed(0)}%` }));
  inner.push(h('span', { class: 'bk-name' }, doc.name));
  if (st.stickers.length && st.kind !== 'leather' && w >= 34) {
    inner.push(svgEl('bk-sticker', stickerSvg(st.stickers[0].name), `--rot:${st.stickers[0].rot.toFixed(0)}deg`));
  }
  if (status) inner.push(h('span', { class: 'bk-status ' + status }, status === 'ok' ? '✓' : '✎'));
  return h('button', {
    class: `book-card bk bk-spine cv-${st.kind}`, title: doc.name, onclick: onOpen,
    style: `--c:${st.c};--c2:${st.c2};--cink:${st.ink};--tc:${st.tapeColor};--w:${w}px;--h:${hgt}px`,
  }, h('span', { class: 'bk-body' }, ...inner), peekEl(doc, pills));
}

// a notebook standing face-out, so its whole cover shows
function faceEl(doc, pills, onOpen) {
  const r = rng('face:' + doc.id);
  return h('button', { class: 'book-card bk bk-face', title: doc.name, onclick: onOpen, style: `--tilt:${between(r, -2.5, 1).toFixed(2)}deg` },
    h('span', { class: 'bk-prop' }),
    coverFace(doc.id, doc.name, { cls: 'cv-mini' }),
    peekEl(doc, pills));
}

function peekEl(doc, pills) {
  return h('span', { class: 'bk-peek' },
    h('b', null, doc.name),
    h('span', { class: 'row' }, ...pills));
}

function decorEl(name) {
  const d = DECOR[name];
  return svgEl('bk-decor deco-' + name, d.svg, `width:${d.w}px`);
}

// arranges the notebooks on wooden shelves so they fit the width of the window
function buildBookcase(host, items) {
  // items: [{ kind: 'spine'|'face'|'add', el, w }]
  host.innerHTML = '';
  const frame = h('div', { class: 'bookcase' });
  host.append(frame);
  const inner = Math.max(300, host.clientWidth - 2 * 22 - 2 * 14);
  const rows = [];
  let cur = null;
  let r = 0;
  const newRow = () => {
    const decor = DECOR_ORDER[(r * 3 + 1) % DECOR_ORDER.length];
    cur = { items: [], used: 0, decor, bookend: r % 2 === 0, reserve: DECOR[decor].w + 16 + (r % 2 === 0 ? 22 : 0) };
    rows.push(cur);
    r++;
  };
  newRow();
  for (const it of items) {
    if (cur.items.length && cur.used + it.w > inner - cur.reserve) newRow();
    cur.items.push(it);
    cur.used += it.w;
  }
  while (rows.length < 2) newRow();
  rows.forEach((row, ri) => {
    const books = h('div', { class: 'shelf-books' });
    if (row.bookend && row.items.length) books.append(h('span', { class: 'bk-bookend' }));
    row.items.forEach((it, ii) => {
      // the last notebook of a row that has free space leans on its neighbour
      const last = ii === row.items.length - 1;
      if (last && it.kind === 'spine' && ii > 0) {
        const free = inner - row.used - row.reserve;
        const a = (9 * Math.PI) / 180;
        const bw = parseFloat(it.el.style.getPropertyValue('--w'));
        const bh = parseFloat(it.el.style.getPropertyValue('--h'));
        const m = Math.ceil(bw * Math.cos(a) + bh * Math.sin(a) - bw) + 2;
        if (free > m + 10) { it.el.classList.add('bk-lean'); it.el.style.marginLeft = m + 'px'; }
      }
      books.append(it.el);
    });
    books.append(h('span', { class: 'shelf-gap' }));
    if (!row.items.length) {
      books.append(decorEl(DECOR_ORDER[(ri * 3 + 4) % DECOR_ORDER.length]));
      books.append(h('span', { class: 'shelf-gap' }));
    }
    books.append(decorEl(row.decor));
    frame.append(h('div', { class: 'shelf-row', style: `height:${ROW_H}px` }, books, h('div', { class: 'shelf-plank' })));
  });
  host.dataset.w = String(host.clientWidth);
}
