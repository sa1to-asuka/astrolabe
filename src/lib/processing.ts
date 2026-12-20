import type { DbeSample, ImageAsset, ToneCurves } from './types';

export interface ProcessingParameters {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  mtfShadow: number;
  mtfMidtone: number;
  ghsStretch: number;
  ghsLocal: number;
  ghsSymmetry: number;
  temperature: number;
  tint: number;
  saturation: number;
  vibrance: number;
  bgOffset: [number, number, number];
  lightPollution: number;
  bandingReduction: number;
  scnr: number;
  lumaDenoise: number;
  chromaDenoise: number;
  hotPixelRemoval: number;
  starProtect: number;
  denoiseDetailPreserve: number;
  useRawLinear: boolean;
  clarity: number;
  milkyWay: number;
  starSize: number;
  defringe: number;
  dbeEnabled: boolean;
  dbeSamples: DbeSample[];
  dbeStrength: number;
  dbeSmoothing: number;
  dbeMode: 'subtract' | 'divide';
  starlessStretch: number;
  starColorBoost: number;
  layerView: 'combined' | 'starless' | 'starsOnly';
  vignetteAmount: number;
  vignetteMidpoint: number;
  curves: ToneCurves;
  rotateDeg: number;
  cropRect: [number, number, number, number];
}

export function defaultToneCurves(): ToneCurves {
  return {
    master: [[0, 0], [1, 1]],
    r: [[0, 0], [1, 1]],
    g: [[0, 0], [1, 1]],
    b: [[0, 0], [1, 1]]
  };
}

export const defaultProcessing: ProcessingParameters = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  mtfShadow: 0,
  mtfMidtone: 0.5,
  ghsStretch: 0,
  ghsLocal: 2.0,
  ghsSymmetry: 15,
  temperature: 0,
  tint: 0,
  saturation: 0,
  vibrance: 0,
  bgOffset: [0, 0, 0],
  lightPollution: 0,
  bandingReduction: 0,
  scnr: 0,
  lumaDenoise: 0,
  chromaDenoise: 0,
  hotPixelRemoval: 0,
  starProtect: 85,
  denoiseDetailPreserve: 20,
  useRawLinear: false,
  clarity: 0,
  milkyWay: 0,
  starSize: 0,
  defringe: 0,
  dbeEnabled: false,
  dbeSamples: [],
  dbeStrength: 85,
  dbeSmoothing: 35,
  dbeMode: 'subtract',
  starlessStretch: 0,
  starColorBoost: 0,
  layerView: 'combined',
  vignetteAmount: 0,
  vignetteMidpoint: 50,
  curves: defaultToneCurves(),
  rotateDeg: 0,
  cropRect: [0, 0, 1, 1]
};

export function isIdentityCurve(pts: [number, number][]): boolean {
  return pts.length <= 2 && pts.every(([x, y]) => Math.abs(x - y) < 0.004);
}

/** Fritsch-Carlson monotone cubic Hermite spline -> 256-entry Uint8Array LUT. */
export function buildMonotoneCurveLut(rawPts: [number, number][]): Uint8Array {
  const pts = rawPts
    .map(([x, y]): [number, number] => [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))])
    .sort((a, b) => a[0] - b[0]);
  const dedup: [number, number][] = [];
  for (const p of pts) {
    if (!dedup.length || Math.abs(p[0] - dedup[dedup.length - 1][0]) >= 0.001) dedup.push(p);
  }
  const lut = new Uint8Array(256);
  if (dedup.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i;
    return lut;
  }
  const n = dedup.length;
  const dx = new Array<number>(n - 1);
  const m = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-5, dedup[i + 1][0] - dedup[i][0]);
    m[i] = (dedup[i + 1][1] - dedup[i][1]) / dx[i];
  }
  const t = new Array<number>(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    t[i] = m[i - 1] * m[i] <= 0 ? 0 : 0.5 * (m[i - 1] + m[i]);
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(m[i]) < 1e-6) {
      t[i] = 0;
      t[i + 1] = 0;
    } else {
      const a = t[i] / m[i];
      const b = t[i + 1] / m[i];
      const s = a * a + b * b;
      if (s > 9) {
        const k = 3 / Math.sqrt(s);
        t[i] = k * a * m[i];
        t[i + 1] = k * b * m[i];
      }
    }
  }
  let seg = 0;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y: number;
    if (x <= dedup[0][0]) y = dedup[0][1];
    else if (x >= dedup[n - 1][0]) y = dedup[n - 1][1];
    else {
      while (seg + 1 < n - 1 && x > dedup[seg + 1][0]) seg++;
      const h = dx[seg];
      const u = Math.max(0, Math.min(1, (x - dedup[seg][0]) / h));
      const u2 = u * u;
      const u3 = u2 * u;
      y = (2 * u3 - 3 * u2 + 1) * dedup[seg][1]
        + (u3 - 2 * u2 + u) * h * t[seg]
        + (-2 * u3 + 3 * u2) * dedup[seg + 1][1]
        + (u3 - u2) * h * t[seg + 1];
    }
    lut[i] = Math.round(Math.max(0, Math.min(1, y)) * 255);
  }
  return lut;
}

