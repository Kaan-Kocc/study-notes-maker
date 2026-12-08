'use strict';
// Removes emojis from note text (used by the window and by the main process).
// Keeps ordinary symbols such as → ↔ × ° © that notes may really need.
(function (root) {
  const EMOJI = new RegExp(
    '(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}\\uFE0F|[\\u26A0\\u270F\\u270D\\u2714\\u2716\\u2705\\u274C\\u2757\\u2753\\u2B50\\u261D\\u2139\\u2728\\u23F0\\u231B])'
    + '(?:[\\u{1F3FB}-\\u{1F3FF}]|\\uFE0F|\\u20E3|\\u200D(?:\\p{Extended_Pictographic}|\\p{Emoji_Presentation})\\uFE0F?)*[ \\t]?',
    'gu');
  function stripEmoji(text) {
    return String(text == null ? '' : text)
      .replace(EMOJI, '')
      .replace(/[\uFE0F\u20E3]/g, '')
      .replace(/^(#{1,6}) +/gm, '$1 ')
      .replace(/^(\s*>)[ \t]*(?=\S)/gm, '$1 ')
      .replace(/^(\s*[-*+]|\s*\d+[.)]) {2,}/gm, '$1 ');
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { stripEmoji };
  else root.stripEmoji = stripEmoji;
})(this);
