// Where the words of a PDF page are: reading order, selection, finding.
// Pure functions without DOM or pdf.js, so they run in the window, in a worker and in Node.
//
// Places are in paper units: x and y from 0 to 1, from the top left of the paper. The layout itself is worked
// out in points along and across the direction of the text, so that turned pages need no special case.

// ---------- comparing text ----------

const ODD = {
  ı: 'i', ø: 'o', ł: 'l', đ: 'd', ð: 'd', ς: 'σ',
  '’': "'", '‘': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '„': '"', '″': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-',
};
const folded = new Map();

function foldChar(c) {
  const apart = c.normalize('NFD');
  const base = apart.length > 1 && /^[\u0300-\u036f]+$/.test(apart.slice(1)) ? apart[0] : c;
  const low = base.toLowerCase();
  const out = ODD[low] || (/\s/.test(low) ? ' ' : low);
  return out.length === 1 ? out : c;
}

function foldOdd(c) {
  let f = folded.get(c);
  if (f === undefined) folded.set(c, f = foldChar(c));
  return f;
}

/** The form used to compare text: no capitals, no accents, İ I ı i all the same. As long as its input. */
export const fold = (string) => string.replace(/[^ -~]/g, foldOdd).toLowerCase();

const LIGATURES = /[\ufb00-\ufb06]/g;
const openLigatures = (string) => string.replace(LIGATURES, (c) => c.normalize('NFKC'));

// Accents that a PDF draws as a sign of its own next to the letter (old LaTeX: "T¨urk¸ce"), joining accents,
// soft hyphens and marks without width. They never decide whether two words are the same.
const LOOSE = /[\u0300-\u036f\u00ad\u200b-\u200f\u2060\ufeff\u00a8\u00b4\u0060\u00b8\u02c6\u02c7\u02d8-\u02dd]/;
const LOOSE_ALL = new RegExp(LOOSE.source, 'g');
const INNER_HYPHENS = /(?<=\p{L})-(?=\p{L})/gu;
const LETTER = /\p{L}/u;

/** Text ready for searching: folded, one space between words, no hyphens inside words. */
export const searchForm = (string) => fold(string).replace(INNER_HYPHENS, '').replace(LOOSE_ALL, '').replace(/ {2,}/g, ' ').trimStart();

/** The same, with the place in `string` of every character that is left. */
function squeeze(string) {
  const f = fold(string);
  const at = [];
  let s = '';
  for (let i = 0; i < f.length; i++) {
    const c = f[i];
    if ((c > '~' || c === '`') && LOOSE.test(c)) continue;
    if (c === ' ' && (!s || s.endsWith(' '))) continue;
    if (c === '-' && i && i + 1 < f.length && LETTER.test(f[i - 1]) && LETTER.test(f[i + 1])) continue;
    s += c;
    at.push(i);
  }
  return { s, at };
}

export const queryForm = (query) => searchForm(openLigatures(String(query))).trim();

/** Every place in `string` where `query` stands: [[from, to]]. */
export function findAll(string, query) {
  const q = queryForm(query);
  if (!q) return [];
  const { s, at } = squeeze(string);
  const out = [];
  for (let i = s.indexOf(q); i >= 0; i = s.indexOf(q, i + q.length)) {
    let to = at[i + q.length - 1] + 1;
    while (to < string.length && /[\u0300-\u036f]/.test(string[to])) to++;
    out.push([at[i], to]);
  }
  return out;
}

// ---------- widths of letters ----------

// Helvetica, space to ~, in thousandths of the font size. Good enough to divide a known width between its letters.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

function usualWidth(c) {
  const code = c.charCodeAt(0);
  if (code >= 32 && code < 127) return WIDTHS[code - 32] / 1000;
  if (code >= 0xdc00 && code < 0xe000) return 0; // second half of a pair
  if ((code >= 0x2e80 && code < 0xa000) || (code >= 0xac00 && code < 0xd7b0) || (code >= 0xd800 && code < 0xdc00)) return 1;
  if (code >= 0x300 && code < 0x370) return 0;
  if (c === 'ı') return 0.24;
  if (c !== c.toLowerCase()) return 0.7;
  const base = c.normalize('NFD').charCodeAt(0);
  return base >= 32 && base < 127 ? WIDTHS[base - 32] / 1000 : 0.556;
}

