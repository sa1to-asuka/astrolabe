/**
 * Offline artificial satellite orbital propagator powered by satellite.js (SGP4/SDP4).
 *
 * Computes topocentric ENU direction, alt/az, slant range, orbital altitude,
 * velocity, Earth-shadow sunlight status, estimated visual magnitude, live sky
 * trajectory arcs, and upcoming pass predictions.
 */
import {
  twoline2satrec,
  propagate,
  gstime,
  eciToEcf,
  ecfToLookAngles,
  eciToGeodetic,
  radiansToDegrees,
  degreesToRadians,
  type SatRec,
  type EciVec3
} from 'satellite.js';
import { Body, GeoVector, AstroTime } from 'astronomy-engine';
import type { GeoLocation, Vec3 } from './planetarium';

export type SatelliteCategory = 'station' | 'bright' | 'weather' | 'nav' | 'starlink';

export interface SatelliteTleEntry {
  id: string;
  norad: number;
  name: string;
  zhName?: string;
  category: SatelliteCategory;
  line1: string;
  line2: string;
}

export interface SatelliteTlePayload {
  updatedAt: string;
  source: string;
  satellites: SatelliteTleEntry[];
}

export interface PreparedSatellite extends SatelliteTleEntry {
  displayName: string;
  satrec: SatRec;
  /** Rough base absolute magnitude at 1000 km range & full phase. */
  baseMag: number;
}

export interface SatelliteState {
  sat: PreparedSatellite;
  alt: number;
  az: number;
  enu: Vec3;
  rangeKm: number;
  altitudeKm: number;
  velocityKmS: number;
  subLat: number;
  subLon: number;
  sunlit: boolean;
  magnitude: number;
}

export interface SatelliteTrackPoint {
  timeMs: number;
  alt: number;
  az: number;
  enu: Vec3;
  sunlit: boolean;
}

export interface SatellitePass {
  riseTime: Date;
  maxTime: Date;
  maxAlt: number;
  maxAz: number;
  setTime: Date;
  sunlitAtMax: boolean;
  riseAz: number;
  setAz: number;
}

const EARTH_RADIUS_KM = 6378.137;
const AU_KM = 149_597_870.7;

const CATEGORY_LABELS: Record<SatelliteCategory, string> = {
  station: '空间站',
  bright: '亮星',
  weather: '气象',
  nav: '导航',
  starlink: '星链'
};

export function satelliteCategoryLabel(cat: SatelliteCategory): string {
  return CATEGORY_LABELS[cat] ?? '卫星';
}

function estimateBaseMag(entry: SatelliteTleEntry): number {
  if (entry.norad === 25544) return -3.2; // ISS
  if (entry.norad === 48274) return -2.2; // CSS Tiangong
  if (entry.norad === 20580) return 1.2; // Hubble
  if (entry.category === 'station') return 0.5;
  if (entry.category === 'bright') return 2.6;
  if (entry.category === 'starlink') return 4.8;
  if (entry.category === 'weather') return 3.8;
  return 5.5; // nav / high orbit
}

export function prepareSatellites(entries: SatelliteTleEntry[]): PreparedSatellite[] {
  const out: PreparedSatellite[] = [];
  for (const entry of entries) {
    try {
      const satrec = twoline2satrec(entry.line1, entry.line2);
      if (!satrec || satrec.error) continue;
      out.push({
        ...entry,
        displayName: entry.zhName?.trim() || entry.name,
        satrec,
        baseMag: estimateBaseMag(entry)
      });
    } catch {
      /* skip malformed TLE */
    }
  }
  return out;
}

/** Compute Sun unit vector in ECI (J2000 equatorial) for shadow illumination test. */
export function sunUnitVectorEci(date: Date): [number, number, number] {
  const v = GeoVector(Body.Sun, new AstroTime(date), false);
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return [v.x / len, v.y / len, v.z / len];
}

