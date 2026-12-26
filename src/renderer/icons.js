'use strict';
// Line icons drawn for this app; used in button texts instead of emojis.
(function (root) {
  const P = {
    shelf: '<path d="M4 4v16M9 4v16M4 4h5M4 20h5M13 5.2l4-1 3.6 14.6-4 1z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
    moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.400M5.6 18.4 7 17M17 7l1.4-1.4"/>',
    gear: '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.5"/><circle cx="8.5" cy="17" r="2.5"/>',
    pencil: '<path d="M4 20l1-4.500L16 4.500l3.5 3.500L8.5 19z M13.5 7l3.5 3.5"/>',
    eraser: '<path d="M8.5 19.5 3.5 14.5 13.5 4.500l7 7-8 8zM8.5 9.500l7 7M8.5 19.500H20"/>',
    book: '<path d="M6 3.500h13v17H6zM9.5 3.500v17M4 7.500h3.500M4 12h3.500M4 16.500h3.5"/>',
    open: '<path d="M12 6.500C9.800 5 7 4.500 3.500 4.500v13.500c3.500 0 6.300.5 8.500 2 2.200-1.500 5-2 8.500-2V4.500C17 4.500 14.200 5 12 6.500zM12 6.500V20"/>',
    sheet: '<path d="M5 3.500h14v17H5z"/><circle cx="9" cy="8.5" r="1.4" fill="currentColor"/><circle cx="14.5" cy="8.5" r="1.4"/><circle cx="9" cy="15" r="1.4"/><circle cx="14.5" cy="15" r="1.4" fill="currentColor"/>',
    hand: '<path d="M3.5 17c3-9 6-12 7-10.500S7 17 8.5 17.500s3-6 4.5-6-1.5 5 0 5.5 3-3 4-3 .5 2.5 3.5 1.5"/>',
    type: '<path d="M5 7V4.500h14V7M12 4.500v15M9 19.500h6"/>',
    pdf: '<path d="M6 3.500h8l4.5 4.500v12.500H6zM13.5 3.500V8.500h5M12 11v6M9.5 14.5 12 17l2.5-2.5"/>',
    copy: '<path d="M8.5 8.500h11v12h-11zM15.5 8.500v-5h-11v12h4"/>',
    text: '<path d="M4 5.500h16M4 10h16M4 14.500h16M4 19h9"/>',
    redo: '<path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.400L19.5 9M19.5 4v5h-5"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>', left: '<path d="m14.5 5-7 7 7 7"/>', right: '<path d="m9.5 5 7 7-7 7"/>',
    down: '<path d="M12 4v12M6.5 10.5 12 16l5.5-5.500M5 20h14"/>',
  };
  function icon(name) {
    const s = document.createElement('span'); s.className = 'ic ic-' + name; s.setAttribute('aria-hidden', 'true');
    if (P[name]) s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + P[name] + '</svg>';
    return s;
  }
  // Texts can start with an icon name: "[[pdf]] Save as PDF" becomes [icon, "Save as PDF"].
  const TOKEN = /^\[\[(\w+)\]\]\s*/;
  root.icon = icon;
  root.iconText = (str) => {
    const m = TOKEN.exec(str);
    if (!m) return [document.createTextNode(str)];
    const rest = str.slice(m[0].length);
    return rest ? [icon(m[1]), document.createTextNode(rest)] : [icon(m[1])];
  };
  // The same text without the icon, for tooltips.
  root.plainText = (str) => str.replace(TOKEN, '');
})(window);
