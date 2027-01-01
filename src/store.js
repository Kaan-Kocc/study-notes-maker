// Saves documents, notes, tests and settings in the app's own folder on this computer.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function writeJsonAtomic(file, data) {
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  try {
    await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
    for (let i = 0; ; i++) {
      try { await fsp.rename(tmp, file); return; } catch (err) {
        // on Windows a virus scanner may hold the file for a moment
        if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        await new Promise((r) => setTimeout(r, 60 * 2 ** i));
      }
    }
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}

function newId() {
  return Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

const SAFE_ID = /^[a-z0-9]+$/;
const MAX_READING = 2 * 1024 * 1024;

/** What the reader keeps about a PDF, with only the parts it may have. Null when it is nothing of the kind. */
function cleanReading(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const list = (v) => (Array.isArray(v) ? v : []);
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const whole = (v) => (Number.isSafeInteger(v) ? v : null);
  const isPage = (n) => Number.isSafeInteger(n) && n >= 1;
  const isRect = (q) => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite);
  const isMark = (m) => m && isPage(m.page) && list(m.rects).length > 0 && m.rects.every(isRect);
  return {
    v: 1,
    page: isPage(raw.page) ? raw.page : 1,
    pages: raw.pages === 'one' || raw.pages === 'two' ? raw.pages : 'auto',
    bookmarks: [...new Set(list(raw.bookmarks).filter(isPage))],
    marks: list(raw.marks).filter(isMark).map((m) => ({
      id: text(m.id, 40), page: m.page, color: text(m.color, 20), from: whole(m.from), to: whole(m.to), rects: m.rects, text: text(m.text, 20000), at: whole(m.at),
    })),
  };
}

class Library {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
    this.pagesCache = new Map();
    this.saves = new Map(); // id (marks) or id/test -> the last save, while it is running
  }

  /** Runs jobs on the same file one after the other, so that the newest state is the one that stays. */
  queue(key, job) {
    const run = Promise.resolve(this.saves.get(key)).then(job);
    const over = run.catch(() => {}).then(() => { if (this.saves.get(key) === over) this.saves.delete(key); });
    this.saves.set(key, over);
    return run;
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
    // a file that is written now would stay behind
    await Promise.all([...this.saves].filter(([key]) => key === id || key.startsWith(id + '/')).map(([, over]) => over));
    await fsp.rm(this.dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  async notes(id) {
    const n = await readJson(path.join(this.dir(id), 'notes.json'), null);
    // a damaged notes file must not break the whole library
    return n && typeof n === 'object' && Array.isArray(n.sections) && n.settings ? n : null;
  }
  async saveNotes(id, notes) { await writeJsonAtomic(path.join(this.dir(id), 'notes.json'), notes); }
  async deleteNotes(id) { await fsp.rm(path.join(this.dir(id), 'notes.json'), { force: true }); }

  /** Where the reader was in the PDF, with bookmarks and marks: { v, page, pages, bookmarks, marks }, or null. */
  async reading(id) {
    const file = path.join(this.dir(id), 'reading.json');
    let text;
    // a file that is there but cannot be read now is an error: an empty answer would be saved over all marks
    try { text = await fsp.readFile(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    try { return cleanReading(JSON.parse(text)); } catch {
      await fsp.rename(file, file + '.bad').catch(() => {});
      return null;
    }
  }
  async saveReading(id, state) {
    const file = path.join(this.dir(id), 'reading.json');
    const data = cleanReading(state);
    if (!data) throw Object.assign(new Error('Nothing to save.'), { code: 'bad_request' });
    if (Buffer.byteLength(JSON.stringify(data)) > MAX_READING) throw Object.assign(new Error('Too many marks to save.'), { code: 'too_big' });
    await this.queue(id, () => writeJsonAtomic(file, data));
  }
  /** Resolves when nothing is being written any more. */
  async saved() { await Promise.all(this.saves.values()); }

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
  /** Saves the answers of a test that is there. Counted in saved(), so the last answer is kept when the app closes. */
  async answerQuiz(id, { id: qid, answers, submitted, score }) {
    return this.queue(id + '/' + qid, async () => {
      const quiz = await this.quiz(id, qid);
      if (!quiz) throw Object.assign(new Error('This test is not there any more.'), { code: 'not_found' });
      quiz.answers = answers && typeof answers === 'object' ? answers : {};
      quiz.submitted = !!submitted;
      quiz.score = score || null;
      await this.saveQuiz(id, quiz);
      return quiz;
    });
  }
  async deleteQuiz(id, qid) {
    if (!SAFE_ID.test(String(qid))) throw new Error('Bad id');
    const file = path.join(this.quizDir(id), qid + '.json');
    await this.queue(id + '/' + qid, () => fsp.rm(file, { force: true }));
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
