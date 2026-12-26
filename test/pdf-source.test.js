// Reading a PDF in pieces: arguments, idle files, deleting an open document.  node --test test/pdf-source.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPdfSource, MAX_READ } = require('../src/pdf-source');
const { Library } = require('../src/store');

const SIZE = 3 * 1024 * 1024 + 17;
const byteAt = (i) => (i * 31 + (i >> 8)) & 255;

function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-pdf-'));
  const lib = new Library(root);
  fs.mkdirSync(path.join(root, 'book1'));
  const data = Buffer.alloc(SIZE);
  for (let i = 0; i < SIZE; i++) data[i] = byteAt(i);
  fs.writeFileSync(lib.sourcePath('book1'), data);
  fs.writeFileSync(path.join(root, 'book1', 'pages.json'), JSON.stringify([{ n: 1, text: 'Hello' }]));
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret');
  const pdf = createPdfSource({ lib, ...options });
  t.after(async () => { await pdf.closeAll(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, lib, pdf, data };
}

// Files of this process that are open now (Linux only; elsewhere the check is skipped).
function openFiles(under) {
  if (process.platform !== 'linux') return null;
  return fs.readdirSync('/proc/self/fd').map((fd) => { try { return fs.readlinkSync('/proc/self/fd/' + fd); } catch { return ''; } }).filter((f) => f.startsWith(under));
}
const isOpen = (root, yes) => { const f = openFiles(root); if (f) assert.strictEqual(f.length, yes ? 1 : 0, f.join()); };

test('gives exactly the bytes that were asked for', async (t) => {
  const { pdf, data } = setup(t);
  assert.deepStrictEqual(await pdf.open('book1'), { size: SIZE });
  for (const [a, b] of [[0, 1], [0, 65536], [65536, 131072], [1000001, 1000001 + MAX_READ]]) {
    const got = await pdf.read('book1', a, b);
    assert.ok(got.equals(data.subarray(a, b)), `${a}-${b}`);
    assert.strictEqual(got.buffer.byteLength, b - a, 'must not carry other memory of this process to the window');
  }
  const end = await pdf.read('book1', SIZE - 10, SIZE + 5000);
  assert.ok(end.equals(data.subarray(SIZE - 10)), 'a range past the end stops at the end');
  const many = await Promise.all(Array.from({ length: 40 }, (_, i) => pdf.read('book1', i * 7000, i * 7000 + 9000)));
  many.forEach((m, i) => assert.ok(m.equals(data.subarray(i * 7000, i * 7000 + 9000))));
});

test('refuses everything else', async (t) => {
  const { pdf } = setup(t);
  await pdf.open('book1');
  const bad = { code: 'bad_request' };
  for (const id of ['../book1', 'Book1', 'book1/', 'book1\n', '', null, undefined, 5, ['book1'], { toString: () => 'book1' }, '..', 'a.b']) {
    for (const f of ['open', 'close', 'pages']) await assert.rejects(pdf[f](id), bad, `${f} ${String(id)}`);
    await assert.rejects(pdf.read(id, 0, 10), bad);
  }
  for (const [a, b] of [[-1, 5], [0, 0], [5, 4], [0, MAX_READ + 1], [0.5, 9], ['0', 9], [0, '9'], [NaN, 9], [0, Infinity], [SIZE, SIZE + 1], [null, 5], [0, undefined]]) {
    await assert.rejects(pdf.read('book1', a, b), bad, `${a}-${b}`);
  }
  await assert.rejects(pdf.open('nosuchbook'), { code: 'missing' });
  await assert.rejects(pdf.read('nosuchbook', 0, 10), { code: 'closed' });
});

test('hands out only files of pdf.js that a page may need', async (t) => {
  const { pdf } = setup(t);
  assert.ok((await pdf.asset('cmaps', 'UniJIS-UTF16-H.bcmap')).length > 1000);
  assert.ok((await pdf.asset('standard_fonts', 'LiberationSans-Regular.ttf')).length > 100000);
  assert.deepStrictEqual([...(await pdf.asset('wasm', 'openjpeg.wasm')).subarray(0, 4)], [0, 97, 115, 109]);
  for (const [kind, name] of [['cmaps', '../package.json'], ['cmaps', '..'], ['wasm', 'openjpeg_nowasm_fallback.js'], ['build', 'pdf.mjs'],
    ['constructor', 'name'], ['__proto__', 'x'], ['cmaps', null], [null, 'x'], ['cmaps', '/etc/hosts'], ['cmaps', ''], [['cmaps'], 'V.bcmap'], ['cmaps', ['V.bcmap']]]) {
    await assert.rejects(pdf.asset(kind, name), { code: 'bad_request' }, `${kind} ${name}`);
  }
});

test('gives the saved text', async (t) => {
  const { pdf } = setup(t);
  assert.deepStrictEqual(await pdf.pages('book1'), [{ n: 1, text: 'Hello' }]);
});

test('an open document can be deleted', async (t) => {
  const { pdf, lib, root } = setup(t);
  await pdf.open('book1');
  await pdf.read('book1', 0, 10);
  isOpen(root, true);
  const late = pdf.read('book1', 0, MAX_READ).then(() => 'read', (e) => e.code);
  await pdf.close('book1');
  isOpen(root, false);
  assert.ok(['read', 'closed'].includes(await late));
  await assert.rejects(pdf.read('book1', 0, 10), { code: 'closed' }, 'a late read must not open the file again');
  isOpen(root, false);
  await lib.remove('book1');
  assert.ok(!fs.existsSync(lib.dir('book1')));
  await assert.rejects(pdf.open('book1'), { code: 'missing' });
  await pdf.close('book1');
});

test('close while the file is still being opened', async (t) => {
  const { pdf, root } = setup(t);
  const opening = pdf.open('book1').catch((e) => e.code);
  await pdf.close('book1');
  await opening;
  isOpen(root, false);
});

test('closes a file nobody reads, and opens it again when needed', async (t) => {
  const { pdf, root, data } = setup(t, { idleMs: 60 });
  await pdf.open('book1');
  isOpen(root, true);
  await new Promise((r) => setTimeout(r, 200));
  isOpen(root, false);
  assert.ok((await pdf.read('book1', 5, 50)).equals(data.subarray(5, 50)));
  isOpen(root, true);
  await pdf.closeAll();
  isOpen(root, false);
});
