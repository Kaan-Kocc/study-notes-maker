/* global $, api, fillShelf, h, isDark, libHead, matches, openDoc, peekEl, pickFiles, pillsOf, Reading, S, tabFor, V3 */
'use strict';
// The library as a 3D bookcase (three/shelfview.js). It stays while the app is drawn again, and gives its place to the
// flat bookcase when 3D is off or does not work.
const Shelf3d = (() => {
  let now = null; // { page, layer, host, shelf, gone, leaving, shows }
  let drawnOn = null; // the stage that knows the covers from the last time
  let returning = null; // id of the book that flies back to its place

  // In the order of the flat bookcase, every fifth one with its cover to the front.
  function books() {
    const known = new Map((S.shelf || []).map((d) => [d.id, d]));
    return S.docs.filter((d) => matches(d.name)).map((d, i) => ({ id: d.id, doc: { ...known.get(d.id), ...d }, face: i % 5 === 0 }));
  }
  const docOf = (id) => books().find((b) => b.id === id)?.doc || S.docs.find((d) => d.id === id) || { id, name: '' };

  function show() {
    if (now) { update(); return; }
    const main = $('#main');
    const me = { host: h('div', { class: 'shelf', id: 'shelf' }), shelf: null, gone: false, leaving: false, shows: '' };
    now = me;
    me.page = h('div', { class: 'page lib-page' }, libHead(), me.host);
    me.layer = h('div', { id: 'layer3d', style: 'z-index:-1', 'aria-hidden': 'true' }); // the canvas; it rides along when the page scrolls
    main.replaceChildren(me.layer, me.page);
    // until 3D is ready the flat bookcase stands in the same place
    if (!drawnOn || drawnOn.closed) fillShelf(me.host);
    mount(me).catch((e) => { if (!me.gone) V3.fail(e); });
    news();
  }

  async function mount(me) {
    const [stage, { mountShelf, raster }] = await Promise.all([V3.stage(), V3.parts()]);
    if (me.gone) return;
    const shelf = await mountShelf({
      stage, raster, host: me.host, scroller: $('#main'), layer: me.layer, books: books(), add: !S.search.trim(),
      label: (id) => docOf(id).name,
      card: (id) => { const d = docOf(id); return peekEl(d, pillsOf(d)); },
      onOpen: openBook, onAdd: pickFiles, night: isDark() ? 1 : 0,
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
    if (me.gone) { shelf.destroy(); return; }
    me.shelf = shelf;
    drawnOn = stage;
    shelf.setNight(isDark() ? 1 : 0); // changed while it was getting ready
    update(); // before the flight: a shelf that is drawn again ends it
    if (returning && S.docs.some((d) => d.id === returning)) shelf.putBack(returning);
    returning = null;
  }

  function news() {
    api.library.shelf().then((r) => { if (r && r.ok) { S.shelf = r.value; if (now) update(); } });
  }

  function update() {
    if (now.leaving) return; // a book is in the air
    const head = libHead();
    const old = now.page.firstChild;
    if (head.outerHTML !== old.outerHTML) old.replaceWith(head);
    if (!now.shelf) return;
    const next = { books: books(), add: !S.search.trim() };
    const shows = S.lang + JSON.stringify(next);
    if (shows !== now.shows) now.shelf.update(next); // the page is drawn again and again while the AI writes
    now.shows = shows;
  }

  /** A book was picked: it leaves the shelf and opens on the desk. A PDF loads meanwhile. */
  async function openBook(id) {
    const me = now;
    if (!me || me.leaving) return;
    const tab = tabFor(id);
    if (tab === 'test') { openDoc(id); return; }
    me.leaving = true;
    const { place } = S;
    const land = Reading.prepare(id, tab);
    try { land(await me.shelf.takeOut(id)); } catch (e) { console.warn('Shelf:', e); }
    // also when 3D was switched off or failed meanwhile: the person wants this book
    if (me === now || (place === S.place && !S.doc)) await openDoc(id);
    if (me === now) { close(); if (!S.doc) show(); } // it did not open: a new shelf with the book in its place
  }

  function close() {
    const me = now;
    if (!me) return;
    now = null;
    me.gone = true;
    if (me.shelf) me.shelf.destroy();
    me.layer.remove();
    me.page.remove();
  }

  return {
    show,
    close,
    news,
    get on() { return !!now; },
    /** The next time the shelf is shown, this book comes back to it. */
    comingBack(id) { returning = V3.on ? id : null; },
    /** A new document: its book slides in. */
    added(id) { if (now && now.shelf) { update(); now.shelf.drop(id); } },
    setNight() { if (now && now.shelf) now.shelf.setNight(isDark() ? 1 : 0); },
  };
})();
