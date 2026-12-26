// surfaces.js: everything that is drawn by code instead of loaded: paper grain, cloth weave, wood, cutting mat, pencil, eraser.
import * as THREE from './engine.js';
import { makeMaterial, CASTS } from './softlight.js';
import { Builder, addBoard } from './bookmesh.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- small repeating textures ---------- */
// Smooth random hills that repeat: n x n numbers in 0..1, `cells` hills per side
function hills(n, cx, cy, rnd) {
  const g = Float32Array.from({ length: cx * cy }, rnd), out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const fy = (y / n) * cy, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty), a = (y0 % cy) * cx,
      b = ((y0 + 1) % cy) * cx;
    for (let x = 0; x < n; x++) {
      const fx = (x / n) * cx, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx), x1 = (x0 + 1) % cx;
      out[y * n + x] = lerp(lerp(g[a + x0], g[a + x1], sx), lerp(g[b + x0], g[b + x1], sx), sy);
    }
  }
  return out;
}
function dataTexture(data, n, aniso = 4) {
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}
/** R fine grain, G short fibres, B single random dots, A slow clouds. Average 0.5 in every channel. */
export function detailTexture(n = 256) {
  const rnd = random(7), d = new Uint8Array(n * n * 4);
  const g1 = hills(n, 128, 128, rnd), g2 = hills(n, 64, 64, rnd), g3 = hills(n, 24, 24, rnd), c1 = hills(n, 5, 5, rnd),
    c2 = hills(n, 11, 11, rnd);
  const fib = new Float32Array(n * n);
  for (let i = 0; i < 1500; i++) {
    let x = rnd() * n, y = rnd() * n, a = rnd() * 6.28;
    const len = 8 + rnd() * 26, k = (rnd() - 0.5) * 0.9, bend = (rnd() - 0.5) * 0.12;
    for (let s = 0; s < len; s++) {
      x += Math.cos(a);
      y += Math.sin(a);
      a += bend;
      fib[((((y | 0) % n) + n) % n) * n + ((((x | 0) % n) + n) % n)] += k * Math.sin((s / len) * Math.PI);
    }
  }
  for (let i = 0; i < n * n; i++) {
    d[i * 4] = 255 * clamp(0.5 + (g1[i] - 0.5) * 0.7 + (g2[i] - 0.5) * 0.4 + (g3[i] - 0.5) * 0.2, 0, 1);
    d[i * 4 + 1] = 255 * clamp(0.5 + fib[i] * 0.4, 0, 1);
    d[i * 4 + 2] = 255 * rnd();
    d[i * 4 + 3] = 255 * clamp(c1[i] * 0.6 + c2[i] * 0.4, 0, 1);
  }
  return dataTexture(d, n);
}
/** Book cloth: 16 x 16 threads. RG slope, B height */
export function weaveTexture(n = 128) {
  const rnd = random(21), h = new Float32Array(n * n), d = new Uint8Array(n * n * 4), th = 16, q = n / th;
  const warp = Array.from({ length: th }, () => 0.8 + rnd() * 0.4), weft = Array.from({ length: th }, () => 0.8 + rnd() * 0.4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = Math.floor(x / q), j = Math.floor(y / q), u = (x + 0.5) / q - i, v = (y + 0.5) / q - j, over = (i + j) % 2;
      const round = (a) => Math.sqrt(Math.max(0, 1 - (2 * a - 1) ** 2));
      h[y * n + x] = over
        ? round(u) * (0.55 + 0.45 * Math.sin(v * Math.PI)) * warp[i]
        : round(v) * (0.55 + 0.45 * Math.sin(u * Math.PI)) * weft[j];
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x, dx = h[y * n + ((x + 1) % n)] - h[y * n + ((x + n - 1) % n)],
        dy = h[((y + 1) % n) * n + x] - h[((y + n - 1) % n) * n + x];
      d[i * 4] = 255 * clamp(0.5 - dx * 0.8, 0, 1);
      d[i * 4 + 1] = 255 * clamp(0.5 - dy * 0.8, 0, 1);
      d[i * 4 + 2] = 255 * clamp(h[i] * 0.8, 0, 1);
      d[i * 4 + 3] = 255;
    }
  return dataTexture(d, n, 8);
}