export interface ApscDenoiseMode {
  id: 'light' | 'apsc' | 'heavy';
  name: string;
  badge?: string;
  description: string;
  lumaDenoise: number;
  chromaDenoise: number;
  hotPixelRemoval: number;
  bandingReduction: number;
  starProtect: number;
  denoiseDetailPreserve: number;
}

export const apscDenoiseModes: ApscDenoiseMode[] = [
  {
    id: 'light',
    name: '轻度保细节',
    description: '低 ISO · 保留微弱星云颗粒',
    lumaDenoise: 42,
    chromaDenoise: 68,
    hotPixelRemoval: 35,
    bandingReduction: 15,
    starProtect: 90,
    denoiseDetailPreserve: 38
  },
  {
    id: 'apsc',
    name: '半画幅高感',
    badge: '推荐',
    description: '针对 Z30 / A6400 等 APS-C 夜空彩斑与颗粒',
    lumaDenoise: 75,
    chromaDenoise: 90,
    hotPixelRemoval: 65,
    bandingReduction: 35,
    starProtect: 86,
    denoiseDetailPreserve: 20
  },
  {
    id: 'heavy',
    name: '极暗强降噪',
    description: '超高 ISO · 深度抹平暗部噪点斑块',
    lumaDenoise: 92,
    chromaDenoise: 98,
    hotPixelRemoval: 80,
    bandingReduction: 55,
    starProtect: 84,
    denoiseDetailPreserve: 10
  }
];

export const processingPresets: {
  id: string;
  name: string;
  description: string;
  parameters: ProcessingParameters;
}[] = [
  {
    id: 'natural',
    name: '自然降噪',
    description: '净空降噪且保留蓝黑夜空原色',
    parameters: {
      ...defaultProcessing,
      shadows: 8,
      vibrance: 8,
      lumaDenoise: 52,
      chromaDenoise: 76,
      hotPixelRemoval: 45,
      starProtect: 86,
      denoiseDetailPreserve: 24
    }
  },
  {
    id: 'highIso',
    name: '高 ISO 强降噪',
    description: '6 尺度小波 + 双尺度 NLM 去彩斑',
    parameters: {
      ...defaultProcessing,
      lumaDenoise: 78,
      chromaDenoise: 92,
      hotPixelRemoval: 65,
      bandingReduction: 42,
      defringe: 35,
      starProtect: 86,
      denoiseDetailPreserve: 18
    }
  },
  {
    id: 'milky',
    name: '银河尘埃',
    description: 'GHS 拉伸、去光害并微缩星点',
    parameters: {
      ...defaultProcessing,
      ghsStretch: 26,
      ghsLocal: 2.5,
      ghsSymmetry: 12,
      lightPollution: 42,
      lumaDenoise: 32,
      chromaDenoise: 58,
      hotPixelRemoval: 32,
      milkyWay: 48,
      clarity: 14,
      starSize: -18,
      vibrance: 16
    }
  },
  {
    id: 'quiet',
    name: '去光害深空',
    description: '压制橙黄光害，还原冷峻深空',
    parameters: {
      ...defaultProcessing,
      ghsStretch: 34,
      ghsLocal: 3.0,
      ghsSymmetry: 10,
      lightPollution: 68,
      lumaDenoise: 42,
      chromaDenoise: 68,
      scnr: 15,
      defringe: 30,
      starSize: -14,
      vibrance: 14
    }
  },
  {
    id: 'warm',
    name: '暖调银心',
    description: '暖色星云与柔和恒星过渡',
    parameters: {
      ...defaultProcessing,
      temperature: 14,
      tint: 4,
      ghsStretch: 20,
      lightPollution: 30,
      lumaDenoise: 30,
      chromaDenoise: 54,
      milkyWay: 34,
      vibrance: 16
    }
  }
];

const sourceVertexShader = `
  attribute vec2 a_position;
  varying vec2 v_uv;
  void main() {
    v_uv = vec2(a_position.x * .5 + .5, .5 - a_position.y * .5);
    gl_Position = vec4(a_position, 0., 1.);
  }
`;

const quadVertexShader = `
  attribute vec2 a_position;
  varying vec2 v_uv;
  void main() {
    v_uv = a_position * .5 + .5;
    gl_Position = vec4(a_position, 0., 1.);
  }
`;

