// Pure helpers: deciding how to split a document into parts, and estimating cost.
// Kept free of Electron so it can be unit tested.

// Part sizes for the local model (characters of page text per part) and how much it may write per part.
const DETAIL = {
  brief: { targetChars: 13000, outTokens: 700 },
  standard: { targetChars: 9000, outTokens: 1100 },
  detailed: { targetChars: 6500, outTokens: 1400 },
};
const QUIZ_CHARS = 9000;
const QUIZ_PER_CALL = 3;
const QUIZ_OUT_TOKENS_PER_Q = 170;

const MAX_TEXT_PAGES_PER_CHUNK = 40;
const MAX_PDF_PAGES_PER_CHUNK = 15;
const CHARS_PER_TOKEN = 3.6;

/** A page counts as "unreadable" when it has almost no real letters (scanned page, image, broken font). */
function isPoorPage(text) {
  if (!text) return true;
  const letters = (text.match(/\p{L}/gu) || []).length;
  const visible = text.replace(/\s/g, '').length;
  if (letters < 40) return true;
  return letters / Math.max(visible, 1) < 0.5;
}

/**
 * Splits pages [from..to] into parts.
 * Runs of 3+ unreadable pages (or any unreadable page when most of the range is unreadable)
 * become 'pdf' parts, which are handled as real PDF pages rather than extracted text.
 */
function planChunks(pages, from, to, targetChars, opts = {}) {
  const maxTextPages = opts.maxTextPages || MAX_TEXT_PAGES_PER_CHUNK;
  const maxPdfPages = opts.maxPdfPages || MAX_PDF_PAGES_PER_CHUNK;
  const range = pages.filter((p) => p.n >= from && p.n <= to);
  if (range.length === 0) return [];
  const poor = range.map((p) => isPoorPage(p.text));
  const poorCount = poor.filter(Boolean).length;
  const mostlyPoor = poorCount / range.length > 0.5;

  // mark pages that should go as PDF
  const asPdf = new Array(range.length).fill(false);
  if (mostlyPoor) {
    asPdf.fill(true);
  } else {
    let i = 0;
    while (i < range.length) {
      if (!poor[i]) { i++; continue; }
      let j = i;
      while (j < range.length && poor[j]) j++;
      if (j - i >= 3) for (let k = i; k < j; k++) asPdf[k] = true;
      i = j;
    }
  }

  const chunks = [];
  let cur = null;
  const flush = () => { if (cur) { chunks.push(cur); cur = null; } };
  for (let i = 0; i < range.length; i++) {
    const p = range[i];
    const mode = asPdf[i] ? 'pdf' : 'text';
    const pageText = mode === 'text' ? `--- Page ${p.n} ---\n${p.text}\n` : '';
    if (cur && cur.mode === mode) {
      const pagesIn = cur.to - cur.from + 1;
      const tooBig = mode === 'text'
        ? (cur.chars + pageText.length > targetChars || pagesIn >= maxTextPages)
        : pagesIn >= maxPdfPages;
      if (tooBig) flush();
    } else {
      flush();
    }
    if (!cur) cur = { from: p.n, to: p.n, mode, chars: 0, text: '' };
    cur.to = p.n;
    cur.text += pageText;
    cur.chars += pageText.length;
  }
  flush();

  // A tiny trailing text part is merged into the previous text part, to avoid near-empty sections.
  if (chunks.length >= 2) {
    const last = chunks[chunks.length - 1];
    const prev = chunks[chunks.length - 2];
    if (last.mode === 'text' && prev.mode === 'text' && last.chars < targetChars * 0.2 && prev.to + 1 === last.from) {
      prev.to = last.to; prev.text += last.text; prev.chars += last.chars;
      chunks.pop();
    }
  }
  return chunks;
}

function chunkInputTokens(c) {
  return c.mode === 'pdf' ? 0 : Math.ceil(c.chars / CHARS_PER_TOKEN);
}

/** Rough time in seconds for the local model. speed = { promptTps, genTps } (tokens per second). */
function estimateNotes(pages, from, to, detail, speed) {
  const d = DETAIL[detail] || DETAIL.standard;
  const chunks = planChunks(pages, from, to, d.targetChars);
  const textParts = chunks.filter((c) => c.mode === 'text');
  const inTok = textParts.reduce((a, c) => a + chunkInputTokens(c) + 450, 0);
  const outTok = textParts.length * d.outTokens * 0.7;
  const overview = textParts.length > 0 ? 2500 / speed.promptTps + 700 / speed.genTps : 0;
  const seconds = inTok / speed.promptTps + outTok / speed.genTps + overview;
  return {
    parts: chunks.length,
    pdfParts: chunks.filter((c) => c.mode === 'pdf').length,
    pdfPages: chunks.filter((c) => c.mode === 'pdf').reduce((a, c) => a + c.to - c.from + 1, 0),
    seconds,
  };
}

/** Splits the chosen pages into parts and decides how many questions each part gets (at most QUIZ_PER_CALL per request). */
function planQuestionGroups(pages, from, to, total) {
  const chunks = planChunks(pages, from, to, QUIZ_CHARS).filter((c) => c.mode === 'text' && c.chars > 300);
  if (!chunks.length) return [];
  const calls = Math.ceil(total / QUIZ_PER_CALL);
  const picks = [];
  if (calls >= chunks.length) {
    for (let i = 0; i < calls; i++) picks.push(chunks[i % chunks.length]);
  } else {
    // spread evenly over the whole range
    for (let i = 0; i < calls; i++) picks.push(chunks[Math.floor(((i + 0.5) * chunks.length) / calls)]);
  }
  let left = total;
  return picks.map((c) => {
    const count = Math.min(QUIZ_PER_CALL, left);
    left -= count;
    return { ...c, count };
  }).filter((g) => g.count > 0);
}

function estimateQuiz(pages, from, to, total, speed) {
  const groups = planQuestionGroups(pages, from, to, total);
  const inTok = groups.reduce((a, c) => a + chunkInputTokens(c) + 450, 0);
  const outTok = total * QUIZ_OUT_TOKENS_PER_Q;
  return { parts: groups.length, seconds: inTok / speed.promptTps + outTok / speed.genTps };
}

module.exports = {
  DETAIL, QUIZ_PER_CALL, QUIZ_OUT_TOKENS_PER_Q, isPoorPage, planChunks, planQuestionGroups,
  estimateNotes, estimateQuiz, chunkInputTokens,
};
