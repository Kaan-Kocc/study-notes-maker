// softlight.js: the light on the desk and the one small shader that everything there is drawn with.
//
//   const light = new SoftLight({ mapSize })     key light (a window by day, a lamp at night) plus sky light
//   light.set(DAY | NIGHT | mixLight(DAY, NIGHT, t))
//   light.render(renderer, scene)                draws the shadow map: every mesh on layer CASTS
//   makeMaterial(light, { surface, ... })        a material lit by it; `surface` is GLSL that fills a Surf
//
// Why not three's own lights and materials: the shadow has to be soft like a window's but sharp where things touch,
// paper has to let light through, and white paper must stay white. The shader writes sRGB itself, so a picture looks
// the same on the canvas and in a render target. All sizes are in centimetres.
import * as THREE from './engine.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
// colours are given as they would look in CSS, brightness as a plain factor
const col = (hex, k = 1) => new THREE.Color(hex).multiplyScalar(k);

/** Light settings. `key` and `sky` are what a white sheet lying flat receives: together about 1. */
export const DAY = {
  pos: V(-150, 190, -120), target: V(0, 0, 0), radius: 26, cone: [30, 34],
  key: col('#fff3e2', 0.60), sky: col('#f4f5fd', 0.42), side: col('#e6eeff', 0.10), ground: col('#c9a27a', 0.16),
};
export const NIGHT = {
  pos: V(-17, 70, -34), target: V(0, 0, 0), radius: 4.2, cone: [9, 27],
  key: col('#ffebd2', 0.94), sky: col('#8f9ac4', 0.075), side: col('#ffb870', 0.015), ground: col('#8a5a34', 0.02),
};
export function mixLight(a, b, t) {
  const n = (x, y) => x + (y - x) * t;
  const c = (k) => a[k].clone().lerp(b[k], t);
  return {
    pos: c('pos'), target: c('target'), radius: n(a.radius, b.radius), cone: [n(a.cone[0], b.cone[0]), n(a.cone[1], b.cone[1])],
    key: c('key'), sky: c('sky'), side: c('side'), ground: c('ground'),
  };
}

export const CASTS = 1;      // layer of the things that throw a shadow
export const MAX_BOXES = 5;
const REACH = 20;            // cm: how far a shadow is looked for above a point