/** Cylindrical Earth shadow check: true if satellite sees sunlight. */
export function isSatelliteSunlit(posEciKm: [number, number, number], sunUnit: [number, number, number]): boolean {
  const proj = posEciKm[0] * sunUnit[0] + posEciKm[1] * sunUnit[1] + posEciKm[2] * sunUnit[2];
  if (proj >= 0) return true; // Sun-side of Earth
  const perpX = posEciKm[0] - proj * sunUnit[0];
  const perpY = posEciKm[1] - proj * sunUnit[1];
  const perpZ = posEciKm[2] - proj * sunUnit[2];
  const perpDistSq = perpX * perpX + perpY * perpY + perpZ * perpZ;
  // Slightly inset radius to account for atmospheric refraction twilight (~30 km)
  const umbraR = EARTH_RADIUS_KM - 25;
  return perpDistSq > umbraR * umbraR;
}

function observerGd(loc: GeoLocation) {
  return {
    longitude: degreesToRadians(loc.longitude),
    latitude: degreesToRadians(loc.latitude),
    height: (loc.elevation ?? 0) / 1000
  };
}

function altAzToEnu(altDeg: number, azDeg: number): Vec3 {
  const altR = (altDeg * Math.PI) / 180;
  const azR = (azDeg * Math.PI) / 180;
  const c = Math.cos(altR);
  return [c * Math.sin(azR), c * Math.cos(azR), Math.sin(altR)];
}

export function propagateSingleSatellite(
  sat: PreparedSatellite,
  date: Date,
  loc: GeoLocation,
  sunUnit?: [number, number, number],
  gmstVal?: number
): SatelliteState | null {
  let pv: ReturnType<typeof propagate>;
  try {
    pv = propagate(sat.satrec, date);
  } catch {
    return null;
  }
  if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
  const pos = pv.position as EciVec3<number>;
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return null;

  const gmst = gmstVal ?? gstime(date);
  const obs = observerGd(loc);
  const posEcf = eciToEcf(pos, gmst);
  const look = ecfToLookAngles(obs, posEcf);
  const alt = radiansToDegrees(look.elevation);
  const az = ((radiansToDegrees(look.azimuth) % 360) + 360) % 360;
  const rangeKm = look.rangeSat;
  if (!Number.isFinite(alt) || !Number.isFinite(az) || !Number.isFinite(rangeKm)) return null;

  const gd = eciToGeodetic(pos, gmst);
  const altitudeKm = gd.height;
  const subLat = radiansToDegrees(gd.latitude);
  const subLon = radiansToDegrees(gd.longitude);

  let velocityKmS = 7.6;
  if (pv.velocity && typeof pv.velocity !== 'boolean') {
    const vel = pv.velocity as EciVec3<number>;
    const v = Math.hypot(vel.x, vel.y, vel.z);
    if (Number.isFinite(v) && v > 0) velocityKmS = v;
  }

  const sun = sunUnit ?? sunUnitVectorEci(date);
  const sunlit = isSatelliteSunlit([pos.x, pos.y, pos.z], sun);
  const rangeFactor = 5 * Math.log10(Math.max(150, rangeKm) / 1000);
  const magnitude = sunlit ? sat.baseMag + rangeFactor : sat.baseMag + rangeFactor + 6.5;

  return {
    sat,
    alt,
    az,
    enu: altAzToEnu(alt, az),
    rangeKm,
    altitudeKm,
    velocityKmS,
    subLat,
    subLon,
    sunlit,
    magnitude
  };
}

export function propagateSatellites(
  sats: PreparedSatellite[],
  date: Date,
  loc: GeoLocation
): SatelliteState[] {
  if (!sats.length) return [];
  const gmst = gstime(date);
  const sun = sunUnitVectorEci(date);
  const out: SatelliteState[] = [];
  for (const sat of sats) {
    const state = propagateSingleSatellite(sat, date, loc, sun, gmst);
    if (state) out.push(state);
  }
  return out;
}

/**
 * Sample a sky trajectory arc centered on `date` for rendering past (dashed)
 * and future (solid) ground-observer paths.
 */
