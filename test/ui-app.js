// End-to-end checks of what happens at the same time in the real app window: questions, tests and notes. Needs no AI model.
// Usage: xvfb-run -a node test/ui-app.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { _electron: electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const PDFS = process.env.TEST_PDFS || '/home/user/testpdfs';
const pdf = (name) => path.join(PDFS, name + '.pdf');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-app-'));
const library = path.join(userData, 'library');
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };
let passed = 0;
function check(cond, msg) { if (!cond) throw new Error('CHECK FAILED: ' + msg); passed += 1; console.log('  ok -', msg); }

const quiz = (id) => ({
  id, createdAt: 1, settings: { from: 1, to: 3, count: 1, types: ['short_answer'], difficulty: 'mixed', lang: 'English' },
  questions: [{ type: 'short_answer', question: 'What is ATP used for?', options: [], correct: -1, answer: 'Energy', explanation: '', page: 1 }],
  answers: {}, submitted: false, made: 1,
});
const part = (from, to, markdown) => ({ from, to, mode: 'text', status: markdown ? 'done' : 'waiting', markdown, error: '' });
const notes = (status, sections) => ({
  createdAt: 1, status, error: status === 'done' ? '' : 'stopped', sections, timing: {}, overview: { status: status === 'done' ? 'done' : 'waiting', markdown: '', error: '' },
  settings: { from: 1, to: 3, detail: 'standard', language: 'auto', lang: 'English', model: 'bad' },
});
function addDoc(id, name, extra = {}) {
  const dir = path.join(library, id);
  write(path.join(dir, 'meta.json'), { id, name, fileName: name + '.pdf', numPages: 3, chars: 3000, addedAt: 1, ready: true });
  write(path.join(dir, 'pages.json'), [1, 2, 3].map((n) => ({ n, text: 'The cell makes energy. '.repeat(40) })));
  fs.copyFileSync(pdf('pages-3'), path.join(dir, 'source.pdf'));
  if (extra.notes) write(path.join(dir, 'notes.json'), extra.notes);
  for (const q of extra.quizzes || []) write(path.join(dir, 'tests', q.id + '.json'), q);
}

(async () => {
  write(path.join(userData, 'settings.json'), { uiLang: 'en', language: 'auto' });
  // an AI that is there, but is no model: it cannot start
  fs.mkdirSync(path.join(userData, 'models'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'models', 'bad.gguf'), Buffer.alloc(1024));
  addDoc('tests', 'With tests', { quizzes: [quiz('q1'), quiz('q2')] });
  addDoc('numbers', 'Numbers', { notes: notes('done', [
    part(1, 2, '## 1. Cells\n### 1914 events\n- a\n### 3 types of rock\n- b'), part(3, 3, '## 19. Yüzyıl\n### 1. Water\n- c\n### 2. Air\n- d')]) });
  addDoc('half', 'Half done', { notes: notes('stopped', [part(1, 2, '## X\n- a'), part(3, 3, '')]) });

  const catalog = JSON.stringify({ bad: { id: 'bad', file: 'bad.gguf', url: 'http://127.0.0.1:9/none', bytes: 1024, sha256: 'x', minRamGB: 1, speed: { promptTps: 150, genTps: 15 } } });
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'],
    env: { ...process.env, STUDYNOTES_USER_DATA: userData, STUDYNOTES_TEST_CATALOG: catalog } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  await page.waitForSelector('#main > *');
  await page.waitForFunction(() => S.docs.length === 3);
  await page.evaluate(() => V3.set(false));

  await page.evaluate(() => openDoc('numbers', { tab: 'notes' }));
  await page.waitForFunction(() => NB.view && NB.view.docId === 'numbers');
  const heads = await page.evaluate(() => NB.view.pages.flatMap((p) => p.nodes || []).filter((e) => /^H[23]$/.test(e.tagName)).map((e) => [...e.childNodes].map((n) => n.textContent).join('~')));
  check(heads.join('|') === '1.~Cells|1.1~1914 events|1.2~3 types of rock|2.~19. Yüzyıl|2.1~Water|2.2~Air', 'headings lose the numbers of the AI, not those that belong to the words: ' + heads.join(' | '));

  await page.evaluate(() => openDoc('half', { tab: 'notes' }));
  await page.click('#notesStatus button.primary');
  await page.waitForSelector('.toast.bad', { timeout: 30000 });
  check((await page.textContent('.toast.bad')).includes(await page.evaluate(() => t('err_load_failed'))), 'notes that cannot go on say why');
  await page.waitForFunction(() => !S.doc.busy.notes);

  await page.evaluate(() => openDoc('tests', { tab: 'test' }));
  await app.evaluate(({ ipcMain }, q) => {
    ipcMain.removeHandler('quiz:create');
    ipcMain.handle('quiz:create', () => new Promise((r) => { setTimeout(() => r({ ok: true, value: q }), 500); }));
  }, quiz('q2'));
  await page.evaluate(() => { createQuiz(); S.openQuizId = 'q1'; render(); });
  await page.waitForSelector('.toast.good');
  check(await page.evaluate(() => S.openQuizId === 'q1' && !!document.querySelector('textarea')), 'a new test does not push away the one being answered');

  await page.fill('textarea', 'half an answer');
  await page.evaluate(() => { openLibrary(); return openDoc('tests', { tab: 'test' }); });
  check(await page.evaluate(() => S.doc.quizzes.find((q) => q.id === 'q1').answers[0]?.text) === 'half an answer', 'an answer is there when the book is opened again at once');

  await page.evaluate((file) => { addFiles([file]); }, pdf('big_textbook'));
  await page.evaluate(() => openDoc('numbers', { tab: 'notes' }));
  await page.evaluate(() => { removeDoc(); });
  await page.waitForSelector('.modal .danger-bg');
  await page.evaluate(() => openDoc('half')); // whatever opens behind the question
  await page.click('.modal .danger-bg');
  await page.waitForFunction(() => !S.docs.some((d) => d.id === 'numbers'));
  check(fs.existsSync(path.join(library, 'half', 'source.pdf')) && !fs.existsSync(path.join(library, 'numbers')), 'the book named in the question is removed, not the one that is open now');
  check(await page.evaluate(() => S.currentId) === 'half', 'and the open one stays open');

  await page.evaluate(() => { removeDoc(); });
  await page.waitForSelector('.modal .danger-bg');
  await page.waitForFunction(() => S.docs.length === 3, null, { timeout: 60000 });
  check(await page.evaluate(() => S.currentId === 'half' && !!document.querySelector('.modal')), 'a PDF that is ready does not open behind a question');
  await page.keyboard.press('Escape');

  await page.evaluate(async () => { await openDoc('tests', { tab: 'test' }); S.openQuizId = 'q1'; render(); });
  await page.fill('textarea', 'my last words');
  check(errors.length === 0, 'no errors in the window' + (errors.length ? ':\n' + errors.join('\n') : ''));
  const closed = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows()[0].close()); });
  await closed;
  check(JSON.parse(fs.readFileSync(path.join(library, 'tests', 'tests', 'q1.json'), 'utf8')).answers[0]?.text === 'my last words', 'an answer typed just before the window closes is kept');
  console.log(`\nAll ${passed} checks passed.`);
})().catch((e) => { console.error('\nFAILED after ' + passed + ' checks:', e.message); process.exitCode = 1; })
  .finally(() => { fs.rmSync(userData, { recursive: true, force: true }); process.exit(); });
