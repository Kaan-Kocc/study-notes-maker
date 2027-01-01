// Fast tests of the app's logic. The AI is replaced by a predictable fake here;
// test/model.test.js runs the same jobs with a real (tiny) local model.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { planChunks, planQuestionGroups, isPoorPage, estimateNotes, estimateQuiz, DETAIL } = require('../src/planner');
const { cleanQuestions, runNotes, runQuiz, tidyNotes, outlineOf, NO_CONTENT } = require('../src/jobs');
const { Library, Settings } = require('../src/store');
const { PdfWorker } = require('../src/pdf');
const { LocalAI, CATALOG } = require('../src/local-ai');
const P = require('../src/prompts');

const PDFS = process.env.TEST_PDFS || '/home/user/testpdfs';
const textPage = (n, len = 2000) => ({ n, text: ('Photosynthesis converts light energy into chemical energy. ').repeat(Math.ceil(len / 58)).slice(0, len) });
const SPEED = { promptTps: 100, genTps: 10 };

test('poor page detection', () => {
  assert.equal(isPoorPage(''), true);
  assert.equal(isPoorPage('12 34 56'), true);
  assert.equal(isPoorPage('\u0002\u0003 ### $$$ '.repeat(50)), true);
  assert.equal(isPoorPage(textPage(1).text), false);
  assert.equal(isPoorPage('Hücre zarı seçici geçirgen bir yapıdır ve hücreyi korur, çekirdek DNA içerir.'), false);
});

test('chunks cover every page exactly once, in order, and stay small enough for the local model', () => {
  const pages = Array.from({ length: 500 }, (_, i) => textPage(i + 1, 1500 + (i % 7) * 300));
  for (const detail of Object.keys(DETAIL)) {
    const target = DETAIL[detail].targetChars;
    const chunks = planChunks(pages, 1, 500, target);
    let expect = 1;
    for (const c of chunks) {
      assert.equal(c.from, expect);
      assert.ok(c.to >= c.from);
      expect = c.to + 1;
    }
    assert.equal(expect, 501);
    assert.ok(chunks.every((c) => c.mode === 'text'));
    // the last part may have absorbed a tiny tail (≤ 20%)
    assert.ok(chunks.every((c) => c.chars <= target * 1.25 + 3500), detail);
  }
});

test('page range is respected', () => {
  const pages = Array.from({ length: 100 }, (_, i) => textPage(i + 1));
  const chunks = planChunks(pages, 30, 45, 9000);
  assert.equal(chunks[0].from, 30);
  assert.equal(chunks[chunks.length - 1].to, 45);
  assert.ok(chunks[0].text.includes('--- Page 30 ---'));
  assert.ok(!chunks[0].text.includes('--- Page 29 ---'));
});

test('scanned runs are marked, single blank pages stay text', () => {
  const pages = Array.from({ length: 60 }, (_, i) => textPage(i + 1));
  pages[9].text = '';
  for (let i = 20; i < 40; i++) pages[i].text = '';
  const chunks = planChunks(pages, 1, 60, 9000);
  const pdf = chunks.filter((c) => c.mode === 'pdf');
  assert.equal(pdf.reduce((a, c) => a + c.to - c.from + 1, 0), 20);
  assert.equal(pdf[0].from, 21);
  assert.ok(chunks.some((c) => c.mode === 'text' && c.from <= 10 && c.to >= 10));
  const e = estimateNotes(pages, 1, 60, 'standard', SPEED);
  assert.equal(e.pdfPages, 20);
  const all = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, text: '' }));
  assert.ok(planChunks(all, 1, 10, 9000).every((c) => c.mode === 'pdf'));
  assert.equal(estimateQuiz(all, 1, 10, 10, SPEED).parts, 0);
});

test('question counts add up exactly', () => {
  const pages = Array.from({ length: 800 }, (_, i) => textPage(i + 1, 3400));
  for (const total of [1, 5, 10, 17, 50]) {
    const groups = planQuestionGroups(pages, 1, 800, total);
    assert.equal(groups.reduce((a, g) => a + g.count, 0), total);
    assert.ok(groups.every((g) => g.count <= 3));
  }
  const few = Array.from({ length: 3 }, (_, i) => textPage(i + 1, 3000));
  assert.equal(planQuestionGroups(few, 1, 3, 20).reduce((a, g) => a + g.count, 0), 20);
});

