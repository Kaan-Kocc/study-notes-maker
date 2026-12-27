// The shape of the open 3D book: every page finds its place, however thick the book is and however many leaves are in the air.
import test from 'node:test';
import assert from 'node:assert/strict';
import { section, pageSize, blockThickness } from '../src/renderer/three/bookmesh.js';
import { Turner } from '../src/renderer/three/page-turn.js';

const { width: W, height: H } = pageSize(595, 842);

// The curves of the resting pages, as BookMesh.rest() gives them
const curve = (c) => ({
  at(s) {
    const n = c.t.length - 1, t = s * W;
    let i = 0;
    while (i < n - 1 && c.t[i + 1] < t) i++;
    const k = (t - c.t[i]) / (c.t[i + 1] - c.t[i]);
    return ['x', 'y', 'th'].map((v) => (c[v][i] + (c[v][i + 1] - c[v][i]) * k) / (v === 'th' ? 1 : W));
  },
});
const rest = (shape) => { const o = section({ width: W, ...shape }); return { right: curve(o.R.page), left: curve(o.L.page) }; };

test('a page lands even when all leaves of a very thick book are in the air', () => {
  for (const leaves of [20, 400, 1500]) {
    const turner = new Turner({ aspect: H / W, rest: rest({ leaves, left: 0, away: leaves - 0.5 }) });
    const leaf = turner.turn(1);
    let time = 0;
    while (!leaf.landed && time < 4) { turner.step(1 / 60); time += 1 / 60; }
    assert.ok(leaf.landed, `${leaves} leaves: still in the air after ${time.toFixed(1)} s`);
  }
});

test('a page that finds no rest is laid down in the end', () => {
  const turner = new Turner({ aspect: H / W, rest: rest({ leaves: 100, left: 50 }) });
  const leaf = turner.turn(1);
  leaf.away = () => 1;
  for (let i = 0; i < 60 * 8; i++) turner.step(1 / 60);
  assert.ok(leaf.landed);
});

test('a book gets thicker with every page, but never thicker than its pages can bend over', () => {
  for (let n = 1; n < 1200; n += 10) assert.ok(blockThickness(n + 10) > blockThickness(n));
  assert.ok(blockThickness(5000) < 7);
});

test('the covers stay low when there are no leaves on them', () => {
  const o = section({ width: W, leaves: 1500, left: 0, away: 1500 });
  assert.equal(o.L.h, 0);
  assert.equal(o.R.h, 0);
});
