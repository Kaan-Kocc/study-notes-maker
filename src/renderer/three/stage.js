// The one canvas and graphics context of the 3D view. The shelf and the desk take turns on it.
//
//   const stage = await getStage({ allowSoftware, onLost, onSlow });   rejects with an Error; its `why` is a reason of support.js
//   const desk = stage.keep('desk', () => createDesk({ renderer: stage.renderer, invalidate: stage.invalidate, quality: stage.quality }));
//   stage.show(desk, host)     moves the canvas into host and lets this scene draw
//   stage.hide(desk)           takes it out again, if this scene is the one that shows
//   stage.snapshot()           a copy of the picture on the canvas, for a soft change between two scenes
//
// A scene has resize(w, h, dpr), step(dt) -> true while something moves, draw(moving) and refine() -> true while one
// more pass makes the still picture better; if it likes also sleep(), setQuality(level) and dispose().
// Nothing is drawn while nothing changes: a scene asks for a frame through stage.invalidate().
import * as THREE from './engine.js';
import './support.js';

const { check3d, startQuality, pixelRatioFor, measureRefresh, createGovernor, closeRenderer, LEVELS } = self.Support3D;
const SETTLE = 140; // ms of rest before the picture is drawn at full sharpness
const RETRY = 500; // ms; the graphics process may just be starting again
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

let opening = null; // the open stage, as a promise

/** The stage, made on first use. */
export function getStage(options) {
  opening ||= openStage(options).catch((e) => { opening = null; throw e; });
  return opening;
}

/** A renderer that works, or an Error with the reason. */
async function makeRenderer(allowSoftware) {
  let found = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await wait(RETRY);
    found = check3d({ allowSoftware });
    if (found.reason === 'software' || found.reason === 'slow' || found.reason === 'limits') {
      if (!found.ok) break;
    }
    if (!found.ok) continue;
    try {
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: false, powerPreference: 'default' });
      if (!renderer.getContext().isContextLost()) return { renderer, found };
      closeRenderer(renderer);
    } catch { /* no context: try again */ }
  }
  throw Object.assign(new Error('The 3D view is not possible here: ' + found.reason), { why: found.reason });
}

async function openStage({ allowSoftware = false, aiBusy = false, onLost = () => {}, onSlow = () => {} } = {}) {
  const { renderer, found } = await makeRenderer(allowSoftware);
  const canvas = renderer.domElement;
  canvas.className = 'stage3d';
  canvas.setAttribute('aria-hidden', 'true');
  renderer.info.autoReset = false;

  const kept = new Map();
  let scene = null;
  let host = null;
  let closed = false;
  let id = 0; // the frame asked for
  let last = 0; // time of the last frame while something moves
  let moving = false;
  let settle = 0;
  let size = '';

  const start = startQuality(found.tier, { aiBusy });
  const makeGovernor = (refreshMs) => createGovernor({
    start,
    refreshMs,
    onTooSlow: () => onSlow(),
    apply(level) {
      stage.quality = level;
      if (scene && scene.setQuality) scene.setQuality(level);
      size = '';
    },
  });
  let governor = makeGovernor(16.7);
  measureRefresh().then((ms) => { if (!closed && ms > 20) governor = makeGovernor(ms); });

  function fit(whileMoving) {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return false;
    const dpr = pixelRatioFor(stage.quality, w, h, window.devicePixelRatio || 1, whileMoving);
    const now = `${w} ${h} ${dpr}`;
    if (now !== size) { size = now; scene.resize(w, h, dpr); }
    return true;
  }
  function ask() { if (!id && !closed && scene) id = requestAnimationFrame(tick); }
  function tick(time) {
    id = 0;
    if (closed || !scene || !host.isConnected) { last = 0; return; }
    // a long pause must not make a page jump
    const dt = last ? Math.min(0.1, (time - last) / 1000) : 1 / 60;
    const more = scene.step(dt);
    if (more && !moving) governor.begin();
    if (more) governor.frame(time);
    if (!fit(more || moving)) return;
    scene.draw(more || moving);
    last = more ? time : 0;
    if (more) { moving = true; ask(); return; }
    if (moving) { // the movement has just ended: rest a moment, then draw it sharp
      moving = false;
      governor.end();
      settle = setTimeout(ask, SETTLE);
      return;
    }
    if (stage.quality.name !== 'lightest') id = requestAnimationFrame(polish);
  }
  function polish() {
    id = 0;
    if (!closed && scene && host.isConnected && scene.refine && scene.refine()) id = requestAnimationFrame(polish);
  }
  /** Something changed: draw a new frame soon. Also ends the polishing of the still picture. */
  function invalidate() {
    clearTimeout(settle);
    if (closed || !scene) return;
    cancelAnimationFrame(id);
    id = requestAnimationFrame(tick);
  }

  const watch = new ResizeObserver(() => { size = ''; invalidate(); });
  const stage = {
    renderer,
    canvas,
    info: found, // { tier, reason, info: { renderer, ... } }
    quality: LEVELS[start],
    get scene() { return scene; },
    get closed() { return closed; },
    invalidate,
    keep(name, make) {
      if (!kept.has(name)) kept.set(name, make());
      return kept.get(name);
    },
    show(next, element) {
      if (scene && scene !== next && scene.sleep) scene.sleep();
      const other = scene !== next;
      scene = next;
      host = element;
      if (canvas.parentNode !== element) element.prepend(canvas);
      if (other && scene.setQuality) scene.setQuality(stage.quality);
      size = '';
      last = 0;
      moving = false;
      watch.disconnect();
      watch.observe(element);
      invalidate();
    },
    hide(which) {
      if (scene !== which) return;
      cancelAnimationFrame(id);
      clearTimeout(settle);
      id = 0;
      if (scene.sleep) scene.sleep();
      scene = null;
      watch.disconnect();
      canvas.remove();
    },
    snapshot() {
      const copy = document.createElement('canvas');
      if (!scene || !fit(moving)) return copy;
      scene.draw(moving); // the picture is only there right after drawing
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext('2d').drawImage(canvas, 0, 0);
      return copy;
    },
    close() {
      if (closed) return;
      closed = true;
      opening = null;
      cancelAnimationFrame(id);
      clearTimeout(settle);
      watch.disconnect();
      scene = null;
      for (const s of kept.values()) { try { if (s.dispose) s.dispose(); } catch { /* the chip may be gone already */ } }
      kept.clear();
      canvas.remove();
      closeRenderer(renderer);
    },
  };

  document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = 0; invalidate(); } });
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (closed) return;
    stage.close();
    onLost();
  });
  return stage;
}
