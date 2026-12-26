/* shelf.js - the library as a real bookcase. It draws with a renderer from outside and never asks for a frame itself.
 *
 *   const shelf = createShelf({ renderer, invalidate, quality })     quality: one of the levels in support.js
 *   shelf.build({ books: [{ id, kind, seed, face, pages, w, h, color, pictures: { front, spine, back } }], add, width })
 *        width: CSS px of the case; w, h: thickness and height of the spine in CSS px, as bookSize() in covers.js gives them
 *   shelf.setPictures(id, { front, spine, back })   may come any time later; id 'add': front = the sticky note
 *   shelf.missing() -> [{ id, part, height }]       pictures it would like to have, height in px (after build)
 *   shelf.height                                    CSS px the case needs, for the scroller
 *   shelf.resize(w, h, dpr), shelf.setScroll(px)    canvas size; px = how far the case is scrolled up (negative: room above it)
 *   shelf.setNight(0..1), shelf.setHover(id | 'add' | null)
 *   shelf.rectOf(id)                                { left, top, width, height } in CSS px on the canvas, at rest
 *   shelf.takeOut(id, { front, at }) -> Promise     front: a bigger picture of the cover; at: where the cover ends up (CSS px)
 *   shelf.putBack(id, { animate }) -> Promise, shelf.drop(id) -> Promise
 *   shelf.step(dt) -> true while something moves, shelf.draw(moving), shelf.refine() -> true while one more pass helps
 *   shelf.sleep()                                   gives back the memory of the still picture while the shelf is hidden
 *   shelf.stats(), shelf.dispose()
 *
 * 1 unit = 100 CSS px at the front edge of the shelf. x to the right, y up, z towards the reader.
 * The middle of the first ceiling is 0, 0, 0.
 */
import * as THREE from './engine.js';
import { createLook, DEPTH, POST, ROW } from './look.js';
import { bakeWood, createBookcase, layoutShelves, DECOR_W } from './bookcase.js';
import { createAtlas, createPacker, createPaint, disposeRelief, PAD } from './paint.js';
import { BIG, createBooks } from './books3d.js';
import { addDecor, paintDecor, DECOR_PICTURES } from './decor.js';
import { Mesher, clamp, lerp } from './mesher.js';

const PX = 100;
const EYE = 15; // distance of the eye from the front of the shelf: a mild perspective
const AIR = { top: 4, bottom: 46 }; // CSS px around the case; its shadow falls into the lower part
const TIME = { hover: 0.15, out: 0.55, back: 0.5, drop: 0.55 };
const NOTE = [330, 356]; // pixels of the sticky note
const PASSES = 16; // pictures averaged into one still picture

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const inOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2);
const out = (t) => 1 - (1 - t) ** 3;
const chance = (seed, k) => {
  const x = Math.sin((seed % 9973) * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};
const numberOf = (seed) =>
  typeof seed === 'number' ? Math.abs(seed) : [...String(seed || 1)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
const UP = new THREE.Vector3(0, 1, 0),
  RIGHT = new THREE.Vector3(1, 0, 0),
  FRONT = new THREE.Vector3(0, 0, 1);
const turnOf = (yaw, tip = 0, lean = 0) =>
  new THREE.Quaternion()
    .setFromAxisAngle(FRONT, lean)
    .multiply(new THREE.Quaternion().setFromAxisAngle(RIGHT, tip))
    .multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw));

