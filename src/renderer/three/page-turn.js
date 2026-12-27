// Turning pages of the 3D book, worked out as thin sheets of paper with weight, stiffness and air. No three.js here.
//
//   const turner = new Turner({ gsm: 80, aspect: 1.41, rest: { right, left } });
//   const leaf = turner.turn(1);                               // 1 = next (right to left), -1 = back
//   const held = turner.grab(1, 0.95, 0.9);                    // take the page at s, t
//   held.move(x, y, z); held.release();                        // 1 = it falls to the other side, -1 = it falls back
//   every frame: turner.step(dt); then for each of turner.leaves: writeMesh(leaf, positions, normals);
//   leaf.landed: it lies exactly on the rest curve of leaf.side; show that page there and call turner.remove(leaf).
//
// Take a landed leaf away in the same frame: it lies in exactly the same place as the page under it.
//
// Lengths are page widths. x: from the binding to the right, y: up, z: towards the bottom edge, 0 in the middle of
// the page. s: 0 binding .. 1 outer edge, t: 0 top .. 1 bottom. Rest curves: at(s) -> [x, y, angle], the shape of a
// page lying there, x counted away from the binding on both sides.
//
// turner.leaves is in book order: the first lies lowest on the left, the last lies lowest on the right. Pages cannot
// overtake each other, so turn(-1) while a leaf is on its way to the left sends that leaf back: turn and grab then
// return a leaf that is already in the list. leaf: { id, dir, side: 'left' | 'right' (where it will land),
// progress: 0 .. 1 in the direction of dir, landed }.
//
// writeMesh: MESH.nx columns, evenly spaced in s, times MESH.ny rows, evenly spaced in t. Normals point out of the
// front, the face you see while the leaf lies on the right.

const { PI, sin, cos, exp, log, sqrt, abs, min, max, atan2, hypot } = Math;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a, b, u) => a + (b - a) * u;
const smooth = (from, to, v) => { const u = clamp((v - from) / (to - from), 0, 1); return u * u * (3 - 2 * u); };

const RATE = 480, DT = 1 / RATE;                  // steps per second
const NX = 24, NY = 8;                            // cells across and along
const N1 = NX + 1, NN = N1 * (NY + 1);
const CELLS = 512;                                // of the tables with the height of the pages
const GAP = 0.002;                                // kept between two leaves in the air
const OPEN = cos(0.3) ** 2;                       // the sharpest bend at one point is 0.6 rad
const PILE = 0.0003;                              // between leaves that lie on each other
const STAGGER = 0.032;                            // seconds between the starts of two turns asked for at once

// Places of the columns, finer near the binding, and the share of the paper each one carries.
const S = new Float64Array(N1), H = new Float64Array(NX), M = new Float64Array(N1);
for (let i = 0; i <= NX; i++) S[i] = (i / NX) * (0.6 + 0.4 * (i / NX));
for (let i = 0; i < NX; i++) H[i] = S[i + 1] - S[i];
for (let i = 0; i <= NX; i++) M[i] = ((i ? H[i - 1] : 0) + (i < NX ? H[i] : 0)) / 2;
const H1 = H.map((v) => 1 / v), M1 = M.map((v) => 1 / v);
const ROW = new Float64Array(NY + 1).fill(1);
ROW[0] = ROW[NY] = 0.5;

// ------------------------------------------------------------------------------------------------ paper

/** A kind of paper: weight, stiffness, air, and its bending equations, solved once for all steps. */
class Paper {
  constructor(gsm, aspect) {
    const width = 0.17;                           // of a real page, in metres
    const weight = gsm / 1000, moved = weight + 0.08;         // kg per m2; a moving sheet carries 0.08 of air along
    this.gsm = gsm;
    this.aspect = aspect;
    this.high = aspect / NY;
    this.card = smooth(150, 700, gsm);            // 0 = paper, 1 = a board on a hinge
    this.least = mix(0.86, 0.999, clamp(log(gsm / 60) / log(12), 0, 1));     // nearest the held point comes to the binding
    this.bend = 7e-4 * (gsm / 80) ** 2.4 / moved / width ** 4;       // twice real paper: a page on a screen looks large
    this.fall = 0.8 * 9.81 * weight / moved / width;
    this.air = 1.2 * width / moved;
    this.cushion = 0.0256 / moved;                // the air that has to get out from under a landing page
    this.rows();
    this.columns();
  }

  // Bending across the page. The binding holds column 0; `hinge` is how firmly it holds the direction of the paper.
  rows() {
    const a = new Float64Array(N1), b = new Float64Array(N1), c = new Float64Array(N1), k = this.bend * DT * DT;
    this.before = new Float64Array(N1); this.after = new Float64Array(N1); this.force = new Float64Array(N1);
    a.set(M);
    for (let i = 1; i < NX; i++) {
      const both = H[i - 1] + H[i], p = 2 / (H[i - 1] * both), n = 2 / (H[i] * both), w = k * both / 2;
      this.before[i] = p; this.after[i] = n; this.force[i] = w;
      a[i - 1] += w * p * p; a[i] += w * (p + n) * (p + n); a[i + 1] += w * n * n;
      b[i - 1] -= w * p * (p + n); b[i] -= w * n * (p + n); c[i - 1] += w * p * n;
    }
    const hinge = 0.6 * (1 - this.card) * 2 * k / H[0] ** 3;
    a[1] += hinge;
    this.hinge = hinge * H[0];
    this.root1 = hinge - b[0];
    this.root2 = -c[0];
    this.across = factor(a, b, c, 1, NX);
  }

  columns() {
    const n = NY + 1, a = Float64Array.from(ROW), b = new Float64Array(n), c = new Float64Array(n);
    const w = this.bend * DT * DT / this.high ** 4;
    for (let j = 1; j < NY; j++) {
      a[j - 1] += w; a[j] += 4 * w; a[j + 1] += w;
      b[j - 1] -= 2 * w; b[j] -= 2 * w; c[j - 1] += w;
    }
    this.along = factor(a, b, c, 0, NY);
  }

