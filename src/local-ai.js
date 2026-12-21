// The free, offline AI: a small language model that runs on this computer (llama.cpp via node-llama-cpp).
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

const CATALOG = {
  'qwen3-4b': {
    id: 'qwen3-4b',
    file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    url: 'https://huggingface.co/lmstudio-community/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    bytes: 2497280448,
    sha256: '8cdb57cbb880d313736a9bc4e3d3d2485f145b5e19cf33783746e753e82641fc',
    minRamGB: 7,
    speed: { promptTps: 90, genTps: 9 }, // first guess for an ordinary laptop CPU; replaced by real measurements
  },
  'qwen3-1.7b': {
    id: 'qwen3-1.7b',
    file: 'Qwen3-1.7B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf',
    bytes: 1107409472,
    sha256: 'b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897',
    minRamGB: 4,
    speed: { promptTps: 200, genTps: 20 },
  },
};

// Only for automated tests: replace the catalog with a small local model.
if (process.env.STUDYNOTES_TEST_CATALOG) {
  const test = JSON.parse(process.env.STUDYNOTES_TEST_CATALOG);
  for (const k of Object.keys(CATALOG)) delete CATALOG[k];
  Object.assign(CATALOG, test);
}

function defaultModelId() {
  const ids = Object.keys(CATALOG);
  const ramGB = os.totalmem() / 1024 ** 3;
  const big = CATALOG[ids[0]];
  return ramGB >= big.minRamGB || ids.length === 1 ? ids[0] : ids[1];
}

class DownloadError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

class LocalAI {
  /** fetchFn: a fetch() implementation (Electron's net.fetch in the app, so the system proxy is used). */
  constructor(modelsDir, fetchFn) {
    this.dir = modelsDir;
    this.fetch = fetchFn;
    fs.mkdirSync(modelsDir, { recursive: true });
    this.llama = null;
    this.model = null;
    this.modelId = null;
    this.context = null;
    this.sequence = null;
    this.mod = null;
    this.loading = null;
    this.downloads = new Map(); // id -> { done, total, controller }
    // a connection that sends nothing for this long is dropped and the download goes on with a new one
    this.stallMs = 60000;
  }

  catalog() { return CATALOG; }
  modelPath(id) { return path.join(this.dir, CATALOG[id].file); }

  async isDownloaded(id) {
    const m = CATALOG[id];
    if (!m) return false;
    const st = await fsp.stat(this.modelPath(id)).catch(() => null);
    return !!(st && st.size === m.bytes);
  }

  async status() {
    const out = {};
    for (const id of Object.keys(CATALOG)) {
      const d = this.downloads.get(id);
      out[id] = {
        id, bytes: CATALOG[id].bytes, minRamGB: CATALOG[id].minRamGB,
        downloaded: await this.isDownloaded(id),
        downloading: !!d, done: d ? d.done : 0,
      };
    }
    return { models: out, ramGB: Math.round(os.totalmem() / 1024 ** 3), loaded: this.modelId, defaultId: defaultModelId() };
  }

