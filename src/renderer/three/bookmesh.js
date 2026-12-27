// bookmesh.js: a book built from numbers, at every moment between closed and open.
//
// Units are centimetres. x points right, y up, z towards the reader. The binding is at x = 0, the mat at y = 0.
// Both halves are described as if they lay on the right, x growing away from the binding. The left half is that
// shape mirrored and swung around the binding, so the closed book is the same model as the open one and opening
// it never jumps. A page is a list of slopes added up: it bends but is never stretched, so print stays right.
import * as THREE from './engine.js';
import { makeMaterial, CASTS } from './softlight.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// board: thickness of the cover, rim: how far it stands out over the pages, joint: width of the groove at the spine
const LOOKS = {
  book: { board: 0.26, rim: 0.30, corner: 0.05, joint: 0.62, strip: 0.16, base: 0.30, wide: 1, weave: 1, paper: '#fffdf8' },
  notebook: { board: 0.08, rim: 0.08, corner: 0.75, joint: 0.14, strip: 0.07, base: 0.14, wide: 0.3, weave: 0.25, paper: '#fdf6e4' },
};
LOOKS.spiral = { ...LOOKS.notebook, rings: 0.42 };   // a notebook held by wire rings of this radius
const N = 80;             // steps along a page
const LAYERS = 6;         // steps from the bottom to the top of a page stack
const LIFT = 0.004;       // cm that a resting page lies above its stack
const LEAF_LIFT = 0.012;  // cm that a loose leaf lies above the resting page

/** Page size in cm. Every book gets the paper area of a 6.5 x 9 inch textbook, whatever the PDF says. */
export function pageSize(w, h) {
  const r = clamp(w / h, 0.45, 2.4);
  return { width: 19.4 * Math.sqrt(r), height: 19.4 / Math.sqrt(r) };
}
// From 800 pages on a book grows more and more slowly: real paper for 3000 pages would be a block that no page can bend over.
const real = (leaves) => (leaves <= 400 ? leaves : 400 + 250 * (1 - Math.exp(-(leaves - 400) / 250)));
/** Thickness of all leaves together: real paper for thick books, a little extra so that a thin one still looks like a book. */
export const blockThickness = (leaves, base = LOOKS.book.base) => base + 0.0095 * real(leaves) + 0.35 * (1 - Math.exp(-leaves / 40));

/* ---------- the shape of a resting page ---------- */
const STEEP = 58 * Math.PI / 180;                       // slope of the page where it leaves the binding
const fade = (u) => Math.exp(-Math.pow(u, 1.2));        // and how it flattens
const RISE = (() => { let s = 0; for (let i = 0; i < 400; i++) s += Math.sin(STEEP * fade((i + 0.5) / 80)) / 80; return s; })();
const steps = (w) => Array.from({ length: N + 1 }, (_, i) => w * Math.pow(i / N, 1.7));

// Adds up slopes: from (x, y), along `t`, with slope th(t). mid: the slopes between the points
function follow(t, x, y, th) {
  const out = { t, x: [x], y: [y], th: [th(0)], mid: [0] };
  for (let i = 1; i < t.length; i++) {
    const a = th((t[i] + t[i - 1]) / 2), d = t[i] - t[i - 1];
    x += Math.cos(a) * d; y += Math.sin(a) * d;
    out.x.push(x); out.y.push(y); out.th.push(th(t[i])); out.mid.push(a);
  }
  return out;
}
// The same curve with its slopes made k times as steep, starting at (x, y)
function flatten(c, x, y, k) {
  const out = { t: c.t, x: [x], y: [y], th: c.th.map((a) => a * k), mid: c.mid };
  for (let i = 1; i < c.t.length; i++) {
    const a = c.mid[i] * k, d = c.t[i] - c.t[i - 1];
    x += Math.cos(a) * d; y += Math.sin(a) * d;
    out.x.push(x); out.y.push(y);
  }
  return out;
}

// An endpaper bends like a page, but must not dip through the board under it: a steep one of a thick book would.
function lieOn(page, low, g) {
  const sg = Math.sin(g), cg = Math.cos(g), GAP = 0.02;
  const above = (x, y) => (x - low.x[0]) * sg + (y - low.y[0]) * cg;
  for (let i = 1; i <= N; i++) {
    const d = page.t[i] - page.t[i - 1], x0 = page.x[i - 1], y0 = page.y[i - 1];
    let a = page.mid[i];
    if (x0 > low.x[0] && above(x0 + Math.cos(a) * d, y0 + Math.sin(a) * d) < GAP) a = Math.asin(clamp((GAP - above(x0, y0)) / d, -1, 0.9)) - g;
    page.mid[i] = a; page.x[i] = x0 + Math.cos(a) * d; page.y[i] = y0 + Math.sin(a) * d;
  }
  for (let i = 1; i <= N; i++) page.th[i] = i < N ? (page.mid[i] + page.mid[i + 1]) / 2 : page.mid[i];
}

/**
 * Cross-section of the open book with `left` of `leaves` leaves on the left. The thin side of a thick book leans
 * on the spine, so its board slopes down to the desk and the page stays readable. `away`: leaves in the air, on no side.
 */
