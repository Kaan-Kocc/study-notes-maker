// Instructions for the local AI model. Kept short and very explicit, because small models follow simple rules best.

const LANGUAGES = {
  auto: { tr: 'PDF ile aynı dil', en: 'Same as the PDF' },
  Turkish: { tr: 'Türkçe', en: 'Turkish' },
  English: { tr: 'İngilizce', en: 'English' },
  German: { tr: 'Almanca', en: 'German' },
  Spanish: { tr: 'İspanyolca', en: 'Spanish' },
  French: { tr: 'Fransızca', en: 'French' },
  Italian: { tr: 'İtalyanca', en: 'Italian' },
  Portuguese: { tr: 'Portekizce', en: 'Portuguese' },
  Dutch: { tr: 'Felemenkçe', en: 'Dutch' },
};

const STOPWORDS = {
  Turkish: ['ve', 'bir', 'bu', 'için', 'ile', 'da', 'de', 'olarak', 'olan', 'daha', 'gibi', 'çok', 'ise', 'veya', 'hücre'],
  English: ['the', 'and', 'of', 'to', 'is', 'in', 'that', 'for', 'are', 'with', 'this', 'as', 'by'],
  German: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'mit', 'ein', 'eine', 'zu', 'auf', 'sich'],
  Spanish: ['el', 'la', 'que', 'los', 'las', 'del', 'por', 'una', 'para', 'con', 'es', 'se'],
  French: ['le', 'la', 'les', 'des', 'est', 'une', 'dans', 'que', 'pour', 'qui', 'sur', 'pas'],
  Italian: ['il', 'che', 'della', 'per', 'una', 'sono', 'nel', 'gli', 'con', 'del', 'non', 'le'],
  Portuguese: ['que', 'não', 'uma', 'para', 'com', 'os', 'das', 'dos', 'como', 'mais', 'por', 'ao'],
  Dutch: ['de', 'het', 'een', 'van', 'en', 'is', 'dat', 'op', 'te', 'zijn', 'voor', 'met'],
};

/** Guesses the main language of a text from very common words. */
function detectLanguage(text) {
  const words = String(text).toLowerCase().slice(0, 60000).split(/[^\p{L}]+/u).filter(Boolean);
  if (words.length < 20) return 'English';
  const scores = {};
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list);
    scores[lang] = words.reduce((a, w) => a + (set.has(w) ? 1 : 0), 0);
  }
  // Turkish letters are a strong hint
  const trLetters = (String(text).slice(0, 60000).match(/[ğşıİĞŞ]/g) || []).length;
  scores.Turkish += trLetters * 0.5;
  return Object.entries(scores).sort((a, b) => b[1] - a[1])[0][0];
}

function langName(language, sampleText) {
  if (!language || language === 'auto' || !LANGUAGES[language]) return detectLanguage(sampleText || '');
  return language;
}

const DETAIL_RULES = {
  brief: 'Make SHORT revision notes: only the most important ideas and definitions.',
  standard: 'Make clear study notes: every main idea, every key definition and the important details.',
  detailed: 'Make DETAILED study notes: cover every idea, definition, step, formula and example in the text.',
};