export function createShelf({ renderer, invalidate = () => {}, quality = {}, reducedMotion = false }) {
  const shadowSize = quality.shadow ?? 1024,
    seeThrough = (renderer.getContext().getContextAttributes() || {}).alpha;
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(30, 1, 1, 40);
  const look = createLook({ taps: quality.name === 'high' ? 16 : 12, mapSize: shadowSize || 512 });
  look.key.castShadow = shadowSize > 0;
  const wood = bakeWood(renderer, { size: (quality.dpr ?? 1.5) >= 1.5 ? 2048 : 1024 });
  const bookcase = createBookcase({ look, wood });
  const things = new THREE.Group();
  scene.add(look.lamps, bookcase.group, things);

  let atlas = null,
    material = null,
    books = null,
    decor = null;
  let items = new Map(),
    rows = [],
    innerW = 0,
    made = '';
  const kept = new Map(); // pictures by book, so a new order of the books does not need them again
  let view = { w: 1, h: 1, dpr: 1 },
    scroll = 0,
    night = 0,
    hover = null;
  let shadowRange = null,
    shadowDirty = true,
    passes = 0,
    still = null,
    closed = false;
  const ground = createGround(),
    pane = createPane();
  scene.add(ground.mesh, pane.mesh);

  /* ---------- building ---------- */
  function build({ books: list = [], add = false, width: w }) {
    innerW = w / PX - 2 * POST;
    const wish = list.map((b, i) => {
      const face = b.face ?? i % 5 === 0;
      const T = (b.w || clamp(24 + Math.sqrt(b.pages || 20) * 2.6, 30, 62)) / PX,
        H = face ? 2 : (b.h || 190) / PX;
      return {
        ...b,
        face,
        seed: numberOf(b.seed ?? b.id),
        W: H * 0.75,
        H,
        T,
        kindOf: face ? 'face' : 'spine',
        slot: face ? 1.58 : T + 0.03,
      };
    });
    if (add) wish.push({ id: 'add', kindOf: 'add', slot: 1.5, H: 1.86 });
    rows = layoutShelves(
      wish.map((b) => ({ kind: b.kindOf, w: b.slot, book: b })),
      innerW,
    );
    bookcase.build({ innerW, rows: rows.length });
    look.setCase({ halfW: innerW / 2, y0: 0, rows: rows.length });
    ground.fit(innerW / 2 + POST, bookcase.height);
    const known = new Set(wish.map((b) => b.id));
    for (const b of wish) if (b.pictures) kept.set(b.id, { ...kept.get(b.id), ...b.pictures });
    for (const id of kept.keys()) if (!known.has(id)) kept.delete(id);
    // only the width changed: all pictures and books stay as they are
    const recipe = wish.map((b) => [b.id, b.kind, b.face, b.T, b.H, b.color, !!b.pictures].join()).join(';');
    const fresh = recipe !== made;
    if (fresh) {
      made = recipe;
      makeAtlas(wish);
    }
    const old = items;
    items = new Map();
    rows.forEach(placeRow);
    for (const it of items.values()) {
      const was = old.get(it.id);
      if (!was) continue;
      it.out = was.flight && was.flight.key === 'out' ? was.flight.to : was.out; // a book that is out stays out
      it.end = was.end;
    }
    for (const was of old.values()) if (was.flight) was.flight.done(false);
    if (fresh)
      books.build(
        [...items.values()]
          .filter((i) => i.kindOf !== 'add')
          .map((i) => ({
            id: i.id,
            kind: i.kind,
            W: i.W,
            H: i.H,
            T: i.T,
            face: i.face,
            color: i.color,
            seed: i.seed,
            images: kept.get(i.id),
          })),
      );
    fillDecor();
    shadowRange = null;
    aim();
    for (const it of items.values()) pose(it);
    changed();
  }
  /** One texture for all pictures, just large enough for this library. */
  function makeAtlas(wish) {
    const all = createBooks.wishes(wish.filter((b) => b.kindOf !== 'add')).map((q) => [q.w, q.h]);
    const fixed = [[16, 16], ...DECOR_PICTURES, NOTE, [BIG.w, BIG.h]];
    const wide = all.reduce((sum, [w, h]) => sum + w * h, 0) > 1.6e6 ? 4096 : 2048;
    let density = 1,
      tall = 0;
    for (; !tall; density = tall ? density : density * 0.9) {
      // a very large library gets smaller pictures
      const p = createPacker(wide, 4096),
        room = (n) => Math.ceil(n) + 2 * PAD;
      const fits =
        fixed.every(([w, h]) => p.place(room(w), room(h))) && all.every(([w, h]) => p.place(room(w * density), room(h * density)));
      if (fits) tall = Math.min(4096, Math.ceil((p.used + 16) / 128) * 128);
    }
    if (atlas && atlas.width === wide && atlas.height === tall) atlas.clear();
    else {
      if (atlas) atlas.dispose();
      if (books) {
        scene.remove(books.group);
        books.dispose();
        material.dispose();
      }
      atlas = createAtlas(renderer, { width: wide, height: tall, anisotropy: quality.anisotropy || 8 });
      material = createPaint({ look, atlas });
      books = createBooks({ renderer, look, atlas, material });
      pane.setMaterial(material);
      scene.add(books.group);
    }
    books.density = density;
    decor = paintDecor(atlas);
    pane.useAtlas(atlas);
  }
  /** Where everything on one shelf stands: the same order and distances as the flat bookcase. */
  function placeRow(row, r) {
    const floor = bookcase.floorY(r),
      end = innerW / 2 - 0.16;
    let x = -innerW / 2 + 0.16,
      before = null;
    row.things = [];
    if (row.bookend && row.items.length) {
      row.things.push({ name: 'bookend', x: x + 0.09, z: -0.16 });
      x += 0.21;
    }
    row.items.forEach(({ book: b }, i) => {
      const it = { ...b, row: r, floor, hover: 0, out: 0, dropped: 1, flight: null, end: null };
      const z = -0.1 - 0.05 * chance(b.seed || 1, 1);
      if (b.kindOf === 'add') {
        it.x0 = x + 0.06;
        it.x1 = it.x0 + 1.4;
        it.z = -0.2;
      } else if (b.face) {
        // shows its cover: a little turned, leaning back
        const yaw = 0.1 + 0.12 * chance(b.seed, 2),
          tip = -0.07;
        it.x0 = x + 0.05;
        it.x1 = it.x0 + 1.5;
        it.q = turnOf(yaw, tip);
        const depth = b.T / 2 + 0.12,
          mid = new THREE.Vector3((it.x0 + it.x1) / 2, floor, z - depth);
        it.p = mid.sub(new THREE.Vector3(b.W / 2, 0, 0).applyQuaternion(it.q));
        it.p.y = floor + (b.T / 2) * Math.sin(-tip);
      } else {
        it.x0 = x;
        it.x1 = x + b.T;
        it.q = turnOf(Math.PI / 2 + 0.012 * (chance(b.seed, 3) - 0.5));
        it.p = new THREE.Vector3(x + b.T / 2, floor, z - 0.12);
        const free = innerW - 0.28 - row.used - row.reserve,
          a = (9 * Math.PI) / 180;
        if (i && i === row.items.length - 1 && free > b.T * (Math.cos(a) - 1) + b.H * Math.sin(a) + 0.12) {
          // the last one leans on its neighbour
          const high = b.H * Math.cos(a) <= before.H,
            foot = before.x1 + 0.012 + (high ? b.H * Math.sin(a) : before.H * Math.tan(a));
          it.q = turnOf(Math.PI / 2, 0, a);
          it.lean = a;
          it.p.set(foot + (b.T / 2) * Math.cos(a), floor + (b.T / 2) * Math.sin(a), z - 0.12);
          it.x0 = foot - b.H * Math.sin(a);
          it.x1 = foot + b.T * Math.cos(a);
        }
      }
      items.set(it.id, it);
      before = it;
      x = it.x1 + (b.kindOf === 'add' ? 0.09 : b.face ? 0.08 : 0.03);
    });
    const w = DECOR_W[row.decor];
    row.things.push({ name: row.decor, x: end - 0.02 - w / 2, z: -0.62 });
    if (row.decor2) row.things.push({ name: row.decor2, x: -w / 2, z: -0.62 });
  }
  function fillDecor() {
    for (const m of [...things.children]) {
      things.remove(m);
      m.geometry.dispose();
    }
    rows.forEach((row, r) => {
      // one mesh per shelf, so hidden shelves cost nothing
      const m = new Mesher();
      for (const t of row.things) {
        const turn = t.name === 'bookend' ? 0 : -0.22 * Math.sign(t.x) * Math.min(1, Math.abs(t.x) / 3);
        const at = new THREE.Matrix4().makeRotationY(turn).setPosition(t.x, bookcase.floorY(r), t.z);
        m.at(at, () => addDecor(m, t.name, { pics: decor, seed: r * 7 + 1 }));
      }
      const lamps = look.uniforms.uLamps.value.x;
      for (let k = 0; k < lamps; k++)
        m.at(new THREE.Matrix4().setPosition(((k + 0.5) / lamps - 0.5) * innerW, -r * ROW, -0.17), () => addDecor(m, 'lamp'));
      const mesh = new THREE.Mesh(m.geometry(), material);
      mesh.castShadow = mesh.receiveShadow = true;
      things.add(mesh);
    });
    const it = items.get('add');
    pane.show(it ? { x: (it.x0 + it.x1) / 2, y: it.floor, z: it.z } : null);
  }

  /* ---------- where a book is ---------- */
  const M = new THREE.Matrix4(),
    tmp = new THREE.Matrix4();
  /** Position and turn of a book standing on the shelf; pulled: 0..1, tipped forward over its lower front edge */
  function atRest(it, pulled) {
    const e = pulled * pulled * (3 - 2 * pulled);
    const pivot = new THREE.Vector3(it.p.x, it.floor, it.p.z + (it.face ? it.T / 2 : 0.1));
    const tip = new THREE.Quaternion().setFromAxisAngle(RIGHT, (it.face ? 0.05 : 0.105) * e);
    const p = it.p.clone().sub(pivot).applyQuaternion(tip).add(pivot);
    p.z += (it.face ? 0.24 : 0.2) * e;
    return { p, q: tip.multiply(it.q) };
  }
  /** Where the cover ends up in front of the reader: scale (1 = size on the shelf) and middle, in units of 100 px on the canvas. */
  function goal(it) {
    const { w, h } = view,
      r = it.end;
    const high = r ? r.height : Math.max(Math.min(h * 0.82, (w * 0.8 * it.H) / it.W), 120);
    return { s: high / PX / it.H, X: r ? (r.left + r.width / 2 - w / 2) / PX : 0, Y: r ? (h / 2 - r.top - r.height / 2) / PX : 0 };
  }
  function pose(it) {
    if (it.kindOf === 'add') {
      pane.lift(it.hover);
      return;
    }
    let { p, q } = atRest(it, it.hover);
    if (it.out > 0) {
      const t = it.out,
        g = goal(it),
        local = new THREE.Vector3(it.W / 2, it.H / 2, 0);
      const c = local.clone().applyQuaternion(q).add(p); // middle of the book on the shelf
      const s0 = EYE / (EYE - c.z),
        s1 = EYE / (EYE - (EYE - EYE / g.s - it.T / 2));
      const s = lerp(s0, s1, inOut(t)),
        k = 0.25,
        straight = s0 * (1 + k * (1 - Math.exp(-(s / s0 - 1) / k))); // first straight out of the row
      const go = smooth(0.2, 1, t),
        X = lerp(c.x * straight, g.X, go),
        Y = lerp((c.y - camera.position.y) * straight, g.Y, go);
      q = q.clone().slerp(new THREE.Quaternion(), smooth(0.16, 0.94, t));
      q.multiply(new THREE.Quaternion().setFromAxisAngle(FRONT, -0.05 * Math.sin(Math.PI * t)));
      p = new THREE.Vector3(X / s, camera.position.y + Y / s, EYE - EYE / s).sub(local.applyQuaternion(q));
    }
    if (it.dropped < 1) {
      // a new book comes in from the front
      const left = 1 - out(it.dropped),
        tip = new THREE.Quaternion().setFromAxisAngle(RIGHT, 0.32 * left);
      q = tip.multiply(q);
      p = p.clone();
      p.z += 3.4 * left;
      p.y += 0.5 * left;
    }
    books.setMatrix(it.id, M.compose(p, q, new THREE.Vector3(1, 1, 1)));
  }
  /** Moves out (or dropped) of one book from its present value to `to`. */
  function fly(it, key, to, seconds) {
    if (it.flight) it.flight.done(false);
    if (reducedMotion || seconds <= 0) {
      it[key] = to;
      it.flight = null;
      pose(it);
      changed();
      return Promise.resolve(true);
    }
    return new Promise((done) => {
      it.flight = { key, from: it[key], to, t: 0, seconds: seconds * Math.max(0.35, Math.abs(to - it[key])), done };
      changed();
    });
  }

  /* ---------- the camera ---------- */
  const topOf = () => bookcase.height.top + AIR.top / PX;
  function aim() {
    const { w, h } = view;
    camera.position.set(0, topOf() - (scroll + h / 2) / PX, EYE);
    camera.fov = (2 * Math.atan(h / 2 / PX / EYE) * 180) / Math.PI;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    for (const it of items.values()) if (it.out > 0) pose(it);
    aimShadow();
  }
  /** The shadow map covers the shelves on screen and one more on each side, so scrolling a little costs nothing. */
  function aimShadow() {
    if (!rows.length) return;
    const top = topOf() - scroll / PX,
      bottom = top - view.h / PX;
    const a = clamp(Math.floor(-top / ROW - 0.15), 0, rows.length - 1),
      b = clamp(Math.floor(-bottom / ROW + 0.15), 0, rows.length - 1);
    if (shadowRange && a >= shadowRange[0] && b <= shadowRange[1]) return;
    shadowRange = [Math.max(0, a - (rows.length > 6 ? 0 : 1)), Math.min(rows.length - 1, b + 1)];
    look.fitShadow({
      halfW: innerW / 2 + POST + 0.15,
      top: -shadowRange[0] * ROW + 0.4,
      bottom: -(shadowRange[1] + 1) * ROW - 0.32,
    });
    shadowDirty = true;
  }
  const project = (p) => {
    const s = (EYE * PX) / (EYE - p.z);
    return [view.w / 2 + p.x * s, view.h / 2 - (p.y - camera.position.y) * s];
  };
  function rectOf(id) {
    const it = items.get(id);
    if (!it) return null;
    const pts = [];
    if (it.kindOf === 'add')
      for (const x of [it.x0, it.x1]) for (const y of [0, it.H]) pts.push(project({ x, y: it.floor + y, z: it.z }));
    else {
      // the visible front only: the spine side of a standing book, the cover of one that faces out
      const xs = it.face ? [0, it.W] : [0, 0],
        zs = it.face ? [it.T / 2, it.T / 2] : [-it.T / 2, it.T / 2];
      for (const k of [0, 1])
        for (const y of [0, it.H]) pts.push(project(new THREE.Vector3(xs[k], y, zs[k]).applyQuaternion(it.q).add(it.p)));
    }
    const left = Math.min(...pts.map((p) => p[0])),
      top = Math.min(...pts.map((p) => p[1]));
    return { left, top, width: Math.max(...pts.map((p) => p[0])) - left, height: Math.max(...pts.map((p) => p[1])) - top };
  }

  /* ---------- drawing ---------- */
  function changed(shadow = true) {
    shadowDirty = shadowDirty || shadow;
    passes = 0;
    if (!closed) invalidate();
  }
  function step(dt) {
    let moving = false;
    for (const it of items.values()) {
      const want = hover === it.id && !(it.out > 0) ? 1 : 0;
      let touched = false;
      if (it.hover !== want) {
        const by = reducedMotion ? 1 : dt / TIME.hover;
        it.hover = want ? Math.min(1, it.hover + by) : Math.max(0, it.hover - by);
        touched = true;
        moving = moving || it.hover !== want;
      }
      const f = it.flight;
      if (f) {
        f.t = Math.min(1, f.t + dt / f.seconds);
        it[f.key] = lerp(f.from, f.to, f.t);
        touched = true;
        if (f.t < 1) moving = true;
        else {
          it.flight = null;
          if (f.key === 'out' && !f.to) books.sharpen(it.id, null);
          f.done(true);
        }
      }
      if (touched) {
        pose(it);
        shadowDirty = true;
        passes = 0;
      }
    }
    let far = 0;
    for (const it of items.values()) far = Math.max(far, smooth(0.15, 1, it.out));
    look.setHeld(far * 0.38);
    pane.setHeld(far * 0.38);
    return moving;
  }
  function prepare() {
    const r = renderer,
      { w, h, dpr } = view,
      size = r.getSize(new THREE.Vector2());
    if (r.getPixelRatio() !== dpr || size.x !== w || size.y !== h) {
      r.setPixelRatio(dpr);
      r.setSize(w, h, false);
    }
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NoToneMapping; // the materials do it themselves
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = shadowDirty;
    books.flush();
    r.autoClear = true;
    r.setClearColor(night > 0.5 ? 0x0f1f1b : 0xdfe8e1, seeThrough ? 0 : 1);
    shadowDirty = false;
  }
  function draw() {
    prepare();
    passes = 0;
    look.uniforms.uPhase.value = 0;
    camera.clearViewOffset();
    renderer.setRenderTarget(null);
    renderer.info.reset();
    renderer.render(scene, camera);
    api.last = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  }
  /** Adds one more picture, moved by part of a pixel and with another shadow pattern, to the average. Shown after every fourth. */
  function refine() {
    if (passes >= PASSES) return false;
    const w = Math.round(view.w * view.dpr),
      h = Math.round(view.h * view.dpr);
    if (!still) still = createStill();
    still.size(w, h);
    prepare();
    const n = passes,
      j = [halton(n + 1, 2) - 0.5, halton(n + 1, 3) - 0.5];
    look.uniforms.uPhase.value = n + 1;
    camera.setViewOffset(w, h, j[0], j[1], w, h);
    renderer.setRenderTarget(still.one);
    renderer.render(scene, camera);
    camera.clearViewOffset();
    passes = n + 1;
    still.add(renderer, 1 / passes);
    if (passes % 4 === 0) still.show(renderer);
    return passes < PASSES;
  }

  const api = {
    build,
    rectOf,
    step,
    draw,
    refine,
    last: null,
    missing: () => (books ? books.missing() : []),
    get height() {
      return Math.round((bookcase.height.top - bookcase.height.bottom) * PX) + AIR.top + AIR.bottom;
    },
    setPictures(id, pictures) {
      if (id === 'add') {
        if (pictures.front) pane.setNote(pictures.front);
        changed(false);
        return;
      }
      const it = items.get(id);
      if (!it) return;
      const { front, ...rest } = pictures;
      if (front && it.out > 0)
        books.sharpen(id, front); // it is in the reader's hand: show all of it
      else {
        kept.set(id, { ...kept.get(id), ...pictures });
        if (front) books.setImage(id, 'front', front);
      }
      for (const part of ['spine', 'back']) if (rest[part]) books.setImage(id, part, rest[part]);
      changed(false);
    },
    resize(w, h, dpr = 1) {
      view = { w, h, dpr };
      aim();
      changed(false);
    },
    setScroll(px) {
      if (px === scroll) return;
      scroll = px;
      aim();
      changed(false);
    },
    setNight(t) {
      night = t;
      look.setNight(t);
      bookcase.setNight(t);
      ground.setNight(t);
      pane.setNight(t);
      changed(false);
    },
    setHover(id) {
      if (id === hover) return;
      hover = id;
      changed(false);
    },
    async takeOut(id, { front = null, at = null } = {}) {
      const it = items.get(id);
      if (!it || it.kindOf === 'add') return false;
      it.end = at;
      if (front) {
        books.sharpen(id, front);
      }
      return fly(it, 'out', 1, TIME.out);
    },
    async putBack(id, { animate = true } = {}) {
      const it = items.get(id);
      if (!it || it.kindOf === 'add') return false;
      const ok = await fly(it, 'out', 0, animate ? TIME.back : 0);
      if (!animate || reducedMotion) books.sharpen(id, null);
      return ok;
    },
    async drop(id) {
      const it = items.get(id);
      if (!it || it.kindOf === 'add') return false;
      it.dropped = 0;
      pose(it);
      return fly(it, 'dropped', 1, TIME.drop);
    },
    sleep() {
      if (still) still.dispose();
      still = null;
    },
    stats: () => ({
      ...api.last,
      ...(books ? books.stats() : {}),
      shelves: rows.length,
      rowsInShadow: shadowRange,
      textureMB: +(
        (atlas ? atlas.width * atlas.height * 4 * 1.33 : 0) / 1e6 +
        (wood.image.width ** 2 * 4 * 1.33) / 1e6 +
        (shadowSize ** 2 * 4) / 1e6 +
        (still ? still.bytes() / 1e6 : 0)
      ).toFixed(1),
      textures: renderer.info.memory.textures,
      geometries: renderer.info.memory.geometries,
    }),
    dispose() {
      closed = true;
      for (const it of items.values()) if (it.flight) it.flight.done(false);
      for (const m of [...things.children]) m.geometry.dispose();
      if (books) books.dispose();
      if (material) material.dispose();
      if (atlas) atlas.dispose();
      if (still) still.dispose();
      disposeRelief();
      bookcase.dispose();
      wood.userData.target.dispose();
      look.key.dispose();
      ground.dispose();
      pane.dispose();
      scene.clear();
    },
  };
  look.setNight(0);
  return api;
}