test('time estimates grow with size and are plausible', () => {
  const pages = Array.from({ length: 300 }, (_, i) => textPage(i + 1, 3000));
  const small = estimateNotes(pages, 1, 30, 'standard', SPEED);
  const big = estimateNotes(pages, 1, 300, 'standard', SPEED);
  assert.ok(big.seconds > small.seconds * 5);
  // 300 pages on a slow laptop: between 20 minutes and 6 hours
  assert.ok(big.seconds > 20 * 60 && big.seconds < 6 * 3600, String(big.seconds));
  const q = estimateQuiz(pages, 1, 300, 10, SPEED);
  assert.ok(q.seconds > 30 && q.seconds < 1800, String(q.seconds));
});

test('broken questions are dropped and good ones tidied', () => {
  const out = cleanQuestions([
    { type: 'multiple_choice', question: 'Question one?', options: ['mitosis', 'meiosis', 'osmosis', 'diffusion'], correct_option_index: 2, answer: '', explanation: 'x', page: 5 },
    { type: 'multiple_choice', question: 'Question two?', options: ['a'], correct_option_index: 0, answer: 'a', explanation: '', page: 5 },
    { type: 'multiple_choice', question: 'Question three?', options: ['a', 'b', 'c'], correct_option_index: 4, answer: 'a', explanation: '', page: 5 },
    { type: 'multiple_choice', question: 'Question 3b here?', options: ['same', 'Same', 'x'], correct_option_index: 0, answer: 'a', explanation: '', page: 5 },
    { type: 'multiple_choice', question: 'Letters only here?', options: ['A', 'B', 'C', 'D'], correct_option_index: 0, answer: '', explanation: '', page: 5 },
    { type: 'true_false', question: 'Question four?', options: ['Doğru', 'Yanlış'], correct_option_index: 1, answer: '', explanation: '', page: 999 },
    { type: 'short_answer', question: 'Question five?', options: [], correct_option_index: -1, answer: '', explanation: '', page: 5 },
    { type: 'short_answer', question: 'Question six?', options: [], correct_option_index: -1, answer: 'yes', explanation: '', page: 5 },
    { type: 'short_answer', question: 'question six?', options: [], correct_option_index: -1, answer: 'dup', explanation: '', page: 5 },
    { type: 'essay', question: 'Question seven?', options: [], correct_option_index: -1, answer: 'x', explanation: '', page: 5 },
  ], ['multiple_choice', 'true_false', 'short_answer'], 1, 10);
  assert.deepEqual(out.map((q) => q.question), ['Question one?', 'Question four?', 'Question six?']);
  assert.equal(out[0].answer, 'osmosis');
  assert.deepEqual(out[1].options, ['Doğru', 'Yanlış']);
  assert.equal(out[1].page, null);
  assert.equal(cleanQuestions([{ type: 'multiple_choice', question: 'xxxxxxxxxx', options: ['a', 'b', 'c'], correct_option_index: 0 }], ['true_false'], 1, 1).length, 0);
});

test('notes are tidied and the outline keeps headings', () => {
  assert.equal(tidyNotes('Sure! Here are your notes:\n# Cells\n- a'), '## Cells\n- a');
  assert.equal(tidyNotes('   '), NO_CONTENT);
  const outline = outlineOf([
    { status: 'done', markdown: '## Cells\n- **Membrane**: protects\n- plain\n### Quick recap\n- cells are small' },
    { status: 'skipped', markdown: '' },
  ], 2000);
  assert.ok(outline.includes('## Cells') && outline.includes('**Membrane**') && outline.includes('cells are small') && !outline.includes('plain'));
});

test('language detection and prompts', () => {
  assert.equal(P.detectLanguage('Hücre zarı, hücreyi dış ortamdan ayıran ve madde geçişini düzenleyen bir yapıdır. Bu yapı çok önemlidir ve her canlıda bulunur.'), 'Turkish');
  assert.equal(P.detectLanguage('The cell membrane separates the cell from the outside and controls what goes in and out of it.'), 'English');
  assert.equal(P.langName('German', 'the cell'), 'German');
  const schema = P.quizSchema(['true_false'], 3);
  assert.equal(schema.properties.questions.items.properties.type.const, 'true_false');
  assert.equal(schema.properties.questions.minItems, 3);
  const mixed = P.quizSchema(['multiple_choice', 'short_answer'], 2);
  assert.deepEqual(mixed.properties.questions.items.oneOf.map((x) => x.properties.type.const), ['multiple_choice', 'short_answer']);
  assert.ok(P.notesSystem('detailed', 'Turkish').includes('Turkish'));
});