  /** Where the paper goes when its parts are pushed by `v` (mass times way), in place. */
  solve(v) {
    const { d, l1, l2, u1, u2 } = this.across;
    for (let o = 0; o < NN; o += N1) {
      let p = 0, q = 0;
      for (let i = o + 1, n = 1; n <= NX; i++, n++) { const w = v[i] - l1[n] * p - l2[n] * q; q = p; p = w; v[i] = w; }
      p = q = 0;
      for (let i = o + NX, n = NX; n >= 1; i--, n--) { const w = v[i] * d[n] - u1[n] * p - u2[n] * q; q = p; p = w; v[i] = w; }
    }
    const e = this.along;
    for (let j = 0; j <= NY; j++) {
      const o = j * N1, o1 = j > 0 ? o - N1 : o, o2 = j > 1 ? o - 2 * N1 : o, m = ROW[j], g = e.l1[j], h = e.l2[j];
      for (let i = 1; i <= NX; i++) v[o + i] = v[o + i] * m - g * v[o1 + i] - h * v[o2 + i];
    }
    for (let j = NY; j >= 0; j--) {
      const o = j * N1, o1 = j < NY ? o + N1 : o, o2 = j < NY - 1 ? o + 2 * N1 : o, m = e.d[j], g = e.u1[j], h = e.u2[j];
      for (let i = 1; i <= NX; i++) v[o + i] = v[o + i] * m - g * v[o1 + i] - h * v[o2 + i];
    }
  }
}

// Factors of a symmetric matrix with five diagonals: a on the diagonal, b next to it, c after that.
function factor(a, b, c, from, to) {
  const n = a.length, D = new Float64Array(n), d = new Float64Array(n);
  const l1 = new Float64Array(n), l2 = new Float64Array(n), u1 = new Float64Array(n), u2 = new Float64Array(n);
  for (let i = from; i <= to; i++) {
    let v = a[i], w = b[i];
    if (i > from) { v -= D[i - 1] * u1[i - 1] ** 2; w -= D[i - 1] * u1[i - 1] * u2[i - 1]; }
    if (i > from + 1) v -= D[i - 2] * u2[i - 2] ** 2;
    D[i] = v; d[i] = 1 / v;
    if (i < to) l1[i + 1] = u1[i] = w / v;
    if (i < to - 1) l2[i + 2] = u2[i] = c[i] / v;
  }
  return { d, l1, l2, u1, u2 };
}

// ------------------------------------------------------------------------------------------------ pages at rest

/** Both rest curves, sampled. Here x is negative on the left. */
class Rest {
  constructor(right, left) {
    this.right = side(right, 1);
    this.left = side(left, -1);
    this.top = max(this.right.top, this.left.top);
  }

  /** Height of the open pages at x. */
  height(x) {
    const h = x < 0 ? this.left.heights : this.right.heights;
    const u = min(abs(x) * CELLS, CELLS), i = u | 0;
    return h[i] + (h[i + 1] - h[i]) * (u - i);
  }
}

function side(curve, sign) {
  const n = 512, xs = new Float64Array(n + 1), ys = new Float64Array(n + 1);
  for (let k = 0; k <= n; k++) { const p = curve.at(k / n); xs[k] = p[0]; ys[k] = p[1]; }
  const x = new Float64Array(N1), y = new Float64Array(N1), long = new Float64Array(NX), curl = new Float64Array(N1);
  for (let i = 0; i <= NX; i++) { const p = curve.at(S[i]); x[i] = sign * p[0]; y[i] = p[1]; }
  for (let i = 0; i < NX; i++) {
    long[i] = hypot(x[i + 1] - x[i], y[i + 1] - y[i]);
    nX[i] = (x[i + 1] - x[i]) / long[i]; nY[i] = (y[i + 1] - y[i]) / long[i]; nZ[i] = 0;
  }
  for (let i = 0; i < NX; i++) long[i] += H[i] * bow(i, 1, i === 0, i === NX - 1);
  for (let i = 1; i < NX; i++) {
    const ax = x[i] - x[i - 1], ay = y[i] - y[i - 1], bx = x[i + 1] - x[i], by = y[i + 1] - y[i];
    curl[i] = 2 * atan2(ax * by - ay * bx, ax * bx + ay * by) / (H[i - 1] + H[i]);
  }
  const heights = new Float64Array(CELLS + 2);
  for (let c = 0, k = 0; c <= CELLS + 1; c++) {
    while (k < n - 1 && xs[k + 1] < c / CELLS) k++;
    heights[c] = mix(ys[k], ys[k + 1], clamp((c / CELLS - xs[k]) / max(1e-9, xs[k + 1] - xs[k]), 0, 1));
  }
  let mx = 0, my = 0;
  for (let i = NX / 2; i <= NX; i++) { mx += x[i] - x[0]; my += y[i] - y[0]; }
  return {
    x, y, long, curl, heights, top: ys.reduce((a, b) => max(a, b)),
    root: atan2(y[1] - y[0], x[1] - x[0]),        // direction in which the paper leaves the binding
    edge: angle(y[NX] - y[0], x[NX] - x[0]),      // the outer edge, seen from the binding
    lean: angle(my, mx),
  };
}

// 0 = to the right, PI/2 = up, PI = to the left; no jump just below the binding.
function angle(y, x) { const a = atan2(y, x); return a < -PI / 2 ? a + 2 * PI : a; }

// ------------------------------------------------------------------------------------------------ one leaf

const scratch = () => new Float64Array(max(NX, NY) * N1 + N1);
const nX = scratch(), nY = scratch(), nZ = scratch(), rhs = scratch(), dia = scratch(), off = scratch();
const curlX = new Float64Array(N1 + 1), curlY = new Float64Array(N1 + 1), far = new Float64Array(N1);
const downX = new Float64Array(N1), downY = new Float64Array(N1);
const spot = [0, 0, 0];

class Leaf {
  constructor(id, dir, paper, rest) {
    this.id = id;
    this.paper = paper;
    for (const k of ['x', 'y', 'z', 'px', 'py', 'pz', 'vx', 'vy', 'vz', 'loose', 'spread']) this[k] = new Float64Array(NN);
    this.long = new Float64Array(NX);
    this.grip = null;                             // { s, z, ... } while something holds the page
    this.gripAt = new Int32Array(4); this.gripBy = new Float64Array(4);
    this.tx = this.ty = this.tz = 0;              // where the held point has to go
    this.speed = 1; this.clock = 0; this.wait = 0; this.raise = 0; this.shift = 0; this.moves = false;
    this.rest = rest;
    this.lie(dir > 0 ? 'right' : 'left');
    this.head(dir);
    this.landed = false;
    this.progress = 0;
  }

