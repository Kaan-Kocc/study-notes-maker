// The physics of turning pages: paper keeps its length, pages never pass through each other, every turn lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Turner, writeMesh, MESH } from '../src/renderer/three/page-turn.js';

const ASPECT = 1.41, FRAME = 1 / 60;
const { nx, ny } = MESH;

// A page lying on a stack: up out of the binding (at height `from`), over a bulge, down to `height` at the edge.
function curve(height, from) {
  const n = 400, build = (steep) => {
    const points = [[0, from, steep]];
    for (let i = 1; i <= n; i++) {
      const s = i / n, a = steep * Math.exp(-s / 0.07) - 0.12 * s, [x, y] = points[i - 1];
      points.push([x + Math.cos(a) / n, y + Math.sin(a) / n, a]);
    }
    return points;
  };
  let lo = -1.4, hi = 1.4;
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (build(mid)[n][1] < height) lo = mid; else hi = mid; }
  const points = build(lo);
  return {
    at(s) {
      const u = Math.min(s * n, n - 1e-9), i = Math.floor(u);
      return points[i].map((v, k) => v + (points[i + 1][k] - v) * (u - i));
    },
  };
}
const flat = (y) => ({ at: (s) => [s, y, 0] });
const thin = { right: curve(0.05, 0.03), left: curve(0.05, 0.03) };
const thick = { right: curve(0.1, 0.09), left: curve(0.03, 0.09) };

const P = new Float32Array(nx * ny * 3), N = new Float32Array(P.length);
const at = (row, col) => 3 * (row * nx + col);

// Height of the open pages at x, straight from the curves.
function ground(rest) {
  const table = {};
  for (const side of ['left', 'right']) table[side] = Array.from({ length: 801 }, (_, i) => rest[side].at(i / 800));
  return (x) => {
    const points = table[x < 0 ? 'left' : 'right'], far = Math.abs(x);
    let i = Math.min(799, Math.floor(far * 800));
    while (i < 799 && points[i + 1][0] < far) i++;
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    return y0 + (y1 - y0) * Math.min(1, Math.max(0, (far - x0) / (x1 - x0)));
  };
}

// Length of the paper between two points of the mesh: the straight line, bent the way the normals say.
function length(a, b) {
  const line = Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
  const half = Math.hypot(N[a] - N[b], N[a + 1] - N[b + 1], N[a + 2] - N[b + 2]) / 2;
  return line * (half > 1e-6 ? Math.asin(Math.min(1, half)) / half : 1);
}

// Looks at one frame: how much any piece of an eighth of the page is too long or too short (the first eighth, the inner
// margin where the paper leaves the binding, on its own), how deep the leaf is in the stack, and the length of the normals.
function inspect(leaf, height, worst) {
  writeMesh(leaf, P, N);
  const rows = (nx - 1) / 8, columns = (ny - 1) / 8;
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const a = at(r, c);
    if (!Number.isFinite(P[a] + P[a + 1] + P[a + 2] + N[a] + N[a + 1] + N[a + 2])) assert.fail('not a number');
    worst.normal = Math.max(worst.normal, Math.abs(Math.hypot(N[a], N[a + 1], N[a + 2]) - 1));
    worst.deep = Math.max(worst.deep, height(P[a]) - P[a + 1]);
    let across = 0, along = 0;
    if (c >= rows) for (let k = 0; k < rows; k++) across += length(at(r, c - k), at(r, c - k - 1));
    if (r >= columns) for (let k = 0; k < columns; k++) along += length(at(r - k, c), at(r - k - 1, c));
    if (across && c < 2 * rows) worst.margin = Math.max(worst.margin, Math.abs(across * 8 - 1));
    else if (across) {
      worst.across = Math.max(worst.across, Math.abs(across * 8 - 1));
      worst.longer = Math.max(worst.longer, across * 8 - 1);
    }
    if (along) worst.along = Math.max(worst.along, Math.abs(along * 8 / ASPECT - 1));
  }
  return worst;
}
const clean = () => ({ across: 0, along: 0, margin: 0, longer: 0, deep: -1, normal: 0 });
const percent = (w) => {
  const [across, along, margin] = [w.across, w.along, w.margin].map((v) => (v * 100).toFixed(2));
  return `stretch ${across} % across, ${along} % along, ${margin} % in the margin, ${w.deep.toFixed(4)} below`;
};

