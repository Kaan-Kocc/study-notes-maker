/* global $, api, call, coverColor, coverStyle, docTabs, h, I18N, icon, iconText, isDark, NB, nbFind, nbMode, nbPlace, nbPlaceOf, notebookTools, notesFromPages,
   notesSize, openLibrary, pickFiles, plainText, readPage, removeDoc, renameDoc, S, t, toast, V3 */
'use strict';
// The reader (read/reader.js) in the app: the PDF of a document in the Read tab, and in 3D the notebook, too. It stays
// open while the rest of the app is drawn again, and is closed when another document, another tab or the library is opened.
const Reading = (() => {
  const FULL = 'readFull'; // localStorage: '1' when the person reads in the full window
  const states = new Map(); // id -> page and marks as the reader saved them last; the disk may be a moment behind
  let now = null; // the open book: { id, tab, look, lang, el, head, headKey, host, book, reader, kind, round, gone, cover }
  let early = null; // { id, book }: a PDF that is loading while its 3D book still flies off the shelf
  let loading = null;

  function parts() {
    loading ||= Promise.all(['reader', 'flatview', 'pdfbook', 'texts'].map((name) => import(`./read/${name}.js`)))
      .then(([reader, flat, pdf, { TEXTS }]) => {
        for (const lang of Object.keys(TEXTS)) Object.assign(I18N[lang], TEXTS[lang]);
        return { openReader: reader.openReader, createFlatView: flat.createFlatView, openPdf: pdf.openPdf };
      }).catch((e) => { loading = null; throw e; });
    return loading;
  }
  /** The PDF and what was saved about it. */
  async function load(id) {
    const saved = states.has(id) ? { value: states.get(id) } : call(api.reading.get(id), { quiet: true });
    const code = await parts();
    const source = await code.openPdf({ id, api: api.pdf });
    const r = await saved;
    if (r.failed) { source.destroy(); throw new Error('The marks could not be read: ' + r.error); } // or they would be lost with the next save
    return { ...code, source, state: r.value || null };
  }
  const letGo = (book) => book && book.then((b) => b.source.destroy(), () => {});

  // ---------- the notebook in 3D ----------
  /** Finished notes are a book, too. While they are being written the flat notebook shows how far they are. */
  const isNotebook = () => V3.on && !!S.doc && S.tab === 'notes' && !S.doc.busy.notes && !!S.doc.notes && S.doc.notes.status === 'done';
  /** Changes whenever the pages of the notebook have to be made anew. */
  function lookOf() {
    if (S.tab !== 'notes') return S.lang;
    const { meta, notes } = S.doc;
    return [S.lang, meta.name, nbMode(), notesSize(), notes.createdAt, (notes.overview?.markdown || '').length, notes.sections.map((s) => s.status[0] + (s.markdown || '').length)].join('|');
  }
  async function loadNotes() {
    const { meta, notes } = S.doc;
    const [code, { openNotebook }] = await Promise.all([parts(), V3.parts()]);
    const source = await openNotebook({ meta, notes });
    // the flat notebook has other page numbers, so the place in the notes counts
    const flat = NB.view && NB.view.docId === meta.id ? nbPlace() : null;
    const page = Math.min(source.numPages, Math.max(1, nbFind(source.pages, flat ?? S.nbPlace[meta.id] ?? -1)));
    return { ...code, source, state: { page, pages: notesPages } };
  }
  let notesPages = 'auto'; // one page or two, for all notebooks
  function follow(action, el) {
    if (action.kind === 'pdf') readPage(action.from);
    if (action.kind === 'link') window.open(action.href);
  }

  // ---------- the slim row above the reader ----------
  function drawHead(me) {
    const { meta, notes, quizzes, busy } = S.doc;
    const key = [S.lang, meta.name, notes && notes.status, quizzes.length, busy.notes, busy.quiz].join('|');
    if (me.headKey === key) return;
    me.headKey = key;
    const small = (name, label, onclick, cls = '') => h('button', { class: 'icon-btn ' + cls, title: plainText(label), 'aria-label': plainText(label), onclick }, icon(name));
    const head = h('header', { class: 'read-head' },
      h('button', { class: 'link small', onclick: openLibrary }, t('backToLib')),
      h('h1', { class: 'read-title', title: meta.name }, document.createTextNode(meta.name)),
      docTabs(),
      h('div', { class: 'read-actions' }, small('pencil', t('rename'), renameDoc), small('eraser', t('remove'), removeDoc)));
    if (me.head) me.head.replaceWith(head);
    me.head = head;
  }

  // ---------- opening ----------
  /** Draws the Read tab of S.doc. render() calls this all the time: a book that is open stays as it is. */
  function show() {
    const { id } = S.doc.meta;
    if (id === S.removing) return; // its file could not be deleted while it is open
    if (now && now.id === id && now.tab === S.tab) {
      drawHead(now);
      if (now.reader && now.look !== lookOf()) speakAgain(now);
      goToAsked(now);
      return;
    }
    const first = early && early.id === id ? early : { book: null };
    if (early === first) early = null;
    if (S.tab === 'notes') { letGo(first.book); first.book = loadNotes(); } else first.book ||= load(id);
    close();
    const me = { id, tab: S.tab, look: lookOf(), el: h('div', { class: 'reading' }), host: h('div', { class: 'read-host' }), reader: null, kind: '', round: 0 };
    now = me;
    drawHead(me);
    me.el.append(me.head, me.host);
    const main = $('#main');
    main.classList.add('is-reading');
    main.replaceChildren(me.el);
    document.documentElement.classList.toggle('full-window', isFull());
    open(me, first);
  }

  async function open(me, first) {
    if (first.from) { first.from.className = 'read-from'; me.host.append(first.from); } // the book stays in sight while the reader opens
    const wait = setTimeout(() => me.host.append(h('div', { class: 'read-wait' }, t('opening'))), 300);
    try {
      const book = await first.book;
      if (me.gone) { book.source.destroy(); return; }
      me.book = book;
      const reader = await startReader(me, first.from);
      if (me.gone) { reader.destroy(); return; }
      ready(me, reader);
    } catch (e) {
      if (!me.gone) fail(me, e);
    } finally {
      clearTimeout(wait);
      for (const el of me.host.querySelectorAll(':scope > .read-wait, :scope > .read-from')) el.remove();
    }
  }

  function ready(me, reader) {
    me.reader = reader;
    reader.setTheme(isDark() ? 'dark' : 'light'); // changed while it was opening
    if (isFull()) reader.setFull(true);
    goToAsked(me);
    if (me.look !== lookOf()) speakAgain(me); // the language or the letters were changed while the book was opening
    else if (me.kind !== (V3.on ? '3d' : 'flat')) follow3d(); // switched while the book was opening
  }

  async function startReader(me, from) {
    const { openReader, createFlatView, source, state } = me.book;
    const start = (createView) => openReader({
      host: me.host, source, createView, state, theme: isDark() ? 'dark' : 'light',
      page: state ? null : S.readAt, tools: me.tab === 'notes' ? notebookTools() : null, // a link from the notes into a book that was never open
      doc: { id: me.id, name: '', numPages: source.numPages }, // the name is in the row above
      ui: { t, h, icon, iconText, lang: S.lang, toast },
      view3d: { on: V3.on, possible: V3.possible, why: V3.reason },
      on: { save: (st) => save(me, st), makeNotes: me.tab === 'notes' ? null : notesFromPages, follow, switch3d: V3.press, fullWindow },
    });
    if (V3.on) {
      try {
        const reader = await start(await bookView(me, from ? { opening: 'fromClosed', from } : {}));
        me.kind = '3d';
        return reader;
      } catch (e) {
        if (me.gone) throw e;
        V3.fail(e);
        if (me.gone) throw e; // a notebook is shown by the flat notebook then
      }
    }
    const reader = await start(createFlatView);
    me.kind = 'flat';
    return reader;
  }
  // Another language, or a notebook that looks different: the same book and place again.
  async function speakAgain(me) {
    me.look = lookOf();
    me.book.state = me.reader.state;
    me.reader.destroy(); // a notebook remembers its place here
    me.reader = null;
    try {
      if (me.tab === 'notes') {
        me.book.source.destroy();
        me.book = await loadNotes();
        if (me.gone) { me.book.source.destroy(); return; }
      }
      const reader = await startReader(me);
      if (me.gone) reader.destroy(); else ready(me, reader);
    } catch (e) { if (!me.gone) fail(me, e); }
  }

  // The page of a link in the notes or in a test
  function goToAsked(me) {
    if (!S.readAt || !me.reader || me.tab !== 'read') return;
    me.reader.goTo(S.readAt, { flash: true });
    S.readAt = null;
  }

  function save({ id, tab, book }, state) {
    if (tab === 'notes') {
      notesPages = state.pages;
      S.nbPlace[id] = nbPlaceOf(book.source.pages, state.page);
      if (NB.view && NB.view.docId === id) NB.view = null; // it was at another place
      return;
    }
    states.set(id, state);
    call(api.reading.save(id, state), { quiet: true }).then((r) => {
      if (r.failed) toast(t('readSaveFailed', { why: r.error }), 'bad');
    });
  }

  // ---------- a book that does not open ----------
  function fail(me, e) {
    console.warn('Reading:', e);
    const code = ['password', 'damaged', 'missing'].includes(e.code) ? e.code : 'failed';
    const again = () => { if (me.book) me.book.source.destroy(); me.book = null; me.host.replaceChildren(); open(me, { book: me.tab === 'notes' ? loadNotes() : load(me.id) }); };
    me.host.replaceChildren(h('div', { class: 'read-fail' },
      h('div', { class: 'big-emoji' }, icon('pdf')),
      h('h2', null, t('rderr_title')),
      h('p', null, t('rderr_' + code)),
      S.doc && (S.doc.notes || S.doc.quizzes.length) ? h('p', { class: 'muted' }, t('rderr_notes')) : null,
      h('div', { class: 'actions' },
        code === 'failed' ? h('button', { class: 'btn', onclick: again }, t('retry')) : h('button', { class: 'btn primary', onclick: pickFiles }, t('addPdf')),
        h('button', { class: 'btn', onclick: openLibrary }, t('backToLib')))));
  }

  // ---------- flat and 3D ----------
  async function bookView(me, extra = {}) {
    const [{ createBookView, raster }, stage] = await Promise.all([V3.parts(), V3.stage()]);
    me.cover ||= coverOf(raster, S.docs.find((d) => d.id === me.id) || { id: me.id, name: '', numPages: me.book.source.numPages });
    return (o) => createBookView({ ...o, stage, look: me.tab === 'notes' ? bookLook(me.id) : 'book', cover: me.cover, opening: 'open', from: null, ...extra });
  }
  async function coverOf(raster, doc) {
    const height = 1200;
    const [front, back, spine] = await Promise.all([raster.frontPicture(doc, { height }), raster.backPicture(doc, { height }), raster.spinePicture(doc, { height })]);
    return { front, back, spine, cloth: coverColor(doc.id) };
  }
  // Notes live in a notebook: bound, or held by wire rings when its cover has them.
  const bookLook = (id) => (coverStyle(id).kind === 'spiral' ? 'spiral' : 'notebook');
  /** 3D was switched on or off, or has failed: the same page in the other view. */
  async function follow3d() {
    const me = now;
    if (!me || !me.reader || me.tab === 'notes') return; // a flat notebook is not shown here
    const mine = ++me.round;
    const kind = V3.on ? '3d' : 'flat';
    if (me.kind === kind) return;
    try {
      const create = V3.on ? await bookView(me) : me.book.createFlatView;
      if (me.gone || mine !== me.round) return;
      const done = await me.reader.useView(create);
      if (me.gone) return;
      if (done) me.kind = kind;
      if (mine !== me.round) { follow3d(); return; } // switched again meanwhile
      if (!done && kind === '3d') V3.fail(new Error('The book could not be shown in 3D.'));
    } catch (e) {
      if (!me.gone && mine === me.round) V3.fail(e);
    }
  }

  const isFull = () => localStorage.getItem(FULL) === '1';
  function fullWindow(on) {
    localStorage.setItem(FULL, on ? '1' : '0');
    document.documentElement.classList.toggle('full-window', on);
  }

  /** Closes the book. Resolves when its file is closed, too. */
  async function close() {
    if (early) { letGo(early.book); early = null; }
    const me = now;
    if (!me) return;
    now = null;
    me.gone = true;
    document.documentElement.classList.remove('full-window');
    $('#main').classList.remove('is-reading');
    if (me.reader) me.reader.destroy(); // saves what is new
    me.el.remove();
    if (me.book) await me.book.source.destroy();
  }

  return {
    show,
    /** Whether the open tab of the open document is shown here. */
    get wanted() { return !!S.doc && (S.tab === 'read' || isNotebook()); },
    close,
    follow3d,
    /** Starts loading a book that will be shown in a moment. from: promise of the last picture of the shelf. */
    prepare(id, tab) {
      if (early) letGo(early.book);
      early = { id, book: tab === 'read' ? load(id) : null, from: null }; // the notes come with the document
      if (early.book) early.book.catch(() => {}); // show() says what is wrong
      const mine = early;
      return (from) => { mine.from = from; };
    },
    forget(id) { states.delete(id); },
    key(e) { return !!now && !!now.reader && now.reader.key(e); },
    owns: (el) => !!now && now.host.contains(el),
    setTheme() { if (now && now.reader) now.reader.setTheme(isDark() ? 'dark' : 'light'); },
    leaveFull() { if (now && now.reader && isFull()) now.reader.setFull(false); },
    get id() { return now && now.id; },
  };
})();