  head(dir) { this.dir = dir; this.side = dir > 0 ? 'left' : 'right'; this.free = 0; this.magnet = 0; this.landed = false; }

  /** Lies down exactly on the rest curve. */
  lie(where) {
    const { x, y, z, paper } = this, r = this.rest[where];
    for (let j = 0, k = 0; j <= NY; j++) for (let i = 0; i <= NX; i++, k++) {
      x[k] = r.x[i]; y[k] = r.y[i]; z[k] = (j - NY / 2) * paper.high;
    }
    this.px.set(x); this.py.set(y); this.pz.set(z);
    this.vx.fill(0); this.vy.fill(0); this.vz.fill(0);
    this.letGo();
    this.lean = r.lean;
    this.lying = true;
  }

  // -------------------------------------------------------------------------------------------- holding

  /** Takes the page at s, t. The pull spreads over the paper around the fingers as far as the paper is stiff. */
  hold(s, t, grip) {
    const { gripAt, gripBy, spread, loose, paper } = this;
    let i = NX - 1;
    while (i > 0 && S[i] > s) i--;
    const j = min(NY - 1, (t * NY) | 0), u = clamp((s - S[i]) / H[i], 0, 1), v = t * NY - j, k = j * N1 + i;
    gripAt[0] = k; gripAt[1] = k + 1; gripAt[2] = k + N1; gripAt[3] = k + N1 + 1;
    gripBy[0] = (1 - u) * (1 - v); gripBy[1] = u * (1 - v); gripBy[2] = (1 - u) * v; gripBy[3] = u * v;
    for (let n = 0; n < NN; n++) {                // fingers cover a patch, not a point
      const c = n % N1, a = (S[c] - s) / 0.09, b = ((((n / N1) | 0) / NY - t) * paper.aspect) / 0.14;
      spread[n] = c ? exp(-a * a - b * b) * M[c] * ROW[(n / N1) | 0] : 0;
    }
    paper.solve(spread);
    let there = 0, peak = 0;
    for (let n = 0; n < 4; n++) there += gripBy[n] * spread[gripAt[n]];
    for (let n = 0; n < NN; n++) {                // the rest follows a little, a board turns as a whole on its hinge
      spread[n] = mix(spread[n] / there, S[n % N1] / s, max(grip.hand ? 0.1 : 0.3, paper.card));
      peak = max(peak, spread[n]);
    }
    for (let n = 0; n < NN; n++) loose[n] = n % N1 ? 1 - 0.9 * clamp(spread[n] / peak, 0, 1) : 0;
    const { right, left } = this.rest;
    this.grip = grip;
    grip.s = s;
    grip.z = (t - 0.5) * paper.aspect;
    grip.right = min(s, hypot(mix(right.x[i], right.x[i + 1], u) - right.x[0], mix(right.y[i], right.y[i + 1], u) - right.y[0]));
    grip.left = min(s, hypot(mix(left.x[i], left.x[i + 1], u) - left.x[0], mix(left.y[i], left.y[i + 1], u) - left.y[0]));
    this.heldAt(spot);
    this.tx = spot[0]; this.ty = spot[1]; this.tz = spot[2];
    this.lying = false;
  }

  letGo() {
    this.grip = null;
    this.free = 0;
    this.magnet = 0;
    for (let n = 0; n < NN; n++) this.loose[n] = n % N1 ? 1 : 0;
  }

  heldAt(out, x = this.x, y = this.y, z = this.z) {
    const { gripAt, gripBy } = this;
    out[0] = out[1] = out[2] = 0;
    for (let n = 0; n < 4; n++) { const k = gripAt[n], w = gripBy[n]; out[0] += w * x[k]; out[1] += w * y[k]; out[2] += w * z[k]; }
  }

  // The hand that turns a page by itself: up from the outer edge, over on an arc, and off when the page falls alone.
  guide() {
    const h = this.grip, { right, left } = this.rest, { card } = this.paper;
    const from = right.edge, to = left.edge, end = h.dir > 0 ? to : from;
    const rest = abs(end - h.a);
    const want = h.dir * 8 * mix(1, clamp(rest / 1.1, 0.12, 1), card);
    h.pace += (want - h.pace) * (1 - exp(-DT / 0.05));
    h.turn += (h.pace - h.turn) * (1 - exp(-DT / 0.05));
    h.a = clamp(h.a + h.turn * DT, from - 0.05, to + 0.05);
    const u = clamp((h.a - from) / (to - from), 0, 1), done = h.dir > 0 ? u : 1 - u;
    const r = h.s * mix(0.965 - 0.115 * sin(PI * done ** 0.75), 0.999, card);
    h.r += (r - h.r) * (1 - exp(-DT / 0.05));
    this.tx = this.x[0] + h.r * cos(h.a);
    this.ty = this.y[0] + h.r * sin(h.a);
    this.tz = h.z - 0.05 * sin(PI * min(1, done / 0.6)) * (1 - card) * (h.z < 0 ? -1 : 1);
    if (done > mix(0.6, 0.985, card)) this.letGo();
  }

  // The pointer: the held point runs after it, as fast as paper can be pulled through air. Along the binding it gives
  // way less and less, because a page tears before its corner reaches the middle.
  follow() {
    const h = this.grip, k = 1 - exp(-DT / 0.02), room = 0.32 * h.s;
    let dx = (h.x - this.tx) * k, dy = (h.y - this.ty) * k, dz = (h.z + room * Math.tanh((h.up - h.z) / room) - this.tz) * k;
    const l = sqrt(dx * dx + dy * dy + dz * dz), most = 4 * DT;
    if (l > most) { dx *= most / l; dy *= most / l; dz *= most / l; }
    h.dx += (dx - h.dx) * k; h.dy += (dy - h.dy) * k; h.dz += (dz - h.dz) * k;
    this.tx += h.dx; this.ty += h.dy; this.tz += h.dz;
  }