// Section names in each language, so that even a small model writes headings in the right language.
const WORDS = {
  English: { recap: 'Quick recap', tip: 'Exam tip', def: 'Definition', warn: 'Watch out', ex: 'Example', big: 'The big picture', terms: 'Key terms', term: 'Term', meaning: 'Meaning', before: 'Before the exam, make sure you can…' },
  Turkish: { recap: 'Kısa tekrar', tip: 'Sınav ipucu', def: 'Tanım', warn: 'Dikkat', ex: 'Örnek', big: 'Genel bakış', terms: 'Anahtar kavramlar', term: 'Kavram', meaning: 'Anlamı', before: 'Sınavdan önce şunları yapabildiğinden emin ol…' },
  German: { recap: 'Kurze Wiederholung', tip: 'Prüfungstipp', def: 'Definition', warn: 'Achtung', ex: 'Beispiel', big: 'Der Überblick', terms: 'Schlüsselbegriffe', term: 'Begriff', meaning: 'Bedeutung', before: 'Vor der Prüfung solltest du…' },
  Spanish: { recap: 'Repaso rápido', tip: 'Consejo para el examen', def: 'Definición', warn: 'Atención', ex: 'Ejemplo', big: 'Visión general', terms: 'Términos clave', term: 'Término', meaning: 'Significado', before: 'Antes del examen, asegúrate de poder…' },
  French: { recap: 'Récapitulatif', tip: 'Conseil pour l’examen', def: 'Définition', warn: 'Attention', ex: 'Exemple', big: 'Vue d’ensemble', terms: 'Termes clés', term: 'Terme', meaning: 'Sens', before: 'Avant l’examen, assure-toi de savoir…' },
  Italian: { recap: 'Riepilogo', tip: 'Consiglio per l’esame', def: 'Definizione', warn: 'Attenzione', ex: 'Esempio', big: 'Il quadro generale', terms: 'Termini chiave', term: 'Termine', meaning: 'Significato', before: 'Prima dell’esame, assicurati di saper…' },
  Portuguese: { recap: 'Resumo rápido', tip: 'Dica para a prova', def: 'Definição', warn: 'Atenção', ex: 'Exemplo', big: 'Visão geral', terms: 'Termos-chave', term: 'Termo', meaning: 'Significado', before: 'Antes da prova, certifique-se de que consegue…' },
  Dutch: { recap: 'Korte samenvatting', tip: 'Examentip', def: 'Definitie', warn: 'Let op', ex: 'Voorbeeld', big: 'Het grote plaatje', terms: 'Kernbegrippen', term: 'Begrip', meaning: 'Betekenis', before: 'Zorg dat je voor het examen kunt…' },
};
function words(lang) { return WORDS[lang] || WORDS.English; }

function notesSystem(detail, lang) {
  const w = words(lang);
  return `You are the most organised student in the class. You copy textbook pages into a neat, tidy notebook.
${DETAIL_RULES[detail] || DETAIL_RULES.standard}

HOW YOUR NOTEBOOK LOOKS (Markdown). Replace the parts in <angle brackets> with real content from the pages:
## <main topic of these pages>
### <sub-topic>
- <short bullet: a few words, not a long sentence>
  - <detail under the bullet>
- **<key term>**: <its meaning in a few words>

> **${w.def}:** <an important definition, short and exact>

> **${w.warn}:** <a common mistake or something easy to confuse>

> **${w.ex}:** <a short example from the pages>

> **${w.tip}:** <what is likely to be asked in the exam>

| <thing A> | <thing B> |
|---|---|
| <how they differ> | <how they differ> |
(use a small table only when comparing things)

### ${w.recap}
1. <3 to 5 numbered points that summarise the pages>

RULES:
- Neat and short: bullets, bold key terms, boxes. Never write long paragraphs.
- Use the boxes (${w.def}, ${w.warn}, ${w.ex}, ${w.tip}) only when the pages really have such content.
- Never use emojis.
- Use only facts from the given pages. Never invent anything.
- Keep numbers, names, dates and formulas exactly as written. Write math in LaTeX: \\( ... \\) inside a sentence, \\[ ... \\] for a formula on its own line.
- Skip covers, tables of contents, copyright notices, references and indexes.
- If the pages have nothing to study, write only: _(No study content on these pages.)_
- Start directly with "## ". No introduction, no closing words.
- Write the notes in ${lang}.`;
}

function notesUser(chunk, lang) {
  return `Pages ${chunk.from}–${chunk.to}:

${chunk.text}

Now write the study notes for these pages in ${lang}.`;
}