/** Where each character of a run starts, from 0 to `length`. */
function startsOf(string, length, em, own) {
  const widths = Array.from({ length: string.length }, (_, i) => (own ? own[i] : usualWidth(string[i])) * em);
  let sum = 0;
  let spaces = 0;
  for (let i = 0; i < string.length; i++) { sum += widths[i]; if (string[i] === ' ') spaces++; }
  // Justified lines have wide spaces. When the true widths of the letters are known the spaces take what is left over.
  const rest = spaces ? (length - sum) / spaces : 0;
  const space = own && spaces ? own[string.indexOf(' ')] * em + rest : 0;
  const stretch = own && space > 0.08 * em && space < 1.3 * em ? null : length / (sum || 1);
  const starts = [0];
  for (let i = 0; i < string.length; i++) {
    starts.push(starts[i] + (stretch === null ? widths[i] + (string[i] === ' ' ? rest : 0) : widths[i] * stretch));
  }
  return starts;
}

// ---------- pieces: words or parts of words as the PDF draws them ----------

const times = (m, t) => [
  m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3],
  m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5],
];

function cut(content, matrix, measure) {
  const pieces = [];
  const seen = new Set();
  const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
  let joined = false; // does the next piece go on without a space?
  for (const item of content.items) {
    if (typeof item.str !== 'string') continue;
    const string = openLigatures(item.str);
    const style = content.styles[item.fontName] || {};
    const t = times(matrix, item.transform);
    const length = (style.vertical ? item.height : item.width) * scale;
    const em = style.vertical ? Math.hypot(t[0], t[1]) : Math.hypot(t[2], t[3]);
    if (!string.trim() || !(length > 0) || !(em > 0)) { joined = false; continue; }
    let angle = (Math.atan2(t[1], t[0]) * 180) / Math.PI + (style.vertical ? 90 : 0);
    angle = ((Math.round(angle / 5) * 5) % 360 + 360) % 360;
    const c = Math.cos((angle * Math.PI) / 180);
    const s = Math.sin((angle * Math.PI) / 180);
    const along = t[4] * c + t[5] * s;
    const across = t[5] * c - t[4] * s;
    const up = style.vertical ? 0.5 : Math.min(1, Math.max(0.65, style.ascent || 0.8));
    const down = style.vertical ? 0.5 : Math.min(0.35, Math.max(0.15, -style.descent || 0.2));
    const own = measure && !style.vertical ? measure(item.fontName, string, style.fontFamily) : null;
    const starts = startsOf(string, length, Math.hypot(t[0], t[1]) || em, own);
    const back = item.dir === 'rtl'; // the first letter is at the right end
    for (const m of string.matchAll(/\S+/g)) {
      const a = starts[m.index];
      const b = starts[m.index + m[0].length];
      if (m.index) joined = false;
      const piece = {
        s: m[0], angle, em, back, joined, order: pieces.length,
        u0: along + (back ? length - b : a), u1: along + (back ? length - a : b),
        base: across, top: across - up * em, bottom: across + down * em,
      };
      joined = true;
      // imitation bold: the same word drawn twice, a hair apart
      const key = [m[0], angle, Math.round(piece.u0 / em / 0.12), Math.round(across / em / 0.12)].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      pieces.push(piece);
    }
    if (/\s$/.test(string) || item.hasEOL) joined = false;
  }
  return pieces;
}

// ---------- rows and segments ----------

const byU = (a, b) => a.u0 - b.u0;

/** Pieces that stand on the same line, whatever the order in which the PDF draws them. */
function rowsOf(pieces) {
  const rows = [];
  for (const p of [...pieces].sort((a, b) => a.base - b.base || byU(a, b))) {
    const home = rows.slice(-6).find((r) => {
      const small = Math.min(p.em, r.em);
      return Math.abs(p.base - r.base) < 0.32 * small && small > 0.6 * Math.max(p.em, r.em);
    });
    if (home) { home.pieces.push(p); home.em = Math.max(home.em, p.em); } else rows.push({ base: p.base, em: p.em, pieces: [p] });
  }
  // raised and lowered signs (H2O, 10-3, footnote numbers) belong to the line whose letters they touch
  rows.forEach((small, i) => {
    small.pieces = small.pieces.filter((p) => {
      const host = rows.slice(Math.max(0, i - 4), i + 5).find((r) => r !== small && r.em > p.em * 1.1 && Math.abs(r.base - p.base) < 0.55 * r.em
        && r.pieces.some((o) => o.em > p.em * 1.1 && p.u0 - o.u1 < 0.35 * r.em && o.u0 - p.u1 < 0.35 * r.em));
      if (host) host.pieces.push(p);
      return !host;
    });
  });
  return rows.filter((r) => r.pieces.length);
}