export function section({ width: W, leaves, left, away = 0, look = LOOKS.book }) {
  const T = blockThickness(leaves, look.base), f = clamp(left / Math.max(1, leaves), 0, 1);
  const here = clamp(1 - away / Math.max(1, leaves), 0, 1);
  const side = (q) => {                                                              // q = share of the leaves on this side
    // h = height of the board at the spine: the thicker other side lifts it. Leaves in the air lift nothing
    const mine = T * q, h = Math.min(0.9 * Math.max(0, T * here - 2 * mine), W * 0.26);
    const g = Math.asin(h / (W + look.rim));                                         // and its slope down to the desk
    const a0 = (0.55 + 0.12 * T) * look.wide, a5 = (0.45 + 0.25 * T) * look.wide, a1 = 0.3 * look.wide;
    const xIn = a0 * 2 * (q - 0.5) * (q - 1) - a5 * 4 * q * (q - 1) + a1 * 2 * q * (q - 0.5);   // where the board starts
    const arch = mine > 0 ? 0.17 + 0.07 * mine : 0.03;                               // air under the top page
    return { mine, h, xIn, g, crest: h + look.board + mine + arch };
  };
  const L = side(f), R = side(clamp(here - f, 0, 1));
  // bottom of the binding: below the lower side, but never so deep that print slides into it, nor below the spine.
  // An endpaper lies flat on its board, so it must not dip under the board's inner edge.
  const least = Math.max(look.strip + 0.03, ...[L, R].filter((s) => !s.mine).map((s) => s.h + look.board + 0.015));
  const yG = Math.max(Math.min(L.crest, R.crest) - (0.40 + 0.09 * T), Math.max(L.crest, R.crest) - 1.05, least);
  const t = steps(W);
  for (const s of [L, R]) {
    const rise = s.crest - yG, a = Math.max(rise / RISE, 0.42), cg = Math.cos(s.g), sg = Math.sin(s.g);
    const steep = Math.asin(clamp(rise / (a * 1.13), -0.7, Math.sin(STEEP)));
    s.low = follow(t, s.xIn + look.board * sg, s.h + look.board * cg, () => -s.g);   // lowest leaf: flat on the board
    const hump = (u) => smooth(0.05, 0.5, u) * (1 - 0.6 * smooth(0.55, 1, u));
    const curve = (b) => follow(t, 0, yG, (q) => -s.g + (steep + s.g) * fade(q / a) - b * hump(q / W));
    // choose the bend so that the outer edge comes to lie on the stack
    const above = (c) => (c.x[N] - s.low.x[N]) * sg + (c.y[N] - s.low.y[N]) * cg;
    let lo = -0.5, hi = 0.9;
    for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (above(curve(m)) > s.mine + 0.012) lo = m; else hi = m; }
    s.page = curve((lo + hi) / 2);
    if (!s.mine) lieOn(s.page, s.low, s.g);
  }
  return { T, f, yG, L, R };
}

// Sky light in a valley: scan the profile for the horizon on both sides of every point
function skyLight(points) {
  const n = points.length, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = points[i]; let a = -1, b = 1;                   // sine of the open angle to the left and to the right
    for (let j = 0; j < n; j++) {
      const dx = points[j].x - p.x, dy = points[j].y - p.y, d = Math.hypot(dx, dy);
      if (d < 1e-6 || dx * p.nx + dy * p.ny <= 1e-4 * d) continue;   // the point itself, or behind the surface
      const s = (dx * p.ny - dy * p.nx) / d;                  // sine of the angle to the normal, + = towards x
      if (j > i) b = Math.min(b, s); else a = Math.max(a, s);
    }
    out[i] = Math.max(0, b - a) / 2;
  }
  return out;
}

/* ---------- geometry helpers ---------- */
/** Collects vertices. `m` maps the drawing plane (x, y) into the book: it swings and mirrors the left half. */
export class Builder {
  constructor() { this.p = []; this.n = []; this.uv = []; this.a = []; this.i = []; this.m = null; }
  v(x, y, z, nx, ny, nz, u, v, ao = 1) {
    const m = this.m;
    if (m) {
      this.p.push(m.x0 - m.c * x + m.s * y, m.y0 + m.s * x + m.c * y, z);
      this.n.push(m.s * ny - m.c * nx, m.s * nx + m.c * ny, nz);
    } else { this.p.push(x, y, z); this.n.push(nx, ny, nz); }
    this.uv.push(u, v); this.a.push(ao);
    return this.p.length / 3 - 1;
  }
  tri(a, b, c) { if (this.m) this.i.push(a, c, b); else this.i.push(a, b, c); }
  // a grid of rows x cols vertices that were added row by row, starting at `at`
  grid(at, rows, cols, flip) {
    for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
      const a = at + r * cols + c, b = a + 1, d = a + cols, e = d + 1;
      if (flip) { this.tri(a, b, d); this.tri(b, e, d); } else { this.tri(a, d, b); this.tri(b, d, e); }
    }
  }
  /** Writes into a geometry; keeps its buffers when the number of vertices is the same. */
  into(g = new THREE.BufferGeometry()) {
    const set = (name, list, k) => {
      const old = g.attributes[name];
      if (old && old.array.length === list.length) { old.array.set(list); old.needsUpdate = true; }
      else g.setAttribute(name, new THREE.Float32BufferAttribute(list, k));
    };
    const same = g.attributes.position && g.attributes.position.array.length === this.p.length;
    set('position', this.p, 3); set('normal', this.n, 3); set('uv', this.uv, 2); set('ao', this.a, 1);
    if (!same) g.setIndex(this.i);
    return g;
  }
}

// Value of a sampled curve at any distance t along it
function at(c, t) {
  const n = c.t.length - 1;
  let i = clamp(Math.floor(n * Math.pow(clamp(t / c.t[n], 0, 1), 1 / 1.7)), 0, n - 1);
  while (i < n - 1 && c.t[i + 1] < t) i++;
  while (i > 0 && c.t[i] > t) i--;
  const k = clamp((t - c.t[i]) / (c.t[i + 1] - c.t[i] || 1), 0, 1);
  return { x: lerp(c.x[i], c.x[i + 1], k), y: lerp(c.y[i], c.y[i + 1], k), th: lerp(c.th[i], c.th[i + 1], k), i, k };
}