  // Keeps the target where the held point can get to without stretching the paper: not further from any point of the
  // binding than along the paper (the two ends of the binding decide), and a little less while the page lies on others.
  // Too near the binding is no good either: a pointer that moves over the pages lifts the paper on an arc.
  reach() {
    const h = this.grip, half = this.paper.aspect / 2, { right, left } = this.rest;
    this.ty = max(this.ty, this.rest.height(this.tx));
    const a = angle(this.ty - this.y[0], this.tx - this.x[0]);
    const low = a < PI / 2 ? 1 - smooth(0, 0.5, a - right.edge) : 1 - smooth(0, 0.5, left.edge - a);
    const s = mix(0.985, 0.9995, this.paper.card) * mix(h.s, a < PI / 2 ? h.right : h.left, low);
    this.within(-half, s, h.z);
    this.within(half, s, h.z);
    const dx = this.tx - this.x[0], dy = this.ty - this.y[0], least = s * this.paper.least;
    if (dx * dx + dy * dy < least * least) this.ty = this.y[0] + sqrt(max(least * least - dx * dx, dy * dy));
  }

  within(end, s, z) {
    const dx = this.tx - this.x[0], dy = this.ty - this.y[0], dz = this.tz - end;
    const most = s * s + (z - end) * (z - end), l = dx * dx + dy * dy + dz * dz;
    if (l <= most) return;
    const k = sqrt(most / l);
    this.tx = this.x[0] + dx * k; this.ty = this.y[0] + dy * k; this.tz = end + dz * k;
  }

  // -------------------------------------------------------------------------------------------- moving

  /** First half of a step: weight, air and bending. */
  fly() {
    const { rest, long } = this, { right, left } = rest;
    this.lean = this.measure();
    const l = smooth(0.3, PI - 0.3, this.lean), r = 1 - l;
    this.x0 = right.x[0] * r + left.x[0] * l;
    this.y0 = right.y[0] * r + left.y[0] * l;
    for (let i = 0; i < NX; i++) long[i] = right.long[i] * r + left.long[i] * l;
    this.predict();
    this.stiffen(l, r);
  }

  measure() {
    const { x, y } = this;
    let a = 0, b = 0;
    for (let o = 0; o < NN; o += N1) for (let i = NX / 2; i <= NX; i++) { a += x[o + i] - x[o]; b += y[o + i] - y[o]; }
    return angle(b, a);
  }

  predict() {
    const { x, y, z, px, py, pz, vx, vy, vz, rest, x0, y0 } = this, p = this.paper;
    const fall = p.fall * DT, push = this.push() * DT, air = p.air * DT, calm = 1 + 0.5 * DT, cushion = p.cushion * DT;
    const low = rest.top + 0.35;
    for (let k = 0; k < NN; k++) {
      const X = x[k], Y = y[k], Z = z[k];
      px[k] = X; py[k] = Y; pz[k] = Z;
      if (k % N1 === 0) { x[k] = x0; y[k] = y0; continue; }
      let u = vx[k] + push, v = vy[k] - fall, w = vz[k];
      const d = 1 / (calm + air * sqrt(u * u + v * v + w * w));
      u *= d; v *= d; w *= d;
      if (Y < low) { const gap = max(0, Y - rest.height(X)) + 0.05; v /= 1 + cushion / (gap * gap); }
      x[k] = X + u * DT; y[k] = Y + v * DT; z[k] = Z + w * DT;
    }
  }

  // A page let go near the top needs a breath of air to the side it was sent to.
  push() {
    if (this.grip) return 0;
    const to = this.side === 'left' ? this.lean : PI - this.lean;
    const need = 1 - smooth(PI / 2 + 0.2, PI / 2 + 1, to);
    return (this.side === 'left' ? -1 : 1) * need * (0.8 * this.paper.fall + 8) * (1 + 2 * this.free);
  }

  stiffen(l, r) {
    const { x, y, z, px, py, paper, x0, y0 } = this, { right, left } = this.rest;
    const { before, after, force, root1, root2 } = paper;
    const root = right.root * r + (left.root < 0 ? left.root + 2 * PI : left.root) * l;
    const hx = root1 * x0 + paper.hinge * cos(root), hy = root1 * y0 + paper.hinge * sin(root);
    for (let o = 0; o < NN; o += N1) {
      for (let i = 1; i < NX; i++) {              // the curl the paper has at rest, turned with the paper
        const ex = px[o + i + 1] - px[o + i - 1], ey = py[o + i + 1] - py[o + i - 1];
        const q = (right.curl[i] * r + left.curl[i] * l) * force[i] / sqrt(ex * ex + ey * ey + 1e-12);
        curlX[i] = -ey * q; curlY[i] = ex * q;
      }
      const z0 = z[o];
      for (let i = 1; i <= NX; i++) {
        const k = o + i, m = M[i], n = i < NX ? before[i] + after[i] : 0;
        const p = i < NX - 1 ? before[i + 1] : 0, q = i > 1 ? after[i - 1] : 0;
        x[k] = x[k] * m - n * curlX[i] + p * curlX[i + 1] + q * curlX[i - 1];
        y[k] = y[k] * m - n * curlY[i] + p * curlY[i + 1] + q * curlY[i - 1];
        z[k] *= m;
      }
      x[o + 1] += hx; y[o + 1] += hy; z[o + 1] += root1 * z0;
      x[o + 2] += root2 * x0; y[o + 2] += root2 * y0; z[o + 2] += root2 * z0;
    }
    paper.solve(x); paper.solve(y); paper.solve(z);
  }

  /** Second half: hold, settle on the pages below, and keep every length. */
  settle() {
    if (this.grip) {
      if (this.grip.hand) this.guide(); else this.follow();
    }
    if (this.grip) this.reach(); else this.calm();
    if (this.grip) this.pull();
    this.unfold();
    this.shear();
    const fine = this.grip && !this.grip.hand ? 0.001 : 0.003;      // a pointer can be wilder than the hand
    for (let n = 0, worst = 1; n < 8 && worst > fine; n++) {
      worst = this.lengthAlong();
      this.floor();
      this.lengthAcross();
    }
  }

  finish() {
    const { x, y, z, px, py, pz, vx, vy, vz } = this;
    this.floor();
    for (let k = 0; k < NN; k++) { vx[k] = (x[k] - px[k]) * RATE; vy[k] = (y[k] - py[k]) * RATE; vz[k] = (z[k] - pz[k]) * RATE; }
  }