// an accent that stands alone -> the same accent as a joining character
const SIGNS = {
  '\u00a8': '\u0308', '\u00b4': '\u0301', '\u0060': '\u0300', '\u00b8': '\u0327', '\u02c6': '\u0302', '\u02c7': '\u030c',
  '\u02d8': '\u0306', '\u02d9': '\u0307', '\u02da': '\u030a', '\u02dc': '\u0303', '\u02dd': '\u030b',
};
const ABOVE = /([\u00a8\u00b4\u0060\u02c6\u02c7\u02d8-\u02da\u02dc\u02dd])(\p{L})/gu;
const put = (letter, sign, whole) => { const c = (letter + SIGNS[sign]).normalize('NFC'); return c.length === 1 ? c : whole; };

/** "T¨urk¸ce" -> "Türkçe": puts accents that were drawn as signs of their own back on their letters. */
function wearAccents(s) {
  if (!/[\u00a8\u00b4\u0060\u00b8\u02c6\u02c7\u02d8-\u02da\u02dc\u02dd]/.test(s)) return s;
  return s.replace(ABOVE, (all, sign, letter) => put(letter === 'ı' ? 'i' : letter, sign, all))
    // LaTeX draws the cedilla before a small letter and after a capital
    .replace(/\u00b8([cst])/g, (all, letter) => put(letter, '\u00b8', all))
    .replace(/([cstCST])\u00b8/g, (all, letter) => put(letter, '\u00b8', all));
}

function wordsOf(row) {
  const words = [];
  for (const p of row.pieces.sort(byU)) {
    const last = words[words.length - 1];
    const em = last ? Math.min(last.em, p.em) : 0;
    const gap = last ? p.u0 - last.u1 : 0;
    const room = last && p.joined && p.order === last.lastOrder + 1 ? 0.3 : 0.07;
    const goesOn = last && last.back === p.back && gap < room * em && gap > -0.6 * Math.max(last.em, p.em);
    if (!goesOn) { words.push({ ...p, lastOrder: p.order }); continue; }
    last.s = p.back ? p.s + last.s : last.s + p.s;
    last.u1 = Math.max(last.u1, p.u1);
    last.top = Math.min(last.top, p.top);
    last.bottom = Math.max(last.bottom, p.bottom);
    last.em = Math.max(last.em, p.em);
    last.lastOrder = p.order;
  }
  return words;
}

const segment = (words, row) => ({
  words, row, u0: words[0].u0, u1: Math.max(...words.map((w) => w.u1)), v: row.base, em: row.em,
  order: Math.min(...words.map((w) => w.order)), chars: words.reduce((n, w) => n + w.s.length, 0),
});

/** Cuts a row where a wide gap could be the space between two columns. */
function segmentsOf(row) {
  const words = wordsOf(row);
  const out = [];
  let from = 0;
  for (let i = 1; i <= words.length; i++) {
    if (i < words.length && words[i].u0 - words[i - 1].u1 < 0.95 * row.em) continue;
    out.push(segment(words.slice(from, i), row));
    from = i;
  }
  return out;
}

// ---------- columns ----------

const average = (list, f) => list.reduce((n, x) => n + f(x), 0) / (list.length || 1);
/** Running text fills its column; the cells of a table have all lengths. */
function isProse(segs) {
  if (average(segs, (s) => s.words.length) < 2 || average(segs, (s) => s.chars) < 10) return false;
  const rows = new Map();
  for (const s of segs) rows.set(s.row, (rows.get(s.row) || 0) + s.u1 - s.u0);
  const lengths = [...rows.values()];
  const longest = Math.max(...lengths);
  return lengths.filter((l) => l > 0.8 * longest).length >= lengths.length / 2;
}