test('settings are saved and read back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-set-'));
  const s = new Settings(path.join(dir, 'settings.json'));
  assert.deepEqual(await s.get(), { model: '', language: 'auto', uiLang: '', speed: {} });
  await s.save({ model: 'qwen3-4b', uiLang: 'tr', speed: { 'qwen3-4b': { promptTps: 50, genTps: 5 } } });
  const s2 = new Settings(path.join(dir, 'settings.json'));
  const v = await s2.get();
  assert.equal(v.model, 'qwen3-4b'); assert.equal(v.uiLang, 'tr'); assert.equal(v.speed['qwen3-4b'].genTps, 5);
});

// ---------- the fake AI ----------
function fakeAI({ failOn = () => false, delay = 2, questions = null } = {}) {
  const calls = [];
  return {
    calls,
    contextSize: 8192,
    countTokens: (t) => Math.ceil(String(t).length / 3.6),
    fitText(text, max) { return text.slice(0, max * 3.6); },
    async generateText({ system, user, maxTokens, signal, onText }) {
      calls.push({ system, user, maxTokens });
      assert.ok(this.countTokens(system) + this.countTokens(user) + maxTokens <= this.contextSize, 'request fits the context');
      if (failOn(user)) throw new Error('model failed');
      const pages = (user.match(/--- Page (\d+) ---/g) || []).map((x) => x.match(/\d+/)[0]);
      const text = user.includes('OUTLINE') || /overview/i.test(system)
        ? '## 🗺️ Big picture\n- everything\n## 🔑 Key terms\n- **term**: meaning'
        : `## Topic for pages ${pages[0]}-${pages[pages.length - 1]}\n- **Idea**: something important\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n### Quick recap\n- point`;
      for (let i = 1; i <= 3; i++) {
        if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
        await new Promise((r) => setTimeout(r, delay));
        if (onText) onText(text.slice(0, (text.length * i) / 3));
      }
      return { text, stats: { promptTokens: 1000, genTokens: 200, promptTps: 100, genTps: 10 } };
    },
    async generateJson({ user, signal }) {
      calls.push({ user, json: true });
      if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
      await new Promise((r) => setTimeout(r, delay));
      const want = parseInt((user.match(/(\d+) question/) || [0, 3])[1], 10);
      const page = parseInt((user.match(/--- Page (\d+) ---/) || [0, 1])[1], 10);
      const list = questions ? questions(calls.length) : Array.from({ length: want }, (_, k) => ({
        type: 'multiple_choice', question: `Question ${calls.length}.${k} about page ${page}?`,
        options: ['right answer', 'wrong one', 'another wrong', 'nope'], correct_option_index: 0, answer: '', explanation: 'Because.', page,
      }));
      return { data: { questions: list }, stats: { promptTokens: 1000, genTokens: 200, promptTps: 100, genTps: 10 } };
    },
  };
}

const workers = [];
test.after(() => workers.forEach((w) => w.stop()));
async function setupLib(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-lib-'));
  const lib = new Library(dir);
  const worker = new PdfWorker();
  workers.push(worker);
  const meta = await lib.add(path.join(PDFS, file), (p) => worker.extract(p));
  return { lib, worker, meta };
}

test('library rejects a non-PDF and leaves nothing behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-lib-'));
  const lib = new Library(dir);
  const worker = new PdfWorker();
  workers.push(worker);
  await assert.rejects(lib.add(path.join(PDFS, 'notapdf.pdf'), (p) => worker.extract(p)), (e) => e.code === 'invalid');
  assert.deepEqual(await lib.list(), []);
});