  pull() {
    const { x, y, z, spread } = this;
    this.heldAt(spot);
    const g = 0.25, dx = g * (this.tx - spot[0]), dy = g * (this.ty - spot[1]), dz = g * (this.tz - spot[2]);   // fingers are soft
    for (let k = 0; k < NN; k++) { const w = spread[k]; x[k] += w * dx; y[k] += w * dy; z[k] += w * dz; }
  }

  // The last millimetres: the page is drawn onto the exact rest curve, gently at first.
  calm() {
    this.free += DT;
    const { x, y, z, paper } = this, r = this.rest[this.side], away = this.away();
    if (away < 0.12 || this.magnet > 0 || this.free > 1.5) this.magnet += DT;
    const m = min(0.25, 0.9 * this.magnet * this.magnet);
    if (!m) return;
    for (let j = 0, k = 0; j <= NY; j++) for (let i = 0; i <= NX; i++, k++) {
      x[k] += (r.x[i] - x[k]) * m; y[k] += (r.y[i] - y[k]) * m; z[k] += ((j - NY / 2) * paper.high - z[k]) * m;
    }
  }

  /** Largest distance from the place where it will lie. */
  away() {
    const { x, y, z, paper } = this, r = this.rest[this.side];
    let most = 0;
    for (let j = 0, k = 0; j <= NY; j++) for (let i = 0; i <= NX; i++, k++) {
      const a = x[k] - r.x[i], b = y[k] - r.y[i], c = z[k] - (j - NY / 2) * paper.high, d = a * a + b * b + c * c;
      if (d > most) most = d;
    }
    return sqrt(most);
  }

  floor() {
    const { x, y, rest } = this, { top } = rest;
    for (let k = 1; k < NN; k++) {
      if (y[k] > top || k % N1 === 0) continue;
      const X = x[k], deep = rest.height(X) - y[k];
      if (deep <= 0) continue;
      const slope = (rest.height(X + 0.004) - rest.height(X - 0.004)) / 0.008, d = deep / (1 + slope * slope);
      y[k] += d; x[k] -= d * slope;
    }
  }

  // -------------------------------------------------------------------------------------------- lengths

  // Paper does not shear: both diagonals of each cell stay equally long.
  shear() {
    const { x, y, z, loose } = this;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const a = j * N1 + i, b = a + 1, c = a + N1, d = c + 1;
      const ex = x[d] - x[a], ey = y[d] - y[a], ez = z[d] - z[a], gx = x[b] - x[c], gy = y[b] - y[c], gz = z[b] - z[c];
      const e = ex * ex + ey * ey + ez * ez, g = gx * gx + gy * gy + gz * gz;
      const fa = loose[a], fb = loose[b], fc = loose[c], fd = loose[d];
      const q = (g - e) / (2 * ((fa + fd) * e + (fb + fc) * g) + 1e-12);
      x[d] += fd * q * ex; y[d] += fd * q * ey; z[d] += fd * q * ez;
      x[a] -= fa * q * ex; y[a] -= fa * q * ey; z[a] -= fa * q * ez;
      x[b] -= fb * q * gx; y[b] -= fb * q * gy; z[b] -= fb * q * gz;
      x[c] += fc * q * gx; y[c] += fc * q * gy; z[c] += fc * q * gz;
    }
  }

  // Paper bends in a curve, it does not fold: points two apart stay at least this far from each other.
  unfold() {
    const { high } = this.paper, wide = 4 * high * high * OPEN;
    for (let j = 0; j <= NY; j++) for (let i = 1, k = j * N1 + 1; i <= NX; i++, k++) {
      if (i < NX) { const l = H[i - 1] + H[i]; this.apart(k - 1, k + 1, l * l * OPEN); }
      if (j && j < NY) this.apart(k - N1, k + N1, wide);
    }
  }

  apart(a, b, least) {
    const { x, y, z, loose } = this, dx = x[b] - x[a], dy = y[b] - y[a], dz = z[b] - z[a], l = dx * dx + dy * dy + dz * dz;
    if (l >= least) return;
    const q = (sqrt(least / (l + 1e-9)) - 1) / (loose[a] + loose[b]), w = q * loose[a], v = q * loose[b];
    x[a] -= w * dx; y[a] -= w * dy; z[a] -= w * dz;
    x[b] += v * dx; y[b] += v * dy; z[b] += v * dz;
  }

  // Corrects all lengths of a row together (Newton's method on a chain of equations), so no stretch is left to add up.
  // Once is enough for most rows; a sharp bend takes a second or third pass. A point that is pressed on the pages below
  // only slides on them (down: the way it may not go).
  lengthAcross() {
    const { x, y, z, loose, long } = this;
    for (let o = 0; o < NN; o += N1) for (let pass = 0; pass < 4; pass++) {
      let worst = 0, sum = 0;
      for (let i = 0, n = o + 1; i < NX; i++, n++) {
        const a = x[n] - x[n - 1], b = y[n] - y[n - 1], c = z[n] - z[n - 1], l = sqrt(a * a + b * b + c * c) + 1e-12, q = 1 / l;
        nX[i] = a * q; nY[i] = b * q; nZ[i] = c * q; dia[i] = l;
      }
      for (let i = 0; i < NX; i++) {
        const r = long[i] - H[i] * bow(i, 1, i === 0, i === NX - 1) - dia[i], e = abs(r) * H1[i];
        rhs[i] = r; sum += r;
        if (e > worst) worst = e;
      }
      if (pass && worst < 0.001) break;
      if (worst < 0.02) pass = 4;                 // what is left after this pass is the square of that
      this.pressed(o, sum < 0);
      for (let i = 0, w0 = 0, p0 = 0; i < NX; i++) {
        const w1 = loose[o + i + 1] * M1[i + 1], p1 = nX[i] * downX[i + 1] + nY[i] * downY[i + 1];
        let d = w1 * (1 - p1 * p1) + 1e-9;
        if (i) {
          const q0 = nX[i] * downX[i] + nY[i] * downY[i];
          const e = w0 * (q0 * p0 - nX[i] * nX[i - 1] - nY[i] * nY[i - 1] - nZ[i] * nZ[i - 1]), q = e * dia[i - 1];
          d += w0 * (1 - q0 * q0) - q * e; rhs[i] -= q * rhs[i - 1]; off[i - 1] = q;
        }
        dia[i] = 1 / d; w0 = w1; p0 = p1;
      }
      off[NX - 1] = 0;
      for (let i = NX - 1, v = 0, ax = 0, ay = 0, az = 0; i >= 0; i--) {
        v = rhs[i] * dia[i] - off[i] * v;
        const bx = v * nX[i], by = v * nY[i], bz = v * nZ[i], n = o + i + 1, w = loose[n] * M1[i + 1];
        const dx = bx - ax, dy = by - ay, p = dx * downX[i + 1] + dy * downY[i + 1];
        x[n] += w * (dx - p * downX[i + 1]); y[n] += w * (dy - p * downY[i + 1]); z[n] += w * (bz - az);
        ax = bx; ay = by; az = bz;
      }
    }
  }

  // Which points of a tight row are pulled down onto the pages below, and which way is down there.
  pressed(o, tight) {
    const { x, y, rest } = this;
    for (let i = 1; i <= NX; i++) {
      downX[i] = downY[i] = 0;
      const X = x[o + i];
      if (!tight || y[o + i] > rest.top || y[o + i] > rest.height(X) + 0.0015) continue;
      const slope = (rest.height(X + 0.004) - rest.height(X - 0.004)) / 0.008, l = 1 / sqrt(1 + slope * slope);
      const fx = (i < NX ? nX[i] : 0) - nX[i - 1], fy = (i < NX ? nY[i] : 0) - nY[i - 1];
      if (fy < fx * slope) { downX[i] = slope * l; downY[i] = -l; }
    }
  }

  // The same along the binding, all columns side by side. Returns the largest error it found.
  lengthAlong() {
    const { x, y, z, loose } = this, { high } = this.paper, last = (NY - 1) * N1;
    let worst = 0;
    for (let a = 0, b = N1; b < NN; a++, b++) {
      const dx = x[b] - x[a], dy = y[b] - y[a], dz = z[b] - z[a], l = sqrt(dx * dx + dy * dy + dz * dz) + 1e-12, q = 1 / l;
      nX[a] = dx * q; nY[a] = dy * q; nZ[a] = dz * q; dia[a] = l;
    }
    for (let a = 0; a < NY * N1; a++) {
      const r = high * (1 - bow(a, N1, a < N1, a >= last)) - dia[a], e = abs(r);
      rhs[a] = r;
      if (e > worst) worst = e;
    }
    for (let j = 0; j < NY; j++) for (let i = 1, a = j * N1 + 1; i <= NX; i++, a++) {
      const w0 = loose[a] * (j ? 1 : 2);
      let d = w0 + loose[a + N1] * (j < NY - 1 ? 1 : 2);
      if (j) {
        const p = a - N1, e = -w0 * (nX[a] * nX[p] + nY[a] * nY[p] + nZ[a] * nZ[p]), q = e * dia[p];
        d -= q * e; rhs[a] -= q * rhs[p]; off[p] = q;
      }
      dia[a] = 1 / d;
    }
    for (let j = NY; j >= 0; j--) for (let i = 1, a = j * N1 + 1; i <= NX; i++, a++) {
      const w = loose[a] * (j && j < NY ? 1 : 2), p = a - N1;
      let dx = 0, dy = 0, dz = 0;
      if (j < NY) { const v = rhs[a]; dx = -v * nX[a]; dy = -v * nY[a]; dz = -v * nZ[a]; }
      if (j) {
        const v = rhs[p] * dia[p] - (j < NY ? off[p] * rhs[a] : 0);
        rhs[p] = v; dx += v * nX[p]; dy += v * nY[p]; dz += v * nZ[p];
      }
      x[a] += w * dx; y[a] += w * dy; z[a] += w * dz;
    }
    return worst / high;
  }
}

