/* paint.js - the one material shared by books and decorations, and the picture atlas.
 *
 * API
 *   createAtlas(renderer, { width, height })  -> atlas
 *     atlas.texture
 *     atlas.alloc(w, h)                       -> { x, y, w, h } in atlas pixels, or null when full
 *     atlas.put(rect, image, { fill })        draws a canvas / image / ImageBitmap into that place (only this part is uploaded)
 *     atlas.fill(rect, '#rrggbb')             plain colour until the picture is ready
 *     atlas.clear()                           forgets all places
 *     atlas.flush()                           makes the small copies (mipmaps); call once after a group of put()
 *     atlas.uv(rect, u, v)                    -> [s, t]  (0,0 = top left of the picture)
 *     atlas.white                             uv of a white dot, for parts that only have a colour
 *   createPacker(width, height).place(w, h)   -> { x, y } or null; also used to find out how large the atlas must be
 *   createPaint({ look, atlas })              -> material for geometry made by Mesher (attributes aMat and aLoc)
 *
 * Surface kinds (first number of `mat`): PLAIN, PAPER, LEATHER, CLOTH, CARD, PAGES, METAL, LAMP (glows in the evening).
 */
import * as THREE from './engine.js';

export const PLAIN = 0,
  PAPER = 1,
  LEATHER = 2,
  CLOTH = 3,
  CARD = 4,
  PAGES = 5,
  METAL = 6,
  LAMP = 7;

/** Packs rectangles from the top down; remembers only the lower outline of what is already there. */
export function createPacker(width, height) {
  let line = [{ x: 0, y: 0, w: width }],
    used = 0;
  return {
    get used() {
      return used;
    },
    place(w, h) {
      let best = null;
      for (let i = 0; i < line.length && line[i].x + w <= width; i++) {
        let y = 0,
          j = i;
        for (let left = w; left > 0; left -= line[j++].w) y = Math.max(y, line[j].y);
        if (y + h <= height && (!best || y < best.y)) best = { i, x: line[i].x, y };
      }
      if (!best) return null;
      const { i, x, y } = best,
        end = x + w;
      const rest = line
        .slice(i)
        .filter((s) => s.x + s.w > end)
        .map((s) => (s.x < end ? { x: end, y: s.y, w: s.x + s.w - end } : s));
      line = [...line.slice(0, i), { x, y: y + h, w }, ...rest];
      used = Math.max(used, y + h);
      return { x, y };
    },
  };
}
export const PAD = 4; // empty pixels around every picture

export function createAtlas(renderer, { width = 2048, height = 2048, anisotropy = 8 } = {}) {
  const texture = new THREE.Texture();
  texture.image = { width, height };
  texture.source.dataReady = false; // only reserve the memory
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.premultiplyAlpha = false;
  texture.generateMipmaps = true;
  texture.mipmapsAutoUpdate = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = Math.min(anisotropy, renderer.capabilities.getMaxAnisotropy());
  texture.needsUpdate = true;
  const scratch = document.createElement('canvas');
  const ctx = scratch.getContext('2d', { willReadFrequently: false });
  let packer = createPacker(width, height);
  const pos = new THREE.Vector2();
  const send = (x, y) => {
    const t = new THREE.Texture(scratch);
    t.flipY = false;
    renderer.copyTextureToTexture(t, texture, null, pos.set(x, y));
    t.dispose();
  };
  const atlas = {
    texture,
    width,
    height,
    uploads: 0,
    alloc(w, h) {
      w = Math.ceil(w);
      h = Math.ceil(h);
      const at = packer.place(w + PAD * 2, h + PAD * 2);
      return at && { x: at.x + PAD, y: at.y + PAD, w, h };
    },
    put(rect, image, { fill = null } = {}) {
      const { x, y, w, h } = rect;
      scratch.width = w + PAD * 2;
      scratch.height = h + PAD * 2;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, scratch.width, scratch.height);
      }
      if (!fill || fill === 'edge') {
        // stretch the outer pixels into the border, so small copies do not mix with the neighbour
        ctx.drawImage(image, 0, 0, w + PAD * 2, h + PAD * 2);
      }
      ctx.clearRect(PAD, PAD, w, h);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(PAD, PAD, w, h);
      }
      ctx.drawImage(image, PAD, PAD, w, h);
      send(x - PAD, y - PAD);
      atlas.uploads++;
    },
    fill(rect, color) {
      const { x, y, w, h } = rect;
      scratch.width = w + PAD * 2;
      scratch.height = h + PAD * 2;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, scratch.width, scratch.height);
      send(x - PAD, y - PAD);
    },
    flush() {
      texture.mipmapsAutoUpdate = true;
      atlas.fill(dot, '#ffffff');
      texture.mipmapsAutoUpdate = false;
    },
    uv: (r, u, v) => [(r.x + u * r.w) / width, (r.y + v * r.h) / height],
    used: () => packer.used / height,
    dispose() {
      texture.dispose();
    },
  };
  let dot;
  /** Forgets all places; the white dot stays the first one. */
  atlas.clear = () => {
    packer = createPacker(width, height);
    dot = atlas.alloc(16, 16);
    atlas.fill(dot, '#ffffff');
    atlas.white = atlas.uv(dot, 0.5, 0.5);
  };
  renderer.initTexture(texture);
  atlas.clear();
  return atlas;
}