/* ---------- wood ---------- */
const WOOD_BAKE = /* glsl */ `
varying vec2 vUv; uniform vec2 uCm;
float h1(float p) { p = fract(p * .1031); p *= p + 33.33; return fract(p * (p + p)); }
float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { return vn(p) * .5 + vn(p * 2.03 + 7.1) * .27 + vn(p * 4.1 + 3.7) * .15 + vn(p * 8.3 + 1.9) * .08; }
void main() {
  vec2 p = vUv * uCm;
  float wide = 14.5, k = floor(p.y / wide), s = h1(k + 3.7), y = p.y - (k + .5) * wide, x = p.x + s * 400.;
  // the rings of the tree, cut along the grain: long pointed arches
  float drift = (vn(vec2(x * .016, s * 90.)) - .5) * 7. + (fbm(vec2(x * .05, y * .22 + s * 50.)) - .5) * 3.2;
  float deep = 1.2 + 5.5 * vn(vec2(x * .021 + 11., s * 70.));
  float r = sqrt((y + drift) * (y + drift) + deep * deep) * 1.9 + (fbm(vec2(x * .22, y * 1.5)) - .5) * .5;
  float f = fract(r), late = smoothstep(.25, .93, f) * (1. - smoothstep(.93, 1., f)), year = h1(floor(r) + k * 31.);
  float fibre = fbm(vec2(x * .5, y * 16.)), fine = vn(vec2(x * 1.3, y * 48.));
  float pore = smoothstep(.70, .95, vn(vec2(x * .9 + s * 9., y * 30.))) * (.25 + .75 * late);
  vec3 light = vec3(.800, .560, .330), mid = vec3(.650, .405, .205), dark = vec3(.400, .215, .100);
  vec3 c = mix(light, mid, .25 + .62 * late * (.5 + .5 * year) + (fibre - .5) * .55);
  c = mix(c, dark, pore * .38 + smoothstep(.55, 1., late) * .13 * year);
  c *= 1. + (fine - .5) * .10 + (vn(vec2(x * .03, y * .1 + s * 20.)) - .5) * .20 + (s - .5) * .16;
  float seam = wide * .5 - abs(y);
  c *= mix(.30, 1., smoothstep(.02, .07, seam)) * mix(.90, 1., smoothstep(.05, .5, seam));
  gl_FragColor = vec4(c, .5 + (fibre - .5) * .6 - pore * .35 - late * .12);   // sRGB colour, height
}`;
/** Draws the wood once into a texture (`cmWide` x half that, 2:1). Call again after a lost context. */
export function bakeWood(renderer, target, w = 2048, cmWide = 96) {
  target ||= new THREE.WebGLRenderTarget(w, w / 2, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.MirroredRepeatWrapping,
    wrapT: THREE.MirroredRepeatWrapping,
    anisotropy: 8,
  });
  const m = new THREE.ShaderMaterial({
    uniforms: { uCm: { value: new THREE.Vector2(cmWide, cmWide / 2) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: WOOD_BAKE,
    depthTest: false,
    depthWrite: false,
  });
  const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m), cam = new THREE.Camera(), old = renderer.getRenderTarget();
  q.frustumCulled = false;
  renderer.setRenderTarget(target);
  renderer.render(q, cam);
  renderer.setRenderTarget(old);
  q.geometry.dispose();
  m.dispose();
  target.cm = cmWide;
  return target;
}
export function woodMaterial(light, target, detail) {
  return makeMaterial(light, {
    name: 'wood',
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 2000,
    uniforms: {
      uWood: { value: target.texture },
      uCm: { value: new THREE.Vector2(target.cm, target.cm / 2) },
      uTurn: { value: new THREE.Vector4(1, 0, 14, 9) },
      uTexel: { value: 1 / target.width },
    },
    onDesk: true,
    surface: /* glsl */ `
uniform sampler2D uWood; uniform vec2 uCm; uniform vec4 uTurn; uniform float uTexel;
void surface(inout Surf s) {
  vec2 q = vec2(uTurn.x * vWorld.x + uTurn.y * vWorld.z, uTurn.x * vWorld.z - uTurn.y * vWorld.x) + uTurn.zw;
  vec2 uv = q / uCm; vec4 t = texture(uWood, uv, -.4);
  float dy = texture(uWood, uv + vec2(0., uTexel * 2.), -.4).a - t.a;
  s.albedo = toLinear(t.rgb); s.n = normalize(vec3(0., 1., -dy * .55));
  s.ao = boxAo(vWorld); s.rough = .50 + (.5 - t.a) * .3; s.spec = .035;
}`,
  });
}

