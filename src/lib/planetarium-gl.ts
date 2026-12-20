/**
 * WebGL GPU planetarium renderer inspired by Stellarium.
 *
 * Layered behind the transparent 2D Canvas overlay (labels, constellation lines/art,
 * coordinate grids, satellites, reticle, camera framing box):
 *   1. Physical sky atmosphere & Rayleigh/Mie glow
 *   2. Real photographic Milky Way panorama (milkyway.webp)
 *   3. Flagship real deep-sky astrophotography quads (~40–50 DSOs, lazy-loaded)
 *   4. ~586,000 real Hipparcos + Gaia DR3 stars (GPU point sprites, mag down to 10.65)
 *   5. Textured Moon, Jupiter, Saturn (+ radial rings), Mars, Venus, Mercury
 *   6. Stellarium spherical panorama landscapes + Auto-X-Ray ground fade
 */
import type { Rotation3, Vec3 } from './planetarium';

export type GroundMode = 'xray' | 'solid' | 'off';

export interface DsoTextureMeta {
  id: string;
  file: string;
  corners: [number, number][];
  texCoords: [number, number][];
  centerRa: number;
  centerDec: number;
  radiusDeg: number;
  minResolution: number;
  credit: string;
}

export interface LandscapeMeta {
  id: string;
  name: string;
  subtitle: string;
  file: string | null;
  topAlt: number;
  bottomAlt: number;
  azOffsetDeg: number;
  groundRgb: [number, number, number];
  source: string;
}

export interface GlCamera {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  scale: number;
  fov: number;
  alt: number;
  az: number;
}

export interface GlBodyDraw {
  id: string;
  enu: Vec3;
  angularRadiusDeg: number;
  sunDirEnu: Vec3;
  phaseAngleDeg: number;
  phaseFraction: number;
  tiltRad: number;
  spinRad: number;
  isMoon: boolean;
  isSaturn: boolean;
}

export interface GlRenderFrame {
  width: number;
  height: number;
  dpr: number;
  timeSec: number;
  camera: GlCamera;
  eqjToEnu: Rotation3; // row-major 3x3 mapping EQJ -> ENU
  sunEnu: Vec3;
  sunAltDeg: number;
  moonEnu: Vec3;
  moonAltDeg: number;
  moonPhaseFraction: number;
  darkness: number;
  moonGlow: number;
  starVisibility: number;
  limitMag: number;
  showAtmosphere: boolean;
  showMilkyWay: boolean;
  milkyWayIntensity: number;
  showDeepSkyImages: boolean;
  showStars: boolean;
  starScale: number;
  groundOpacity: number;
  landscape: LandscapeMeta;
  skyZenith: [number, number, number];
  skyHorizon: [number, number, number];
  groundHorizon: [number, number, number];
  groundMid: [number, number, number];
  groundNear: [number, number, number];
  groundFarRidge: [number, number, number];
  groundRidge: [number, number, number];
  bodies: GlBodyDraw[];
  nightVision: boolean;
}

export interface UnpackedStarBuffer {
  data: Float32Array; // 7 floats per star: x, y, z, mag, r, g, b
  count: number;
  minMag: number;
  maxMag: number;
}

const DEG = Math.PI / 180;

/**
 * Convert B-V color index (-0.4 .. +2.0) to photorealistic linear sRGB star tint.
 */
export function bvToRgbFloat(bv: number): [number, number, number] {
  const t = Math.max(-0.4, Math.min(2.0, bv));
  let r = 1;
  let g = 1;
  let b = 1;
  if (t < 0.0) {
    const k = (t + 0.4) / 0.4;
    r = 0.61 + 0.21 * k;
    g = 0.72 + 0.16 * k;
    b = 1.0;
  } else if (t < 0.4) {
    const k = t / 0.4;
    r = 0.82 + 0.18 * k;
    g = 0.88 + 0.1 * k;
    b = 1.0 - 0.04 * k;
  } else if (t < 0.8) {
    const k = (t - 0.4) / 0.4;
    r = 1.0;
    g = 0.98 - 0.09 * k;
    b = 0.96 - 0.2 * k;
  } else if (t < 1.4) {
    const k = (t - 0.8) / 0.6;
    r = 1.0;
    g = 0.89 - 0.17 * k;
    b = 0.76 - 0.28 * k;
  } else {
    const k = (t - 1.4) / 0.6;
    r = 1.0;
    g = 0.72 - 0.18 * k;
    b = 0.48 - 0.18 * k;
  }
  return [r, g, b];
}

/**
 * Unpack an Astrolabe compact binary star file (`stars-mid.bin` / `stars-deep.bin`)
 * into a GPU-ready Float32Array (7 floats per star: x, y, z, mag, r, g, b).
 */
export function unpackStarBinary(buffer: ArrayBuffer): UnpackedStarBuffer {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 20) throw new Error('Star binary too short');
  const m0 = dv.getUint8(0);
  const m1 = dv.getUint8(1);
  const m2 = dv.getUint8(2);
  const m3 = dv.getUint8(3);
  if (m0 !== 65 || m1 !== 83 || m2 !== 84 || m3 !== 82) {
    throw new Error('Invalid star binary magic');
  }
  const count = dv.getUint32(8, true);
  const minMag = dv.getInt32(12, true) / 1000;
  const maxMag = dv.getInt32(16, true) / 1000;
  if (20 + count * 8 > buffer.byteLength) {
    throw new Error('Truncated star binary payload');
  }
  const out = new Float32Array(count * 7);
  const twoPi = Math.PI * 2;
  const inv20 = 1 / 1048575;
  for (let i = 0; i < count; i++) {
    const off = 20 + i * 8;
    const w0 = dv.getUint32(off, true);
    const w1 = dv.getUint32(off + 4, true);
    const ra20 = w0 & 0xfffff;
    const dec20 = ((w0 >>> 20) & 0xfff) | ((w1 & 0xff) << 12);
    const mag12 = (w1 >>> 8) & 0xfff;
    const bv8 = (w1 >>> 20) & 0xff;

    const ra = ra20 * inv20 * twoPi;
    const dec = dec20 * inv20 * Math.PI - Math.PI * 0.5;
    const mag = mag12 / 256 - 2.0;
    const bv = (bv8 / 255) * 3.0 - 0.5;
    const cosD = Math.cos(dec);
    const base = i * 7;
    out[base] = cosD * Math.cos(ra);
    out[base + 1] = cosD * Math.sin(ra);
    out[base + 2] = Math.sin(dec);
    out[base + 3] = mag;
    const [r, g, b] = bvToRgbFloat(bv);
    out[base + 4] = r;
    out[base + 5] = g;
    out[base + 6] = b;
  }
  return { data: out, count, minMag, maxMag };
}

/**
 * Compute smooth ground opacity for the three ground modes.
 * - `'solid'`: always 1.0
 * - `'off'`: always 0.0
 * - `'xray'` (default): 1.0 when looking level/up (`alt >= 2°`), smoothly fades to
 *   `0.16` translucent glass horizon when pitching down (`alt <= -12°`).
 */