// How far a leaf is from the rest curve of its side.
function offRest(leaf, rest) {
  writeMesh(leaf, P, N);
  const sign = leaf.side === 'left' ? -1 : 1;
  let most = 0;
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const [x, y] = rest[leaf.side].at(c / (nx - 1)), a = at(r, c), z = (r / (ny - 1) - 0.5) * ASPECT;
    most = Math.max(most, Math.hypot(P[a] - sign * x, P[a + 1] - y, P[a + 2] - z));
  }
  return most;
}

// How far leaf a is ahead of its neighbour b (seen from the binding, at the same distance from it); below 0: they cross.
function between(a, b) {
  const A = new Float32Array(P.length), B = new Float32Array(P.length);
  writeMesh(a, A, N); writeMesh(b, B, N);
  let least = 1;
  for (let r = 0; r < ny; r++) {
    const o = at(r, 0), far = (i) => Math.hypot(A[o + 3 * i] - B[o], A[o + 3 * i + 1] - B[o + 1]);
    for (let i = 2, m = 0; i < nx; i++) {
      const x = B[o + 3 * i] - B[o], y = B[o + 3 * i + 1] - B[o + 1], l = Math.hypot(x, y);
      while (m < nx - 2 && far(m + 1) < l) m++;
      if (far(m + 1) < l) break;
      const u = (l - far(m)) / (far(m + 1) - far(m)), k = o + 3 * m;
      const X = A[k] + (A[k + 3] - A[k]) * u - B[o], Y = A[k + 1] + (A[k + 4] - A[k + 1]) * u - B[o + 1];
      if (x * X + y * Y > 0) least = Math.min(least, (x * Y - y * X) / l);
    }
  }
  return least;
}

const random = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('a turn keeps the paper its size, stays above the pages and ends on the rest curve in time', () => {
  const cases = [
    ['80 g', 80, thin], ['45 g', 45, thin], ['120 g', 120, thick], ['250 g', 250, thick],
    ['flat', 80, { right: flat(0), left: flat(0) }],
    ['high to low', 80, { right: curve(0.35, 0.12), left: curve(0, 0.12) }],
  ];
  for (const [name, gsm, rest] of cases) {
    for (const dir of [1, -1]) {
      const turner = new Turner({ gsm, aspect: ASPECT, rest }), leaf = turner.turn(dir), height = ground(rest), worst = clean();
      let time = 0, still = 0;
      while (turner.step(FRAME) && time < 3) {
        time += FRAME;
        inspect(leaf, height, worst);
        if (offRest(leaf, rest) > 0.01) still = time + FRAME;
      }
      console.log(`${name} ${dir}: still after ${still.toFixed(2)} s, landed ${(time + FRAME).toFixed(2)} s, ${percent(worst)}`);
      assert.ok(leaf.landed && leaf.progress === 1 && leaf.side === (dir > 0 ? 'left' : 'right'));
      assert.ok(offRest(leaf, rest) < 5e-4, `off the rest curve by ${offRest(leaf, rest)}`);
      assert.ok(still < 0.8, `still after ${still}`);
      const most = gsm < 60 ? 0.008 : 0.006;
      assert.ok(worst.across < most && worst.along < most && worst.margin < 0.03 && worst.deep < 0.0021 && worst.normal < 1e-3, percent(worst));
    }
  }
});

test('hurry 2 is about twice as fast', () => {
  const time = (hurry) => {
    const turner = new Turner({ rest: thin });
    turner.turn(1, { hurry });
    let n = 0;
    while (turner.step(0.002)) n++;
    return n * 0.002;
  };
  const ratio = time(1) / time(2);
  assert.ok(ratio > 1.8 && ratio < 2.2, `ratio ${ratio}`);
});