test('full notes run on a big textbook range, with live updates and an overview', async () => {
  const { lib, meta } = await setupLib('big_textbook.pdf');
  assert.ok(meta.numPages > 700);
  const ai = fakeAI();
  const events = [];
  const notes = await runNotes({ lib, ai, docId: meta.id, opts: { mode: 'new', from: 100, to: 220, detail: 'standard', language: 'Turkish' }, modelId: 'x', emit: (c, p) => events.push([c, p]), signal: new AbortController().signal });
  assert.equal(notes.status, 'done', notes.error);
  assert.ok(notes.sections.length > 5);
  assert.equal(notes.sections[0].from, 100);
  assert.equal(notes.sections[notes.sections.length - 1].to, 220);
  assert.ok(notes.sections.every((s) => s.status === 'done' && s.markdown.includes('## Topic')));
  assert.ok(notes.overview.markdown.includes('Big picture'));
  assert.ok(ai.calls[0].system.includes('Turkish'));
  assert.ok(events.some(([c]) => c === 'notes:reset'));
  assert.ok(events.some(([c, p]) => c === 'notes:section' && p.section.status === 'working' && p.section.markdown));
  const last = events.filter(([c]) => c === 'notes:state').pop()[1];
  assert.equal(last.status, 'done');
  assert.equal(typeof events.filter(([c, p]) => c === 'notes:state' && p.elapsed !== undefined).pop()[1].elapsed, 'number');
  const saved = await lib.notes(meta.id);
  assert.equal(saved.status, 'done');
});

test('a failing part is marked, and Continue finishes it later', async () => {
  const { lib, meta } = await setupLib('small_textbook.pdf');
  let fail = true;
  const ai = fakeAI({ failOn: (u) => fail && u.includes('--- Page 1 ---') });
  const n1 = await runNotes({ lib, ai, docId: meta.id, opts: { mode: 'new', detail: 'detailed' }, modelId: 'x', emit: () => {}, signal: new AbortController().signal });
  assert.equal(n1.status, 'partial');
  assert.equal(n1.error, 'parts_failed');
  assert.equal(n1.sections[0].status, 'failed');
  assert.ok(n1.sections.slice(1).every((s) => s.status === 'done'));
  fail = false;
  const before = ai.calls.length;
  const n2 = await runNotes({ lib, ai, docId: meta.id, opts: { mode: 'continue' }, modelId: 'x', emit: () => {}, signal: new AbortController().signal });
  assert.equal(n2.status, 'done');
  assert.equal(ai.calls.length - before, 2, 'only the failed part and the overview are redone');
});

test('stopping keeps finished parts', async () => {
  const { lib, meta } = await setupLib('big_textbook.pdf');
  const ctrl = new AbortController();
  const ai = fakeAI({ delay: 15 });
  let done = 0;
  const notes = await runNotes({
    lib, ai, docId: meta.id, opts: { mode: 'new', from: 1, to: 150 }, modelId: 'x', signal: ctrl.signal,
    emit: (c, p) => { if (c === 'notes:section' && p.section.status === 'done' && ++done === 2) ctrl.abort(); },
  });
  assert.equal(notes.status, 'stopped');
  assert.equal(notes.error, 'stopped');
  assert.equal(notes.sections.filter((s) => s.status === 'done').length, 2);
  assert.ok(notes.sections.slice(2).every((s) => s.status === 'waiting'));
});

test('scanned pages are skipped, not sent to the AI', async () => {
  const { lib, meta } = await setupLib('scanned.pdf');
  const ai = fakeAI();
  const notes = await runNotes({ lib, ai, docId: meta.id, opts: { mode: 'new' }, modelId: 'x', emit: () => {}, signal: new AbortController().signal });
  assert.ok(notes.sections.every((s) => s.status === 'skipped'));
  assert.equal(ai.calls.length, 0);
  assert.equal(notes.status, 'done');
});

test('practice test: exact count, spread over the range, saved', async () => {
  const { lib, meta } = await setupLib('big_textbook.pdf');
  const ai = fakeAI();
  const prog = [];
  const quiz = await runQuiz({ lib, ai, docId: meta.id, opts: { from: 50, to: 400, count: 10, types: ['multiple_choice'], difficulty: 'hard' }, modelId: 'x', emit: (c, p) => prog.push(p), signal: new AbortController().signal });
  assert.equal(quiz.questions.length, 10);
  assert.equal(quiz.made, 10);
  assert.ok(quiz.questions.every((q) => q.page >= 50 && q.page <= 400));
  const pages = new Set(quiz.questions.map((q) => q.page));
  assert.ok(pages.size >= 3, 'questions come from several parts');
  assert.deepEqual(prog[prog.length - 1], { docId: meta.id, done: 10, total: 10 });
  assert.equal((await lib.quizzes(meta.id)).length, 1);
});

