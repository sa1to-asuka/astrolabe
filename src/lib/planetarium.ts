import {
  Body,
  Equator,
  Horizon,
  Illumination,
  MoonPhase,
  Observer,
  Rotation_EQJ_HOR,
  SearchAltitude,
  SearchRiseSet
} from 'astronomy-engine';
import constellationData from './data/constellations.json';
import constellationArtData from './data/constellation-art.json';
import starData from './data/stars.json';
import alignmentStarData from './data/alignment-stars.json';
import starNamesZh from './data/star-names-zh.json';
import chineseData from './data/chinese-asterisms.json';
import deepSkyData from './data/deep-sky.json';
import type { ChineseAsterism, ChineseAsterismStar, DeepSkyCatalogObject } from './types';

export const DEG = Math.PI / 180;

export type Vec3 = [number, number, number];

export interface GeoLocation {
  latitude: number;
  longitude: number;
  elevation?: number;
}

export interface LocationPreset {
  id: string;
  name: string;
  region: string;
  latitude: number;
  longitude: number;
  elevation: number;
}

export const LOCATION_PRESETS: LocationPreset[] = [
  { id: 'beijing', name: '北京', region: '中国', latitude: 39.9042, longitude: 116.4074, elevation: 44 },
  { id: 'shanghai', name: '上海', region: '中国', latitude: 31.2304, longitude: 121.4737, elevation: 4 },
  { id: 'guangzhou', name: '广州', region: '中国', latitude: 23.1291, longitude: 113.2644, elevation: 21 },
  { id: 'shenzhen', name: '深圳', region: '中国', latitude: 22.5431, longitude: 114.0579, elevation: 15 },
  { id: 'chengdu', name: '成都', region: '中国', latitude: 30.5728, longitude: 104.0668, elevation: 500 },
  { id: 'hangzhou', name: '杭州', region: '中国', latitude: 30.2741, longitude: 120.1551, elevation: 19 },
  { id: 'nanjing', name: '南京', region: '中国', latitude: 32.0603, longitude: 118.7969, elevation: 20 },
  { id: 'wuhan', name: '武汉', region: '中国', latitude: 30.5928, longitude: 114.3055, elevation: 23 },
  { id: 'xian', name: '西安', region: '中国', latitude: 34.3416, longitude: 108.9398, elevation: 405 },
  { id: 'chongqing', name: '重庆', region: '中国', latitude: 29.563, longitude: 106.5516, elevation: 244 },
  { id: 'kunming', name: '昆明', region: '中国', latitude: 25.0389, longitude: 102.7183, elevation: 1892 },
  { id: 'lhasa', name: '拉萨', region: '中国', latitude: 29.652, longitude: 91.1721, elevation: 3650 },
  { id: 'urumqi', name: '乌鲁木齐', region: '中国', latitude: 43.8256, longitude: 87.6168, elevation: 800 },
  { id: 'harbin', name: '哈尔滨', region: '中国', latitude: 45.8038, longitude: 126.5349, elevation: 140 },
  { id: 'ali', name: '阿里暗夜公园', region: '西藏', latitude: 32.326, longitude: 80.975, elevation: 5100 },
  { id: 'hongkong', name: '香港', region: '中国', latitude: 22.3193, longitude: 114.1694, elevation: 20 },
  { id: 'taipei', name: '台北', region: '中国', latitude: 25.033, longitude: 121.5654, elevation: 10 },
  { id: 'tokyo', name: '东京', region: '日本', latitude: 35.6762, longitude: 139.6503, elevation: 40 },
  { id: 'sydney', name: '悉尼', region: '澳大利亚', latitude: -33.8688, longitude: 151.2093, elevation: 20 },
  { id: 'london', name: '伦敦', region: '英国', latitude: 51.5074, longitude: -0.1278, elevation: 11 },
  { id: 'newyork', name: '纽约', region: '美国', latitude: 40.7128, longitude: -74.006, elevation: 10 },
  { id: 'hawaii', name: '莫纳克亚山', region: '美国 · 夏威夷', latitude: 19.8207, longitude: -155.4681, elevation: 4207 },
  { id: 'atacama', name: '阿塔卡马沙漠', region: '智利', latitude: -24.6272, longitude: -70.404, elevation: 2400 }
];

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function norm360(value: number): number {
  return ((value % 360) + 360) % 360;
}

export function vecFromRaDec(raDeg: number, decDeg: number): Vec3 {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const c = Math.cos(dec);
  return [c * Math.cos(ra), c * Math.sin(ra), Math.sin(dec)];
}

export function raDecFromVec(v: Vec3): { ra: number; dec: number } {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return {
    ra: norm360(Math.atan2(v[1], v[0]) / DEG),
    dec: Math.asin(clamp(v[2] / len, -1, 1)) / DEG
  };
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function formatRa(raDeg: number): string {
  const totalHours = norm360(raDeg) / 15;
  const h = Math.floor(totalHours);
  const m = Math.floor((totalHours - h) * 60 + 1e-6);
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}

export function formatDec(decDeg: number): string {
  const sign = decDeg >= 0 ? '+' : '−';
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs + 1e-9);
  const m = Math.floor((abs - d) * 60 + 1e-6);
  return `${sign}${String(d).padStart(2, '0')}° ${String(m).padStart(2, '0')}′`;
}

export function formatAngle(value: number, digits = 1): string {
  const sign = value >= 0 ? '+' : '−';
  return `${sign}${Math.abs(value).toFixed(digits)}°`;
}

const COMPASS_8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'] as const;

export function cardinalDirection(azDeg: number): string {
  const index = Math.round(norm360(azDeg) / 45) % 8;
  return COMPASS_8[index];
}

export function compassLabel(azDeg: number): string {
  return `${cardinalDirection(azDeg)} ${Math.round(norm360(azDeg))}°`;
}

