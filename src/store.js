// Saves documents, notes, tests and settings in the app's own folder on this computer.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function writeJsonAtomic(file, data) {
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
  await fsp.rename(tmp, file);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}

function newId() {
  return Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

const SAFE_ID = /^[a-z0-9]+$/;

class Library {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
    this.pagesCache = new Map();
  }

  dir(id) {
    if (!SAFE_ID.test(String(id))) throw new Error('Bad id');
    return path.join(this.root, id);
  }
  sourcePath(id) { return path.join(this.dir(id), 'source.pdf'); }

  async list() {
    let entries = [];
    try { entries = await fsp.readdir(this.root, { withFileTypes: true }); } catch { return []; }
    const docs = [];
    for (const e of entries) {
      if (!e.isDirectory() || !SAFE_ID.test(e.name)) continue;
      const meta = await readJson(path.join(this.root, e.name, 'meta.json'), null);
      if (meta && meta.ready) docs.push(meta);
    }
    docs.sort((a, b) => b.addedAt - a.addedAt);
    return docs;
  }

  /** Copies the PDF into the library and stores its text. extractFn(path) -> { numPages, pages, title } */
  async add(filePath, extractFn) {
    const id = newId();
    const dir = this.dir(id);
    await fsp.mkdir(dir, { recursive: true });
    try {
      await fsp.copyFile(filePath, this.sourcePath(id));
      const r = await extractFn(this.sourcePath(id));
      if (!r.numPages) throw Object.assign(new Error('This PDF has no pages.'), { code: 'invalid' });
      await writeJsonAtomic(path.join(dir, 'pages.json'), r.pages);
      const base = path.basename(filePath).replace(/\.pdf$/i, '');
      const meta = {
        id, name: base, fileName: path.basename(filePath), numPages: r.numPages,
        chars: r.pages.reduce((a, p) => a + p.text.length, 0),
        addedAt: Date.now(), ready: true,
      };
      await writeJsonAtomic(path.join(dir, 'meta.json'), meta);
      this.pagesCache.set(id, r.pages);
      return meta;
    } catch (err) {
      await fsp.rm(dir, { recursive: true, force: true });
      throw err;
    }
  }

  async meta(id) { return readJson(path.join(this.dir(id), 'meta.json'), null); }

  async pages(id) {
    if (this.pagesCache.has(id)) return this.pagesCache.get(id);
    const pages = await readJson(path.join(this.dir(id), 'pages.json'), null);
    if (!pages) throw new Error('The saved text of this document is missing. Please add the PDF again.');
    this.pagesCache.clear();
    this.pagesCache.set(id, pages);
    return pages;
  }

  async rename(id, name) {
    const meta = await this.meta(id);
    if (!meta) return null;
    meta.name = String(name).trim().slice(0, 200) || meta.name;
    await writeJsonAtomic(path.join(this.dir(id), 'meta.json'), meta);
    return meta;
  }

  async remove(id) {
    this.pagesCache.delete(id);
    await fsp.rm(this.dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  async notes(id) {
    const n = await readJson(path.join(this.dir(id), 'notes.json'), null);
    // a damaged notes file must not break the whole library
    return n && typeof n === 'object' && Array.isArray(n.sections) && n.settings ? n : null;
  }
  async saveNotes(id, notes) { await writeJsonAtomic(path.join(this.dir(id), 'notes.json'), notes); }
  async deleteNotes(id) { await fsp.rm(path.join(this.dir(id), 'notes.json'), { force: true }); }

  quizDir(id) { return path.join(this.dir(id), 'tests'); }
  async quizzes(id) {
    let files = [];
    try { files = await fsp.readdir(this.quizDir(id)); } catch { return []; }
    const out = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const q = await readJson(path.join(this.quizDir(id), f), null);
      if (q && typeof q === 'object' && Array.isArray(q.questions) && q.settings) out.push(q);
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }
  async saveQuiz(id, quiz) {
    if (!SAFE_ID.test(String(quiz.id))) throw new Error('Bad id');
    await fsp.mkdir(this.quizDir(id), { recursive: true });
    await writeJsonAtomic(path.join(this.quizDir(id), quiz.id + '.json'), quiz);
  }
  async quiz(id, qid) {
    if (!SAFE_ID.test(String(qid))) throw new Error('Bad id');
    return readJson(path.join(this.quizDir(id), qid + '.json'), null);
  }
  async deleteQuiz(id, qid) {
    if (!SAFE_ID.test(String(qid))) throw new Error('Bad id');
    await fsp.rm(path.join(this.quizDir(id), qid + '.json'), { force: true });
  }
}

class Settings {
  constructor(file) {
    this.file = file;
    this.data = null;
  }
  async load() {
    if (!this.data) this.data = await readJson(this.file, {});
    // a damaged settings file (for example "null") must not stop the app from opening
    if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
    return this.data;
  }
  async get() {
    const d = await this.load();
    return {
      model: typeof d.model === 'string' ? d.model : '',
      language: typeof d.language === 'string' && d.language ? d.language : 'auto',
      uiLang: typeof d.uiLang === 'string' ? d.uiLang : '',
      speed: d.speed && typeof d.speed === 'object' ? d.speed : {},
    };
  }
  async save(patch) {
    const d = await this.load();
    for (const k of ['model', 'language', 'uiLang']) if (typeof patch[k] === 'string') d[k] = patch[k];
    if (patch.speed && typeof patch.speed === 'object') d.speed = { ...(d.speed || {}), ...patch.speed };
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    await writeJsonAtomic(this.file, d);
    return this.get();
  }
}

module.exports = { Library, Settings, newId };