export function computeSatelliteTrack(
  sat: PreparedSatellite,
  date: Date,
  loc: GeoLocation,
  pastMinutes = 6,
  futureMinutes = 14,
  stepSec = 20
): SatelliteTrackPoint[] {
  const pts: SatelliteTrackPoint[] = [];
  const centerMs = date.getTime();
  const sun = sunUnitVectorEci(date);
  const startSec = -pastMinutes * 60;
  const endSec = futureMinutes * 60;
  for (let s = startSec; s <= endSec; s += stepSec) {
    const tMs = centerMs + s * 1000;
    const t = new Date(tMs);
    const st = propagateSingleSatellite(sat, t, loc, sun);
    if (!st) continue;
    pts.push({
      timeMs: tMs,
      alt: st.alt,
      az: st.az,
      enu: st.enu,
      sunlit: st.sunlit
    });
  }
  return pts;
}

/**
 * Scan forward up to `searchHours` for the next above-horizon pass (> `minMaxAltDeg`).
 */
export function predictNextSatellitePass(
  sat: PreparedSatellite,
  startDate: Date,
  loc: GeoLocation,
  searchHours = 24,
  minMaxAltDeg = 8
): SatellitePass | null {
  const startMs = startDate.getTime();
  const endMs = startMs + searchHours * 3_600_000;
  const coarseStep = 60_000;

  let inPass = false;
  let riseMs = 0;
  let riseAz = 0;
  let maxMs = 0;
  let maxAlt = -90;
  let maxAz = 0;
  let maxSunlit = false;

  const obs = observerGd(loc);
  const evalAt = (ms: number) => {
    const d = new Date(ms);
    let pv: ReturnType<typeof propagate>;
    try {
      pv = propagate(sat.satrec, d);
    } catch {
      return null;
    }
    if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
    const pos = pv.position as EciVec3<number>;
    if (!Number.isFinite(pos.x)) return null;
    const gmst = gstime(d);
    const look = ecfToLookAngles(obs, eciToEcf(pos, gmst));
    return {
      alt: radiansToDegrees(look.elevation),
      az: ((radiansToDegrees(look.azimuth) % 360) + 360) % 360,
      pos: [pos.x, pos.y, pos.z] as [number, number, number]
    };
  };

  for (let ms = startMs; ms <= endMs; ms += coarseStep) {
    const sample = evalAt(ms);
    if (!sample) continue;
    if (sample.alt > 0) {
      if (!inPass) {
        inPass = true;
        riseMs = ms;
        riseAz = sample.az;
        maxAlt = sample.alt;
        maxMs = ms;
        maxAz = sample.az;
        maxSunlit = isSatelliteSunlit(sample.pos, sunUnitVectorEci(new Date(ms)));
      } else if (sample.alt > maxAlt) {
        maxAlt = sample.alt;
        maxMs = ms;
        maxAz = sample.az;
        maxSunlit = isSatelliteSunlit(sample.pos, sunUnitVectorEci(new Date(ms)));
      }
    } else if (inPass) {
      if (maxAlt >= minMaxAltDeg) {
        // Refine rise and set to ~10s resolution
        let rMs = riseMs;
        for (let k = riseMs - coarseStep; k <= riseMs; k += 10_000) {
          const s = evalAt(k);
          if (s && s.alt > 0) {
            rMs = k;
            riseAz = s.az;
            break;
          }
        }
        let sMs = ms;
        let sAz = sample.az;
        for (let k = ms - coarseStep; k <= ms; k += 10_000) {
          const s = evalAt(k);
          if (s && s.alt <= 0) {
            sMs = k;
            sAz = s.az;
            break;
          }
        }
        return {
          riseTime: new Date(rMs),
          maxTime: new Date(maxMs),
          maxAlt,
          maxAz,
          setTime: new Date(sMs),
          sunlitAtMax: maxSunlit,
          riseAz,
          setAz: sAz
        };
      }
      inPass = false;
      maxAlt = -90;
    }
  }
  return null;
}

export function formatSatAlt(km: number): string {
  return km >= 1000 ? `${(km / 1000).toFixed(2)} 万km` : `${Math.round(km)} km`;
}

// Re-export unused helper reference avoidance
void AU_KM;