export function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function timezoneOffsetLabel(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '−';
  const abs = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

export function makeObserver(location: GeoLocation): Observer {
  return new Observer(location.latitude, location.longitude, location.elevation ?? 0);
}

export type Rotation3 = [Vec3, Vec3, Vec3];

export function rotationEqjToHor(date: Date, observer: Observer): Rotation3 {
  const rot = Rotation_EQJ_HOR(date, observer).rot;
  // astronomy-engine stores the rotation such that v' = rot^T * v; transpose once here so
  // rows correspond to output axes (x=North, y=West, z=Zenith).
  return [
    [rot[0][0], rot[1][0], rot[2][0]],
    [rot[0][1], rot[1][1], rot[2][1]],
    [rot[0][2], rot[1][2], rot[2][2]]
  ];
}

/** Rotate a J2000 equatorial vector into local horizon Cartesian coordinates (x=North, y=West, z=Zenith). */
export function rotateEqjToHor(matrix: Rotation3, v: Vec3): Vec3 {
  return [
    matrix[0][0] * v[0] + matrix[0][1] * v[1] + matrix[0][2] * v[2],
    matrix[1][0] * v[0] + matrix[1][1] * v[1] + matrix[1][2] * v[2],
    matrix[2][0] * v[0] + matrix[2][1] * v[1] + matrix[2][2] * v[2]
  ];
}

/** Rotate a local horizon vector back to J2000 equatorial coordinates (the matrix is orthonormal). */
export function rotateHorToEqj(matrix: Rotation3, v: Vec3): Vec3 {
  return [
    matrix[0][0] * v[0] + matrix[1][0] * v[1] + matrix[2][0] * v[2],
    matrix[0][1] * v[0] + matrix[1][1] * v[1] + matrix[2][1] * v[2],
    matrix[0][2] * v[0] + matrix[1][2] * v[1] + matrix[2][2] * v[2]
  ];
}

/** Convert horizon vector (x=North, y=West, z=Zenith) to East-North-Up (ENU). */
export function horToEnu(v: Vec3): Vec3 {
  return [-v[1], v[0], v[2]];
}

export function enuToHor(v: Vec3): Vec3 {
  return [v[1], -v[0], v[2]];
}

export function equatorialToEnu(matrix: Rotation3, vectorEqj: Vec3): Vec3 {
  return horToEnu(rotateEqjToHor(matrix, vectorEqj));
}

export function enuToEquatorial(matrix: Rotation3, vectorEnu: Vec3): Vec3 {
  return rotateHorToEqj(matrix, enuToHor(vectorEnu));
}

export function altitudeAzimuthFromHor(vHor: Vec3): { alt: number; az: number } {
  const len = Math.hypot(vHor[0], vHor[1], vHor[2]) || 1;
  const alt = Math.asin(clamp(vHor[2] / len, -1, 1)) / DEG;
  const az = norm360(Math.atan2(-vHor[1], vHor[0]) / DEG);
  return { alt, az };
}

export function altAzToHor(altDeg: number, azDeg: number): Vec3 {
  const alt = altDeg * DEG;
  const az = azDeg * DEG;
  const c = Math.cos(alt);
  return [c * Math.cos(az), -c * Math.sin(az), Math.sin(alt)];
}

export function horizontalVectorFromRaDec(
  matrix: Rotation3,
  raDeg: number,
  decDeg: number
): { alt: number; az: number; hor: Vec3; enu: Vec3 } {
  const hor = rotateEqjToHor(matrix, vecFromRaDec(raDeg, decDeg));
  const { alt, az } = altitudeAzimuthFromHor(hor);
  return { alt, az, hor, enu: horToEnu(hor) };
}

// ---------------------------------------------------------------------------
// Planetarium camera projection (gnomonic perspective)
// ---------------------------------------------------------------------------

export interface SkyCameraBasis {
  az: number;
  alt: number;
  fov: number;
  width: number;
  height: number;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  scale: number;
  cx: number;
  cy: number;
}

export function makeCameraBasis(
  azDeg: number,
  altDeg: number,
  fovDeg: number,
  width: number,
  height: number
): SkyCameraBasis {
  const az = azDeg * DEG;
  const alt = altDeg * DEG;
  const forward: Vec3 = [Math.cos(alt) * Math.sin(az), Math.cos(alt) * Math.cos(az), Math.sin(alt)];
  const right: Vec3 = [Math.cos(az), -Math.sin(az), 0];
  const up: Vec3 = cross(right, forward);
  const fov = clamp(fovDeg, 2, 140);
  const scale = (height * 0.5) / Math.tan((fov * DEG) * 0.5);
  return {
    az: azDeg,
    alt: altDeg,
    fov,
    width,
    height,
    forward,
    right,
    up,
    scale,
    cx: width * 0.5,
    cy: height * 0.5
  };
}

export interface ProjectedVector {
  x: number;
  y: number;
  depth: number;
}

export function projectEnuVector(vEnu: Vec3, basis: SkyCameraBasis): ProjectedVector | null {
  const d = dot(vEnu, basis.forward);
  if (d <= 0.015) return null;
  const rx = dot(vEnu, basis.right);
  const uy = dot(vEnu, basis.up);
  return {
    x: basis.cx + (basis.scale * rx) / d,
    y: basis.cy - (basis.scale * uy) / d,
    depth: d
  };
}

/** Convert a screen coordinate back into an ENU sky direction. */
export function unprojectScreenToEnu(px: number, py: number, basis: SkyCameraBasis): Vec3 {
  const rx = (px - basis.cx) / basis.scale;
  const uy = -(py - basis.cy) / basis.scale;
  return normalize([
    basis.forward[0] + basis.right[0] * rx + basis.up[0] * uy,
    basis.forward[1] + basis.right[1] * rx + basis.up[1] * uy,
    basis.forward[2] + basis.right[2] * rx + basis.up[2] * uy
  ]);
}

export function screenToSkyReading(
  px: number,
  py: number,
  basis: SkyCameraBasis,
  matrix: Rotation3
): { alt: number; az: number; ra: number; dec: number } {
  const enu = unprojectScreenToEnu(px, py, basis);
  const alt = Math.asin(clamp(enu[2], -1, 1)) / DEG;
  const az = norm360(Math.atan2(enu[0], enu[1]) / DEG);
  const eq = enuToEquatorial(matrix, enu);
  const { ra, dec } = raDecFromVec(eq);
  return { alt, az, ra, dec };
}

/** Deterministic horizon silhouette (degrees above geometric horizon). */
export function horizonProfile(azDeg: number): number {
  const a = norm360(azDeg) * DEG;
  return (
    0.32 +
    0.16 * Math.sin(a * 2 + 0.8) +
    0.12 * Math.sin(a * 5 + 2.1) +
    0.08 * Math.sin(a * 11 + 0.4) +
    0.05 * Math.sin(a * 23 + 1.7)
  );
}


// ---------------------------------------------------------------------------
// Solar system bodies
// ---------------------------------------------------------------------------

export type SolarBodyKind = 'sun' | 'moon' | 'planet';

export interface SolarBodyDef {
  id: string;
  name: string;
  englishName: string;
  symbol: string;
  body: Body;
  color: string;
  kind: SolarBodyKind;
  /** Typical apparent angular radius in degrees (used for Sun/Moon; planets use magnitude sizing). */
  radiusDeg: number;
}

export const SOLAR_BODY_DEFS: SolarBodyDef[] = [
  { id: 'sun', name: '太阳', englishName: 'Sun', symbol: '☉', body: Body.Sun, color: '#ffdc8f', kind: 'sun', radiusDeg: 0.266 },
  { id: 'moon', name: '月球', englishName: 'Moon', symbol: '☾', body: Body.Moon, color: '#f3eddc', kind: 'moon', radiusDeg: 0.259 },
  { id: 'mercury', name: '水星', englishName: 'Mercury', symbol: '☿', body: Body.Mercury, color: '#cbc2b5', kind: 'planet', radiusDeg: 0.005 },
  { id: 'venus', name: '金星', englishName: 'Venus', symbol: '♀', body: Body.Venus, color: '#fff0c4', kind: 'planet', radiusDeg: 0.01 },
  { id: 'mars', name: '火星', englishName: 'Mars', symbol: '♂', body: Body.Mars, color: '#ff8d60', kind: 'planet', radiusDeg: 0.006 },
  { id: 'jupiter', name: '木星', englishName: 'Jupiter', symbol: '♃', body: Body.Jupiter, color: '#f2d6a5', kind: 'planet', radiusDeg: 0.009 },
  { id: 'saturn', name: '土星', englishName: 'Saturn', symbol: '♄', body: Body.Saturn, color: '#eed5a0', kind: 'planet', radiusDeg: 0.007 },
  { id: 'uranus', name: '天王星', englishName: 'Uranus', symbol: '♅', body: Body.Uranus, color: '#a8e6e8', kind: 'planet', radiusDeg: 0.004 },
  { id: 'neptune', name: '海王星', englishName: 'Neptune', symbol: '♆', body: Body.Neptune, color: '#86a4ff', kind: 'planet', radiusDeg: 0.004 }
];

export const SOLAR_BODY_BY_ID = new Map(SOLAR_BODY_DEFS.map(def => [def.id, def]));

export interface BodyPosition extends SolarBodyDef {
  /** J2000-independent apparent equatorial coordinates of date, degrees. */
  ra: number;
  dec: number;
  /** Topocentric horizontal coordinates with normal atmospheric refraction, degrees. */
  alt: number;
  az: number;
  /** ENU direction vector (East, North, Up). */
  enu: Vec3;
  magnitude: number;
  phaseFraction: number;
  phaseAngle: number;
  /** Apparent angular radius in degrees from distance (Moon/Sun/planets). */
  angularRadiusDeg: number;
  /** Geocentric distance in AU. */
  distAu: number;
}

const AU_KM = 149_597_870.7;

export function computeBodyPositions(date: Date, location: GeoLocation): BodyPosition[] {
  const observer = makeObserver(location);
  return SOLAR_BODY_DEFS.map(def => {
    try {
      const eq = Equator(def.body, date, observer, true, true);
      const ra = norm360(eq.ra * 15);
      const hor = Horizon(date, observer, eq.ra, eq.dec, 'normal');
      const illum = Illumination(def.body, date);
      const alt = hor.altitude;
      const az = norm360(hor.azimuth);
      const altRad = alt * DEG;
      const azRad = az * DEG;
      const c = Math.cos(altRad);
      const enu: Vec3 = [c * Math.sin(azRad), c * Math.cos(azRad), Math.sin(altRad)];
      let angularRadiusDeg = def.radiusDeg;
      const distKm = Math.max(1, illum.geo_dist * AU_KM);
      if (def.kind === 'moon') angularRadiusDeg = Math.asin(1737.4 / distKm) / DEG;
      else if (def.kind === 'sun') angularRadiusDeg = Math.asin(695_700 / distKm) / DEG;
      else if (def.id === 'jupiter') angularRadiusDeg = Math.asin(71_492 / distKm) / DEG;
      else if (def.id === 'saturn') angularRadiusDeg = Math.asin(60_268 / distKm) / DEG;
      else if (def.id === 'mars') angularRadiusDeg = Math.asin(3_396 / distKm) / DEG;
      else if (def.id === 'venus') angularRadiusDeg = Math.asin(6_052 / distKm) / DEG;
      else if (def.id === 'mercury') angularRadiusDeg = Math.asin(2_440 / distKm) / DEG;
      return {
        ...def,
        ra,
        dec: eq.dec,
        alt,
        az,
        enu,
        magnitude: illum.mag,
        phaseFraction: illum.phase_fraction,
        phaseAngle: illum.phase_angle,
        angularRadiusDeg,
        distAu: illum.geo_dist
      };
    } catch {
      return {
        ...def,
        ra: 0,
        dec: 0,
        alt: -90,
        az: 0,
        enu: [0, 0, -1],
        magnitude: 10,
        phaseFraction: 0,
        phaseAngle: 0,
        angularRadiusDeg: def.radiusDeg,
        distAu: 1
      };
    }
  });
}

export type TwilightKey = 'day' | 'civil' | 'nautical' | 'astro' | 'night';

export function twilightState(sunAltitude: number): { key: TwilightKey; label: string } {
  if (sunAltitude >= 0) return { key: 'day', label: '白昼' };
  if (sunAltitude >= -6) return { key: 'civil', label: '民用昏影' };
  if (sunAltitude >= -12) return { key: 'nautical', label: '航海昏影' };
  if (sunAltitude >= -18) return { key: 'astro', label: '天文昏影' };
  return { key: 'night', label: '暗夜' };
}

export function moonPhaseName(phaseAngleDeg: number): string {
  const a = norm360(phaseAngleDeg);
  if (a < 11.25 || a >= 348.75) return '新月';
  if (a < 78.75) return '蛾眉月';
  if (a < 101.25) return '上弦月';
  if (a < 168.75) return '盈凸月';
  if (a < 191.25) return '满月';
  if (a < 258.75) return '亏凸月';
  if (a < 281.25) return '下弦月';
  return '残月';
}

export interface SkyContext {
  date: Date;
  location: GeoLocation;
  observer: Observer;
  matrix: Rotation3;
  bodies: BodyPosition[];
  bodyById: Map<string, BodyPosition>;
  sun: BodyPosition;
  moon: BodyPosition;
  planets: BodyPosition[];
  sunAlt: number;
  moonAlt: number;
  moonPhaseAngle: number;
  moonPhaseName: string;
  moonIllumination: number;
  moonGlow: number;
  /** 0 = daylight, 1 = fully dark (moonlight attenuates slightly). */
  darkness: number;
  /** 0..1 visibility of the star field. */
  starVisibility: number;
  twilight: { key: TwilightKey; label: string };
  localSiderealHours: number;
}

export function computeSkyContext(date: Date, location: GeoLocation): SkyContext {
  const observer = makeObserver(location);
  const matrix = rotationEqjToHor(date, observer);
  const bodies = computeBodyPositions(date, location);
  const bodyById = new Map(bodies.map(body => [body.id, body]));
  const sun = bodyById.get('sun')!;
  const moon = bodyById.get('moon')!;
  const planets = bodies.filter(body => body.kind === 'planet');
  const moonGlow = clamp(moon.alt / 24, 0, 1) * moon.phaseFraction * (moon.alt > 0 ? 1 : 0);
  const baseDark = clamp((-sun.alt - 2) / 14, 0, 1);
  const smoothDark = baseDark * baseDark * (3 - 2 * baseDark);
  const darkness = clamp(smoothDark * (1 - 0.28 * moonGlow), 0, 1);
  const starBase = clamp((-sun.alt - 1) / 12, 0, 1);
  const starVisibility = clamp(starBase * (1 - 0.2 * moonGlow), 0, 1);
  const moonPhaseAngle = MoonPhase(date);
  return {
    date,
    location,
    observer,
    matrix,
    bodies,
    bodyById,
    sun,
    moon,
    planets,
    sunAlt: sun.alt,
    moonAlt: moon.alt,
    moonPhaseAngle,
    moonPhaseName: moonPhaseName(moonPhaseAngle),
    moonIllumination: moon.phaseFraction,
    moonGlow,
    darkness,
    starVisibility,
    twilight: twilightState(sun.alt),
    localSiderealHours: localSiderealTimeHours(date, location.longitude)
  };
}

/** Local mean sidereal time in hours (GMST + east longitude). */
export function localSiderealTimeHours(date: Date, longitude: number): number {
  return ((gastHours(date) + longitude / 15) % 24 + 24) % 24;
}

function gastHours(date: Date): number {
  const jd = date.getTime() / 86_400_000 + 2_440_587.5;
  const t = (jd - 2_451_545.0) / 36_525.0;
  const gmst =
    280.46061837 +
    360.98564736629 * (jd - 2_451_545.0) +
    0.000387933 * t * t -
    (t * t * t) / 38_710_000;
  return ((gmst / 15) % 24 + 24) % 24;
}

// ---------------------------------------------------------------------------
// Night summary (rise / set / twilight window)
// ---------------------------------------------------------------------------

export interface NightSummary {
  key: string;
  dateKey: string;
  sunset: Date | null;
  sunrise: Date | null;
  civilDusk: Date | null;
  civilDawn: Date | null;
  astroDusk: Date | null;
  astroDawn: Date | null;
  moonrise: Date | null;
  moonset: Date | null;
  moonPhaseAngle: number;
  moonPhaseName: string;
  moonIllumination: number;
  darkWindow: string;
}

const nightSummaryCache = new Map<string, NightSummary>();

function safeSearch(fn: () => { date: Date } | null): Date | null {
  try {
    const result = fn();
    return result ? new Date(result.date.getTime()) : null;
  } catch {
    return null;
  }
}

export function computeNightSummary(date: Date, location: GeoLocation): NightSummary {
  const dateKey = localDateKey(date);
  const key = `${dateKey}:${location.latitude.toFixed(3)}:${location.longitude.toFixed(3)}:${(location.elevation ?? 0).toFixed(0)}`;
  const cached = nightSummaryCache.get(key);
  if (cached) return cached;

  const observer = makeObserver(location);
  const y = date.getFullYear();
  const m = date.getMonth();
  const d = date.getDate();
  const noon = new Date(y, m, d, 12, 0, 0);
  const nextMidnight = new Date(y, m, d + 1, 0, 0, 0);

  const sunset = safeSearch(() => SearchRiseSet(Body.Sun, observer, -1, noon, 1));
  const sunrise = safeSearch(() => SearchRiseSet(Body.Sun, observer, +1, nextMidnight, 1));
  const civilDusk = safeSearch(() => SearchAltitude(Body.Sun, observer, -1, noon, 1, -6));
  const civilDawn = safeSearch(() => SearchAltitude(Body.Sun, observer, +1, nextMidnight, 1, -6));
  const astroDusk = safeSearch(() => SearchAltitude(Body.Sun, observer, -1, noon, 1, -18));
  const astroDawn = safeSearch(() => SearchAltitude(Body.Sun, observer, +1, nextMidnight, 1, -18));
  const moonrise = safeSearch(() => SearchRiseSet(Body.Moon, observer, +1, noon, 1.2));
  const moonset = safeSearch(() => SearchRiseSet(Body.Moon, observer, -1, noon, 1.2));

  let darkWindow = '今夜无完全天文暗夜';
  if (astroDusk && astroDawn) {
    darkWindow = `${formatClock(astroDusk)} → 次日 ${formatClock(astroDawn)}`;
  } else if (civilDusk && civilDawn) {
    darkWindow = `仅民用暗夜 ${formatClock(civilDusk)} → 次日 ${formatClock(civilDawn)}`;
  } else if (sunset && sunrise) {
    darkWindow = `日落后 ${formatClock(sunset)} → 日出 ${formatClock(sunrise)}`;
  }

  const phaseAngle = MoonPhase(noon);
  const phaseFraction = Illumination(Body.Moon, noon).phase_fraction;
  const summary: NightSummary = {
    key,
    dateKey,
    sunset,
    sunrise,
    civilDusk,
    civilDawn,
    astroDusk,
    astroDawn,
    moonrise,
    moonset,
    moonPhaseAngle: phaseAngle,
    moonPhaseName: moonPhaseName(phaseAngle),
    moonIllumination: phaseFraction,
    darkWindow
  };
  if (nightSummaryCache.size > 64) nightSummaryCache.clear();
  nightSummaryCache.set(key, summary);
  return summary;
}

// ---------------------------------------------------------------------------
// Catalog data
// ---------------------------------------------------------------------------

const GREEK_BAYER: Record<string, string> = {
  Alp: 'α', Bet: 'β', Gam: 'γ', Del: 'δ', Eps: 'ε', Zet: 'ζ', Eta: 'η', The: 'θ',
  Iot: 'ι', Kap: 'κ', Lam: 'λ', Mu: 'μ', Nu: 'ν', Xi: 'ξ', Omi: 'ο', Pi: 'π',
  Rho: 'ρ', Sig: 'σ', Tau: 'τ', Ups: 'υ', Phi: 'φ', Chi: 'χ', Psi: 'ψ', Ome: 'ω'
};

interface StarRaw {
  ra: number;
  dec: number;
  mag: number;
  bayer: string;
  con: string;
  name: string;
}

const constellationList = constellationData as {
  id: string;
  name: string;
  latin: string;
  lines: [number, number][][];
  anchor: [number, number];
}[];

export interface PlanetariumConstellation {
  id: string;
  name: string;
  latin: string;
  lines: [number, number][][];
  anchor: [number, number];
  anchorEnuVector: Vec3;
  lineVectors: Vec3[][];
  labelEnuVector: Vec3;
}

export const PLANETARIUM_CONSTELLATIONS: PlanetariumConstellation[] = constellationList.map(item => ({
  id: item.id,
  name: item.name,
  latin: item.latin,
  lines: item.lines,
  anchor: item.anchor,
  anchorEnuVector: vecFromRaDec(item.anchor[0], item.anchor[1]),
  lineVectors: item.lines.map(line => line.map(([ra, dec]) => vecFromRaDec(ra, dec))),
  labelEnuVector: vecFromRaDec(item.anchor[0], item.anchor[1])
}));

export const CONSTELLATIONS_BY_ID = new Map(PLANETARIUM_CONSTELLATIONS.map(item => [item.id, item]));

const constellationNamesById = new Map(constellationList.map(item => [item.id, item.name]));

// Star colors tuned for iconic stars; the rest receive deterministic spectral-looking colors.
const STAR_COLOR_OVERRIDES: Record<string, string> = {
  Betelgeuse: '#ffb07a',
  Antares: '#ff9c72',
  Aldebaran: '#ffbf88',
  Arcturus: '#ffd19a',
  Pollux: '#ffd4a8',
  Gacrux: '#ffb58a',
  Mira: '#ffb188',
  'R Dor': '#ffa87c',
  'Mu Cephei': '#ff9d6e',
  Rigel: '#b9d5ff',
  Spica: '#bdd6ff',
  Regulus: '#c6deff',
  Sirius: '#e5f1ff',
  Vega: '#dbe8ff',
  Deneb: '#dbe8ff',
  Altair: '#e8f1ff',
  Fomalhaut: '#e2eeff',
  Achernar: '#d0e3ff',
  Bellatrix: '#cfe1ff',
  Alnilam: '#cfe1ff',
  Alnitak: '#d3e3ff',
  Mintaka: '#d7e5ff',
  Capella: '#fff1ca',
  Procyon: '#fff3d9',
  Canopus: '#fff7e8',
  Sun: '#ffdc8f'
};

const STAR_TINTS = [
  '#dfe9ff',
  '#e8f0ff',
  '#f6f7ff',
  '#fff6e2',
  '#ffe9c4',
  '#d8e6ff',
  '#cfe0ff'
];

function starColor(name: string, index: number): string {
  if (name && STAR_COLOR_OVERRIDES[name]) return STAR_COLOR_OVERRIDES[name];
  // Deterministic mild spectral variety, biased toward blue-white/white.
  const pick = (index * 2654435761 + 17) % STAR_TINTS.length;
  return STAR_TINTS[pick];
}

function starId(index: number): string {
  return `s${index}`;
}

const zhStarNames = starNamesZh as Record<string, string>;

function buildStars(): PlanetariumStar[] {
  const rawStars = starData as StarRaw[];
  const rawAlignment = alignmentStarData as StarRaw[];
  const result: PlanetariumStar[] = [];
  const seen = new Set<string>();
  const push = (star: StarRaw) => {
    if (!Number.isFinite(star.ra) || !Number.isFinite(star.dec) || !Number.isFinite(star.mag)) return;
    const key = `${star.ra.toFixed(4)}:${star.dec.toFixed(4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const index = result.length;
    const [base, suffix] = (star.bayer ?? '').split('-');
    const designation = base
      ? `${GREEK_BAYER[base] ?? base}${suffix ?? ''} ${star.con}`.trim()
      : star.con;
    const chineseName = star.name ? zhStarNames[star.name] ?? '' : '';
    const properName = star.name ?? '';
    const constName = constellationNamesById.get(star.con) ?? star.con;
    result.push({
      id: starId(index),
      ra: star.ra,
      dec: star.dec,
      mag: star.mag,
      con: star.con,
      constellationName: constName,
      bayer: star.bayer ?? '',
      properName,
      chineseName,
      designation,
      label: chineseName || properName || designation,
      color: starColor(properName, index),
      vector: vecFromRaDec(star.ra, star.dec)
    });
  };
  rawStars.forEach(push);
  rawAlignment.forEach(push);
  return result;
}

export interface PlanetariumStar {
  id: string;
  ra: number;
  dec: number;
  mag: number;
  con: string;
  constellationName: string;
  bayer: string;
  properName: string;
  chineseName: string;
  designation: string;
  label: string;
  color: string;
  vector: Vec3;
}

export const PLANETARIUM_STARS: PlanetariumStar[] = buildStars();
export const STARS_BY_ID = new Map(PLANETARIUM_STARS.map(star => [star.id, star]));

// Constellation artwork anchors
const artRaw = constellationArtData as Record<
  string,
  {
    file: string;
    width: number;
    height: number;
    anchors: { x: number; y: number; ra: number; dec: number }[];
  }
>;

export interface PlanetariumConstellationArt {
  id: string;
  file: string;
  width: number;
  height: number;
  anchors: { x: number; y: number; enu: Vec3 }[];
}

export const PLANETARIUM_CONSTELLATION_ART: PlanetariumConstellationArt[] = Object.entries(artRaw)
  .filter(([, entry]) => entry.anchors.length >= 3)
  .map(([id, entry]) => ({
    id,
    file: entry.file,
    width: entry.width,
    height: entry.height,
    anchors: entry.anchors.slice(0, 3).map(anchor => ({
      x: anchor.x,
      y: anchor.y,
      enu: vecFromRaDec(anchor.ra, anchor.dec)
    }))
  }));

export type Affine2D = [number, number, number, number, number, number];

/** Solve the affine transform mapping (x,y) -> (X,Y) through three point pairs. */
export function computeAffine(
  anchors: readonly { x: number; y: number; X: number; Y: number }[]
): Affine2D | null {
  if (anchors.length < 3) return null;
  const [p0, p1, p2] = anchors;
  const det = p0.x * (p1.y - p2.y) - p0.y * (p1.x - p2.x) + (p1.x * p2.y - p2.x * p1.y);
  if (Math.abs(det) < 1e-4) return null;
  const solve = (v0: number, v1: number, v2: number): [number, number, number] => [
    (v0 * (p1.y - p2.y) - p0.y * (v1 - v2) + (v1 * p2.y - v2 * p1.y)) / det,
    (p0.x * (v1 - v2) - v0 * (p1.x - p2.x) + (p1.x * v2 - p2.x * v1)) / det,
    (p0.x * (p1.y * v2 - p2.y * v1) -
      p0.y * (p1.x * v2 - p2.x * v1) +
      v0 * (p1.x * p2.y - p2.x * p1.y)) / det
  ];
  const [a, c, e] = solve(p0.X, p1.X, p2.X);
  const [b, d, f] = solve(p0.Y, p1.Y, p2.Y);
  // Canvas order: x' = a*x + c*y + e, y' = b*x + d*y + f.
  return [a, b, c, d, e, f];
}

export interface ConstellationArtSetup {
  id: string;
  file: string;
  width: number;
  height: number;
  /** Gnomonic tangent-plane basis derived from the three anchor stars (J2000). */
  f0: Vec3;
  e0: Vec3;
  n0: Vec3;
  /** Artwork pixel (u,v) -> tangent-plane radians (xi, eta). */
  toTangent: Affine2D;
  /** Mesh subdivision for perspective-correct rendering. */
  grid: number;
  /** Typical angular size (radians) of one artwork mesh cell. */
  cellEdgeRad: number;
  /** Typical angular diagonal (radians) of one artwork mesh cell. */
  cellDiagRad: number;
  /** Spherical bounding-cone center in J2000 unit coordinates. */
  boundCenter: Vec3;
  /** Spherical bounding-cone angular radius in radians. */
  boundRadiusRad: number;
}

/**
 * Build a spherical-projection setup for a constellation artwork. The three
 * anchor stars are projected onto a local gnomonic (TAN) tangent plane; an
 * affine map from artwork pixels to that plane then defines the artwork as a
 * patch on the celestial sphere. Rendering through a mesh of this patch keeps
 * projected shapes stable at any camera angle, unlike a direct 3×3 screen
 * affine which stretches wildly as anchors approach the horizon or edges.
 */
export function buildConstellationArtSetup(art: PlanetariumConstellationArt): ConstellationArtSetup | null {
  if (art.anchors.length < 3) return null;
  const vecs = art.anchors.map(anchor => anchor.enu);
  const center = normalize([
    vecs[0][0] + vecs[1][0] + vecs[2][0],
    vecs[0][1] + vecs[1][1] + vecs[2][1],
    vecs[0][2] + vecs[1][2] + vecs[2][2]
  ]);
  const ra0 = Math.atan2(center[1], center[0]);
  const dec0 = Math.asin(clamp(center[2], -1, 1));
  const f0: Vec3 = center;
  const e0: Vec3 = [-Math.sin(ra0), Math.cos(ra0), 0];
  const n0: Vec3 = [-Math.sin(dec0) * Math.cos(ra0), -Math.sin(dec0) * Math.sin(ra0), Math.cos(dec0)];
  const anchors: { x: number; y: number; X: number; Y: number }[] = [];
  for (let i = 0; i < 3; i++) {
    const v = vecs[i];
    const denom = dot(v, f0);
    if (denom <= 0.08) return null;
    anchors.push({
      x: art.anchors[i].x,
      y: art.anchors[i].y,
      X: dot(v, e0) / denom,
      Y: dot(v, n0) / denom
    });
  }
  const toTangent = computeAffine(anchors);
  if (!toTangent) return null;
  const grid = art.width <= 160 ? 2 : art.width <= 320 ? 3 : 4;
  const cellW = art.width / grid;
  const cellH = art.height / grid;
  const edgeXRad = Math.hypot(toTangent[0], toTangent[1]) * cellW;
  const edgeYRad = Math.hypot(toTangent[2], toTangent[3]) * cellH;
  const cellEdgeRad = Math.max(edgeXRad, edgeYRad);
  const cellDiagRad = Math.hypot(edgeXRad, edgeYRad);

  // Compute an exact spherical bounding cone from the artwork's corners and
  // edge midpoints so visibility culling works smoothly at every zoom level.
  const sampleCoords: [number, number][] = [
    [0, 0],
    [art.width, 0],
    [0, art.height],
    [art.width, art.height],
    [art.width * 0.5, 0],
    [art.width * 0.5, art.height],
    [0, art.height * 0.5],
    [art.width, art.height * 0.5],
    [art.width * 0.5, art.height * 0.5]
  ];
  const sampleVecs: Vec3[] = [];
  for (const [u, v] of sampleCoords) {
    const xi = toTangent[0] * u + toTangent[2] * v + toTangent[4];
    const eta = toTangent[1] * u + toTangent[3] * v + toTangent[5];
    if (!Number.isFinite(xi) || !Number.isFinite(eta)) continue;
    sampleVecs.push(
      normalize([
        f0[0] + xi * e0[0] + eta * n0[0],
        f0[1] + xi * e0[1] + eta * n0[1],
        f0[2] + xi * e0[2] + eta * n0[2]
      ])
    );
  }
  const sum = sampleVecs.reduce<Vec3>(
    (acc, v) => [acc[0] + v[0], acc[1] + v[1], acc[2] + v[2]],
    [0, 0, 0]
  );
  const boundCenter = sampleVecs.length ? normalize(sum) : f0;
  let boundRadiusRad = 0.08;
  for (const v of sampleVecs) {
    const angle = Math.acos(clamp(dot(boundCenter, v), -1, 1));
    if (angle > boundRadiusRad) boundRadiusRad = angle;
  }
  boundRadiusRad = Math.min(Math.PI * 0.49, boundRadiusRad + 0.03);

  return {
    id: art.id,
    file: art.file,
    width: art.width,
    height: art.height,
    f0,
    e0,
    n0,
    toTangent,
    grid,
    cellEdgeRad,
    cellDiagRad,
    boundCenter,
    boundRadiusRad
  };
}

/** Map an artwork pixel to a J2000 unit direction on the celestial sphere. */
export function constellationArtPixelToEqj(setup: ConstellationArtSetup, u: number, v: number): Vec3 | null {
  const t = setup.toTangent;
  const xi = t[0] * u + t[2] * v + t[4];
  const eta = t[1] * u + t[3] * v + t[5];
  if (!Number.isFinite(xi) || !Number.isFinite(eta) || xi * xi + eta * eta > 6.25) return null;
  return normalize([
    setup.f0[0] + xi * setup.e0[0] + eta * setup.n0[0],
    setup.f0[1] + xi * setup.e0[1] + eta * setup.n0[1],
    setup.f0[2] + xi * setup.e0[2] + eta * setup.n0[2]
  ]);
}

// Chinese asterisms
interface ChineseFile {
  nodes: ChineseAsterismStar[];
  asterisms: ChineseAsterism[];
}

const chineseFile = chineseData as ChineseFile;
const chineseNodeByHip = new Map(chineseFile.nodes.map(node => [node.hip, node]));

export interface PlanetariumChineseAsterism {
  id: string;
  name: string;
  englishName: string;
  group: 'enclosure' | 'mansion';
  lines: Vec3[][];
  labelVector: Vec3;
}

export const PLANETARIUM_CHINESE_ASTERISMS: PlanetariumChineseAsterism[] = chineseFile.asterisms.map(asterism => ({
  id: asterism.id,
  name: asterism.name,
  englishName: asterism.englishName,
  group: asterism.group,
  lines: asterism.lines
    .map(hips => hips.flatMap(hip => {
      const node = chineseNodeByHip.get(hip);
      return node ? [vecFromRaDec(node.ra, node.dec)] : [];
    }))
    .filter(line => line.length >= 2),
  labelVector: vecFromRaDec(asterism.labelRa, asterism.labelDec)
}));

// Deep sky catalog
const deepSkyObjects = (deepSkyData as { objects: DeepSkyCatalogObject[] }).objects;
const invalidDsoTypes = new Set(['Dup', 'NonEx', 'Nova']);

const DSO_TYPE_NAMES: Record<string, string> = {
  G: '星系', GPair: '星系对', GTrpl: '三重星系', GGroup: '星系群',
  OCl: '疏散星团', GCl: '球状星团', 'Cl+N': '星团与星云', '*Ass': '星协',
  PN: '行星状星云', HII: '电离氢区', Neb: '星云', RfN: '反射星云',
  EmN: '发射星云', SNR: '超新星遗迹', DrkN: '暗星云', Other: '天体',
  '*': '恒星', '**': '双星'
};

const DSO_ZH_BY_LABEL: Record<string, string> = {
  M1: '蟹状星云', M2: '宝瓶座球状星团', M3: '猎犬座球状星团', M4: '天蝎座球状星团',
  M5: '巨蛇座球状星团', M6: '蝴蝶星团', M7: '托勒密星团', M8: '礁湖星云',
  M10: '蛇夫座球状星团', M11: '野鸭星团', M12: '蛇夫座球状星团', M13: '武仙座球状星团',
  M15: '飞马座球状星团', M16: '鹰状星云', M17: '天鹅星云', M20: '三叶星云',
  M22: '人马座球状星团', M24: '人马座恒星云', M27: '哑铃星云', M31: '仙女座星系',
  M32: '仙女座星系伴星系', M33: '三角座星系', M35: '双子座疏散星团',
  M36: '御夫座疏散星团', M37: '御夫座疏散星团', M38: '御夫座疏散星团',
  M42: '猎户座大星云', M43: '德梅朗星云', M44: '蜂巢星团', M45: '昴星团',
  M51: '涡状星系', M57: '环状星云', M63: '向日葵星系', M64: '黑眼星系',
  M65: '狮子座三重星系', M66: '狮子座三重星系', M67: '巨蟹座疏散星团',
  M68: '长蛇座球状星团', M73: '梅西耶73星团', M74: '幻影星系', M76: '小哑铃星云',
  M77: '鲸鱼座A星系', M78: '猎户座反射星云', M80: '天蝎座球状星团',
  M81: '波德星系', M82: '雪茄星系', M83: '南风车星系', M87: '室女座A星系',
  M92: '武仙座球状星团', M94: '鳄鱼眼星系', M97: '猫头鹰星云', M99: '风车星系',
  M101: '风车星系', M104: '草帽星系', M106: '猎犬座星系',
  NGC7000: '北美洲星云', NGC6960: '面纱星云（西）', NGC6992: '面纱星云（东）',
  NGC2237: '玫瑰星云', NGC2244: '玫瑰星团', NGC5128: '半人马座A星系',
  NGC5139: '半人马座ω星团', NGC104: '杜鹃座47星团', NGC869: '英仙座双星团',
  NGC884: '英仙座双星团', IC434: '马头星云', C9: '洞穴星云', C41: '毕星团',
  C99: '煤袋星云', C14: '英仙座双星团', C33: '面纱星云', C34: '面纱星云',
  C20: '北美洲星云', C22: '蝴蝶星团', C65: '螺旋星云', C63: '螺旋星云',
  C92: '船底座星云', C100: '煤袋星云 / 南十字'
};

const DSO_ZH_BY_COMMON: Record<string, string> = {
  'andromeda galaxy': '仙女座星系',
  'triangulum galaxy': '三角座星系',
  'triangulum pinwheel': '三角座星系',
  'orion nebula': '猎户座大星云',
  'great orion nebula': '猎户座大星云',
  'pleiades': '昴星团',
  'crab nebula': '蟹状星云',
  'ring nebula': '环状星云',
  'dumbbell nebula': '哑铃星云',
  'little dumbbell nebula': '小哑铃星云',
  'barbell nebula': '哑铃星云',
  'cigar galaxy': '雪茄星系',
  "bode's galaxy": '波德星系',
  'sombrero galaxy': '草帽星系',
  'whirlpool galaxy': '涡状星系',
  'sunflower galaxy': '向日葵星系',
  'black eye galaxy': '黑眼星系',
  'evil eye galaxy': '黑眼星系',
  'lagoon nebula': '礁湖星云',
  'trifid nebula': '三叶星云',
  'eagle nebula': '鹰状星云',
  'swan nebula': '天鹅星云',
  'omega nebula': '天鹅星云 / 欧米伽星云',
  'lobster nebula': '天鹅星云',
  'checkmark nebula': '天鹅星云',
  'hercules globular cluster': '武仙座球状星团',
  'hercules cluster': '武仙座球状星团',
  'wild duck cluster': '野鸭星团',
  'beehive': '蜂巢星团',
  'praesepe cluster': '蜂巢星团',
  'hyades': '毕星团',
  "ptolemy's cluster": '托勒密星团',
  'butterfly cluster': '蝴蝶星团',
  'owl nebula': '猫头鹰星云',
  'little dumbbell': '小哑铃星云',
  'southern pinwheel galaxy': '南风车星系',
  'comma pinwheel': '风车星系',
  'virgo cluster pinwheel': '风车星系',
  'virgo galaxy': '室女座星系',
  'double cluster': '英仙座双星团',
  'h & chi persei': '英仙座双星团',
  'north america nebula': '北美洲星云',
  'cave nebula': '洞穴星云',
  'veil nebula': '面纱星云',
  'coalsack nebula': '煤袋星云',
  'rosette nebula': '玫瑰星云',
  'horsehead nebula': '马头星云',
  'helix nebula': '螺旋星云',
  'centaurus a': '半人马座A星系',
  'omega centauri': '半人马座ω星团',
  'large magellanic cloud': '大麦哲伦云',
  'small magellanic cloud': '小麦哲伦云',
  'cat\'s eye nebula': '猫眼星云',
  'blinking planetary': '眨眼星云',
  'eskimo nebula': '爱斯基摩星云',
  'christmas tree cluster': '圣诞树星团',
  'double cluster in perseus': '英仙座双星团',
  'helix': '螺旋星云'
};

function catalogCode(alias: string): string {
  const compact = alias.toUpperCase().replace(/\s+/g, '');
  let match = compact.match(/^M(\d{1,3})$/);
  if (match) return `M${Number(match[1])}`;
  match = compact.match(/^C(\d{1,3})$/);
  if (match) return `C${Number(match[1])}`;
  match = compact.match(/^NGC(\d{1,5})$/);
  if (match) return `NGC ${Number(match[1])}`;
  match = compact.match(/^IC(\d{1,5})$/);
  if (match) return `IC ${Number(match[1])}`;
  return alias;
}

function preferredDsoLabel(object: DeepSkyCatalogObject): string {
  const codes = object.aliases.map(catalogCode);
  return (
    codes.find(code => /^M\d+$/.test(code)) ??
    codes.find(code => /^C\d+$/.test(code)) ??
    codes.find(code => code.startsWith('NGC')) ??
    codes.find(code => code.startsWith('IC')) ??
    catalogCode(object.name)
  );
}

function dsoChineseName(object: DeepSkyCatalogObject, label: string): string {
  const compact = label.replace(/\s+/g, '').toUpperCase();
  const byLabel = DSO_ZH_BY_LABEL[compact] ?? DSO_ZH_BY_LABEL[label.toUpperCase()];
  if (byLabel) return byLabel;
  for (const name of object.commonNames) {
    const zh = DSO_ZH_BY_COMMON[name.toLowerCase()];
    if (zh) return zh;
  }
  return '';
}

function dsoCategory(type: string): 'galaxy' | 'nebula' | 'cluster' | 'other' {
  if (type === 'G' || type === 'GPair' || type === 'GTrpl' || type === 'GGroup') return 'galaxy';
  if (type === 'OCl' || type === 'GCl' || type === '*Ass') return 'cluster';
  if (['PN', 'HII', 'Neb', 'RfN', 'EmN', 'SNR', 'DrkN', 'Cl+N'].includes(type)) return 'nebula';
  return 'other';
}

export interface PlanetariumDso {
  id: string;
  name: string;
  label: string;
  catalogLabel: string;
  chineseName: string;
  commonName: string;
  type: string;
  typeName: string;
  category: 'galaxy' | 'nebula' | 'cluster' | 'other';
  magnitude: number | null;
  majorAxis: number | null;
  minorAxis: number | null;
  constellation: string;
  constellationName: string;
  ra: number;
  dec: number;
  vector: Vec3;
  prominence: number;
  catalogs: string[];
}

function buildDeepSky(): PlanetariumDso[] {
  const result: PlanetariumDso[] = [];
  const seen = new Set<string>();
  const selected: DeepSkyCatalogObject[] = [];
  for (const object of deepSkyObjects) {
    if (invalidDsoTypes.has(object.type)) continue;
    const isMessier = object.catalogs.includes('messier');
    const isCaldwell = object.catalogs.includes('caldwell');
    const mag = object.magnitude;
    const axis = object.majorAxis ?? 0;
    const extraBright =
      (mag !== null && mag <= 9.2 && axis >= 5) ||
      (mag !== null && mag <= 10.5 && object.commonNames.length > 0) ||
      (axis >= 35 && mag !== null && mag <= 11.5);
    if (!isMessier && !isCaldwell && !extraBright) continue;
    selected.push(object);
  }
  selected.sort((a, b) => {
    const rank = (o: DeepSkyCatalogObject) =>
      o.catalogs.includes('messier') ? 0 : o.catalogs.includes('caldwell') ? 1 : 2;
    return (
      rank(a) - rank(b) ||
      (a.magnitude ?? 14) - (b.magnitude ?? 14) ||
      (b.majorAxis ?? 0) - (a.majorAxis ?? 0)
    );
  });
  for (const object of selected) {
    const catalogLabel = preferredDsoLabel(object);
    const dedupeKey = /^(M|C)\d+$/.test(catalogLabel)
      ? catalogLabel
      : `${catalogLabel}:${object.ra.toFixed(2)}:${object.dec.toFixed(2)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const chineseName = dsoChineseName(object, catalogLabel);
    const commonName = object.commonNames[0] ?? '';
    const typeName = DSO_TYPE_NAMES[object.type] ?? object.type;
    const displayLabel = chineseName ? `${catalogLabel} · ${chineseName}` : catalogLabel;
    const isMessier = object.catalogs.includes('messier');
    const isCaldwell = object.catalogs.includes('caldwell');
    const rank = isMessier ? 0 : isCaldwell ? 1 : 2;
    const prominence = rank * 100 + (object.magnitude ?? 13) - Math.min(10, (object.majorAxis ?? 0) / 20) + (chineseName ? -4 : 0);
    result.push({
      id: `d${result.length}`,
      name: object.name,
      label: displayLabel,
      catalogLabel,
      chineseName,
      commonName,
      type: object.type,
      typeName,
      category: dsoCategory(object.type),
      magnitude: object.magnitude,
      majorAxis: object.majorAxis,
      minorAxis: object.minorAxis,
      constellation: object.constellation,
      constellationName: constellationNamesById.get(object.constellation) ?? object.constellation,
      ra: object.ra,
      dec: object.dec,
      vector: vecFromRaDec(object.ra, object.dec),
      prominence,
      catalogs: object.catalogs
    });
  }
  result.sort((a, b) => a.prominence - b.prominence);
  return result;
}

export const PLANETARIUM_DSOS: PlanetariumDso[] = buildDeepSky();
export const DSOS_BY_ID = new Map(PLANETARIUM_DSOS.map(dso => [dso.id, dso]));

// ---------------------------------------------------------------------------
// Milky Way particle field (procedural, fixed to J2000 galactic plane)
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function galacticToEqj(lDeg: number, bDeg: number): Vec3 {
  // J2000 galactic frame (IAU 1958) transformed to J2000 equatorial.
  const raN = 192.859481 * DEG;
  const decN = 27.128251 * DEG;
  const raG = 266.4051 * DEG;
  const decG = -28.936175 * DEG;
  const n: Vec3 = [Math.cos(decN) * Math.cos(raN), Math.cos(decN) * Math.sin(raN), Math.sin(decN)];
  const g: Vec3 = [Math.cos(decG) * Math.cos(raG), Math.cos(decG) * Math.sin(raG), Math.sin(decG)];
  const y = normalize(cross(n, g));
  const l = lDeg * DEG;
  const b = bDeg * DEG;
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const cl = Math.cos(l);
  const sl = Math.sin(l);
  return [
    cb * (cl * g[0] + sl * y[0]) + sb * n[0],
    cb * (cl * g[1] + sl * y[1]) + sb * n[1],
    cb * (cl * g[2] + sl * y[2]) + sb * n[2]
  ];
}

export interface MilkyWayParticle {
  vector: Vec3;
  sizeDeg: number;
  alpha: number;
  /** 0 = silver-blue starlight, 1 = warm galactic core, 2 = cool outer halo, 3 = dark dust rift */
  tint: 0 | 1 | 2 | 3;
  streak: boolean;
}

export interface MilkyWayStar {
  vector: Vec3;
  size: number;
  alpha: number;
  color: string;
}

function gaussian(rand: () => number): number {
  const u = Math.max(1e-6, rand());
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function galacticLongitudeBrightness(lDeg: number): number {
  const ang = (center: number) => (((lDeg - center + 540) % 360) - 180) * DEG;
  const dCore = ang(0); // Sagittarius / Scorpius core
  const dScutum = ang(28); // Scutum star cloud
  const dCygnus = ang(78); // Cygnus star cloud
  const dCas = ang(125); // Cassiopeia / Perseus
  const dWinter = ang(205); // Orion / Monoceros / Gemini / Canis Major winter Milky Way
  const dCarina = ang(295); // Carina / Crux southern Milky Way
  return (
    0.58 +
    0.85 * Math.exp(-(dCore * dCore) / 0.42) +
    0.34 * Math.exp(-(dScutum * dScutum) / 0.16) +
    0.46 * Math.exp(-(dCygnus * dCygnus) / 0.24) +
    0.18 * Math.exp(-(dCas * dCas) / 0.22) +
    0.26 * Math.exp(-(dWinter * dWinter) / 0.65) +
    0.56 * Math.exp(-(dCarina * dCarina) / 0.34)
  );
}

function buildMilkyWay(): { particles: MilkyWayParticle[]; stars: MilkyWayStar[] } {
  const rand = mulberry32(0x51a7c0de);
  const particles: MilkyWayParticle[] = [];
  const stars: MilkyWayStar[] = [];

  const deltaLon = (l: number, center: number) => (((l - center + 540) % 360) - 180) * DEG;
  const sampleLongitude = (): number => {
    for (let i = 0; i < 30; i++) {
      const l = rand() * 360;
      const w = galacticLongitudeBrightness(l);
      if (rand() < w / 1.75) return l;
    }
    return rand() * 360;
  };

  // 1. Continuous soft galactic spine every 3° so the band never breaks,
  // including the winter Milky Way (Auriga/Gemini/Orion/Canis Major).
  for (let l = 0; l < 360; l += 3) {
    const lum = galacticLongitudeBrightness(l);
    const dCore = Math.abs(deltaLon(l, 0));
    const isCore = dCore < 0.52;
    const isCarina = Math.abs(deltaLon(l, 295)) < 0.55;
    particles.push({
      vector: galacticToEqj(l, (rand() - 0.5) * 1.8),
      sizeDeg: (isCore ? 11.5 : 8.5) + rand() * 2.5,
      alpha: clamp(0.085 * lum, 0.05, 0.17),
      tint: isCore ? 1 : isCarina ? 0 : 2,
      streak: false
    });
    // Wide diffuse outer glow along the whole circle
    if (l % 6 === 0) {
      particles.push({
        vector: galacticToEqj(l + (rand() - 0.5) * 2, (rand() - 0.5) * 6),
        sizeDeg: 15.5 + rand() * 5,
        alpha: clamp(0.048 * lum, 0.028, 0.095),
        tint: isCore ? 1 : 2,
        streak: false
      });
    }
  }

  // 2. Clumpy bright star clouds hugging the galactic plane
  for (let i = 0; i < 250; i++) {
    const l = sampleLongitude();
    const lum = galacticLongitudeBrightness(l);
    const dCore = Math.abs(deltaLon(l, 0));
    const bSpread = dCore < 0.45 ? 5.2 : 3.8;
    const b = clamp(gaussian(rand) * bSpread, -15, 15);
    const nearCenter = Math.abs(b) < 6.5 && dCore < 0.55;
    particles.push({
      vector: galacticToEqj(l, b),
      sizeDeg: 3.6 + rand() * 5.8,
      alpha: clamp((0.065 + rand() * 0.075) * lum, 0.045, 0.22),
      tint: nearCenter ? 1 : rand() < 0.68 ? 0 : 2,
      streak: false
    });
  }

  // 3. Great Rift & Coalsack dark dust lanes (drawn over bright clouds with tint=3)
  const riftSpecs: [number, number, number][] = [
    // Great Rift from Cygnus through Aquila & Ophiuchus into Scorpius
    [-12, 0.6, 5.2], [-4, 1.0, 5.6], [4, 1.2, 5.4], [12, 1.4, 5.2],
    [20, 1.6, 5.0], [28, 1.8, 4.8], [36, 1.5, 4.6], [44, 1.2, 4.6],
    [52, 0.9, 4.8], [60, 0.8, 4.6], [68, 0.6, 4.5], [76, 0.4, 4.4],
    [84, 0.5, 4.2], [94, 0.7, 3.8],
    // Subtle outer dust pockets in Perseus / Monoceros
    [136, 0.2, 3.6], [164, -0.3, 3.4], [198, -0.4, 3.4], [228, 0.2, 3.6],
    // Coalsack & southern dust lanes near Crux / Norma
    [275, -0.4, 3.8], [292, -0.6, 4.2], [303, -1.0, 4.4], [316, 0.3, 4.6],
    [330, 0.8, 4.8], [344, 0.9, 5.0]
  ];
  for (const [l, b, size] of riftSpecs) {
    for (let k = 0; k < 2; k++) {
      particles.push({
        vector: galacticToEqj(l + (rand() - 0.5) * 4.5, b + (rand() - 0.5) * 2.1),
        sizeDeg: size * (0.78 + rand() * 0.42),
        alpha: 0.22 + rand() * 0.16,
        tint: 3,
        streak: true
      });
    }
  }

  // 4. Large & Small Magellanic Clouds (iconic southern-sky landmarks)
  const addMagellanicCloud = (raDeg: number, decDeg: number, radiusDeg: number, cloudCount: number, starCount: number) => {
    const cosDec = Math.max(0.15, Math.cos(decDeg * DEG));
    for (let i = 0; i < cloudCount; i++) {
      const dra = (gaussian(rand) * radiusDeg * 0.42) / cosDec;
      const ddec = gaussian(rand) * radiusDeg * 0.32;
      particles.push({
        vector: vecFromRaDec(raDeg + dra, clamp(decDeg + ddec, -89.5, 89.5)),
        sizeDeg: radiusDeg * (0.36 + rand() * 0.32),
        alpha: 0.085 + rand() * 0.06,
        tint: i % 3 === 0 ? 0 : 2,
        streak: false
      });
    }
    for (let i = 0; i < starCount; i++) {
      const dra = (gaussian(rand) * radiusDeg * 0.45) / cosDec;
      const ddec = gaussian(rand) * radiusDeg * 0.34;
      stars.push({
        vector: vecFromRaDec(raDeg + dra, clamp(decDeg + ddec, -89.5, 89.5)),
        size: 0.75 + rand() * 0.85,
        alpha: 0.2 + rand() * 0.36,
        color: rand() < 0.3 ? '#d8e8ff' : '#eef4ff'
      });
    }
  };
  addMagellanicCloud(80.894, -69.756, 4.6, 12, 65); // LMC 大麦哲伦云
  addMagellanicCloud(13.158, -72.800, 2.5, 7, 35); // SMC 小麦哲伦云

  // 5. Fine unresolved star field embedded along the Milky Way
  for (let i = 0; i < 980; i++) {
    const l = sampleLongitude();
    const b = clamp(gaussian(rand) * 6.4, -22, 22);
    const tint = rand() < 0.16 ? '#ffe4c0' : rand() < 0.42 ? '#d4e2ff' : '#e8efff';
    stars.push({
      vector: galacticToEqj(l, b),
      size: 0.75 + rand() * 0.95,
      alpha: 0.18 + rand() * 0.38,
      color: tint
    });
  }
  return { particles, stars };
}

const milkyWayField = buildMilkyWay();
export const MILKY_WAY_PARTICLES = milkyWayField.particles;
export const MILKY_WAY_STARS = milkyWayField.stars;
export const MILKY_WAY_RIFT_COUNT = milkyWayField.particles.filter(p => p.streak).length;

// ---------------------------------------------------------------------------
// Visibility search for the selected object
// ---------------------------------------------------------------------------

export interface VisibilityInfo {
  currentAlt: number;
  currentAz: number;
  transitTime: Date | null;
  transitAlt: number | null;
  riseTime: Date | null;
  setTime: Date | null;
  alwaysUp: boolean;
  alwaysDown: boolean;
}

interface AltSample {
  time: Date;
  alt: number;
  az: number;
}

function refineMaxAltitude(samples: AltSample[], index: number): Date {
  const center = samples[index].time;
  const stepMs = index > 0 && index < samples.length - 1
    ? samples[index + 1].time.getTime() - samples[index].time.getTime()
    : 10 * 60_000;
  if (index > 0 && index < samples.length - 1) {
    const y0 = samples[index - 1].alt;
    const y1 = samples[index].alt;
    const y2 = samples[index + 1].alt;
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-9) {
      const offset = clamp((0.5 * (y0 - y2)) / denom, -0.5, 0.5);
      return new Date(center.getTime() + offset * stepMs);
    }
  }
  return center;
}

function buildVisibility(samples: AltSample[], current: { alt: number; az: number }): VisibilityInfo {
  let maxAlt = -Infinity;
  let maxIndex = 0;
  let minAlt = Infinity;
  let riseIndex = -1;
  let setIndex = -1;
  for (let i = 0; i < samples.length; i++) {
    const alt = samples[i].alt;
    if (alt > maxAlt) {
      maxAlt = alt;
      maxIndex = i;
    }
    if (alt < minAlt) minAlt = alt;
  }
  let alwaysUp = true;
  let alwaysDown = true;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1].alt;
    const cur = samples[i].alt;
    if (prev > 0) alwaysDown = false;
    if (cur > 0) alwaysDown = false;
    if (prev <= 0 || cur <= 0) alwaysUp = false;
    if (prev <= 0 && cur > 0 && riseIndex < 0) riseIndex = i;
    if (prev > 0 && cur <= 0 && setIndex < 0) setIndex = i;
  }
  // If an object crosses the horizon twice, the first crossing in the local-noon window is
  // either evening rise or morning set; return the nearest rise/set pair around tonight.
  const refineCrossing = (index: number): Date => {
    const a = samples[index - 1];
    const b = samples[index];
    const t = clamp((0 - a.alt) / (b.alt - a.alt || 1), 0, 1);
    return new Date(a.time.getTime() + t * (b.time.getTime() - a.time.getTime()));
  };
  const transitTime = refineMaxAltitude(samples, maxIndex);
  return {
    currentAlt: current.alt,
    currentAz: current.az,
    transitTime: maxAlt > 0 ? transitTime : null,
    transitAlt: maxAlt > 0 ? maxAlt : null,
    riseTime: riseIndex > 0 ? refineCrossing(riseIndex) : null,
    setTime: setIndex > 0 ? refineCrossing(setIndex) : null,
    alwaysUp,
    alwaysDown
  };
}