// Distances along the page where the mesh gets a column: the curve's own steps, and the round corner
function columns(W, r) {
  const t = steps(W).filter((x) => x < W - r - 0.02);
  t.push(W - r);
  for (let i = 1; i <= 7; i++) t.push(W - r + r * Math.sin((i / 7) * Math.PI / 2));
  return t;
}
const halfHeight = (t, W, H, r) => { const d = t - (W - r); return d <= 0 ? H / 2 : H / 2 - r + Math.sqrt(Math.max(0, r * r - d * d)); };

// Outline of the page stack seen from above: foot, corner, fore-edge, corner, head
function outline(W, H, r) {
  const o = [], c = steps(W).filter((x, i) => x < W - r - 0.02 && i % 2 === 0);
  for (const t of c) o.push({ t, z: H / 2, nt: 0, nz: 1 });
  const round = (i, m) => {
    const a = (i / 7) * Math.PI / 2;
    o.push({ t: W - r + r * Math.sin(a), z: m * (H / 2 - r + r * Math.cos(a)), nt: Math.sin(a), nz: m * Math.cos(a) });
  };
  for (let i = 0; i <= 7; i++) round(i, 1);
  for (let i = 7; i >= 0; i--) round(i, -1);
  for (const t of c.reverse()) o.push({ t, z: -H / 2, nt: 0, nz: -1 });
  let s = 0;
  o.forEach((p, i) => { if (i) s += Math.hypot(p.t - o[i - 1].t, p.z - o[i - 1].z); p.s = s; });
  return o;
}

/**
 * A board with round edges. It lies in the plane of `place` (inner end x, y and slope down g), w long, h thick, d deep.
 * r: outer corners, r2: corners at the inner end.
 * uvOf(x) gives the picture's u on the outside (the bottom); the inside gets u + 2, which the shader reads as "no picture".
 */
export function addBoard(b, {
  w, h, d, r, r2 = Math.min(r, 0.12), bevel = 0.05, x: x0 = 0, y: y0 = 0, g = 0, uvOf = (x) => x / w, inside = 2,
}) {
  const ring = [], q = 6, cg = Math.cos(g), sg = Math.sin(g);
  const corner = (cx, cz, a0, r1) => {
    for (let i = 0; i <= q; i++) { const a = a0 + (i / q) * Math.PI / 2; ring.push([cx, cz, Math.cos(a), Math.sin(a), r1]); }
  };
  corner(w - r, d / 2 - r, 0, r); corner(r2, d / 2 - r2, Math.PI / 2, r2);
  corner(r2, -d / 2 + r2, Math.PI, r2); corner(w - r, -d / 2 + r, 1.5 * Math.PI, r);
  ring.push(ring[0]);
  const put = (x, y, z, nx, ny, nz, inner, ao) => b.v(
    x0 + x * cg + y * sg, y0 - x * sg + y * cg, z, nx * cg + ny * sg, -nx * sg + ny * cg, nz, uvOf(x) + inner, 0.5 - z / d, ao);
  const rows = [], e = Math.min(bevel, h * 0.49);                 // from the top, over the edge, to the bottom
  for (let i = 0; i <= 8; i++) {
    const a = (i / 8) * Math.PI, n = Math.sin(a), m = Math.cos(a);
    rows.push([-e + e * n, m > 0 ? h - e + e * m : e + e * m, n, m]);
    if (i === 4) rows.push([0, e, 1, 0]);
  }
  const at0 = b.p.length / 3;
  for (const [out, y, no, ny] of rows) for (const [cx, cz, ca, sa, r1] of ring) {
    put(cx + ca * (r1 + out), y, cz + sa * (r1 + out), ca * no, ny, sa * no, inside, y < h * 0.4 ? 0.72 : 1);
  }
  b.grid(at0, rows.length, ring.length, true);
  for (const [row, ny] of [[0, 1], [rows.length - 1, -1]]) {      // lids: their own vertices, because the picture ends here
    const [out, y] = rows[row], c = put(w / 2, y, 0, 0, ny, 0, ny > 0 ? inside : 0, 1), a = c + 1;
    for (const [cx, cz, ca, sa, r1] of ring) put(cx + ca * (r1 + out), y, cz + sa * (r1 + out), 0, ny, 0, ny > 0 ? inside : 0, 1);
    for (let i = a; i < a + ring.length - 1; i++) if (ny > 0) b.tri(c, i + 1, i); else b.tri(c, i, i + 1);
  }
}

// A strip that follows `line` ([x, y, u] points), `thick` cm thick, d deep. Outside is on its left-hand side
function addRibbon(b, line, d, thick, aoOf = () => 1) {
  const n = line.length;
  const nor = line.map((p, i) => {
    const a = line[Math.max(0, i - 1)], c = line[Math.min(n - 1, i + 1)], l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
    return [-(c[1] - a[1]) / l, (c[0] - a[0]) / l];
  });
  for (const [k, sign, inner] of [[0, 1, 0], [thick, -1, 2]]) {
    const at0 = b.p.length / 3;
    line.forEach((p, i) => {
      const [nx, ny] = nor[i], ao = aoOf(i / (n - 1)) * (k ? 0.5 : 1);
      for (const e of [-1, 1]) b.v(p[0] - nx * k, p[1] - ny * k, e * d / 2, sign * nx, sign * ny, 0, p[2] + inner, 0.5 - e / 2, ao);
    });
    b.grid(at0, n, 2, sign > 0);
  }
  for (const e of [-1, 1]) {                                      // the two cut ends
    const at0 = b.p.length / 3;
    line.forEach((p, i) => {
      for (const k of [0, thick]) b.v(p[0] - nor[i][0] * k, p[1] - nor[i][1] * k, e * d / 2, 0, 0, e, p[2] + 2, 0.5 - e / 2, 0.9);
    });
    b.grid(at0, n, 2, e > 0);
  }
}