test('a wild drag hardly stretches the paper', () => {
  const height = ground(thin), worst = clean();
  let held = null, off = 0, frames = 0;
  for (const [s, t] of [[1, 1], [0.95, 0.5], [0.9, 0.1], [0.6, 0.8]]) {
    const turner = new Turner({ gsm: 80, aspect: ASPECT, rest: thin });
    held = turner.grab(1, s, t);
    for (let n = 0; n < 160; n++) {               // to and fro over the whole book, three times a second
      const u = n * FRAME * 2 * Math.PI, here = clean();
      held.move(1.2 * Math.cos(u * 3.1), 0.4 + 0.5 * Math.sin(u * 2.3), 0.8 * Math.sin(u * 2.7));
      turner.step(n % 40 === 0 ? 0.1 : FRAME);
      inspect(held.leaf, height, here);
      for (const k of ['across', 'along', 'margin', 'longer', 'deep']) worst[k] = Math.max(worst[k], here[k]);
      off += Math.max(here.across, here.along); frames++;
    }
    held.release();
    let n = 0;
    while (turner.step(FRAME)) assert.ok(n++ < 200, 'lands');
    assert.ok(offRest(held.leaf, thin) < 5e-4);
  }
  console.log(`wild drag: ${percent(worst)}, ${(off / frames * 100).toFixed(2)} % on average, at most ${(worst.longer * 100).toFixed(2)} % longer`);
  // it crumples for a moment when the pointer jerks, but it never gets much longer
  assert.ok(off / frames < 0.01 && worst.longer < 0.04 && worst.deep < 0.002, percent(worst));
});

test('a drag follows the pointer, and letting go decides by place and speed', () => {
  const drag = (dir, path, frames) => {
    const turner = new Turner({ aspect: ASPECT, rest: thin }), held = turner.grab(dir, 1, 0.9);
    for (let n = 1; n <= frames; n++) { held.move(...path(n / frames)); turner.step(FRAME); }
    writeMesh(held.leaf, P, N);
    const a = at(Math.round(0.9 * (ny - 1)), nx - 1), off = Math.hypot(P[a] - path(1)[0], P[a + 1] - path(1)[1]);
    const result = held.release();
    while (turner.step(FRAME));
    return { result, side: held.leaf.side, off, progress: held.leaf.progress };
  };
  const arc = (from, to) => (u) => { const a = from + (to - from) * Math.min(1, u * 1.5); return [0.9 * Math.cos(a), 0.05 + 0.9 * Math.sin(a), 0.55]; };
  const over = drag(1, arc(0.1, 2), 60), back = drag(1, arc(0.1, 1), 60), other = drag(-1, arc(3, 1), 60);
  assert.deepEqual([over.result, over.side, over.progress], [1, 'left', 1]);
  assert.deepEqual([back.result, back.side, back.progress], [-1, 'right', 0]);
  assert.deepEqual([other.result, other.side, other.progress], [1, 'right', 1]);
  assert.ok(Math.max(over.off, back.off, other.off) < 0.03, `off ${over.off} ${back.off} ${other.off}`);
  const flick = drag(1, (u) => [0.95 - 0.75 * u * u, 0.1 + 0.6 * u, 0.55], 9);
  assert.equal(flick.result, 1, 'a quick flick turns the page before it is over the middle');
});

test('twelve turns asked for at once all land, in order, without crossing', () => {
  const turner = new Turner({ aspect: ASPECT, rest: thin }), leaves = [], landed = [], height = ground(thin), worst = clean();
  let time = 0, most = 0, least = 1;
  for (let n = 0; n < 400 && (n < 2 || turner.leaves.length); n++) {
    while (leaves.length < 12 && time >= leaves.length * 0.033) leaves.push(turner.turn(1));
    turner.step(FRAME); time += FRAME;
    const { leaves: list } = turner;
    most = Math.max(most, list.filter((l) => !l.landed).length);
    for (let i = 1; i < list.length; i++) least = Math.min(least, between(list[i - 1], list[i]));
    for (const leaf of [...list]) { inspect(leaf, height, worst); if (leaf.landed) { landed.push(leaf.id); turner.remove(leaf); } }
  }
  console.log(`twelve turns: down after ${time.toFixed(2)} s, up to ${most} in the air, crossing ${Math.max(0, -least).toFixed(4)}, ${percent(worst)}`);
  assert.equal(new Set(leaves).size, 12);
  assert.deepEqual(landed, leaves.map((l) => l.id));
  assert.ok(most >= 8, `${most} in the air`);
  assert.ok(least > -0.002, `crossing ${least}`);
  assert.ok(worst.across < 0.01 && worst.along < 0.01 && worst.deep < 0.002, percent(worst));
});