const visibilityCache = new Map<string, { riseTime: Date | null; setTime: Date | null; transitTime: Date | null; transitAlt: number | null; alwaysUp: boolean; alwaysDown: boolean }>();

function visibilityCacheKey(prefix: string, date: Date, location: GeoLocation): string {
  return `${prefix}:${localDateKey(date)}:${location.latitude.toFixed(3)}:${location.longitude.toFixed(3)}:${(location.elevation ?? 0).toFixed(0)}`;
}

export function computeStarVisibility(
  raDeg: number,
  decDeg: number,
  date: Date,
  location: GeoLocation,
  cacheId?: string
): VisibilityInfo {
  const observer = makeObserver(location);
  const currentMatrix = rotationEqjToHor(date, observer);
  const current = horizontalVectorFromRaDec(currentMatrix, raDeg, decDeg);
  const baseKey = cacheId ? `${cacheId}:${raDeg.toFixed(4)}:${decDeg.toFixed(4)}` : '';
  const key = baseKey ? visibilityCacheKey(baseKey, date, location) : '';
  const cached = key ? visibilityCache.get(key) : undefined;
  if (cached) {
    return { ...cached, currentAlt: current.alt, currentAz: current.az };
  }
  const y = date.getFullYear();
  const m = date.getMonth();
  const d = date.getDate();
  const start = new Date(y, m, d, 12, 0, 0).getTime();
  const samples: AltSample[] = [];
  const vector = vecFromRaDec(raDeg, decDeg);
  // 145 samples at 10-minute cadence from local noon to the next local noon.
  for (let i = 0; i <= 144; i++) {
    const t = new Date(start + i * 10 * 60_000);
    const matrix = rotationEqjToHor(t, observer);
    const hor = rotateEqjToHor(matrix, vector);
    const { alt, az } = altitudeAzimuthFromHor(hor);
    samples.push({ time: t, alt, az });
  }
  const built = buildVisibility(samples, current);
  if (key) {
    if (visibilityCache.size > 200) visibilityCache.clear();
    visibilityCache.set(key, {
      riseTime: built.riseTime,
      setTime: built.setTime,
      transitTime: built.transitTime,
      transitAlt: built.transitAlt,
      alwaysUp: built.alwaysUp,
      alwaysDown: built.alwaysDown
    });
  }
  return built;
}

