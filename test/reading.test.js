// What the Read tab keeps on the disk, which files the window may ask for, and the texts of the reader.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const { Library } = require('../src/store');
const { ownFile } = require('../src/own-file');

const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const STATE = {
  v: 1, page: 7, pages: 'two', bookmarks: [3, 7],
  marks: [
    { id: 'm1', page: 7, color: 'yellow', from: 120, to: 127, rects: [[0.1, 0.2, 0.5, 0.02]], text: 'osmosis', at: 1700000000000 },
    { id: 'm2', page: 3, color: 'pink', from: null, to: null, rects: [[0.1, 0.1, 0.3, 0.3]], text: '', at: 1700000000001 }, // on a scan
  ],
};

/** A library with one document. */
function library() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-reading-'));
  const lib = new Library(root);
  const dir = path.join(root, 'doc1');
  fs.mkdirSync(dir);
  return { lib, dir, file: path.join(dir, 'reading.json'), clean: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('page, bookmarks and marks come back as they were saved', async (t) => {
  const { lib, dir, clean } = library();
  t.after(clean);
  assert.equal(await lib.reading('doc1'), null, 'a book that was never open');
  await lib.saveReading('doc1', STATE);
  assert.deepEqual(await lib.reading('doc1'), STATE);
  assert.deepEqual(fs.readdirSync(dir), ['reading.json'], 'no half-written file stays behind');
});

test('the newest state wins when several are saved at once', async (t) => {
  const { lib, clean } = library();
  t.after(clean);
  await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((page) => lib.saveReading('doc1', { ...STATE, page })));
  await lib.saved();
  assert.equal((await lib.reading('doc1')).page, 8);
});

test('a damaged file is the same as no file', async (t) => {
  const { lib, file, clean } = library();
  t.after(clean);
  for (const text of ['', '{"page": 4', 'null', '[]', '"page"', '17']) {
    fs.writeFileSync(file, text);
    assert.equal(await lib.reading('doc1'), null, text);
  }
  fs.writeFileSync(file, JSON.stringify({ v: 1, page: 'x', pages: 5, bookmarks: 'no', marks: {}, extra: 'x' }));
  const state = await lib.reading('doc1');
  assert.ok(state === null || (Array.isArray(state.bookmarks) && Array.isArray(state.marks) && !('extra' in state)), 'only what the reader understands');
});

test('nonsense and far too much are refused, and what was saved stays', async (t) => {
  const { lib, clean } = library();
  t.after(clean);
  await lib.saveReading('doc1', STATE);
  for (const bad of [null, undefined, 'text', 5, []]) await assert.rejects(lib.saveReading('doc1', bad), { code: 'bad_request' });
  const marks = Array.from({ length: 3000 }, () => ({ ...STATE.marks[0], text: 'x'.repeat(1000) }));
  await assert.rejects(lib.saveReading('doc1', { ...STATE, marks }), { code: 'too_big' });
  assert.deepEqual(await lib.reading('doc1'), STATE);
});

test('ids that are no ids never reach the disk', async (t) => {
  const { lib, dir, clean } = library();
  t.after(clean);
  for (const id of ['..', '../doc1', 'a/b', 'a\\b', '', null, undefined, {}]) {
    await assert.rejects(async () => lib.saveReading(id, STATE), undefined, String(id));
    await assert.rejects(async () => lib.reading(id), undefined, String(id));
  }
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), ['doc1']);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a document that is removed while its state is saved leaves nothing behind', async (t) => {
  const { lib, dir, clean } = library();
  t.after(clean);
  const saving = lib.saveReading('doc1', STATE).catch(() => {});
  await lib.remove('doc1');
  await saving;
  assert.equal(fs.existsSync(dir), false);
});

test('the window gets style sheets and fonts of the app, and no other file', async () => {
  assert.match(await ownFile('pencil.css'), /#main/);
  assert.match(await ownFile('vendor/katex/katex.min.css'), /katex/);
  const font = fs.readdirSync(path.join(RENDERER, 'fonts')).find((f) => f.endsWith('.woff2'));
  assert.match(await ownFile('fonts/' + font), /^data:font\/woff2;base64,[\w+/]+=*$/);
  const bad = ['../main.js', '../../package.json', 'app.js', 'index.html', '/etc/passwd', 'fonts/../../store.css', './pencil.css', '..\\x.css', 'C:\\x.css',
    'fonts//x.woff2', 'pencil.css\0.js', '', null, undefined, 5, {}];
  for (const name of bad) await assert.rejects(async () => ownFile(name), { code: 'bad_request' }, String(name));
  await assert.rejects(ownFile('nothing.css'), { code: 'ENOENT' });
});

test('every text exists in Turkish and in English, once', async () => {
  const { TEXTS } = await import(pathToFileURL(path.join(RENDERER, 'read', 'texts.js')));
  const source = fs.readFileSync(path.join(RENDERER, 'i18n.js'), 'utf8');
  const window = {};
  vm.runInNewContext(source, { window });
  const { I18N } = window;
  const holes = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const texts of [I18N, TEXTS]) {
    assert.deepEqual(Object.keys(texts.tr).sort(), Object.keys(texts.en).sort());
    for (const key of Object.keys(texts.tr)) assert.equal(holes(texts.tr[key]), holes(texts.en[key]), key);
  }
  assert.deepEqual(Object.keys(TEXTS.en).filter((key) => key in I18N.en), [], 'a text of the reader must not replace one of the app');
  // an object keeps only the last of two equal keys, so count them in the file
  for (const lang of ['tr', 'en']) {
    const from = source.indexOf(`\n  ${lang}: {`);
    const block = source.slice(from, source.indexOf('\n  },', from));
    const keys = [...block.matchAll(/^ {4}(?:'([^']+)'|(\w+)):/gm)].map((m) => m[1] || m[2]);
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], lang);
  }
});

test('marks are not lost when their file cannot be read, and a damaged file is put aside', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-reading-'));
  const dir = path.join(root, 'doc1');
  const file = path.join(dir, 'reading.json');
  fs.mkdirSync(file, { recursive: true }); // a folder: there, but not readable as a file
  const lib = new Library(root);
  await assert.rejects(lib.reading('doc1'));
  fs.rmdirSync(file);
  assert.equal(await lib.reading('doc1'), null);
  fs.writeFileSync(file, '{"v":1,"marks":[');
  assert.equal(await lib.reading('doc1'), null);
  assert.equal(fs.readFileSync(file + '.bad', 'utf8'), '{"v":1,"marks":[');
  // nothing is left behind when saving fails
  fs.mkdirSync(path.join(file, 'x'), { recursive: true });
  await assert.rejects(lib.saveReading('doc1', STATE));
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  fs.rmSync(root, { recursive: true, force: true });
});
