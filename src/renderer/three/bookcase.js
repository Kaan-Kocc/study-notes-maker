/* bookcase.js - the wooden bookcase: frame, planks, back boards. One mesh, one texture, one draw call.
 *
 * API
 *   bakeWood(renderer, { size })      -> texture   draws the wood once on the GPU (8 boards, 10.24 x 1.28 units each, repeats)
 *   createBookcase({ look, wood })    -> bookcase
 *     bookcase.group                  put this into the scene; its origin is the middle of the first ceiling
 *     bookcase.build({ innerW, rows })          (re)builds the case for this inside width and number of shelves
 *     bookcase.floorY(row)            height a book stands on
 *     bookcase.height                 { top, bottom } of the whole piece, for the page height and the camera
 *     bookcase.setNight(0..1), bookcase.dispose()
 *   layoutShelves(items, innerW)      -> rows      the same filling rules as the flat buildBookcase()
 */
import * as THREE from './engine.js';
import { ROW, PLANK, DEPTH, POST, LIP } from './look.js';

/* ---------- wood, drawn by the graphics chip once ---------- */
const BOARD_L = 10.24,
  BOARD_W = 1.28,
  BOARDS = 8;
const WOOD_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
float h1( float p ) { p = fract( p * .1031 ); p *= p + 33.33; p *= p + p; return fract( p ); }
float h2( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * .1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
// value noise that repeats after per cells along the board
float vn( vec2 p, float per ) {
  vec2 i = floor( p ), f = fract( p ); f = f * f * f * ( f * ( f * 6. - 15. ) + 10. );
  float a = mod( i.x, per ), b = mod( i.x + 1., per );
  float low = mix( h2( vec2( a, i.y ) ), h2( vec2( b, i.y ) ), f.x );
  float high = mix( h2( vec2( a, i.y + 1. ) ), h2( vec2( b, i.y + 1. ) ), f.x );
  return mix( low, high, f.y );
}
// n cells along the whole board, fy cells per unit across
float N( vec2 p, float n, float fy, float seed ) { return vn( vec2( p.x / ${BOARD_L.toFixed(2)} * n, p.y * fy + seed * 37.7 ), n ); }
void main() {
  float vv = vUv.y * ${BOARDS.toFixed(1)};
  float b = floor( vv );                                   // which board
  vec2 p = vec2( vUv.x * ${BOARD_L.toFixed(2)}, fract( vv ) * ${BOARD_W.toFixed(2)} );
  float s1 = h1( b * 7.13 + 1.7 ), s2 = h1( b * 3.71 + 5.2 ), s3 = h1( b * 9.17 + 2.4 );
  // the growth rings: cylinders around a wavy heart that runs along the board, cut by its surface
  float across = p.y - mix( .25, 1.0, s1 );
  across += .16 * ( N( p, 4., .9, b + 1. ) - .5 ) + .05 * ( N( p, 13., 2.2, b + 2. ) - .5 );
  // two small knots push the grain aside
  float knot = 0.;
  if ( mod( b, 3. ) < .5 ) {
    vec2 k = vec2( mix( 2.2, 7.6, s2 ), mix( .35, .9, s3 ) );
    vec2 d = ( p - k ) * vec2( .42, 1. );
    float r = length( d );
    across += .13 * exp( - r * r * 42. ) * ( p.y > k.y ? 1. : -1. ) * smoothstep( 0., .05, abs( d.y ) );
    knot = exp( - r * r * 900. );
  }
  float cut = mix( .16, .62, s2 ) + .55 * ( N( p, 3., .01, b + 3. ) - .5 ) + .10 * ( N( p, 9., .01, b + 4. ) - .5 );
  float r = sqrt( across * across + cut * cut * .55 );
  r += .012 * ( N( p, 40., 9., b + 5. ) - .5 );
  float t = r * mix( 11., 17., s3 );
  t += .5 * ( vn( vec2( t * .8, b ), 1000. ) - .5 );       // years are not all the same
  float f = fract( t ), year = floor( t );
  float late = smoothstep( .12, .90, f ) * ( 1. - smoothstep( .93, 1., f ) );
  late *= mix( .30, 1., h1( year * 1.37 + b * 11. ) );
  // fibres and pores run along the board
  float fib = .50 * N( p, 11., 58., b + 6. ) + .32 * N( p, 30., 125., b + 7. ) + .18 * N( p, 70., 230., b + 8. );
  float por = smoothstep( .69, .84, N( p, 92., 150., b + 9. ) ) * mix( 1., .35, late );
  por += .5 * smoothstep( .72, .86, N( p, 60., 90., b + 10. ) );
  float cloud = N( p, 6., 1.7, b + 11. ) * .6 + N( p, 17., 4., b + 12. ) * .4;
  float tone = .67 - .33 * late + .42 * ( fib - .5 ) - .17 * por + .22 * ( cloud - .5 ) - .55 * knot;
  float high = .5 + .30 * ( fib - .5 ) - .34 * por - .10 * late;
  gl_FragColor = vec4( clamp( tone, 0., 1. ), clamp( high, 0., 1. ), cloud, 1. );
}`;
export function bakeWood(renderer, { size = 2048 } = {}) {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
  });
  const m = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0., 1. ); }',
    fragmentShader: WOOD_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
  q.frustumCulled = false;
  const old = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(q, new THREE.Camera());
  renderer.setRenderTarget(old);
  m.dispose();
  q.geometry.dispose();
  rt.texture.userData.target = rt;
  return rt.texture;
}

/* ---------- building blocks ---------- */
class Sink {
  constructor() {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = [];
    this.i = [];
  }
  get count() {
    return this.p.length / 3;
  }
  vert(x, y, z, nx, ny, nz, u, v, c) {
    this.p.push(x, y, z);
    this.n.push(nx, ny, nz);
    this.uv.push(u, v);
    this.c.push(c[0], c[1], c[2]);
    return this.count - 1;
  }
  quad(a, b, c, d) {
    this.i.push(a, b, c, a, c, d);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    return g;
  }
}
/** A board with soft edges. grain: 'x' (lying) or 'y' (standing). The grain wraps around the edges like in solid wood. */
function board(s, { x0, x1, y0, y1, z0, z1, r = 0.03, grain = 'x', wood = 0, along = 0, tint = [1, 1, 1], seg = 3, back = false }) {
  const lo = [x0, y0, z0],
    hi = [x1, y1, z1];
  const L = grain === 'x' ? 0 : 1,
    A = grain === 'x' ? 1 : 0; // L: along the grain, A: across it on the front face
  const uvOf = (p, face) => {
    // unrolled around the board: far side, front, near side
    let a;
    if (face === 'front') a = p[A] - lo[A];
    else if (face === 'lo') a = -(hi[2] - p[2]);
    else if (face === 'hi') a = hi[A] - lo[A] + (hi[2] - p[2]);
    else a = p[A] - lo[A];
    return [(p[L] + along) / BOARD_L, (wood + 0.15 + a / BOARD_W) / BOARDS];
  };
  // every face is a small grid whose outer lines are bent over the edge
  const steps = (a, b) => {
    const o = [];
    for (let k = 0; k <= seg; k++) o.push([a, 1 - k / seg, -1]);
    for (let k = 0; k <= seg; k++) o.push([b, k / seg, 1]);
    return o;
  };
  const face = (ax, ay, az, sign, name) => {
    const gx = steps(lo[ax], hi[ax]),
      gy = steps(lo[ay], hi[ay]);
    const id = [];
    for (const [py, ky, sy] of gy)
      for (const [px, kx, sx] of gx) {
        const d = [0, 0, 0];
        const q = Math.PI / 4;
        d[ax] = sx * Math.tan(kx * q);
        d[ay] = sy * Math.tan(ky * q);
        d[az] = sign;
        const len = Math.hypot(...d);
        const n = d.map((v) => v / len);
        const p = [0, 0, 0];
        p[ax] = px - sx * r + n[ax] * r;
        p[ay] = py - sy * r + n[ay] * r;
        p[az] = (sign > 0 ? hi[az] : lo[az]) - sign * r + n[az] * r;
        const [u, v] = uvOf(p, name);
        id.push(s.vert(p[0], p[1], p[2], n[0], n[1], n[2], u, v, tint));
      }
    const W = gx.length;
    const flip = (ax === 0 && ay === 1 ? 1 : ax === 2 && ay === 1 ? -1 : -1) * sign; // keep the outside in front
    for (let j = 0; j < gy.length - 1; j++)
      for (let i = 0; i < W - 1; i++) {
        const a = id[j * W + i],
          b = id[j * W + i + 1],
          c = id[(j + 1) * W + i + 1],
          e = id[(j + 1) * W + i];
        if (flip > 0) s.quad(a, b, c, e);
        else s.quad(a, e, c, b);
      }
  };
  face(0, 1, 2, 1, 'front');
  if (back) face(0, 1, 2, -1, 'front');
  face(2, 1, 0, 1, A === 0 ? 'hi' : 'front');
  face(2, 1, 0, -1, A === 0 ? 'lo' : 'front');
  face(0, 2, 1, 1, A === 1 ? 'hi' : 'front');
  face(0, 2, 1, -1, A === 1 ? 'lo' : 'front');
}
const rnd = (a) => {
  const x = Math.sin(a * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/* ---------- the bookcase ---------- */
export function createBookcase({ look, wood }) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0, vertexColors: true });
  const wu = {
    woodMap: { value: wood },
    uLo: { value: new THREE.Color('#74492a') },
    uMid: { value: new THREE.Color('#b5834f') },
    uHi: { value: new THREE.Color('#d8b382') },
  };
  look.apply(mat, {
    key: 'wood',
    extra(s) {
      Object.assign(s.uniforms, wu);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vWood;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWood = uv;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vWood; uniform sampler2D woodMap; uniform vec3 uLo, uMid, uHi;',
        )
        .replace(
          '#include <color_fragment>',
          `vec4 wd = texture2D( woodMap, vWood );
  vec3 wc = wd.r < 0.5 ? mix( uLo, uMid, wd.r * 2.0 ) : mix( uMid, uHi, wd.r * 2.0 - 1.0 );
  wc *= mix( vec3( 1.03, 0.98, 0.93 ), vec3( 0.98, 1.0, 1.02 ), wd.b );
  diffuseColor.rgb = wc * vColor.rgb;`,
        )
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness + ( 0.5 - wd.g ) * 0.5;')
        .replace(
          '#include <normal_fragment_maps>',
          `{ // fine relief of pores and fibres
    vec2 dx = dFdx( vWood ), dy = dFdy( vWood );
    float h0 = wd.g; float hx = texture2D( woodMap, vWood + dx ).g - h0, hy = texture2D( woodMap, vWood + dy ).g - h0;
    vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
    vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx ); float det = dot( sx, r1 );
    normal = normalize( abs( det ) * normal - sign( det ) * ( hx * r1 + hy * r2 ) * 0.012 );
  }`,
        );
    },
  });
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mat.shadowSide = THREE.FrontSide;
  group.add(mesh);
  const api = {
    group,
    mesh,
    material: mat,
    height: { top: 0, bottom: 0 },
    innerW: 0,
    rows: 0,
    floorY: (row) => -row * ROW - (ROW - PLANK),
    build({ innerW, rows }) {
      api.innerW = innerW;
      api.rows = rows;
      const s = new Sink();
      const h = innerW / 2,
        o = h + POST;
      const bottom = -rows * ROW;
      const T = (k, base = 1) => {
        const l = base * (0.95 + 0.1 * rnd(k));
        const w = 0.03 * (rnd(k + 9) - 0.5);
        return [l * (1 + w), l, l * (1 - w)];
      };
      // back boards: 120 px each like in the flat version, from the middle outwards, with a small v-shaped joint
      const n = Math.round(innerW / 1.2),
        bw = innerW / n;
      for (let i = 0; i < n; i++) {
        const a = -h + i * bw,
          b = a + bw,
          v = 0.022,
          z = -DEPTH;
        const t = T(i + 40, 0.8),
          dark = t.map((c) => c * 0.45);
        const wd = Math.floor(rnd(i * 3.3 + 1) * BOARDS),
          up = rnd(i * 5.1 + 2) * BOARD_L,
          dir = rnd(i + 77) < 0.5 ? 1 : -1;
        const U = (y) => (dir * y + up) / BOARD_L,
          V = (x) => (wd + 0.03 + ((x - a) / bw) * 0.9) / BOARDS;
        const col = (x, zz, nx, c) => [
          s.vert(x, 0.05, zz, nx, 0, Math.sqrt(1 - nx * nx), U(0.05), V(x), c),
          s.vert(x, bottom, zz, nx, 0, Math.sqrt(1 - nx * nx), U(bottom), V(x), c),
        ];
        const A = col(a, z - v, -0.5, dark),
          B = col(a + v, z, -0.12, t),
          C = col(b - v, z, 0.12, t),
          D = col(b, z - v, 0.5, dark);
        for (const [p, q] of [
          [A, B],
          [B, C],
          [C, D],
        ])
          s.quad(p[0], p[1], q[1], q[0]);
      }
      // sides
      for (const side of [-1, 1])
        board(s, {
          x0: side < 0 ? -o : h,
          x1: side < 0 ? -h : o,
          y0: bottom - 0.02,
          y1: 0.13,
          z0: -DEPTH - 0.05,
          z1: 0,
          r: 0.028,
          grain: 'y',
          wood: side < 0 ? 1.2 : 4.3,
          along: side * 2.1,
          tint: T(side + 5, 0.98),
        });
      // top board under the crown, then the crown with a small step below it
      board(s, {
        x0: -h - 0.02,
        x1: h + 0.02,
        y0: 0,
        y1: 0.13,
        z0: -DEPTH - 0.05,
        z1: -0.004,
        r: 0.02,
        wood: 6.1,
        along: 1.3,
        tint: T(3, 0.92),
      });
      board(s, {
        x0: -o - 0.045,
        x1: o + 0.045,
        y0: 0.1,
        y1: 0.18,
        z0: -DEPTH - 0.05,
        z1: 0.075,
        r: 0.035,
        wood: 2.4,
        along: 3.1,
        tint: T(4, 0.93),
      });
      board(s, {
        x0: -o - 0.12,
        x1: o + 0.12,
        y0: 0.165,
        y1: 0.36,
        z0: -DEPTH - 0.06,
        z1: 0.17,
        r: 0.07,
        seg: 5,
        wood: 0.1,
        along: 0.4,
        tint: T(5, 1.05),
      });
      // planks: the front edge stands out a little and laps over the posts
      for (let r = 0; r < rows; r++) {
        const y1 = -r * ROW - (ROW - PLANK),
          y0 = y1 - PLANK;
        board(s, {
          x0: -h - 0.07,
          x1: h + 0.07,
          y0,
          y1,
          z0: -DEPTH,
          z1: LIP,
          r: 0.055,
          seg: 5,
          wood: [3.05, 5.2, 7.1, 1.4][r % 4],
          along: rnd(r + 12) * BOARD_L,
          tint: T(r + 20, 1.04),
        });
      }
      // plinth
      board(s, {
        x0: -o - 0.05,
        x1: o + 0.05,
        y0: bottom - 0.3,
        y1: bottom + 0.005,
        z0: -DEPTH - 0.05,
        z1: 0.085,
        r: 0.035,
        wood: 5.6,
        along: 6.2,
        tint: T(6, 0.96),
      });
      mesh.geometry.dispose();
      mesh.geometry = s.geometry();
      api.height = { top: 0.36, bottom: bottom - 0.3 };
      return api;
    },
    setNight(t) {
      const k = 1 - 0.18 * t;
      mat.color.setRGB(k, k, k);
    },
    dispose() {
      mesh.geometry.dispose();
      mat.dispose();
    },
  };
  return api;
}

/* ---------- which book stands where ---------- */
export const DECOR_W = { plant: 0.78, cactus: 0.58, pencils: 0.56, clock: 0.64, stack: 1.12, polaroid: 0.74, globe: 0.66 };
const DECOR_ORDER = ['plant', 'stack', 'pencils', 'polaroid', 'cactus', 'clock', 'globe'];
/** items: [{ kind: 'face'|'spine'|'add', w, h }] in units. Fills rows like buildBookcase() in covers.js. */
export function layoutShelves(items, innerW, minRows = 2) {
  const room = innerW - 0.28;
  const rows = [];
  let cur;
  const next = () => {
    const r = rows.length,
      decor = DECOR_ORDER[(r * 3 + 1) % DECOR_ORDER.length];
    cur = { items: [], used: 0, decor, bookend: r % 2 === 0, reserve: DECOR_W[decor] + 0.16 + (r % 2 === 0 ? 0.22 : 0) };
    rows.push(cur);
  };
  next();
  for (const it of items) {
    if (cur.items.length && cur.used + it.w > room - cur.reserve) next();
    cur.items.push(it);
    cur.used += it.w;
  }
  while (rows.length < minRows) next();
  rows.forEach((row, r) => {
    if (!row.items.length) {
      row.decor2 = DECOR_ORDER[(r * 3 + 4) % DECOR_ORDER.length];
      row.bookend = false;
    }
  });
  return rows;
}
