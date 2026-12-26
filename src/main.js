const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, ClipboardItem, net } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { PdfWorker } = require('./pdf');
const { createPdfSource } = require('./pdf-source');
const { watchGpu, reviveWindow } = require('./gpu-watch');
const { ownFile } = require('./own-file');
const { Library, Settings } = require('./store');
const { runNotes, runQuiz, NO_CONTENT, JobError } = require('./jobs');
const { LocalAI, CATALOG, defaultModelId } = require('./local-ai');
const { estimateNotes, estimateQuiz } = require('./planner');
const { LANGUAGES } = require('./prompts');
const { stripEmoji } = require('./renderer/noemoji');

app.setName('Study Notes Maker');
if (process.env.STUDYNOTES_USER_DATA) app.setPath('userData', process.env.STUDYNOTES_USER_DATA);

let win = null;
let lib = null;
let settings = null;
let ai = null;
const pdfWorker = new PdfWorker();
let pdfSource = null; // gives the reader the PDFs of the library, piece by piece
let gpu = null; // keeps an eye on the graphics process while 3D is on
let currentJob = null; // { docId, kind, ctrl, ended } - the AI does one job at a time

// If something goes wrong while starting, write it down and tell the user instead of
// silently doing nothing.
function logProblem(where, err) {
  const text = `[${new Date().toISOString()}] ${where}: ${err && err.stack ? err.stack : String(err)}\n`;
  try {
    const dir = app.getPath('userData');
    require('node:fs').mkdirSync(dir, { recursive: true });
    require('node:fs').appendFileSync(path.join(dir, 'hata-kaydi.txt'), text);
  } catch { /* nothing more we can do */ }
  return text;
}
let startupDone = false;
process.on('uncaughtException', (err) => {
  const text = logProblem('uncaughtException', err);
  if (!startupDone) {
    try { dialog.showErrorBox('Study Notes Maker açılamadı', 'Uygulama açılırken bir sorun oldu. Lütfen bu mesajın ekran görüntüsünü gönderin.\n\n' + text.slice(0, 1500)); } catch { /* ignore */ }
    app.exit(1);
  }
});
process.on('unhandledRejection', (err) => { logProblem('unhandledRejection', err); });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // a second click on the app brings the open window to the front (and shows it if it was hidden)
  app.on('second-instance', () => {
    if (!app.isReady()) return;
    if (!win || win.isDestroyed()) { createWindow(); return; }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('event', channel, payload);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Add PDF…', accelerator: 'CmdOrCtrl+O', click: () => send('menu', 'add-pdf') },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('menu', 'settings') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600,
    title: 'Study Notes Maker', backgroundColor: '#1d5c4d', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.once('ready-to-show', () => { if (win && !win.isDestroyed()) win.show(); });
  // some graphics drivers never send 'ready-to-show': show the window anyway after a moment
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) win.show(); }, 3000);
  const page = path.join(__dirname, 'renderer', 'index.html');
  const here = win;
  reviveWindow({ win, log: (text) => logProblem('render-process-gone', text), load: () => here.loadFile(page, { hash: 'flat' }) });
  win.loadFile(page);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });
  win.on('closed', () => { win = null; });
}

function errPayload(err) {
  return { ok: false, error: (err && err.message) || String(err), code: (err && err.code) || 'error' };
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) { return errPayload(err); }
  });
}

async function chosenModel() {
  const s = await settings.get();
  return CATALOG[s.model] ? s.model : defaultModelId();
}

async function speedOf(modelId) {
  const s = await settings.get();
  const measured = s.speed && s.speed[modelId];
  const guess = CATALOG[modelId] ? CATALOG[modelId].speed : { promptTps: 90, genTps: 9 };
  return measured && measured.promptTps > 0 && measured.genTps > 0 ? measured : guess;
}

/** Remembers how fast the model really runs on this computer (smoothed). */
function speedRecorder(modelId) {
  return (stats) => {
    if (!stats || stats.promptTokens < 200 || stats.genTokens < 40) return;
    speedOf(modelId).then((old) => {
      const mix = (a, b) => (a ? a * 0.5 + b * 0.5 : b);
      settings.save({ speed: { [modelId]: { promptTps: mix(old.promptTps, stats.promptTps), genTps: mix(old.genTps, stats.genTps) } } }).catch(() => {});
    });
  };
}

