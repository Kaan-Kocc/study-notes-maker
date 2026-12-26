'use strict';
// Main process side of reading a PDF: gives the window the bytes it asks for.
// The window names a document by its id and never sees a path. pdf.js reads a 100 MB book in small
// pieces this way, instead of keeping the whole file in memory.
const fsp = require('node:fs/promises');
const path = require('node:path');

const SAFE_ID = /^[a-z0-9]+$/;
const MAX_READ = 1024 * 1024;
const IDLE_MS = 2 * 60 * 1000;

// What pdf.js needs beside the PDF: character tables, the 14 standard fonts, decoders for scans.
const ASSETS = {
  cmaps: /\.bcmap$/,
  standard_fonts: /\.(pfb|ttf)$/,
  wasm: /\.wasm$/,
};

const problem = (code, message) => Object.assign(new Error(message), { code });

// On Windows another program, such as a virus scanner, may hold a file for a moment.
async function openPatiently(file) {
  for (let i = 0; ; i++) {
    try { return await fsp.open(file, 'r'); } catch (err) {
      if (i >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 60 * 2 ** i));
    }
  }
}

/**
 * lib: the Library of store.js. Every function answers with a promise that fails with an Error with a `code`:
 * 'bad_request', 'missing' (no such file), 'closed' (not open, or deleted while it was open).
 */
function createPdfSource({ lib, assetDir = path.dirname(require.resolve('pdfjs-dist/package.json')), idleMs = IDLE_MS }) {
  const docs = new Map(); // id -> { file: Promise<FileHandle> | null, size, timer }
  const assetNames = new Map(); // kind -> Promise<Set of file names>

  function checkId(id) {
    if (typeof id !== 'string' || !SAFE_ID.test(id)) throw problem('bad_request', 'Bad id');
  }

  function fileOf(id, doc) {
    if (!doc.file) {
      const file = openPatiently(lib.sourcePath(id));
      doc.file = file;
      file.catch(() => { if (doc.file === file) doc.file = null; }); // the next read tries again
    }
    clearTimeout(doc.timer);
    doc.timer = setTimeout(() => letGo(doc).catch(() => {}), idleMs);
    doc.timer.unref();
    return doc.file;
  }

  // The next read opens the file again. FileHandle.close() waits for reads that are still running.
  async function letGo(doc) {
    clearTimeout(doc.timer);
    const file = doc.file;
    doc.file = null;
    const handle = await Promise.resolve(file).catch(() => null);
    if (handle) await handle.close();
  }

  async function open(id) {
    checkId(id);
    if (!docs.has(id)) docs.set(id, { file: null, size: 0, timer: null });
    const doc = docs.get(id);
    try {
      doc.size = (await (await fileOf(id, doc)).stat()).size;
    } catch (err) {
      if (docs.get(id) === doc) docs.delete(id);
      await letGo(doc);
      throw problem('missing', `This PDF could not be opened (${err.code || err.message}).`);
    }
    return { size: doc.size };
  }

  async function read(id, begin, end) {
    checkId(id);
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end - begin > MAX_READ) {
      throw problem('bad_request', 'Bad range');
    }
    const doc = docs.get(id);
    if (!doc) throw problem('closed', 'This PDF is not open.');
    if (begin >= doc.size) throw problem('bad_request', 'Bad range');
    const bytes = Buffer.allocUnsafeSlow(Math.min(end, doc.size) - begin); // not from Node's shared pool: it goes to the window as it is
    let got = 0;
    try {
      const file = await fileOf(id, doc);
      while (got < bytes.length) {
        const { bytesRead } = await file.read(bytes, got, bytes.length - got, begin + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
    } catch (err) {
      if (docs.get(id) !== doc) throw problem('closed', 'This PDF was closed.');
      throw problem('missing', `This PDF could not be read (${err.code || err.message}).`);
    }
    if (got < bytes.length) throw problem('missing', 'This PDF is shorter than it was.');
    return bytes;
  }

  /** Resolves when the file is really closed, so that it can be deleted, on Windows too. Later reads fail until open(). */
  async function close(id) {
    checkId(id);
    const doc = docs.get(id);
    if (!doc) return;
    docs.delete(id);
    await letGo(doc);
  }

  async function asset(kind, name) {
    if (typeof kind !== 'string' || !Object.hasOwn(ASSETS, kind) || typeof name !== 'string') throw problem('bad_request', 'Bad asset');
    if (!assetNames.has(kind)) {
      assetNames.set(kind, fsp.readdir(path.join(assetDir, kind)).then((all) => new Set(all.filter((n) => ASSETS[kind].test(n)))));
    }
    if (!(await assetNames.get(kind)).has(name)) throw problem('bad_request', 'Bad asset');
    return fsp.readFile(path.join(assetDir, kind, name));
  }

  /** The text of every page as it was saved when the PDF was added: [{ n, text }]. */
  async function pages(id) {
    checkId(id);
    return lib.pages(id);
  }

  async function closeAll() {
    await Promise.all([...docs.keys()].map(close));
  }

  return { open, read, close, asset, pages, closeAll };
}

module.exports = { createPdfSource, MAX_READ };
