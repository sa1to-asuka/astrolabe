/**
 * Extra astronomical helpers for the Stellarium-class planetarium:
 *   - Jupiter's 4 Galilean moons via astronomy-engine
 *   - Ecliptic & Galactic Equator unit vectors
 *   - Annual meteor showers catalog & radiant/streak helpers
 *   - Unified bilingual search engine across planets, moons, stars, DSOs, constellations & satellites
 *   - Spherical camera interpolation (Fly-To)
 */
import {
  AstroTime,
  JupiterMoons,
  Rotation_ECL_EQJ,
  Rotation_GAL_EQJ,
  RotateVector,
  Vector
} from 'astronomy-engine';
import {
  PLANETARIUM_CONSTELLATIONS,
  PLANETARIUM_DSOS,
  PLANETARIUM_STARS,
  SOLAR_BODY_DEFS,
  vecFromRaDec,
  type Rotation3,
  type Vec3
} from './planetarium';
import type { PreparedSatellite } from './satellites';

export interface GalileanMoonPos {
  id: 'io' | 'europa' | 'ganymede' | 'callisto';
  name: string;
  englishName: string;
  ra: number;
  dec: number;
  vector: Vec3;
  mag: number;
  color: string;
}

const DEG = Math.PI / 180;

function norm360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Compute real-time apparent J2000 positions of Jupiter's 4 Galilean moons.
 */
export function computeJupiterMoons(
  date: Date,
  jupiterVecEqj: Vec3,
  jupiterDistAu: number
): GalileanMoonPos[] {
  try {
    const jm = JupiterMoons(new AstroTime(date));
    const specs = [
      { id: 'io' as const, name: '木卫一', englishName: 'Io', state: jm.io, mag: 5.0, color: '#f6d88b' },
      { id: 'europa' as const, name: '木卫二', englishName: 'Europa', state: jm.europa, mag: 5.3, color: '#e6eff8' },
      { id: 'ganymede' as const, name: '木卫三', englishName: 'Ganymede', state: jm.ganymede, mag: 4.6, color: '#dfd6c8' },
      { id: 'callisto' as const, name: '木卫四', englishName: 'Callisto', state: jm.callisto, mag: 5.7, color: '#c4bfb6' }
    ];
    const dist = Math.max(3.5, jupiterDistAu);
    const jx = jupiterVecEqj[0] * dist;
    const jy = jupiterVecEqj[1] * dist;
    const jz = jupiterVecEqj[2] * dist;
    return specs.map(s => {
      // JupiterMoons returns planetocentric J2000 EQJ offsets in AU
      const vx = jx + s.state.x;
      const vy = jy + s.state.y;
      const vz = jz + s.state.z;
      const vec = normalize([vx, vy, vz]);
      const ra = norm360(Math.atan2(vec[1], vec[0]) / DEG);
      const dec = Math.asin(Math.max(-1, Math.min(1, vec[2]))) / DEG;
      return {
        id: s.id,
        name: s.name,
        englishName: s.englishName,
        ra,
        dec,
        vector: vec,
        mag: s.mag,
        color: s.color
      };
    });
  } catch {
    return [];
  }
}

/** Precomputed great-circle J2000 unit vectors for the Ecliptic plane (step 3°). */
export const ECLIPTIC_RING_VECTORS: Vec3[] = (() => {
  const rot = Rotation_ECL_EQJ();
  const out: Vec3[] = [];
  for (let lon = 0; lon <= 360; lon += 3) {
    const r = lon * DEG;
    const eq = RotateVector(rot, new Vector(Math.cos(r), Math.sin(r), 0, new AstroTime(new Date(Date.UTC(2000, 0, 1, 12, 0, 0)))));
    out.push(normalize([eq.x, eq.y, eq.z]));
  }
  return out;
})();

/** Precomputed great-circle J2000 unit vectors for the Galactic Equator (step 3°). */
export const GALACTIC_RING_VECTORS: Vec3[] = (() => {
  const rot = Rotation_GAL_EQJ();
  const out: Vec3[] = [];
  for (let l = 0; l <= 360; l += 3) {
    const r = l * DEG;
    const eq = RotateVector(rot, new Vector(Math.cos(r), Math.sin(r), 0, new AstroTime(new Date(Date.UTC(2000, 0, 1, 12, 0, 0)))));
    out.push(normalize([eq.x, eq.y, eq.z]));
  }
  return out;
})();