async function docState(id) {
  const meta = await lib.meta(id);
  if (!meta) return null;
  const notes = await lib.notes(id);
  const running = currentJob && currentJob.docId === id && currentJob.kind === 'notes';
  if (notes && notes.status === 'working' && !running) {
    notes.status = 'stopped';
    notes.error = 'interrupted';
    for (const s of notes.sections) if (s.status === 'working') { s.status = 'waiting'; s.markdown = ''; }
    if (notes.overview && notes.overview.status === 'working') notes.overview.status = 'waiting';
  }
  const quizzes = await lib.quizzes(id);
  return { meta, notes, quizzes, busy: { notes: !!running, quiz: !!(currentJob && currentJob.docId === id && currentJob.kind === 'quiz') } };
}

async function prepareAI() {
  const modelId = await chosenModel();
  if (!(await ai.isDownloaded(modelId))) throw new JobError('no_model');
  if (ai.modelId !== modelId) {
    send('ai:loading', { loading: true });
    try { await ai.load(modelId); } catch (e) { throw new JobError('load_failed', String((e && e.message) || e)); } finally { send('ai:loading', { loading: false }); }
  }
  return modelId;
}

function startJob(docId, kind) {
  if (currentJob) throw new JobError('busy', JSON.stringify({ docId: currentJob.docId, kind: currentJob.kind }));
  const ctrl = new AbortController();
  let markEnded;
  const ended = new Promise((r) => { markEnded = r; });
  currentJob = { docId, kind, ctrl, ended, markEnded };
  send('job', { docId, kind, running: true });
  return ctrl;
}
function endJob(docId, kind) {
  if (currentJob) currentJob.markEnded();
  currentJob = null;
  send('job', { docId, kind, running: false });
}

