// desk.js: the reader's desk. A book on a green cutting mat, a pencil, an eraser, the light and the camera.
//
//   const desk = createDesk({ renderer, invalidate, quality, font, leafMesh: MESH });
//   desk.resize(cssWidth, cssHeight, pixelRatio);
//   desk.setBook({ width, height, pages, cover: { front, back, spine, cloth } });
//   desk.close(); await desk.openTo(leftLeaves);
//   desk.setPage('left', canvas); desk.setPage('right', canvas);
//   every frame: const more = desk.step(dt); desk.draw(moving);   when all is still: while (desk.refine()) ...one per frame
//
// The renderer belongs to the caller, and so does the clock: nothing here asks for an animation frame. `invalidate` is
// called whenever a new frame is needed. Centimetres inside; paper units (0..1) and client pixels outside.
import * as THREE from './engine.js';
import { SoftLight, DAY, NIGHT, mixLight, CASTS } from './softlight.js';
import * as S from './surfaces.js';
import { BookMesh, Leaf, pageSize } from './bookmesh.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const RAD = Math.PI / 180;
const FOV = 17;                       // a long lens: pages look nearly flat, print stays readable at the edges
const TILT = 16, TILT_CLOSED = 30, TURN_CLOSED = 14, TILT_NEAR = 5;   // degrees from straight above
const READABLE = 420;                 // CSS px: a page narrower than this is hard to read, so show only one
const PASSES = 16;                    // pictures that are averaged when all is still
const SPARE = 4;                      // page pictures kept on the chip although nothing shows them
const MAT_ROOM = 2.2;                 // cm of cutting mat around the open book

/**
 * Camera position from which all points are in the picture and touch its safe area. Exact, no search:
 * each side of the picture is a plane, so every point says how far back the camera has to be.
 * axes: right, up, back (unit vectors of the camera); half: tangent of half the view for left, right, top, bottom.
 */
function fit(points, axes, half) {
  let l = -Infinity, r = -Infinity, t = -Infinity, b = -Infinity;
  for (const p of points) {
    const x = p.dot(axes.right), y = p.dot(axes.up), z = p.dot(axes.back);
    r = Math.max(r, x + half.r * z); l = Math.max(l, -x + half.l * z);
    t = Math.max(t, y + half.t * z); b = Math.max(b, -y + half.b * z);
  }
  const back = Math.max((l + r) / (half.l + half.r), (t + b) / (half.t + half.b));
  const cx = (r - half.r * back + (half.l * back - l)) / 2, cy = (t - half.t * back + (half.b * back - b)) / 2;
  return new THREE.Vector3().addScaledVector(axes.right, cx).addScaledVector(axes.up, cy).addScaledVector(axes.back, back);
}

function axesFor(tilt, turn = 0) {
  const c = Math.cos(tilt * RAD), s = Math.sin(tilt * RAD), a = Math.cos(turn * RAD), b = Math.sin(turn * RAD);
  return { right: new THREE.Vector3(a, 0, -b), up: new THREE.Vector3(-b * c, s, -a * c), back: new THREE.Vector3(b * s, c, a * s) };
}
const facing = (a) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a.right, a.up, a.back));

// Corners of a rectangle on the desk { x, z, w, d, turn }, and whether two of them are at least `gap` apart
const cornersOf = (r) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
  const c = Math.cos(r.turn || 0), s = Math.sin(r.turn || 0), x = u * r.w / 2, z = v * r.d / 2;
  return [r.x + x * c + z * s, r.z - x * s + z * c];
});
function apart(a, b, gap) {
  const A = cornersOf(a), B = cornersOf(b);
  return [a.turn || 0, (a.turn || 0) + Math.PI / 2, b.turn || 0, (b.turn || 0) + Math.PI / 2].some((k) => {
    const on = (list) => list.map(([x, z]) => x * Math.cos(k) - z * Math.sin(k)), p = on(A), q = on(B);
    return Math.max(...p) + gap <= Math.min(...q) || Math.max(...q) + gap <= Math.min(...p);
  });
}