const halton = (i, b) => {
  let f = 1,
    r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
};

/* ---------- a still picture made of many ---------- */
function createStill() {
  const make = (depthBuffer) =>
    new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      depthBuffer,
      generateMipmaps: false,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
  const one = make(true),
    sum = make(false),
    cam = new THREE.Camera(),
    scene = new THREE.Scene();
  const vertexShader = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';
  const add = new THREE.ShaderMaterial({
    uniforms: { map: { value: one.texture } },
    vertexShader,
    fragmentShader:
      'varying vec2 vUv; uniform sampler2D map; void main() { gl_FragColor = min( texture2D( map, vUv ), vec4( 8.0 ) ); }',
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ConstantAlphaFactor,
    blendDst: THREE.OneMinusConstantAlphaFactor,
    blendSrcAlpha: THREE.ConstantAlphaFactor,
    blendDstAlpha: THREE.OneMinusConstantAlphaFactor,
  });
  const show = new THREE.ShaderMaterial({
    uniforms: { map: { value: sum.texture } },
    vertexShader,
    fragmentShader: `varying vec2 vUv; uniform sampler2D map;
void main() {
  vec4 c = texture2D( map, vUv ); gl_FragColor = vec4( c.rgb / max( c.a, 1e-4 ), c.a );
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
}`,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), add);
  quad.frustumCulled = false;
  scene.add(quad);
  return {
    one,
    size(w, h) {
      if (one.width !== w || one.height !== h) {
        one.setSize(w, h);
        sum.setSize(w, h);
      }
    },
    add(renderer, part) {
      quad.material = add;
      add.blendAlpha = part;
      renderer.autoClear = false;
      renderer.setRenderTarget(sum);
      renderer.render(scene, cam);
      renderer.autoClear = true;
    },
    show(renderer) {
      quad.material = show;
      renderer.setRenderTarget(null);
      renderer.render(scene, cam);
    },
    bytes: () => one.width * one.height * (8 + 4 + 8),
    dispose() {
      one.dispose();
      sum.dispose();
      add.dispose();
      show.dispose();
      quad.geometry.dispose();
    },
  };
}

