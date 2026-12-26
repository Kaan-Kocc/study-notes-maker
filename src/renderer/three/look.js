/* look.js - the shared "photo studio" of the 3D bookcase.
 *
 * API
 *   createLook({ taps })            -> look   all shared settings, as uniforms { value }
 *   look.lamps                      -> THREE.Group with the key light (one shadow map) and the sky light
 *   look.setCase({ halfW, y0, rows })         tells the shaders where the case stands (for corner shade and lamps)
 *   look.setNight(0..1)                       0 = warm day light, 1 = evening with small lamps under the planks
 *   look.setHeld(0..1)                        dims the case while a book is held in front of it
 *   look.fitShadow({ halfW, top, bottom })    points the shadow camera at one part of the case
 *   look.apply(material, { extra })           adds soft shadow, corner shade, lamps and a painted studio reflection
 *                                             to a MeshStandardMaterial; `extra(shader)` may patch it further
 *   ROW, PLANK, DEPTH ...           sizes in units; 1 unit = 100 CSS px of the flat bookcase
 *
 * Everything is one light with one shadow map plus arithmetic: no environment texture, no post-processing.
 */
import * as THREE from './engine.js';

export const ROW = 2.52; // height of one shelf, plank included (252 px in the flat version)
export const PLANK = 0.22; // thickness of a plank
export const DEPTH = 1.98; // inside depth: a 212 px book is 159 px wide, plus air behind and in front
export const POST = 0.22; // side board
export const LIP = 0.05; // how far a plank stands out in front of the posts

const GLSL_SHADOW = /* glsl */ `
#ifndef SHELF_TAPS
  #define SHELF_TAPS 12
#endif
varying vec3 vWPos;
uniform vec4 uCase;      // half inside width, y of the first ceiling, number of rows, 1 = on
uniform vec4 uLook;      // night 0..1, corner shade, soft-box strength, shade behind the front edge
uniform vec3 uGlow;      // colour of the small lamps
uniform vec2 uLamps;     // lamps per shelf; how much the case is dimmed while a book is held in front of it
uniform float uPhase;    // another sampling pattern in every pass of a still picture

#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0 && defined( SHADOWMAP_TYPE_PCF )
varying vec3 vShN;       // surface normal in shadow map space
// Wide, soft shadow: the further back in the case, the softer (a lamp is not a point).
float softShadow( sampler2DShadow map2, vec2 size, float strength, float bias, float radius, vec4 c ) {
  if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0 ) return 1.0;
  float r = radius * mix( 0.45, 1.0, smoothstep( 0.0, 1.8, - vWPos.z ) );
  // tilt the test plane with the surface, so a wide filter does not shade itself
  vec2 slope = clamp( - vShN.xy / ( abs( vShN.z ) < 1e-4 ? 1e-4 : vShN.z ), -4.0, 4.0 );
  float phi = interleavedGradientNoise( gl_FragCoord.xy + uPhase * 5.588238 ) * PI2;
  float s = 0.0;
  for ( int i = 0; i < SHELF_TAPS; i ++ ) {
    vec2 o = vogelDiskSample( i, SHELF_TAPS, phi ) * r / size;
    s += texture( map2, vec3( c.xy + o, c.z + bias + min( dot( o, slope ), 0.0 ) ) );
  }
  return mix( 1.0, s / float( SHELF_TAPS ), strength );
}
#define getShadow softShadow
#endif

// Where is this point inside its shelf? x: to the side wall, y: to the ceiling, z: to the floor, w: depth behind the front edge
vec4 cellOf( vec3 p ) {
  float h = ( uCase.y - p.y ) / ${ROW.toFixed(3)};
  float f = ( h - floor( h ) ) * ${ROW.toFixed(3)};
  return vec4( uCase.x - abs( p.x ), f, ${(ROW - PLANK).toFixed(3)} - f, - p.z );
}
bool inCase( vec3 p ) {
  float h = ( uCase.y - p.y ) / ${ROW.toFixed(3)};
  return uCase.w > 0.5 && h > -0.02 && h < uCase.z && abs( p.x ) < uCase.x + 0.01;
}
// Corner shade: how much of the room a point inside the case still sees.
float caseShade( vec3 p, vec3 n ) {
  if ( ! inCase( p ) ) return 1.0;
  vec4 c = cellOf( p );
  float inside = smoothstep( -0.03, 0.12, c.w );
  float d = max( c.w, 0.0 );
  float open = 1.0 / ( 1.0 + uLook.w * d * d );                                       // the opening gets small far back
  float side = 1.0 - 0.34 * exp( - max( c.x, 0.0 ) * 3.0 ) * ( 1.0 - abs( n.x ) );
  float top  = 1.0 - 0.46 * exp( - max( c.y, 0.0 ) * 2.4 ) * ( 1.0 - max( - n.y, 0.0 ) );
  float foot = 1.0 - 0.34 * exp( - max( c.z, 0.0 ) * 4.5 ) * ( 1.0 - max( n.y, 0.0 ) );
  float back = 1.0 - 0.32 * exp( - max( ${DEPTH.toFixed(3)} - d, 0.0 ) * 3.2 ) * ( 1.0 - max( n.z, 0.0 ) );
  return mix( 1.0, open * side * top * foot * back, inside * uLook.y );
}
// Evening: a row of small warm lamps along the front of every plank, shining down and into the shelf.
vec3 lampLight( vec3 p, vec3 n, out vec3 dir ) {
  dir = vec3( 0.0, 1.0, 0.0 );
  if ( uLook.x < 0.003 || ! inCase( p ) ) return vec3( 0.0 );
  vec4 c = cellOf( p );
  float gap = 2.0 * uCase.x / uLamps.x;                                                // from lamp to lamp
  float u = ( p.x + uCase.x ) / gap - 0.5;                                             // 0, 1, 2 ... under the lamps
  float across = ( fract( u + 0.5 ) - 0.5 ) * gap;
  vec3 l = vec3( - across * 0.55, c.y + 0.10, c.w + 0.42 );
  float q = dot( l, l ), pool = 0.52 + 0.48 * cos( across / gap * 6.28318 );            // brighter below each lamp
  dir = l / sqrt( q );
  float wrap = max( dot( n, dir ) * 0.70 + 0.30, 0.0 );
  float ends = smoothstep( -0.25, 0.7, c.x );
  return uGlow * uLook.x * wrap * ends * pool / ( 0.42 + 0.72 * q );
}
// A painted room for reflections: big soft window above left, dim room, warm floor.
vec3 studio( const in vec3 r, const in vec3 n0, const in float rough ) {
  vec3 v = normalize( mix( r, n0, rough * rough * 0.6 ) );
  float day = 1.0 - uLook.x;
  vec3 up = mix( vec3( 0.36, 0.30, 0.24 ), vec3( 0.80, 0.78, 0.74 ), smoothstep( -0.5, 0.9, v.y ) );
  up *= mix( 0.16, 0.62, day );
  float w = 0.06 + rough * 0.75;
  vec3 a = normalize( vec3( -0.42, 0.52, 0.74 ) );
  vec3 ax = normalize( cross( vec3( 0.0, 1.0, 0.0 ), a ) ), ay = cross( a, ax );
  float f = max( dot( v, a ), 0.0 );
  vec2 q = vec2( dot( v, ax ), dot( v, ay ) ) / max( f, 1e-3 );
  float box = smoothstep( 0.30 + w, 0.30 - w, abs( q.x ) ) * smoothstep( 0.52 + w, 0.52 - w, abs( q.y ) ) * step( 0.0, f );
  box *= ( 0.09 + 0.12 ) / ( 0.09 + 0.12 + w * w );
  return up + box * uLook.z * mix( vec3( 0.32, 0.22, 0.13 ), vec3( 1.0, 0.93, 0.82 ), day );
}
#define getIndirectLightRadiance studio
`;