function overviewSystem(lang) {
  const w = words(lang);
  return `You are the best student in the class. From the outline of your notes, write a one-page overview.

Write exactly these three parts in Markdown. Replace the parts in <angle brackets> with real content:
## ${w.big}
- <4 to 7 bullets: what the subject is about and how the topics connect>
## ${w.terms}
| ${w.term} | ${w.meaning} |
|---|---|
| <term> | <short meaning> |
(8 to 15 rows)
## ${w.before}
- <4 to 8 concrete things to be able to explain or do>

Use only what is in the outline. No introduction. Write in ${lang}.`;
}

function overviewUser(outline, lang) {
  return `Outline of my notes:

${outline}

Write the overview in ${lang}.`;
}

const TYPE_RULE = {
  multiple_choice: '"multiple_choice": a question with exactly 4 options and exactly 1 correct option. Wrong options must be believable.',
  true_false: '"true_false": a statement that is either true or false. options must be the words for True and False in the output language, in that order.',
  short_answer: '"short_answer": a question the student answers in 1–2 sentences. options must be []. correct_option_index must be -1.',
};

const DIFFICULTY_RULE = {
  easy: 'Make the questions easy: check the main facts and definitions.',
  medium: 'Make the questions medium: check understanding (why, how, compare).',
  hard: 'Make the questions hard: apply and combine ideas.',
  mixed: 'Mix easy, medium and hard questions.',
};

function quizSystem(types, difficulty, lang) {
  return `You are a teacher. You write exam questions from the given pages.

Question types you may use:
${types.map((t) => '- ' + TYPE_RULE[t]).join('\n')}

${DIFFICULTY_RULE[difficulty] || DIFFICULTY_RULE.mixed}

RULES:
- Every question must be answerable from the given pages, and the correct answer must be clearly right.
- Ask about important ideas, not about page numbers or the book itself.
- "answer" is the correct answer in words. "explanation" says in one sentence why it is correct.
- "page" is the page number where the answer is (see the "--- Page N ---" lines).
- correct_option_index is the 0-based position of the correct option.
- Write everything in ${lang}.`;
}

function quizUser(chunk, count, types, lang) {
  return `Pages ${chunk.from}–${chunk.to}:

${chunk.text}

Write exactly ${count} question${count === 1 ? '' : 's'} in ${lang}. Allowed types: ${types.join(', ')}.`;
}

// One shape per question type, so that the grammar forces e.g. exactly 4 options for multiple choice.
const ITEM_SCHEMA = {
  multiple_choice: {
    options: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 4, maxItems: 4 },
    correct_option_index: { enum: [0, 1, 2, 3] },
    answer: { type: 'string' },
  },
  true_false: {
    options: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 2, maxItems: 2 },
    correct_option_index: { enum: [0, 1] },
    answer: { type: 'string' },
  },
  short_answer: {
    options: { type: 'array', items: { type: 'string' }, maxItems: 0 },
    correct_option_index: { const: -1 },
    answer: { type: 'string', minLength: 2 },
  },
};

function quizSchema(types, count) {
  const n = Math.max(1, Math.min(10, count || 3));
  const items = types.filter((t) => ITEM_SCHEMA[t]).map((t) => ({
    type: 'object',
    properties: {
      type: { const: t },
      question: { type: 'string', minLength: 10 },
      options: ITEM_SCHEMA[t].options,
      correct_option_index: ITEM_SCHEMA[t].correct_option_index,
      answer: ITEM_SCHEMA[t].answer,
      explanation: { type: 'string' },
      page: { type: 'integer' },
    },
    required: ['type', 'question', 'options', 'correct_option_index', 'answer', 'explanation', 'page'],
    additionalProperties: false,
  }));
  return {
    type: 'object',
    properties: {
      questions: { type: 'array', items: items.length === 1 ? items[0] : { oneOf: items }, minItems: n, maxItems: n },
    },
    required: ['questions'],
    additionalProperties: false,
  };
}

module.exports = {
  LANGUAGES, detectLanguage, langName, notesSystem, notesUser, overviewSystem, overviewUser, quizSystem, quizUser, quizSchema,
};