// How much shorter the straight line between two points is than the bent paper between them, as a share of it.
// The pieces next to piece i of the chain tell how sharp the bend is; paper is straight at a free edge.
function bow(i, step, first, last) {
  if (first && step === 1) return bow(i + 1, step, false, false);          // the binding holds the curl of the paper
  const p = first ? i : i - step, n = last ? i : i + step;
  const ax = nX[i] - nX[p], ay = nY[i] - nY[p], az = nZ[i] - nZ[p], bx = nX[n] - nX[i], by = nY[n] - nY[i], bz = nZ[n] - nZ[i];
  return (ax * ax + ay * ay + az * az + bx * bx + by * by + bz * bz + ax * bx + ay * by + az * bz) / 72;
}

// Two neighbours in the air: seen from the binding, `a` stays ahead of `b` (the larger angle) at every distance from it.
function separate(a, b) {
  const ma = a.moves ? 1 : 0, mb = b.moves ? 1 : 0;
  if (a.landed || b.landed || !(ma || mb)) return;
  const ax = a.x, ay = a.y, bx = b.x, by = b.y, { rest } = b;
  for (let o = 0; o < NN; o += N1) {
    const x0 = bx[o], y0 = by[o];
    for (let i = 0; i <= NX; i++) { const x = ax[o + i] - x0, y = ay[o + i] - y0; far[i] = x * x + y * y; }
    for (let i = 1, m = 0; i <= NX; i++) {
      const X = bx[o + i] - x0, Y = by[o + i] - y0, r2 = X * X + Y * Y;
      while (m < NX - 1 && far[m + 1] < r2) m++;
      if (r2 > 1.1 * far[m + 1]) break;
      const u = clamp((r2 - far[m]) / (far[m + 1] - far[m] + 1e-12), 0, 1), k = o + m;
      const qx = mix(ax[k], ax[k + 1], u) - x0, qy = mix(ay[k], ay[k + 1], u) - y0;
      if (X * qx + Y * qy <= 0) continue;         // more than a quarter turn apart
      const r = sqrt(r2), room = max(0, by[o + i] - rest.height(bx[o + i]));
      const short = GAP * min(1, r * 25, 0.2 + room * 100) - (X * qy - Y * qx) / r;
      if (short <= 0) continue;
      const d = min(short, 0.03) / (ma + mb), tx = -Y / r * d, ty = X / r * d;
      if (mb) { bx[o + i] -= tx; by[o + i] -= ty; }
      if (ma) {
        const w = 1 / ((m ? (1 - u) * (1 - u) : 0) + u * u + 0.05);
        if (m) { ax[k] += tx * (1 - u) * w; ay[k] += ty * (1 - u) * w; }
        ax[k + 1] += tx * u * w; ay[k + 1] += ty * u * w;
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------ the book

const PATIENCE = 5; // seconds a free page may take; most need one
const HANDS = { bottom: 0.8, middle: 0.5, top: 0.2 };

export class Turner {
  constructor({ gsm = 80, aspect = 1.414, rest }) {
    this.leaves = [];
    this.made = 0;
    this.now = 0;
    this.owed = 0;                                // time not yet worked off, in steps
    this.last = { 1: -1, '-1': -1 };              // when the last turn in each direction started
    this.setPaper({ gsm, aspect });
    this.setRest(rest);
  }

  setPaper({ gsm = this.paper?.gsm, aspect = this.paper?.aspect }) {
    if (gsm !== this.paper?.gsm || aspect !== this.paper?.aspect) this.paper = new Paper(gsm, aspect);
    return this;
  }

  setRest({ right, left }) {
    this.rest = new Rest(right, left);
    for (const leaf of this.leaves) {
      leaf.rest = this.rest;
      if (leaf.lying) leaf.lie(leaf.lean < PI / 2 ? 'right' : 'left');
    }
    return this;
  }

  /** The leaf that a step in this direction moves: one that is on its way to the wrong side, or the top page. */
  take(dir) {
    const { leaves } = this;
    let leaf = null;
    if (dir > 0) leaf = leaves.find((l) => l.side === 'right');
    else for (const l of leaves) if (l.side === 'left') leaf = l;
    if (!leaf) {
      leaf = new Leaf(++this.made, dir, this.paper, this.rest);
      if (dir > 0) leaves.push(leaf); else leaves.unshift(leaf);
    }
    leaf.head(dir);
    return leaf;
  }

  turn(dir, { corner = 'bottom', delay = 0, hurry = 1 } = {}) {
    const leaf = this.take(dir), start = max(this.now + delay, this.last[dir] + STAGGER / hurry);
    this.last[dir] = start;
    leaf.speed = clamp(hurry, 0.25, 4);
    leaf.wait = start - this.now;
    leaf.corner = HANDS[corner] ?? HANDS.bottom;
    if (leaf.wait <= 0) this.lift(leaf);
    return leaf;
  }

  lift(leaf) {
    leaf.wait = 0;
    leaf.hold(0.97, leaf.corner, { hand: true, dir: leaf.dir, a: 0, r: 0, turn: 0, pace: 0 });
    const h = leaf.grip, dx = leaf.tx - leaf.x[0], dy = leaf.ty - leaf.y[0];
    leaf.heldAt(spot, leaf.vx, leaf.vy, leaf.vz);
    h.a = angle(dy, dx);
    h.r = hypot(dx, dy);
    h.turn = h.pace = clamp((spot[1] * dx - spot[0] * dy) / (h.r * h.r), -9, 9);
  }

  grab(dir, s, t) {
    const leaf = this.take(dir), turner = this;
    leaf.speed = 1;
    leaf.wait = 0;
    leaf.hold(clamp(s, 0.08, 1), clamp(t, 0, 1), { hand: false, x: 0, y: 0, up: 0, dx: 0, dy: 0, dz: 0 });
    const { grip } = leaf;
    grip.x = leaf.tx; grip.y = leaf.ty; grip.up = leaf.tz;
    return {
      leaf,
      move(x, y, z) { if (Number.isFinite(x + y + z)) { grip.x = x; grip.y = y; grip.up = z; } },
      release() { return turner.drop(leaf, grip); },
    };
  }

  // Lets go: the page falls to the side where the pointer would be a moment later, at the speed the paper has.
  drop(leaf, grip) {
    if (leaf.grip === grip) {
      leaf.heldAt(spot, leaf.vx, leaf.vy, leaf.vz);
      leaf.letGo();
      leaf.side = grip.x + 0.14 * clamp(spot[0], -8, 8) < 0 ? 'left' : 'right';
      this.agree(leaf);
    }
    return (leaf.side === 'left') === (leaf.dir > 0) ? 1 : -1;
  }

  // Pages cannot pass each other: whoever is under a leaf that goes back has to go with it.
  agree(leaf) {
    const at = this.leaves.indexOf(leaf);
    this.leaves.forEach((l, i) => {
      if (l.side === leaf.side || (leaf.side === 'left' ? i > at : i < at)) return;
      l.head(leaf.side === 'left' ? 1 : -1);
      l.letGo();
      l.lying = false;
    });
  }

  remove(leaf) {
    const at = this.leaves.indexOf(leaf);
    if (at >= 0) this.leaves.splice(at, 1);
  }

  step(dt) {
    this.owed += clamp(dt || 0, 0, 0.1) * RATE;
    while (this.owed >= 1) { this.owed -= 1; this.tick(); }
    const { leaves } = this;
    let moving = false, right = 0, left = 0;
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i];
      leaf.shift = leaf.speed * (this.owed - 1);
      moving ||= !leaf.landed;
      // leaves that wait for their turn lie on each other: a hair apart, so that the top one is seen
      if (leaf.lying && !leaf.landed && leaf.dir > 0) leaf.raise = PILE * ++right;
      else leaf.raise = leaf.landed ? 0 : leaf.raise * 0.8;
    }
    for (const leaf of leaves) if (leaf.lying && !leaf.landed && leaf.dir < 0) leaf.raise = PILE * ++left;
    return moving;
  }

  tick() {
    const { leaves } = this;
    this.now += DT;
    for (const leaf of leaves) {
      if (leaf.wait > 0 && (leaf.wait -= DT) <= 0) this.lift(leaf);
      leaf.clock = leaf.lying ? 0 : leaf.clock + leaf.speed;
    }
    for (let busy = true; busy;) {                // a hurried leaf makes several steps
      busy = false;
      for (const leaf of leaves) {
        leaf.moves = leaf.clock >= 1;
        if (leaf.moves) { leaf.clock -= 1; leaf.fly(); busy = true; }
      }
      if (!busy) break;
      for (let i = 1; i < leaves.length; i++) separate(leaves[i - 1], leaves[i]);
      for (const leaf of leaves) if (leaf.moves) leaf.settle();
      for (let i = leaves.length - 1; i > 0; i--) separate(leaves[i - 1], leaves[i]);
      for (const leaf of leaves) if (leaf.moves) leaf.finish();
    }
    for (let i = 0; i < leaves.length; i++) if (leaves[i].side === 'left') this.land(leaves[i], leaves[i - 1]);
    for (let i = leaves.length - 1; i >= 0; i--) if (leaves[i].side === 'right') this.land(leaves[i], leaves[i + 1]);
  }

  // Down once it lies still on its rest curve and the leaf below is down too. One that finds no rest is laid down in the end.
  land(leaf, below) {
    if (leaf.lying) return;
    const { right, left } = this.rest, u = clamp((leaf.lean - right.lean) / (left.lean - right.lean), 0, 1);
    leaf.progress = leaf.dir > 0 ? u : 1 - u;
    if (leaf.grip || leaf.wait > 0 || (below && below.side === leaf.side && !below.landed) || (leaf.away() > 8e-4 && leaf.free < PATIENCE)) return;
    leaf.lie(leaf.side);
    leaf.landed = true;
    leaf.progress = (leaf.side === 'left') === (leaf.dir > 0) ? 1 : 0;
  }
}

// ------------------------------------------------------------------------------------------------ the mesh

export const MESH = { nx: 49, ny: 25 };

// Weights that give a smooth curve (cubic spline) through the simulated points, and its direction, at every vertex.
const ACROSS = spline(S, MESH.nx, true), ALONG = spline(ROW.map((_, j) => j / NY), MESH.ny, false);
const rowP = new Float64Array(3 * MESH.nx * (NY + 1)), rowD = new Float64Array(3 * MESH.nx * (NY + 1));

function spline(at, count, bound) {
  const n = at.length, place = new Float64Array(n * count), slope = new Float64Array(n * count);
  for (let k = 0; k < n; k++) {                   // the curve through 0, 0, 1, 0, 0 ...
    const v = Array.from(at, (_, i) => (i === k ? 1 : 0)), m = slopes(at, v, bound);
    for (let c = 0; c < count; c++) {
      const s = c / (count - 1);
      let i = 0;
      while (i < n - 2 && at[i + 1] < s) i++;
      const h = at[i + 1] - at[i], u = (s - at[i]) / h, w = 1 - u;
      place[c * n + k] = w * w * (1 + 2 * u) * v[i] + u * u * (3 - 2 * u) * v[i + 1] + h * u * w * (w * m[i] - u * m[i + 1]);
      slope[c * n + k] = 6 * u * w * (v[i + 1] - v[i]) / h + w * (1 - 3 * u) * m[i] + u * (3 * u - 2) * m[i + 1];
    }
  }
  return { n, place, slope };
}

// Slopes at the points for a curve without kinks in its curvature: straight at a free edge, evenly bent at the binding.
function slopes(at, v, bound) {
  const n = at.length, d = [], r = [];
  for (let i = 0; i < n; i++) {
    const p = i ? 1 / (at[i] - at[i - 1]) : 0, q = i < n - 1 ? 1 / (at[i + 1] - at[i]) : 0;
    d[i] = 2 * (p + q);
    r[i] = 3 * (p ? p * p * (v[i] - v[i - 1]) : 0) + 3 * (q ? q * q * (v[i + 1] - v[i]) : 0);
    if (i === 0 && bound) { d[0] = q; r[0] = 2 * q * q * (v[1] - v[0]); }
    if (i) { const f = p / d[i - 1]; d[i] -= f * p; r[i] -= f * r[i - 1]; }
  }
  for (let i = n - 1; i >= 0; i--) r[i] = (r[i] - (i < n - 1 ? r[i + 1] / (at[i + 1] - at[i]) : 0)) / d[i];
  return r;
}

export function writeMesh(leaf, positions, normals) {
  const { nx, ny } = MESH, { x, y, z, px, py, pz, rest } = leaf, now = leaf.landed ? 0 : leaf.shift, back = 1 + now;
  for (let j = 0; j <= NY; j++) for (let c = 0; c < nx; c++) {
    let a = 0, b = 0, d = 0, e = 0, f = 0, g = 0;
    for (let i = 0, w = c * N1, k = j * N1; i <= NX; i++, w++, k++) {
      const p = ACROSS.place[w], q = ACROSS.slope[w];
      const X = x[k] * back - px[k] * now, Y = y[k] * back - py[k] * now + leaf.raise, Z = z[k] * back - pz[k] * now;
      a += p * X; b += p * Y; d += p * Z; e += q * X; f += q * Y; g += q * Z;
    }
    const o = 3 * (j * nx + c);
    rowP[o] = a; rowP[o + 1] = b; rowP[o + 2] = d; rowD[o] = e; rowD[o + 1] = f; rowD[o + 2] = g;
  }
  const m = NY + 1, step = 3 * nx;
  for (let r = 0, o = 0; r < ny; r++) for (let c = 0; c < nx; c++, o += 3) {
    let a = 0, b = 0, d = 0, e = 0, f = 0, g = 0, u = 0, v = 0, w = 0;
    for (let j = 0, k = 3 * c, h = r * m; j < m; j++, k += step, h++) {
      const p = ALONG.place[h], q = ALONG.slope[h], X = rowP[k], Y = rowP[k + 1], Z = rowP[k + 2];
      a += p * X; b += p * Y; d += p * Z; u += q * X; v += q * Y; w += q * Z;
      e += p * rowD[k]; f += p * rowD[k + 1]; g += p * rowD[k + 2];
    }
    positions[o] = a; positions[o + 1] = b < rest.top ? max(b, rest.height(a)) : b; positions[o + 2] = d;
    const nX = v * g - w * f, nY = w * e - u * g, nZ = u * f - v * e, l = 1 / (sqrt(nX * nX + nY * nY + nZ * nZ) || 1);
    normals[o] = nX * l; normals[o + 1] = nY * l; normals[o + 2] = nZ * l;
  }
}
