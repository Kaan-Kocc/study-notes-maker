/* books3d.js - hand-made notebooks and PDF books as real books. All books together are one mesh and one draw call.
 *
 * API
 *   addBook(mesher, spec, pics)      one book as plain geometry, also for the stacked books of decor.js
 *   BINDING[kind]                    how each cover kind is built (board thickness, round spine, corners, material)
 *   createBooks({ renderer, look, atlas })   -> books
 *     books.mesh                     put this into the scene
 *     books.build(list)              list: [{ id, kind, W, H, T, face, color, images: { front, spine, back }, seed }]
 *                                    W cover width, H height, T thickness in units (1 unit = 100 px of the flat shelf)
 *                                    images may be missing: the book is then plain `color` until setImage()
 *     books.setImage(id, part, img)  part: 'front' | 'spine' | 'back'; books.flush() before the next picture is drawn
 *     books.missing()                pictures that are not there yet or too small
 *     books.sharpen(id, img)         gives one book a big front picture (used while it comes to the reader); null = back to small
 *     books.setMatrix(id, m)         where the book is. Own axes: x from the spine to the page edge, y up, z out of the front cover
 *     books.stats(), books.dispose()
 */
import * as THREE from './engine.js';
import { Mesher, lin, clamp } from './mesher.js';
import { createPaint, PLAIN, PAPER, LEATHER, CLOTH, CARD, PAGES, METAL } from './paint.js';

export const BINDING = {
  //          board  margin  spine bulge (of T)  corner  hinge groove  material  roughness   raised bands, headband
  kraft: { b: 0.016, inset: 0.01, bulge: 0.17, corner: 0.12, groove: 0.006, mat: PAPER, rough: 0.92 },
  compo: {
    b: 0.02,
    inset: 0.008,
    bulge: 0.13,
    corner: 0.12,
    groove: 0.004,
    mat: CARD,
    rough: 0.48,
    spineMat: CLOTH,
    spineRough: 0.75,
  },
  dots: { b: 0.026, inset: 0.026, bulge: 0.18, corner: 0.1, groove: 0.012, mat: CARD, rough: 0.55, band: '#e58aa4' },
  leather: {
    b: 0.036,
    inset: 0.036,
    bulge: 0.21,
    corner: 0.09,
    groove: 0.018,
    mat: LEATHER,
    rough: 0.5,
    ribs: true,
    band: '#c9a14a',
  },
  canvas: { b: 0.034, inset: 0.034, bulge: 0.19, corner: 0.08, groove: 0.016, mat: CLOTH, rough: 0.95, band: '#efe3c8' },
  spiral: { b: 0.016, inset: 0.022, bulge: 0, corner: 0.12, groove: 0, mat: CARD, rough: 0.5 },
  grid: { b: 0.018, inset: 0.01, bulge: 0.15, corner: 0.12, groove: 0.005, mat: PAPER, rough: 0.8 },
  riso: { b: 0.018, inset: 0.01, bulge: 0.12, corner: 0.05, groove: 0.005, mat: PAPER, rough: 0.72 },
};

