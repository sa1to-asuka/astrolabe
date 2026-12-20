import { skyToPixel } from './sky';
import type { PixelPoint, SkyPoint, WcsSolution } from './types';

/** Inverse gnomonic (TAN) projection from 0-based pixel coordinates to J2000 (RA, Dec) degrees. */
export function pixelToTanSky(wcs: WcsSolution, x: number, y: number): SkyPoint | null {
  const rad = Math.PI / 180;
  const u = x - (wcs.crpix[0] - 1);
  const v = y - (wcs.crpix[1] - 1);
  const xi = (wcs.cd[0][0] * u + wcs.cd[0][1] * v) * rad;
  const eta = (wcs.cd[1][0] * u + wcs.cd[1][1] * v) * rad;
  const a0 = wcs.crval[0] * rad;
  const d0 = wcs.crval[1] * rad;
  const denom = Math.cos(d0) - eta * Math.sin(d0);
  const ra = (((a0 + Math.atan2(xi, denom)) / rad) % 360 + 360) % 360;
  const dec = Math.atan2(Math.sin(d0) + eta * Math.cos(d0), Math.hypot(xi, denom)) / rad;
  return Number.isFinite(ra) && Number.isFinite(dec) ? { ra, dec } : null;
}

export function estimateWcsFovLabel(wcs: WcsSolution): string {
  const det = Math.abs(wcs.cd[0][0] * wcs.cd[1][1] - wcs.cd[0][1] * wcs.cd[1][0]);
  const scale = Math.sqrt(Math.max(det, 1e-12));
  return `${(scale * wcs.width).toFixed(1)}° × ${(scale * wcs.height).toFixed(1)}°`;
}

export interface GridLine {
  label: string;
  axis: 'ra' | 'dec';
  points: PixelPoint[];
  labelPoint?: PixelPoint;
}

export interface ReferenceCurve {
  id: 'equator' | 'ecliptic' | 'galactic';
  label: string;
  color: string;
  paths: PixelPoint[][];
}

export interface ReferenceCurvesResult {
  curves: ReferenceCurve[];
  galacticCenter: PixelPoint | null;
}

function estimateFovDeg(wcs: WcsSolution): number {
  const det = Math.abs(wcs.cd[0][0] * wcs.cd[1][1] - wcs.cd[0][1] * wcs.cd[1][0]);
  const scaleDegPerPx = Math.sqrt(Math.max(det, 1e-12));
  return scaleDegPerPx * Math.max(wcs.width, wcs.height);
}

function insidePad(p: PixelPoint, w: number, h: number, pad = 24): boolean {
  return p.x >= -pad && p.x <= w + pad && p.y >= -pad && p.y <= h + pad;
}

function samplePath(
  wcs: WcsSolution,
  coords: [number, number][],
  maxJumpPx: number
): PixelPoint[][] {
  const w = wcs.width;
  const h = wcs.height;
  const paths: PixelPoint[][] = [];
  let cur: PixelPoint[] = [];

  for (const [ra, dec] of coords) {
    const p = skyToPixel(wcs, ra, dec);
    if (!p || !insidePad(p, w, h, Math.max(w, h) * 0.15)) {
      if (cur.length >= 2) paths.push(cur);
      cur = [];
      continue;
    }
    if (cur.length > 0) {
      const prev = cur[cur.length - 1];
      if (Math.hypot(p.x - prev.x, p.y - prev.y) > maxJumpPx) {
        if (cur.length >= 2) paths.push(cur);
        cur = [];
      }
    }
    cur.push(p);
  }
  if (cur.length >= 2) paths.push(cur);
  return paths;
}

function formatRaShort(raDeg: number): string {
  const h = ((raDeg % 360) + 360) % 360 / 15;
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return mm === 0 ? `${hh}h` : `${hh}h${mm}m`;
}