  /** Downloads a model once, with resume and a checksum check. */
  async download(id, onProgress) {
    const m = CATALOG[id];
    if (!m) throw new DownloadError('Unknown model', 'unknown');
    if (await this.isDownloaded(id)) return true;
    if (this.downloads.has(id)) throw new DownloadError('Already downloading', 'busy');
    const controller = new AbortController();
    const state = { done: 0, total: m.bytes, controller };
    this.downloads.set(id, state);
    const part = this.modelPath(id) + '.part';
    try {
      // enough disk space?
      try {
        const sf = await fsp.statfs(this.dir);
        const free = sf.bavail * sf.bsize;
        const have = (await fsp.stat(part).catch(() => ({ size: 0 }))).size;
        if (free < m.bytes - have + 200 * 1024 * 1024) {
          throw new DownloadError(`not enough disk space (${(m.bytes / 1e9).toFixed(1)} GB needed)`, 'disk');
        }
      } catch (e) { if (e instanceof DownloadError) throw e; }

      let attempt = 0;
      for (;;) {
        try {
          await this.downloadOnce(m, part, state, onProgress, controller.signal);
          break;
        } catch (e) {
          if (controller.signal.aborted) throw new DownloadError('cancelled', 'cancelled');
          if (e instanceof DownloadError && e.code !== 'network') throw e;
          if (++attempt >= 6) throw new DownloadError('network', 'network');
          // wait a little before the next try, but stop at once when the download is cancelled
          await new Promise((r) => {
            const tm = setTimeout(r, 2000 * attempt);
            controller.signal.addEventListener('abort', () => { clearTimeout(tm); r(); }, { once: true });
          });
          if (controller.signal.aborted) throw new DownloadError('cancelled', 'cancelled');
        }
      }
      // verify
      const hash = crypto.createHash('sha256');
      await new Promise((resolve, reject) => {
        fs.createReadStream(part).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject);
      });
      if (hash.digest('hex') !== m.sha256) {
        await fsp.rm(part, { force: true });
        throw new DownloadError('The downloaded file was damaged. Please try again.', 'checksum');
      }
      await fsp.rename(part, this.modelPath(id));
      return true;
    } finally {
      this.downloads.delete(id);
    }
  }

  async downloadOnce(m, part, state, onProgress, outerSignal) {
    // this try has its own stop switch: the user's cancel, or a connection that went silent
    const attemptCtrl = new AbortController();
    const stopAttempt = () => attemptCtrl.abort();
    if (outerSignal.aborted) attemptCtrl.abort();
    else outerSignal.addEventListener('abort', stopAttempt, { once: true });
    let stalled = false;
    let watchdog = null;
    const feed = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => { stalled = true; attemptCtrl.abort(); }, this.stallMs);
    };
    feed();
    try {
      return await this.downloadAttempt(m, part, state, onProgress, attemptCtrl.signal, outerSignal, feed);
    } catch (e) {
      if (stalled && !outerSignal.aborted) throw new DownloadError('network', 'network');
      throw e;
    } finally {
      clearTimeout(watchdog);
      outerSignal.removeEventListener('abort', stopAttempt);
    }
  }

  async downloadAttempt(m, part, state, onProgress, signal, outerSignal, feed) {
    const have = (await fsp.stat(part).catch(() => ({ size: 0 }))).size;
    if (have > m.bytes) await fsp.rm(part, { force: true });
    const start = have > m.bytes ? 0 : have;
    if (start === m.bytes) return;
    let res;
    try {
      res = await this.fetch(m.url, { headers: start ? { Range: `bytes=${start}-` } : {}, signal, redirect: 'follow' });
    } catch (e) {
      if (outerSignal.aborted) throw e;
      throw new DownloadError('network', 'network');
    }
    feed();
    if (!(res.status === 200 || res.status === 206)) {
      throw new DownloadError(res.status >= 500 ? 'network' : `server answered ${res.status}`, res.status >= 500 ? 'network' : 'http');
    }
    const append = res.status === 206 && start > 0;
    const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
    // the file can fail to write (disk full, file locked by an antivirus …): stop and say so
    // instead of crashing, hanging, or blaming the internet connection
    let writeErr = null;
    const failed = new Promise((_r, j) => out.on('error', (err) => {
      writeErr = err;
      j(new DownloadError(err.code === 'ENOSPC' ? 'not enough disk space' : 'could not save the file: ' + err.message, err.code === 'ENOSPC' ? 'disk' : 'write'));
    }));
    failed.catch(() => {});
    state.done = append ? start : 0;
    let lastEmit = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), failed]);
        if (done) break;
        feed();
        if (!out.write(Buffer.from(value))) await Promise.race([new Promise((r) => out.once('drain', r)), failed]);
        state.done += value.length;
        const now = Date.now();
        if (onProgress && now - lastEmit > 300) { lastEmit = now; onProgress(state.done, m.bytes); }
      }
    } catch (e) {
      reader.cancel().catch(() => {});
      if (!writeErr) await new Promise((r) => out.end(r)); else out.destroy();
      if (outerSignal.aborted) throw e;
      if (e instanceof DownloadError) throw e;
      throw new DownloadError('network', 'network');
    }
    await Promise.race([new Promise((r) => out.end(r)), failed]);
    if (onProgress) onProgress(state.done, m.bytes);
    const size = (await fsp.stat(part)).size;
    if (size < m.bytes) throw new DownloadError('network', 'network');
    if (size > m.bytes) { await fsp.rm(part, { force: true }); throw new DownloadError('network', 'network'); }
  }

  cancelDownload(id) {
    const d = this.downloads.get(id);
    if (d) d.controller.abort();
  }

  async removeModel(id) {
    if (this.modelId === id) await this.unload();
    await fsp.rm(this.modelPath(id), { force: true });
    await fsp.rm(this.modelPath(id) + '.part', { force: true });
  }

  /** Loads the model into memory (once). */
  async load(id) {
    if (this.modelId === id && this.sequence) return;
    if (this.loading) await this.loading.catch(() => {});
    if (this.modelId === id && this.sequence) return;
    this.loading = (async () => {
      await this.unload();
      if (!this.mod) this.mod = await import('node-llama-cpp');
      if (!this.llama) {
        try {
          this.llama = await this.mod.getLlama({ gpu: 'auto', build: 'never', logLevel: 'error' });
        } catch {
          this.llama = await this.mod.getLlama({ gpu: false, build: 'never', logLevel: 'error' });
        }
      }
      let model;
      try {
        model = await this.llama.loadModel({ modelPath: this.modelPath(id) });
      } catch (e) {
        // GPU may not have enough memory: try again on the processor only.
        if (this.llama.gpu) {
          this.llama = await this.mod.getLlama({ gpu: false, build: 'never', logLevel: 'error' });
          model = await this.llama.loadModel({ modelPath: this.modelPath(id) });
        } else throw e;
      }
      let context;
      try {
        context = await model.createContext({ contextSize: { min: 4096, max: 8192 }, sequences: 1 });
      } catch (e) {
        // not enough memory for the context: free the model again, or the next try fails too
        try { await model.dispose(); } catch { /* ignore */ }
        throw e;
      }
      this.model = model;
      this.context = context;
      this.sequence = context.getSequence();
      this.modelId = id;
    })();
    try { await this.loading; } finally { this.loading = null; }
  }

  async unload() {
    try { if (this.context) await this.context.dispose(); } catch { /* ignore */ }
    try { if (this.model) await this.model.dispose(); } catch { /* ignore */ }
    this.context = null; this.model = null; this.sequence = null; this.modelId = null;
  }

  get contextSize() { return this.context ? this.context.contextSize : 4096; }

  countTokens(text) { return this.model ? this.model.tokenize(text).length : Math.ceil(text.length / 3); }

  /** Cuts text so that it fits into `maxTokens` tokens. */
  fitText(text, maxTokens) {
    if (this.countTokens(text) <= maxTokens) return text;
    let lo = 0; let hi = text.length;
    while (hi - lo > 200) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.countTokens(text.slice(0, mid)) <= maxTokens) lo = mid; else hi = mid;
    }
    return text.slice(0, lo);
  }

  async run({ system, user, maxTokens, signal, onText, grammar }) {
    if (!this.sequence) throw new Error('Model not loaded');
    await this.sequence.clearHistory();
    const session = new this.mod.LlamaChatSession({ contextSequence: this.sequence, systemPrompt: system, autoDisposeSequence: false });
    let full = '';
    const t0 = Date.now();
    let firstAt = 0;
    try {
      const text = await session.prompt(user, {
        maxTokens,
        signal,
        stopOnAbortSignal: false,
        grammar,
        temperature: grammar ? 0.4 : 0.5,
        repeatPenalty: { penalty: 1.08, lastTokens: 128 },
        budgets: { thoughtTokens: 0 },
        onTextChunk: (c) => { if (!firstAt) firstAt = Date.now(); full += c; if (onText) onText(full); },
      });
      const promptTokens = this.countTokens(system) + this.countTokens(user);
      const genTokens = this.countTokens(text);
      const promptSec = Math.max(0.05, ((firstAt || Date.now()) - t0) / 1000);
      const genSec = Math.max(0.05, (Date.now() - (firstAt || t0)) / 1000);
      return { text, stats: { promptTokens, genTokens, promptTps: promptTokens / promptSec, genTps: genTokens / genSec } };
    } finally {
      session.dispose({ disposeSequence: false });
    }
  }

  async generateText(opts) { return this.run(opts); }

  async generateJson({ schema, ...opts }) {
    const grammar = await this.llama.createGrammarForJsonSchema(schema);
    const r = await this.run({ ...opts, grammar });
    let data;
    try { data = grammar.parse(r.text); } catch { data = null; }
    return { data, stats: r.stats };
  }
}

module.exports = { LocalAI, CATALOG, defaultModelId, DownloadError };