const countRows = (segs) => new Set(segs.map((s) => s.row)).size;

/** Does the PDF itself draw the two sides one after the other? A table changes sides in every row. */
function drawnApart(left, right) {
  const all = [...left.map((s) => ({ s, side: 0 })), ...right.map((s) => ({ s, side: 1 }))].sort((a, b) => a.s.order - b.s.order);
  const changes = all.filter((o, i) => i && o.side !== all[i - 1].side).length;
  return changes <= 1 + Math.min(countRows(left), countRows(right)) / 3;
}

/** Lines that run across `x` divide the page into bands; in a band the left column is read before the right one. */
function bandsAt(segs, x) {
  const cross = segs.filter((s) => s.u0 < x && s.u1 > x).sort((a, b) => a.v - b.v);
  const bands = Array.from({ length: cross.length + 1 }, () => ({ left: [], right: [] }));
  for (const s of segs) {
    if (s.u0 < x && s.u1 > x) continue;
    let i = 0;
    while (i < cross.length && cross[i].v < s.v) i++;
    bands[i][s.u1 <= x ? 'left' : 'right'].push(s);
  }
  return { cross, bands };
}

function columnsAt(segs, x) {
  const { cross, bands } = bandsAt(segs, x);
  const left = [];
  const right = [];
  let score = 0;
  for (const b of bands) {
    if (!b.left.length || !b.right.length) continue;
    const from = Math.max(b.left[0].v, b.right[0].v);
    const to = Math.min(b.left[b.left.length - 1].v, b.right[b.right.length - 1].v);
    const side = (list) => countRows(list.filter((s) => s.v >= from - s.em && s.v <= to + s.em));
    score += Math.min(side(b.left), side(b.right));
    left.push(...b.left);
    right.push(...b.right);
  }
  if (score < 2) return null;
  const apart = drawnApart(left, right) && average(left, (s) => s.chars) > 2 && average(right, (s) => s.chars) > 2;
  if (!apart && (score < 3 || !isProse(left) || !isProse(right))) return null; // a table, a list, page numbers: read row by row
  return { x, cross, bands, score: score - cross.length };
}

/** The best place to cut between two columns: tries every x where fewer lines pass than to its left and right. */
function findColumns(segs) {
  const from = Math.min(...segs.map((s) => s.u0));
  const to = Math.max(...segs.map((s) => s.u1));
  const step = Math.max(average(segs, (s) => s.em) * 0.25, (to - from) / 400);
  const cover = new Array(Math.ceil((to - from) / step) + 1).fill(0);
  for (const s of segs) for (let i = Math.max(0, Math.ceil((s.u0 - from) / step)); i <= (s.u1 - from) / step; i++) cover[i]++;
  let best = null;
  for (let i = 1, start = 1; i < cover.length; i++) {
    if (cover[i] !== cover[i - 1]) start = i;
    if (!(cover[start - 1] > cover[i] && cover[i + 1] > cover[i])) continue;
    const c = columnsAt(segs, from + ((start + i) / 2) * step);
    if (c && (!best || c.score > best.score)) best = c;
  }
  return best;
}

/** Segments in the order in which a person reads them. */
function arrange(segs, depth = 0) {
  segs.sort((a, b) => a.v - b.v || a.u0 - b.u0);
  const c = segs.length > 3 && depth < 5 ? findColumns(segs) : null;
  if (!c) return joinRows(segs);
  const out = [];
  c.bands.forEach((b, i) => {
    if (b.left.length) out.push(...arrange(b.left, depth + 1));
    if (b.right.length) out.push(...arrange(b.right, depth + 1));
    if (c.cross[i]) out.push(c.cross[i]);
  });
  return out;
}

/** Without columns: row by row. Parts of a row that are not far apart are one line. */
function joinRows(segs) {
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.row === s.row && s.u0 - last.u1 < 3 * s.em) out[out.length - 1] = segment([...last.words, ...s.words], s.row);
    else out.push(s);
  }
  return out;
}

// ---------- the result ----------

const HYPHEN = /\p{L}[-\u2010\u00ad]$/u;