/* ---------- small helpers of the scene ---------- */
/** The soft shadow of the whole case on the page behind it, like the one of the flat bookcase. */
function createGround() {
  const material = new THREE.ShaderMaterial({
    uniforms: { extent: { value: new THREE.Vector2(1, 1) }, tint: { value: new THREE.Vector4(0.032, 0.013, 0.003, 0.5) } },
    vertexShader:
      `varying vec2 vP;
void main() {
  vP = ( modelMatrix * vec4( position, 1.0 ) ).xy - modelMatrix[ 3 ].xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`,
    fragmentShader: `varying vec2 vP; uniform vec2 extent; uniform vec4 tint;
void main() {
  if ( abs( vP.x ) < extent.x - 0.12 && vP.y > 0.45 - extent.y && vP.y < extent.y ) discard; // never inside the case
  vec2 d = abs( vP ) - extent + 0.30; float outside = length( max( d, 0.0 ) ) + min( max( d.x, d.y ), 0.0 );
  gl_FragColor = vec4( tint.rgb, tint.a * pow( ( 1.0 - smoothstep( -0.12, 0.62, outside ) ), 1.6 ) );
  #include <colorspace_fragment>
}`,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.renderOrder = -1;
  return {
    mesh,
    fit(half, height) {
      const h = (height.top - height.bottom) / 2;
      material.uniforms.extent.value.set(half + 0.02, h - 0.02);
      mesh.position.set(0, (height.top + height.bottom) / 2 - 0.27, -0.4);
      mesh.scale.set(half * 2 + 2, h * 2 + 2, 1);
    },
    setNight(t) {
      material.uniforms.tint.value.set(0.032 * (1 - t), 0.013 * (1 - t), 0.003 * (1 - t), lerp(0.5, 0.8, t));
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
/** The place for a new notebook: a dashed outline with a yellow note stuck on it. */
function createPane() {
  const W = 1.4,
    H = 1.86,
    mesh = new THREE.Group();
  mesh.visible = false;
  const canvas = document.createElement('canvas');
  canvas.width = W * 300;
  canvas.height = H * 300;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const sheet = new THREE.Mesh(
    new THREE.PlaneGeometry(W, H).translate(0, H / 2, 0),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
  );
  sheet.renderOrder = 2;
  mesh.add(sheet);
  let note = null,
    rect = null,
    picture = null;
  const size = { w: 1.1, h: 1.1 };
  function outline() {
    // dashed line, a faint sheet, and the soft shadow of the note
    const g = canvas.getContext('2d'),
      k = 300;
    g.clearRect(0, 0, canvas.width, canvas.height);
    const m = 0.02 * k,
      w = canvas.width - 2 * m,
      h = canvas.height - 2 * m;
    g.beginPath();
    g.roundRect(m, m, w, h, [0.05 * k, 0.12 * k, 0.12 * k, 0.05 * k]);
    g.fillStyle = 'rgba(255,246,228,.1)';
    g.fill();
    g.strokeStyle = 'rgba(255,246,228,.72)';
    g.lineWidth = 0.026 * k;
    g.setLineDash([0.075 * k, 0.05 * k]);
    g.lineCap = 'butt';
    g.stroke();
    g.setLineDash([]);
    g.save();
    g.translate(canvas.width / 2, canvas.height / 2 + 0.07 * k);
    g.rotate((-4 * Math.PI) / 180);
    g.shadowColor = 'rgba(30,14,2,.6)';
    g.shadowBlur = 0.11 * k;
    g.shadowOffsetY = 2000 + 0.03 * k;
    g.fillStyle = '#000';
    g.fillRect((-size.w / 2 + 0.03) * k, -(size.h / 2) * k - 2000, (size.w - 0.06) * k, size.h * k);
    g.restore();
    texture.needsUpdate = true;
  }
  function plain() {
    // a note without words
    const c = document.createElement('canvas');
    c.width = 330;
    c.height = 330;
    const g = c.getContext('2d');
    const f = g.createLinearGradient(0, 0, 0, 330);
    f.addColorStop(0, '#fff3a6');
    f.addColorStop(1, '#ffec82');
    g.fillStyle = f;
    g.fillRect(0, 0, 330, 330);
    g.strokeStyle = '#3a3320';
    g.lineWidth = 15;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(165, 108);
    g.quadraticCurveTo(169, 165, 164, 222);
    g.moveTo(107, 166);
    g.quadraticCurveTo(165, 160, 224, 164);
    g.stroke();
    return c;
  }
  function shape(atlas) {
    // paper stuck at its upper edge, the lower edge comes loose
    const m = new Mesher(),
      N = 10,
      front = [],
      back = [],
      { w, h } = size;
    for (let j = 0; j <= N; j++) {
      const v = j / N,
        y = h / 2 - v * h,
        rows = [[], []];
      for (let i = 0; i <= 6; i++) {
        const u = i / 6,
          x = (u - 0.5) * w,
          k = Math.max(0, v - 0.12),
          z = 0.012 + 0.15 * k * k * (0.75 + 0.35 * u),
          s = (-0.3 * k * (0.75 + 0.35 * u)) / h;
        rows[0].push(m.v([x, y, z], [0, s * -1 * -1, 1], { uv: atlas.uv(rect, u, v), mat: [1, 0.86, 0, 1], loc: [x, y] }));
        rows[1].push(m.v([x, y, z - 0.004], [0, -s, -1], { c: [0.8, 0.7, 0.3], mat: [1, 0.9, 0, 1] }));
      }
      front.push(rows[0]);
      back.push(rows[1]);
    }
    m.grid(front);
    m.grid(back);
    return m.geometry();
  }
  function stick() {
    // puts the picture of the note into its place; its shape may be new
    const img = picture || plain();
    size.h = (size.w * img.height) / img.width;
    if (rect) api.atlas.put(rect, img);
    if (note) {
      mesh.remove(note);
      note.geometry.dispose();
      note = null;
    }
    outline();
  }
  const api = {
    mesh,
    useAtlas(atlas) {
      rect = atlas.alloc(NOTE[0], NOTE[1]);
      api.atlas = atlas;
      stick();
    }, // the atlas is new or was emptied
    setNote(img) {
      picture = img;
      stick();
      api.atlas.flush();
      if (mesh.visible) api.show(api.at);
    },
    setMaterial(m) {
      api.material = m;
    },
    show(at) {
      mesh.visible = !!at;
      api.at = at;
      if (!at || !rect) return;
      if (!note) {
        note = new THREE.Mesh(shape(api.atlas), api.material);
        note.castShadow = true;
        note.receiveShadow = true;
        note.position.set(0, H / 2, 0.004);
        note.rotation.z = (4 * Math.PI) / 180;
        mesh.add(note);
      }
      mesh.position.set(at.x, at.y + 0.02, at.z);
      mesh.rotation.x = -0.03;
    },
    lift(t) {
      const e = t * t * (3 - 2 * t);
      if (api.at) {
        mesh.position.z = api.at.z + 0.2 * e;
        mesh.position.y = api.at.y + 0.02 + 0.06 * e;
      }
    },
    setNight(t) {
      api.night = t;
      api.setHeld(0);
    },
    setHeld(t) {
      sheet.material.color.setScalar(lerp(1, 0.7, api.night || 0) * (1 - t));
    },
    dispose() {
      sheet.geometry.dispose();
      sheet.material.dispose();
      texture.dispose();
      if (note) note.geometry.dispose();
    },
  };
  return api;
}