export interface MeteorShower {
  id: string;
  name: string;
  code: string;
  ra: number;
  dec: number;
  vector: Vec3;
  peakMonth: number;
  peakDay: number;
  activeDays: number;
  zhr: number;
}

const RAW_SHOWERS: Omit<MeteorShower, 'vector'>[] = [
  { id: 'qua', name: '象限仪座流星雨', code: 'QUA', ra: 230.1, dec: 48.5, peakMonth: 1, peakDay: 4, activeDays: 7, zhr: 110 },
  { id: 'lyr', name: '天琴座流星雨', code: 'LYR', ra: 271.4, dec: 33.6, peakMonth: 4, peakDay: 22, activeDays: 8, zhr: 18 },
  { id: 'eta', name: '宝瓶座η流星雨', code: 'ETA', ra: 338.0, dec: -1.0, peakMonth: 5, peakDay: 6, activeDays: 14, zhr: 50 },
  { id: 'sda', name: '宝瓶座δ南流星雨', code: 'SDA', ra: 340.0, dec: -16.0, peakMonth: 7, peakDay: 30, activeDays: 18, zhr: 25 },
  { id: 'per', name: '英仙座流星雨', code: 'PER', ra: 48.0, dec: 58.0, peakMonth: 8, peakDay: 12, activeDays: 16, zhr: 100 },
  { id: 'ori', name: '猎户座流星雨', code: 'ORI', ra: 95.0, dec: 16.0, peakMonth: 10, peakDay: 21, activeDays: 14, zhr: 20 },
  { id: 'leo', name: '狮子座流星雨', code: 'LEO', ra: 152.0, dec: 22.0, peakMonth: 11, peakDay: 17, activeDays: 10, zhr: 15 },
  { id: 'gem', name: '双子座流星雨', code: 'GEM', ra: 112.0, dec: 33.0, peakMonth: 12, peakDay: 14, activeDays: 11, zhr: 120 },
  { id: 'urs', name: '小熊座流星雨', code: 'URS', ra: 217.0, dec: 76.0, peakMonth: 12, peakDay: 22, activeDays: 6, zhr: 10 }
];

export const METEOR_SHOWERS: MeteorShower[] = RAW_SHOWERS.map(s => ({
  ...s,
  vector: vecFromRaDec(s.ra, s.dec)
}));

/** Return active factor [0..1] for a meteor shower on the given calendar date. */
export function meteorShowerActivity(shower: MeteorShower, date: Date): number {
  const year = date.getFullYear();
  let peak = new Date(year, shower.peakMonth - 1, shower.peakDay, 0, 0, 0).getTime();
  const t = date.getTime();
  // Wrap across New Year boundary (e.g. Quadrantids Jan 4 vs Dec 30)
  if (Math.abs(t - peak) > 180 * 86_400_000) {
    peak = new Date(t > peak ? year + 1 : year - 1, shower.peakMonth - 1, shower.peakDay, 0, 0, 0).getTime();
  }
  const diffDays = Math.abs(t - peak) / 86_400_000;
  if (diffDays > shower.activeDays) return 0;
  return Math.max(0.15, 1 - diffDays / shower.activeDays);
}

export type SearchResultKind = 'body' | 'moon' | 'constellation' | 'star' | 'dso' | 'satellite';

export interface SearchResultItem {
  kind: SearchResultKind;
  id: string;
  label: string;
  subLabel: string;
  badge: string;
  suggestedFov?: number;
  scoreKey: string;
}

const KIND_BADGE: Record<SearchResultKind, string> = {
  body: '太阳系',
  moon: '木卫',
  constellation: '星座',
  star: '恒星',
  dso: '深空',
  satellite: '卫星'
};