test('next, then previous: the leaf in the air turns round', () => {
  const turner = new Turner({ aspect: ASPECT, rest: thin }), first = turner.turn(1);
  for (let n = 0; n < 16; n++) turner.step(FRAME);
  const second = turner.turn(1);
  for (let n = 0; n < 6; n++) turner.step(FRAME);
  assert.equal(turner.turn(-1), second);
  const third = turner.turn(1);
  assert.equal(third, second);
  assert.equal(turner.turn(-1), second);
  assert.equal(turner.turn(-1), first);
  const before = turner.turn(-1);
  assert.deepEqual(turner.leaves, [before, first, second]);
  let least = 1, n = 0;
  while (turner.step(FRAME) && n++ < 200) for (let i = 1; i < 3; i++) {
    if (!turner.leaves[i].landed) least = Math.min(least, between(turner.leaves[i - 1], turner.leaves[i]));
  }
  for (const leaf of [before, first, second]) assert.deepEqual([leaf.landed, leaf.side, leaf.dir], [true, 'right', -1]);
  console.log(`back again: crossing ${Math.max(0, -least).toFixed(4)}`);
  assert.ok(least > -0.002, `crossing ${least}`);
});

test('large and small time steps end in the same state', () => {
  const run = (dt) => {
    const turner = new Turner({ aspect: ASPECT, rest: thick }), leaf = turner.turn(1);
    for (let time = 0; time < 1.5; time += dt) turner.step(dt);
    writeMesh(leaf, P, N);
    assert.ok(leaf.landed);
    return Float32Array.from(P);
  };
  const a = run(0.1), b = run(0.001);
  assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-6));
});

test('two thousand random moves', () => {
  const next = random(11), turner = new Turner({ gsm: 45, aspect: ASPECT, rest: thick });
  let held = null;
  for (let n = 0; n < 2000; n++) {
    if (!held) held = turner.grab(next() < 0.5 ? 1 : -1, next(), next());
    held.move((next() - 0.5) * 1e3 ** next(), (next() - 0.5) * 1e3 ** next(), (next() - 0.5) * 9);
    if (next() < 0.05) { held.release(); held = null; }
    if (next() < 0.05) turner.turn(next() < 0.5 ? 1 : -1, { hurry: 1 + next() * 2 });
    turner.step(next() * 0.02);
    for (const leaf of [...turner.leaves]) {
      writeMesh(leaf, P, N);
      assert.ok(P.every(Number.isFinite) && N.every(Number.isFinite), `move ${n}`);
      if (leaf.landed) turner.remove(leaf);
    }
  }
});

test('a stiff board stays nearly flat', () => {
  const rest = { right: flat(0.02), left: flat(0.02) }, turner = new Turner({ gsm: 1500, aspect: ASPECT, rest }), leaf = turner.turn(1);
  let bow = 0, time = 0;
  while (turner.step(FRAME) && time < 3) {
    time += FRAME;
    writeMesh(leaf, P, N);
    const a = at(0, 0), b = at(0, nx - 1), c = at(ny - 1, 0);
    const u = [0, 1, 2].map((k) => P[b + k] - P[a + k]), v = [0, 1, 2].map((k) => P[c + k] - P[a + k]);
    const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...m);
    for (let i = 0; i < P.length; i += 3) {
      bow = Math.max(bow, Math.abs(m[0] * (P[i] - P[a]) + m[1] * (P[i + 1] - P[a + 1]) + m[2] * (P[i + 2] - P[a + 2])) / l);
    }
  }
  console.log(`board: ${bow.toFixed(4)} out of flat, landed after ${time.toFixed(2)} s`);
  assert.ok(leaf.landed && bow < 0.02, `${bow}`);
});

test('four leaves in the air are cheap', () => {
  const turner = new Turner({ aspect: ASPECT, rest: thin }), times = [];
  for (let n = 0; n < 300; n++) {
    while (turner.leaves.length < 4) turner.turn(1);
    const start = performance.now();
    turner.step(FRAME);
    for (const leaf of turner.leaves) writeMesh(leaf, P, N);
    times.push(performance.now() - start);
    for (const leaf of [...turner.leaves]) if (leaf.landed) turner.remove(leaf);
  }
  times.sort((a, b) => a - b);
  console.log(`one frame with four leaves: ${times[150].toFixed(2)} ms (median), ${times[285].toFixed(2)} ms (95 %)`);
  assert.ok(times[150] < 12);
});
