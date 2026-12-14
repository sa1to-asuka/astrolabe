import type { CatalogAlignmentAnchor, CatalogAlignmentQuality, Constellation, DetectedStar, PixelCorrection, PixelPoint, ProjectedConstellation, ProjectedConstellationArt, ProjectedNode, ProjectedStar, SipPolynomial, SolveAnchor, StarCatalogEntry, WcsSolution } from './types';
import catalog from './data/constellations.json';
import constellationArt from './data/constellation-art.json';
import stars from './data/stars.json';
import alignmentStars from './data/alignment-stars.json';
import chineseStarNames from './data/star-names-zh.json';

const rad = Math.PI / 180;
const alignmentCatalog = [
  ...(stars as StarCatalogEntry[]),
  ...(alignmentStars as StarCatalogEntry[])
];
function normalizedRa(ra: number): number {
  return ((ra % 360) + 360) % 360;
}
function vertexKey(ra: number, dec: number): string {
  return `${normalizedRa(ra).toFixed(6)}:${dec.toFixed(6)}`;
}
function polynomial(p: SipPolynomial | undefined, u: number, v: number): number {
  return p?.coefficients.reduce((sum, [i, j, coefficient]) => sum + coefficient * u ** i * v ** j, 0) ?? 0;
}
function applyPixelCorrection(correction: PixelCorrection | undefined, x: number, y: number, width: number, height: number): PixelPoint {
  if (!correction?.coefficients.length) return { x, y };
  const u = x / width * 2 - 1, v = y / height * 2 - 1;
  let dx = 0, dy = 0;
  for (const coefficient of correction.coefficients) {
    const term = u ** coefficient.i * v ** coefficient.j;
    dx += coefficient.dx * term; dy += coefficient.dy * term;
  }
  dx *= width; dy *= height;
  const magnitude = Math.hypot(dx, dy);
  if (magnitude > correction.maxCorrectionPx && magnitude > 0) {
    const factor = correction.maxCorrectionPx / magnitude; dx *= factor; dy *= factor;
  }
  return { x: x + dx, y: y + dy };
}
/** TAN sky projection followed by numerical inverse SIP. Astrometry image coordinates are 1-based with the image row order preserved. */
function skyToBasePixel(wcs: WcsSolution, ra: number, dec: number): PixelPoint | null {
  const ra0 = wcs.crval[0] * rad, dec0 = wcs.crval[1] * rad;
  const d = dec * rad, dra = ((ra * rad - ra0 + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  const cosc = Math.sin(dec0) * Math.sin(d) + Math.cos(dec0) * Math.cos(d) * Math.cos(dra);
  if (cosc <= 0.000001) return null;
  const xi = Math.cos(d) * Math.sin(dra) / cosc / rad;
  const eta = (Math.cos(dec0) * Math.sin(d) - Math.sin(dec0) * Math.cos(d) * Math.cos(dra)) / cosc / rad;
  const [[a, b], [c, d2]] = wcs.cd, det = a * d2 - b * c;
  if (Math.abs(det) < 1e-16) return null;
  const U = (d2 * xi - b * eta) / det, V = (-c * xi + a * eta) / det;
  let u = U, v = V;
  if (wcs.a || wcs.b) {
    for (let n = 0; n < 25; n++) {
      const f = u + polynomial(wcs.a, u, v) - U, g = v + polynomial(wcs.b, u, v) - V;
      if (Math.max(Math.abs(f), Math.abs(g)) < 1e-6) break;
      const h = 0.01;
      const j11 = 1 + (polynomial(wcs.a, u + h, v) - polynomial(wcs.a, u - h, v)) / (2 * h);
      const j12 = (polynomial(wcs.a, u, v + h) - polynomial(wcs.a, u, v - h)) / (2 * h);
      const j21 = (polynomial(wcs.b, u + h, v) - polynomial(wcs.b, u - h, v)) / (2 * h);
      const j22 = 1 + (polynomial(wcs.b, u, v + h) - polynomial(wcs.b, u, v - h)) / (2 * h);
      const jd = j11 * j22 - j12 * j21;
      if (Math.abs(jd) < 1e-12) return null;
      u -= (j22 * f - j12 * g) / jd; v -= (-j21 * f + j11 * g) / jd;
    }
    if (Math.max(Math.abs(u + polynomial(wcs.a, u, v) - U), Math.abs(v + polynomial(wcs.b, u, v) - V)) > 0.05) return null;
  }
  const x = wcs.crpix[0] + u - 1, y = wcs.crpix[1] + v - 1;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function skyToPixel(wcs: WcsSolution, ra: number, dec: number): PixelPoint | null {
  const base = skyToBasePixel(wcs, ra, dec);
  return base ? applyPixelCorrection(wcs.pixelCorrection, base.x, base.y, wcs.width, wcs.height) : null;
}

function inside(p: PixelPoint, w: number, h: number) { return p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= h; }
interface StarGrid {
  cell: number;
  width: number;
  height: number;
  buckets: Map<string, DetectedStar[]>;
}
function starGrid(points: DetectedStar[], width: number, height: number, requestedCell?: number): StarGrid | null {
  if (!points.length) return null;
  // Generic snapping is only a final sub-pixel polish. Catalogue identities
  // from refineCatalogAlignment take precedence and cannot be stolen by a
  // nearby source.
  const cell = requestedCell ?? Math.max(2.25, Math.min(4, Math.min(width, height) * 0.00065));
  const buckets = new Map<string, DetectedStar[]>();
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const key = `${Math.floor(point.x / cell)}:${Math.floor(point.y / cell)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(point); else buckets.set(key, [point]);
  }
  return { cell, width, height, buckets };
}
function interpolate(a: [number, number], b: [number, number], t: number): [number, number] {
  // Spherical interpolation also handles the 0/360 degree meridian.
  const vec = ([r, d]: [number, number]) => [Math.cos(d * rad) * Math.cos(r * rad), Math.cos(d * rad) * Math.sin(r * rad), Math.sin(d * rad)];
  const va = vec(a), vb = vec(b);
  const angle = Math.acos(Math.max(-1, Math.min(1, va.reduce((s, n, i) => s + n * vb[i], 0))));
  if (angle < 1e-9) return a;
  const v = va.map((n, i) => (n * Math.sin((1 - t) * angle) + vb[i] * Math.sin(t * angle)) / Math.sin(angle));
  return [Math.atan2(v[1], v[0]) / rad, Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad];
}

function matchingAlignedAnchor(
  anchors: CatalogAlignmentAnchor[],
  ra: number,
  dec: number
): CatalogAlignmentAnchor | undefined {
  if (!anchors.length) return undefined;
  let nearest: CatalogAlignmentAnchor | undefined;
  let nearestDistance = Infinity;
  const cosDec = Math.max(.1, Math.cos(dec * rad));
  for (const anchor of anchors) {
    const dra = ((anchor.ra - ra + 540) % 360) - 180;
    const distance = Math.hypot(dra * cosDec, anchor.dec - dec);
    // A named star identity must beat a nearby faint catalogue neighbour.
    // HYG can contain multiple components within the old figure tolerance;
    // binding the exact identity first keeps the line endpoint on the star
    // that actually defines the constellation.
    if (distance <= 1e-7) return anchor;
    if (distance < nearestDistance) {
      nearest = anchor;
      nearestDistance = distance;
    }
  }
  // The constellation figures are an artistic overlay while this catalogue
  // contains the measured stellar positions. Their vertices can differ by
  // several arcseconds, so callers first resolve the star identity and then
  // match that identity's catalogue position here. Keep this radius below a
  // typical close pair while allowing the two historical datasets to differ.
  return nearestDistance <= .0022 ? nearest : undefined;
}

/**
 * The polynomial fit removes the lens-wide error. This smooth residual field
 * uses the accepted catalogue identities as local witnesses, so a small
 * residual in one corner is not averaged into the opposite corner. It is
 * deliberately capped and never used with fewer than four nearby witnesses.
 */
function applyLocalResidualCorrection(
  anchors: CatalogAlignmentAnchor[],
  point: PixelPoint,
  width: number,
  height: number
): PixelPoint {
  if (anchors.length < 4) return point;
  const sigma = Math.max(24, Math.min(120, Math.min(width, height) * .032));
  const radius = sigma * 2.35, radiusSquared = radius * radius;
  let weightSum = 0, dx = 0, dy = 0, count = 0;
  for (const anchor of anchors) {
    const anchorDistance = (anchor.predictedX - point.x) ** 2 + (anchor.predictedY - point.y) ** 2;
    if (anchorDistance > radiusSquared) continue;
    const weight = Math.exp(-.5 * anchorDistance / (sigma * sigma));
    dx += (anchor.x - anchor.predictedX) * weight;
    dy += (anchor.y - anchor.predictedY) * weight;
    weightSum += weight;
    count++;
  }
  if (count < 4 || weightSum <= 1e-8) return point;
  dx /= weightSum; dy /= weightSum;
  const magnitude = Math.hypot(dx, dy), cap = 3.5;
  if (magnitude > cap && magnitude > 0) {
    dx *= cap / magnitude; dy *= cap / magnitude;
  }
  return { x: point.x + dx, y: point.y + dy };
}

interface DetectedVertexMatch {
  point: PixelPoint;
  measured: boolean;
  nearestDistance: number;
}

/**
 * A catalogue vertex can be tied to a measured image source only when the
 * candidate is close and isolated from every competing source. Constellation
 * endpoints are themselves catalogue stars, so their identity is resolved
 * before the source is accepted. This prevents a 10-pixel "snap" onto an
 * unrelated Milky Way star when the real endpoint is faint or unresolved.
 */
function matchDetectedVertex(
  grid: StarGrid | null,
  projected: PixelPoint,
  width: number,
  height: number,
  catalogIdentity = false,
  catalogMagnitude = Number.POSITIVE_INFINITY
): DetectedVertexMatch {
  if (!grid) return { point: projected, measured: false, nearestDistance: Infinity };
  const minDimension = Math.min(width, height);
  const searchRadius = catalogIdentity
    ? Math.max(4, Math.min(10, minDimension * .0027))
    : Math.max(2.8, Math.min(4.8, minDimension * .0013));
  const edgeDistance = Math.min(projected.x, projected.y, width - projected.x, height - projected.y);
  const edgeRatio = edgeDistance / Math.max(1, minDimension);
  // A wide camera lens distorts most strongly away from the optical centre,
  // while local seeing and catalogue rounding can add another few dozen pixels
  // near a magnified frame edge. Search farther for stars that are bright in
  // both the catalogue and the actual exposure, then require one source to be
  // unmistakably brighter than every competing detection.
  const brightRadius = catalogMagnitude <= 3.6
    ? 58
    : catalogMagnitude <= 4.8
      ? 44
      : catalogMagnitude <= 5.2
        ? 28
        : 0;
  const edgeRadius = edgeRatio <= .22 ? Math.min(78, minDimension * .021) : 0;
  const extendedRadius = catalogIdentity
    ? Math.max(searchRadius, Math.min(minDimension * .021, Math.max(brightRadius, edgeRadius)))
    : searchRadius;
  const cellRadius = Math.ceil(extendedRadius / grid.cell);
  const cx = Math.floor(projected.x / grid.cell);
  const cy = Math.floor(projected.y / grid.cell);
  const nearby: { point: DetectedStar; distance: number }[] = [];
  for (let ix = cx - cellRadius; ix <= cx + cellRadius; ix++) {
    for (let iy = cy - cellRadius; iy <= cy + cellRadius; iy++) {
      for (const point of grid.buckets.get(`${ix}:${iy}`) ?? []) {
        const distance = Math.hypot(point.x - projected.x, point.y - projected.y);
        if (distance <= extendedRadius) nearby.push({ point, distance });
      }
    }
  }
  if (!nearby.length) {
    return { point: projected, measured: false, nearestDistance: Infinity };
  }
  nearby.sort((a, b) => a.distance - b.distance);
  const withinNormalRadius = nearby.filter(candidate => candidate.distance <= searchRadius);
  const nearest = withinNormalRadius[0];
  const secondDistance = withinNormalRadius[1]?.distance ?? Infinity;
  const normalDistance = nearest?.distance ?? Infinity;
  const confidentlyNearest = catalogIdentity && normalDistance <= 3.2;
  const isolated = confidentlyNearest || normalDistance <= (catalogIdentity ? 2.4 : 1.35) ||
    secondDistance >= normalDistance * (catalogIdentity ? 1.36 : 1.45) +
      (catalogIdentity ? 1.1 : 1.5);
  const minimumIntensity = catalogIdentity ? .055 : .16;
  const measured = !!nearest && isolated && nearest.point.intensity >= minimumIntensity;
  if (measured || extendedRadius === searchRadius) {
    return {
      point: measured ? { x: nearest.point.x, y: nearest.point.y } : projected,
      measured,
      nearestDistance: normalDistance
    };
  }

  const minimumBrightIntensity = Math.max(.34, Math.min(.6, .6 - Math.max(0, catalogMagnitude - 2) * .07));
  const bright = nearby
    .filter(candidate => candidate.point.intensity >= minimumBrightIntensity)
    .sort((a, b) => {
      const score = (candidate: typeof a) =>
        candidate.distance -
        candidate.point.intensity * 32 -
        Math.max(0, 5 - catalogMagnitude) * 1.5;
      return score(a) - score(b);
    });
  const best = bright[0];
  if (!best) return { point: projected, measured: false, nearestDistance: nearby[0]?.distance ?? Infinity };
  const competing = nearby.find(candidate =>
    candidate !== best &&
    candidate.point.intensity >= .34 &&
    candidate.distance < best.distance * 1.45 + 8
  );
  if (competing) {
    return { point: projected, measured: false, nearestDistance: best.distance };
  }
  return {
    point: { x: best.point.x, y: best.point.y },
    measured: true,
    nearestDistance: best.distance
  };
}

let constellationStarGrid: Map<string, StarCatalogEntry[]> | null = null;
const constellationStarCache = new Map<string, StarCatalogEntry | null>();
const STAR_GRID_CELL_DEG = .05;

function catalogStarCell(ra: number, dec: number): string {
  return `${Math.floor(normalizedRa(ra) / STAR_GRID_CELL_DEG)}:${Math.floor((dec + 90) / STAR_GRID_CELL_DEG)}`;
}

function catalogStarIndex(): Map<string, StarCatalogEntry[]> {
  if (constellationStarGrid) return constellationStarGrid;
  constellationStarGrid = new Map();
  for (const star of stars as StarCatalogEntry[]) {
    const key = catalogStarCell(star.ra, star.dec);
    const bucket = constellationStarGrid.get(key);
    if (bucket) bucket.push(star);
    else constellationStarGrid.set(key, [star]);
  }
  return constellationStarGrid;
}

/**
 * The bundled constellation figure file stores the actual J2000 positions of
 * its figure stars. Resolve each vertex back to the same identity in the star
 * catalogue so labels, measured centres and line ends share one source.
 */
function constellationVertexStar(ra: number, dec: number): StarCatalogEntry | undefined {
  const key = vertexKey(ra, dec);
  if (constellationStarCache.has(key)) {
    return constellationStarCache.get(key) ?? undefined;
  }
  const grid = catalogStarIndex();
  const centerRa = Math.floor(normalizedRa(ra) / STAR_GRID_CELL_DEG);
  const centerDec = Math.floor((dec + 90) / STAR_GRID_CELL_DEG);
  const cosDec = Math.max(.1, Math.cos(dec * rad));
  let nearest: StarCatalogEntry | undefined;
  let nearestDistance = Infinity;
  for (let ix = centerRa - 1; ix <= centerRa + 1; ix++) {
    for (let iy = centerDec - 1; iy <= centerDec + 1; iy++) {
      const wrappedX = ((ix % 7200) + 7200) % 7200;
      for (const star of grid.get(`${wrappedX}:${iy}`) ?? []) {
        const dra = Math.abs(((star.ra - ra + 540) % 360) - 180) * cosDec;
        const distance = Math.hypot(dra, star.dec - dec);
        if (distance < nearestDistance) {
          nearest = star;
          nearestDistance = distance;
        }
      }
    }
  }
  const resolved = nearestDistance <= .012 ? nearest : undefined;
  constellationStarCache.set(key, resolved ?? null);
  return resolved;
}

interface ResolvedVertex {
  node: ProjectedNode;
  star?: StarCatalogEntry;
}

function resolveConstellationVertex(
  sky: [number, number],
  wcs: WcsSolution,
  grid: StarGrid | null,
  anchors: CatalogAlignmentAnchor[]
): ResolvedVertex | null {
  const [originalRa, dec] = sky;
  const ra = normalizedRa(originalRa);
  const star = constellationVertexStar(ra, dec);
  // Constellation figures store rounded/artistic vertex coordinates. Match
  // the already-resolved catalogue star, not the rounded figure vertex, or a
  // 1-30 arcsecond catalogue difference becomes a visible multi-pixel error.
  const catalogRa = normalizedRa(star?.ra ?? ra);
  const catalogDec = star?.dec ?? dec;
  const aligned = matchingAlignedAnchor(anchors, catalogRa, catalogDec);
  const projected = projectSkyPoint(wcs, catalogRa, catalogDec, anchors);
  if (aligned) {
    const designation = star?.bayer ? `${bayerLabel(star.bayer)} ${star.con}` : undefined;
    const chineseName = star ? (chineseStarNames as Record<string, string>)[star.name] ?? '' : '';
    return {
      star,
      node: {
        x: aligned.x,
        y: aligned.y,
        measured: true,
        binding: 'catalog',
        confidence: 1,
        ra: catalogRa,
        dec: catalogDec,
        mag: star?.mag,
        designation,
        chineseName
      }
    };
  }
  if (!projected) return null;
  const match = matchDetectedVertex(grid, projected, wcs.width, wcs.height, !!star, star?.mag);
  const designation = star?.bayer ? `${bayerLabel(star.bayer)} ${star.con}` : undefined;
  const chineseName = star ? (chineseStarNames as Record<string, string>)[star.name] ?? '' : '';
  const confidence = match.measured
    ? Math.max(.7, 1 - match.nearestDistance / 7.5)
    : Math.max(.2, .55 - match.nearestDistance / 24);
  return {
    star,
    node: {
      x: match.point.x,
      y: match.point.y,
      measured: match.measured,
      binding: match.measured ? 'measured' : 'projected',
      confidence: Number.isFinite(confidence) ? Math.min(1, confidence) : .2,
      ra: catalogRa,
      dec: catalogDec,
      mag: star?.mag,
      designation,
      chineseName
    }
  };
}

export function projectSkyPoint(
  wcs: WcsSolution,
  ra: number,
  dec: number,
  catalogAnchors: CatalogAlignmentAnchor[] = []
): PixelPoint | null {
  const point = skyToPixel(wcs, ra, dec);
  return point ? applyLocalResidualCorrection(catalogAnchors, point, wcs.width, wcs.height) : null;
}

/**
 * Project a catalogue identity through both the fitted residual field and an
 * exact measured anchor when that star was confirmed in the image.
 */
export function projectCatalogPoint(
  wcs: WcsSolution,
  ra: number,
  dec: number,
  catalogAnchors: CatalogAlignmentAnchor[] = []
): PixelPoint | null {
  const aligned = matchingAlignedAnchor(catalogAnchors, normalizedRa(ra), dec);
  return aligned
    ? { x: aligned.x, y: aligned.y }
    : projectSkyPoint(wcs, ra, dec, catalogAnchors);
}

interface ConstellationArtEntry {
  file: string;
  width: number;
  height: number;
  anchors: { x: number; y: number; ra: number; dec: number }[];
}

function solveAffine3(
  src: readonly { x: number; y: number }[],
  dst: readonly PixelPoint[]
): [number, number, number, number, number, number] | null {
  const [s0, s1, s2] = src;
  const [d0, d1, d2] = dst;
  const det =
    s0.x * (s1.y - s2.y) -
    s0.y * (s1.x - s2.x) +
    (s1.x * s2.y - s2.x * s1.y);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null;
  const inv00 = (s1.y - s2.y) / det, inv01 = (s2.y - s0.y) / det, inv02 = (s0.y - s1.y) / det;
  const inv10 = (s2.x - s1.x) / det, inv11 = (s0.x - s2.x) / det, inv12 = (s1.x - s0.x) / det;
  const inv20 = (s1.x * s2.y - s2.x * s1.y) / det;
  const inv21 = (s2.x * s0.y - s0.x * s2.y) / det;
  const inv22 = (s0.x * s1.y - s1.x * s0.y) / det;

  const a = inv00 * d0.x + inv01 * d1.x + inv02 * d2.x;
  const c = inv10 * d0.x + inv11 * d1.x + inv12 * d2.x;
  const e = inv20 * d0.x + inv21 * d1.x + inv22 * d2.x;
  const b = inv00 * d0.y + inv01 * d1.y + inv02 * d2.y;
  const d = inv10 * d0.y + inv11 * d1.y + inv12 * d2.y;
  const f = inv20 * d0.y + inv21 * d1.y + inv22 * d2.y;
  const matrix: [number, number, number, number, number, number] = [a, b, c, d, e, f];
  return matrix.every(Number.isFinite) ? matrix : null;
}

function projectConstellationArt(
  id: string,
  wcs: WcsSolution,
  catalogAnchors: CatalogAlignmentAnchor[]
): ProjectedConstellationArt | undefined {
  const entry = (constellationArt as Record<string, ConstellationArtEntry>)[id];
  if (!entry || entry.anchors.length < 3) return undefined;
  const projectedAnchors: PixelPoint[] = [];
  for (const anchor of entry.anchors.slice(0, 3)) {
    const p = projectCatalogPoint(wcs, anchor.ra, anchor.dec, catalogAnchors);
    if (!p) return undefined;
    projectedAnchors.push(p);
  }
  const matrix = solveAffine3(entry.anchors, projectedAnchors);
  if (!matrix) return undefined;
  const [a, b, c, d, e, f] = matrix;
  const scaleX = Math.hypot(a, b);
  const scaleY = Math.hypot(c, d);
  const linearDet = Math.abs(a * d - b * c);
  if (
    scaleX < .05 || scaleX > 40 ||
    scaleY < .05 || scaleY > 40 ||
    Math.max(scaleX, scaleY) / Math.min(scaleX, scaleY) > 3.5 ||
    linearDet < 1e-4
  ) {
    return undefined;
  }
  const corners = [
    { x: e, y: f },
    { x: a * entry.width + e, y: b * entry.width + f },
    { x: c * entry.height + e, y: d * entry.height + f },
    { x: a * entry.width + c * entry.height + e, y: b * entry.width + d * entry.height + f }
  ];
  const minX = Math.min(...corners.map(p => p.x));
  const maxX = Math.max(...corners.map(p => p.x));
  const minY = Math.min(...corners.map(p => p.y));
  const maxY = Math.max(...corners.map(p => p.y));
  if (maxX < 0 || minX > wcs.width || maxY < 0 || minY > wcs.height) return undefined;
  return { file: entry.file, width: entry.width, height: entry.height, matrix };
}

export function projectConstellations(
  wcs: WcsSolution,
  detectedStars: DetectedStar[] = [],
  catalogAnchors: CatalogAlignmentAnchor[] = []
): ProjectedConstellation[] {
  const vertexGrid = starGrid(detectedStars, wcs.width, wcs.height, 6);
  const resolvedVertices = new Map<string, ResolvedVertex | null>();
  const resolve = (sky: [number, number]) => {
    const key = vertexKey(...sky);
    if (!resolvedVertices.has(key)) {
      resolvedVertices.set(
        key,
        resolveConstellationVertex(sky, wcs, vertexGrid, catalogAnchors)
      );
    }
    return resolvedVertices.get(key) ?? null;
  };
  return (catalog as Constellation[]).flatMap(con => {
    const paths: PixelPoint[][] = []; const visible: PixelPoint[] = []; let total = 0;
    const nodes: ProjectedNode[] = [];
    let measuredNodes = 0;
    const seenNodes = new Set<string>();
    // Every vertex is projected independently. A polyline can have several
    // named stars, so collecting only its first point leaves visible gaps.
    for (const line of con.lines) {
      for (const sky of line) {
        const key = vertexKey(...sky);
        if (seenNodes.has(key)) continue;
        seenNodes.add(key);
        const resolved = resolve(sky);
        if (resolved?.node && inside(resolved.node, wcs.width, wcs.height)) {
          nodes.push(resolved.node);
          if (resolved.node.measured) measuredNodes++;
        }
      }
    }
    for (const line of con.lines) {
      let path: PixelPoint[] = [];
      for (let i = 0; i < line.length - 1; i++) {
        const start = resolve(line[i]);
        const end = resolve(line[i + 1]);
        const startSky: [number, number] = start?.star
          ? [start.star.ra, start.star.dec]
          : line[i];
        const endSky: [number, number] = end?.star
          ? [end.star.ra, end.star.dec]
          : line[i + 1];
        const angular = Math.acos(Math.max(-1, Math.min(1,
          Math.sin(startSky[1] * rad) * Math.sin(endSky[1] * rad) +
          Math.cos(startSky[1] * rad) * Math.cos(endSky[1] * rad) * Math.cos((startSky[0] - endSky[0]) * rad)
        )));
        const samples = Math.max(16, Math.ceil(angular / rad / .4));
        const startProjected = projectSkyPoint(wcs, ...startSky, catalogAnchors);
        const endProjected = projectSkyPoint(wcs, ...endSky, catalogAnchors);
        // A confirmed endpoint is moved from the smooth catalogue projection
        // to the centre of its measured star. Apply that displacement through
        // the entire segment with zero slope at both ends. Otherwise only the
        // final sample moves and creates a visible kink at the junction (most
        // noticeable at Iota Cephei in the 0251.NEF wide-field frame).
        const startCorrection = startProjected && start?.node
          ? { x: start.node.x - startProjected.x, y: start.node.y - startProjected.y }
          : { x: 0, y: 0 };
        const endCorrection = endProjected && end?.node
          ? { x: end.node.x - endProjected.x, y: end.node.y - endProjected.y }
          : { x: 0, y: 0 };
        for (let j = 0; j <= samples; j++) {
          const sky = interpolate(startSky, endSky, j / samples);
          const projected = projectSkyPoint(wcs, ...sky, catalogAnchors); total++;
          const t = j / samples;
          const eased = t * t * (3 - 2 * t);
          const p = projected
            ? {
                x: projected.x + startCorrection.x * (1 - eased) + endCorrection.x * eased,
                y: projected.y + startCorrection.y * (1 - eased) + endCorrection.y * eased
              }
            : null;
          if (p && p.x > -wcs.width && p.x < 2 * wcs.width && p.y > -wcs.height && p.y < 2 * wcs.height) {
            path.push(p); if (inside(p, wcs.width, wcs.height)) visible.push(p);
          } else if (path.length) { paths.push(path); path = []; }
        }
      }
      if (path.length) paths.push(path);
    }
    // Keep figures that only graze the frame. Their off-screen samples are
    // clipped by the viewport, while requiring just one visible sample still
    // avoids filling the list with constellations from the opposite sky.
    if (!visible.length) return [];
    const anchor = projectSkyPoint(wcs, ...con.anchor, catalogAnchors);
    const label = anchor && inside(anchor, wcs.width, wcs.height) ? anchor : { x: visible.reduce((s, p) => s + p.x, 0) / visible.length, y: visible.reduce((s, p) => s + p.y, 0) / visible.length };
    return [{
      id: con.id, name: con.name, latin: con.latin, paths, nodes, label,
      visibleFraction: visible.length / total,
      measuredNodes, totalNodes: nodes.length,
      art: projectConstellationArt(con.id, wcs, catalogAnchors)
    }];
  });
}

interface CatalogPair {
  base: PixelPoint;
  current: PixelPoint;
  measured: PixelPoint;
  initialResidualPx: number;
  star: StarCatalogEntry;
}

const POLYNOMIAL_EXPONENTS: readonly [number, number][] = [
  [0, 0], [1, 0], [0, 1],
  [2, 0], [1, 1], [0, 2],
  [3, 0], [2, 1], [1, 2], [0, 3]
];

function termCountForDegree(degree: number): number {
  return degree === 3 ? 10 : degree === 2 ? 6 : 3;
}

function normalizedBasis(px: PixelPoint, wcs: WcsSolution, degree: number): number[] {
  const u = px.x / wcs.width * 2 - 1, v = px.y / wcs.height * 2 - 1;
  const terms = [1];
  if (degree >= 1) terms.push(u, v);
  if (degree >= 2) terms.push(u * u, u * v, v * v);
  if (degree >= 3) terms.push(u * u * u, u * u * v, u * v * v, v * v * v);
  return terms;
}

function solveLeastSquares(rows: number[][], dx: number[], dy: number[]): [number[], number[]] | null {
  const count = rows[0]?.length ?? 0;
  if (!count || rows.length < count) return null;
  const normal = Array.from({ length: count }, () => Array(count).fill(0));
  const targetX = Array(count).fill(0), targetY = Array(count).fill(0);
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    for (let a = 0; a < count; a++) {
      targetX[a] += row[a] * dx[index];
      targetY[a] += row[a] * dy[index];
      for (let b = a; b < count; b++) normal[a][b] += row[a] * row[b];
    }
  }
  for (let a = 1; a < count; a++) for (let b = 0; b < a; b++) normal[a][b] = normal[b][a];
  // A tiny ridge keeps higher-order edge terms stable when bright stars cluster in one part of the frame.
  const ridge = count > 6 ? .0003 : .0001;
  for (let a = 3; a < count; a++) normal[a][a] += rows.length * ridge;
  const augmented = normal.map((row, index) => [...row, targetX[index], targetY[index]]);
  for (let column = 0; column < count; column++) {
    let pivot = column;
    for (let row = column + 1; row < count; row++) {
      if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    }
    if (Math.abs(augmented[pivot][column]) < 1e-12) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    const divisor = augmented[column][column];
    for (let item = column; item < count + 2; item++) augmented[column][item] /= divisor;
    for (let row = 0; row < count; row++) {
      if (row === column) continue;
      const factor = augmented[row][column];
      if (!factor) continue;
      for (let item = column; item < count + 2; item++) augmented[row][item] -= factor * augmented[column][item];
    }
  }
  return [
    augmented.map(row => row[count]),
    augmented.map(row => row[count + 1])
  ];
}

function catalogPairs(
  wcs: WcsSolution,
  detectedStars: DetectedStar[],
  options: { radius?: number; maxMagnitude?: number; relaxed?: boolean } = {}
): CatalogPair[] {
  const radius = options.radius ?? Math.max(36, Math.min(64, Math.min(wcs.width, wcs.height) * .0125));
  const maxMagnitude = options.maxMagnitude ?? 6.5;
  const detectedGrid = starGrid(detectedStars, wcs.width, wcs.height, radius);
  if (!detectedGrid) return [];
  const candidates: { pair: CatalogPair; source: DetectedStar }[] = [];
  for (const star of alignmentCatalog) {
    if (star.mag > maxMagnitude) continue;
    const base = skyToBasePixel(wcs, star.ra, star.dec);
    if (!base || base.x < -radius || base.y < -radius || base.x > wcs.width + radius || base.y > wcs.height + radius) continue;
    const current = applyPixelCorrection(wcs.pixelCorrection, base.x, base.y, wcs.width, wcs.height);
    const cx = Math.floor(current.x / detectedGrid.cell), cy = Math.floor(current.y / detectedGrid.cell);
    const nearby: { star: DetectedStar; distance: number }[] = [];
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        for (const detected of detectedGrid.buckets.get(`${ix}:${iy}`) ?? []) {
          const distance = Math.hypot(detected.x - current.x, detected.y - current.y);
          if (distance <= radius) nearby.push({ star: detected, distance });
        }
      }
    }
    if (!nearby.length) continue;
    nearby.sort((a, b) => a.distance - b.distance);
    const nearest = nearby[0], second = nearby[1]?.distance ?? Infinity;
    // Avoid pairing through a crowded field unless one source is distinctly
    // closer to the catalogue prediction.
    if (!options.relaxed && second < nearest.distance * 1.35 + 2) continue;
    if (options.relaxed && second < nearest.distance * 1.12 + 1) continue;
    candidates.push({
      pair: {
        base,
        current,
        measured: { x: nearest.star.x, y: nearest.star.y },
        initialResidualPx: nearest.distance,
        star
      },
      source: nearest.star
    });
  }
  // HYG contains some duplicate/component entries with almost identical
  // positions. Let a named brighter identity win when its prediction is within
  // a few tenths of a pixel of a faint duplicate, then use residual distance
  // for the actual frame-wide assignment.
  const assignmentScore = (candidate: { pair: CatalogPair }) =>
    candidate.pair.initialResidualPx + Math.max(0, candidate.pair.star.mag) * .1;
  candidates.sort((a, b) => assignmentScore(a) - assignmentScore(b));
  const claimed = new Set<DetectedStar>();
  const pairs: CatalogPair[] = [];
  for (const candidate of candidates) {
    if (claimed.has(candidate.source)) continue;
    claimed.add(candidate.source);
    pairs.push(candidate.pair);
  }
  return pairs;
}

interface CatalogCorrectionFit {
  degree: number;
  coefficientX: number[];
  coefficientY: number[];
  keep: boolean[];
  residual: number[];
  inlierCount: number;
  residualBeforePx: number;
  residualAfterPx: number;
  crossValidationPx: number;
  modelTerms: number;
  accepted: boolean;
}

function quadrantCounts(
  points: { x: number; y: number }[],
  width: number,
  height: number
): [number, number, number, number] {
  const counts: [number, number, number, number] = [0, 0, 0, 0];
  const hx = width / 2, hy = height / 2;
  for (const p of points) {
    const idx = (p.y >= hy ? 2 : 0) + (p.x >= hx ? 1 : 0);
    counts[idx]++;
  }
  return counts;
}

function evaluateDegreeFit(
  pairs: CatalogPair[],
  wcs: WcsSolution,
  degree: number
): CatalogCorrectionFit | null {
  const minPairs = degree === 3 ? 60 : degree === 2 ? 32 : 18;
  const minInliersIter = degree === 3 ? 52 : degree === 2 ? 26 : 14;
  if (pairs.length < minPairs) return null;

  let keep = pairs.map(() => true);
  let fitted = fitCatalogCorrection(pairs, wcs, degree, keep);
  if (!fitted) return null;
  for (let iteration = 0; iteration < 10; iteration++) {
    const active = fitted.residual.filter((_, index) => keep[index]).sort((a, b) => a - b);
    const median = active[Math.floor(active.length / 2)] ?? 0;
    const deviations = active.map(value => Math.abs(value - median)).sort((a, b) => a - b);
    const mad = (deviations[Math.floor(deviations.length / 2)] ?? 0) * 1.4826;
    const threshold = Math.max(1.8, median + 2.8 * Math.max(.28, mad));
    const next = fitted.residual.map(value => value <= threshold);
    if (next.filter(Boolean).length < minInliersIter) break;
    if (next.every((value, index) => value === keep[index])) break;
    keep = next;
    fitted = fitCatalogCorrection(pairs, wcs, degree, keep) ?? fitted;
  }

  const inlierCount = keep.filter(Boolean).length;
  if (!inlierCount) return null;
  const residualBeforePx = Math.sqrt(
    pairs.reduce((sum, pair, index) =>
      keep[index] ? sum + pair.initialResidualPx ** 2 : sum, 0
    ) / inlierCount
  );
  const residualAfterPx = Math.sqrt(
    pairs.reduce((sum, _, index) =>
      keep[index] ? sum + fitted!.residual[index] ** 2 : sum, 0
    ) / inlierCount
  );
  const splitValidation = [0, 1].map(parity => {
    const training = keep.map((value, index) => value && index % 2 !== parity);
    const validation = keep.map((value, index) => value && index % 2 === parity);
    const model = fitCatalogCorrection(pairs, wcs, degree, training);
    if (!model) return Infinity;
    const values = model.residual.filter((_, index) => validation[index]);
    return values.length
      ? Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length)
      : Infinity;
  });
  const crossValidationPx = Math.max(...splitValidation);
  const accepted = inlierCount >= minPairs &&
    residualAfterPx <= residualBeforePx * .72 &&
    crossValidationPx <= residualBeforePx * .9 &&
    residualAfterPx <= 6 &&
    Number.isFinite(crossValidationPx);
  return {
    degree,
    coefficientX: fitted.coefficientX,
    coefficientY: fitted.coefficientY,
    keep,
    residual: fitted.residual,
    inlierCount,
    residualBeforePx,
    residualAfterPx,
    crossValidationPx,
    modelTerms: termCountForDegree(degree),
    accepted
  };
}

function robustCatalogCorrection(
  pairs: CatalogPair[],
  wcs: WcsSolution
): CatalogCorrectionFit | null {
  if (pairs.length < 18) return null;
  const xValues = pairs.map(pair => pair.base.x / wcs.width);
  const yValues = pairs.map(pair => pair.base.y / wcs.height);
  const spanX = Math.max(...xValues) - Math.min(...xValues);
  const spanY = Math.max(...yValues) - Math.min(...yValues);
  if (spanX < .42 || spanY < .42) return null;

  const baseDegree = pairs.length >= 32 ? 2 : 1;
  const baseFit = evaluateDegreeFit(pairs, wcs, baseDegree);

  // Upgrade to degree-3 (cubic/radial) whenever stars cover all 4 quadrants with sufficient span
  // and 2-fold cross-validation passes (or beats the degree-2 fit by >= 12%). Symmetric radial
  // barrel/pincushion distortion (k1 * r^2 * x) is purely cubic and cannot be represented by degree-2.
  const quads = quadrantCounts(pairs.map(p => p.base), wcs.width, wcs.height);
  if (
    pairs.length >= 64 &&
    spanX >= .65 &&
    spanY >= .65 &&
    Math.min(...quads) >= 8
  ) {
    const cubicFit = evaluateDegreeFit(pairs, wcs, 3);
    if (cubicFit?.accepted) {
      const inlierQuads = quadrantCounts(
        pairs.filter((_, i) => cubicFit.keep[i]).map(p => p.base),
        wcs.width,
        wcs.height
      );
      if (
        Math.min(...inlierQuads) >= 8 &&
        cubicFit.residualAfterPx <= 4 &&
        (!baseFit?.accepted || cubicFit.crossValidationPx < baseFit.crossValidationPx * .88)
      ) {
        return cubicFit;
      }
    }
  }
  return baseFit;
}

function mergeCatalogCorrection(
  wcs: WcsSolution,
  fit: CatalogCorrectionFit,
  pairs: CatalogPair[]
): WcsSolution {
  const combined = new Map<string, { i: number; j: number; dx: number; dy: number }>();
  for (const coefficient of wcs.pixelCorrection?.coefficients ?? []) {
    combined.set(`${coefficient.i}:${coefficient.j}`, { ...coefficient });
  }
  const exponents = POLYNOMIAL_EXPONENTS.slice(0, termCountForDegree(fit.degree));
  exponents.forEach(([i, j], index) => {
    const key = `${i}:${j}`;
    const current = combined.get(key) ?? { i, j, dx: 0, dy: 0 };
    current.dx += fit.coefficientX[index];
    current.dy += fit.coefficientY[index];
    combined.set(key, current);
  });
  const coefficients = [...combined.values()].sort((a, b) =>
    a.i + a.j - b.i - b.j || a.i - b.i || a.j - b.j
  );
  let maxEvaluatedShift = 0;
  for (let index = 0; index < pairs.length; index++) {
    if (!fit.keep[index]) continue;
    const base = pairs[index].base;
    const u = base.x / wcs.width * 2 - 1, v = base.y / wcs.height * 2 - 1;
    let dx = 0, dy = 0;
    for (const c of coefficients) {
      const t = u ** c.i * v ** c.j;
      dx += c.dx * t; dy += c.dy * t;
    }
    maxEvaluatedShift = Math.max(maxEvaluatedShift, Math.hypot(dx * wcs.width, dy * wcs.height));
  }
  const inlierResidual = Math.max(
    fit.residualAfterPx,
    ...pairs.flatMap((pair, index) => fit.keep[index] ? [pair.initialResidualPx] : [])
  );
  const maxCorrectionPx = Math.max(
    wcs.pixelCorrection?.maxCorrectionPx ?? 0,
    (wcs.pixelCorrection?.maxCorrectionPx ?? 0) + fit.residualBeforePx * .8,
    maxEvaluatedShift * 1.35,
    inlierResidual * 3,
    12
  );
  return {
    ...wcs,
    pixelCorrection: {
      coefficients,
      maxCorrectionPx
    }
  };
}

function fitCatalogCorrection(pairs: CatalogPair[], wcs: WcsSolution, degree: number, keep: boolean[]) {
  const selected = pairs.filter((_, index) => keep[index]);
  const rows = selected.map(pair => normalizedBasis(pair.base, wcs, degree));
  const dx = selected.map(pair => (pair.measured.x - pair.current.x) / wcs.width);
  const dy = selected.map(pair => (pair.measured.y - pair.current.y) / wcs.height);
  const solved = solveLeastSquares(rows, dx, dy);
  if (!solved) return null;
  const residual = pairs.map(pair => {
    const terms = normalizedBasis(pair.base, wcs, degree);
    const x = terms.reduce((sum, term, index) => sum + term * solved[0][index], 0) * wcs.width;
    const y = terms.reduce((sum, term, index) => sum + term * solved[1][index], 0) * wcs.height;
    return Math.hypot(pair.measured.x - pair.current.x - x, pair.measured.y - pair.current.y - y);
  });
  return { coefficientX: solved[0], coefficientY: solved[1], residual };
}

function pixelToTanSky(wcs: WcsSolution, x: number, y: number): [number, number] | null {
  const u = x - (wcs.crpix[0] - 1), v = y - (wcs.crpix[1] - 1);
  const xi = (wcs.cd[0][0] * u + wcs.cd[0][1] * v) * rad;
  const eta = (wcs.cd[1][0] * u + wcs.cd[1][1] * v) * rad;
  const a0 = wcs.crval[0] * rad, d0 = wcs.crval[1] * rad;
  const denom = Math.cos(d0) - eta * Math.sin(d0);
  const ra = normalizedRa((a0 + Math.atan2(xi, denom)) / rad);
  const dec = Math.atan2(Math.sin(d0) + eta * Math.cos(d0), Math.hypot(xi, denom)) / rad;
  return Number.isFinite(ra) && Number.isFinite(dec) ? [ra, dec] : null;
}

function radecToUnitVec(raDeg: number, decDeg: number): [number, number, number] {
  const a = raDeg * rad, d = decDeg * rad;
  return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
}

function cameraFrame(ra0Deg: number, dec0Deg: number, rollDeg: number) {
  const a = ra0Deg * rad, d = dec0Deg * rad, r = rollDeg * rad;
  const z: [number, number, number] = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  const east: [number, number, number] = [-Math.sin(a), Math.cos(a), 0];
  const north: [number, number, number] = [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)];
  const cr = Math.cos(r), sr = Math.sin(r);
  const x: [number, number, number] = [
    cr * east[0] + sr * north[0],
    cr * east[1] + sr * north[1],
    cr * east[2] + sr * north[2]
  ];
  const y: [number, number, number] = [
    -sr * east[0] + cr * north[0],
    -sr * east[1] + cr * north[1],
    -sr * east[2] + cr * north[2]
  ];
  return { x, y, z };
}

function solveSmallLinear(mat: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const aug = mat.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[piv][col])) piv = r;
    }
    if (Math.abs(aug[piv][col]) < 1e-13) return null;
    [aug[col], aug[piv]] = [aug[piv], aug[col]];
    const div = aug[col][col];
    for (let j = col; j <= n; j++) aug[col][j] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = aug[r][col];
      for (let j = col; j <= n; j++) aug[r][j] -= f * aug[col][j];
    }
  }
  return aug.map(row => row[n]);
}

function buildCenteredTanWcs(
  ra0: number,
  dec0: number,
  rollDeg: number,
  focalPx: number,
  flipY: number,
  width: number,
  height: number
): WcsSolution {
  const r = rollDeg * rad;
  const degPerPx = 1 / (focalPx * rad);
  const cr = Math.cos(r), sr = Math.sin(r);
  return {
    crval: [normalizedRa(ra0), dec0],
    crpix: [width / 2 + 1, height / 2 + 1],
    cd: [
      [cr * degPerPx, -flipY * sr * degPerPx],
      [sr * degPerPx, flipY * cr * degPerPx]
    ],
    width,
    height
  };
}

/**
 * Re-centers a standard TAN WCS onto the image optical axis `(width/2, height/2)`
 * using bright isolated catalogue stars across the full frame. Rescues cached or
 * skewed solves whose tangent point was anchored off-axis by the plate solver.
 */
function recenterTanWcsFromStars(wcs: WcsSolution, detectedStars: DetectedStar[]): WcsSolution | null {
  if (wcs.a || wcs.b || detectedStars.length < 18) return null;
  const w = wcs.width, h = wcs.height;
  const cx = w / 2, cy = h / 2;
  const centerSky = pixelToTanSky(wcs, cx, cy);
  if (!centerSky) return null;
  const scaleDeg = Math.hypot(wcs.cd[0][0], wcs.cd[1][0]);
  if (!(scaleDeg > 1e-9) || !Number.isFinite(scaleDeg)) return null;
  const fInit = 1 / (scaleDeg * rad);
  const rollInit = Math.atan2(wcs.cd[1][0], wcs.cd[0][0]) / rad;
  const det = wcs.cd[0][0] * wcs.cd[1][1] - wcs.cd[0][1] * wcs.cd[1][0];
  const flipY = det > 0 ? 1 : -1;

  const brightCatalog = (stars as StarCatalogEntry[])
    .filter(s => s.mag <= 5.8)
    .sort((a, b) => a.mag - b.mag)
    .map(s => ({ star: s, vec: radecToUnitVec(s.ra, s.dec) }));
  const brightDetected = [...detectedStars]
    .filter(s => Number.isFinite(s.x) && Number.isFinite(s.y))
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, Math.min(550, Math.max(200, Math.floor(detectedStars.length * .25))));

  let candidateWcs: WcsSolution = { ...wcs, pixelCorrection: undefined };
  let params: [number, number, number, number] = [centerSky[0], centerSky[1], rollInit, fInit];

  const minDim = Math.min(w, h);
  const schedule = [
    { radius: Math.max(55, Math.min(140, minDim * .034)), maxMag: 5.2 },
    { radius: Math.max(18, Math.min(48, minDim * .011)), maxMag: 5.8 }
  ];

  const projectPinhole = (p: [number, number, number, number], vec: [number, number, number]) => {
    const { x, y, z } = cameraFrame(p[0], p[1], p[2]);
    const pz = vec[0] * z[0] + vec[1] * z[1] + vec[2] * z[2];
    if (pz <= .1) return null;
    const px = vec[0] * x[0] + vec[1] * x[1] + vec[2] * x[2];
    const py = (vec[0] * y[0] + vec[1] * y[1] + vec[2] * y[2]) * flipY;
    return [cx + p[3] * px / pz, cy + p[3] * py / pz] as const;
  };

  for (const pass of schedule) {
    const grid = starGrid(brightDetected, w, h, pass.radius);
    if (!grid) return null;
    const matches: { vec: [number, number, number]; x: number; y: number }[] = [];
    const claimed = new Set<DetectedStar>();
    const cellRadius = 1;
    for (const entry of brightCatalog) {
      if (entry.star.mag > pass.maxMag) continue;
      const pred = skyToBasePixel(candidateWcs, entry.star.ra, entry.star.dec);
      if (!pred || pred.x < 10 || pred.x > w - 10 || pred.y < 10 || pred.y > h - 10) continue;
      const gx = Math.floor(pred.x / grid.cell), gy = Math.floor(pred.y / grid.cell);
      let best: DetectedStar | null = null, bestD = pass.radius, secondD = Infinity;
      for (let ix = gx - cellRadius; ix <= gx + cellRadius; ix++) {
        for (let iy = gy - cellRadius; iy <= gy + cellRadius; iy++) {
          for (const d of grid.buckets.get(`${ix}:${iy}`) ?? []) {
            const dist = Math.hypot(d.x - pred.x, d.y - pred.y);
            if (dist < bestD) { secondD = bestD; bestD = dist; best = d; }
            else if (dist < secondD) secondD = dist;
          }
        }
      }
      if (!best || claimed.has(best)) continue;
      if (bestD > 6 && secondD < bestD * 1.32 + 2) continue;
      claimed.add(best);
      matches.push({ vec: entry.vec, x: best.x, y: best.y });
    }
    if (matches.length < 14) return null;

    const cost = (p: [number, number, number, number]) => {
      let s = 0;
      for (const m of matches) {
        const pr = projectPinhole(p, m.vec);
        if (!pr) return 1e12;
        s += Math.min(Math.hypot(pr[0] - m.x, pr[1] - m.y), 20) ** 2;
      }
      return Math.sqrt(s / matches.length);
    };
    let lambda = 1e-3;
    const eps = [1e-5, 1e-5, 1e-5, Math.max(1e-2, fInit * 1e-5)];
    for (let iter = 0; iter < 30; iter++) {
      const r0: [number, number][] = [];
      let valid = true;
      for (const m of matches) {
        const pr = projectPinhole(params, m.vec);
        if (!pr) { valid = false; break; }
        r0.push([pr[0] - m.x, pr[1] - m.y]);
      }
      if (!valid) break;
      const jCols: [number, number][][] = [];
      for (let idx = 0; idx < 4; idx++) {
        const p2: [number, number, number, number] = [...params];
        p2[idx] += eps[idx];
        const col: [number, number][] = [];
        for (let k = 0; k < matches.length; k++) {
          const pr = projectPinhole(p2, matches[k].vec);
          if (!pr) { valid = false; break; }
          col.push([(pr[0] - matches[k].x - r0[k][0]) / eps[idx], (pr[1] - matches[k].y - r0[k][1]) / eps[idx]]);
        }
        if (!valid) break;
        jCols.push(col);
      }
      if (!valid) break;
      const jtj = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
      const jtr = [0, 0, 0, 0];
      for (let k = 0; k < matches.length; k++) {
        const d = Math.hypot(r0[k][0], r0[k][1]);
        const wt = d < 4 ? 1 : (d < 20 ? 4 / d : .05);
        for (let i = 0; i < 4; i++) {
          jtr[i] += wt * (jCols[i][k][0] * r0[k][0] + jCols[i][k][1] * r0[k][1]);
          for (let j = i; j < 4; j++) {
            jtj[i][j] += wt * (jCols[i][k][0] * jCols[j][k][0] + jCols[i][k][1] * jCols[j][k][1]);
          }
        }
      }
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < i; j++) jtj[i][j] = jtj[j][i];
        jtj[i][i] = jtj[i][i] * (1 + lambda) + 1e-12;
      }
      const step = solveSmallLinear(jtj, jtr.map(v => -v));
      if (!step) break;
      const next: [number, number, number, number] = [
        params[0] + step[0],
        Math.max(-89.999, Math.min(89.999, params[1] + step[1])),
        params[2] + step[2],
        Math.max(10, params[3] + step[3])
      ];
      if (cost(next) < cost(params)) {
        params = next;
        lambda = Math.max(1e-7, lambda * .5);
        if (step.every(v => Math.abs(v) < 1e-7)) break;
      } else {
        lambda *= 4;
        if (lambda > 1e6) break;
      }
    }
    candidateWcs = buildCenteredTanWcs(params[0], params[1], params[2], params[3], flipY, w, h);
  }
  return candidateWcs;
}

function runCatalogRefinement(wcs: WcsSolution, detectedStars: DetectedStar[]): {
  wcs: WcsSolution;
  quality: CatalogAlignmentQuality;
  anchors: CatalogAlignmentAnchor[];
} {
  const retained = (matchedStars = 0, before = 0): {
    wcs: WcsSolution;
    quality: CatalogAlignmentQuality;
    anchors: CatalogAlignmentAnchor[];
  } => ({
    wcs,
    quality: {
      status: 'retained', matchedStars, residualBeforePx: before,
      residualAfterPx: before, crossValidationPx: 0, modelTerms: 0
    },
    anchors: []
  });
  const initialPairs = catalogPairs(wcs, detectedStars);
  const initialBefore = initialPairs.length
    ? Math.sqrt(initialPairs.reduce((sum, pair) => sum + pair.initialResidualPx ** 2, 0) / initialPairs.length)
    : 0;
  if (initialPairs.length < 18) return retained(initialPairs.length, initialBefore);

  const initialFit = robustCatalogCorrection(initialPairs, wcs);
  if (!initialFit) return retained(initialPairs.length, initialBefore);
  if (!initialFit.accepted) {
    return {
      wcs,
      quality: {
        status: 'retained',
        matchedStars: initialFit.inlierCount,
        residualBeforePx: initialFit.residualBeforePx,
        residualAfterPx: initialFit.residualAfterPx,
        crossValidationPx: initialFit.crossValidationPx,
        modelTerms: initialFit.modelTerms
      },
      anchors: []
    };
  }

  let alignedWcs = mergeCatalogCorrection(wcs, initialFit, initialPairs);
  let finalPairs = initialPairs;
  let finalFit = initialFit;
  let finalWcs = alignedWcs;

  // A second pass starts from the corrected WCS. The initial pass is deliberately
  // broad enough to catch the plate-solver residual; once that global offset is
  // removed, re-matching inside a much tighter radius recovers faint catalogue
  // stars that were previously hidden by neighbouring candidates.
  for (let pass = 0; pass < 2; pass++) {
    const radius = Math.max(4.2, Math.min(10.5, Math.min(wcs.width, wcs.height) * .00265));
    const rematched = catalogPairs(alignedWcs, detectedStars, {
      radius,
      maxMagnitude: 7.5,
      relaxed: true
    });
    if (rematched.length < 28) break;
    const candidateFit = robustCatalogCorrection(rematched, alignedWcs);
    if (!candidateFit?.accepted) break;
    if (
      candidateFit.inlierCount < finalFit.inlierCount ||
      candidateFit.residualAfterPx > Math.max(.82, finalFit.residualAfterPx * 1.06) ||
      candidateFit.crossValidationPx > Math.max(.82, finalFit.crossValidationPx * 1.08)
    ) break;
    alignedWcs = mergeCatalogCorrection(alignedWcs, candidateFit, rematched);
    finalPairs = rematched;
    finalFit = candidateFit;
    finalWcs = alignedWcs;
  }

  const anchors: CatalogAlignmentAnchor[] = finalPairs.flatMap((pair, index) => {
    if (!finalFit.keep[index]) return [];
    const terms = normalizedBasis(pair.base, finalWcs, finalFit.degree);
    const dx = terms.reduce((sum, term, item) => sum + term * finalFit.coefficientX[item], 0) * finalWcs.width;
    const dy = terms.reduce((sum, term, item) => sum + term * finalFit.coefficientY[item], 0) * finalWcs.height;
    const chineseName = (chineseStarNames as Record<string, string>)[pair.star.name] ?? '';
    const designation = pair.star.bayer ? `${bayerLabel(pair.star.bayer)} ${pair.star.con}` : '';
    return [{
      ra: pair.star.ra,
      dec: pair.star.dec,
      label: chineseName || designation || pair.star.name || '星表基准',
      mag: pair.star.mag,
      predictedX: pair.current.x + dx,
      predictedY: pair.current.y + dy,
      x: pair.measured.x,
      y: pair.measured.y,
      residualPx: finalFit.residual[index]
    }];
  });
  return {
    wcs: finalWcs,
    quality: {
      status: 'aligned',
      matchedStars: finalFit.inlierCount,
      residualBeforePx: initialFit.residualBeforePx,
      residualAfterPx: finalFit.residualAfterPx,
      crossValidationPx: finalFit.crossValidationPx,
      modelTerms: finalFit.modelTerms
    },
    anchors
  };
}

/**
 * Matches the whole bright-star catalogue to the detected image sources after
 * the plate solve. When a solve left its TAN tangent point far off-axis (causing
 * corner keystone error and one-sided matches), automatically rescues the TAN
 * center before running full-frame polynomial alignment.
 */
export function refineCatalogAlignment(wcs: WcsSolution, detectedStars: DetectedStar[]): {
  wcs: WcsSolution;
  quality: CatalogAlignmentQuality;
  anchors: CatalogAlignmentAnchor[];
} {
  const base = runCatalogRefinement(wcs, detectedStars);
  const baseQuads = quadrantCounts(base.anchors, wcs.width, wcs.height);
  const minQuadAnchors = Math.min(...baseQuads);
  const needsRescue = !wcs.a && !wcs.b && (
    base.quality.status !== 'aligned' ||
    minQuadAnchors < 6 ||
    base.quality.crossValidationPx > 2.2
  );
  if (!needsRescue) return base;

  const centeredWcs = recenterTanWcsFromStars(wcs, detectedStars);
  if (!centeredWcs) return base;
  const rescued = runCatalogRefinement(centeredWcs, detectedStars);
  if (rescued.quality.status !== 'aligned') return base;

  const baseCovered = baseQuads.filter(c => c > 0).length;
  const rescuedQuads = quadrantCounts(rescued.anchors, wcs.width, wcs.height);
  const rescuedCovered = rescuedQuads.filter(c => c > 0).length;
  const clearlyBetter =
    base.quality.status !== 'aligned' ||
    rescuedCovered > baseCovered ||
    rescued.quality.crossValidationPx < base.quality.crossValidationPx * .85 ||
    (rescued.quality.matchedStars > base.quality.matchedStars * 1.25 &&
      rescued.quality.crossValidationPx <= base.quality.crossValidationPx * 1.05);
  return clearlyBetter ? rescued : base;
}

/**
 * Chooses four high-confidence, widely separated stars for the visible
 * quadrilateral verification step. They are presentation anchors: the actual
 * correction still uses every accepted catalogue correspondence.
 */
export function selectVerificationAnchors(
  anchors: CatalogAlignmentAnchor[],
  width: number,
  height: number
): SolveAnchor[] {
  if (anchors.length < 4) return [];
  const valid = anchors.filter(anchor =>
    Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
  );
  const labelled = valid.filter(anchor => anchor.label && anchor.label !== '星表基准');
  const candidates = (labelled.length >= 4 ? labelled : valid)
    .sort((a, b) =>
      a.residualPx + Math.max(0, a.mag - 3) * .45 -
      b.residualPx - Math.max(0, b.mag - 3) * .45
    )
    .slice(0, 36);
  if (candidates.length < 4) return [];
  const normalized = (anchor: CatalogAlignmentAnchor) => ({
    x: anchor.x / Math.max(1, width),
    y: anchor.y / Math.max(1, height)
  });
  let chosen: CatalogAlignmentAnchor[] = [];
  let bestScore = -Infinity;
  for (let a = 0; a < candidates.length - 3; a++) {
    for (let b = a + 1; b < candidates.length - 2; b++) {
      for (let c = b + 1; c < candidates.length - 1; c++) {
        for (let d = c + 1; d < candidates.length; d++) {
          const group = [candidates[a], candidates[b], candidates[c], candidates[d]];
          const points = group.map(normalized);
          const centerX = points.reduce((sum, point) => sum + point.x, 0) / 4;
          const centerY = points.reduce((sum, point) => sum + point.y, 0) / 4;
          const ordered = [...points].sort((p, q) =>
            Math.atan2(p.y - centerY, p.x - centerX) -
            Math.atan2(q.y - centerY, q.x - centerX)
          );
          const area = Math.abs(ordered.reduce((sum, point, index) => {
            const next = ordered[(index + 1) % ordered.length];
            return sum + point.x * next.y - next.x * point.y;
          }, 0)) / 2;
          const spanX = Math.max(...points.map(point => point.x)) - Math.min(...points.map(point => point.x));
          const spanY = Math.max(...points.map(point => point.y)) - Math.min(...points.map(point => point.y));
          const minEdge = Math.min(...ordered.map((point, index) => {
            const next = ordered[(index + 1) % ordered.length];
            return Math.hypot(point.x - next.x, point.y - next.y);
          }));
          const qualityPenalty = group.reduce((sum, anchor) =>
            sum + anchor.residualPx * .0008 + Math.max(0, anchor.mag - 3) * .002, 0
          );
          const score = area + spanX * spanY * .2 + minEdge * .08 - qualityPenalty;
          if (score > bestScore) {
            bestScore = score;
            chosen = group;
          }
        }
      }
    }
  }
  if (!chosen.length) return [];
  const cx = chosen.reduce((sum, item) => sum + item.x, 0) / chosen.length;
  const cy = chosen.reduce((sum, item) => sum + item.y, 0) / chosen.length;
  chosen.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  return chosen.map((anchor, index) => ({
    x: anchor.predictedX,
    y: anchor.predictedY,
    targetX: anchor.x,
    targetY: anchor.y,
    inlier: true,
    guideIndex: index + 1,
    label: anchor.label
  }));
}

/**
 * Before the plate solve has names for anything, show the same kind of
 * geometric seed used by Astrometry.net: four bright, isolated sources that
 * span the photograph. They are then replaced by catalogue-identified anchors
 * as soon as the relative pattern has been verified.
 */
export function selectDetectedGuideQuad(
  detectedStars: DetectedStar[],
  width: number,
  height: number,
  skyFraction = 1
): SolveAnchor[] {
  const margin = Math.max(4, Math.min(width, height) * .004);
  const candidates = detectedStars
    .filter(star =>
      star.x >= margin && star.y >= margin &&
      star.x <= width - margin && star.y <= height * skyFraction - margin
    )
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, 42);
  if (candidates.length < 4) return [];

  const normalized = (star: DetectedStar) => ({
    star,
    x: star.x / Math.max(1, width),
    y: star.y / Math.max(1, height)
  });
  const points = candidates.map(normalized);
  let chosen: typeof points = [];
  let bestScore = -Infinity;
  for (let a = 0; a < points.length - 3; a++) {
    for (let b = a + 1; b < points.length - 2; b++) {
      for (let c = b + 1; c < points.length - 1; c++) {
        for (let d = c + 1; d < points.length; d++) {
          const group = [points[a], points[b], points[c], points[d]];
          const centerX = group.reduce((sum, point) => sum + point.x, 0) / 4;
          const centerY = group.reduce((sum, point) => sum + point.y, 0) / 4;
          const ordered = [...group].sort((p, q) =>
            Math.atan2(p.y - centerY, p.x - centerX) -
            Math.atan2(q.y - centerY, q.x - centerX)
          );
          const area = Math.abs(ordered.reduce((sum, point, index) => {
            const next = ordered[(index + 1) % ordered.length];
            return sum + point.x * next.y - next.x * point.y;
          }, 0)) / 2;
          const minEdge = Math.min(...ordered.map((point, index) => {
            const next = ordered[(index + 1) % ordered.length];
            return Math.hypot(point.x - next.x, point.y - next.y);
          }));
          const brightness = group.reduce((sum, point) => sum + point.star.intensity, 0) / 4;
          if (area < .035 || minEdge < .085) continue;
          const score = area + minEdge * .2 + brightness * .018;
          if (score > bestScore) {
            bestScore = score;
            chosen = ordered;
          }
        }
      }
    }
  }
  return chosen.map((point, index) => ({
    x: point.star.x,
    y: point.star.y,
    targetX: point.star.x,
    targetY: point.star.y,
    inlier: true,
    guideIndex: index + 1,
    label: `候选星 ${index + 1}`
  }));
}

const greek: Record<string, string> = {
  Alp: 'α', Bet: 'β', Gam: 'γ', Del: 'δ', Eps: 'ε', Zet: 'ζ', Eta: 'η', The: 'θ',
  Iot: 'ι', Kap: 'κ', Lam: 'λ', Mu: 'μ', Nu: 'ν', Xi: 'ξ', Omi: 'ο', Pi: 'π',
  Rho: 'ρ', Sig: 'σ', Tau: 'τ', Ups: 'υ', Phi: 'φ', Chi: 'χ', Psi: 'ψ', Ome: 'ω'
};
const superscript: Record<string, string> = { '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
function bayerLabel(bayer: string): string {
  const [base, suffix] = bayer.split('-');
  return `${greek[base] ?? base}${suffix ? [...suffix].map(n => superscript[n] ?? n).join('') : ''}`;
}

export function projectStars(
  wcs: WcsSolution,
  maxMagnitude = 6.0,
  catalogAnchors: CatalogAlignmentAnchor[] = [],
  detectedStars: DetectedStar[] = []
): ProjectedStar[] {
  const detectedGrid = starGrid(detectedStars, wcs.width, wcs.height, 6);
  return (stars as StarCatalogEntry[]).flatMap(star => {
    if (star.mag > maxMagnitude) return [];
    const aligned = matchingAlignedAnchor(catalogAnchors, star.ra, star.dec);
    const projected = aligned ? { x: aligned.x, y: aligned.y } : projectSkyPoint(wcs, star.ra, star.dec, catalogAnchors);
    if (!projected) return [];
    const measured = aligned
      ? null
      : matchDetectedVertex(detectedGrid, projected, wcs.width, wcs.height, true, star.mag);
    const p = measured?.measured ? measured.point : projected;
    if (!p || !inside(p, wcs.width, wcs.height)) return [];
    const designation = star.bayer ? `${bayerLabel(star.bayer)} ${star.con}` : '';
    const chineseName = (chineseStarNames as Record<string, string>)[star.name] ?? '';
    const label = chineseName || designation || star.name;
    return [{ ...star, ...p, label, bayerLabel: designation, chineseName }];
  });
}