export function computeBodyVisibility(
  bodyId: string,
  date: Date,
  location: GeoLocation
): VisibilityInfo | null {
  const def = SOLAR_BODY_BY_ID.get(bodyId);
  if (!def) return null;
  const observer = makeObserver(location);
  const computeAt = (t: Date) => {
    const eq = Equator(def.body, t, observer, true, true);
    const hor = Horizon(t, observer, eq.ra, eq.dec, 'normal');
    return { alt: hor.altitude, az: norm360(hor.azimuth) };
  };
  const current = computeAt(date);
  const key = visibilityCacheKey(`body:${bodyId}`, date, location);
  const cached = visibilityCache.get(key);
  if (cached) {
    return { ...cached, currentAlt: current.alt, currentAz: current.az };
  }
  const y = date.getFullYear();
  const m = date.getMonth();
  const d = date.getDate();
  const start = new Date(y, m, d, 12, 0, 0).getTime();
  const samples: AltSample[] = [];
  for (let i = 0; i <= 36; i++) {
    const t = new Date(start + i * 40 * 60_000);
    const p = computeAt(t);
    samples.push({ time: t, alt: p.alt, az: p.az });
  }
  const built = buildVisibility(samples, current);
  if (visibilityCache.size > 200) visibilityCache.clear();
  visibilityCache.set(key, {
    riseTime: built.riseTime,
    setTime: built.setTime,
    transitTime: built.transitTime,
    transitAlt: built.transitAlt,
    alwaysUp: built.alwaysUp,
    alwaysDown: built.alwaysDown
  });
  return built;
}