const GLSL_AO = /* glsl */ `
  vec3 shN = transformNormalByInverseViewMatrix( normal, viewMatrix );
  float ambientOcclusion = caseShade( vWPos, shN ) * SHELF_OCCLUSION;
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  reflectedLight.indirectSpecular *= mix( ambientOcclusion, 1.0, 0.15 );
  reflectedLight.directDiffuse *= mix( 1.0, SHELF_OCCLUSION, 0.6 );
  vec3 lampDir; vec3 lamp = lampLight( vWPos, shN, lampDir ) * mix( 1.0, SHELF_OCCLUSION, 0.7 );
  reflectedLight.directDiffuse += lamp * material.diffuseContribution * RECIPROCAL_PI;
  vec3 lampH = normalize( lampDir + geometryViewDir );
  float glint = pow( max( dot( shN, lampH ), 0.0 ), mix( 90.0, 6.0, material.roughness ) ) * mix( 1.4, 0.12, material.roughness );
  reflectedLight.directSpecular += lamp * material.specularColorBlended * glint;
  float held = 1.0 - uLamps.y * ( 1.0 - smoothstep( 0.2, 1.0, vWPos.z ) );
  reflectedLight.directDiffuse *= held; reflectedLight.indirectDiffuse *= held;
  reflectedLight.directSpecular *= held; reflectedLight.indirectSpecular *= held;
`;
// Keeps the colours of the pictures as they are and only rolls off what is brighter than paper.
const GLSL_SHOULDER = /* glsl */ `
  float peak = max( outgoingLight.r, max( outgoingLight.g, outgoingLight.b ) );
  if ( peak > 0.8 ) {
    float soft = 0.8 + 0.2 * ( 1.0 - exp( ( 0.8 - peak ) / 0.2 ) );
    outgoingLight = mix( outgoingLight * soft / peak, vec3( soft ), 0.35 * smoothstep( 1.0, 4.0, peak ) );
  }
#include <opaque_fragment>
`;