export function projectEquatorialGrid(wcs: WcsSolution): GridLine[] {
  const fov = estimateFovDeg(wcs);
  const stepDec = fov > 50 ? 15 : fov > 25 ? 10 : fov > 10 ? 5 : fov > 3 ? 2 : 1;
  const stepRa = fov > 50 ? 15 : fov > 25 ? 15 : fov > 10 ? 7.5 : fov > 3 ? 3.75 : 1.25;
  const maxJump = Math.max(wcs.width, wcs.height) * 0.35;
  const lines: GridLine[] = [];

  // Constant Dec circles
  for (let dec = -75; dec <= 75; dec += stepDec) {
    const coords: [number, number][] = [];
    for (let ra = 0; ra <= 360; ra += 2) coords.push([ra, dec]);
    for (const seg of samplePath(wcs, coords, maxJump)) {
      const vis = seg.filter(p => p.x >= 0 && p.x <= wcs.width && p.y >= 0 && p.y <= wcs.height);
      if (vis.length < 2) continue;
      lines.push({
        label: `${dec >= 0 ? '+' : ''}${dec}°`,
        axis: 'dec',
        points: seg,
        labelPoint: vis[0]
      });
    }
  }

  // Constant RA meridians
  for (let ra = 0; ra < 360; ra += stepRa) {
    const coords: [number, number][] = [];
    for (let dec = -85; dec <= 85; dec += 2) coords.push([ra, dec]);
    for (const seg of samplePath(wcs, coords, maxJump)) {
      const vis = seg.filter(p => p.x >= 0 && p.x <= wcs.width && p.y >= 0 && p.y <= wcs.height);
      if (vis.length < 2) continue;
      lines.push({
        label: formatRaShort(ra),
        axis: 'ra',
        points: seg,
        labelPoint: vis[vis.length - 1]
      });
    }
  }

  return lines;
}

/** Convert galactic (l, b) in degrees to J2000 equatorial (ra, dec) degrees. */
export function galacticToEquatorial(lDeg: number, bDeg: number): [number, number] {
  const rad = Math.PI / 180;
  const l = lDeg * rad;
  const b = bDeg * rad;
  // IAU J2000 standard values
  const raNGP = 192.85948 * rad;
  const decNGP = 27.12825 * rad;
  const lNCP = 122.93192 * rad;

  const sinDec = Math.sin(decNGP) * Math.sin(b) + Math.cos(decNGP) * Math.cos(b) * Math.cos(lNCP - l);
  const dec = Math.asin(Math.max(-1, Math.min(1, sinDec)));
  const y = Math.cos(b) * Math.sin(lNCP - l);
  const x = Math.cos(decNGP) * Math.sin(b) - Math.sin(decNGP) * Math.cos(b) * Math.cos(lNCP - l);
  const ra = ((Math.atan2(y, x) + raNGP) / rad + 360) % 360;
  return [ra, dec / rad];
}

export function projectReferenceCurves(wcs: WcsSolution): ReferenceCurvesResult {
  const maxJump = Math.max(wcs.width, wcs.height) * 0.35;
  const eps = (23.4392911 * Math.PI) / 180;

  const eqCoords: [number, number][] = [];
  const ecCoords: [number, number][] = [];
  const galCoords: [number, number][] = [];

  for (let a = 0; a <= 360; a += 1.5) {
    eqCoords.push([a, 0]);
    const ecDec = (Math.atan(Math.tan(eps) * Math.sin((a * Math.PI) / 180)) * 180) / Math.PI;
    ecCoords.push([a, ecDec]);
    galCoords.push(galacticToEquatorial(a, 0));
  }

  const curves: ReferenceCurve[] = [
    {
      id: 'equator',
      label: '天赤道',
      color: 'rgba(130, 198, 224, 0.55)',
      paths: samplePath(wcs, eqCoords, maxJump)
    },
    {
      id: 'ecliptic',
      label: '黄道',
      color: 'rgba(242, 206, 122, 0.65)',
      paths: samplePath(wcs, ecCoords, maxJump)
    },
    {
      id: 'galactic',
      label: '银道面',
      color: 'rgba(202, 168, 240, 0.72)',
      paths: samplePath(wcs, galCoords, maxJump)
    }
  ];

  // Galactic Center (Sgr A* J2000)
  const gc = skyToPixel(wcs, 266.405, -28.936);
  const galacticCenter =
    gc && gc.x >= 0 && gc.x <= wcs.width && gc.y >= 0 && gc.y <= wcs.height ? gc : null;

  return { curves, galacticCenter };
}
