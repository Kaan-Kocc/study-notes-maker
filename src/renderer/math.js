/* global katex */
'use strict';
// Math formulas: finds LaTeX in the AI's text and draws it as real equations with KaTeX.
// Understands \( … \), \[ … \], $ … $, $$ … $$ and bare \begin{cases} … \end{cases}-style blocks.
// The formulas are taken out before the Markdown is turned into HTML (so Markdown can't mangle
// the backslashes) and put back, drawn, at the end.

const MATH_ENVS = 'equation|equation\\*|align|align\\*|aligned|alignat|alignat\\*|gather|gather\\*|gathered|cases|dcases|rcases|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix|array|split|multline|multline\\*';
const MATH_RE = new RegExp([
  '(`{3,})[\\s\\S]*?\\1', // fenced code: leave alone
  '`[^`\\n]+`', // inline code: leave alone
  '\\$\\$([\\s\\S]+?)\\$\\$', // $$ display $$
  '\\\\\\[([\\s\\S]+?)\\\\\\]', // \[ display \]
  `\\\\begin\\{(${MATH_ENVS})\\}([\\s\\S]*?)\\\\end\\{\\4\\}`, // bare \begin{cases} … \end{cases}
  '\\\\\\(([\\s\\S]+?)\\\\\\)', // \( inline \)
  '\\$(?=[^\\s$])((?:\\\\\\$|[^$\\n])+?)(?<=[^\\s\\\\])\\$(?!\\d)', // $inline$ (not "$5 and $10")
].join('|'), 'g');

const MATH_TOKEN = (i) => `⁣MATH${i}⁣`;
const MATH_TOKEN_RE = /⁣MATH(\d+)⁣/g;

// Takes the formulas out of `text`; returns the text with markers and the list of formulas.
function mathProtect(text) {
  const list = [];
  const out = String(text || '').replace(MATH_RE, (m, fence, dd, br, env, envBody, paren, dol) => {
    if (fence !== undefined || m[0] === '`') return m;
    let tex; let display;
    if (dd !== undefined) { tex = dd; display = true; }
    else if (br !== undefined) { tex = br; display = true; }
    else if (env !== undefined) { tex = m; display = true; }
    else if (paren !== undefined) { tex = paren; display = false; }
    else { tex = dol; display = false; }
    if (!tex.trim()) return m;
    list.push({ tex: tex.trim(), display });
    return MATH_TOKEN(list.length - 1);
  });
  return { text: out, list };
}

function mathRender(item) {
  if (typeof katex === 'undefined') return escMath(item.display ? `\\[${item.tex}\\]` : `\\(${item.tex}\\)`);
  try {
    return katex.renderToString(item.tex, { displayMode: item.display, throwOnError: false, strict: 'ignore', trust: false, output: 'html', maxExpand: 500 });
  } catch {
    return `<code>${escMath(item.tex)}</code>`;
  }
}
function escMath(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Puts the drawn formulas back into finished (already cleaned) HTML.
function mathRestore(html, list) {
  if (!list.length) return html;
  return html.replace(MATH_TOKEN_RE, (m, i) => (list[+i] ? mathRender(list[+i]) : m));
}

// Plain text (quiz questions, answers) with formulas drawn: returns safe HTML.
function mathTextHtml(text) {
  const { text: t2, list } = mathProtect(text);
  return mathRestore(escMath(t2), list);
}