/* ---------- one book ---------- */
const BEV = 0.009;
/** upper outline of a cover from the spine side to the page edge; the lower one is its mirror image */
function chain(W, H, e, rl, rr, xs = []) {
  const o = [];
  if (rl > 0)
    for (let k = 0; k <= 3; k++) {
      const a = Math.PI - ((k / 3) * Math.PI) / 2,
        r = Math.max(rl - e, 0.002);
      o.push({ x: rl + r * Math.cos(a), y: H - rl + r * Math.sin(a), nx: Math.cos(a), ny: Math.sin(a) });
    }
  else o.push({ x: 0, y: H - e, nx: 0, ny: 1 });
  for (const x of xs) o.push({ x, y: H - e, nx: 0, ny: 1 });
  const r = Math.max(rr - e, 0.002),
    n = rr > 0.04 ? 6 : 2;
  for (let k = 0; k <= n; k++) {
    const a = Math.PI / 2 - ((k / n) * Math.PI) / 2;
    o.push({ x: W - rr + r * Math.cos(a), y: H - rr + r * Math.sin(a), nx: Math.cos(a), ny: Math.sin(a) });
  }
  return o;
}
function buildBook(spec, uv, white) {
  const m = new Mesher(),
    front = addBook(m, spec, uv, white),
    geo = m.geometry();
  geo.userData.front = front;
  return geo;
}
/** Adds a book to a Mesher. pics: { front, spine, back } as (u, v) -> [s, t] in the atlas, null = plain spec.tint. */
export function addBook(m, spec, pics, white = [0, 0]) {
  const { W, H, T } = spec;
  const B = BINDING[spec.kind] || BINDING.kraft;
  const uv = {},
    dye = {};
  for (const part of ['front', 'spine', 'back']) {
    uv[part] = pics[part] || (() => white);
    dye[part] = !pics[part] && spec.tint ? lin(spec.tint) : [1, 1, 1];
  }
  const spiral = spec.kind === 'spiral';
  const seed = (spec.seed || 0) % 97;
  const b = B.b,
    bulge = spiral ? 0 : clamp(T * B.bulge, 0.03, 0.12),
    half = T / 2;
  const skin = [B.mat, B.rough, 0, 1];
  const plain = { uv: white, mat: [PAPER, 0.9, 0, 1] };
  const paper = lin(spec.paper || '#f3ead6'),
    lining = lin(spec.lining || '#e9dec6');
  const rl = spiral ? 0.05 : 0;
  // hinge: a soft groove next to the spine, where the cover folds
  const g0 = 0.045,
    g1 = 0.145;
  const dent = (x) => (B.groove && x > g0 && x < g1 ? B.groove * Math.sin((Math.PI * (x - g0)) / (g1 - g0)) ** 2 : 0);
  const slope = (x) =>
    B.groove && x > g0 && x < g1 ? ((B.groove * Math.PI) / (g1 - g0)) * Math.sin((2 * Math.PI * (x - g0)) / (g1 - g0)) : 0;
  const xs = spiral ? [W * 0.5] : [0.03, g0, 0.07, 0.095, 0.12, g1, W * 0.5];

  /* cover boards: outside, rim, inside */
  for (const side of [1, -1]) {
    const own = side > 0 ? dye.front : dye.back;
    const pic = (x, y) => (side > 0 ? uv.front(x / W, 1 - y / H) : uv.back(1 - x / W, 1 - y / H));
    const inn = chain(W, H, BEV, rl, B.corner, xs),
      out = chain(W, H, 0, rl, B.corner, xs);
    const put = (q, z, n, o) => m.v([q.x, q.y, side * z], n, o);
    const low = (q) => ({ x: q.x, y: H - q.y, nx: q.nx, ny: -q.ny });
    const top = [],
      bot = [];
    for (const q of inn) {
      const z = half - dent(q.x),
        n = [slope(q.x), 0, side],
        shade = 1 - dent(q.x) * 14;
      const o = (p) => ({ uv: pic(p.x, p.y), c: own, mat: [skin[0], skin[1], 0, shade], loc: [p.x + seed, p.y] });
      top.push(put(q, z, n, o(q)));
      bot.push(put(low(q), z, n, o(low(q))));
    }
    m.grid([top, bot]);
    const ring = (list) => [...list, ...list.slice().reverse().map(low)];
    const I = ring(inn),
      O = ring(out);
    const rows = [[], [], [], []];
    for (let k = 0; k < I.length; k++) {
      const i = I[k],
        u = O[k],
        t = { uv: pic(u.x, u.y), c: own, mat: skin, loc: [u.x + u.y + seed, 0] };
      const d = dent(u.x);
      rows[0].push(put(i, half - d, [0, 0, side], { ...t, uv: pic(i.x, i.y) }));
      rows[1].push(put(u, half - BEV - d, [u.nx, u.ny, side * 0.25], t));
      rows[2].push(put(u, half - b, [u.nx, u.ny, 0], t));
      rows[3].push(put(u, half - b, [0, 0, -side], { ...plain, c: lining }));
    }
    m.grid(rows.slice(0, 3), rl > 0);
    const it = [],
      ib = [];
    for (const q of out) {
      it.push(put(q, half - b, [0, 0, -side], { ...plain, c: lining }));
      ib.push(put(low(q), half - b, [0, 0, -side], { ...plain, c: lining }));
    }
    m.grid([it, ib]);
  }

  /* spine: a soft arc from cover to cover */
  if (!spiral) {
    const N = 12,
      sm = [B.spineMat ?? B.mat, B.spineRough ?? B.rough, 0, 1];
    const arc = (off, lift = 0) => {
      const o = [];
      for (let k = 0; k <= N; k++) {
        const f = Math.PI / 2 - (k / N) * Math.PI,
          X = Math.max(bulge - off, 0.004) + lift,
          Z = half - off + lift * 0.6;
        o.push({ x: -X * Math.cos(f), z: Z * Math.sin(f), nx: -Math.cos(f) / X, nz: Math.sin(f) / Z });
      }
      return o;
    };
    const row = (y, a, ny, shade = 1) =>
      a.map((q) => {
        const l = Math.hypot(q.nx, q.nz);
        return m.v([q.x, y, q.z], [q.nx / l, ny, q.nz / l], {
          uv: uv.spine(0.5 + clamp(q.z / T, -0.5, 0.5), 1 - y / H),
          c: dye.spine,
          mat: [sm[0], sm[1], 0, shade],
          loc: [q.z * 1.12 + seed, y],
        });
      });
    const A = arc(0);
    const rows = [row(0, arc(BEV), -2), row(BEV, A, -0.3)];
    if (B.ribs) {
      // raised bands between the gold lines of the picture
      const w = 0.036;
      for (const y of [H * 0.08 + w, H * 0.92 - w]) {
        rows.push(
          row(y - w - 0.012, A, -0.25, 0.8),
          row(y - w + 0.004, arc(0, 0.016), -0.7),
          row(y, arc(0, 0.022), 0),
          row(y + w - 0.004, arc(0, 0.016), 0.7),
          row(y + w + 0.012, A, 0.25, 0.8),
        );
      }
    }
    rows.push(row(H - BEV, A, 0.3), row(H, arc(BEV), 2), row(H, arc(b), 2));
    m.grid(rows);
    // inside of the spine, seen from above
    const inside = (y, k) =>
      arc(b).map((q) => m.v([q.x, y, q.z], [-q.nx, 0, -q.nz], { ...plain, c: lining, mat: [PLAIN, 0.9, 0, k] }));
    m.grid([inside(H, 0.8), inside(H - 0.08, 0.3)]);
    m.grid([inside(0, 0.6), inside(0.08, 0.3)]);
  }

  /* page block */
  {
    const zb = half - b,
      i = B.inset,
      rr = Math.max(B.corner - i, 0.008),
      hollow = B.bulge > 0.15 ? bulge * 0.6 : 0,
      belly = Math.max(bulge - b - 0.004, 0),
      x0 = spiral ? 0.02 : 0;
    const band = B.band ? lin(B.band) : null;
    const M = 6;
    const rows = [];
    const c1 = chain(W - i, H - 2 * i, 0, 0, rr, band ? [0.028, 0.0281, W * 0.6] : [W * 0.6]);
    const list = [
      ...c1,
      ...c1
        .slice()
        .reverse()
        .map((q) => ({ x: q.x, y: H - 2 * i - q.y, nx: q.nx, ny: -q.ny })),
    ];
    for (let k = 0; k <= M; k++) {
      const s = -1 + (2 * k) / M,
        z = zb * s,
        cv = Math.sqrt(Math.max(0, 1 - s * s));
      const r = [];
      let run = 0,
        px = 0,
        py = 0;
      list.forEach((q, j) => {
        const start = q.x < 0.001,
          right = q.x > W - i - rr - 0.001;
        let x = q.x;
        if (start) x = x0 - belly * cv;
        else if (right) x -= hollow * cv * (q.nx > 0.01 ? 1 : 0.6);
        if (j) run += Math.hypot(q.x - px, q.y - py);
        px = q.x;
        py = q.y;
        const isBand = band && q.x < 0.02801;
        const nz = right && hollow ? (s * hollow) / Math.max(zb, 0.05) : 0;
        const stripe = isBand ? (k % 2 ? 1 : 0.55) : 1;
        r.push(
          m.v(
            [x, q.y + i, z],
            [q.nx, q.ny, nz * q.nx],
            isBand
              ? { uv: white, c: band.map((v) => v * stripe), mat: [PLAIN, 0.7, 0, 0.9] }
              : { uv: white, c: paper, mat: [PAGES, 0.95, 0, 1], loc: [z + seed * 1.7, run + seed] },
          ),
        );
      });
      rows.push(r);
    }
    m.grid(rows);
    if (spiral) {
      // the back of the sheets shows between the wire
      const e = [];
      for (let k = 0; k <= 1; k++) {
        const z = zb * (k ? 1 : -1);
        e.push([
          m.v([x0, i, z], [-1, 0, 0], { uv: white, c: paper, mat: [PAGES, 0.95, 0, 0.8], loc: [z + seed, 0] }),
          m.v([x0, H - i, z], [-1, 0, 0], { uv: white, c: paper, mat: [PAGES, 0.95, 0, 0.8], loc: [z + seed, H] }),
        ]);
      }
      m.grid(e);
    }
  }

  /* wire spiral and the paper label around it */
  let front = -bulge;
  if (spiral) {
    const pitch = 0.052 * W,
      hole = 0.06 * W,
      out = 0.085,
      turns = Math.floor((H - 0.06) / pitch),
      rw = 0.0125;
    front = -out - 0.02;
    const cx = (hole - out) / 2,
      rx = (hole + out) / 2 + 0.004,
      rz = half + 0.022,
      SEG = 12,
      SID = 5;
    const steel = lin('#cfd4dc');
    for (let t = 0; t < turns; t++) {
      const yc = H - (t + 0.5) * pitch;
      const rows = [];
      for (let k = 0; k <= SEG; k++) {
        const a = Math.PI * (0.5 - 0.2) + (k / SEG) * Math.PI * 1.4; // from the front hole around the outside to the back hole
        const ca = Math.cos(a),
          sa = Math.sin(a),
          y = yc + pitch * 0.42 * (k / SEG - 0.5) * -1;
        const sq = (v) => Math.sign(v) * Math.abs(v) ** 0.8; // a little boxy, close to the book
        const P = [cx + rx * sq(ca), y, rz * sq(sa)];
        const nx = ca / rx,
          nz = sa / rz,
          nl = Math.hypot(nx, nz);
        const r = [];
        for (let j = 0; j < SID; j++) {
          const f = (j / SID) * Math.PI * 2,
            n = [(nx / nl) * Math.cos(f), Math.sin(f), (nz / nl) * Math.cos(f)];
          r.push(
            m.v([P[0] + n[0] * rw, P[1] + n[1] * rw, P[2] + n[2] * rw], n, {
              uv: white,
              c: steel,
              mat: [METAL, 0.3, 0.9, Math.cos(f) < -0.3 ? 0.5 : 1],
            }),
          );
        }
        rows.push(r);
      }
      m.grid(rows, true);
    }
    const lx = out + rw + 0.006,
      N = 10,
      rows = [[], []]; // label: only the paper part of the picture is solid (alpha test)
    for (let k = 0; k <= N; k++) {
      const f = Math.PI / 2 - (k / N) * Math.PI,
        q = { x: cx - (lx + cx) * Math.cos(f) ** 0.7, z: (half + 0.012) * Math.sin(f) };
      for (let j = 0; j < 2; j++)
        rows[j].push(
          m.v([q.x, j * H, q.z], [-Math.cos(f) - 0.02, 0, Math.sin(f) * 0.8], {
            uv: uv.spine(0.5 + clamp(q.z / T, -0.5, 0.5), 1 - j),
            mat: [PAPER, 0.85, 0, 1],
            loc: [q.z, j * H],
          }),
        );
    }
    m.grid(rows);
  }
  return front;
}