test('practice test tops up when the model writes too few or broken questions', async () => {
  const { lib, meta } = await setupLib('small_textbook.pdf');
  const ai = fakeAI({
    questions: (n) => (n === 1 ? [{ type: 'true_false', question: 'broken', options: [], correct_option_index: 7 }] : [
      { type: 'true_false', question: `Statement number ${n} is true?`, options: ['True', 'False'], correct_option_index: 0, answer: '', explanation: '', page: 1 },
      { type: 'true_false', question: `Statement number ${n} is false?`, options: ['True', 'False'], correct_option_index: 1, answer: '', explanation: '', page: 1 },
    ]),
  });
  const quiz = await runQuiz({ lib, ai, docId: meta.id, opts: { count: 4, types: ['true_false'] }, modelId: 'x', emit: () => {}, signal: new AbortController().signal });
  assert.equal(quiz.questions.length, 4);
});

test('practice test top-ups ask different parts of the document', async () => {
  const { lib, meta } = await setupLib('big_textbook.pdf');
  const firstPage = (u) => parseInt((u.match(/--- Page (\d+) ---/) || [0, 0])[1], 10);
  const ai = fakeAI({
    // the model only ever manages one good question per request
    questions: (n) => [{ type: 'multiple_choice', question: `Only question number ${n}?`, options: ['cells', 'atoms', 'stars'], correct_option_index: 0, answer: '', explanation: '', page: null }],
  });
  const quiz = await runQuiz({ lib, ai, docId: meta.id, opts: { from: 1, to: 300, count: 12, types: ['multiple_choice'] }, modelId: 'x', emit: () => {}, signal: new AbortController().signal });
  assert.ok(quiz.questions.length >= 4);
  const groups = 4; // 12 questions, 3 per request
  const topUpParts = new Set(ai.calls.slice(groups).map((c) => firstPage(c.user)));
  assert.ok(topUpParts.size >= 2, 'top-ups came from ' + [...topUpParts].join(','));
});

test('Turkish PDF text survives extraction', async () => {
  const { lib, meta } = await setupLib('turkish.pdf');
  const pages = await lib.pages(meta.id);
  assert.ok(pages[0].text.includes('Hücre') && pages[0].text.includes('çekirdek'));
});