/* ---------- materials ---------- */
const PAPER_GLSL = /* glsl */`
uniform sampler2D uFront, uBack, uDetail; uniform vec2 uHas, uSize; uniform vec3 uPaper; uniform vec4 uDots;
uniform float uBias, uTooth, uThin, uCorner;
#ifdef LEAF
varying float vAir;
#endif
vec3 ink(sampler2D t, vec2 uv) { return toLinear(texture(t, uv, uBias).rgb); }
void surface(inout Surf s) {
  vec2 cmAt = vUv * uSize;
  vec3 print = mix(vec3(1.), ink(uFront, vUv), uHas.x);
#ifdef LEAF
  vec2 q = abs(vUv - .5) * uSize - uSize * .5 + uCorner;               // round outer corners
  if (vUv.x > .5 && min(q.x, q.y) > 0. && length(q) > uCorner) discard;
  // two sides, and light comes through where there is air behind the leaf
  vec3 front = print, back = mix(vec3(1.), ink(uBack, vec2(1. - vUv.x, vUv.y)), uHas.y);
  print = gl_FrontFacing ? front : back;
  vec3 other = gl_FrontFacing ? back : front;
  s.through = uPaper * print * mix(vec3(1.), other, .75) * vec3(1., .93, .80) * uThin * vAir;
#endif
  if (uDots.a > 0.) {                                                  // endpaper: small dots in the colour of the cover
    vec2 g = cmAt / 1.15; g.x += .5 * mod(floor(g.y), 2.);
    float away = length(fract(g) - .5), soft = fwidth(cmAt.y) / 1.15;
    print = mix(print, uDots.rgb, uDots.a * (1. - smoothstep(.11 - soft, .11 + soft, away)));
  }
  s.through += uPaper * print * vec3(1., .95, .87) * (1. - s.n.y) * 1.1;   // a steep page is lit by the page across from it
  vec4 d = texture(uDetail, cmAt * .21), e = texture(uDetail, cmAt * 1.7 + .37);
  float tooth = (e.r - .5) * .6 + (d.g - .5) * .7;
  s.albedo = uPaper * print * (1. + tooth * uTooth);
  s.n = normalize(s.n + vec3(d.r - .5, 0., d.b - .5) * uTooth * .5);
}`;

const STACK_GLSL = /* glsl */`
uniform sampler2D uDetail; uniform vec3 uPaper;
void surface(inout Surf s) {
  float px = max(fwidth(vUv.y), 1e-4);                                  // leaves per pixel
  float a = texture(uDetail, vec2(vUv.x * .013, vUv.y / 256.)).b, b = texture(uDetail, vec2(vUv.x * .05 + .3, vUv.y / 61.)).r;
  float gap = smoothstep(.5 - max(.24, px * .8), .5, abs(fract(vUv.y) - .5));  // the dark line between two leaves
  gap *= clamp(1.5 - px * 1.5, 0., 1.);
  float tone = 1. - gap * .30 - (a - .5) * .20 * clamp(2. - px * .25, .25, 1.) - (b - .5) * .10;
  s.albedo = uPaper * tone;
  // cut paper scatters light inside: its shady side is never as dark as a solid block's
  s.through = s.albedo * vec3(1.6, 1.48, 1.3) * (.4 + .6 * s.ao);
  s.n = normalize(s.n + vec3(0., 1.2 + (a - .5) * .25, 0.));
}`;

const COVER_GLSL = /* glsl */`
uniform sampler2D uArt, uDetail, uWeave; uniform float uHasArt, uWeaveAmount; uniform vec3 uCloth; uniform vec2 uSize;
void surface(inout Surf s) {
  float inside = step(1.5, vUv.x); vec2 at = vec2(vUv.x - 2. * inside, vUv.y), cmAt = at * uSize;
  vec4 w = texture(uWeave, cmAt * 1.25), d = texture(uDetail, cmAt * .06);
  float art = uHasArt * (1. - inside);
  float cloth = uWeaveAmount * (1. - art * .75);
  s.albedo = mix(uCloth, toLinear(texture(uArt, at).rgb), art) * (1. + (w.b - .5) * .5 * cloth + (d.r - .5) * .16);
  s.n = normalize(s.n + vec3(w.r - .5, 0., w.g - .5) * .5 * cloth);
  s.rough = .62; s.spec = .028;
}`;

const METAL_GLSL = /* glsl */`
void surface(inout Surf s) {
  s.albedo = vec3(.46, .47, .48); s.rough = .34; s.spec = .42;
  s.through = vec3(.35) * max(s.n.y, 0.);                               // the bright pages around it, mirrored
}`;