/* small tile with the relief of leather (red), linen (green) and paper (blue) */
function detailTexture() {
  const S = 256,
    d = new Uint8Array(S * S * 4);
  const h2 = (x, y, s) => {
    let n = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const vn = (x, y, per, s) => {
    const i = Math.floor(x),
      j = Math.floor(y);
    let f = x - i,
      g = y - j;
    f = f * f * (3 - 2 * f);
    g = g * g * (3 - 2 * g);
    const w = (a) => ((a % per) + per) % per;
    const a = h2(w(i), w(j), s),
      b = h2(w(i + 1), w(j), s),
      c = h2(w(i), w(j + 1), s),
      e = h2(w(i + 1), w(j + 1), s);
    return a + (b - a) * f + (c - a) * g + (a - b - c + e) * f * g;
  };
  const C = 24; // leather pebbles per side
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const o = (y * S + x) * 4;
      const u = (x / S) * C,
        v = (y / S) * C;
      const i = Math.floor(u),
        j = Math.floor(v);
      let a = 9,
        b = 9;
      for (let q = -1; q <= 1; q++)
        for (let p = -1; p <= 1; p++) {
          const X = (i + p + C) % C,
            Y = (j + q + C) % C;
          const dx = i + p + 0.15 + 0.7 * h2(X, Y, 1) - u,
            dy = j + q + 0.15 + 0.7 * h2(X, Y, 2) - v;
          const m = Math.sqrt(dx * dx + dy * dy);
          if (m < a) {
            b = a;
            a = m;
          } else if (m < b) b = m;
        }
      const peb = Math.min(1, (b - a) * 2.6);
      d[o] = 255 * (0.75 * (1 - (1 - peb) * (1 - peb)) + 0.25 * vn(x / 9, y / 9, (S / 9) | 0, 5));
      const T = 32,
        tx = (x / S) * T,
        ty = (y / S) * T;
      const over = (Math.floor(tx) + Math.floor(ty)) & 1;
      const wx = Math.sin(Math.PI * (tx - Math.floor(tx))),
        wy = Math.sin(Math.PI * (ty - Math.floor(ty)));
      d[o + 1] =
        255 *
        (over ? 0.35 + 0.65 * wx * (0.7 + 0.3 * wy) : 0.25 + 0.6 * wy * (0.7 + 0.3 * wx)) *
        (0.85 + 0.15 * h2(x >> 1, y >> 1, 3));
      d[o + 2] = 255 * (0.5 * vn(x / 4, y / 4, 64, 7) + 0.3 * vn(x / 2, y / 2, 128, 8) + 0.2 * h2(x, y, 9));
      d[o + 3] = 255;
    }
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
let detail = null;
export function disposeRelief() {
  if (detail) detail.dispose();
  detail = null;
}

export function createPaint({ look, atlas, relief = true }) {
  detail = detail || detailTexture();
  const m = new THREE.MeshStandardMaterial({ map: atlas.texture, vertexColors: true, alphaTest: 0.5, roughness: 1, metalness: 1 });
  look.apply(m, {
    key: 'paint' + relief,
    occlusion: 'vMat.w',
    extra(s) {
      s.uniforms.detailMap = { value: detail };
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute vec4 aMat; attribute vec2 aLoc; varying vec4 vMat; varying vec2 vLoc;',
        )
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMat = aMat; vLoc = aLoc;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec4 vMat; varying vec2 vLoc; uniform sampler2D detailMap;
float h1( float i ) { return fract( sin( i * 127.1 ) * 43758.5453 ); }
float n1( float x ) { float i = floor( x ), f = fract( x ); return mix( h1( i ), h1( i + 1.0 ), f * f * ( 3.0 - 2.0 * f ) ); }`,
        )
        .replace(
          '#include <map_fragment>',
          'diffuseColor *= texture2D( map, vMapUv, -0.6 );   // a little sharper: letters on spines are small',
        )
        .replace(
          '#include <emissivemap_fragment>',
          `if ( kind == ${LAMP} ) totalEmissiveRadiance += vec3( 1.0, 0.74, 0.42 ) * 3.0 * uLook.x;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
  int kind = int( vMat.x * 8.0 + 0.5 );
  float foil = 0.0;
  if ( kind == ${LEATHER} ) { // gold foil: bright, and much yellower than any leather
    vec3 c = diffuseColor.rgb; float r = max( c.r, 0.001 );
    foil = smoothstep( 0.14, 0.30, c.r ) * smoothstep( 0.42, 0.58, c.g / r ) * smoothstep( 0.62, 0.45, c.b / r );
    diffuseColor.rgb *= 1.0 + 0.45 * foil;
  }
  if ( kind == ${PAGES} ) { // the edges of many sheets
    float w = fwidth( vLoc.x );
    float a = n1( vLoc.x * 46.0 ) - 0.5;
    float b = ( n1( vLoc.x * 130.0 ) - 0.5 ) * ( 1.0 - smoothstep( 0.4, 1.1, w * 130.0 ) );
    float c = ( n1( vLoc.x * 340.0 ) - 0.5 ) * ( 1.0 - smoothstep( 0.4, 1.1, w * 340.0 ) );
    diffuseColor.rgb *= 1.0 + 0.20 * a + 0.30 * b + 0.42 * c + 0.05 * ( n1( vLoc.y * 5.0 + vLoc.x * 9.0 ) - 0.5 );
  }`,
        )
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix( vMat.y, 0.36, foil );')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = max( vMat.z, foil * 0.35 );')
        .replace(
          '#include <normal_fragment_maps>',
          !relief
            ? ''
            : `if ( kind >= ${PAPER} && kind <= ${CARD} ) {
    vec4 pick = vec4( 0.0, 0.0, kind == ${PAPER} ? 0.0042 : 0.0016, 0.0 );   // which relief, and how deep
    if ( kind == ${LEATHER} ) pick = vec4( 0.0042, 0.0, 0.0, 0.0 ); else if ( kind == ${CLOTH} ) pick = vec4( 0.0, 0.0085, 0.0, 0.0 );
    vec2 q = vLoc * ( kind == ${LEATHER} ? 1.9 : 1.15 ); vec2 dx = dFdx( q ), dy = dFdy( q );
    float h0 = dot( texture2D( detailMap, q ), pick );
    float hx = dot( texture2D( detailMap, q + dx ), pick ) - h0, hy = dot( texture2D( detailMap, q + dy ), pick ) - h0;
    vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
    vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx ); float det = dot( sx, r1 );
    normal = normalize( abs( det ) * normal - sign( det ) * ( hx * r1 + hy * r2 ) );
  }`,
        );
    },
  });
  return m;
}