function registerIpc() {
  handle('app:info', async () => ({
    version: app.getVersion(), platform: process.platform,
    languages: Object.entries(LANGUAGES).map(([id, l]) => ({ id, ...l })),
    sysLang: app.getLocale(),
  }));
  handle('settings:get', () => settings.get());
  handle('settings:save', (patch) => settings.save(patch || {}));

  handle('ai:status', async () => ({ ...(await ai.status()), chosen: await chosenModel(), busy: currentJob ? { docId: currentJob.docId, kind: currentJob.kind } : null }));
  handle('ai:download', async (id) => {
    const modelId = CATALOG[id] ? id : await chosenModel();
    try {
      await ai.download(modelId, (done, total) => send('ai:download', { id: modelId, done, total }));
      send('ai:download', { id: modelId, finished: true });
      return true;
    } catch (e) {
      // "already downloading" is not a failure: the download that is running carries on
      if (e.code !== 'busy') send('ai:download', { id: modelId, failed: true, code: e.code || 'error' });
      throw e;
    }
  });
  handle('ai:cancelDownload', (id) => { ai.cancelDownload(id); return true; });
  handle('ai:remove', async (id) => {
    if (currentJob) throw new JobError('busy');
    await ai.removeModel(id);
    return true;
  });

  handle('library:list', () => lib.list());
  // the notebook shelf: every document with a short summary of its notes and tests
  handle('library:shelf', async () => {
    const docs = await lib.list();
    const out = [];
    for (const d of docs) {
      const notes = await lib.notes(d.id);
      let n = null;
      if (notes) {
        const c = { done: 0, total: 0 };
        for (const s of notes.sections) { if (s.status === 'skipped') continue; c.total++; if (s.status === 'done') c.done++; }
        n = { status: notes.status, from: notes.settings.from, to: notes.settings.to, done: c.done, total: c.total };
      }
      const quizzes = (await lib.quizzes(d.id)).length;
      const busy = currentJob && currentJob.docId === d.id ? currentJob.kind : null;
      out.push({ ...d, notes: n, quizzes, busy });
    }
    return out;
  });
  handle('library:pick', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    return r.canceled ? [] : r.filePaths;
  });
  handle('library:add', async (filePath) => {
    if (typeof filePath !== 'string' || !/\.pdf$/i.test(filePath)) throw new JobError('not_pdf');
    const st = await fsp.stat(filePath).catch(() => null);
    if (!st || !st.isFile()) throw new JobError('not_found');
    return lib.add(filePath, (p) => pdfWorker.extract(p, (done, total) => send('library:progress', { file: filePath, done, total })));
  });
  handle('library:get', (id) => docState(id));
  handle('library:rename', (id, name) => lib.rename(id, name));
  handle('library:remove', async (id) => {
    if (currentJob && currentJob.docId === id) {
      // stop the AI and let it finish saving first; otherwise its last save can land in the
      // folder while it is being deleted and leave the copied PDF behind on the disk
      const job = currentJob;
      job.ctrl.abort();
      await Promise.race([job.ended, new Promise((r) => setTimeout(r, 15000))]);
    }
    await pdfSource.close(id); // Windows does not delete a file that is open
    await lib.remove(id);
    return true;
  });

  // reading a PDF: its bytes, what pdf.js needs beside them, and the saved text for the search
  for (const name of ['open', 'read', 'close', 'asset', 'pages']) handle('pdf:' + name, (...args) => pdfSource[name](...args));
  handle('reading:get', (id) => lib.reading(id));
  handle('reading:save', async (id, state) => { await lib.saveReading(id, state); return true; });
  handle('app:file', (name) => ownFile(name));
  handle('gpu:state', () => ({ ...gpu.state(), diedLastTime: gpu.diedLastTime() }));
  handle('gpu:starting', () => { gpu.starting(); return true; });
  handle('gpu:fine', () => { gpu.fine(); return true; });

  handle('notes:estimate', async (id, opts) => {
    const meta = await lib.meta(id);
    const pages = await lib.pages(id);
    const from = Math.max(1, Math.min(meta.numPages, parseInt(opts.from, 10) || 1));
    const to = Math.max(from, Math.min(meta.numPages, parseInt(opts.to, 10) || meta.numPages));
    return estimateNotes(pages, from, to, opts.detail, await speedOf(await chosenModel()));
  });
  handle('notes:start', async (id, opts) => {
    if (!(await ai.isDownloaded(await chosenModel()))) throw new JobError('no_model');
    const ctrl = startJob(id, 'notes');
    (async () => {
      try {
        const modelId = await prepareAI();
        await runNotes({ lib, ai, docId: id, opts: opts || {}, modelId, emit: send, signal: ctrl.signal, onSpeed: speedRecorder(modelId) });
      } catch (err) {
        send('notes:state', { docId: id, status: 'stopped', error: (err && err.code) || 'error', detail: err && err.message });
      } finally {
        endJob(id, 'notes');
      }
    })();
    return true;
  });
  handle('notes:cancel', (id) => { if (currentJob && currentJob.docId === id && currentJob.kind === 'notes') currentJob.ctrl.abort(); return true; });
  handle('notes:delete', async (id) => {
    if (currentJob && currentJob.docId === id && currentJob.kind === 'notes') throw new JobError('busy');
    await lib.deleteNotes(id);
    return true;
  });
  handle('notes:markdown', async (id) => {
    const meta = await lib.meta(id);
    const notes = await lib.notes(id);
    if (!notes) throw new JobError('nothing');
    return notesToMarkdown(meta, notes);
  });

  handle('quiz:estimate', async (id, opts) => {
    const meta = await lib.meta(id);
    const pages = await lib.pages(id);
    const from = Math.max(1, Math.min(meta.numPages, parseInt(opts.from, 10) || 1));
    const to = Math.max(from, Math.min(meta.numPages, parseInt(opts.to, 10) || meta.numPages));
    return estimateQuiz(pages, from, to, Math.max(1, Math.min(60, parseInt(opts.count, 10) || 10)), await speedOf(await chosenModel()));
  });
  handle('quiz:create', async (id, opts) => {
    if (!(await ai.isDownloaded(await chosenModel()))) throw new JobError('no_model');
    const ctrl = startJob(id, 'quiz');
    try {
      const modelId = await prepareAI();
      return await runQuiz({ lib, ai, docId: id, opts: opts || {}, modelId, emit: send, signal: ctrl.signal, onSpeed: speedRecorder(modelId) });
    } finally {
      endJob(id, 'quiz');
    }
  });
  handle('quiz:cancel', (id) => { if (currentJob && currentJob.docId === id && currentJob.kind === 'quiz') currentJob.ctrl.abort(); return true; });
  handle('quiz:save', async (id, quiz) => {
    const existing = await lib.quiz(id, quiz.id);
    if (!existing) throw new JobError('not_found');
    existing.answers = quiz.answers && typeof quiz.answers === 'object' ? quiz.answers : {};
    existing.submitted = !!quiz.submitted;
    existing.score = quiz.score || null;
    await lib.saveQuiz(id, existing);
    return existing;
  });
  handle('quiz:delete', (id, qid) => lib.deleteQuiz(id, qid));

  handle('export:pdf', (title, bodyHtml, fileName) => exportPdf(title, bodyHtml, fileName));
  handle('export:markdown', async (id, label) => {
    const meta = await lib.meta(id);
    const notes = await lib.notes(id);
    if (!notes) throw new JobError('nothing');
    const r = await dialog.showSaveDialog(win, { defaultPath: safeFileName(meta.name + ' - ' + (label || 'notes')) + '.md', filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (r.canceled || !r.filePath) return false;
    await fsp.writeFile(r.filePath, notesToMarkdown(meta, notes), 'utf8');
    return r.filePath;
  });
  handle('clipboard:rich', async (html, text) => {
    await clipboard.write([new ClipboardItem({ 'text/html': String(html), 'text/plain': String(text) })]);
    return true;
  });
}

function safeFileName(s) {
  return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'notes';
}

function notesToMarkdown(meta, notes) {
  const parts = [`# ${meta.name}`, ''];
  if (notes.overview && notes.overview.markdown) parts.push(notes.overview.markdown, '');
  for (const s of notes.sections) {
    if (s.status !== 'done' || !s.markdown || s.markdown === NO_CONTENT) continue;
    parts.push('---', `*${s.from}–${s.to}*`, '', s.markdown, '');
  }
  return stripEmoji(parts.join('\n'));
}

async function exportPdf(title, bodyHtml, fileName) {
  const r = await dialog.showSaveDialog(win, { defaultPath: safeFileName(fileName || title) + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return false;
  const css = await fsp.readFile(path.join(__dirname, 'renderer', 'print.css'), 'utf8');
  // the math formulas need KaTeX's styles and fonts; point the fonts at the app's own copy
  const kdir = path.join(__dirname, 'renderer', 'vendor', 'katex');
  const kfonts = require('node:url').pathToFileURL(path.join(kdir, 'fonts')).href;
  const kcss = (await fsp.readFile(path.join(kdir, 'katex.min.css'), 'utf8')).replace(/url\(fonts\//g, `url(${kfonts}/`);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src file:"><title>${escapeHtml(title)}</title><style>${kcss}</style><style>${css}</style></head><body>${bodyHtml}</body></html>`;
  const tmp = path.join(os.tmpdir(), 'studynotes-print-' + Date.now() + '.html');
  await fsp.writeFile(tmp, html, 'utf8');
  const pw = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await pw.loadFile(tmp);
    const pdf = await pw.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
      displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    await fsp.writeFile(r.filePath, pdf);
  } finally {
    pw.destroy();
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
  return r.filePath;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

app.whenReady().then(() => {
  lib = new Library(path.join(app.getPath('userData'), 'library'));
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
  ai = new LocalAI(path.join(app.getPath('userData'), 'models'), (url, opts) => net.fetch(url, opts));
  pdfSource = createPdfSource({ lib });
  gpu = watchGpu({ app, file: path.join(app.getPath('userData'), '3d-starting'), log: (text) => logProblem('graphics', text), send: (state) => send('gpu', state) });
  buildMenu();
  registerIpc();
  createWindow();
  startupDone = true;
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch((err) => {
  const text = logProblem('startup', err);
  try { dialog.showErrorBox('Study Notes Maker açılamadı', 'Uygulama açılırken bir sorun oldu. Lütfen bu mesajın ekran görüntüsünü gönderin.\n\n' + text.slice(0, 1500)); } catch { /* ignore */ }
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (currentJob) currentJob.ctrl.abort();
  if (ai) for (const id of Object.keys(CATALOG)) ai.cancelDownload(id);
  pdfWorker.stop();
  app.quit();
});

// The window sends the last page and marks while it closes: let them reach the disk.
let savedAll = false;
app.on('will-quit', (e) => {
  if (savedAll || !gpu) return;
  e.preventDefault();
  savedAll = true;
  gpu.fine(); // closed in good order, so 3D did not bring the app down
  const saved = Promise.all([lib.saved(), pdfSource.closeAll()]).catch((err) => logProblem('quit', err));
  // not before this event is over: Electron ignores a quit() that comes while it still handles the first one, and the
  // app would live on without a window
  Promise.race([saved, new Promise((r) => setTimeout(r, 3000))]).then(() => setImmediate(() => app.quit()));
});