export class SoftLight {
  constructor({ mapSize = 2048 } = {}) {
    this.camera = new THREE.PerspectiveCamera(30, 1, 10, 400);
    this.camera.layers.set(CASTS);
    this.depth = new THREE.ShaderMaterial({
      name: 'shadow', side: THREE.DoubleSide, colorWrite: false,
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(1.); }',
    });
    this.field = 36;         // cm around the target that must be inside the shadow map
    const boxes = (...v) => ({ value: Array.from({ length: MAX_BOXES }, () => new THREE.Vector4(...v)) });
    this.uniforms = {
      uKeyPos: { value: V(0, 1, 0) }, uKeyDir: { value: V(0, -1, 0) }, uKeyColor: { value: new THREE.Color() },
      uKeyCone: { value: new THREE.Vector2() }, uKeySize: { value: 10 },
      uSky: { value: new THREE.Color() }, uSide: { value: new THREE.Color() }, uGround: { value: new THREE.Color() },
      uSideDir: { value: V(-0.7, 0.3, -0.6).normalize() },
      uShadowMap: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() }, uShadowView: { value: new THREE.Matrix3() },
      uShadow: { value: new THREE.Vector4(1, 100, 1, REACH) }, uShadowOn: { value: 1 },
      uPhase: { value: 0 }, uTaps: { value: new THREE.Vector2(10, 16) },
      uBoxA: boxes(0, 0, 0, 0), uBoxB: boxes(1, 0, 0, 0), uBoxCount: { value: 0 },
    };
    this.setMap(mapSize);
    this.set(DAY);
  }

  /** Size of the shadow map in pixels. 0: no map, the things on the desk get a painted shadow instead. */
  setMap(size) {
    if (this.size === size) return;
    this.size = size;
    this.#freeMap();
    const n = size || 1;
    // the colours of the map are never used, so one byte per pixel is enough for them
    const map = new THREE.WebGLRenderTarget(n, n, {
      format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
    });
    map.depthTexture = new THREE.DepthTexture(n, n, THREE.UnsignedIntType);
    map.depthTexture.minFilter = map.depthTexture.magFilter = THREE.NearestFilter;
    this.map = map;
    this.uniforms.uShadowMap.value = map.depthTexture;
    this.uniforms.uShadowOn.value = size ? 1 : 0;
  }
  #freeMap() { if (this.map) { this.map.depthTexture.dispose(); this.map.dispose(); this.map = null; } }

  /** Everything within this many cm of the middle of the desk has to be in the shadow map. */
  setField(cm) { this.field = cm; this.set(this.now); }

  /** Where the light stands and what it gives. x: how far it is moved along the desk, so that a lamp shines on the book. */
  set(s, x = this.x || 0) {
    const u = this.uniforms, cam = this.camera, d = s.pos.distanceTo(s.target);
    this.now = s; this.x = x;
    cam.position.copy(s.pos).setX(s.pos.x + x);
    cam.lookAt(s.target.x + x, s.target.y, s.target.z);
    cam.fov = 2 * Math.atan(this.field / d) * 180 / Math.PI;
    cam.near = Math.max(4, d - this.field - 26);
    cam.far = d + this.field + 12;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    u.uShadowMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    u.uShadowView.value.setFromMatrix4(cam.matrixWorldInverse);
    u.uShadow.value.set(cam.near, cam.far, 2 * this.field / d, REACH);
    u.uKeyPos.value.copy(cam.position);
    u.uKeyDir.value.copy(s.target).sub(s.pos).normalize();
    // `key` is the light on a flat sheet at the target, so divide out the angle and the distance
    u.uKeyColor.value.copy(s.key).multiplyScalar(d * d / -u.uKeyDir.value.y);
    const rad = Math.PI / 180;   // degrees from the middle of the beam: full light up to cone[0], none beyond cone[1]
    u.uKeyCone.value.set(Math.cos(s.cone[1] * rad), Math.cos(s.cone[0] * rad));
    u.uKeySize.value = s.radius;
    u.uSky.value.copy(s.sky); u.uSide.value.copy(s.side); u.uGround.value.copy(s.ground);
  }

  /** Draws the shadow map. Needed only after something moved. */
  render(renderer, scene) {
    if (!this.size) return;
    const target = renderer.getRenderTarget();
    scene.overrideMaterial = this.depth;
    renderer.setRenderTarget(this.map);
    renderer.render(scene, this.camera);
    scene.overrideMaterial = null;
    renderer.setRenderTarget(target);
  }

  /** Things that stand on the desk, as boxes { x, z, w, d, h, turn, r }: they take away sky light around their feet. */
  setBoxes(list) {
    const u = this.uniforms;
    u.uBoxCount.value = Math.min(list.length, MAX_BOXES);
    list.slice(0, MAX_BOXES).forEach((b, i) => {
      u.uBoxA.value[i].set(b.x, b.z, b.w / 2, b.d / 2);
      u.uBoxB.value[i].set(Math.cos(b.turn || 0), Math.sin(b.turn || 0), b.h, b.r || 0);
    });
  }

  dispose() { this.#freeMap(); this.depth.dispose(); }
}

const VERT = (head, body) => /* glsl */`
attribute float ao;
varying vec3 vWorld; varying vec3 vN; varying vec2 vUv; varying float vAo;
${head}
void main() {
  vec3 p = position, n = normal; vec2 st = uv; float shade = ao;
  ${body}
  vec4 w = modelMatrix * vec4(p, 1.);
  vWorld = w.xyz; vN = mat3(modelMatrix) * n; vUv = st; vAo = shade;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const LIGHT_GLSL = /* glsl */`
varying vec3 vWorld; varying vec3 vN; varying vec2 vUv; varying float vAo;
uniform vec3 uKeyPos, uKeyDir, uKeyColor, uSky, uSide, uSideDir, uGround; uniform vec2 uKeyCone;
uniform highp sampler2D uShadowMap; uniform mat4 uShadowMatrix; uniform mat3 uShadowView;
uniform vec4 uShadow; uniform float uKeySize, uPhase, uShadowOn, uLet; uniform vec2 uTaps;
uniform vec4 uBoxA[${MAX_BOXES}]; uniform vec4 uBoxB[${MAX_BOXES}]; uniform int uBoxCount;