/* ---------- cutting mat ---------- */
export const MAT_EDGE = 1.15,
  MAT_THICK = 0.3; // cm from the edge of the mat to its grid
export function matMaterial(light, detail, nx, nz) {
  return makeMaterial(light, {
    name: 'cutting mat',
    uniforms: {
      uDetail: { value: detail },
      uCells: { value: new THREE.Vector2(nx, nz) },
      uMat: { value: new THREE.Color('#1d5c4d') },
      uPrint: { value: new THREE.Color('#bfe0cd') },
    },
    onDesk: true,
    surface: /* glsl */ `
uniform sampler2D uDetail; uniform vec2 uCells; uniform vec3 uMat, uPrint;
// a printed line at every whole number of x, w wide; thinner than a pixel it gets paler instead of thinner
vec2 rule(vec2 x, float w, vec2 f) {
  vec2 d = abs(fract(x - .5) - .5), k = max(vec2(w), f);
  return clamp((k * .5 + f * .5 - d) / f, 0., 1.) * w / k;
}
void surface(inout Surf s) {
  vec2 c = vUv * (uCells + ${(2 * MAT_EDGE).toFixed(2)}) - ${MAT_EDGE.toFixed(2)};   // cm from the first grid line
  c.y = uCells.y - c.y;
  vec2 f = fwidth(c) + 1e-5;
  vec4 a = texture(uDetail, c * .9), b = texture(uDetail, c * .037), g = texture(uDetail, c * .31);
  vec2 inside = clamp((min(c, uCells - c) + .012) / f + .5, 0., 1.); float in1 = inside.x * inside.y;
  vec2 one = rule(c, .022, f), five = rule(c / 5., .008, f / 5.);
  float line = max(max(one.x, one.y) * .34, max(five.x, five.y) * .72) * in1;
  // ruler: ticks grow outwards from the frame
  vec2 out2 = max(-c, c - uCells);
  vec2 mm = rule(c * 10., .16, f * 10.), hf = rule(c * 2., .034, f * 2.);
  vec2 len = vec2(.17) + .10 * step(.5, hf) + .12 * step(.5, one);
  vec2 tick = max(mm * .55, one) * step(0., out2.yx) * step(out2.yx, len.xy) * inside.xy;
  line = max(line, max(tick.x, tick.y) * .6);
  float worn = smoothstep(.35, .7, b.a) * .3 + .7 + (g.r - .5) * .5;
  s.albedo = uMat * (1. + (a.r - .5) * .22 + (b.a - .5) * .22);
  s.albedo = mix(s.albedo, uPrint, line * worn * .62);
  s.n = normalize(s.n + vec3(a.r - .5, 0., a.b - .5) * .10);
  s.ao = min(vAo, boxAo(vWorld)); s.rough = .58; s.spec = .03;
}`,
  });
}
// Numbers along the ruler and a few old knife marks: one mesh that floats a hair above the mat
export function matPrint(light, nx, nz, font) {
  const cw = 64, ch = 40, cols = 10, c = document.createElement('canvas');
  c.width = cw * cols;
  c.height = ch * 8;
  const x = c.getContext('2d');
  x.font = `600 27px ${font}`;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillStyle = '#fff';
  const most = Math.max(nx, nz);
  for (let i = 0; i <= Math.min(69, most); i++) x.fillText(i, ((i % cols) + 0.5) * cw, (Math.floor(i / cols) + 0.54) * ch);
  x.fillRect(0, ch * 7, cw, ch);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 8;
  const p = [], uv = [], a = [], idx = [], n = [];
  const quad = (cx, cz, dx, dz, hw, hh, u0, v0, u1, v1, al) => {
    // centre, direction of writing, half sizes
    const i = p.length / 3;
    for (const [s, t] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      p.push(cx + dx * s * hw - dz * t * hh, 0.006, cz + dz * s * hw + dx * t * hh);
      n.push(0, 1, 0);
      uv.push(s < 0 ? u0 : u1, t < 0 ? v1 : v0);
      a.push(al);
    }
    idx.push(i, i + 3, i + 1, i + 1, i + 3, i + 2);
  };
  const x0 = -nx / 2, z0 = -nz / 2, h = 0.22;
  const num = (i, cx, cz) => {
    const u = i % cols, v = Math.floor(i / cols);
    quad(cx, cz, 1, 0, (h * cw) / ch, h, u / cols, 1 - (v + 1) / 8, (u + 1) / cols, 1 - v / 8, 0.85);
  };
  for (let i = 0; i <= nx; i++) {
    num(i, x0 + i, z0 - 0.66);
    num(i, x0 + i, z0 + nz + 0.66);
  }
  for (let i = 0; i <= nz; i++) {
    num(i, x0 - 0.7, z0 + nz - i);
    num(i, x0 + nx + 0.7, z0 + nz - i);
  }
  const rnd = random(5);
  for (let i = 0; i < 46; i++) {
    const g = rnd() < 0.6 ? (rnd() < 0.5 ? 0 : Math.PI / 2) + (rnd() - 0.5) * 0.12 : rnd() * Math.PI,
      len = 1 + rnd() * rnd() * 11;
    quad(
      x0 + rnd() * nx,
      z0 + rnd() * nz,
      Math.cos(g),
      Math.sin(g),
      len / 2,
      0.01 + rnd() * 0.012,
      0.2 / cols,
      0.03,
      0.8 / cols,
      0.09,
      0.1 + rnd() * 0.16,
    );
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('ao', new THREE.Float32BufferAttribute(a, 1));
  g.setIndex(idx);
  const m = makeMaterial(light, {
    name: 'mat print',
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    uniforms: { uGlyphs: { value: tex }, uPrint: { value: new THREE.Color('#bfe0cd') } },
    onDesk: true,
    surface:
/* glsl */ `
uniform sampler2D uGlyphs; uniform vec3 uPrint;
void surface(inout Surf s) { s.albedo = uPrint; s.alpha = texture(uGlyphs, vUv, -.5).a * vAo; s.ao = boxAo(vWorld); }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'mat print';
  mesh.renderOrder = 2;
  mesh.texture = tex;
  return mesh;
}
/** The plate of the mat, nx x nz cells of 1 cm. Its middle is at x = z = 0 and its top at y = 0. */
export function matGeometry(nx, nz) {
  const b = new Builder(), w = nx + 2 * MAT_EDGE, d = nz + 2 * MAT_EDGE;
  addBoard(b, { w, h: MAT_THICK, d, r: 0.6, r2: 0.6, bevel: 0.07, x: -w / 2, y: -MAT_THICK, inside: 0 });
  return b.into();
}

/* ---------- pencil and eraser ---------- */
const THING = /* glsl */ `
varying vec4 vTint; uniform sampler2D uDetail, uLabel; uniform vec3 uLabelInk;
void surface(inout Surf s) {
  vec4 d = texture(uDetail, vWorld.xz * .9 + vWorld.y * .37), e = texture(uDetail, vWorld.xz * .13);
  float dull = 1. - vTint.a;
  s.albedo = vTint.rgb * (1. + (d.r - .5) * .30 * dull + (e.a - .5) * .12);
  if (vUv.x > 0.) s.albedo = mix(s.albedo, uLabelInk, texture(uLabel, vUv, -.5).a * .85);
  s.n = normalize(s.n + vec3(d.r - .5, d.g - .5, d.b - .5) * .16 * dull);
  s.rough = mix(.85, .32, vTint.a); s.spec = mix(.015, .045, vTint.a);
}`;
function thingMaterial(light, detail, label, ink) {
  return makeMaterial(light, {
    name: 'thing',
    surface: THING,
    vertexHead: 'attribute vec4 tint; varying vec4 vTint;',
    vertexBody: 'vTint = tint;',
    uniforms: { uDetail: { value: detail }, uLabel: { value: label }, uLabelInk: { value: new THREE.Color(ink) } },
  });
}
function meshFrom(rows, cols, at, mat, name) {
  // at(i, j) → [x, y, z, r, g, b, gloss, u, v]; normals come from the neighbours
  const p = new Float32Array(rows * cols * 3), t = new Float32Array(rows * cols * 4), uv = new Float32Array(rows * cols * 2),
    ao = new Float32Array(rows * cols).fill(1), idx = [];
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++) {
      const k = i * cols + j, a = at(i, j);
      p.set(a.slice(0, 3), k * 3);
      t.set(a.slice(3, 7), k * 4);
      uv.set([a[7] || 0, a[8] || 0], k * 2);
      ao[k] = a[9] ?? 1;
      if (i < rows - 1 && j < cols - 1) idx.push(k, k + 1, k + cols, k + 1, k + cols + 1, k + cols);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('tint', new THREE.BufferAttribute(t, 4));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('ao', new THREE.BufferAttribute(ao, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.attributes.normal; // close the seam between the first and the last column
  for (let i = 0; i < rows; i++) {
    const a = i * cols, b = a + cols - 1,
      v = new THREE.Vector3().fromBufferAttribute(n, a).add(new THREE.Vector3().fromBufferAttribute(n, b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  const m = new THREE.Mesh(g, mat);
  m.name = name;
  m.layers.enable(CASTS);
  return m;
}
const rgb = (hex) => new THREE.Color(hex).toArray();
const mixc = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));

/** Yellow six-sided pencil, 17.4 cm. Lies along x, point at x = 0, resting on y = 0. One mesh. */
export function makePencil(light, detail, { words = 'STUDY NOTES  ·  HB', font = 'sans-serif' } = {}) {
  const L = 17.4, F = 0.36, cone = 0.36 / 2.25, seg = 72, r0 = 0.07; // F: half the width across the flats
  const hexR = (a) => {
    const k = Math.PI / 3, q = (((a % k) + k) % k) - k / 2, flat = F / Math.cos(q);
    return Math.min(flat, F * 1.105 - 0.22 * Math.pow(Math.abs(q) / (k / 2), 6) * r0);
  };
  const yellow = rgb('#f6bb30'), wood = rgb('#e8c79a'), wood2 = rgb('#d8b081'), lead = rgb('#3a3c40'), metal = rgb('#c9c6bd'),
    dark = rgb('#8f8c84'), pink = rgb('#f08d92'), pink2 = rgb('#d8767c'), green = rgb('#1d5c4d');
  const wave = (a) => 0.09 * Math.sin(a * 3 + 1) + 0.05 * Math.sin(a * 7);
  // stations from the point to the end: [x, radius factor, colour, gloss]
  const S = [];
  S.push((a) => [0, 0.012, lead, 0.5]);
  S.push((a) => [0.06, 0.03, lead, 0.5]);
  S.push((a) => [0.52, 0.52 * cone, lead, 0.45]);
  S.push((a) => [0.545 + wave(a) * 0.05, (0.545 + wave(a) * 0.05) * cone, wood2, 0.05]);
  for (let i = 1; i <= 5; i++)
    S.push((a) => {
      const xb = hexR(a) / cone, x = lerp(0.56, xb - 0.02, i / 5);
      return [x, x * cone, mixc(wood, wood2, 0.5 + 0.5 * Math.sin(a * 9 + i)), 0.05];
    });
  S.push((a) => {
    const x = hexR(a) / cone;
    return [x, hexR(a) - 0.002, mixc(yellow, rgb('#a87410'), 0.35), 0.5];
  });
  S.push((a) => {
    const x = hexR(a) / cone + 0.03;
    return [x, hexR(a), yellow, 0.75];
  });
  for (let i = 0; i <= 10; i++) S.push((a) => [lerp(3.0, L - 1.95, i / 10), hexR(a), yellow, 0.8]);
  S.push((a) => [L - 1.93, hexR(a), green, 0.7]);
  S.push((a) => [L - 1.62, hexR(a), green, 0.7]);
  const f0 = L - 1.6;
  for (let i = 0; i <= 26; i++)
    S.push((a) => {
      const q = i / 26, rib = (q > 0.16 && q < 0.42) || (q > 0.6 && q < 0.86) ? 0.5 + 0.5 * Math.cos((q - 0.16) * 92) : 1;
      return [f0 + q * 1.0, 0.372 + 0.022 * rib, mixc(dark, metal, 0.25 + 0.75 * rib), 0.9];
    });
  for (let i = 0; i <= 8; i++)
    S.push((a) => {
      const q = i / 8, w = 0.035 * Math.sin(a + 0.8);
      return [
        f0 + 1.0 + 0.62 * Math.sin((q * Math.PI) / 2) + w * q,
        Math.max(0.004, 0.365 * Math.pow(Math.cos((q * Math.PI) / 2), 0.42)),
        mixc(pink, pink2, smooth(0.6, 1, q) * 0.7),
        0.0,
      ];
    });
  // words along the upper face
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 64;
  const x = c.getContext('2d');
  x.font = `700 40px ${font}`;
  x.textBaseline = 'middle';
  x.fillStyle = '#fff';
  x.letterSpacing = '3px';
  x.fillText(words, 40, 34);
  const label = new THREE.CanvasTexture(c);
  label.colorSpace = THREE.NoColorSpace;
  label.anisotropy = 8;
  const face = Math.PI / 6;
  const m = meshFrom(
    S.length,
    seg + 1,
    (i, j) => {
      const a = (j / seg) * Math.PI * 2, [px, r, col, gloss] = S[i](a);
      // turn so that one flat lies on the desk and one faces up
      const y = Math.cos(a) * r, z = Math.sin(a) * r,
        up = Math.abs(((a + Math.PI) % (2 * Math.PI)) - Math.PI) < face * 1.01 && gloss === 0.8;
      const u = up ? (px - 3.0) / 12.4 : 0, v = up ? 0.5 - z / (F * 1.16) : 0;
      return [px, y + F, z, ...col, gloss, up ? Math.max(u, 1e-3) : 0, v, 0.6 + 0.4 * clamp((y + F) / F, 0, 1)];
    },
    thingMaterial(light, detail, label, '#14463b'),
    'pencil',
  );
  m.texture = label;
  m.box = { w: L, d: 2 * F, h: 2 * F, cx: L / 2 };
  return m;
}

/** Pink rubber, 4 x 1.7 x 0.9 cm, slanted ends, one corner rubbed off. Centre at x = z = 0, resting on y = 0. */
export function makeEraser(light, detail) {
  const A = 2.35, B = 1.0, C = 0.55, size = 0.84, rows = 40, cols = 72, pink = rgb('#f2989b'), deep = rgb('#d9747b'),
    soot = rgb('#8d6a70'), rnd = random(3);
  const bumps = Array.from({ length: 12 }, () => [rnd() * 6, rnd() * 6, rnd() * 6, (rnd() - 0.5) * 0.02]);
  const se = (c, p) => Math.sign(c) * Math.pow(Math.abs(c), p);
  const m = meshFrom(
    rows,
    cols + 1,
    (i, j) => {
      const v = (i / (rows - 1) - 0.5) * Math.PI, u = (j / cols) * Math.PI * 2;
      const cv = se(Math.cos(v), 0.24), sv = se(Math.sin(v), 0.24);
      let x = A * cv * se(Math.cos(u), 0.2), z = -B * cv * se(Math.sin(u), 0.2), y = C * sv;
      x += y * 0.62; // slanted ends
      const w = smooth(0.9, 3.3, x * 0.8 + z * 0.9 + y * 0.5); // the corner that has done the work
      x -= w * 0.5;
      z -= w * 0.3;
      y -= w * y * 0.22;
      let q = 0;
      for (const [a, b, c, k] of bumps) q += k * Math.sin(a * x + b * z + c * y);
      const col = mixc(mixc(pink, deep, smooth(0.2, 1, Math.abs(sv) < 0.98 ? 0.35 : 0)), soot, w * 0.35);
      return [x + q, y + C + q * 0.5, z + q, ...col, 0.04, 0, 0, 0.62 + 0.38 * smooth(-C, C * 0.2, y)];
    },
    thingMaterial(light, detail, null, '#000'),
    'eraser',
  );
  m.geometry.scale(size, size, size);
  m.box = { w: 2 * (A + C * 0.62) * size, d: 2 * B * size, h: 2 * C * size, cx: 0 };
  return m;
}
