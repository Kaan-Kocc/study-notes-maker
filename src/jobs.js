// Long-running work: making notes and practice tests with the local AI model.
const { stripEmoji } = require('./renderer/noemoji');
const { planChunks, planQuestionGroups, DETAIL, QUIZ_OUT_TOKENS_PER_Q } = require('./planner');
const P = require('./prompts');
const { newId } = require('./store');

const NO_CONTENT = '_(No study content on these pages.)_';

class JobError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

function chunkText(pages, from, to) {
  let text = '';
  for (const p of pages) if (p.n >= from && p.n <= to) text += `--- Page ${p.n} ---\n${p.text}\n`;
  return text;
}

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

function isAbort(err, signal) {
  return (signal && signal.aborted) || (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

/** Tidies model output: removes stray text before the first heading and odd empty lines. */
function tidyNotes(text) {
  let t = stripEmoji(String(text || '').replace(/<\/?think>/g, '')).trim();
  // in a block of code "# …" is a comment and not a heading
  let code = '';
  const lines = t.split('\n').map((text) => {
    const fence = (/^ {0,3}(`{3,}|~{3,})/.exec(text) || [])[1];
    const inCode = !!code || !!fence;
    if (!code) code = fence || ''; else if (fence && fence.startsWith(code) && !text.trim().slice(fence.length)) code = '';
    return { text, inCode };
  });
  const first = lines.findIndex((l) => !l.inCode && /^#{1,4}\s/.test(l.text));
  // "Sure! Here are your notes:" goes, notes that come before the first heading stay
  const before = lines.slice(0, Math.max(0, first));
  if (before.reduce((n, l) => n + l.text.length + 1, 0) < 400 && !before.some((l) => l.inCode || /^\s*([-*+>|]|\d+[.)]\s)/.test(l.text))) lines.splice(0, before.length);
  t = lines.map((l) => (l.inCode ? l.text : l.text.replace(/^# (?!#)/, '## '))).join('\n');
  t = t.replace(/\n{3,}/g, '\n\n');
  if (!t || /no study content/i.test(t) && t.length < 80) return NO_CONTENT;
  return t;
}

/** A short outline of all notes (headings + recap bullets), used for the overview page. */
function outlineOf(sections, maxChars) {
  const lines = [];
  for (const s of sections) {
    if (s.status !== 'done' || !s.markdown || s.markdown === NO_CONTENT) continue;
    let inRecap = false;
    for (const line of s.markdown.split('\n')) {
      if (/^#{2,3}\s/.test(line)) {
        inRecap = /recap|özet|tekrar|summary|zusammenfassung|wiederholung|résumé|récapitulatif|resumen|repaso|riepilogo|resumo|samenvatting/i.test(line);
        if (!inRecap) lines.push(line.trim());
      } else if (/^\s*[-*]\s+\*\*/.test(line) || (inRecap && /^\s*([-*]|\d+[.)])\s/.test(line))) {
        lines.push(line.trim().slice(0, 160));
      }
    }
  }
  let out = lines.join('\n');
  if (out.length > maxChars) {
    // keep every heading, then drop bullets evenly until it fits
    const heads = lines.filter((l) => l.startsWith('#'));
    const bullets = lines.filter((l) => !l.startsWith('#'));
    const room = Math.max(0, maxChars - heads.join('\n').length);
    let kept = [];
    let used = 0;
    const step = Math.max(1, Math.ceil(bullets.join('\n').length / Math.max(room, 1)));
    for (let i = 0; i < bullets.length; i += step) {
      if (used + bullets[i].length + 1 > room) break;
      kept.push(bullets[i]); used += bullets[i].length + 1;
    }
    kept = new Set(kept);
    out = lines.filter((l) => l.startsWith('#') || kept.has(l)).join('\n').slice(0, maxChars);
  }
  return out;
}

/**
 * Creates or continues the study notes of a document.
 * ai: a loaded LocalAI. onSpeed(stats) receives measured speed.
 */
async function runNotes({ lib, ai, docId, opts, modelId, emit, signal, onSpeed }) {
  const meta = await lib.meta(docId);
  const pages = await lib.pages(docId);
  let notes;
  if (opts.mode === 'continue') {
    notes = await lib.notes(docId);
    if (!notes) throw new JobError('nothing', 'There are no notes to continue.');
  } else {
    const from = clampInt(opts.from, 1, meta.numPages, 1);
    const to = clampInt(opts.to, from, meta.numPages, meta.numPages);
    const detail = DETAIL[opts.detail] ? opts.detail : 'standard';
    // never plan parts bigger than the loaded model can read at once (≈2.6 characters per token, worst case)
    const room = ai.contextSize - ai.countTokens(P.notesSystem(detail, 'Turkish')) - DETAIL[detail].outTokens - 300;
    const target = Math.max(2500, Math.min(DETAIL[detail].targetChars, Math.floor(room * 2.6)));
    const chunks = planChunks(pages, from, to, target);
    const sample = chunks.filter((c) => c.mode === 'text').map((c) => c.text).join('\n').slice(0, 60000);
    notes = {
      createdAt: Date.now(),
      settings: { from, to, detail, language: opts.language || 'auto', lang: P.langName(opts.language, sample), model: modelId },
      sections: chunks.map((c) => ({
        from: c.from, to: c.to, mode: c.mode,
        status: c.mode === 'pdf' ? 'skipped' : 'waiting', markdown: '', error: '',
      })),
      overview: { status: 'waiting', markdown: '', error: '' },
      status: 'working', error: '',
      timing: { started: Date.now(), seconds: 0 },
    };
  }
  notes.settings.model = modelId;
  notes.status = 'working';
  notes.error = '';
  for (const s of notes.sections) if (s.status === 'working' || s.status === 'failed') { s.status = 'waiting'; s.error = ''; }
  if (notes.overview.status !== 'done') notes.overview = { status: 'waiting', markdown: '', error: '' };

  let saveChain = Promise.resolve();
  const save = () => { saveChain = saveChain.then(() => lib.saveNotes(docId, notes)).catch(() => {}); return saveChain; };
  const counts = () => countSections(notes);
  const state = (extra = {}) => emit('notes:state', {
    docId, status: notes.status, error: notes.error, overview: notes.overview, settings: notes.settings, counts: counts(), ...extra,
  });
  await save();
  emit('notes:reset', { docId, notes });

  const { detail, lang } = notes.settings;
  const d = DETAIL[detail] || DETAIL.standard;
  const system = P.notesSystem(detail, lang);
  const systemTokens = ai.countTokens(system);
  const startedAt = Date.now();
  let stopped = false;

  for (let i = 0; i < notes.sections.length; i++) {
    const s = notes.sections[i];
    if (s.status !== 'waiting') continue;
    if (signal && signal.aborted) { stopped = true; break; }
    s.status = 'working'; s.markdown = '';
    emit('notes:section', { docId, index: i, section: s });
    state();
    let last = 0;
    try {
      const budget = ai.contextSize - systemTokens - d.outTokens - 160;
      const text = ai.fitText(chunkText(pages, s.from, s.to), Math.max(500, budget));
      const r = await ai.generateText({
        system, user: P.notesUser({ from: s.from, to: s.to, text }, lang), maxTokens: d.outTokens, signal,
        onText: (full) => {
          const now = Date.now();
          if (now - last < 300) return;
          last = now;
          emit('notes:section', { docId, index: i, section: { ...s, markdown: tidyNotes(full) === NO_CONTENT ? '' : tidyNotes(full) } });
        },
      });
      if (onSpeed) onSpeed(r.stats);
      s.markdown = tidyNotes(r.text);
      s.status = 'done';
    } catch (err) {
      if (isAbort(err, signal)) { s.status = 'waiting'; s.markdown = ''; stopped = true; }
      else { s.status = 'failed'; s.error = String(err && err.message || err); s.markdown = ''; }
    }
    emit('notes:section', { docId, index: i, section: s });
    notes.timing.seconds += 0; // kept for older files
    await save();
    state({ elapsed: (Date.now() - startedAt) / 1000 });
    if (stopped) break;
  }

  if (stopped) {
    notes.status = 'stopped';
    notes.error = 'stopped';
    await save(); state();
    return notes;
  }

  const c = counts();
  const textSections = notes.sections.filter((s) => s.mode === 'text');
  if (c.failed === 0 && textSections.length && textSections.every((s) => s.status === 'done')) {
    notes.overview = { status: 'working', markdown: '', error: '' };
    state();
    try {
      const sys = P.overviewSystem(lang);
      const room = ai.contextSize - ai.countTokens(sys) - 900 - 200;
      const outline = ai.fitText(outlineOf(notes.sections, room * 3), room);
      if (outline.trim()) {
        const r = await ai.generateText({ system: sys, user: P.overviewUser(outline, lang), maxTokens: 900, signal });
        if (onSpeed) onSpeed(r.stats);
        notes.overview = { status: 'done', markdown: tidyNotes(r.text), error: '' };
        if (notes.overview.markdown === NO_CONTENT) notes.overview.markdown = '';
      } else {
        notes.overview = { status: 'done', markdown: '', error: '' };
      }
    } catch (err) {
      if (isAbort(err, signal)) {
        notes.overview = { status: 'waiting', markdown: '', error: '' };
        notes.status = 'stopped'; notes.error = 'stopped';
        await save(); state();
        return notes;
      }
      notes.overview = { status: 'failed', markdown: '', error: String(err && err.message || err) };
    }
  } else if (!textSections.length) {
    notes.overview = { status: 'done', markdown: '', error: '' };
  }

  const fc = counts();
  if (fc.failed === 0 && fc.waiting === 0 && notes.overview.status === 'done') {
    notes.status = 'done';
    notes.error = '';
  } else {
    notes.status = 'partial';
    notes.error = notes.overview.status === 'failed' ? 'overview_failed' : 'parts_failed';
  }
  await save(); state();
  return notes;
}

function countSections(notes) {
  const c = { total: notes.sections.length, done: 0, failed: 0, working: 0, waiting: 0, skipped: 0 };
  for (const s of notes.sections) c[s.status] = (c[s.status] || 0) + 1;
  return c;
}

/** Checks and tidies the questions the model wrote; anything broken is dropped. */
function cleanQuestions(list, allowedTypes, from, to) {
  const out = [];
  const seen = new Set();
  for (const q of Array.isArray(list) ? list : []) {
    if (!q || typeof q.question !== 'string' || q.question.trim().length < 8) continue;
    if (!allowedTypes.includes(q.type)) continue;
    const key = q.question.trim().toLowerCase();
    if (seen.has(key)) continue;
    const item = {
      type: q.type,
      question: q.question.trim(),
      options: [],
      correct: -1,
      answer: String(q.answer || '').trim(),
      explanation: String(q.explanation || '').trim(),
      page: Number.isInteger(q.page) && q.page >= from && q.page <= to ? q.page : null,
    };
    if (q.type === 'multiple_choice') {
      let opts = (Array.isArray(q.options) ? q.options : []).map((o) => String(o).trim()).filter(Boolean);
      // the app shows its own letters: drop "A. ", "B) " … when every option starts with one
      if (opts.length && opts.every((o, k) => new RegExp(`^${'ABCDEF'[k]}\\s*[.):-]\\s+\\S`, 'i').test(o))) opts = opts.map((o) => o.replace(/^[A-F]\s*[.):-]\s+/i, ''));
      if (opts.length < 3 || opts.length > 6) continue;
      if (!Number.isInteger(q.correct_option_index) || q.correct_option_index < 0 || q.correct_option_index >= opts.length) continue;
      if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) continue;
      if (opts.every((o) => /^[A-Fa-f][).]?$/.test(o))) continue; // options like "A", "B" only
      item.options = opts; item.correct = q.correct_option_index;
      item.answer = opts[item.correct];
    } else if (q.type === 'true_false') {
      const opts = (Array.isArray(q.options) ? q.options : []).map((o) => String(o).trim()).filter(Boolean);
      item.options = opts.length === 2 && opts[0].toLowerCase() !== opts[1].toLowerCase() ? opts : ['True', 'False'];
      if (q.correct_option_index !== 0 && q.correct_option_index !== 1) continue;
      item.correct = q.correct_option_index;
      item.answer = item.options[item.correct];
    } else {
      if (item.answer.length < 2) continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Makes a new practice test. */
async function runQuiz({ lib, ai, docId, opts, modelId, emit, signal, onSpeed }) {
  const meta = await lib.meta(docId);
  const pages = await lib.pages(docId);
  const from = clampInt(opts.from, 1, meta.numPages, 1);
  const to = clampInt(opts.to, from, meta.numPages, meta.numPages);
  const count = clampInt(opts.count, 1, 60, 10);
  const types = (Array.isArray(opts.types) ? opts.types : []).filter((t) => ['multiple_choice', 'true_false', 'short_answer'].includes(t));
  if (types.length === 0) types.push('multiple_choice');
  const difficulty = ['easy', 'medium', 'hard', 'mixed'].includes(opts.difficulty) ? opts.difficulty : 'mixed';

  const groups = planQuestionGroups(pages, from, to, count);
  if (groups.length === 0) throw new JobError('no_text');
  const sample = groups.map((g) => g.text).join('\n').slice(0, 60000);
  const lang = P.langName(opts.language, sample);
  const system = P.quizSystem(types, difficulty, lang);
  const questions = [];
  // Each request asks for a few questions. A spare round tops up if the model wrote too few.
  const queue = groups.map((g, i) => ({ g, i, extra: false }));
  let topUps = 0;
  const maxCalls = groups.length + Math.ceil(groups.length / 2) + 1;
  let calls = 0;
  emit('quiz:progress', { docId, done: 0, total: count });

  while (queue.length && calls < maxCalls && questions.length < count) {
    if (signal && signal.aborted) throw new JobError('cancelled');
    const { g, i } = queue.shift();
    calls++;
    const want = Math.min(g.count, count - questions.length);
    const maxOut = Math.min(1600, want * QUIZ_OUT_TOKENS_PER_Q * 2 + 200);
    const budget = ai.contextSize - ai.countTokens(system) - maxOut - 200;
    const text = ai.fitText(g.text, Math.max(500, budget));
    let got = [];
    try {
      const r = await ai.generateJson({ system, user: P.quizUser({ from: g.from, to: g.to, text }, want, types, lang), schema: P.quizSchema(types, want), maxTokens: maxOut, signal });
      if (onSpeed) onSpeed(r.stats);
      got = cleanQuestions(r.data && r.data.questions, types, g.from, g.to)
        .filter((q) => !questions.some((x) => x.question.toLowerCase() === q.question.toLowerCase()))
        .slice(0, want);
    } catch (err) {
      if (isAbort(err, signal)) throw new JobError('cancelled');
    }
    questions.push(...got);
    emit('quiz:progress', { docId, done: Math.min(questions.length, count), total: count });
    if (got.length < want) {
      // try another part of the document for the missing questions
      // (each top-up moves on to a different part, so one weak part is not asked again and again)
      topUps++;
      const j = (i + Math.ceil(groups.length / 2) + topUps - 1) % groups.length;
      queue.push({ g: { ...groups[j], count: want - got.length }, i: j, extra: true });
    }
  }
  if (questions.length === 0) throw new JobError('no_questions');
  // keep the order of the pages
  questions.sort((a, b) => (a.page || 0) - (b.page || 0));
  const quiz = {
    id: newId(),
    createdAt: Date.now(),
    settings: { from, to, count, types, difficulty, language: opts.language || 'auto', lang, model: modelId },
    questions: questions.slice(0, count),
    answers: {},
    submitted: false,
    made: Math.min(questions.length, count),
  };
  await lib.saveQuiz(docId, quiz);
  return quiz;
}

module.exports = { runNotes, runQuiz, cleanQuestions, chunkText, tidyNotes, outlineOf, NO_CONTENT, JobError };
