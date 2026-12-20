// Main-process side of PDF handling: talks to pdf-worker.mjs on a background thread.
const { Worker } = require('node:worker_threads');
const path = require('node:path');

const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const workerFile = path.join(__dirname, 'pdf-worker.mjs');

class PdfWorker {
  constructor() {
    this.worker = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  ensure() {
    if (this.worker) return this.worker;
    const w = new Worker(workerFile, { workerData: { pdfjsDir } });
    w.on('message', (msg) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      if (msg.type === 'progress') { if (p.onProgress) p.onProgress(msg.done, msg.total); return; }
      this.pending.delete(msg.id);
      if (msg.type === 'error') p.reject(Object.assign(new Error(msg.message), { code: msg.code }));
      else p.resolve(msg);
    });
    const failAll = (err) => {
      // a crashed worker's late 'exit' must not cancel the work of the new worker that replaced it
      if (this.worker !== w) return;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.worker = null;
    };
    w.on('error', (err) => failAll(Object.assign(new Error('Reading the PDF failed: ' + err.message), { code: 'failed' })));
    w.on('exit', (code) => { if (code !== 0) failAll(Object.assign(new Error('Reading the PDF stopped unexpectedly.'), { code: 'failed' })); else if (this.worker === w) this.worker = null; });
    this.worker = w;
    return w;
  }

  run(task, onProgress) {
    const w = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      w.postMessage({ id, ...task });
    });
  }

  /** Returns { numPages, title, pages: [{ n, text }] } */
  async extract(filePath, onProgress) {
    const r = await this.run({ type: 'extract', path: filePath }, onProgress);
    return { numPages: r.numPages, title: r.title, pages: r.pages };
  }

  /** Returns a Buffer holding a new PDF with only pages from..to (1-based, inclusive). */
  async subset(filePath, from, to) {
    const r = await this.run({ type: 'subset', path: filePath, from, to });
    return Buffer.from(r.bytes);
  }

  stop() {
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    for (const p of this.pending.values()) p.reject(Object.assign(new Error('Reading the PDF was stopped.'), { code: 'failed' }));
    this.pending.clear();
  }
}

module.exports = { PdfWorker };