/* ---------- a loose leaf ---------- */
/** One two-sided leaf in the air. Its shape comes from outside, vertex by vertex, in page widths. */
export class Leaf extends THREE.Mesh {
  constructor(book, { nx, ny }) {
    const g = new THREE.BufferGeometry(), n = nx * ny, idx = [];
    for (const [name, k] of [['position', 3], ['normal', 3], ['uv', 2], ['ao', 1], ['air', 1]]) {
      const a = new THREE.BufferAttribute(new Float32Array(n * k), k);
      if (name !== 'uv') a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
    }
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const q = j * nx + i;
      idx.push(q, q + nx, q + 1, q + 1, q + nx, q + nx + 1);
    }
    g.setIndex(idx);
    for (let i = 0; i < n; i++) g.attributes.uv.setXY(i, (i % nx) / (nx - 1), 1 - Math.floor(i / nx) / (ny - 1));
    const has = new THREE.Vector2();
    super(g, makeMaterial(book.light, {
      name: 'leaf', surface: PAPER_GLSL, side: THREE.DoubleSide,
      vertexHead: 'attribute float air; varying float vAir;', vertexBody: 'vAir = air;',
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -400,
      uniforms: {
        ...book.shared, uFront: { value: null }, uBack: { value: null }, uHas: { value: has },
        uThin: { value: 0.30 }, uLet: { value: 0.30 },
      },
    }));
    this.material.defines.LEAF = 1;
    this.name = 'leaf'; this.book = book; this.nx = nx; this.ny = ny;
    this.frustumCulled = false; this.visible = false; this.layers.enable(CASTS);
  }

  /** Places the leaf: nx * ny points and normals, evenly spaced, row by row from the top, binding first, in page widths. */
  update(positions, normals) {
    const { book, nx, ny } = this, { position, normal, ao, air } = this.geometry.attributes;
    const W = book.size.width, P = position.array, A = ao.array, B = air.array, last = (ny - 1) * nx * 3;
    const z0 = (positions[2] + positions[last + 2]) / 2;     // the binding stays in the middle, wherever z starts to count
    for (let i = 0, k = 0; i < nx * ny; i++, k += 3) {
      P[k] = positions[k] * W; P[k + 1] = positions[k + 1] * W; P[k + 2] = (positions[k + 2] - z0) * W;
      // near its resting place the leaf is lit exactly like the page that will take over from it
      const r = book.under(P[k]), up = smooth(0.1, 3, P[k + 1] - r.y);
      A[i] = lerp(r.sky, 1, up * 0.8); B[i] = up;
    }
    normal.array.set(normals);
    for (const a of [position, normal, ao, air]) a.needsUpdate = true;
    this.visible = true;
    book.changed();
  }
  /** Textures or null. front: what faces up while the leaf lies on the right. */
  show(front, back) {
    const u = this.material.uniforms;
    if (front !== undefined) { u.uFront.value = front; u.uHas.value.x = front ? 1 : 0; }
    if (back !== undefined) { u.uBack.value = back; u.uHas.value.y = back ? 1 : 0; }
  }
  dispose() { this.removeFromParent(); this.geometry.dispose(); this.material.dispose(); }
}

/* ---------- the book ---------- */
export class BookMesh extends THREE.Group {
  /**
   * width, height in cm; leaves: sheets of paper; look: 'book' | 'notebook' | 'spiral';
   * cover: { front, back, spine } textures or null, cloth: colour; textures: { detail, weave }; changed(): something moved
   */
  constructor(light, { width, height, leaves, look = 'book', cover = {}, textures, changed = () => {} }) {
    super();
    const k = LOOKS[look] || LOOKS.book;
    this.light = light; this.size = { width, height }; this.leaves = Math.max(1, leaves); this.look = k; this.changed = changed;
    this.cover = { w: width + k.rim, d: height + 2 * k.rim };
    this.thick = blockThickness(this.leaves, k.base); this.corner = k.corner;
    this.high = 2 * k.board + this.thick;                                   // height of the closed book
    this.bulge = k === LOOKS.book ? Math.min(0.55, 0.10 + this.thick * 0.16) : 0.05;
    this.hollow = k === LOOKS.book ? Math.min(0.4, this.bulge * 0.7) : 0;
    this.opening = 1; this.left = 0;
    const cloth = new THREE.Color(cover.cloth || '#7a4a2c'), paper = new THREE.Color(k.paper);
    this.paper = { page: paper, end: cloth.clone().lerp(new THREE.Color('#fff8ea'), 0.72) };
    this.shared = {
      uDetail: { value: textures.detail }, uSize: { value: new THREE.Vector2(width, height) }, uPaper: { value: paper },
      uBias: { value: -0.5 }, uTooth: { value: 0.05 }, uCorner: { value: k.corner }, uDots: { value: new THREE.Vector4(0, 0, 0, 0) },
    };
    this.dots = new THREE.Vector4(...cloth.clone().lerp(new THREE.Color('#fff8ea'), 0.35).toArray(), 0.55);
    this.noDots = this.shared.uDots.value;
    const page = (name) => makeMaterial(light, {
      name, surface: PAPER_GLSL,
      uniforms: {
        ...this.shared, uPaper: { value: paper }, uDots: { value: this.noDots }, uFront: { value: null },
        uHas: { value: new THREE.Vector2() }, uLet: { value: 0.30 },
      },
    });
    const art = (name, tex, w) => makeMaterial(light, {
      name, surface: COVER_GLSL, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 4,
      uniforms: {
        uDetail: this.shared.uDetail, uWeave: { value: textures.weave }, uArt: { value: tex || null }, uHasArt: { value: tex ? 1 : 0 },
        uWeaveAmount: { value: k.weave }, uCloth: { value: cloth }, uSize: { value: new THREE.Vector2(w, this.cover.d) },
      },
    });
    const stack = makeMaterial(light, {
      name: 'page edges', surface: STACK_GLSL, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      uniforms: {
        uDetail: this.shared.uDetail, uPaper: { value: paper.clone().multiply(new THREE.Color('#ebe5d8')) }, uLet: { value: 0.75 },
      },
    });
    const mesh = (name, mat) => {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      m.name = name; m.frustumCulled = false; m.layers.enable(CASTS); this.add(m);
      return m;
    };
    this.parts = {
      left: mesh('left page', page('left page')), right: mesh('right page', page('right page')),
      stackL: mesh('left stack', stack), stackR: mesh('right stack', stack),
      front: mesh('front cover', art('front cover', cover.front, this.cover.w)),
      back: mesh('back cover', art('back cover', cover.back, this.cover.w)),
      spine: mesh('spine', art('spine', cover.spine, this.high * 1.2)),
    };
    if (k.rings) {
      this.parts.rings = mesh('rings', makeMaterial(light, { name: 'wire', surface: METAL_GLSL }));
      this.#rings(this.parts.rings.geometry, k.rings);
    }
  }