// ---------- model download ----------
test('model download: resumes after a cut, checks the checksum, can be cancelled', async () => {
  const data = crypto.randomBytes(3 * 1024 * 1024 + 123);
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  let cutFirst = true;
  let mode = 'ok';
  const ranges = [];
  const server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    const start = m ? parseInt(m[1], 10) : 0;
    ranges.push(start);
    if (mode === 'slow') {
      res.writeHead(200, { 'content-length': data.length });
      const iv = setInterval(() => { if (!res.write(data.subarray(0, 1024))) { /* ignore */ } }, 20);
      res.on('close', () => clearInterval(iv));
      return;
    }
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start });
    if (cutFirst) { cutFirst = false; res.write(data.subarray(0, 1024 * 1024)); setTimeout(() => res.destroy(), 50); return; }
    res.end(data.subarray(start));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/m.gguf`;
  CATALOG.testdl = { id: 'testdl', file: 'testdl.gguf', url, bytes: data.length, sha256: sha, minRamGB: 1, speed: SPEED };
  CATALOG.testbad = { id: 'testbad', file: 'testbad.gguf', url, bytes: data.length, sha256: 'f'.repeat(64), minRamGB: 1, speed: SPEED };
  CATALOG.testslow = { id: 'testslow', file: 'testslow.gguf', url, bytes: data.length, sha256: sha, minRamGB: 1, speed: SPEED };
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-models-'));
    const ai = new LocalAI(dir, fetch);
    const progress = [];
    await ai.download('testdl', (d, tot) => progress.push([d, tot]));
    assert.ok(await ai.isDownloaded('testdl'));
    assert.ok(ranges.includes(1024 * 1024), 'second request resumed from where the first stopped: ' + ranges.join(','));
    assert.equal(progress[progress.length - 1][0], data.length);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'testdl.gguf')), data);
    const st = await ai.status();
    assert.equal(st.models.testdl.downloaded, true);

    await assert.rejects(ai.download('testbad'), (e) => e.code === 'checksum');
    assert.ok(!fs.existsSync(path.join(dir, 'testbad.gguf')) && !fs.existsSync(path.join(dir, 'testbad.gguf.part')));

    mode = 'slow';
    const p = ai.download('testslow');
    await new Promise((r) => setTimeout(r, 300));
    ai.cancelDownload('testslow');
    await assert.rejects(p, (e) => e.code === 'cancelled');
    assert.equal(await ai.isDownloaded('testslow'), false);

    await ai.removeModel('testdl');
    assert.equal(await ai.isDownloaded('testdl'), false);
  } finally {
    delete CATALOG.testdl; delete CATALOG.testbad; delete CATALOG.testslow;
    server.close();
  }
});

test('model download: a file that cannot be written fails clearly instead of hanging', async () => {
  const data = crypto.randomBytes(256 * 1024);
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-length': data.length }); res.end(data); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  CATALOG.testro = { id: 'testro', file: 'testro.gguf', url: `http://127.0.0.1:${server.address().port}/m.gguf`, bytes: data.length, sha256: '0'.repeat(64), minRamGB: 1, speed: SPEED };
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-models-'));
    fs.mkdirSync(path.join(dir, 'testro.gguf.part')); // a folder where the file should go: writing fails
    const ai = new LocalAI(dir, fetch);
    const started = Date.now();
    await assert.rejects(ai.download('testro'), (e) => e.code === 'write');
    assert.ok(Date.now() - started < 5000, 'no network retries for a disk problem');
  } finally {
    delete CATALOG.testro;
    server.close();
  }
});

test('model download: a connection that goes silent is dropped and the download goes on', async () => {
  const data = crypto.randomBytes(512 * 1024);
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    const start = m ? parseInt(m[1], 10) : 0;
    if (requests === 1) { res.writeHead(200, { 'content-length': data.length }); res.write(data.subarray(0, 50000)); return; } // then silence
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start }); res.end(data.subarray(start));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  CATALOG.teststall = { id: 'teststall', file: 'teststall.gguf', url: `http://127.0.0.1:${server.address().port}/m.gguf`, bytes: data.length, sha256: sha, minRamGB: 1, speed: SPEED };
  try {
    const ai = new LocalAI(fs.mkdtempSync(path.join(os.tmpdir(), 'sn-models-')), fetch);
    ai.stallMs = 800;
    await ai.download('teststall');
    assert.ok(await ai.isDownloaded('teststall'));
    assert.equal(requests, 2);
  } finally {
    delete CATALOG.teststall;
    server.closeAllConnections();
    server.close();
  }
});

test('model download: cancel works at once, also while waiting to try again', async () => {
  const server = http.createServer((req) => req.socket.destroy()); // the internet is down
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  CATALOG.testdown = { id: 'testdown', file: 'testdown.gguf', url: `http://127.0.0.1:${server.address().port}/m.gguf`, bytes: 1000, sha256: '0'.repeat(64), minRamGB: 1, speed: SPEED };
  try {
    const ai = new LocalAI(fs.mkdtempSync(path.join(os.tmpdir(), 'sn-models-')), fetch);
    const p = ai.download('testdown');
    await new Promise((r) => setTimeout(r, 2500)); // now in the 2nd or 3rd wait between tries
    const t0 = Date.now();
    ai.cancelDownload('testdown');
    await assert.rejects(p, (e) => e.code === 'cancelled');
    assert.ok(Date.now() - t0 < 500, 'cancel took ' + (Date.now() - t0) + ' ms');
  } finally {
    delete CATALOG.testdown;
    server.close();
  }
});