export function computeGroundOpacity(mode: GroundMode, camAltDeg: number): number {
  if (mode === 'off') return 0;
  if (mode === 'solid') return 1;
  if (camAltDeg >= 2) return 1;
  if (camAltDeg <= -12) return 0.16;
  const t = (2 - camAltDeg) / 14;
  // Smoothstep curve for graceful transition
  const s = t * t * (3 - 2 * t);
  return 1 - s * 0.84;
}

/**
 * Build Stellarium-grade dynamic limiting magnitude curve from sky visibility & FOV.
 * Wide naked-eye views (~80°) stay clean around mag 6.5; binocular/telescope zoom
 * (0.4°–15°) smoothly brings in real Gaia DR3 stars down to mag 11.2!
 */
export function gpuLimitingMagnitude(starVisibility: number, fovDeg: number): number {
  const vis = Math.max(0, Math.min(1, starVisibility));
  const f = Math.max(0.4, Math.min(120, fovDeg));
  const logBoost = Math.max(0, Math.log2(80 / f)) * 0.72;
  const darkLimit = Math.min(11.6, 6.45 + logBoost);
  const dayLimit = -0.6;
  return dayLimit + (darkLimit - dayLimit) * vis;
}

function raDecToVec3(raDeg: number, decDeg: number): Vec3 {
  const r = raDeg * DEG;
  const d = decDeg * DEG;
  const c = Math.cos(d);
  return [c * Math.cos(r), c * Math.sin(r), Math.sin(d)];
}

function slerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  const x = a[0] + (b[0] - a[0]) * t;
  const y = a[1] + (b[1] - a[1]) * t;
  const z = a[2] + (b[2] - a[2]) * t;
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** Row-major 3x3 -> WebGL column-major Float32Array(9). */
function mat3ToColMajor(m: Rotation3): Float32Array {
  return new Float32Array([
    m[0][0], m[1][0], m[2][0],
    m[0][1], m[1][1], m[2][1],
    m[0][2], m[1][2], m[2][2]
  ]);
}

/** Transpose of row-major 3x3 -> WebGL column-major Float32Array(9) (ENU -> EQJ). */
function mat3TransposeToColMajor(m: Rotation3): Float32Array {
  return new Float32Array([
    m[0][0], m[0][1], m[0][2],
    m[1][0], m[1][1], m[1][2],
    m[2][0], m[2][1], m[2][2]
  ]);
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'unknown shader error';
    gl.deleteShader(sh);
    throw new Error(info);
  }
  return sh;
}

function createProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

const FULLSCREEN_VS = `
attribute vec2 aPos;
varying vec2 vNdc;
void main() {
  vNdc = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const NIGHT_VISION_GLSL = `
vec3 applyNightVision(vec3 c, float nv) {
  if (nv < 0.5) return c;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  return vec3(l * 1.15, l * 0.07, l * 0.03);
}
`;

const SKY_FS = `
precision highp float;
varying vec2 vNdc;
uniform vec2 uHalfSize;
uniform float uScale;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunEnu;
uniform float uSunAlt;
uniform vec3 uMoonEnu;
uniform float uMoonAlt;
uniform float uMoonPhase;
uniform float uDarkness;
uniform float uAtmosphere;
uniform float uGroundOpacity;
uniform float uNightVision;
${NIGHT_VISION_GLSL}

void main() {
  vec2 px = vNdc * uHalfSize;
  vec3 enu = normalize(uForward + uRight * (px.x / uScale) + uUp * (px.y / uScale));
  float alt = asin(clamp(enu.z, -1.0, 1.0));
  float altDeg = alt * 57.2957795;

  // Below-horizon sky smoothly mirrors darker deep-sky when ground is translucent/off
  float gradAlt = uGroundOpacity < 0.99 ? abs(altDeg) : max(0.0, altDeg);
  float t = pow(clamp(gradAlt / 90.0, 0.0, 1.0), 0.62);
  vec3 col = mix(uHorizon, uZenith, t);
  if (altDeg < 0.0 && uGroundOpacity < 0.99) {
    float underFade = clamp(-altDeg / 25.0, 0.0, 1.0);
    col = mix(col, vec3(0.012, 0.022, 0.048), underFade * 0.72);
  }

  // Atmospheric Sun Mie forward glow & twilight horizon reddening
  if (uAtmosphere > 0.5 && uSunAlt > -20.0) {
    float cosSun = max(0.0, dot(enu, uSunEnu));
    float strength = uSunAlt > 6.0 ? 0.34 : clamp((uSunAlt + 20.0) / 20.0, 0.0, 1.0) * 0.42;
    vec3 warm = uSunAlt > 8.0 ? vec3(1.0, 0.93, 0.80) : vec3(1.0, 0.62, 0.36);
    float halo = pow(cosSun, 6.0) * 0.35 + pow(cosSun, 48.0) * 0.65;
    col += warm * halo * strength;
    if (uSunAlt > -10.0 && uSunAlt < 8.0) {
      float band = exp(-abs(altDeg) * 0.13);
      float dusk = 1.0 - abs(uSunAlt + 1.0) / 9.0;
      col += vec3(0.95, 0.48, 0.25) * band * max(0.0, dusk) * 0.28 * (0.35 + 0.65 * pow(cosSun, 2.0));
    }
  }

  // Moon atmospheric halo
  if (uAtmosphere > 0.5 && uMoonAlt > -1.0 && uSunAlt < 1.0 && uMoonPhase > 0.03) {
    float cosMoon = max(0.0, dot(enu, uMoonEnu));
    float mHalo = pow(cosMoon, 18.0) * 0.22 + pow(cosMoon, 120.0) * 0.35;
    float mStrength = (0.08 + 0.22 * uMoonPhase) * clamp(uDarkness + 0.25, 0.0, 1.0);
    col += vec3(0.84, 0.89, 0.98) * mHalo * mStrength;
  }

  gl_FragColor = vec4(applyNightVision(clamp(col, 0.0, 1.0), uNightVision), 1.0);
}
`;

const MILKYWAY_FS = `
precision highp float;
varying vec2 vNdc;
uniform vec2 uHalfSize;
uniform float uScale;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform mat3 uEnuToEqj;
uniform sampler2D uTex;
uniform float uOpacity;
uniform float uAtmosphere;
uniform float uNightVision;
${NIGHT_VISION_GLSL}