// ---------------------------------------------------------------------------
// Sky palette
// ---------------------------------------------------------------------------

type RGB = [number, number, number];

interface SkyStop {
  alt: number;
  zenith: RGB;
  horizon: RGB;
}

const SKY_STOPS: SkyStop[] = [
  { alt: -30, zenith: [2, 4, 11], horizon: [5, 10, 20] },
  { alt: -18, zenith: [3, 7, 17], horizon: [9, 19, 35] },
  { alt: -12, zenith: [5, 12, 29], horizon: [19, 37, 63] },
  { alt: -6, zenith: [8, 20, 48], horizon: [46, 62, 96] },
  { alt: -1.5, zenith: [15, 34, 76], horizon: [104, 84, 108] },
  { alt: 0.8, zenith: [22, 54, 108], horizon: [206, 140, 102] },
  { alt: 5, zenith: [32, 78, 140], horizon: [186, 170, 174] },
  { alt: 10, zenith: [38, 94, 158], horizon: [158, 199, 224] },
  { alt: 28, zenith: [44, 106, 170], horizon: [182, 211, 231] }
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function skyPalette(sunAlt: number, moonGlow: number): { zenith: RGB; horizon: RGB } {
  const alt = clamp(sunAlt, -30, 28);
  let index = 0;
  while (index < SKY_STOPS.length - 2 && alt > SKY_STOPS[index + 1].alt) index++;
  const a = SKY_STOPS[index];
  const b = SKY_STOPS[index + 1];
  const t = clamp((alt - a.alt) / (b.alt - a.alt || 1), 0, 1);
  const glow = clamp(moonGlow, 0, 1);
  const zenith = lerpRgb(a.zenith, b.zenith, t);
  const horizon = lerpRgb(a.horizon, b.horizon, t);
  return {
    zenith: [
      clamp(zenith[0] + glow * 9, 0, 255),
      clamp(zenith[1] + glow * 13, 0, 255),
      clamp(zenith[2] + glow * 21, 0, 255)
    ],
    horizon: [
      clamp(horizon[0] + glow * 13, 0, 255),
      clamp(horizon[1] + glow * 17, 0, 255),
      clamp(horizon[2] + glow * 24, 0, 255)
    ]
  };
}

export function skyColorAtAltitude(altDeg: number, palette: { zenith: RGB; horizon: RGB }): RGB {
  // Blend horizon -> zenith smoothly; the first ~12 degrees carry the atmospheric gradient.
  const t = clamp(altDeg / 90, 0, 1);
  const curved = Math.pow(t, 0.62);
  return lerpRgb(palette.horizon, palette.zenith, curved);
}

export interface GroundPalette {
  /** Hazy ground color right at the horizon skyline. */
  horizon: RGB;
  /** Mid-distance meadows / terrain. */
  mid: RGB;
  /** Foreground terrain at the bottom of the view. */
  near: RGB;
  /** Distant ridge silhouette. */
  ridge: RGB;
  /** Atmospheric distant ridge tone. */
  farRidge: RGB;
}

const GROUND_STOPS: {
  alt: number;
  horizon: RGB;
  mid: RGB;
  near: RGB;
  ridge: RGB;
  farRidge: RGB;
}[] = [
  { alt: -30, horizon: [8, 12, 21], mid: [4, 7, 13], near: [2, 4, 8], ridge: [5, 8, 14], farRidge: [6, 10, 17] },
  { alt: -16, horizon: [13, 18, 30], mid: [6, 10, 18], near: [2, 4, 8], ridge: [7, 11, 19], farRidge: [9, 14, 24] },
  { alt: -8, horizon: [28, 30, 46], mid: [13, 15, 25], near: [4, 6, 11], ridge: [15, 18, 30], farRidge: [22, 24, 38] },
  { alt: -2.5, horizon: [68, 54, 66], mid: [33, 29, 40], near: [9, 10, 15], ridge: [36, 32, 43], farRidge: [51, 43, 55] },
  { alt: 1.5, horizon: [162, 128, 112], mid: [90, 77, 70], near: [27, 28, 24], ridge: [64, 55, 53], farRidge: [112, 93, 87] },
  { alt: 7, horizon: [148, 160, 156], mid: [84, 101, 88], near: [30, 43, 35], ridge: [61, 78, 68], farRidge: [102, 121, 116] },
  { alt: 18, horizon: [126, 153, 169], mid: [67, 90, 78], near: [29, 44, 35], ridge: [55, 76, 66], farRidge: [89, 114, 120] },
  { alt: 32, horizon: [117, 147, 170], mid: [63, 88, 77], near: [28, 43, 34], ridge: [52, 74, 64], farRidge: [83, 109, 122] }
];

/**
 * Lighting-aware palette for the terrain below the horizon. In daylight the
 * ground reads as hazy bluish-green hills and darker meadow; at sunset it
 * warms; at night only subtle moonlit silhouettes remain.
 */
export function groundPalette(sunAlt: number, moonGlow = 0): GroundPalette {
  const alt = clamp(sunAlt, -30, 32);
  let index = 0;
  while (index < GROUND_STOPS.length - 2 && alt > GROUND_STOPS[index + 1].alt) index++;
  const a = GROUND_STOPS[index];
  const b = GROUND_STOPS[index + 1];
  const t = clamp((alt - a.alt) / (b.alt - a.alt || 1), 0, 1);
  const moon = clamp(moonGlow, 0, 1) * 6;
  const lift = (rgb: RGB, amount: number): RGB => [
    clamp(rgb[0] + amount, 0, 255),
    clamp(rgb[1] + amount * 1.15, 0, 255),
    clamp(rgb[2] + amount * 1.45, 0, 255)
  ];
  return {
    horizon: lift(lerpRgb(a.horizon, b.horizon, t), moon),
    mid: lift(lerpRgb(a.mid, b.mid, t), moon * 0.5),
    near: lift(lerpRgb(a.near, b.near, t), moon * 0.25),
    ridge: lift(lerpRgb(a.ridge, b.ridge, t), moon * 0.6),
    farRidge: lift(lerpRgb(a.farRidge, b.farRidge, t), moon * 0.8)
  };
}

export function rgbCss(rgb: RGB, alpha = 1): string {
  return alpha >= 1
    ? `rgb(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])})`
    : `rgba(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])},${alpha.toFixed(3)})`;
}

export function limitingMagnitude(starVisibility: number, fovDeg: number): number {
  const zoomBoost = clamp((80 - fovDeg) / 80, 0, 1) * 0.85;
  // At full darkness wide field: 6.35; fully zoomed: 7.2. Daylight hides all stars.
  const darkLimit = 6.35 + zoomBoost;
  const dayLimit = -0.4;
  return lerp(dayLimit, darkLimit, clamp(starVisibility, 0, 1));
}

/** Sun altitude in degrees for a given instant and location (used for the 24h timeline). */
export function sunAltitudeAt(date: Date, location: GeoLocation): number {
  const observer = makeObserver(location);
  const eq = Equator(Body.Sun, date, observer, true, true);
  return Horizon(date, observer, eq.ra, eq.dec, 'normal').altitude;
}

export function starAngularSize(mag: number, limitMag: number, zoomBoost = 0): number {
  const delta = limitMag - mag;
  if (delta < 0) return 0;
  return clamp((0.7 + Math.sqrt(delta) * 0.82) * (1 + zoomBoost), 0.75, 4.6);
}

export function planetDisplayRadius(mag: number, kind: SolarBodyKind, fovDeg: number): number {
  const zoom = clamp(70 / Math.max(8, fovDeg), 1, 4);
  if (kind === 'sun') return clamp(5.2 * zoom, 5, 18);
  if (kind === 'moon') return clamp(4.4 * zoom, 4.4, 14);
  const base = clamp(3.9 - mag * 0.58, 1.5, 6.2);
  return clamp(base * clamp(zoom, 1, 2.4), 1.6, 11);
}