test('damaged settings, notes and test files do not break the app', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-bad-'));
  for (const bad of ['null', '[]', '"x"', '{"model":3,"language":null}']) {
    fs.writeFileSync(path.join(dir, 'settings.json'), bad);
    const s = await new Settings(path.join(dir, 'settings.json')).get();
    assert.equal(typeof s.model, 'string');
    assert.equal(s.language, 'auto');
  }
  const { lib, meta } = await setupLib('small_textbook.pdf');
  fs.writeFileSync(path.join(lib.dir(meta.id), 'notes.json'), '{}');
  assert.equal(await lib.notes(meta.id), null);
  fs.mkdirSync(lib.quizDir(meta.id), { recursive: true });
  fs.writeFileSync(path.join(lib.quizDir(meta.id), 'abc.json'), 'null');
  fs.writeFileSync(path.join(lib.quizDir(meta.id), 'abd.json'), '{"id":"abd"}');
  assert.deepEqual(await lib.quizzes(meta.id), []);
});

test('math formulas are found and drawn, prices are left alone', () => {
  const vm = require('node:vm');
  const ctx = { katex: require('katex') };
  vm.createContext(ctx);
  vm.runInContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'renderer', 'math.js'), 'utf8') + ';this.mathProtect=mathProtect;this.mathTextHtml=mathTextHtml;', ctx);
  const md = 'Solve \\( t_1 = 3 \\) and\n\\[\n\\begin{cases} a \\\\ b \\end{cases}\n\\]\n$E=mc^2$ costs $5 and $10. `\\(code\\)`\n\\begin{cases} x \\end{cases}';
  const { list, text } = ctx.mathProtect(md);
  assert.deepEqual(list.map((m) => m.display), [false, true, false, true]);
  assert.match(text, /costs \$5 and \$10/);
  assert.match(text, /`\\\(code\\\)`/);
  const html = ctx.mathTextHtml('x is \\( \\frac{1}{2} \\) <b>');
  assert.match(html, /class="katex"/);
  assert.match(html, /&lt;b&gt;/);
});

test('emojis are removed from notes, symbols are kept', () => {
  const { stripEmoji } = require('../src/renderer/noemoji');
  assert.equal(stripEmoji('## 🗺️ Big picture\n> 📌 **Definition:** x\n### 📝 Recap\n- ✅ done 👍🏽'), '## Big picture\n> **Definition:** x\n### Recap\n- done ');
  assert.equal(stripEmoji('A → B ↔ C, 5 × 3, 20 °C © 2024'), 'A → B ↔ C, 5 × 3, 20 °C © 2024');
  assert.ok(!/🗺|📌/.test(tidyNotes('## 🗺️ Map\n> 📌 **Tanım:** y')));
});

test('notes: code stays as it is, and only chatter before the first heading is cut', () => {
  const code = '## Loops\n```python\n# add one\nx = 1\n```';
  assert.equal(tidyNotes(code), code);
  assert.equal(tidyNotes('```python\n# add one\nx = 1\n```\n# Loops'), '```python\n# add one\nx = 1\n```\n## Loops');
  assert.equal(tidyNotes('- first point\n### Later\n- x'), '- first point\n### Later\n- x');
});

test('the readable pages of a mostly scanned PDF are used', () => {
  const pages = Array.from({ length: 10 }, (_, i) => (i < 4 ? textPage(i + 1) : { n: i + 1, text: '' }));
  assert.deepEqual(planChunks(pages, 1, 10, 9000).map((c) => [c.from, c.to, c.mode]), [[1, 4, 'text'], [5, 10, 'pdf']]);
  assert.ok(estimateQuiz(pages, 1, 10, 5, SPEED).parts > 0);
});

test('answers: the last one stays, saved() waits for it, and a deleted test does not come back', async () => {
  const { lib, meta } = await setupLib('small_textbook.pdf');
  await lib.saveQuiz(meta.id, { id: 'q1', createdAt: 1, settings: {}, questions: [], answers: {}, submitted: false });
  for (let i = 0; i < 20; i++) lib.answerQuiz(meta.id, { id: 'q1', answers: { 0: { choice: i } } });
  await lib.saved();
  assert.deepEqual((await lib.quiz(meta.id, 'q1')).answers, { 0: { choice: 19 } });
  const late = lib.answerQuiz(meta.id, { id: 'q1', answers: {} });
  const gone = lib.deleteQuiz(meta.id, 'q1');
  await Promise.all([late, gone]);
  assert.equal(await lib.quiz(meta.id, 'q1'), null);
  await assert.rejects(lib.answerQuiz(meta.id, { id: 'q1', answers: {} }), { code: 'not_found' });
});