/** quality: a level of support.js. font: for the numbers on the mat. leafMesh: MESH of page-turn.js. */
export function createDesk({
  renderer, invalidate = () => {}, quality = {}, font = "'Familjen Grotesk', sans-serif", leafMesh = { nx: 49, ny: 25 },
}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(FOV, 1.6, 10, 900);
  const light = new SoftLight({ mapSize: quality.shadow ?? 2048 });
  const textures = { detail: S.detailTexture(), weave: S.weaveTexture() };
  const size = { w: 1, h: 1, dpr: 1 };
  let level = quality, night = 0, book = null, shadowDirty = true, woodDirty = false, counts = {};
  const changed = () => { shadowDirty = true; invalidate(); };

  /* ---------- the things on the desk ---------- */
  const wood = S.bakeWood(renderer);
  const plane = new THREE.PlaneGeometry(600, 600, 24, 24).rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(plane, S.woodMaterial(light, wood, textures.detail));
  ground.geometry.setAttribute('ao', new THREE.Float32BufferAttribute(new Float32Array(25 * 25).fill(1), 1));
  ground.position.y = -S.MAT_THICK;
  ground.renderOrder = 2;            // from top to bottom, so that hidden parts of the mat and the desk cost nothing
  const pencil = S.makePencil(light, textures.detail, { font }), eraser = S.makeEraser(light, textures.detail);
  const mat = new THREE.Group();
  scene.add(ground, mat, pencil, eraser);

  const free = (o) => { o.geometry.dispose(); o.material.dispose(); if (o.texture) o.texture.dispose(); };
  function buildMat() {
    for (const o of [...mat.children]) { free(o); mat.remove(o); }
    const f = book.footprint(false), cells = (length) => Math.round(length + 2 * MAT_ROOM - 2 * S.MAT_EDGE);
    const nx = cells(f.x1 - f.x0), nz = cells(f.z1 - f.z0);
    const plate = new THREE.Mesh(S.matGeometry(nx, nz), S.matMaterial(light, textures.detail, nx, nz));
    plate.name = 'cutting mat'; plate.renderOrder = 1; plate.layers.enable(CASTS);
    mat.add(plate, S.matPrint(light, nx, nz, font));
    mat.rect = { x: 0, z: 0, w: nx + 2 * S.MAT_EDGE, d: nz + 2 * S.MAT_EDGE };
    light.setField(Math.max(34, Math.hypot(f.x1, f.z1) + 6));
  }

  // Where a thing lies: x, z of its own zero point, turn in degrees. rect: the ground it covers
  const rectOf = (thing, p) => {
    const turn = p.turn * RAD, b = thing.box;
    return { x: p.x + Math.cos(turn) * b.cx, z: p.z - Math.sin(turn) * b.cx, w: b.w, d: b.d, h: b.h, turn };
  };
  /** Finds a place for a thing beside the book: whole in the picture, on the mat or beside it, touching nothing. */
  function findPlace(thing, list, pose, taken) {
    for (const p of list) {
      const r = rectOf(thing, p), pts = cornersOf(r);
      if (!taken.every((t) => apart(r, t, 0.3))) continue;
      const on = pts.filter(([x, z]) => Math.abs(x) < mat.rect.w / 2 && Math.abs(z) < mat.rect.d / 2).length;
      if (on > 0 && on < 4 && thing === eraser) continue;                       // it would hang over the edge of the mat
      const y = on ? 0 : -S.MAT_THICK;
      if (pts.every(([x, z]) => [y, y + r.h].every((h) => inPicture(pose, x, h, z)))) return { ...p, y };
    }
    return null;
  }
  function inPicture(pose, x, y, z, edge = 7) {
    const { left, top } = toScreen(pose, new THREE.Vector3(x, y, z));
    const { left: l = 0, right: r = 0, top: t = 0, bottom: b = 0 } = view.insets;
    return left > l + edge && left < size.w - r - edge && top > t + edge && top < size.h - b - edge;
  }
  /** Pencil and eraser for a view: beside the book where there is room, else below or above it, else nowhere. */
  function arrange(kind) {
    const pose = poseFor({ ...view, kind, zoom: 1, centre: null }), f = book.footprint(kind === 'closed');
    const rect = { x: (f.x0 + f.x1) / 2, z: 0, w: f.x1 - f.x0, d: f.z1 - f.z0 }, L = pencil.box.w, taken = [rect];
    const beside = [], small = [], each = (list, gaps, spots, turns, put) => {
      for (const gap of gaps) for (const spot of spots) for (const turn of turns) list.push({ ...put(gap, spot), turn });
    };
    const page = kind === 'one' ? book.size.width : 0, mid = page ? (view.side === 'left' ? -page / 2 : page / 2) : rect.x;
    const w = page || rect.w, d = rect.d, away = kind === 'closed' ? [2.6, 1.6] : [2.6, 2.0, 1.6, 1.3, 1.0, 0.8];
    each(beside, away, [0.5, -1.5, -3.5], [94.5, 90, 87.6, 86], (g, z) => ({ x: f.x1 + g, z: z + L / 2 }));
    each(beside, [2.4, 1.7, 1.2], [-L * 0.75, -L * 0.3], [-2.5, -1], (g, x) => ({ x: mid + x, z: f.z1 + g }));
    each(beside, [1.7, 1.2], [-L * 0.3], [2], (g, x) => ({ x: mid + x, z: f.z0 - g }));
    const near = [4.2, 3.6, 3, 2.5, 2.1, 1.8, 1.5, 1.35];
    each(small, near, [0.24, -0.1, -0.3, -0.4], [66, 76, 84, 90, 92.5], (g, z) => ({ x: f.x0 - g, z: z * d }));
    each(small, [6.4, 5.4, 4.4], [0.24, 0], [48, 64, 80], (g, z) => ({ x: f.x1 + g, z: z * d }));
    each(small, [1.9, 1.5, 1.2], [0.32, -0.32], [12, 4], (g, x) => ({ x: mid + x * w, z: f.z0 - g }));
    each(small, [1.9, 1.5, 1.2], [0.32, -0.32], [12, 4], (g, x) => ({ x: mid + x * w, z: f.z1 + g }));
    const p = findPlace(pencil, beside, pose, taken);
    if (p) taken.push(rectOf(pencil, p));
    return { pencil: p, eraser: findPlace(eraser, small, pose, taken) };
  }
  let places = {};
  /** Puts the things where `arrange` said, or glides them there while the book opens. */
  function putThings(kind, ms = 0) {
    const to = arrange(kind), from = places, now = { pencil: { ...pencil.place }, eraser: { ...eraser.place } };
    const lamp = light.x, side = book.size.width * (kind === 'two' ? 0 : kind === 'one' && view.side === 'left' ? -0.5 : 0.5);
    places = to;
    const set = (t) => {
      light.set(light.now, lerp(lamp, side, t));
      for (const [name, thing] of [['pencil', pencil], ['eraser', eraser]]) {
        const b = to[name], a = from[name] && b ? now[name] : b;
        thing.visible = !!b;
        if (!b) continue;
        const y = t < 1 && a.x !== b.x ? 0 : b.y;      // on its way it slides over the mat
        const p = thing.place = { x: lerp(a.x, b.x, t), y, z: lerp(a.z, b.z, t), turn: lerp(a.turn, b.turn, t) };
        thing.position.set(p.x, p.y, p.z); thing.rotation.y = p.turn * RAD;
      }
      standing();
    };
    if (ms) run('things', ms, (t) => set(ease(t))); else { stop('things'); set(1); }
  }
  // what stands on the desk takes sky light from it
  function standing() {
    const boxes = book.feet();
    for (const thing of [pencil, eraser].filter((o) => o.visible)) {
      const r = rectOf(thing, thing.place);
      boxes.push({ ...r, turn: -r.turn, h: r.h * 0.8 + thing.place.y, r: 0.2 });
    }
    boxes.push({ ...mat.rect, h: 0, r: 0.6 });
    light.setBoxes(boxes);
    changed();
  }

  /* ---------- camera ---------- */
  const view = { kind: 'auto', side: 'right', zoom: 1, centre: null, insets: {} };
  let kind = 'two', pose = null;
  const tan = () => { const t = Math.tan(FOV * RAD / 2); return { x: t * size.w / size.h, y: t }; };
  const halves = (insets, margin = 0.035) => {
    const t = tan(), k = 1 - 2 * margin, part = (px, whole) => 2 * (px || 0) / whole;
    const least = (v) => Math.max(0.05, v);
    return {
      l: t.x * least(k - part(insets.left, size.w)), r: t.x * least(k - part(insets.right, size.w)),
      t: t.y * least(k - part(insets.top, size.h)), b: t.y * least(k - part(insets.bottom, size.h)),
    };
  };
  function toScreen(at, v) {
    const p = v.clone().sub(at.position).applyQuaternion(at.quaternion.clone().invert()), t = tan();
    return { left: (p.x / -p.z / t.x + 1) / 2 * size.w, top: (1 - p.y / -p.z / t.y) / 2 * size.h };
  }
  /** 'two' or 'one' for a wish of 'auto': two pages while both stay readable, one for landscape pages. */
  function resolve(wish) {
    if (aim ? aim.shut : book.closed) return 'closed';
    if (wish === 'two' || wish === 'one') return wish;
    if (book.oneSided || book.size.width > book.size.height) return 'one';
    const p = poseFor({ ...view, kind: 'two', zoom: 1, centre: null });
    const [a, b] = [0, 1].map((x) => toScreen(p, book.pagePoint('right', x, 0.5)));
    return b.left - a.left >= READABLE ? 'two' : 'one';
  }
  /** Camera for a view, without moving there. Zoomed in, `centre` (a point in the book) lies in the middle of the free area. */
  function poseFor(v) {
    const zoom = v.kind === 'closed' ? 1 : clamp(v.zoom, 1, 6), half = halves(v.insets);
    const tilt = lerp(TILT, TILT_NEAR, clamp((zoom - 1) / 1.6, 0, 1));
    const axes = v.kind === 'closed' ? axesFor(TILT_CLOSED, TURN_CLOSED) : axesFor(tilt);
    const pts = book.corners(v.kind, v.side), quaternion = facing(axes), far = fit(pts, axes, half);
    if (zoom === 1) return { position: far, quaternion, zoom };
    // the visible window must not leave the book
    const c = v.centre || book.pagePoint(v.kind === 'two' ? 'right' : v.side, v.kind === 'two' ? 0 : 0.5, 0.4);
    const depth = (far.dot(axes.back) - c.dot(axes.back)) / zoom, on = (axis, a, b) => {
      const all = pts.map((p) => p.dot(axis)), lo = Math.min(...all) - 0.8, hi = Math.max(...all) + 0.8, w = depth * (a + b) / 2;
      return hi - lo < 2 * w ? (lo + hi) / 2 : clamp(c.dot(axis), lo + w, hi - w);
    };
    const x = on(axes.right, half.l, half.r), y = on(axes.up, half.t, half.b), z = c.dot(axes.back);
    const point = (a, b, d) => {
      const p = new THREE.Vector3().addScaledVector(axes.right, a).addScaledVector(axes.up, b);
      return p.addScaledVector(axes.back, d);
    };
    return {
      position: point(x - depth * (half.r - half.l) / 2, y - depth * (half.t - half.b) / 2, z + depth),
      quaternion, zoom, centre: point(x, y, z), depth, axes, half,
    };
  }
  function look(p) {
    camera.position.copy(p.position); camera.quaternion.copy(p.quaternion);
    camera.updateMatrixWorld();
    invalidate();
  }
  function flyTo(target, ms) {
    pose = target;
    if (!ms) { stop('camera'); look(target); return Promise.resolve(); }
    const a = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
    const at = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
    return run('camera', ms, (t) => {
      const e = ease(t);
      at.position.lerpVectors(a.position, target.position, e); at.quaternion.slerpQuaternions(a.quaternion, target.quaternion, e);
      look(at);
    });
  }
  /**
   * zoom: 1 = everything fits. at: { side, x, y }, the place on the paper to look at, in the middle of the free area,
   * or under the client point `under: { left, top }`. insets: CSS px along the edges that other things cover.
   */
  function setView({ at, under, ...wish } = {}, { ms = 0 } = {}) {
    Object.assign(view, wish);
    if (!view.insets) view.insets = {};
    if (!book) return Promise.resolve();
    const before = kind;
    kind = resolve(view.kind);
    if (at) {
      view.centre = book.pagePoint(at.side || view.side, at.x, at.y);
      if (under && view.zoom > 1) {
        const p = poseFor({ ...view, kind }), t = tan(), box = canvasBox();
        const tx = (2 * (under.left - box.left) / size.w - 1) * t.x, ty = (1 - 2 * (under.top - box.top) / size.h) * t.y;
        view.centre.addScaledVector(p.axes.right, p.depth * ((p.half.r - p.half.l) / 2 - tx));
        view.centre.addScaledVector(p.axes.up, p.depth * ((p.half.t - p.half.b) / 2 - ty));
      }
    }
    const target = poseFor({ ...view, kind });
    view.centre = target.centre || null;
    if (kind !== before || wish.insets || !places.kind) { putThings(kind, ms); places.kind = kind; }
    return flyTo(target, ms);
  }
  /** Moves a zoomed picture by CSS pixels, as if the paper were pushed. False when nothing moves. */
  function panBy(dx, dy) {
    if (!book || !pose || !pose.centre) return false;
    const k = 2 * pose.depth * tan().y / size.h, was = pose.centre;
    view.centre = was.clone().addScaledVector(pose.axes.right, -dx * k).addScaledVector(pose.axes.up, dy * k);
    const target = poseFor({ ...view, kind });
    view.centre = target.centre;
    flyTo(target, 0);
    return target.centre.distanceToSquared(was) > 1e-8;
  }

  /* ---------- movements: camera, opening, things. step(dt) drives them all ---------- */
  const moves = new Map();
  let aim = null;                    // while the book swings: { shut }, what it is going to be
  function stop(name) { const m = moves.get(name); moves.delete(name); if (m) m.done(); }
  function run(name, ms, tick) {
    stop(name);
    return new Promise((done) => { moves.set(name, { time: 0, ms, tick, done }); tick(0); invalidate(); });
  }
  function step(dt) {
    for (const [name, m] of [...moves]) {
      if (moves.get(name) !== m) continue;
      m.time += dt * 1000;
      m.tick(Math.min(1, m.time / m.ms));
      if (m.time >= m.ms) stop(name);
    }
    if (moves.size) invalidate();
    return moves.size > 0;
  }

  /* ---------- page pictures ---------- */
  const pictures = new Map();        // canvas -> { texture, uses }
  function pictureOf(canvas) {
    if (!canvas) return null;
    let p = pictures.get(canvas);
    if (!p) {
      const t = new THREE.CanvasTexture(canvas);
      // print is averaged as sRGB numbers, like a flat page on screen, so small text stays black
      t.colorSpace = THREE.NoColorSpace; t.anisotropy = level.anisotropy || 8;
      t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
      p = { texture: t, uses: 0 };
    } else pictures.delete(canvas);  // the last one asked for is the last one to go
    pictures.set(canvas, p);
    return p;
  }
  const take = (canvas) => { const p = pictureOf(canvas); if (p) p.uses += 1; return p ? p.texture : null; };
  const give = (canvas) => { const p = canvas && pictures.get(canvas); if (p) p.uses -= 1; };
  function sweep(keep = SPARE) {
    let spare = [...pictures].filter(([, p]) => p.uses < 1);
    spare = spare.slice(0, Math.max(0, spare.length - keep));
    for (const [canvas, p] of spare) { p.texture.dispose(); pictures.delete(canvas); }
  }
  const shown = { left: null, right: null };
  function setPage(side, canvas = null) {
    if (!book) return;
    const old = shown[side], texture = take(canvas);
    shown[side] = canvas; give(old);
    book.setPage(side, texture);
    invalidate();
  }
  /** The canvas was painted again (a new mark, a sharper page): send it to the chip once more. */
  function repaint(canvas) { const p = pictures.get(canvas); if (p) { p.texture.needsUpdate = true; invalidate(); } }
  /** Sends a picture to the chip before it is needed, so that a turn does not begin with a pause. */
  function warm(canvas) { const p = pictureOf(canvas); if (p) { renderer.initTexture(p.texture); sweep(); } }

  /* ---------- the book ---------- */
  const leaves = new Set();
  let covers = [];
  function dropBook() {
    if (!book) return;
    for (const l of [...leaves]) l.remove();
    for (const side of ['left', 'right']) { give(shown[side]); shown[side] = null; }
    covers.forEach(give); covers = [];
    book.dispose(); book = null;
    sweep(0);
  }
  /** Takes the book off the desk and frees its pictures. */
  function clear() { for (const name of [...moves.keys()]) stop(name); dropBook(); }
  /** width, height: paper in points. oneSided: every leaf carries one page, on its front. look: 'book' | 'notebook' | 'spiral'. */
  function setBook({ width, height, pages, oneSided = false, look: kindOfBook = 'book', cover = {} }) {
    clear();
    covers = [cover.front, cover.back, cover.spine].filter(Boolean);
    const [front, back, spine] = [cover.front, cover.back, cover.spine].map((c) => take(c));
    book = new BookMesh(light, {
      ...pageSize(width, height), leaves: Math.max(1, oneSided ? pages : Math.ceil(pages / 2)), look: kindOfBook,
      cover: { front, back, spine, cloth: cover.cloth }, textures, changed,
    });
    book.oneSided = oneSided;
    scene.add(book);
    aim = null; view.centre = null; view.zoom = 1; places = {};
    book.pose(0, 0);
    buildMat();
    setView();
  }
  /** Lie open with this many leaves on the left. The camera stays where it is, unless the book was closed. away: leaves in the air. */
  function open(left, away = 0) {
    if (!book) return;
    stop('book'); aim = null;
    const was = book.closed;
    book.pose(clamp(left, 0, book.leaves), 1, away);
    if (was) setView(); else standing();
  }
  function close() {
    if (!book) return;
    stop('book'); aim = null; view.zoom = 1; view.centre = null;
    book.pose(book.left, 0);
    setView();
  }
  // a cover starts slowly, falls over and is slowed down by the air under it
  const turnOver = (t) => (t >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * Math.pow(t, 0.92)));
  function swing(left, from, to, ms) {
    const mine = { shut: to === 0 };
    stop('book'); aim = mine;
    const done = run('book', ms, (t) => { book.pose(left, lerp(from, to, turnOver(t))); standing(); });
    setView({}, { ms });
    return done.then(() => { if (aim === mine) aim = null; });
  }
  /** Opens the closed book from the desk: the cover and the leaves that go left swing over, the camera comes along. */
  function openTo(left, { ms = 700 } = {}) {
    if (book && book.closed && ms) return swing(clamp(left, 0, book.leaves), 0, 1, ms);
    open(left);
    return Promise.resolve();
  }
  /** The reverse: the book closes on the desk, front cover up. */
  function closeSlowly({ ms = 700 } = {}) {
    if (!book || book.closed || !ms) { close(); return Promise.resolve(); }
    view.zoom = 1; view.centre = null;
    return swing(book.left, book.opening, 0, ms);
  }
  /** A loose leaf. front faces up while it lies on the right, back while it lies on the left. */
  function addLeaf({ front = null, back = null } = {}) {
    const leaf = new Leaf(book, leafMesh);
    let now = [null, null];
    leaf.setPictures = (p) => {
      if (!leaves.has(leaf)) return;            // it was removed, perhaps with its book
      const next = [p.front === undefined ? now[0] : p.front, p.back === undefined ? now[1] : p.back], t = next.map(take);
      now.forEach(give); now = next;
      leaf.show(...t); invalidate();
    };
    leaf.remove = () => { if (!leaves.delete(leaf)) return; now.forEach(give); leaf.dispose(); changed(); };
    leaves.add(leaf); book.add(leaf);
    leaf.setPictures({ front, back });
    return leaf;
  }

  /* ---------- from the screen to the paper and back ---------- */
  const canvasBox = () => renderer.domElement.getBoundingClientRect();
  const caster = new THREE.Raycaster();
  function pointAt(clientX, clientY) {
    if (!book) return null;
    const box = canvasBox(), x = clientX - box.left, y = clientY - box.top;
    if (x < 0 || y < 0 || x > size.w || y > size.h) return null;
    caster.setFromCamera(new THREE.Vector2(2 * x / size.w - 1, 1 - 2 * y / size.h), camera);
    let best = book.hit(caster.ray);
    for (const [on, thing] of [['pencil', pencil], ['eraser', eraser]]) {
      const h = thing.visible && caster.intersectObject(thing, false)[0];
      if (h && (!best || h.distance < best.far)) best = { on, side: null, x: null, y: null, far: h.distance };
    }
    return best ? { on: best.on, side: best.side, x: best.x, y: best.y } : { on: 'desk', side: null, x: null, y: null };
  }
  function onScreen(side, x, y) {
    if (!book) return null;
    const box = canvasBox(), p = toScreen(camera, book.pagePoint(side, x, y));
    return { left: p.left + box.left, top: p.top + box.top };
  }

  /* ---------- drawing ---------- */
  function resize(w, h, dpr = 1) {
    size.dpr = dpr;
    if (w === size.w && h === size.h) { invalidate(); return; }   // only the sharpness: the camera may be on its way
    size.w = Math.max(1, w); size.h = Math.max(1, h);
    camera.aspect = size.w / size.h; camera.updateProjectionMatrix();
    places.kind = null;
    if (book) setView();
    invalidate();
  }
  // Everything the picture depends on, because the renderer is shared. The canvas gets its size here and not in
  // resize(), so that it is never empty for a moment.
  function prepare() {
    if (renderer.getPixelRatio() !== size.dpr) renderer.setPixelRatio(size.dpr);
    const s = renderer.getSize(new THREE.Vector2());
    if (s.x !== size.w || s.y !== size.h) renderer.setSize(size.w, size.h, false);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;   // the shader writes sRGB itself
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = true;
    renderer.setClearColor(0x6b4526, 1);
    renderer.setScissorTest(false); renderer.setViewport(0, 0, size.w, size.h);
    if (woodDirty) { S.bakeWood(renderer, wood); woodDirty = false; }
  }
  function count(work) {
    const { info } = renderer, auto = info.autoReset;
    info.autoReset = false; info.reset();
    work();
    counts = { calls: info.render.calls, triangles: info.render.triangles };
    info.autoReset = auto;
  }
  function draw(moving = false) {
    prepare(); still.pass = 0;
    const map = level.shadow ?? 2048;
    light.uniforms.uTaps.value.set(moving ? 7 : 10, moving ? (map > 1024 ? 12 : 9) : 16);
    count(() => {
      if (shadowDirty) { light.render(renderer, scene); shadowDirty = false; }
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    });
    sweep();
  }

  // A picture that stands still gets better: the same frame again, each time moved by a fraction of a pixel and with
  // other shadow samples, and the average of all of them on screen. Then nothing is drawn until something moves.
  const FULL = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
  const over = (fragmentShader, rest) => new THREE.ShaderMaterial({
    uniforms: { t: { value: null }, a: { value: 1 } }, vertexShader: FULL, fragmentShader, depthTest: false, depthWrite: false, ...rest,
  });
  const HEAD = 'varying vec2 vUv; uniform sampler2D t; uniform float a;';
  const still = {
    pass: 0, frame: null, sum: null, scene: new THREE.Scene(), camera: new THREE.Camera(),
    add: over(`${HEAD} void main() { gl_FragColor = vec4(texture2D(t, vUv).rgb, a); }`, { transparent: true }),
    show: over(`${HEAD} void main() {
      float g = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
      gl_FragColor = vec4(texture2D(t, vUv).rgb + (g - .5) / 255., 1.);
    }`),
  };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), still.show);
  quad.frustumCulled = false; still.scene.add(quad);
  function freeStill() {
    for (const k of ['frame', 'sum']) { if (still[k]) still[k].dispose(); still[k] = null; }
  }
  /** One more pass over a picture that stands still. True while another one helps. Its memory is given back at the end. */
  function refine() {
    if (!book || moves.size || shadowDirty || still.pass >= PASSES) return false;
    prepare();
    const { x: w, y: h } = renderer.getDrawingBufferSize(new THREE.Vector2());
    const near = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    if (!still.frame || still.frame.width !== w || still.frame.height !== h) {
      freeStill(); still.pass = 0;
      still.frame = new THREE.WebGLRenderTarget(w, h, near);
      still.sum = new THREE.WebGLRenderTarget(w, h, { ...near, type: THREE.HalfFloatType, depthBuffer: false });
    }
    const n = still.pass++, part = (x) => x - Math.floor(x);
    camera.setViewOffset(w, h, part(0.5 + n * 0.7548776662) - 0.5, part(0.5 + n * 0.5698402910) - 0.5, w, h);
    light.uniforms.uPhase.value = part(n * 0.61803398875);
    light.uniforms.uTaps.value.set(10, 16);
    renderer.setRenderTarget(still.frame); renderer.render(scene, camera);
    quad.material = still.add; still.add.uniforms.t.value = still.frame.texture; still.add.uniforms.a.value = 1 / (n + 1);
    renderer.autoClear = n === 0;
    renderer.setRenderTarget(still.sum); renderer.render(still.scene, still.camera);
    renderer.autoClear = true;
    camera.clearViewOffset(); light.uniforms.uPhase.value = 0;
    renderer.setRenderTarget(null);
    if (n >= 3) {                      // fewer passes would look rougher than the frame that is on screen now
      quad.material = still.show; still.show.uniforms.t.value = still.sum.texture;
      renderer.render(still.scene, still.camera);
    }
    if (still.pass < PASSES) return true;
    freeStill();
    return false;
  }

  function setNight(t) {
    night = clamp(t, 0, 1);
    light.set(night <= 0 ? DAY : night >= 1 ? NIGHT : mixLight(DAY, NIGHT, night));
    changed();
  }
  /** Another level of support.js, while a page is not turning. */
  function setQuality(q) {
    level = q; light.setMap(q.shadow ?? 2048);
    const sharp = q.anisotropy || 8;
    for (const { texture } of pictures.values()) {
      if (texture.anisotropy !== sharp) { texture.anisotropy = sharp; texture.needsUpdate = true; }
    }
    changed();
  }

  function stats() {
    const { info } = renderer, mb = (px, bytes) => Math.round(px * bytes / 1048576), area = (o) => o.width * o.height;
    const small = 256 * 256 + 128 * 128 + 640 * 320 + 1024 * 64;             // grain, cloth, numbers of the mat, words on the pencil
    const megabytes = {                                                       // 16 / 3: four bytes and the smaller copies
      pages: mb([...pictures.values()].reduce((sum, p) => sum + area(p.texture.image), 0), 16 / 3),
      own: mb(area(wood) + small, 16 / 3), shadow: mb(light.size * light.size, 5), refine: still.frame ? mb(area(still.frame), 16) : 0,
    };
    const { geometries, textures: count } = info.memory;
    return { ...counts, geometries, textures: count, programs: info.programs ? info.programs.length : 0, megabytes };
  }
  const restored = () => { woodDirty = true; changed(); };
  renderer.domElement.addEventListener('webglcontextrestored', restored);
  function dispose() {
    for (const name of [...moves.keys()]) stop(name);
    dropBook();
    renderer.domElement.removeEventListener('webglcontextrestored', restored);
    for (const o of [...mat.children, ground, pencil, eraser]) free(o);
    freeStill(); quad.geometry.dispose(); still.add.dispose(); still.show.dispose();
    wood.dispose(); textures.detail.dispose(); textures.weave.dispose(); light.dispose();
    scene.clear();
  }

  setNight(0);
  return {
    setBook, clear, open, close, openTo, closeSlowly, setPage, repaint, warm, rest: () => (book ? book.rest() : null), addLeaf,
    setView, panBy, pointAt, onScreen, setNight, setQuality, resize, step, draw, refine, dispose, stats,
    get kind() { return kind; }, get zoom() { return view.zoom; },
    get closed() { return !book || book.closed; }, get moving() { return moves.size > 0; },
    scene, camera,
  };
}
