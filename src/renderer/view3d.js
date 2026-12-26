/* global api, S, Support3D, t, toast */
'use strict';
// The switch between the flat and the 3D view, for the library and the reader. It knows whether 3D is on, why it is
// not, and what to do when the graphics chip fails. three.js and what is built on it load when 3D is first shown.
const V3 = (() => {
  const KEY = 'view3d'; // '1' or '0' once the person has chosen
  const FINE_AFTER = 6000; // ms of running well until a start counts as safe
  const listeners = [];
  let loading = null; // the 3D files
  let opening = null; // the stage, as a promise
  let made = null; // the stage, once it is there
  let allowSoftware = false; // asked for on a computer that has to draw everything with its processor
  let losses = 0;
  let over = false; // failed for good, until it is switched on again
  let turn = 0; // counts presses of the switch, so an old answer does not undo a new one

  const choice = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const choose = (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* it works, but is not remembered */ } };
  function become(on, why = '') {
    const other = v.on !== on;
    v.on = on;
    v.why = why;
    if (other) for (const f of listeners) f(on);
  }

  const v = {
    on: false, // switched on and working
    why: '', // or why not: a reason of three/support.js, or 'failed'
    /** false: nothing the person does here would make 3D work */
    get possible() { return v.why !== 'no-webgl2' && v.why !== 'limits'; },
    /** true: the next 3D picture does not have to wait for anything to load */
    get ready() { return !!made && !made.closed; },
    get reason() { return v.why ? t('v3_' + v.why) : ''; },
    listen(f) { listeners.push(f); },

    /** Decides once at the start: what was chosen last, else on when the graphics chip is good enough. */
    async init() {
      const r = await api.gpu.state();
      const { allow3d = true, diedLastTime = false } = r.ok ? r.value : {};
      if (diedLastTime) { // the app or the computer went down while 3D started: do not do that again by ourselves
        choose(false);
        api.gpu.fine();
      }
      if (diedLastTime || !allow3d || location.hash === '#flat') { v.why = 'lost'; return; }
      const chosen = choice();
      if (chosen === '0') return;
      if (chosen === '1') { allowSoftware = true; v.on = true; return; }
      await import('./three/support.js');
      const found = Support3D.check3d();
      v.on = found.ok;
      v.why = found.ok ? '' : found.reason;
    },

    /** The switch. Answers whether 3D is on now; if not, `why` says the reason. */
    async set(on) {
      const mine = ++turn;
      if (!on) { choose(false); become(false); return false; }
      const gpu = await api.gpu.state(); // the graphics process has died too often: once more could end the app
      if (mine !== turn) return v.on;
      if (gpu.ok && !gpu.value.allow3d) { become(false, 'lost'); return false; }
      allowSoftware = true;
      losses = 0;
      over = false;
      try {
        await v.stage();
        if (mine !== turn) return v.on;
        choose(true);
        become(true);
      } catch (e) {
        if (mine === turn) v.fail(e);
      }
      return v.on;
    },

    /** The person pressed the switch: also says what went wrong, or that it will be slow. */
    async press(on) {
      if (!v.possible) { toast(v.reason); return; }
      const works = await v.set(on);
      if (on && !works) toast(v.reason, 'bad');
      if (on && works && (await v.stage()).info.reason === 'software') toast(t('v3_software'));
    },

    /** 3D could not be shown: everything goes on flat. */
    fail(e) {
      console.warn('3D view:', e);
      become(false, (e && e.why) || 'failed');
    },

    /** The ES modules, loaded on first use. */
    parts() {
      loading ||= Promise.all(['stage', 'bookview', 'shelfview', 'raster', 'notebookbook'].map((name) => import(`./three/${name}.js`)))
        .then(([stage, book, shelf, raster, notebook]) => ({
          getStage: stage.getStage, createBookView: book.createBookView, mountShelf: shelf.mountShelf, raster, openNotebook: notebook.openNotebook,
        })).catch((e) => { loading = null; throw e; });
      return loading;
    },

    /** The one canvas of the 3D view. */
    stage() {
      opening ||= (async () => {
        await api.gpu.starting(); // if the app dies now, the next start is flat
        const fine = () => api.gpu.fine();
        try {
          const { getStage } = await v.parts();
          made = await getStage({ allowSoftware, aiBusy: !!(S.ai && S.ai.busy), onLost: lost, onSlow: slow });
          setTimeout(fine, FINE_AFTER);
          return made;
        } catch (e) { fine(); throw e; }
      })().catch((e) => { opening = null; throw e; });
      return opening;
    },

    /** News from the main process: the graphics process has died. */
    onGpu({ allow3d }) { if (!allow3d) giveUp(); },
  };

  // The chip has dropped the picture. Flat at once, one new try a second later, then flat for good.
  function lost() {
    opening = null;
    if (!v.on) return; // switched off, only the canvas was still there
    losses += 1;
    if (over || losses > 1) { giveUp(); return; }
    const mine = ++turn;
    become(false, 'lost');
    setTimeout(async () => {
      if (mine !== turn) return;
      try {
        await v.stage();
        if (mine === turn) become(true);
      } catch { if (mine === turn) giveUp(); }
    }, 1000);
  }
  function giveUp() {
    turn += 1;
    become(false, 'lost');
    if (!over) toast(t('v3_lost'), 'bad');
    over = true;
  }
  // Even the lightest quality is slow. Who never asked for 3D gets the flat view back, others are only told.
  let told = false;
  function slow() {
    if (told) return;
    told = true;
    if (choice() === '1') { toast(t('v3_slowNow')); return; }
    choose(false);
    become(false);
    toast(t('v3_slowOff'));
  }
  return v;
})();