struct Surf {
  vec3 albedo;        // linear colour
  vec3 n;             // world normal, facing the eye
  float ao;           // how much of the sky it sees
  float rough, spec;  // width of the shine, strength at a right angle (0 = none)
  vec3 through;       // colour of light that comes through from behind (0 = none)
  float alpha;
};

vec3 toLinear(vec3 c) {
  return mix(pow(c * .9478672986 + .0521327014, vec3(2.4)), c * .0773993808, vec3(lessThanEqual(c, vec3(.04045))));
}
vec3 toSRGB(vec3 c) { return mix(pow(c, vec3(.41666)) * 1.055 - .055, c * 12.92, vec3(lessThanEqual(c, vec3(.0031308)))); }

// Interleaved gradient noise (Jimenez 2014): turns the sample pattern a little for every pixel and every pass
float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
vec2 spiral(float i, float n, float a) { float r = sqrt((i + .5) / n), t = i * 2.399963 + a; return vec2(cos(t), sin(t)) * r; }
// depth buffer to distance from the lamp
float cm(float d) { return uShadow.x * uShadow.y / (uShadow.y - d * (uShadow.y - uShadow.x)); }

// distance of a point of the desk from a box, 0 inside
float boxAway(int i, vec2 at) {
  vec4 a = uBoxA[i], b = uBoxB[i];
  vec2 q = at - a.xy; q = vec2(b.x * q.x + b.y * q.y, -b.y * q.x + b.x * q.y);
  vec2 e = abs(q) - a.zw + b.w;
  return max(length(max(e, 0.)) + min(max(e.x, e.y), 0.) - b.w, 0.);
}
// sky light left at a point of the desk, next to the boxes given with setBoxes()
float boxAo(vec3 w) {
  float v = 1.;
  for (int i = 0; i < ${MAX_BOXES}; i++) {
    if (i >= uBoxCount) break;
    float d = boxAway(i, w.xz), h = max(uBoxB[i].z - w.y, 0.);
    v *= 1. - .5 * (1. - d / sqrt(d * d + h * h + 1e-4));   // sky hidden by a wall of height h, d away
  }
  return v;
}
// a painted shadow for weak graphics chips: how close the way to the lamp comes to a box
float boxShade(vec3 w) {
  vec3 l = uKeyPos - w; float v = 1.;
  for (int i = 0; i < ${MAX_BOXES}; i++) {
    if (i >= uBoxCount) break;
    float h = uBoxB[i].z - w.y; if (h < .02) continue;
    vec2 s = l.xz / l.y * h; float d = 9.;
    for (float k = .2; k < 1.1; k += .2) d = min(d, boxAway(i, w.xz + s * k));
    v = min(v, mix(.1, 1., smoothstep(0., .25 + .3 * h, d)));
  }
  return v;
}

// How much of the lamp (a disc of uKeySize cm) this point sees. First look for what stands between,
// then blur by its height: sharp where things touch, soft where they are far apart.
float keyVisible(vec3 world, vec3 n) {
#ifdef ON_DESK
  if (uShadowOn < .5) return boxShade(world);
#else
  if (uShadowOn < .5) return 1.;
#endif
  vec4 c = uShadowMatrix * vec4(world, 1.);
  vec3 p = c.xyz / c.w;
  if (p.x < 0. || p.y < 0. || p.x > 1. || p.y > 1.) return 1.;
  float zr = cm(p.z), wide = uShadow.z * zr;
  vec3 ln = uShadowView * n;
  vec2 slope = ln.xy / max(ln.z, .15);          // the surface itself falls away by this much per cm
  float texel = wide / float(textureSize(uShadowMap, 0).x);
  float bias = .035 + texel * 1.2;
  float reach = uKeySize * uShadow.w / max(zr - uShadow.w, 1.);
  float turn = fract(grain(gl_FragCoord.xy) + uPhase) * 6.2831853;
  float sum = 0., cnt = 0.;
  for (float i = 0.; i < uTaps.x; i++) {        // close together in the middle, so that low things are found too
    float q = (i + .5) / uTaps.x, a = i * 2.399963 + turn;
    vec2 o = vec2(cos(a), sin(a)) * q * q * reach;
    float zb = cm(textureLod(uShadowMap, p.xy + o / wide, 0.).r);
    float above = zr + dot(slope, o) - bias - zb;
    if (above > 0. && length(o) < uKeySize * above / zb + texel * 2.) { sum += zb; cnt += 1.; }
  }
  if (cnt < .5) return 1.;
  float zb = sum / cnt;
  float pen = clamp(uKeySize * (zr - zb) / zb, texel * 1.5, reach);
  float lit = 0.;
  for (float i = 0.; i < uTaps.y; i++) {
    vec2 o = spiral(i, uTaps.y, turn) * pen;
    lit += step(zr + dot(slope, o) - bias, cm(textureLod(uShadowMap, p.xy + o / wide, 0.).r));
  }
  return lit / uTaps.y;
}