// Pass 1: Linearize, Hot-pixel remove, BG offset, Light Pollution, Luminance-preserving SCNR, Star Mask -> Pack Oklab
const calibFragmentShader = `
  precision highp float;
  varying vec2 v_uv;
  uniform sampler2D u_source;
  uniform vec2 u_texel;
  uniform vec3 u_bg_offset;
  uniform float u_light_pollution;
  uniform float u_scnr;
  uniform float u_hot_pixel;
  uniform float u_sky_fraction;

  float lum(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }

  vec3 toLinear(vec3 s) {
    vec3 lo = s / 12.92;
    vec3 hi = pow(max((s + .055) / 1.055, .000001), vec3(2.4));
    return mix(lo, hi, step(vec3(.04045), s));
  }

  vec3 rgbToOklab(vec3 p) {
    float l = pow(max(.000001, .41222147 * p.r + .53633254 * p.g + .05144599 * p.b), 1. / 3.);
    float m = pow(max(.000001, .21190350 * p.r + .68069955 * p.g + .10739696 * p.b), 1. / 3.);
    float s = pow(max(.000001, .08830246 * p.r + .28171884 * p.g + .62997870 * p.b), 1. / 3.);
    return vec3(
      .21045426 * l + .79361779 * m - .00407205 * s,
      1.97799850 * l - 2.42859221 * m + .45059371 * s,
      .02590404 * l + .78277177 * m - .80867577 * s
    );
  }

  void main() {
    vec3 center = toLinear(texture2D(u_source, v_uv).rgb);
    float cLum = lum(center);

    // 3x3 stats + 4-neighbor smoothed luma so single-pixel shot noise doesn't trigger star protection
    vec3 avg3 = vec3(0.);
    float maxN = 0.;
    float smooth4 = cLum * .5;
    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        vec3 s = toLinear(texture2D(u_source, v_uv + vec2(float(dx), float(dy)) * u_texel).rgb);
        avg3 += s;
        float sl = lum(s);
        if (dx != 0 || dy != 0) maxN = max(maxN, sl);
        if (dx * dx + dy * dy == 1) smooth4 += sl * .125;
      }
    }
    avg3 /= 9.;
    float avgL = lum(avg3);

    if (u_hot_pixel > .5) {
      if (cLum > avgL + .035 && cLum > maxN * 1.48) {
        center = mix(center, avg3, clamp(u_hot_pixel / 100., 0., 1.));
      }
    }

    float prominence = smooth4 - avgL;
    float starMask = smoothstep(max(.018, avgL * .18), max(.065, avgL * .58), prominence);
    float skyMask = 1. - smoothstep(u_sky_fraction - .02, u_sky_fraction + .055, v_uv.y);

    // Background neutralization offset
    center = max(center - u_bg_offset * skyMask, 0.);

    // Broad light pollution estimation & neutralization
    if (u_light_pollution > .5) {
      float lp = clamp(u_light_pollution / 100., 0., 1.) * skyMask;
      vec2 wOff = u_texel * 28.;
      vec3 broad = (
        toLinear(texture2D(u_source, v_uv + vec2(wOff.x, 0.)).rgb) +
        toLinear(texture2D(u_source, v_uv - vec2(wOff.x, 0.)).rgb) +
        toLinear(texture2D(u_source, v_uv + vec2(0., wOff.y)).rgb) +
        toLinear(texture2D(u_source, v_uv - vec2(0., wOff.y)).rgb)
      ) * .25;
      float bL = lum(broad);
      float bgW = 1. - smoothstep(.04, .36, bL);
      vec3 targetSky = vec3(bL * .94, bL, bL * 1.08) * .48;
      center = max(center - max(broad - targetSky, 0.) * bgW * .60 * lp, 0.);
    }

    // Luminance-preserving SCNR
    if (u_scnr > .5) {
      float avgRB = .5 * (center.r + center.b);
      if (center.g > avgRB) {
        float oL = lum(center);
        center.g = mix(center.g, avgRB, clamp(u_scnr / 100., 0., 1.));
        float nL = max(lum(center), .00001);
        center *= clamp(oL / nL, .5, 1.6);
      }
    }

    vec3 lab = rgbToOklab(center);
    gl_FragColor = vec4(
      clamp(lab.x, 0., 1.),
      clamp(lab.y * 1.25 + .5, 0., 1.),
      clamp(lab.z * 1.25 + .5, 0., 1.),
      starMask
    );
  }
`;

// Passes 2-4: À Trous B3-spline 5x5 wavelet shrinkage in Oklab (Non-Negative Garrote)
const waveletFragmentShader = `
  precision highp float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform vec2 u_texel;
  uniform float u_step;
  uniform float u_luma_thresh;
  uniform float u_chroma_thresh;
  uniform float u_star_protect;

  float garrote(float w, float lambda) {
    if (lambda <= .0001) return w;
    float aw = abs(w);
    if (aw <= lambda) return 0.;
    float r = lambda / aw;
    return w * (1. - r * r);
  }

  void main() {
    vec4 cur = texture2D(u_tex, v_uv);

    vec3 smoothLab = vec3(0.);
    for (int dy = -2; dy <= 2; dy++) {
      float wy = (dy == -2 || dy == 2) ? 1. / 16. : (dy == -1 || dy == 1) ? 4. / 16. : 6. / 16.;
      for (int dx = -2; dx <= 2; dx++) {
        float wx = (dx == -2 || dx == 2) ? 1. / 16. : (dx == -1 || dx == 1) ? 4. / 16. : 6. / 16.;
        vec2 uv = clamp(v_uv + vec2(float(dx), float(dy)) * u_step * u_texel, vec2(0.), vec2(1.));
        smoothLab += texture2D(u_tex, uv).rgb * (wx * wy);
      }
    }

    vec3 detail = cur.rgb - smoothLab;
    float protect = clamp(cur.a * u_star_protect, 0., .96);
    float lOut = smoothLab.r + garrote(detail.r, u_luma_thresh * (1. - protect));
    float aOut = smoothLab.g + garrote(detail.g, u_chroma_thresh * (1. - protect * .25));
    float bOut = smoothLab.b + garrote(detail.b, u_chroma_thresh * (1. - protect * .25));
    gl_FragColor = vec4(clamp(lOut, 0., 1.), clamp(aOut, 0., 1.), clamp(bOut, 0., 1.), cur.a);
  }
`;