void main() {
  vec2 px = vNdc * uHalfSize;
  vec3 enu = normalize(uForward + uRight * (px.x / uScale) + uUp * (px.y / uScale));
  vec3 eqj = normalize(uEnuToEqj * enu);

  // Exact milkyway.webp alignment verified from core (u=0.510), Carina (0.802), LMC (0.025), SMC (0.213):
  // u = fract(0.25 - RA/360) = fract(atan(eqj.x, eqj.y) / 2pi), v = acos(eqj.z) / pi
  float zenithAngle = acos(clamp(eqj.z, -1.0, 1.0));
  float lon = atan(eqj.x, eqj.y);
  vec2 uv = vec2(fract(lon / 6.28318530718), zenithAngle / 3.14159265359);

  vec3 mw = texture2D(uTex, uv).rgb;
  // Boost subtle contrast & warm-cool balance so dust lanes, winter arm and core read vividly
  mw = pow(max(mw, vec3(0.0)), vec3(0.88)) * 1.65;

  // Atmospheric horizon extinction only when atmosphere is ON and looking above horizon
  float ext = 1.0;
  if (uAtmosphere > 0.5 && enu.z > -0.05) {
    float air = 1.0 / max(0.09, max(0.015, enu.z));
    ext = pow(0.76, max(0.0, air - 1.0));
  }

  vec3 outCol = applyNightVision(mw * uOpacity * ext, uNightVision);
  gl_FragColor = vec4(outCol, 1.0);
}
`;

const DSO_VS = `
precision highp float;
attribute vec3 aEqj;
attribute vec2 aUv;
uniform mat3 uEqjToEnu;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uScale;
uniform vec2 uHalfSize;
varying vec2 vUv;
varying float vClip;
void main() {
  vec3 enu = uEqjToEnu * aEqj;
  float depth = dot(enu, uForward);
  vUv = aUv;
  vClip = depth;
  if (depth <= 0.02) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 p = vec2(dot(enu, uRight), dot(enu, uUp)) * (uScale / depth);
  gl_Position = vec4(p / uHalfSize, 0.0, 1.0);
}
`;

const DSO_FS = `
precision highp float;
uniform sampler2D uTex;
uniform float uOpacity;
uniform float uNightVision;
varying vec2 vUv;
varying float vClip;
${NIGHT_VISION_GLSL}
void main() {
  if (vClip <= 0.02) discard;
  vec4 c = texture2D(uTex, vUv);
  // Soft radial edge feather so square image borders blend invisibly into the sky
  vec2 d = abs(vUv - 0.5) * 2.0;
  float edge = 1.0 - smoothstep(0.78, 1.0, max(d.x, d.y));
  vec3 col = c.rgb * c.a * uOpacity * edge;
  gl_FragColor = vec4(applyNightVision(col, uNightVision), 1.0);
}
`;

const STARS_VS = `
precision highp float;
attribute vec3 aEqj;
attribute float aMag;
attribute vec3 aColor;
uniform mat3 uEqjToEnu;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uScale;
uniform vec2 uHalfSize;
uniform float uDpr;
uniform float uLimitMag;
uniform float uStarVis;
uniform float uStarScale;
uniform float uAtmosphere;
uniform float uGroundClipZ;
uniform float uTime;
varying vec3 vColor;
varying float vAlpha;
varying float vSharp;