/* ---------- all books ---------- */
const PARTS = ['front', 'spine', 'back'];
// picture pixels per 1/100 unit: spines and covers that face the reader sharp, hidden covers small
const SHARP = { spine: 2.2, face: 2.4, thin: 0.8, back: 0.5 };
const sizeOf = (b, part) => {
  const k = SHARP[part === 'front' ? (b.face ? 'face' : 'thin') : part] * 100;
  return { w: (part === 'spine' ? b.T : b.W) * k, h: b.H * k };
};

export function createBooks({ renderer, look, atlas, material = null }) {
  const mat = material || createPaint({ look, atlas });
  const group = new THREE.Group();
  let mesh = null;
  const map = new Map();
  let big = null,
    bigId = null,
    stale = false;
  const uvFor = (e) => {
    const f = (r) => (r ? (u, v) => atlas.uv(r, u, v) : null);
    return { front: f((bigId === e.spec.id && big) || e.rect.front), spine: f(e.rect.spine), back: f(e.rect.back) };
  };
  const paintPart = (e, part) => {
    const r = e.rect[part],
      img = e.spec.images && e.spec.images[part],
      ring = part === 'spine' && e.spec.kind === 'spiral';
    if (!r) return;
    if (img) atlas.put(r, img, { fill: ring ? null : undefined });
    else atlas.fill(r, ring ? '#fffdf7' : e.spec.color || '#b98a5b');
    stale = true;
  };
  const reshape = (e) => {
    const g = buildBook(e.spec, uvFor(e), atlas.white);
    mesh.setGeometryAt(e.geo, g);
    g.dispose();
  };
  const api = {
    group,
    material: mat,
    density: 1,
    get mesh() {
      return mesh;
    },
    build(list) {
      if (mesh) {
        group.remove(mesh);
        mesh.dispose();
        mesh.geometry.dispose();
      }
      map.clear();
      bigId = null;
      const geos = [];
      let nv = 0,
        ni = 0;
      big = atlas.alloc(BIG.w, BIG.h);
      const rects = new Map(list.map((spec) => [spec, {}]));
      for (const q of createBooks.wishes(list)) rects.get(q.spec)[q.part] = atlas.alloc(q.w * api.density, q.h * api.density);
      for (const spec of list) {
        const e = { spec, rect: rects.get(spec) };
        for (const part of PARTS) paintPart(e, part);
        const g = buildBook(spec, uvFor(e), atlas.white);
        geos.push([e, g]);
        nv += g.attributes.position.count;
        ni += g.index.count;
        map.set(spec.id, e);
      }
      mesh = new THREE.BatchedMesh(Math.max(list.length, 1), Math.max(nv, 1), Math.max(ni, 1), mat);
      mesh.frustumCulled = false;
      mesh.sortObjects = false; // each book is tested on its own
      mesh.castShadow = mesh.receiveShadow = true;
      for (const [e, g] of geos) {
        e.geo = mesh.addGeometry(g);
        e.index = mesh.addInstance(e.geo);
        g.dispose();
      }
      group.add(mesh);
      api.count = { books: list.length, vertices: nv, bookTriangles: ni / 3 };
      return api;
    },
    setImage(id, part, img) {
      const e = map.get(id);
      if (!e) return;
      e.spec.images = { ...e.spec.images, [part]: img };
      paintPart(e, part);
    },
    /** Pictures that are missing or too small for their place: [{ id, part, height }], height in pixels. */
    missing() {
      const list = [];
      for (const [id, e] of map)
        for (const part of PARTS) {
          const img = e.spec.images && e.spec.images[part],
            r = e.rect[part];
          if (r && (!img || img.height < r.h * 0.8)) list.push({ id, part, height: r.h });
        }
      return list;
    },
    /** Gives one book a big front picture while it comes to the reader; null = back to the small one. */
    sharpen(id, img) {
      const before = map.get(bigId),
        e = map.get(id);
      if (!img) {
        if (before && bigId === id) {
          bigId = null;
          reshape(before);
        }
        return false;
      }
      if (!e || !big) return false;
      atlas.put(big, img);
      stale = true;
      bigId = id;
      if (before && before !== e) reshape(before);
      reshape(e);
      return true;
    },
    /** Makes the small copies of the pictures; call before drawing. */
    flush() {
      if (stale) {
        atlas.flush();
        stale = false;
      }
    },
    setMatrix(id, m4) {
      const e = map.get(id);
      if (e) mesh.setMatrixAt(e.index, m4);
    },
    stats: () => ({
      ...api.count,
      atlas: `${atlas.width}x${atlas.height}`,
      atlasUsed: +atlas.used().toFixed(2),
      uploads: atlas.uploads,
    }),
    dispose() {
      if (mesh) {
        mesh.dispose();
        mesh.geometry.dispose();
      }
      if (!material) mat.dispose();
    },
  };
  return api;
}
/** Sizes of all pictures these books need, the tallest first: that leaves the fewest gaps. */
createBooks.wishes = (list) =>
  list.flatMap((spec) => PARTS.map((part) => ({ spec, part, ...sizeOf(spec, part) }))).sort((a, b) => b.h - a.h);
export const BIG = { w: 900, h: 1200 }; // the cover of the book in the reader's hand