/**
 * content: getTextContent() of pdf.js. matrix: from the points of the PDF to points on the paper, y down.
 * w, h: size of the paper in points. measure(fontName, string, family) -> widths of its characters in parts of the font size.
 */
export function pageText(content, { page, matrix, w, h, measure = null }) {
  const byAngle = new Map();
  for (const p of cut(content, matrix, measure)) {
    if (!byAngle.has(p.angle)) byAngle.set(p.angle, []);
    byAngle.get(p.angle).push(p);
  }
  const words = [];
  const lines = [];
  let str = '';
  for (const [angle, pieces] of [...byAngle].sort((a, b) => b[1].length - a[1].length)) {
    const c = Math.cos((angle * Math.PI) / 180);
    const s = Math.sin((angle * Math.PI) / 180);
    const box = (o) => {
      const xs = [o.u0 * c - o.top * s, o.u1 * c - o.top * s, o.u0 * c - o.bottom * s, o.u1 * c - o.bottom * s].map((v) => v / w);
      const ys = [o.u0 * s + o.top * c, o.u1 * s + o.top * c, o.u0 * s + o.bottom * c, o.u1 * s + o.bottom * c].map((v) => v / h);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    };
    for (const seg of arrange(rowsOf(pieces).flatMap(segmentsOf))) {
      const own = seg.words.map((o) => ({ s: wearAccents(o.s), ...box(o), em: o.em, back: o.back }))
        .filter((o) => o.x < 1 && o.y < 1 && o.x + o.w > 0 && o.y + o.h > 0);
      if (!own.length) continue;
      if (average(seg.words, (o) => (o.back ? 1 : 0)) > 0.5) turnRound(own);
      const before = words[words.length - 1];
      if (before && HYPHEN.test(before.s) && /^\p{Ll}/u.test(own[0].s)) { // "impor-" + "tant"
        before.s = before.s.slice(0, -1);
        before.to--;
        str = str.slice(0, -1);
      } else if (str) str += '\n';
      const first = words.length;
      own.forEach((o, i) => {
        if (i) str += ' ';
        const from = str.length;
        str += o.s;
        words.push({ s: o.s, from, to: str.length, x: o.x, y: o.y, w: o.w, h: o.h, line: lines.length });
      });
      const line = { first, last: words.length - 1, ...around(own.filter((o) => o.em > 0.8 * seg.em), own) };
      if (angle) line.angle = angle;
      lines.push(line);
    }
  }
  return words.length ? { page, str, words, lines } : null;
}

/** A line of Arabic or Hebrew is read from the right; words in other letters inside it keep their own order. */
function turnRound(words) {
  words.reverse();
  for (let i = 0; i < words.length; i++) {
    let end = i;
    while (end < words.length && !words[end].back) end++;
    if (end > i + 1) words.splice(i, end - i, ...words.slice(i, end).reverse());
    i = Math.max(i, end);
  }
}

