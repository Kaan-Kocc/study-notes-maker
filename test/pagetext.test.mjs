// Places of words on a page: reading order, selection, search.  node --test test/pagetext.test.mjs
// The pages are real PDFs made here with pdf-lib and read with pdf.js, the way the app reads them.
import test from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { pageText, wordAt, selectBetween, rectsFor, findOnPage, placeOfHit, findAll, searchForm, snippet, fold } from '../src/renderer/read/pagetext.js';

const require = createRequire(import.meta.url);
const { PDFDocument, StandardFonts, degrees } = require('pdf-lib');
const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const url = (...p) => pathToFileURL(path.join(pdfjsDir, ...p)).href;
const pdfjs = await import(url('legacy', 'build', 'pdf.mjs'));
pdfjs.GlobalWorkerOptions.workerSrc = url('legacy', 'build', 'pdf.worker.mjs');

/** draw(page, font, bold) fills one page; answers its PageText. */
async function read(draw, { size = [595, 842], rotate = 0 } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage(size);
  page.setRotation(degrees(rotate));
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  draw((text, x, y, s = 11, f = font, angle = 0) => page.drawText(text, { x, y, size: s, font: f, rotate: degrees(angle) }), font, await pdf.embedFont(StandardFonts.TimesRomanBold));
  const task = pdfjs.getDocument({ data: await pdf.save(), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const p = await (await task.promise).getPage(1);
  const v = p.getViewport({ scale: 1 });
  const text = pageText(await p.getTextContent(), { page: 1, matrix: v.transform, w: v.width, h: v.height });
  await task.destroy();
  return text;
}
const WORDS = 'the cell wall gives a plant its shape and keeps water from bursting it while the membrane decides which salts may pass'.split(' ');
/** Lines that fill a column, each beginning with its own name: L1, L2 ... */
function column(name, rows, width, font, size = 10) {
  let k = name.charCodeAt(0);
  return Array.from({ length: rows }, (_, i) => {
    let t = name + (i + 1);
    while (font.widthOfTextAtSize(`${t} ${WORDS[k % WORDS.length]}`, size) < width) t += ' ' + WORDS[k++ % WORDS.length];
    return t;
  });
}
const names = (text) => text.str.split('\n').map((l) => l.split(' ')[0]);
const from1 = (name, n) => Array.from({ length: n }, (_, i) => name + (i + 1));
const near = (a, b, by = 0.004) => assert.ok(Math.abs(a - b) <= by, `${a} is not close to ${b}`);

test('words lie where they are drawn, in parts of the paper', async () => {
  const t = await read((put) => put('Mitochondria release energy', 100, 742, 20));
  assert.strictEqual(t.str, 'Mitochondria release energy');
  assert.deepStrictEqual(t.words.map((w) => t.str.slice(w.from, w.to)), ['Mitochondria', 'release', 'energy']);
  near(t.words[0].x, 100 / 595);
  assert.ok(t.words[0].y < 100 / 842 && t.words[0].y + t.words[0].h > 100 / 842, 'the box holds the baseline');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  near(t.words[2].x, (100 + font.widthOfTextAtSize('Mitochondria release ', 20)) / 595, 0.008);
  near(t.words[2].x + t.words[2].w, (100 + font.widthOfTextAtSize(t.str, 20)) / 595);
});

test('two columns are not mixed, even when the PDF writes line by line across both', async () => {
  const t = await read((put, font) => {
    put('Title across both columns of this page', 60, 780, 20);
    const l = column('L', 18, 225, font);
    const r = column('R', 18, 225, font);
    l.forEach((s, i) => { put(s, 60, 740 - i * 12, 10); put(r[i], 310, 740 - i * 12, 10); });
    put('Figure 1 A caption that runs across both of the columns and says what the picture above it shows', 60, 500, 10);
    const m = column('M', 8, 225, font);
    const s = column('S', 6, 225, font);
    m.forEach((x, i) => { put(x, 60, 470 - i * 12, 10); if (s[i]) put(s[i], 310, 470 - i * 12, 10); });
  });
  assert.deepStrictEqual(names(t), ['Title', ...from1('L', 18), ...from1('R', 18), 'Figure', ...from1('M', 8), ...from1('S', 6)]);
});

test('three columns in any order, and notes in the margin', async () => {
  const three = await read((put, font) => {
    for (const [name, x] of [['C', 570], ['A', 70], ['B', 320]]) column(name, 12, 200, font).forEach((s, i) => put(s, x, 520 - i * 12, 10));
  }, { size: [842, 595] });
  assert.deepStrictEqual(names(three), [...from1('A', 12), ...from1('B', 12), ...from1('C', 12)]);
  const notes = await read((put, font) => {
    column('T', 30, 340, font).forEach((s, i) => put(s, 60, 740 - i * 12, 10));
    column('N', 5, 110, font, 8).forEach((s, i) => put(s, 430, 640 - i * 10, 8));
  });
  assert.deepStrictEqual(names(notes), [...from1('T', 30), ...from1('N', 5)]);
});

test('tables and lists of contents are read row by row', async () => {
  const table = await read((put) => { for (let r = 0; r < 9; r++) for (let c = 0; c < 4; c++) put(`r${r}c${c}`, 60 + c * 125, 740 - r * 20); });
  assert.deepStrictEqual(table.words.map((w) => w.s), Array.from({ length: 36 }, (_, i) => `r${i >> 2}c${i % 4}`));
  const contents = await read((put) => { for (let i = 1; i < 20; i++) { put(`${i}. The parts of the cell`, 60, 760 - i * 18); put(String(i * 7), 520, 760 - i * 18); } });
  assert.deepStrictEqual(contents.words.filter((_, i) => i % 7 === 6).map((w) => w.s), Array.from({ length: 19 }, (_, i) => String((i + 1) * 7)));
});

test('a line drawn in pieces and out of order is put together', async () => {
  const t = await read((put, font, bold) => {
    const x = (s) => 60 + font.widthOfTextAtSize(s, 12);
    put('nucleus', x('The '), 700, 12, bold);
    put('The', 60, 700, 12);
    put('holds H', x('The ') + bold.widthOfTextAtSize('nucleus ', 12), 700, 12);
    const h = x('The ') + bold.widthOfTextAtSize('nucleus ', 12) + font.widthOfTextAtSize('holds H', 12);
    put('2', h, 697, 7);
    put('O', h + font.widthOfTextAtSize('2', 7), 700, 12);
    put('twice', 60, 660, 12);
    put('twice', 60.3, 660, 12);
  });
  assert.strictEqual(t.str, 'The nucleus holds H2O\ntwice');
});

test('a word cut by a line end is one word', async () => {
  const t = await read((put) => { put('Osmosis is the diffu-', 60, 700); put('sion of water', 60, 685); put('North-', 60, 640); put('South line', 60, 625); });
  assert.strictEqual(t.str, 'Osmosis is the diffusion of water\nNorth-\nSouth line');
  const [hit] = findOnPage(t, 'Diffusion');
  assert.strictEqual(hit.rects.length, 2, 'a box on each line');
  assert.ok(hit.rects[1][1] > hit.rects[0][1] && hit.rects[1][0] < hit.rects[0][0]);
  const second = t.words.findIndex((w) => w.s === 'sion');
  const w = t.words[second];
  const s = selectBetween(t, { x: w.x + w.w / 2, y: w.y + w.h / 2 }, { x: w.x + w.w / 2, y: w.y + w.h / 2 });
  assert.strictEqual(s.str, 'diffusion');
});

test('turned pages and turned text', async () => {
  for (const rotate of [0, 90, 180, 270]) {
    const t = await read((put) => { put('First line of words', 100, 700, 14); put('Second line', 100, 680, 14); put('Upward label', 60, 300, 14, undefined, 90); }, { rotate });
    assert.strictEqual(t.str, 'First line of words\nSecond line\nUpward label', `page turned by ${rotate}`);
    for (const w of t.words) assert.ok(w.x >= 0 && w.y >= 0 && w.x + w.w <= 1 && w.y + w.h <= 1);
    const [hit] = findOnPage(t, 'line of');
    const w = t.words[1];
    const o = t.words[2];
    near(hit.rects[0][0], Math.min(w.x, o.x));
    near(hit.rects[0][1], Math.min(w.y, o.y));
    if (rotate === 90) assert.ok(o.y > w.y, 'the text runs down the page');
  }
});

test('selecting by dragging', async () => {
  const t = await read((put) => { put('One two three four', 60, 700, 12); put('five six seven eight', 60, 684, 12); put('nine ten', 60, 668, 12); });
  const at = (s) => { const w = t.words.find((o) => o.s === s); return { x: w.x + w.w / 2, y: w.y + w.h / 2 }; };
  const some = selectBetween(t, at('three'), at('six'));
  assert.strictEqual(some.str, 'three four five six');
  assert.strictEqual(some.rects.length, 2);
  assert.deepStrictEqual(selectBetween(t, at('six'), at('three')), some, 'backwards is the same');
  assert.strictEqual(selectBetween(t, { x: 0.9, y: at('two').y }, { x: 0.02, y: at('ten').y }).str, 'four five six seven eight nine', 'beside a line means its end');
  assert.strictEqual(selectBetween(t, { x: 0.8, y: 0.8 }, { x: 0.9, y: 0.9 }), null, 'empty paper');
  assert.strictEqual(selectBetween(null, at('six'), at('six')), null);
  assert.strictEqual(t.words[wordAt(t, at('ten').x, at('ten').y)].s, 'ten');
  assert.strictEqual(wordAt(t, 0.9, 0.9), -1);
  const part = rectsFor(t, 4, 5)[0]; // the t of "two"
  assert.ok(part[2] < t.words[1].w / 2);
  near(part[0], t.words[1].x);
});

test('search reads letters the way people do', () => {
  const hit = (text, query) => findAll(text, query).map(([a, b]) => text.slice(a, b));
  for (const s of ['İstanbul', 'ISPARTA', 'ığdır', 'IĞDIR', 'Iğdır']) assert.strictEqual(fold(s).length, s.length);
  assert.deepStrictEqual(hit('İSTANBUL ve istanbul, Istanbul', 'istanbul'), ['İSTANBUL', 'istanbul', 'Istanbul']);
  assert.deepStrictEqual(hit('IĞDIR ığdır', 'Iğdır'), ['IĞDIR', 'ığdır']);
  assert.deepStrictEqual(hit('Hücre zarı seçici geçirgendir', 'hucre zari'), ['Hücre zarı']);
  assert.deepStrictEqual(hit('ŞEKER şeker seker', 'şeker'), ['ŞEKER', 'şeker', 'seker']);
  assert.deepStrictEqual(hit('Öğrenci\nişleri', 'öğrenci işleri'), ['Öğrenci\nişleri'], 'a line end is a space');
  assert.deepStrictEqual(hit('naïve café, Cafe\u0301!', 'cafe'), ['café', 'Cafe\u0301']);
  assert.deepStrictEqual(hit('T¨urk¸ce s¨ozl¨uk', 'türkçe sözlük'), ['T¨urk¸ce s¨ozl¨uk']);
  assert.deepStrictEqual(hit('well-known, wellknown and co\u00adop', 'well-known'), ['well-known', 'wellknown']);
  assert.deepStrictEqual(hit('the first ofﬁce', 'office'), []); // a page never has this sign: pageText() opens it
  assert.deepStrictEqual(hit('it’s “fine”', 'it\'s "fine"'), ['it’s “fine”']);
  assert.deepStrictEqual(hit('aaaa', 'aa'), ['aa', 'aa']);
  assert.deepStrictEqual(hit('anything', '   '), []);
  assert.deepStrictEqual(hit('1.5 (a+b)*c', '(a+b)*'), ['(a+b)*']);
  const long = 'Şu İyi–kötü  “söz”,\n\n¨uç co\u00adop well-\nknown a-b 5-6 `x` 細胞 ';
  assert.strictEqual(searchForm(long), searchForm(fold(long)));
});

test('ligatures and accents drawn as signs of their own', () => {
  const item = (str, x, w, hasEOL = false) => ({ str, dir: 'ltr', width: w, height: 10, transform: [10, 0, 0, 10, x, 0], fontName: 'f', hasEOL });
  const text = (...items) => pageText({ items, styles: { f: { ascent: 0.8, descent: -0.2 } } }, { page: 1, matrix: [1, 0, 0, -1, 0, 100], w: 200, h: 200 });
  assert.strictEqual(text(item('ofﬁce ﬂow', 10, 50)).str, 'office flow');
  assert.strictEqual(text(item('T¨urk¸ce s¨ozl¨uk ˙Izmir', 10, 90)).str, 'Türkçe sözlük İzmir');
  assert.strictEqual(text(item('kar', 10, 14), item('ş', 24, 5), item('ı', 29, 3), item(' ', 32, 3), item('ev', 35, 10)).str, 'karşı ev', 'letters from another font');
  assert.strictEqual(text(item('', 10, 0, true), item(' ', 10, 5)), null);
});

test('the right hit is found when the saved text has another order', async () => {
  const t = await read((put) => { put('The cell in the head line', 60, 780); put('First the cell wall', 60, 700); put('then the cell nucleus', 60, 680); });
  const saved = 'First the cell wall\nthen the cell nucleus\nThe cell in the head line';
  const hits = findAll(saved, 'cell').map(([a, b], index) => ({ page: 1, index, ...snippet(saved, a, b) }));
  assert.deepStrictEqual(hits[0], { page: 1, index: 0, before: 'First the ', match: 'cell', after: ' wall then the cell nucleus The cell in the head line' });
  const lines = hits.map((h) => { const p = placeOfHit(t, 'cell', h); return t.str.slice(p.from, p.to + 5); });
  assert.deepStrictEqual(lines, ['cell wall', 'cell nucl', 'cell in t']);
});