void main() {
  // Early out in vertex stage for faint stars beyond current limiting magnitude
  if (aMag > uLimitMag + 0.15) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec3 enu = uEqjToEnu * aEqj;
  if (enu.z < uGroundClipZ) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float depth = dot(enu, uForward);
  if (depth <= 0.02) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec2 p = vec2(dot(enu, uRight), dot(enu, uUp)) * (uScale / depth);
  if (abs(p.x) > uHalfSize.x + 24.0 || abs(p.y) > uHalfSize.y + 24.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  float extMag = 0.0;
  float twinkle = 1.0;
  if (uAtmosphere > 0.5 && enu.z > 0.0) {
    float airmass = 1.0 / max(0.08, enu.z);
    extMag = 0.14 * max(0.0, airmass - 1.0);
    float twkAmp = clamp((airmass - 1.2) * 0.035, 0.0, 0.22);
    float seed = fract(sin(dot(aEqj.xy, vec2(12.9898, 78.233))) * 43758.5453);
    twinkle = 1.0 + twkAmp * sin(uTime * (2.6 + seed * 4.2) + seed * 25.0);
  }

  float effMag = aMag + extMag;
  float delta = uLimitMag - effMag;
  if (delta <= -0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  // Photorealistic PSF size & intensity curve: crisp pinpoints for faint stars,
  // luminous soft Airy halo for bright stars (Sirius, Vega, Betelgeuse, etc.)
  float magNorm = clamp(delta, 0.0, 11.5);
  float bright = clamp(uLimitMag - effMag, 0.0, 10.0);
  float pt = (1.5 + pow(bright, 1.18) * 1.15) * uStarScale;
  if (effMag < 1.2) pt += (1.2 - effMag) * 3.8 * uStarScale;
  pt = clamp(pt, 1.35, 34.0);

  gl_Position = vec4(p / uHalfSize, 0.0, 1.0);
  gl_PointSize = pt * uDpr;

  // Bright stars saturate slightly toward white in the core while keeping tint in halo
  float whiteMix = smoothstep(3.2, -0.5, effMag) * 0.42;
  vColor = mix(aColor, vec3(1.0), whiteMix);
  vAlpha = clamp(pow(clamp(magNorm / 2.2, 0.0, 1.0), 0.72) * 0.92 + smoothstep(1.5, 4.5, magNorm) * 0.16, 0.0, 1.0)
    * clamp(0.32 + uStarVis * 0.78, 0.0, 1.0)
    * twinkle;
  vSharp = clamp((effMag - 2.0) / 5.5, 0.0, 1.0);
}
`;

const STARS_FS = `
precision highp float;
uniform float uNightVision;
varying vec3 vColor;
varying float vAlpha;
varying float vSharp;
${NIGHT_VISION_GLSL}

void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  // Crisp Gaussian core + softer atmospheric halo for brighter stars
  float core = exp(-r * r * mix(11.0, 5.2, vSharp));
  float halo = exp(-r * r * 3.2) * mix(0.55, 0.18, vSharp);
  float i = (core + halo) * vAlpha;
  vec3 col = mix(vColor, vec3(1.0), core * 0.45 * (1.0 - vSharp)) * i;
  gl_FragColor = vec4(applyNightVision(col, uNightVision), 1.0);
}
`;

const BODY_FS = `
precision highp float;
varying vec2 vNdc;
uniform sampler2D uTex;
uniform vec3 uSunDir; // in body-local view space (x=right, y=up, z=toward viewer)
uniform float uIsMoon;
uniform float uDarkness;
uniform float uNightVision;
uniform float uRot;
uniform float uTilt;
${NIGHT_VISION_GLSL}

void main() {
  float r2 = dot(vNdc, vNdc);
  if (r2 > 1.0) discard;
  float z = sqrt(max(0.0, 1.0 - r2));
  vec3 n = vec3(vNdc.x, vNdc.y, z);

  // Apply axial tilt around Z for texture sampling
  float ct = cos(uTilt);
  float st = sin(uTilt);
  vec3 nr = vec3(n.x * ct - n.y * st, n.x * st + n.y * ct, n.z);

  float lat = asin(clamp(nr.y, -1.0, 1.0));
  float lon = atan(nr.x, nr.z) + uRot;
  vec2 uv = vec2(fract(lon / 6.28318530718), 0.5 - lat / 3.14159265359);
  vec3 tex = texture2D(uTex, uv).rgb;

  float ndl = max(0.0, dot(n, normalize(uSunDir)));
  float lit = smoothstep(-0.04, 0.16, dot(n, normalize(uSunDir)));
  float shade = uIsMoon > 0.5
    ? mix(0.055 * (0.4 + 0.6 * uDarkness), 0.35 + 0.72 * pow(ndl, 0.68), lit)
    : mix(0.06, 0.3 + 0.78 * pow(ndl, 0.75), lit);
  // Subtle limb darkening
  float limb = mix(0.68, 1.0, pow(z, 0.35));
  vec3 col = tex * shade * limb;
  gl_FragColor = vec4(applyNightVision(col, uNightVision), 1.0);
}
`;

const BODY_VS = `
precision highp float;
attribute vec2 aPos;
uniform vec2 uCenterNdc;
uniform vec2 uRadiusNdc;
varying vec2 vNdc;
void main() {
  vNdc = aPos;
  gl_Position = vec4(uCenterNdc + aPos * uRadiusNdc, 0.0, 1.0);
}
`;

const RING_VS = `
precision highp float;
attribute vec2 aPos;
uniform vec2 uCenterNdc;
uniform vec2 uRadiusNdc;
uniform float uTilt;
varying vec2 vLocal;
void main() {
  vLocal = aPos;
  float ct = cos(uTilt);
  float st = sin(uTilt);
  vec2 r = vec2(aPos.x * ct - aPos.y * st, aPos.x * st + aPos.y * ct);
  gl_Position = vec4(uCenterNdc + r * uRadiusNdc, 0.0, 1.0);
}
`;

const RING_FS = `
precision highp float;
varying vec2 vLocal;
uniform sampler2D uRingTex;
uniform float uBackPass; // 1.0 draws back half (y > 0), 0.0 draws front half (y <= 0)
uniform float uNightVision;
${NIGHT_VISION_GLSL}
void main() {
  // Elliptical ring projection: vLocal in [-1, 1] maps outer ring radius = 2.35 * planetR
  float squash = 0.34;
  if (uBackPass > 0.5 && vLocal.y < 0.0) discard;
  if (uBackPass < 0.5 && vLocal.y >= 0.0) discard;
  vec2 p = vec2(vLocal.x, vLocal.y / squash);
  float rad = length(p);
  if (rad < 0.52 || rad > 1.0) discard;
  float u = (rad - 0.52) / (1.0 - 0.52);
  vec4 c = texture2D(uRingTex, vec2(clamp(u, 0.0, 1.0), 0.5));
  float fade = smoothstep(0.52, 0.56, rad) * (1.0 - smoothstep(0.96, 1.0, rad));
  // Subtle planet shadow on back-right side
  float shadow = (vLocal.y > 0.0 && vLocal.x < 0.14 && abs(vLocal.x) < 0.42) ? 0.35 : 1.0;
  float alpha = max(c.a, (c.r + c.g + c.b) * 0.35) * fade * 0.88;
  gl_FragColor = vec4(applyNightVision(c.rgb * shadow * 1.15, uNightVision), alpha);
}
`;

const GROUND_FS = `
precision highp float;
varying vec2 vNdc;
uniform vec2 uHalfSize;
uniform float uScale;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform sampler2D uTex;
uniform float uHasTex;
uniform float uTopAlt;
uniform float uBottomAlt;
uniform float uAzOffset;
uniform float uGroundOpacity;
uniform float uSunAlt;
uniform float uMoonGlow;
uniform vec3 uHorizonCol;
uniform vec3 uMidCol;
uniform vec3 uNearCol;
uniform vec3 uFarRidgeCol;
uniform vec3 uRidgeCol;
uniform vec3 uSkyHorizonCol;
uniform float uNightVision;
${NIGHT_VISION_GLSL}

float alpineProfile(float azRad) {
  return 0.32
    + 0.18 * sin(azRad * 2.0 + 0.8)
    + 0.13 * sin(azRad * 5.0 + 2.1)
    + 0.08 * sin(azRad * 11.0 + 0.4)
    + 0.05 * sin(azRad * 23.0 + 1.7);
}

void main() {
  if (uGroundOpacity <= 0.005) discard;
  vec2 px = vNdc * uHalfSize;
  vec3 enu = normalize(uForward + uRight * (px.x / uScale) + uUp * (px.y / uScale));
  float altDeg = asin(clamp(enu.z, -1.0, 1.0)) * 57.2957795;
  float azDeg = mod(atan(enu.x, enu.y) * 57.2957795 + 360.0 + uAzOffset, 360.0);

  vec3 col = uNearCol;
  float alpha = 0.0;

  if (uHasTex > 0.5) {
    if (altDeg > uTopAlt) discard;
    float u = fract(azDeg / 360.0);
    if (altDeg >= uBottomAlt) {
      float v = (uTopAlt - altDeg) / max(0.01, uTopAlt - uBottomAlt);
      vec4 tex = texture2D(uTex, vec2(u, clamp(v, 0.002, 0.998)));
      alpha = tex.a;
      if (alpha < 0.02) discard;
      // Modulate daylight photograph smoothly by sun altitude & moonlight
      float dayFactor = clamp((uSunAlt + 12.0) / 24.0, 0.0, 1.0);
      float light = mix(0.08 + uMoonGlow * 0.11, 1.02, pow(dayFactor, 0.72));
      vec3 tint = mix(vec3(0.45, 0.55, 0.76), vec3(1.0, 0.98, 0.95), dayFactor);
      // Warm dusk tint
      if (uSunAlt > -8.0 && uSunAlt < 8.0) {
        float warm = 1.0 - abs(uSunAlt) / 8.0;
        tint = mix(tint, vec3(1.08, 0.76, 0.56), warm * 0.45);
      }
      col = tex.rgb * light * tint;
      // Subtle horizon haze blending with sky
      float haze = exp(-max(0.0, uTopAlt - altDeg) * 0.14) * clamp(dayFactor * 0.35 + 0.08, 0.0, 0.35);
      col = mix(col, uSkyHorizonCol, haze * 0.45);
    } else {
      // Seamless ground extension below texture bottom to nadir (-90°)
      float v = 0.995;
      vec3 edge = texture2D(uTex, vec2(u, v)).rgb;
      float dayFactor = clamp((uSunAlt + 12.0) / 24.0, 0.0, 1.0);
      float light = mix(0.08 + uMoonGlow * 0.11, 0.95, pow(dayFactor, 0.72));
      float depth = clamp((uBottomAlt - altDeg) / 55.0, 0.0, 1.0);
      col = mix(edge * light, uNearCol * 0.85, depth);
      alpha = 1.0;
    }
  } else {
    // Procedural Alpine 3-layer ridges
    float azRad = azDeg * 0.0174532925;
    float h0 = alpineProfile(azRad);
    if (altDeg > h0 + 0.08) discard;
    float edgeAa = smoothstep(h0 + 0.08, h0 - 0.06, altDeg);
    alpha = edgeAa;
    float depth0 = clamp((h0 - altDeg) / 14.0, 0.0, 1.0);
    col = mix(uHorizonCol, uMidCol, smoothstep(0.0, 0.35, depth0));
    col = mix(col, uNearCol, smoothstep(0.3, 1.0, depth0));

    float h1 = h0 - clamp(0.85 + 0.42 * sin(azRad * 2.3 + 0.6) + 0.25 * sin(azRad * 5.1 + 1.9), 0.3, 1.9);
    if (altDeg < h1) {
      float d = clamp((h1 - altDeg) / 8.0, 0.0, 1.0);
      col = mix(uFarRidgeCol, mix(uFarRidgeCol, uMidCol, 0.55), d);
    }
    float h2 = h0 - clamp(2.55 + 0.9 * sin(azRad * 1.4 + 2.1) + 0.45 * sin(azRad * 3.7 + 0.4), 1.1, 4.9);
    if (altDeg < h2) {
      float d = clamp((h2 - altDeg) / 8.0, 0.0, 1.0);
      col = mix(mix(uRidgeCol, uMidCol, 0.25), uNearCol, d);
    }
    float h3 = h0 - clamp(6.2 + 1.45 * sin(azRad * 1.15 + 3.4) + 0.7 * sin(azRad * 2.9 + 1.2), 3.6, 10.2);
    if (altDeg < h3) {
      float d = clamp((h3 - altDeg) / 10.0, 0.0, 1.0);
      col = mix(mix(uRidgeCol, uNearCol, 0.45), uNearCol * 0.78, d);
    }
    // Horizon skyline rim highlight
    float rim = exp(-abs(altDeg - h0) * 6.0);
    col = mix(col, uSkyHorizonCol, rim * 0.38);
  }

  // Soft edge feather when ground becomes translucent glass during Auto-X-Ray
  float glassAlpha = alpha * uGroundOpacity;
  if (uGroundOpacity < 0.95 && altDeg < 0.0) {
    // Keep subtle glassy blue-slate tint so horizon boundary remains clear
    col = mix(col, vec3(0.14, 0.24, 0.34), (1.0 - uGroundOpacity) * 0.28);
  }
  gl_FragColor = vec4(applyNightVision(clamp(col, 0.0, 1.0), uNightVision), glassAlpha);
}
`;

interface LoadedTexture {
  tex: WebGLTexture | null;
  loading: boolean;
  failed: boolean;
}

export class PlanetariumGlRenderer {
  private gl: WebGLRenderingContext;
  private quadBuf: WebGLBuffer;
  private skyProg: WebGLProgram;
  private mwProg: WebGLProgram;
  private dsoProg: WebGLProgram;
  private starsProg: WebGLProgram;
  private bodyProg: WebGLProgram;
  private ringProg: WebGLProgram;
  private groundProg: WebGLProgram;

  private starMidBuf: WebGLBuffer | null = null;
  private starMidCount = 0;
  private starDeepBuf: WebGLBuffer | null = null;
  private starDeepCount = 0;

  private mwTex: LoadedTexture = { tex: null, loading: false, failed: false };
  private dsoTextures = new Map<string, LoadedTexture>();
  private dsoVertBuffers = new Map<string, { buf: WebGLBuffer; count: number; center: Vec3; radiusRad: number }>();
  private dsoList: DsoTextureMeta[] = [];
  private planetTextures = new Map<string, LoadedTexture>();
  private landscapeTextures = new Map<string, LoadedTexture>();

  private onAsyncAssetLoaded: () => void;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, onAsyncAssetLoaded: () => void) {
    this.onAsyncAssetLoaded = onAsyncAssetLoaded;
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance'
    });
    if (!gl) {
      throw new Error('WebGL unavailable');
    }
    this.gl = gl;

    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.skyProg = createProgram(gl, FULLSCREEN_VS, SKY_FS);
    this.mwProg = createProgram(gl, FULLSCREEN_VS, MILKYWAY_FS);
    this.dsoProg = createProgram(gl, DSO_VS, DSO_FS);
    this.starsProg = createProgram(gl, STARS_VS, STARS_FS);
    this.bodyProg = createProgram(gl, BODY_VS, BODY_FS);
    this.ringProg = createProgram(gl, RING_VS, RING_FS);
    this.groundProg = createProgram(gl, FULLSCREEN_VS, GROUND_FS);

    this.loadImageTexture('planetarium/milkyway.webp', this.mwTex, true, false);
    this.preloadPlanetTextures();
  }

  private loadImageTexture(
    url: string,
    slot: LoadedTexture,
    wrapRepeatS: boolean,
    flipY = false
  ): void {
    if (slot.loading || slot.tex || slot.failed) return;
    slot.loading = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.disposed) return;
      const gl = this.gl;
      const tex = gl.createTexture();
      if (!tex) {
        slot.failed = true;
        slot.loading = false;
        return;
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY ? 1 : 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapRepeatS ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const isPot = (n: number) => (n & (n - 1)) === 0;
      if (isPot(img.width) && isPot(img.height)) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.generateMipmap(gl.TEXTURE_2D);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
      slot.tex = tex;
      slot.loading = false;
      this.onAsyncAssetLoaded();
    };
    img.onerror = () => {
      slot.failed = true;
      slot.loading = false;
    };
    img.src = url;
  }

  private preloadPlanetTextures(): void {
    const names = ['moon', 'jupiter', 'saturn', 'mars', 'venus', 'mercury'];
    for (const n of names) {
      const slot: LoadedTexture = { tex: null, loading: false, failed: false };
      this.planetTextures.set(n, slot);
      this.loadImageTexture(`planetarium/planets/${n}.webp`, slot, true, false);
    }
    const ringSlot: LoadedTexture = { tex: null, loading: false, failed: false };
    this.planetTextures.set('saturn_ring', ringSlot);
    this.loadImageTexture('planetarium/planets/saturn_rings_radial.png', ringSlot, false, false);
  }

  setDsoCatalog(list: DsoTextureMeta[]): void {
    this.dsoList = list;
    const gl = this.gl;
    for (const item of list) {
      if (this.dsoVertBuffers.has(item.file)) continue;
      if (!item.corners || item.corners.length !== 4) continue;
      // Subdivide quad into 4x4 spherical grid so wide nebulae bend smoothly onto sphere
      const c0 = raDecToVec3(item.corners[0][0], item.corners[0][1]);
      const c1 = raDecToVec3(item.corners[1][0], item.corners[1][1]);
      const c2 = raDecToVec3(item.corners[2][0], item.corners[2][1]);
      const c3 = raDecToVec3(item.corners[3][0], item.corners[3][1]);
      const tc = item.texCoords?.length === 4 ? item.texCoords : [[0, 0], [1, 0], [1, 1], [0, 1]];
      const n = 4;
      const verts: number[] = [];
      const bilerpPos = (u: number, v: number): Vec3 => {
        const bot = slerpVec3(c0, c1, u);
        const top = slerpVec3(c3, c2, u);
        return slerpVec3(bot, top, v);
      };
      const bilerpUv = (u: number, v: number): [number, number] => {
        const bx = tc[0][0] + (tc[1][0] - tc[0][0]) * u;
        const by = tc[0][1] + (tc[1][1] - tc[0][1]) * u;
        const tx = tc[3][0] + (tc[2][0] - tc[3][0]) * u;
        const ty = tc[3][1] + (tc[2][1] - tc[3][1]) * u;
        return [bx + (tx - bx) * v, 1 - (by + (ty - by) * v)];
      };
      for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
          const u0 = ix / n;
          const u1 = (ix + 1) / n;
          const v0 = iy / n;
          const v1 = (iy + 1) / n;
          const pts: [Vec3, [number, number]][] = [
            [bilerpPos(u0, v0), bilerpUv(u0, v0)],
            [bilerpPos(u1, v0), bilerpUv(u1, v0)],
            [bilerpPos(u0, v1), bilerpUv(u0, v1)],
            [bilerpPos(u1, v0), bilerpUv(u1, v0)],
            [bilerpPos(u1, v1), bilerpUv(u1, v1)],
            [bilerpPos(u0, v1), bilerpUv(u0, v1)]
          ];
          for (const [p, uv] of pts) {
            verts.push(p[0], p[1], p[2], uv[0], uv[1]);
          }
        }
      }
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
      this.dsoVertBuffers.set(item.file, {
        buf,
        count: verts.length / 5,
        center: raDecToVec3(item.centerRa, item.centerDec),
        radiusRad: Math.max(0.02, item.radiusDeg * DEG)
      });
    }
  }

  uploadStarsMid(unpacked: UnpackedStarBuffer): void {
    const gl = this.gl;
    if (!this.starMidBuf) this.starMidBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starMidBuf);
    gl.bufferData(gl.ARRAY_BUFFER, unpacked.data, gl.STATIC_DRAW);
    this.starMidCount = unpacked.count;
    this.onAsyncAssetLoaded();
  }

  uploadStarsDeep(unpacked: UnpackedStarBuffer): void {
    const gl = this.gl;
    if (!this.starDeepBuf) this.starDeepBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starDeepBuf);
    gl.bufferData(gl.ARRAY_BUFFER, unpacked.data, gl.STATIC_DRAW);
    this.starDeepCount = unpacked.count;
    this.onAsyncAssetLoaded();
  }

  private getLandscapeTex(meta: LandscapeMeta): WebGLTexture | null {
    if (!meta.file) return null;
    let slot = this.landscapeTextures.get(meta.file);
    if (!slot) {
      slot = { tex: null, loading: false, failed: false };
      this.landscapeTextures.set(meta.file, slot);
      this.loadImageTexture(meta.file, slot, true, false);
    }
    return slot.tex;
  }

  private getDsoTex(item: DsoTextureMeta): WebGLTexture | null {
    let slot = this.dsoTextures.get(item.file);
    if (!slot) {
      slot = { tex: null, loading: false, failed: false };
      this.dsoTextures.set(item.file, slot);
      this.loadImageTexture(item.file, slot, false, false);
    }
    return slot.tex;
  }

  getStarCounts(): { mid: number; deep: number } {
    return { mid: this.starMidCount, deep: this.starDeepCount };
  }

  render(frame: GlRenderFrame): void {
    const gl = this.gl;
    const w = frame.width;
    const h = frame.height;
    const dpr = frame.dpr;
    gl.viewport(0, 0, Math.round(w * dpr), Math.round(h * dpr));
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    const halfW = w * 0.5;
    const halfH = h * 0.5;
    const cam = frame.camera;
    const eqjToEnu = mat3ToColMajor(frame.eqjToEnu);
    const enuToEqj = mat3TransposeToColMajor(frame.eqjToEnu);
    const nv = frame.nightVision ? 1 : 0;

    // 1. Physical sky atmosphere quad
    gl.disable(gl.BLEND);
    gl.useProgram(this.skyProg);
    this.bindFullscreenQuad(this.skyProg);
    gl.uniform2f(gl.getUniformLocation(this.skyProg, 'uHalfSize'), halfW, halfH);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uScale'), cam.scale);
    gl.uniform3fv(gl.getUniformLocation(this.skyProg, 'uForward'), cam.forward);
    gl.uniform3fv(gl.getUniformLocation(this.skyProg, 'uRight'), cam.right);
    gl.uniform3fv(gl.getUniformLocation(this.skyProg, 'uUp'), cam.up);
    gl.uniform3f(gl.getUniformLocation(this.skyProg, 'uZenith'), frame.skyZenith[0] / 255, frame.skyZenith[1] / 255, frame.skyZenith[2] / 255);
    gl.uniform3f(gl.getUniformLocation(this.skyProg, 'uHorizon'), frame.skyHorizon[0] / 255, frame.skyHorizon[1] / 255, frame.skyHorizon[2] / 255);
    gl.uniform3fv(gl.getUniformLocation(this.skyProg, 'uSunEnu'), frame.sunEnu);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uSunAlt'), frame.sunAltDeg);
    gl.uniform3fv(gl.getUniformLocation(this.skyProg, 'uMoonEnu'), frame.moonEnu);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uMoonAlt'), frame.moonAltDeg);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uMoonPhase'), frame.moonPhaseFraction);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uDarkness'), frame.darkness);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uAtmosphere'), frame.showAtmosphere ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uGroundOpacity'), frame.groundOpacity);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uNightVision'), nv);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. Photographic Milky Way panorama
    if (frame.showMilkyWay && this.mwTex.tex && frame.darkness > 0.03) {
      const fovFade = Math.max(0, Math.min(1, (cam.fov - 0.35) / 2.6));
      const moonAtten = frame.showAtmosphere ? 1 - 0.28 * frame.moonGlow : 1;
      const mwOpacity = frame.milkyWayIntensity * Math.max(0, Math.min(1, (frame.darkness - 0.02) / 0.55)) * moonAtten * fovFade;
      if (mwOpacity > 0.015) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        gl.useProgram(this.mwProg);
        this.bindFullscreenQuad(this.mwProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.mwTex.tex);
        gl.uniform1i(gl.getUniformLocation(this.mwProg, 'uTex'), 0);
        gl.uniform2f(gl.getUniformLocation(this.mwProg, 'uHalfSize'), halfW, halfH);
        gl.uniform1f(gl.getUniformLocation(this.mwProg, 'uScale'), cam.scale);
        gl.uniform3fv(gl.getUniformLocation(this.mwProg, 'uForward'), cam.forward);
        gl.uniform3fv(gl.getUniformLocation(this.mwProg, 'uRight'), cam.right);
        gl.uniform3fv(gl.getUniformLocation(this.mwProg, 'uUp'), cam.up);
        gl.uniformMatrix3fv(gl.getUniformLocation(this.mwProg, 'uEnuToEqj'), false, enuToEqj);
        gl.uniform1f(gl.getUniformLocation(this.mwProg, 'uOpacity'), mwOpacity);
        gl.uniform1f(gl.getUniformLocation(this.mwProg, 'uAtmosphere'), frame.showAtmosphere ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(this.mwProg, 'uNightVision'), nv);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    // 3. Real DSO astrophotography quads (lazy-loaded)
    if (frame.showDeepSkyImages && frame.darkness > 0.06 && this.dsoList.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      gl.useProgram(this.dsoProg);
      gl.uniformMatrix3fv(gl.getUniformLocation(this.dsoProg, 'uEqjToEnu'), false, eqjToEnu);
      gl.uniform3fv(gl.getUniformLocation(this.dsoProg, 'uForward'), cam.forward);
      gl.uniform3fv(gl.getUniformLocation(this.dsoProg, 'uRight'), cam.right);
      gl.uniform3fv(gl.getUniformLocation(this.dsoProg, 'uUp'), cam.up);
      gl.uniform1f(gl.getUniformLocation(this.dsoProg, 'uScale'), cam.scale);
      gl.uniform2f(gl.getUniformLocation(this.dsoProg, 'uHalfSize'), halfW, halfH);
      gl.uniform1f(gl.getUniformLocation(this.dsoProg, 'uNightVision'), nv);
      gl.uniform1i(gl.getUniformLocation(this.dsoProg, 'uTex'), 0);

      const posLoc = gl.getAttribLocation(this.dsoProg, 'aEqj');
      const uvLoc = gl.getAttribLocation(this.dsoProg, 'aUv');
      const camHalfDiagRad = Math.atan(Math.hypot(halfW, halfH) / Math.max(1, cam.scale));
      const m = frame.eqjToEnu;
      const dsoBaseAlpha = Math.max(0, Math.min(1, (frame.darkness - 0.04) / 0.5)) * (frame.showAtmosphere ? 1 - 0.16 * frame.moonGlow : 1);

      gl.enableVertexAttribArray(posLoc);
      gl.enableVertexAttribArray(uvLoc);
      for (const item of this.dsoList) {
        const entry = this.dsoVertBuffers.get(item.file);
        if (!entry) continue;
        const c = entry.center;
        const nx = m[0][0] * c[0] + m[0][1] * c[1] + m[0][2] * c[2];
        const ny = m[1][0] * c[0] + m[1][1] * c[1] + m[1][2] * c[2];
        const nz = m[2][0] * c[0] + m[2][1] * c[1] + m[2][2] * c[2];
        if (frame.groundOpacity >= 0.99 && nz + Math.sin(entry.radiusRad) < -0.02) continue;
        const cosSep = nx * cam.forward[0] + ny * cam.forward[1] + nz * cam.forward[2];
        const angSep = Math.acos(Math.max(-1, Math.min(1, cosSep)));
        if (angSep > camHalfDiagRad + entry.radiusRad + 0.05) continue;
        const pxRadius = entry.radiusRad * cam.scale;
        if (pxRadius < 5.5) continue; // too tiny to load or see yet
        const tex = this.getDsoTex(item);
        if (!tex) continue;
        const sizeFade = Math.max(0, Math.min(1, (pxRadius - 5.5) / 22));
        gl.uniform1f(gl.getUniformLocation(this.dsoProg, 'uOpacity'), dsoBaseAlpha * sizeFade * 0.95);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.buf);
        gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 20, 0);
        gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 20, 12);
        gl.drawArrays(gl.TRIANGLES, 0, entry.count);
      }
      gl.disableVertexAttribArray(posLoc);
      gl.disableVertexAttribArray(uvLoc);
    }

    // 4. ~586,000 real Hipparcos + Gaia DR3 stars (GPU point sprites)
    if (frame.showStars && frame.starVisibility > 0.015 && frame.limitMag > -0.2) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.starsProg);
      gl.uniformMatrix3fv(gl.getUniformLocation(this.starsProg, 'uEqjToEnu'), false, eqjToEnu);
      gl.uniform3fv(gl.getUniformLocation(this.starsProg, 'uForward'), cam.forward);
      gl.uniform3fv(gl.getUniformLocation(this.starsProg, 'uRight'), cam.right);
      gl.uniform3fv(gl.getUniformLocation(this.starsProg, 'uUp'), cam.up);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uScale'), cam.scale);
      gl.uniform2f(gl.getUniformLocation(this.starsProg, 'uHalfSize'), halfW, halfH);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uDpr'), dpr);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uLimitMag'), frame.limitMag);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uStarVis'), frame.starVisibility);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uStarScale'), frame.starScale);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uAtmosphere'), frame.showAtmosphere ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uGroundClipZ'), frame.groundOpacity >= 0.99 ? -0.002 : -1.5);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uTime'), frame.timeSec);
      gl.uniform1f(gl.getUniformLocation(this.starsProg, 'uNightVision'), nv);

      const eqLoc = gl.getAttribLocation(this.starsProg, 'aEqj');
      const magLoc = gl.getAttribLocation(this.starsProg, 'aMag');
      const colLoc = gl.getAttribLocation(this.starsProg, 'aColor');
      gl.enableVertexAttribArray(eqLoc);
      gl.enableVertexAttribArray(magLoc);
      gl.enableVertexAttribArray(colLoc);

      const drawStarBuf = (buf: WebGLBuffer | null, count: number) => {
        if (!buf || count <= 0) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.vertexAttribPointer(eqLoc, 3, gl.FLOAT, false, 28, 0);
        gl.vertexAttribPointer(magLoc, 1, gl.FLOAT, false, 28, 12);
        gl.vertexAttribPointer(colLoc, 3, gl.FLOAT, false, 28, 16);
        gl.drawArrays(gl.POINTS, 0, count);
      };

      drawStarBuf(this.starMidBuf, this.starMidCount);
      if (frame.limitMag > 8.35) {
        drawStarBuf(this.starDeepBuf, this.starDeepCount);
      }

      gl.disableVertexAttribArray(eqLoc);
      gl.disableVertexAttribArray(magLoc);
      gl.disableVertexAttribArray(colLoc);
    }

    // 5. High-detail textured Moon & planets (when zoomed enough to show discs)
    if (frame.bodies.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const b of frame.bodies) {
        const depth = b.enu[0] * cam.forward[0] + b.enu[1] * cam.forward[1] + b.enu[2] * cam.forward[2];
        if (depth <= 0.02) continue;
        if (frame.groundOpacity >= 0.99 && b.enu[2] < -0.02) continue;
        const px = (cam.scale * (b.enu[0] * cam.right[0] + b.enu[1] * cam.right[1] + b.enu[2] * cam.right[2])) / depth;
        const py = (cam.scale * (b.enu[0] * cam.up[0] + b.enu[1] * cam.up[1] + b.enu[2] * cam.up[2])) / depth;
        const rawRPx = (b.angularRadiusDeg * DEG * cam.scale) / depth;
        // At telescope zoom (< 4°), keep giant planets slightly enlarged for crisp disc & ring inspection
        const zoomDiscBoost =
          !b.isMoon && cam.fov < 4.5
            ? Math.max(rawRPx, (b.isSaturn ? 18 : 22) * Math.min(1.6, 1.2 / Math.max(0.4, cam.fov)))
            : rawRPx;
        const rPx = Math.max(b.isMoon ? 5 : 3.2, zoomDiscBoost);
        if (Math.abs(px) > halfW + rPx * 3 || Math.abs(py) > halfH + rPx * 3) continue;
        const texSlot = this.planetTextures.get(b.id);
        if (!texSlot?.tex) continue;

        const cNdcX = px / halfW;
        const cNdcY = py / halfH;
        const rNdcX = rPx / halfW;
        const rNdcY = rPx / halfH;

        const drawRingHalf = (back: boolean) => {
          const ringTex = this.planetTextures.get('saturn_ring')?.tex;
          if (!ringTex) return;
          gl.useProgram(this.ringProg);
          const posLoc = gl.getAttribLocation(this.ringProg, 'aPos');
          gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
          gl.uniform2f(gl.getUniformLocation(this.ringProg, 'uCenterNdc'), cNdcX, cNdcY);
          gl.uniform2f(gl.getUniformLocation(this.ringProg, 'uRadiusNdc'), rNdcX * 2.35, rNdcY * 2.35);
          gl.uniform1f(gl.getUniformLocation(this.ringProg, 'uTilt'), b.tiltRad);
          gl.uniform1f(gl.getUniformLocation(this.ringProg, 'uBackPass'), back ? 1 : 0);
          gl.uniform1f(gl.getUniformLocation(this.ringProg, 'uNightVision'), nv);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, ringTex);
          gl.uniform1i(gl.getUniformLocation(this.ringProg, 'uRingTex'), 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gl.disableVertexAttribArray(posLoc);
        };

        if (b.isSaturn) drawRingHalf(true);

        gl.useProgram(this.bodyProg);
        const posLoc = gl.getAttribLocation(this.bodyProg, 'aPos');
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(gl.getUniformLocation(this.bodyProg, 'uCenterNdc'), cNdcX, cNdcY);
        gl.uniform2f(gl.getUniformLocation(this.bodyProg, 'uRadiusNdc'), rNdcX, rNdcY);
        gl.uniform3f(
          gl.getUniformLocation(this.bodyProg, 'uSunDir'),
          b.sunDirEnu[0] * cam.right[0] + b.sunDirEnu[1] * cam.right[1] + b.sunDirEnu[2] * cam.right[2],
          b.sunDirEnu[0] * cam.up[0] + b.sunDirEnu[1] * cam.up[1] + b.sunDirEnu[2] * cam.up[2],
          -(b.sunDirEnu[0] * cam.forward[0] + b.sunDirEnu[1] * cam.forward[1] + b.sunDirEnu[2] * cam.forward[2])
        );
        gl.uniform1f(gl.getUniformLocation(this.bodyProg, 'uIsMoon'), b.isMoon ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(this.bodyProg, 'uDarkness'), frame.darkness);
        gl.uniform1f(gl.getUniformLocation(this.bodyProg, 'uRot'), b.spinRad);
        gl.uniform1f(gl.getUniformLocation(this.bodyProg, 'uTilt'), b.tiltRad);
        gl.uniform1f(gl.getUniformLocation(this.bodyProg, 'uNightVision'), nv);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texSlot.tex);
        gl.uniform1i(gl.getUniformLocation(this.bodyProg, 'uTex'), 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disableVertexAttribArray(posLoc);

        if (b.isSaturn) drawRingHalf(false);
      }
    }

    // 6. Stellarium spherical panorama ground + Auto-X-Ray translucency
    if (frame.groundOpacity > 0.005) {
      const lTex = this.getLandscapeTex(frame.landscape);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.groundProg);
      this.bindFullscreenQuad(this.groundProg);
      gl.uniform2f(gl.getUniformLocation(this.groundProg, 'uHalfSize'), halfW, halfH);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uScale'), cam.scale);
      gl.uniform3fv(gl.getUniformLocation(this.groundProg, 'uForward'), cam.forward);
      gl.uniform3fv(gl.getUniformLocation(this.groundProg, 'uRight'), cam.right);
      gl.uniform3fv(gl.getUniformLocation(this.groundProg, 'uUp'), cam.up);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uHasTex'), lTex ? 1 : 0);
      if (lTex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, lTex);
        gl.uniform1i(gl.getUniformLocation(this.groundProg, 'uTex'), 0);
      }
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uTopAlt'), frame.landscape.topAlt);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uBottomAlt'), frame.landscape.bottomAlt);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uAzOffset'), frame.landscape.azOffsetDeg);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uGroundOpacity'), frame.groundOpacity);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uSunAlt'), frame.sunAltDeg);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uMoonGlow'), frame.moonGlow);
      gl.uniform3f(gl.getUniformLocation(this.groundProg, 'uHorizonCol'), frame.groundHorizon[0] / 255, frame.groundHorizon[1] / 255, frame.groundHorizon[2] / 255);
      gl.uniform3f(gl.getUniformLocation(this.groundProg, 'uMidCol'), frame.groundMid[0] / 255, frame.groundMid[1] / 255, frame.groundMid[2] / 255);
      gl.uniform3f(gl.getUniformLocation(this.groundProg, 'uNearCol'), frame.groundNear[0] / 255, frame.groundNear[1] / 255, frame.groundNear[2] / 255);
      gl.uniform3f(gl.getUniformLocation(this.groundProg, 'uFarRidgeCol'), frame.groundFarRidge[0] / 255, frame.groundFarRidge[1] / 255, frame.groundFarRidge[2] / 255);
      gl.uniform3f(gl.getUniformLocation(this.groundProg, 'uRidgeCol'), frame.groundRidge[0] / 255, frame.groundRidge[1] / 255, frame.groundRidge[2] / 255);
      gl.uniform3f(gl.getUniformLocation(this.groundProg, 'uSkyHorizonCol'), frame.skyHorizon[0] / 255, frame.skyHorizon[1] / 255, frame.skyHorizon[2] / 255);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, 'uNightVision'), nv);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  private bindFullscreenQuad(prog: WebGLProgram): void {
    const gl = this.gl;
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    if (this.mwTex.tex) gl.deleteTexture(this.mwTex.tex);
    for (const t of this.dsoTextures.values()) if (t.tex) gl.deleteTexture(t.tex);
    for (const e of this.dsoVertBuffers.values()) gl.deleteBuffer(e.buf);
    for (const t of this.planetTextures.values()) if (t.tex) gl.deleteTexture(t.tex);
    for (const t of this.landscapeTextures.values()) if (t.tex) gl.deleteTexture(t.tex);
    if (this.starMidBuf) gl.deleteBuffer(this.starMidBuf);
    if (this.starDeepBuf) gl.deleteBuffer(this.starDeepBuf);
    gl.deleteBuffer(this.quadBuf);
    gl.deleteProgram(this.skyProg);
    gl.deleteProgram(this.mwProg);
    gl.deleteProgram(this.dsoProg);
    gl.deleteProgram(this.starsProg);
    gl.deleteProgram(this.bodyProg);
    gl.deleteProgram(this.ringProg);
    gl.deleteProgram(this.groundProg);
  }
}