/** The box around words; small raised signs do not make the line higher. */
function around(main, all) {
  const boxes = main.length ? main : all;
  const x = Math.min(...all.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

// ---------- questions about a page ----------

const away = (b, x, y) => [Math.max(b.x - x, 0, x - b.x - b.w), Math.max(b.y - y, 0, y - b.y - b.h)];

/** The word at a place on the paper, or -1. */
export function wordAt(text, x, y, slack = 0.006) {
  let best = -1;
  let least = Infinity;
  text.words.forEach((b, i) => {
    const [dx, dy] = away(b, x, y);
    if (dx <= slack && dy <= slack && dx + dy < least) { least = dx + dy; best = i; }
  });
  return best;
}

// Beside a line means at its end, so a step across the lines counts for more than one along them.
function nearest(text, { x, y }) {
  let best = { word: -1, far: Infinity, gap: Infinity };
  text.lines.forEach((l) => {
    const turned = l.angle % 180 === 90;
    const [dx, dy] = away(l, x, y);
    const far = turned ? dx + dy * 0.12 : dx * 0.12 + dy;
    if (far > best.far) return;
    for (let i = l.first; i <= l.last; i++) {
      const [wx, wy] = away(text.words[i], x, y);
      const gap = Math.hypot(wx, wy);
      if (far < best.far || gap < best.gap) best = { word: i, far, gap };
    }
  });
  return best;
}

/** Whole words from one place to another, in reading order. A word cut by a line end is taken whole. */
export function selectBetween(text, a, b) {
  if (!text) return null;
  const p = nearest(text, a);
  const q = nearest(text, b);
  // a drag over empty paper selects nothing
  if (p.gap > 0.03 && q.gap > 0.03 && p.word === q.word) return null;
  let first = Math.min(p.word, q.word);
  let last = Math.max(p.word, q.word);
  if (first < 0) return null;
  const { words } = text;
  while (first > 0 && words[first - 1].to === words[first].from) first--;
  while (last + 1 < words.length && words[last].to === words[last + 1].from) last++;
  const from = words[first].from;
  const to = words[last].to;
  return { from, to, str: text.str.slice(from, to).replace(/\n/g, ' '), rects: rectsFor(text, from, to) };
}

/** Where in a word its n-th character starts, 0..1. */
function shareOf(word, n) {
  let all = 0;
  let part = 0;
  for (let i = 0; i < word.length; i++) {
    const w = usualWidth(word[i]);
    all += w;
    if (i < n) part += w;
  }
  return all ? part / all : 0;
}

/** The boxes of the characters from..to: one [x, y, w, h] per line. */
export function rectsFor(text, from, to) {
  const out = [];
  if (!text) return out;
  for (const l of text.lines) {
    let box = null;
    for (let i = l.first; i <= l.last; i++) {
      const o = text.words[i];
      if (o.to <= from || o.from >= to) continue;
      let start = from > o.from ? shareOf(o.s, from - o.from) : 0;
      let end = to < o.to ? shareOf(o.s, to - o.from) : 1;
      if (l.angle === 180 || l.angle === 270) [start, end] = [1 - end, 1 - start];
      const upright = l.angle % 180 === 90;
      const straight = !l.angle || l.angle === 180;
      const x0 = straight ? o.x + o.w * start : o.x;
      const x1 = straight ? o.x + o.w * end : o.x + o.w;
      const y0 = upright ? o.y + o.h * start : o.y;
      const y1 = upright ? o.y + o.h * end : o.y + o.h;
      box = box ? [Math.min(box[0], x0), Math.min(box[1], y0), Math.max(box[2], x1), Math.max(box[3], y1)] : [x0, y0, x1, y1];
    }
    if (!box) continue;
    if (!l.angle || l.angle === 180) { box[1] = l.y; box[3] = l.y + l.h; }
    out.push([box[0], box[1], box[2] - box[0], box[3] - box[1]]);
  }
  return out;
}

/** Every hit of a search on this page, in reading order. */
export function findOnPage(text, query) {
  if (!text) return [];
  return findAll(text.str, query).map(([from, to]) => ({ from, to, rects: rectsFor(text, from, to) }));
}

/** The words around a hit, for a list of results. */
export function snippet(string, from, to, room = 60) {
  let a = Math.max(0, from - room);
  let b = Math.min(string.length, to + room);
  while (a > 0 && a < from && !/\s/.test(string[a - 1])) a++;
  while (b < string.length && b > to && !/\s/.test(string[b])) b--;
  const one = (s) => s.replace(/\s+/g, ' ');
  return { before: one(string.slice(a, from)).trimStart(), match: one(string.slice(from, to)), after: one(string.slice(to, b)).trimEnd() };
}

/**
 * Which hit of findOnPage() belongs to a result of a search over the saved text. The saved text keeps the order in
 * which the PDF was written, which can differ from the reading order, so the words around the hit decide.
 */
export function placeOfHit(text, query, hit) {
  const all = findOnPage(text, query);
  const score = ({ from, to }) => {
    const s = snippet(text.str, from, to);
    const [b, a, hb, ha] = [searchForm(s.before), searchForm(s.after), searchForm(hit.before), searchForm(hit.after)];
    let n = 0;
    while (n < b.length && n < hb.length && b[b.length - 1 - n] === hb[hb.length - 1 - n]) n++;
    let m = 0;
    while (m < a.length && m < ha.length && a[m] === ha[m]) m++;
    return n + m;
  };
  let best = all[hit.index] || all[0] || null;
  let most = best ? score(best) : 0;
  for (const h of all) { const n = score(h); if (n > most) { most = n; best = h; } }
  return best;
}