// Pass 5: Oklab -> RGB, Defringe, MTF, GHS, Tone, WB, Color, Milky Way & Clarity, Star Size -> sRGB
const finishFragmentShader = `
  precision highp float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform vec2 u_texel;
  uniform float u_exposure;
  uniform float u_contrast;
  uniform float u_highlights;
  uniform float u_shadows;
  uniform float u_whites;
  uniform float u_blacks;
  uniform float u_mtf_shadow;
  uniform float u_mtf_midtone;
  uniform float u_ghs_stretch;
  uniform float u_ghs_local;
  uniform float u_ghs_sym;
  uniform float u_temperature;
  uniform float u_tint;
  uniform float u_saturation;
  uniform float u_vibrance;
  uniform float u_clarity;
  uniform float u_milky;
  uniform float u_star_size;
  uniform float u_defringe;
  uniform float u_sky_fraction;
  uniform float u_vignette_amount;
  uniform float u_vignette_mid;
  uniform float u_curve_active;
  uniform sampler2D u_curve_lut;

  float lum(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }

  vec3 oklabToRgb(vec3 lab) {
    float l_ = lab.x + .39633778 * lab.y + .21580376 * lab.z;
    float m_ = lab.x - .10556135 * lab.y - .06385417 * lab.z;
    float s_ = lab.x - .08948418 * lab.y - 1.29148555 * lab.z;
    float l = max(0., l_); l = l * l * l;
    float m = max(0., m_); m = m * m * m;
    float s = max(0., s_); s = s * s * s;
    return max(vec3(
      4.07674166 * l - 3.30771159 * m + .23096993 * s,
      -1.26843800 * l + 2.60975740 * m - .34131940 * s,
      -.00419609 * l - .70341861 * m + 1.70761470 * s
    ), 0.);
  }

  vec3 unpackSample(vec2 uv) {
    vec4 p = texture2D(u_tex, clamp(uv, vec2(0.), vec2(1.)));
    return oklabToRgb(vec3(p.r, (p.g - .5) / 1.25, (p.b - .5) / 1.25));
  }

  float evalGhsSide(float dist, float d, float b) {
    if (abs(b) < .001) return 1. - exp(-d * dist);
    if (b > 0.) return 1. - pow(max(1. + d * b * dist, .000001), -1. / b);
    float bp = -b;
    return pow(max(1. + d * bp * dist, .000001), 1. / bp) - 1.;
  }

  float applyGhs(float x, float d, float b, float sp) {
    float lo = evalGhsSide(sp, d, b);
    float hi = evalGhsSide(1. - sp, d, b);
    float tot = max(lo + hi, .00001);
    if (x <= sp) return clamp((lo - evalGhsSide(sp - x, d, b)) / tot, 0., 1.);
    return clamp((lo + evalGhsSide(x - sp, d, b)) / tot, 0., 1.);
  }

  vec3 toSrgb(vec3 c) {
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(max(c, .000001), vec3(1. / 2.4)) - .055;
    return mix(lo, hi, step(vec3(.0031308), c));
  }

  void main() {
    vec4 encoded = texture2D(u_tex, v_uv);
    float starMask = encoded.a;
    vec3 rgb = oklabToRgb(vec3(encoded.r, (encoded.g - .5) / 1.25, (encoded.b - .5) / 1.25));

    // In FBO coordinates, v_uv.y = 1 is TOP of photo
    float skyMask = smoothstep(1. - u_sky_fraction - .02, 1. - u_sky_fraction + .055, v_uv.y);

    // Star defringe
    if (u_defringe > .5) {
      float halo = starMask;
      halo = max(halo, texture2D(u_tex, v_uv + vec2(u_texel.x * 2., 0.)).a);
      halo = max(halo, texture2D(u_tex, v_uv - vec2(u_texel.x * 2., 0.)).a);
      halo = max(halo, texture2D(u_tex, v_uv + vec2(0., u_texel.y * 2.)).a);
      halo = max(halo, texture2D(u_tex, v_uv - vec2(0., u_texel.y * 2.)).a);
      float mag = min(max(rgb.r - rgb.g, 0.), max(rgb.b - rgb.g, 0.));
      if (mag > .005 && halo > .02) {
        float drop = mag * clamp((u_defringe / 100.) * halo, 0., 1.);
        rgb.r = max(rgb.g, rgb.r - drop);
        rgb.b = max(rgb.g, rgb.b - drop);
      }
    }

    vec3 lin = rgb * pow(2., u_exposure);

    // MTF Levels
    if (u_mtf_shadow > .001 || abs(u_mtf_midtone - .5) > .005) {
      float l = max(lum(lin), .00001);
      float normed = clamp((l - u_mtf_shadow) / max(1. - u_mtf_shadow, .0001), 0., 1.);
      float stretched = normed;
      if (abs(u_mtf_midtone - .5) >= .0001) {
        stretched = clamp((u_mtf_midtone - 1.) * normed / ((2. * u_mtf_midtone - 1.) * normed - u_mtf_midtone), 0., 1.);
      }
      lin *= stretched / l;
    }

    // Generalized Hyperbolic Stretch
    if (u_ghs_stretch > .5) {
      float d = (clamp(u_ghs_stretch, 0., 100.) / 100.) * 14.;
      float l = max(lum(lin), .00001);
      float stretched = applyGhs(clamp(l, 0., 1.), d, clamp(u_ghs_local, -5., 15.), clamp(u_ghs_sym / 100., 0., 1.) * .45);
      lin *= stretched / l;
    }

    float l = max(lum(lin), .00001);
    lin = max(lin + (1. - smoothstep(.02, .55, l)) * (u_shadows / 100.) * vec3(.065, .068, .075), 0.);
    lin *= 1. + (u_highlights / 100.) * smoothstep(.40, 1., l) * .42;
    lin *= 1. + (u_whites / 100.) * smoothstep(.55, 1., l) * .38;
    lin *= max(.1, 1. - (u_blacks / 100.) * (1. - smoothstep(0., .22, l)) * .45);
    lin = max((lin - .18) * (1. + u_contrast / 100.) + .18, 0.);

    // White Balance + Saturation/Vibrance
    vec3 bal = lin;
    bal.r *= 1. + u_temperature * .0022;
    bal.b *= 1. - u_temperature * .0022;
    bal.g *= 1. + u_tint * .0014;
    bal.r *= 1. - max(u_tint, 0.) * .0004;
    bal.b *= 1. - max(u_tint, 0.) * .0004;

    float gray = lum(bal);
    float chroma = max(max(bal.r, bal.g), bal.b) - min(min(bal.r, bal.g), bal.b);
    float satF = max(0., (1. + u_saturation / 100.) * (1. + (u_vibrance / 100.) * (1. - clamp(chroma * 2.2, 0., 1.))));
    bal = max(mix(vec3(gray), bal, satF), 0.);

    // Local contrast Clarity & Milky Way
    vec2 mOff = u_texel * 3.5;
    vec3 medBlur = (
      unpackSample(v_uv + vec2(mOff.x, 0.)) + unpackSample(v_uv - vec2(mOff.x, 0.)) +
      unpackSample(v_uv + vec2(0., mOff.y)) + unpackSample(v_uv - vec2(0., mOff.y))
    ) * .25 * pow(2., u_exposure);
    bal = max(bal + (rgb * pow(2., u_exposure) - medBlur) * (u_clarity / 100.) * .38, 0.);

    if (u_milky > .5) {
      vec2 bOff = u_texel * 14.;
      vec3 broadBlur = (
        unpackSample(v_uv + vec2(bOff.x, 0.)) + unpackSample(v_uv - vec2(bOff.x, 0.)) +
        unpackSample(v_uv + vec2(0., bOff.y)) + unpackSample(v_uv - vec2(0., bOff.y))
      ) * .25 * pow(2., u_exposure);
      float bl = lum(bal);
      float dustMask = smoothstep(.015, .14, bl) * (1. - smoothstep(.45, .85, bl));
      bal = max(bal + (rgb * pow(2., u_exposure) - broadBlur) * skyMask * dustMask * (u_milky / 100.) * .48, 0.);
    }

    // Star size control
    if (u_star_size < -.5) {
      vec3 min3 = rgb;
      for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
          min3 = min(min3, unpackSample(v_uv + vec2(float(dx), float(dy)) * u_texel));
        }
      }
      float shrink = clamp(-u_star_size / 100., 0., 1.) * .72 * starMask * skyMask;
      bal = mix(bal, min3 * pow(2., u_exposure), shrink);
    } else if (u_star_size > .5) {
      float boost = clamp(u_star_size / 100., 0., 1.) * .65 * starMask * skyMask;
      bal = max(bal + max(rgb * pow(2., u_exposure) - medBlur, 0.) * boost, 0.);
    }

    // Soft filmic shoulder (preserves pinpoint star core peak above 97% while rolling off >1.0 highlights)
    vec3 filmic = bal;
    filmic.r = filmic.r <= .88 ? filmic.r : .88 + (filmic.r - .88) / (1. + (filmic.r - .88) * 2.2);
    filmic.g = filmic.g <= .88 ? filmic.g : .88 + (filmic.g - .88) / (1. + (filmic.g - .88) * 2.2);
    filmic.b = filmic.b <= .88 ? filmic.b : .88 + (filmic.b - .88) / (1. + (filmic.b - .88) * 2.2);

    // Radial vignette compensation
    if (abs(u_vignette_amount) > .5) {
      float vr = length(v_uv - vec2(.5, .5)) / .7071;
      float vfall = smoothstep(clamp(u_vignette_mid / 100., .1, .95) * .35, 1.05, vr);
      float vgain = clamp(1. + (u_vignette_amount / 100.) * vfall * .85, .15, 2.2);
      filmic *= vgain;
    }

    vec3 outSrgb = toSrgb(clamp(filmic, 0., 1.));
    if (u_curve_active > .5) {
      float cr = texture2D(u_curve_lut, vec2(outSrgb.r, .5)).r;
      float cg = texture2D(u_curve_lut, vec2(outSrgb.g, .5)).g;
      float cb = texture2D(u_curve_lut, vec2(outSrgb.b, .5)).b;
      outSrgb.r = texture2D(u_curve_lut, vec2(cr, .5)).a;
      outSrgb.g = texture2D(u_curve_lut, vec2(cg, .5)).a;
      outSrgb.b = texture2D(u_curve_lut, vec2(cb, .5)).a;
    }

    gl_FragColor = vec4(clamp(outSrgb, 0., 1.), 1.);
  }
`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('无法创建 WebGL 着色器');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || '未知着色器错误';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext, vsrc: string, fsrc: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('无法创建 WebGL 程序');
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vsrc));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fsrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || '无法链接 WebGL 程序');
  }
  return program;
}