export function searchPlanetariumObjects(
  query: string,
  satellites: PreparedSatellite[],
  limit = 16
): SearchResultItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    // Quick curated defaults when search box opens
    return [
      { kind: 'body', id: 'jupiter', label: '木星 ♃', subLabel: 'Jupiter · 四大伽利略卫星', badge: '太阳系', suggestedFov: 0.6, scoreKey: '' },
      { kind: 'body', id: 'saturn', label: '土星 ♄', subLabel: 'Saturn · 光环系统', badge: '太阳系', suggestedFov: 0.6, scoreKey: '' },
      { kind: 'body', id: 'moon', label: '月球 ☾', subLabel: 'Moon · 月相表面', badge: '太阳系', suggestedFov: 2.2, scoreKey: '' },
      { kind: 'dso', id: 'M31', label: 'M31 · 仙女座星系', subLabel: '星系 · 实景深空照片', badge: '深空', suggestedFov: 5.5, scoreKey: '' },
      { kind: 'dso', id: 'M42', label: 'M42 · 猎户座大星云', subLabel: '星云 · 实景深空照片', badge: '深空', suggestedFov: 3.0, scoreKey: '' },
      { kind: 'satellite', id: '25544', label: '国际空间站 (ISS)', subLabel: 'ISS (ZARYA) · NORAD 25544', badge: '卫星', suggestedFov: 55, scoreKey: '' },
      { kind: 'satellite', id: '48274', label: '中国空间站 (天宫 CSS)', subLabel: 'CSS (TIANHE) · NORAD 48274', badge: '卫星', suggestedFov: 55, scoreKey: '' },
      { kind: 'constellation', id: 'Cru', label: '南十字座', subLabel: 'Crux · 南天标志星座', badge: '星座', suggestedFov: 55, scoreKey: '' }
    ];
  }

  const hits: (SearchResultItem & { score: number })[] = [];
  const matchScore = (text: string | undefined | null, boost = 0): number => {
    if (!text) return -1;
    const low = text.toLowerCase();
    if (!low) return -1;
    if (low === q) return 100 + boost;
    if (low.startsWith(q)) return 80 + boost;
    const idx = low.indexOf(q);
    if (idx >= 0) return Math.max(20, 62 - idx) + boost;
    return -1;
  };

  for (const b of SOLAR_BODY_DEFS) {
    const s = Math.max(matchScore(b.name, 22), matchScore(b.englishName, 20), matchScore(b.id, 18));
    if (s > 0) {
      hits.push({
        kind: 'body',
        id: b.id,
        label: `${b.name} ${b.symbol}`,
        subLabel: b.englishName,
        badge: KIND_BADGE.body,
        suggestedFov: b.id === 'moon' || b.id === 'sun' ? 2.6 : 0.8,
        scoreKey: b.name,
        score: s
      });
    }
  }

  const jMoons = [
    { id: 'io', zh: '木卫一', en: 'Io' },
    { id: 'europa', zh: '木卫二', en: 'Europa' },
    { id: 'ganymede', zh: '木卫三', en: 'Ganymede' },
    { id: 'callisto', zh: '木卫四', en: 'Callisto' }
  ];
  for (const m of jMoons) {
    const s = Math.max(matchScore(m.zh, 16), matchScore(m.en, 14));
    if (s > 0) {
      hits.push({
        kind: 'moon',
        id: m.id,
        label: `${m.zh} (${m.en})`,
        subLabel: '木星伽利略卫星',
        badge: KIND_BADGE.moon,
        suggestedFov: 0.6,
        scoreKey: m.zh,
        score: s
      });
    }
  }

  for (const sat of satellites) {
    const flagshipBoost = sat.norad === 25544 || sat.norad === 48274 ? 26 : sat.norad === 20580 ? 14 : 0;
    const s = Math.max(
      matchScore(sat.displayName, 18 + flagshipBoost),
      matchScore(sat.name, 16 + flagshipBoost),
      matchScore(sat.id, 14 + flagshipBoost),
      matchScore(`norad ${sat.norad}`, 10)
    );
    if (s > 0) {
      hits.push({
        kind: 'satellite',
        id: sat.id,
        label: sat.displayName,
        subLabel: `${sat.name} · NORAD ${sat.norad}`,
        badge: KIND_BADGE.satellite,
        suggestedFov: 52,
        scoreKey: sat.displayName,
        score: s
      });
    }
  }

  for (const con of PLANETARIUM_CONSTELLATIONS) {
    const s = Math.max(matchScore(con.name, 15), matchScore(con.latin, 12), matchScore(con.id, 10));
    if (s > 0) {
      hits.push({
        kind: 'constellation',
        id: con.id,
        label: con.name,
        subLabel: `${con.latin} (${con.id})`,
        badge: KIND_BADGE.constellation,
        suggestedFov: 58,
        scoreKey: con.name,
        score: s
      });
    }
  }

  for (const dso of PLANETARIUM_DSOS) {
    const s = Math.max(
      matchScore(dso.catalogLabel, 14),
      matchScore(dso.label, 12),
      matchScore(dso.chineseName, 14),
      matchScore(dso.commonName, 8)
    );
    if (s > 0) {
      const majDeg = (dso.majorAxis ?? 30) / 60;
      hits.push({
        kind: 'dso',
        id: dso.id,
        label: dso.label,
        subLabel: `${dso.typeName}${dso.constellationName ? ` · ${dso.constellationName}` : ''}`,
        badge: KIND_BADGE.dso,
        suggestedFov: Math.max(0.9, Math.min(18, majDeg * 3.8)),
        scoreKey: dso.label,
        score: s - (dso.magnitude ?? 8) * 0.4
      });
    }
  }

  for (const star of PLANETARIUM_STARS) {
    if (!star.chineseName && !star.properName && star.mag > 3.2) continue;
    const s = Math.max(
      matchScore(star.chineseName, 13),
      matchScore(star.properName, 10),
      matchScore(star.bayer, 6),
      matchScore(star.designation, 4)
    );
    if (s > 0) {
      const label = star.chineseName || star.properName || star.bayer;
      hits.push({
        kind: 'star',
        id: star.id,
        label,
        subLabel: `${star.properName || star.bayer || ''}${star.mag != null ? ` · 星等 ${star.mag.toFixed(2)}` : ''}`.replace(/^ · /, ''),
        badge: KIND_BADGE.star,
        suggestedFov: 38,
        scoreKey: label,
        score: s - star.mag * 0.7
      });
    }
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit).map(({ score: _s, ...item }) => item);
}

