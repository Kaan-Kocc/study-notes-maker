// Runs the real local AI (a tiny model, for speed) through the notes and test jobs.
// Usage: TINY_MODEL=/path/qwen3-0.6b-q4km.gguf node --test test/model.test.js
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const MODEL = process.env.TINY_MODEL || '/home/user/qwen3-0.6b-q4km.gguf';
const PDFS = process.env.TEST_PDFS || '/home/user/testpdfs';
process.env.STUDYNOTES_TEST_CATALOG = JSON.stringify({ tiny: { id: 'tiny', file: 'tiny.gguf', url: 'http://x', bytes: fs.statSync(MODEL).size, sha256: '-', minRamGB: 1, speed: { promptTps: 100, genTps: 10 } } });
const { LocalAI } = require('../src/local-ai');
const { runNotes, runQuiz } = require('../src/jobs');
const { Library } = require('../src/store');
const { PdfWorker } = require('../src/pdf');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-model-'));
fs.symlinkSync(MODEL, path.join(dir, 'tiny.gguf'));
const ai = new LocalAI(dir, fetch);
const worker = new PdfWorker();
const lib = new Library(path.join(dir, 'lib'));
test.after(async () => { worker.stop(); await ai.unload(); });

test('model loads', async () => {
  assert.ok(await ai.isDownloaded('tiny'));
  await ai.load('tiny');
  assert.ok(ai.contextSize >= 4096);
});

test('Turkish notes from a Turkish PDF', async () => {
  const meta = await lib.add(path.join(PDFS, 'turkish.pdf'), (p) => worker.extract(p));
  const live = [];
  const notes = await runNotes({ lib, ai, docId: meta.id, opts: { mode: 'new', detail: 'brief', language: 'auto' }, modelId: 'tiny', emit: (c, p) => { if (c === 'notes:section') live.push(p.section.markdown.length); }, signal: new AbortController().signal });
  assert.equal(notes.status, 'done', notes.error + ' ' + JSON.stringify(notes.sections.map((s) => s.error)));
  const all = notes.sections.map((s) => s.markdown).join('\n');
  console.log(all.slice(0, 1500));
  console.log('--- overview ---\n' + notes.overview.markdown.slice(0, 800));
  assert.ok(/##/.test(all), 'has headings');
  assert.ok(/[çğışöüÇĞİŞÖÜ]/.test(all), 'written in Turkish');
  assert.ok(live.length > 2, 'live updates while writing');
});

test('practice test with the real model has valid questions', async () => {
  const meta = await lib.add(path.join(PDFS, 'small_textbook.pdf'), (p) => worker.extract(p));
  const quiz = await runQuiz({ lib, ai, docId: meta.id, opts: { count: 4, types: ['multiple_choice', 'true_false'], difficulty: 'mixed', language: 'English' }, modelId: 'tiny', emit: () => {}, signal: new AbortController().signal });
  console.log(JSON.stringify(quiz.questions, null, 1).slice(0, 1500));
  assert.ok(quiz.questions.length >= 2, 'got ' + quiz.questions.length);
  for (const q of quiz.questions) {
    assert.ok(q.options.length >= 2 && q.correct >= 0 && q.correct < q.options.length);
  }
});

test('stop works mid-generation', async () => {
  const meta = (await lib.list()).find((d) => /small/.test(d.name));
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 1500);
  const t0 = Date.now();
  const notes = await runNotes({ lib, ai, docId: meta.id, opts: { mode: 'new', detail: 'detailed' }, modelId: 'tiny', emit: () => {}, signal: ctrl.signal });
  assert.equal(notes.status, 'stopped');
  assert.ok(Date.now() - t0 < 15000, 'stopped quickly');
});
