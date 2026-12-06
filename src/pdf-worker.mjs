// Runs inside a Node worker thread so that reading huge PDFs never freezes the app window.
// Messages in:  { id, type: 'extract', path }  |  { id, type: 'subset', path, from, to }
// Messages out: { id, type: 'progress', done, total } | { id, type: 'result', ... } | { id, type: 'error', code, message }
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const pdfjsDir = workerData.pdfjsDir; // folder of the pdfjs-dist package
const pdfjs = await import(pathToFileURL(path.join(pdfjsDir, 'legacy', 'build', 'pdf.mjs')).href);
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(pdfjsDir, 'legacy', 'build', 'pdf.worker.mjs')).href;

let pdfLib = null;
const subsetCache = new Map(); // path -> PDFDocument (pdf-lib)

function cleanPageText(raw) {
  let t = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  t = t.replace(/[ \t ]+/g, ' ');
  // join words hyphenated across line breaks: "impor-\ntant" -> "important"
  t = t.replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2');
  t = t.split('\n').map((l) => l.trim()).join('\n');
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

// pdf.js wants folder names that end with "/" (a Windows path ends with "\\" and was refused).
// Forward slashes work for reading files on Windows too.
function dirUrl(dir) {
  return dir.split(/[\\/]/).join('/').replace(/\/+$/, '') + '/';
}

async function extract(id, filePath) {
  const data = new Uint8Array(await fs.readFile(filePath));
  const task = pdfjs.getDocument({
    data,
    cMapUrl: dirUrl(path.join(pdfjsDir, 'cmaps')),
    cMapPacked: true,
    standardFontDataUrl: dirUrl(path.join(pdfjsDir, 'standard_fonts')),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    if (err && err.name === 'PasswordException') {
      throw Object.assign(new Error('This PDF is protected with a password. Please remove the password and try again.'), { code: 'password' });
    }
    throw Object.assign(new Error('This file could not be read as a PDF. It may be damaged.'), { code: 'invalid' });
  }
  let title = '';
  try {
    const meta = await doc.getMetadata();
    title = (meta && meta.info && typeof meta.info.Title === 'string' ? meta.info.Title : '').trim();
  } catch { /* metadata is optional */ }

  const total = doc.numPages;
  const pages = [];
  for (let n = 1; n <= total; n++) {
    let text = '';
    try {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let lastY = null;
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        const y = item.transform ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && !text.endsWith('\n')) text += '\n';
        text += item.str;
        if (item.hasEOL) text += '\n';
        lastY = y;
      }
      page.cleanup();
    } catch {
      text = '';
    }
    pages.push({ n, text: cleanPageText(text) });
    if (n % 5 === 0 || n === total) parentPort.postMessage({ id, type: 'progress', done: n, total });
  }
  await task.destroy();
  parentPort.postMessage({ id, type: 'result', numPages: total, title, pages });
}

async function subset(id, filePath, from, to) {
  if (!pdfLib) pdfLib = await import('pdf-lib');
  let src = subsetCache.get(filePath);
  if (!src) {
    const bytes = await fs.readFile(filePath);
    src = await pdfLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    subsetCache.clear();
    subsetCache.set(filePath, src);
  }
  const out = await pdfLib.PDFDocument.create();
  const indices = [];
  for (let i = from - 1; i <= to - 1 && i < src.getPageCount(); i++) indices.push(i);
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  const bytes = await out.save();
  parentPort.postMessage({ id, type: 'result', bytes }, [bytes.buffer]);
}

parentPort.on('message', async (msg) => {
  try {
    if (msg.type === 'extract') await extract(msg.id, msg.path);
    else if (msg.type === 'subset') await subset(msg.id, msg.path, msg.from, msg.to);
    else throw new Error('Unknown task ' + msg.type);
  } catch (err) {
    parentPort.postMessage({ id: msg.id, type: 'error', code: err.code || 'failed', message: err.message || String(err) });
  }
});