/**
 * Compute camera roll angle (ENU basis) for Equatorial (赤道仪) mount mode so
 * North Celestial Pole points straight up instead of local Zenith.
 */
export function makeEquatorialBasis(
  azDeg: number,
  altDeg: number,
  fovDeg: number,
  width: number,
  height: number,
  matrix: Rotation3
): {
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
} {
  const az = azDeg * DEG;
  const alt = altDeg * DEG;
  const forward: Vec3 = [Math.cos(alt) * Math.sin(az), Math.cos(alt) * Math.cos(az), Math.sin(alt)];
  // North celestial pole in EQJ = (0, 0, 1) -> HOR = (m[0][2], m[1][2], m[2][2]) -> ENU = (-hy, hx, hz)
  const ncpEnu: Vec3 = normalize([-matrix[1][2], matrix[0][2], matrix[2][2]]);
  const dotNf = ncpEnu[0] * forward[0] + ncpEnu[1] * forward[1] + ncpEnu[2] * forward[2];
  let upX = ncpEnu[0] - dotNf * forward[0];
  let upY = ncpEnu[1] - dotNf * forward[1];
  let upZ = ncpEnu[2] - dotNf * forward[2];
  const upLen = Math.hypot(upX, upY, upZ);
  let up: Vec3;
  let right: Vec3;
  if (upLen < 0.04) {
    right = [Math.cos(az), -Math.sin(az), 0];
    up = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0]
    ];
  } else {
    up = [upX / upLen, upY / upLen, upZ / upLen];
    // right = forward x up
    right = normalize([
      forward[1] * up[2] - forward[2] * up[1],
      forward[2] * up[0] - forward[0] * up[2],
      forward[0] * up[1] - forward[1] * up[0]
    ]);
  }
  const fov = Math.max(0.4, Math.min(125, fovDeg));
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

/** Shortest signed angle delta between two azimuths in degrees (-180..+180). */
export function shortestAzDelta(fromAz: number, toAz: number): number {
  let d = (toAz - fromAz) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}