  get closed() { return this.opening === 0; }

  // Pairs of wire rings around the binding. Every leaf has its holes on that circle, so they fit at every angle.
  #rings(g, radius) {
    const b = new Builder(), H = this.size.height, pairs = Math.floor((H - 1.6) / 0.85), A = 28, B = 6, thick = 0.042;
    for (let k = 0; k <= pairs; k++) for (const twin of [-0.1, 0.1]) {
      const z = (k - pairs / 2) * 0.85 + twin, at0 = b.p.length / 3;
      for (let i = 0; i <= A; i++) for (let j = 0; j <= B; j++) {
        const a = (i / A) * 2 * Math.PI, c = (j / B) * 2 * Math.PI, x = Math.cos(a), y = Math.sin(a), out = Math.cos(c), n = Math.sin(c);
        b.v(x * (radius + out * thick), y * (radius + out * thick), z + n * thick, x * out, y * out, n, 0, 0, 1);
      }
      b.grid(at0, A + 1, B + 1, false);
    }
    b.into(g);
  }

  /** Lay the book open with this many leaves on the left (a fraction is fine), or part of the way open: 0 = closed .. 1. */
  pose(left, opening = 1, away = 0) {
    const { width: W, height: H } = this.size, k = this.look, P = this.parts, spec = { width: W, leaves: this.leaves, look: k };
    if (left !== this.left || away !== this.away || !this.open) this.open = section({ ...spec, left, away });
    this.left = left; this.away = away; this.opening = opening;
    const s = this.open, fold = Math.PI * (1 - opening), shut = 1 - opening;
    const shift = (q) => -this.hollow * (1 - (2 * q - 1) ** 2) * shut;      // the closed block is hollow at its fore-edge
    const half = (o) => {
      const g = Math.asin(opening * Math.sin(o.g)), cg = Math.cos(g), sg = Math.sin(g), x = opening * o.xIn, y = opening * o.h;
      return {
        o, g, x, y,
        low: follow(o.low.t, x + k.board * sg, y + k.board * cg, () => -g),
        page: flatten(o.page, shift(s.f), lerp(k.board + o.mine, s.yG, opening), opening),
      };
    };
    const L = half(s.L), R = half(s.R), c = Math.cos(fold), n = Math.sin(fold), lx = L.page.x[0], ly = L.page.y[0];
    // the left half, mirrored and swung around the line where the pages meet
    const swing = { c, s: n, x0: R.page.x[0] + lx * c - ly * n, y0: R.page.y[0] - lx * n - ly * c };
    // a thick left half would dip a little into the mat on its way
    const under = (d) => swing.y0 + n * (L.x + d * Math.cos(L.g)) + c * (L.y - d * Math.sin(L.g));
    swing.y0 -= Math.min(0, under(k.joint), under(this.cover.w));
    if (P.rings) P.rings.position.set(R.page.x[0], R.page.y[0], 0);
    this.now = { L, R, swing };
    this.#light(L, R, swing);
    for (const [side, h, m, share] of [['left', L, swing, s.f], ['right', R, null, 1 - s.f]]) {
      const stack = P[side === 'left' ? 'stackL' : 'stackR'], b = new Builder();
      b.m = m;
      this.#page(b, h.page, side);
      b.into(P[side].geometry);
      stack.visible = h.o.mine > 0.001;
      if (stack.visible) { const e = new Builder(); e.m = m; this.#stack(e, h, share, shift); e.into(stack.geometry); }
      this.#tint(side);
    }
    this.#covers(L, R, swing, H + 2 * k.rim);
    this.changed();
    return this;
  }

  // sky light over the whole spread, once along the left page and once along the right
  #light(L, R, m) {
    const pts = [];
    for (let i = N; i > 0; i--) {
      const x = L.page.x[i], y = L.page.y[i], a = L.page.th[i], nx = -Math.sin(a), ny = Math.cos(a);
      pts.push({ x: m.x0 - m.c * x + m.s * y, y: m.y0 + m.s * x + m.c * y, nx: m.s * ny - m.c * nx, ny: m.s * nx + m.c * ny });
    }
    for (let i = 0; i <= N; i++) pts.push({ x: R.page.x[i], y: R.page.y[i], nx: -Math.sin(R.page.th[i]), ny: Math.cos(R.page.th[i]) });
    const sky = skyLight(pts);
    this.sky = { left: Float32Array.from({ length: N + 1 }, (_, i) => sky[Math.min(N - 1, N - i)]), right: sky.slice(N) };
  }

  #page(b, c, side) {
    const { width: W, height: H } = this.size, r = this.corner, sky = this.sky[side], cols = columns(W, r);
    for (const t of cols) {
      const p = at(c, t), z = halfHeight(t, W, H, r), nx = -Math.sin(p.th), ny = Math.cos(p.th), ao = lerp(sky[p.i], sky[p.i + 1], p.k);
      const u = side === 'right' ? t / W : 1 - t / W;
      for (const k of [-1, 1]) b.v(p.x + nx * LIFT, p.y + ny * LIFT, k * z, nx, ny, 0, u, 0.5 - (k * z) / H, ao);
    }
    b.grid(0, cols.length, 2, true);
  }

  // The visible edges of the leaves under it. uv: cm around the stack, number of the line
  #stack(b, h, share, shift) {
    const { width: W, height: H } = this.size, lo1 = at(h.low, W), hi1 = at(h.page, W), o = outline(W, H, this.corner);
    const ex = hi1.x - lo1.x, ey = hi1.y - lo1.y, el = Math.hypot(ex, ey) || 1, fx = ey / el, fy = -ex / el;
    const { low, page } = h.o, wide = Math.hypot(page.x[N] - low.x[N], page.y[N] - low.y[N]);   // of the edges when the book lies open
    const lines = Math.max(4, wide / 0.055), shut = 1 - this.opening;        // the same density of lines on both sides
    for (const p of o) {
      const lo = at(h.low, p.t), hi = at(h.page, p.t);
      for (let i = 0; i <= LAYERS; i++) {
        // the top layer stays a hair under the page, which has more corners than this outline
        const q = i / LAYERS, x = lerp(lo.x, hi.x, q) + shift(share * q) - q * shift(share);
        const y = lerp(lo.y, hi.y, q) - (i === LAYERS ? 0.014 : 0);
        const dark = lerp(lerp(0.45, 1, Math.pow(q, 0.7)), 0.55 + 0.45 * smooth(0, 0.3, share * q), shut);
        b.v(x, y, p.z, p.nt * fx, p.nt * fy, p.nz, p.s, q * lines, dark);
      }
    }
    b.grid(0, o.length, LAYERS + 1, false);
  }

  #covers(L, R, swing, d) {
    const k = this.look, cw = this.cover.w, J = k.joint, w = cw - J, P = this.parts, opening = this.opening;
    // inner end of each board and the direction from there to the spine
    const inner = (h) => ({ x: h.x + J * Math.cos(h.g), y: h.y - J * Math.sin(h.g), g: h.g, dx: -Math.cos(h.g), dy: Math.sin(h.g) });
    const l = inner(L), r = inner(R), m = swing;
    const pl = {
      x: m.x0 - m.c * l.x + m.s * l.y, y: m.y0 + m.s * l.x + m.c * l.y, dx: m.s * l.dy - m.c * l.dx, dy: m.s * l.dx + m.c * l.dy,
    };
    // the cloth from board to board: round and with two grooves when closed, a flat strip when open
    const deep = (J + this.bulge) * (1 - smooth(0, 1, opening)), dip = k === LOOKS.book ? 0.12 * (1 - opening) ** 2 : 0;
    const joint = 0.16, M = 36, line = [], groove = (t) => (t < joint ? Math.sin(Math.PI * t / joint) ** 1.5 : 0);
    for (let i = 0; i <= M; i++) {
      const t = i / M, a = deep * (1 - Math.abs(1 - 2 * t) ** 3.2), q = smooth(0.12, 0.88, t), g1 = groove(t), g2 = groove(1 - t);
      // the grooves go into the book, square to each cover
      line.push([
        lerp(r.x + r.dx * a, pl.x + pl.dx * a, q) + dip * (g1 * r.dy - g2 * pl.dy),
        Math.max(0.004, lerp(r.y + r.dy * a, pl.y + pl.dy * a, q) + dip * (g2 * pl.dx - g1 * r.dx)),
        t,
      ]);
    }
    // both ends reach a little into the boards, so that no light shows through the seams
    line[0] = [r.x - 0.05 * r.dx + 0.012 * r.dy, r.y - 0.05 * r.dy - 0.012 * r.dx, 0];
    line[M] = [pl.x - 0.05 * pl.dx - 0.012 * pl.dy, pl.y - 0.05 * pl.dy + 0.012 * pl.dx, 1];
    const cut = Math.round(joint * M), part = (a, b, u) => line.slice(a, b + 1).map((p, i) => [p[0], p[1], u(i / (b - a))]);
    const front = new Builder(), back = new Builder(), spine = new Builder(), edge = J / cw;
    const board = { w, h: k.board, d, r: 0.10 + this.corner * 0.95 };
    const shade = () => lerp(1, 0.4, opening);
    addRibbon(front, part(M - cut, M, (q) => q * edge), d - 0.02, k.strip, shade);
    front.m = swing;
    addBoard(front, { ...board, ...l, uvOf: (x) => edge + (x / w) * (1 - edge) });
    addRibbon(back, part(0, cut, (q) => 1 - (1 - q) * edge), d - 0.02, k.strip, shade);
    addBoard(back, { ...board, ...r, uvOf: (x) => 1 - edge - (x / w) * (1 - edge) });
    addRibbon(spine, part(cut, M - cut, (q) => q), d - 0.02, k.strip, shade);
    front.into(P.front.geometry); back.into(P.back.geometry); spine.into(P.spine.geometry);
  }

  /** Texture of the page on one side. Null: blank paper, or the coloured endpaper where no leaf lies. */
  setPage(side, texture) {
    const u = this.parts[side].material.uniforms;
    u.uFront.value = texture; u.uHas.value.x = texture ? 1 : 0;
    this.#tint(side);
  }
  #tint(side) {
    const u = this.parts[side].material.uniforms, bare = this.open && this.open[side === 'left' ? 'L' : 'R'].mine < 0.001;
    const end = bare && !u.uFront.value;
    u.uPaper.value = end ? this.paper.end : this.paper.page;
    u.uDots.value = end ? this.dots : this.noDots;
  }

  /** Height and sky light of the resting page at a place x across the open book. */
  under(x) {
    const side = x < 0 ? 'left' : 'right', c = this.now[x < 0 ? 'L' : 'R'].page, sky = this.sky[side], a = Math.abs(x);
    let lo = 0, hi = N;
    if (a >= c.x[N]) return { y: c.y[N], sky: 1 };
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c.x[m] <= a) lo = m; else hi = m; }
    const k = clamp((a - c.x[lo]) / (c.x[hi] - c.x[lo] || 1), 0, 1);
    return { y: lerp(c.y[lo], c.y[hi], k), sky: lerp(sky[lo], sky[hi], k) };
  }

  /** The curves of the resting pages for the page-turn module: at(s, out) -> [x, y, slope], in page widths. */
  rest() {
    const W = this.size.width;
    const curve = (c) => ({
      at: (s, out = [0, 0, 0]) => {
        const p = at(c, clamp(s, 0, 1) * W);
        out[0] = (p.x - Math.sin(p.th) * LEAF_LIFT) / W; out[1] = (p.y + Math.cos(p.th) * LEAF_LIFT) / W; out[2] = p.th;
        return out;
      },
    });
    return { right: curve(this.open.R.page), left: curve(this.open.L.page) };
  }

  /** World position of a point on a resting page; x, y = 0..1 from its top left corner. */
  pagePoint(side, x, y, out = new THREE.Vector3()) {
    const W = this.size.width, c = at((side === 'left' ? this.open.L : this.open.R).page, (side === 'left' ? 1 - x : x) * W);
    return out.set((side === 'left' ? -1 : 1) * c.x, c.y, (y - 0.5) * this.size.height);
  }

  /** What a ray meets: { on: 'page' | 'edge' | 'cover', side, x, y, far } or null. Exact on the bent page. */
  hit(ray) {
    const { width: W, height: H } = this.size, { origin: o, direction: d } = ray, k = this.look;
    let best = null;
    const box = (x0, x1, y1, on, side) => {
      const b = new THREE.Box3(new THREE.Vector3(x0, 0, -this.cover.d / 2), new THREE.Vector3(x1, y1, this.cover.d / 2));
      const p = ray.intersectBox(b, new THREE.Vector3());
      const far = p ? p.distanceTo(o) : Infinity;
      if (p && (!best || far < best.far)) best = { on, side, x: null, y: null, far };
    };
    if (this.opening < 1) { box(-this.bulge, this.cover.w, this.high, 'cover', 'front'); return best; }
    for (const side of ['left', 'right']) {
      const m = side === 'left' ? -1 : 1, c = this.now[side === 'left' ? 'L' : 'R'].page;
      for (let i = 0; i < N; i++) {                               // the ray against every straight piece of the page's profile
        const ax = m * c.x[i], ay = c.y[i], ex = m * c.x[i + 1] - ax, ey = c.y[i + 1] - ay, det = d.y * ex - d.x * ey;
        if (Math.abs(det) < 1e-9) continue;
        const far = ((ay - o.y) * ex - (ax - o.x) * ey) / det;
        const q = Math.abs(ex) > Math.abs(ey) ? (o.x + far * d.x - ax) / ex : (o.y + far * d.y - ay) / ey;
        if (far <= 0 || q < 0 || q > 1 || (best && far >= best.far)) continue;
        const t = lerp(c.t[i], c.t[i + 1], q), z = o.z + far * d.z;
        if (Math.abs(z) <= halfHeight(t, W, H, this.corner)) best = { on: 'page', side, x: m > 0 ? t / W : 1 - t / W, y: z / H + 0.5, far };
      }
    }
    if (best) return best;
    for (const [side, h, m] of [['left', this.now.L, -1], ['right', this.now.R, 1]]) {
      const out = m * (h.x + this.cover.w * Math.cos(h.g));
      box(Math.min(0, out), Math.max(0, out), h.y + k.board + h.o.mine * 0.6, 'edge', side);
    }
    return best;
  }

  /** Points that the camera has to keep in view: 'two' | 'one' | 'closed'. They do not depend on the place in the book. */
  corners(what, side = 'right') {
    const { leaves, look, size: { width } } = this, out = [], z = this.cover.d / 2;
    const add = (x, y) => { for (const k of [-1, 1]) out.push(new THREE.Vector3(x, y, k * z)); };
    if (what === 'closed') { for (const x of [-this.bulge, this.cover.w]) { add(x, 0); add(x, this.high); } return out; }
    this.reach ||= [0, leaves / 2, leaves].map((left) => section({ width, leaves, look, left }));
    const x = Math.max(...this.reach.map((s) => s.R.xIn)) + this.cover.w, top = Math.max(...this.reach.map((s) => s.R.crest));
    for (const m of what === 'two' ? [-1, 1] : [side === 'left' ? -1 : 1]) {
      add(m * x, look.board); add(m * x * 0.4, top); add(what === 'two' ? 0 : -m * 0.4, top);
    }
    return out;
  }

  /** The place the book takes on the desk, seen from above. */
  footprint(closed = this.closed) {
    const z = this.cover.d / 2;
    if (closed) return { x0: -this.bulge, x1: this.cover.w, z0: -z, z1: z };
    const x = Math.max(...this.corners('two').map((p) => p.x));
    return { x0: -x, x1: x, z0: -z, z1: z };
  }

  /** Boxes that stand for the book when the desk works out how much sky it sees. */
  feet() {
    const { L, R } = this.now, d = this.cover.d, o = this.opening, cw = this.cover.w;
    const right = R.x + cw * Math.cos(R.g), left = L.x + cw * Math.cos(L.g), high = (h) => this.look.board + h.y + h.o.mine * 0.8;
    return [
      { x: right / 2, z: 0, w: right, d, h: lerp(this.high, high(R), smooth(0, 0.6, o)), r: 0.15 },
      { x: -left / 2, z: 0, w: left, d, h: high(L) * smooth(0.75, 1, o), r: 0.15 },
    ];
  }

  dispose() {
    for (const m of Object.values(this.parts)) { m.geometry.dispose(); m.material.dispose(); }
    this.removeFromParent();
  }
}