export const processingShaders = {
  sourceVertex: sourceVertexShader,
  quadVertex: quadVertexShader,
  calib: calibFragmentShader,
  wavelet: waveletFragmentShader,
  finish: finishFragmentShader
};

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
}

const previewCanvasCache = new Map<string, HTMLCanvasElement>();
const MAX_PREVIEW_CACHE = 6;

export class ImageRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private readonly calibProg: WebGLProgram;
  private readonly waveletProg: WebGLProgram;
  private readonly finishProg: WebGLProgram;
  private readonly vbo: WebGLBuffer | null;
  private readonly sourceTex: WebGLTexture;
  private readonly curveLutTex: WebGLTexture;
  private readonly curveData = new Uint8Array(256 * 4);
  private readonly uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private fboA: FboTarget | null = null;
  private fboB: FboTarget | null = null;
  private fboW = 0;
  private fboH = 0;
  private histCanvas: HTMLCanvasElement | null = null;
  private loadGeneration = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('当前设备未提供 WebGL 图像处理支持');
    this.gl = gl;

    this.calibProg = createProgram(gl, sourceVertexShader, calibFragmentShader);
    this.waveletProg = createProgram(gl, quadVertexShader, waveletFragmentShader);
    this.finishProg = createProgram(gl, quadVertexShader, finishFragmentShader);

    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    for (const prog of [this.calibProg, this.waveletProg, this.finishProg]) {
      const loc = gl.getAttribLocation(prog, 'a_position');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      this.uniforms.set(prog, new Map());
    }

    const tex = gl.createTexture();
    if (!tex) throw new Error('无法创建图像纹理');
    this.sourceTex = tex;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const lutTex = gl.createTexture();
    if (!lutTex) throw new Error('无法创建曲线纹理');
    this.curveLutTex = lutTex;
    for (let i = 0; i < 256; i++) {
      this.curveData[i * 4] = i;
      this.curveData[i * 4 + 1] = i;
      this.curveData[i * 4 + 2] = i;
      this.curveData[i * 4 + 3] = i;
    }
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.curveData);
  }

  private uniform(prog: WebGLProgram, name: string): WebGLUniformLocation | null {
    const cache = this.uniforms.get(prog)!;
    if (!cache.has(name)) cache.set(name, this.gl.getUniformLocation(prog, name));
    return cache.get(name) ?? null;
  }

  private createTarget(w: number, h: number): FboTarget {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex };
  }

  private ensureTargets(w: number, h: number) {
    if (this.fboW === w && this.fboH === h && this.fboA && this.fboB) return;
    const gl = this.gl;
    if (this.fboA) { gl.deleteFramebuffer(this.fboA.fbo); gl.deleteTexture(this.fboA.tex); }
    if (this.fboB) { gl.deleteFramebuffer(this.fboB.fbo); gl.deleteTexture(this.fboB.tex); }
    this.fboA = this.createTarget(w, h);
    this.fboB = this.createTarget(w, h);
    this.fboW = w;
    this.fboH = h;
  }

  async load(url: string, maxEdge?: number): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.loadGeneration;
    const cacheKey = maxEdge ? `${url}#${maxEdge}` : '';
    let texSource: TexImageSource | null = null;
    let closeSource: (() => void) | null = null;
    let w = 0, h = 0;

    if (cacheKey && previewCanvasCache.has(cacheKey)) {
      const cached = previewCanvasCache.get(cacheKey)!;
      previewCanvasCache.delete(cacheKey);
      previewCanvasCache.set(cacheKey, cached);
      texSource = cached;
      w = cached.width;
      h = cached.height;
    } else {
      const source = await loadTextureSource(url);
      if (this.disposed || generation !== this.loadGeneration) {
        source.close();
        return;
      }
      const scale = maxEdge ? Math.min(1, maxEdge / Math.max(source.width, source.height)) : 1;
      w = Math.max(1, Math.round(source.width * scale));
      h = Math.max(1, Math.round(source.height * scale));
      if (cacheKey) {
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const ctx = off.getContext('2d');
        if (ctx) {
          ctx.drawImage(source.image as CanvasImageSource, 0, 0, w, h);
          source.close();
          if (previewCanvasCache.size >= MAX_PREVIEW_CACHE) {
            const oldestKey = previewCanvasCache.keys().next().value;
            if (oldestKey !== undefined) previewCanvasCache.delete(oldestKey);
          }
          previewCanvasCache.set(cacheKey, off);
          texSource = off;
        } else {
          texSource = source.image;
          closeSource = () => source.close();
        }
      } else {
        texSource = source.image;
        closeSource = () => source.close();
      }
    }

    try {
      if (this.disposed || generation !== this.loadGeneration || !texSource) return;
      this.canvas.width = w;
      this.canvas.height = h;
      const gl = this.gl;
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texSource);
      } catch (cause) {
        throw new Error(`无法把本地照片上传到 GPU。${cause instanceof Error ? cause.message : ''}`);
      }
      this.ensureTargets(w, h);
    } finally {
      closeSource?.();
    }
  }

  render(params: ProcessingParameters, skyFraction = 1): void {
    if (this.disposed || !this.fboA || !this.fboB) return;
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const tx = 1 / w;
    const ty = 1 / h;
    const skyF = Math.max(0.01, Math.min(1, skyFraction));

    gl.viewport(0, 0, w, h);

    // Pass 1 -> fboA
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA.fbo);
    gl.useProgram(this.calibProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.uniform1i(this.uniform(this.calibProg, 'u_source'), 0);
    gl.uniform2f(this.uniform(this.calibProg, 'u_texel'), tx, ty);
    gl.uniform3f(this.uniform(this.calibProg, 'u_bg_offset'), params.bgOffset[0], params.bgOffset[1], params.bgOffset[2]);
    gl.uniform1f(this.uniform(this.calibProg, 'u_light_pollution'), params.lightPollution);
    gl.uniform1f(this.uniform(this.calibProg, 'u_scnr'), params.scnr);
    gl.uniform1f(this.uniform(this.calibProg, 'u_hot_pixel'), params.hotPixelRemoval);
    gl.uniform1f(this.uniform(this.calibProg, 'u_sky_fraction'), skyF);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // Passes 2-5: 4-scale À Trous B3-spline wavelet shrinkage in Oklab
    let current = this.fboA;
    let spare = this.fboB;
    if (params.lumaDenoise > 0.5 || params.chromaDenoise > 0.5) {
      const lK = Math.pow(Math.max(0, Math.min(1, params.lumaDenoise / 100)), 0.85);
      const cK = Math.pow(Math.max(0, Math.min(1, params.chromaDenoise / 100)), 0.85);
      const protectK = Math.max(0, Math.min(1, params.starProtect / 100));
      const steps = [1, 2, 4, 8];
      const lScale = [0.095, 0.072, 0.048, 0.026];
      const cScale = [0.145, 0.125, 0.105, 0.085];
      gl.useProgram(this.waveletProg);
      for (let i = 0; i < steps.length; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, spare.fbo);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, current.tex);
        gl.uniform1i(this.uniform(this.waveletProg, 'u_tex'), 0);
        gl.uniform2f(this.uniform(this.waveletProg, 'u_texel'), tx, ty);
        gl.uniform1f(this.uniform(this.waveletProg, 'u_step'), steps[i]);
        gl.uniform1f(this.uniform(this.waveletProg, 'u_luma_thresh'), lK * lScale[i]);
        gl.uniform1f(this.uniform(this.waveletProg, 'u_chroma_thresh'), cK * cScale[i]);
        gl.uniform1f(this.uniform(this.waveletProg, 'u_star_protect'), protectK);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        const tmp = current;
        current = spare;
        spare = tmp;
      }
    }

    // Pass 6 -> Screen Canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.finishProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, current.tex);
    const u1f = (n: string, v: number) => gl.uniform1f(this.uniform(this.finishProg, n), v);
    gl.uniform1i(this.uniform(this.finishProg, 'u_tex'), 0);
    gl.uniform2f(this.uniform(this.finishProg, 'u_texel'), tx, ty);
    u1f('u_exposure', params.exposure);
    u1f('u_contrast', params.contrast);
    u1f('u_highlights', params.highlights);
    u1f('u_shadows', params.shadows);
    u1f('u_whites', params.whites);
    u1f('u_blacks', params.blacks);
    u1f('u_mtf_shadow', params.mtfShadow);
    u1f('u_mtf_midtone', params.mtfMidtone);
    u1f('u_ghs_stretch', params.ghsStretch);
    u1f('u_ghs_local', params.ghsLocal);
    u1f('u_ghs_sym', params.ghsSymmetry);
    u1f('u_temperature', params.temperature);
    u1f('u_tint', params.tint);
    u1f('u_saturation', params.saturation);
    u1f('u_vibrance', params.vibrance);
    u1f('u_clarity', params.clarity);
    u1f('u_milky', params.milkyWay);
    u1f('u_star_size', params.starSize);
    u1f('u_defringe', params.defringe);
    u1f('u_sky_fraction', skyF);
    u1f('u_vignette_amount', params.vignetteAmount);
    u1f('u_vignette_mid', params.vignetteMidpoint);
    const curvesActive = params.curves
      ? !isIdentityCurve(params.curves.master)
        || !isIdentityCurve(params.curves.r)
        || !isIdentityCurve(params.curves.g)
        || !isIdentityCurve(params.curves.b)
      : false;
    u1f('u_curve_active', curvesActive ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
    if (curvesActive && params.curves) {
      const lr = buildMonotoneCurveLut(params.curves.r);
      const lg = buildMonotoneCurveLut(params.curves.g);
      const lb = buildMonotoneCurveLut(params.curves.b);
      const lm = buildMonotoneCurveLut(params.curves.master);
      for (let i = 0; i < 256; i++) {
        this.curveData[i * 4] = lr[i];
        this.curveData[i * 4 + 1] = lg[i];
        this.curveData[i * 4 + 2] = lb[i];
        this.curveData[i * 4 + 3] = lm[i];
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.curveData);
    }
    gl.uniform1i(this.uniform(this.finishProg, 'u_curve_lut'), 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  sampleHistogram(): [number[], number[], number[]] {
    const r = new Array<number>(256).fill(0);
    const g = new Array<number>(256).fill(0);
    const b = new Array<number>(256).fill(0);
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (this.disposed || !w || !h) return [r, g, b];
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 40000)));
    const sw = Math.max(1, Math.floor(w / step));
    const sh = Math.max(1, Math.floor(h / step));
    const tmp = (this.histCanvas ??= document.createElement('canvas'));
    if (tmp.width !== sw) tmp.width = sw;
    if (tmp.height !== sh) tmp.height = sh;
    const ctx = tmp.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [r, g, b];
    ctx.drawImage(this.canvas, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    for (let i = 0; i < data.length; i += 4) {
      r[data[i]]++;
      g[data[i + 1]]++;
      b[data[i + 2]]++;
    }
    return [r, g, b];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (this.fboA) { gl.deleteFramebuffer(this.fboA.fbo); gl.deleteTexture(this.fboA.tex); }
    if (this.fboB) { gl.deleteFramebuffer(this.fboB.fbo); gl.deleteTexture(this.fboB.tex); }
    gl.deleteTexture(this.sourceTex);
    gl.deleteTexture(this.curveLutTex);
    gl.deleteBuffer(this.vbo);
    gl.deleteProgram(this.calibProg);
    gl.deleteProgram(this.waveletProg);
    gl.deleteProgram(this.finishProg);
    this.fboA = null;
    this.fboB = null;
    this.histCanvas = null;
  }
}