// Keeps everything up to .8 as it is and bends the rest softly towards 1, so white never burns out
vec3 shoulder(vec3 c) { return min(c, .8) + .2 * (1. - exp(-max(c - .8, 0.) / .2)); }

float ggx(float nh, float a) { float a2 = a * a, d = nh * nh * (a2 - 1.) + 1.; return a2 / (3.14159265 * d * d); }

vec3 shade(Surf s, vec3 flatN) {
  vec3 L = uKeyPos - vWorld; float d2 = dot(L, L); L *= inversesqrt(d2);
  float beam = smoothstep(uKeyCone.x, uKeyCone.y, dot(-L, uKeyDir));
  vec3 key = uKeyColor * beam * beam / d2;
  float nl = dot(s.n, L), side = dot(flatN, L);
  float seen = keyVisible(vWorld, side < 0. ? -flatN : flatN);
  key *= mix(uLet * vec3(1., .91, .78), vec3(1.), seen);   // uLet: what stands in the way is paper and lets some light through
  vec3 sky = mix(uGround, uSky, .5 + .5 * s.n.y) + uSide * max(dot(s.n, uSideDir), 0.);
  // light that bounced between pale surfaces fills the hollows again
  vec3 open = s.ao / (1. - s.albedo * .82 * (1. - s.ao));
  vec3 c = s.albedo * (key * max(nl, 0.) + sky * open);
  c += s.through * (key * max(-nl, 0.) + sky * .35);
  if (s.spec > 0.) {
    vec3 E = normalize(cameraPosition - vWorld), H = normalize(L + E);
    float a = s.rough * s.rough, nv = max(dot(s.n, E), .05), nh = max(dot(s.n, H), 0.);
    float f = s.spec + (1. - s.spec) * pow(1. - max(dot(E, H), 0.), 5.);
    float k = a * .5, vis = .25 / ((max(nl, 0.) * (1. - k) + k) * (nv * (1. - k) + k));
    c += key * max(nl, 0.) * min(ggx(nh, a) * vis * f, 4.) + sky * s.ao * s.spec;
  }
  return c;
}`;

const MAIN = /* glsl */`
void main() {
  vec3 flatN = normalize(vN) * (gl_FrontFacing ? 1. : -1.);
  Surf s = Surf(vec3(1.), flatN, vAo, 1., 0., vec3(0.), 1.);
  surface(s);
  vec3 c = toSRGB(shoulder(shade(s, flatN)));
  c += (grain(gl_FragCoord.xy + 17.) - .5) / 255.;   // hides the steps of 8-bit colour
  gl_FragColor = vec4(c, s.alpha);
}`;

/**
 * A material lit by the light.
 *   surface     GLSL with `void surface(inout Surf s)`; may use vUv, vWorld, vAo and its own uniforms
 *   vertexHead, vertexBody   optional: change `p` (position), `n` (normal), `st` (uv), `shade` (0..1) in the vertex shader
 *   onDesk      it lies flat on the desk, so the boxes of setBoxes() can stand in for a shadow map
 */
export function makeMaterial(light, { surface, uniforms = {}, vertexHead = '', vertexBody = '', onDesk = false, ...rest }) {
  return new THREE.ShaderMaterial({
    ...rest,
    defines: onDesk ? { ON_DESK: 1 } : {},
    // the light's uniforms are shared, not copied: one change reaches every material
    uniforms: { ...light.uniforms, uLet: { value: 0 }, ...uniforms },
    vertexShader: VERT(vertexHead, vertexBody),
    fragmentShader: `${LIGHT_GLSL}\n${surface}\n${MAIN}`,
  });
}
