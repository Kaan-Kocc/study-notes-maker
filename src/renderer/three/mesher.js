/* mesher.js - collects corners and faces and turns them into one geometry.
 *   const m = new Mesher(); const a = m.v([x,y,z], [nx,ny,nz], { uv, c, mat, loc }); m.quad(a, b, c, d); m.geometry()
 * Faces are turned the right way round by themselves (they follow the corner normals).
 */
import * as THREE from './engine.js';

export class Mesher {
  constructor() {
    this.p = [];
    this.n = [];
    this.t = [];
    this.c = [];
    this.m = [];
    this.l = [];
    this.i = [];
    this.xf = null;
  }
  get count() {
    return this.p.length / 3;
  }
  /** mat: [kind, roughness, metalness, corner shade], loc: position on the surface in units, for grain and page lines */
  v(p, n, { uv = [0, 0], c = [1, 1, 1], mat = [0, 0.7, 0, 1], loc = [0, 0] } = {}) {
    if (this.xf) {
      p = this.xf.p(p);
      n = this.xf.n(n);
    }
    const k = Math.hypot(n[0], n[1], n[2]) || 1;
    this.p.push(p[0], p[1], p[2]);
    this.n.push(n[0] / k, n[1] / k, n[2] / k);
    this.t.push(uv[0], uv[1]);
    this.c.push(c[0], c[1], c[2]);
    this.m.push(mat[0] / 8, mat[1], mat[2], mat[3]);
    this.l.push(loc[0], loc[1]);
    return this.count - 1;
  }
  tri(a, b, c) {
    const P = this.p,
      N = this.n;
    const A = a * 3,
      B = b * 3,
      C = c * 3;
    const ux = P[B] - P[A],
      uy = P[B + 1] - P[A + 1],
      uz = P[B + 2] - P[A + 2],
      vx = P[C] - P[A],
      vy = P[C + 1] - P[A + 1],
      vz = P[C + 2] - P[A + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-16) return;
    const s = nx * (N[A] + N[B] + N[C]) + ny * (N[A + 1] + N[B + 1] + N[C + 1]) + nz * (N[A + 2] + N[B + 2] + N[C + 2]);
    if (s >= 0) this.i.push(a, b, c);
    else this.i.push(a, c, b);
  }
  quad(a, b, c, d) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  /** rows: arrays of corner numbers, all the same length */
  grid(rows, close = false) {
    for (let j = 0; j < rows.length - 1; j++) {
      const A = rows[j],
        B = rows[j + 1];
      const n = A.length;
      for (let i = 0; i < (close ? n : n - 1); i++) this.quad(A[i], A[(i + 1) % n], B[(i + 1) % n], B[i]);
    }
  }
  /** Everything added inside fn is moved by this matrix. */
  at(matrix, fn) {
    const old = this.xf,
      e = matrix.elements;
    const own = {
      p: (q) => [
        e[0] * q[0] + e[4] * q[1] + e[8] * q[2] + e[12],
        e[1] * q[0] + e[5] * q[1] + e[9] * q[2] + e[13],
        e[2] * q[0] + e[6] * q[1] + e[10] * q[2] + e[14],
      ],
      n: (q) => [
        e[0] * q[0] + e[4] * q[1] + e[8] * q[2],
        e[1] * q[0] + e[5] * q[1] + e[9] * q[2],
        e[2] * q[0] + e[6] * q[1] + e[10] * q[2],
      ],
    };
    this.xf = old ? { p: (q) => old.p(own.p(q)), n: (q) => old.n(own.n(q)) } : own;
    fn(this);
    this.xf = old;
  }
  geometry({ full = true } = {}) {
    const g = new THREE.BufferGeometry(),
      f = (a, k) => new THREE.BufferAttribute(new Float32Array(a), k);
    g.setAttribute('position', f(this.p, 3));
    g.setAttribute('normal', f(this.n, 3));
    g.setAttribute('uv', f(this.t, 2));
    g.setAttribute('color', f(this.c, 3));
    if (full) {
      g.setAttribute(
        'aMat',
        new THREE.BufferAttribute(new Uint8Array(this.m.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255))), 4, true),
      );
      g.setAttribute('aLoc', f(this.l, 2));
    }
    g.setIndex(new THREE.BufferAttribute(this.count > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}
/** '#rrggbb' -> linear [r, g, b]; k makes it darker or lighter */
export function lin(hex, k = 1) {
  const c = new THREE.Color(hex);
  return [c.r * k, c.g * k, c.b * k];
}
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