interface TextureSource {
  image: TexImageSource;
  width: number;
  height: number;
  close(): void;
}

function imageDimensions(image: TexImageSource): [number, number] {
  if (image instanceof HTMLImageElement) return [image.naturalWidth, image.naturalHeight];
  if (image instanceof HTMLVideoElement) return [image.videoWidth, image.videoHeight];
  if (image instanceof VideoFrame) return [image.displayWidth, image.displayHeight];
  return [image.width, image.height];
}

async function loadTextureSource(url: string): Promise<TextureSource> {
  const response = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'force-cache' });
  if (!response.ok) throw new Error(`无法读取本地照片（HTTP ${response.status}）`);
  const blob = await response.blob();
  if (!blob.size) throw new Error('本地照片内容为空');

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, {
        imageOrientation: 'none',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none'
      });
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      try {
        const bitmap = await createImageBitmap(blob);
        return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
      } catch {
        // Fall through
      }
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.decoding = 'async';
  image.src = objectUrl;
  try {
    await image.decode();
    const [width, height] = imageDimensions(image);
    if (!width || !height) throw new Error('无法取得照片像素尺寸');
    return {
      image,
      width,
      height,
      close: () => {
        image.removeAttribute('src');
        URL.revokeObjectURL(objectUrl);
      }
    };
  } catch (cause) {
    URL.revokeObjectURL(objectUrl);
    throw new Error(`WebView2 无法解码这张照片。${cause instanceof Error ? ` ${cause.message}` : ''}`);
  }
}

export async function renderProcessedDataUrl(
  sourceUrl: string,
  _asset: ImageAsset,
  params: ProcessingParameters,
  skyFraction = 1
): Promise<string> {
  const canvas = document.createElement('canvas');
  const renderer = new ImageRenderer(canvas);
  try {
    await renderer.load(sourceUrl);
    renderer.render(params, skyFraction);
    return canvas.toDataURL('image/png');
  } finally {
    renderer.dispose();
  }
}