export function createLook({ taps = 12, mapSize = 1024 } = {}) {
  const u = {
    uCase: { value: new THREE.Vector4(5, 0, 2, 1) },
    uLook: { value: new THREE.Vector4(0, 1, 2.2, 0.16) },
    uGlow: { value: new THREE.Color(7.2, 4.7, 2.5) },
    uLamps: { value: new THREE.Vector2(4, 0) },
    uPhase: { value: 0 },
  };
  const lamps = new THREE.Group();
  const key = new THREE.DirectionalLight(0xffffff, 1);
  key.castShadow = true;
  key.shadow.mapSize.set(mapSize, mapSize);
  key.shadow.intensity = 0.86; // light bounces around in a room: no black shadows
  key.shadow.normalBias = 0.012;
  key.shadow.radius = (15 * mapSize) / 1024;
  const sky = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  const dir = new THREE.Vector3(-0.46, 0.78, 1.0).normalize();
  lamps.add(key, key.target, sky);

  const mixC = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);
  const look = {
    uniforms: u,
    lamps,
    key,
    sky,
    dir,
    /** Tells the shaders where the case is. */
    setCase({ halfW, y0, rows }) {
      u.uCase.value.set(halfW, y0, rows, 1);
      u.uLamps.value.x = Math.max(2, Math.round((halfW * 2) / 2.6));
    },
    /** 0..1: the case steps back while a book is held in front of it. */
    setHeld(t) {
      u.uLamps.value.y = t;
    },
    /** 0 = day, 1 = evening. */
    setNight(t) {
      u.uLook.value.x = t;
      key.color.copy(mixC(0xfff1e0, 0xffd9b0, t));
      key.intensity = THREE.MathUtils.lerp(2.45, 0.55, t);
      sky.color.copy(mixC(0xfff9f0, 0xb4c4d4, t));
      sky.groundColor.copy(mixC(0xdcc0a4, 0x4a3a30, t));
      sky.intensity = THREE.MathUtils.lerp(2.1, 0.62, t);
    },
    /** One shadow map for the part of the case that is on screen (plus a margin, so it can stay while scrolling a little). */
    fitShadow({ halfW, top, bottom, depth = DEPTH, front = 0.3 }) {
      const c = key.shadow.camera;
      const mid = new THREE.Vector3(0, (top + bottom) / 2, 0);
      key.target.position.copy(mid);
      key.position.copy(mid).addScaledVector(dir, 30);
      key.updateMatrixWorld();
      key.target.updateMatrixWorld();
      // tight box around the visible block, seen from the lamp
      const view = new THREE.Matrix4()
        .lookAt(key.position, mid, new THREE.Vector3(0, 1, 0))
        .setPosition(key.position)
        .invert();
      const b = new THREE.Box3(),
        p = new THREE.Vector3();
      for (const x of [-halfW, halfW])
        for (const y of [top, bottom]) for (const z of [-depth, front]) b.expandByPoint(p.set(x, y, z).applyMatrix4(view));
      c.left = b.min.x;
      c.right = b.max.x;
      c.bottom = b.min.y;
      c.top = b.max.y;
      c.near = 1;
      c.far = -b.min.z + 0.5; // from the lamp on, so a book held far in front of the case still throws its shadow
      c.updateProjectionMatrix();
      key.shadow.bias = -0.014 / (c.far - c.near);
    },
    apply(mat, { extra, occlusion = '1.0', key: cacheKey = '' } = {}) {
      mat.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, u);
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
          .replace(
            '#include <shadowmap_pars_vertex>',
            '#include <shadowmap_pars_vertex>\n#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0\nvarying vec3 vShN;\n#endif',
          )
          .replace(
            '#include <shadowmap_vertex>',
            `#include <shadowmap_vertex>
  { vec4 wp = vec4( transformed, 1.0 );
    #ifdef USE_BATCHING
      wp = batchingMatrix * wp;
    #endif
    vWPos = ( modelMatrix * wp ).xyz; }
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  { mat3 m = mat3( directionalShadowMatrix[ 0 ] );
    vec3 a = vec3( m[0].x, m[1].x, m[2].x ), b = vec3( m[0].y, m[1].y, m[2].y ), c = vec3( m[0].z, m[1].z, m[2].z );
    vShN = ( m * shadowWorldNormal ) / vec3( dot( a, a ), dot( b, b ), dot( c, c ) ); }
  #endif`,
          );
        s.fragmentShader = s.fragmentShader
          .replace(
            '#include <shadowmap_pars_fragment>',
            `#include <shadowmap_pars_fragment>\n#define SHELF_TAPS ${taps}\n${GLSL_SHADOW}`,
          )
          .replace('#include <opaque_fragment>', GLSL_SHOULDER)
          .replace('#include <aomap_fragment>', GLSL_AO.replaceAll('SHELF_OCCLUSION', `( ${occlusion} )`));
        if (extra) extra(s);
      };
      mat.customProgramCacheKey = () => 'shelf-' + taps + cacheKey;
      return mat;
    },
  };
  look.setNight(0);
  return look;
}
