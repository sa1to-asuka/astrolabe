import { Body, Equator, Observer } from 'astronomy-engine';
import { projectSkyPoint } from './sky';
import type {
  CameraMetadata,
  CatalogAlignmentAnchor,
  PixelPoint,
  ProjectedPlanet,
  WcsSolution
} from './types';

const bodies = [
  { id: 'mercury', name: '水星', englishName: 'Mercury', symbol: '☿', body: Body.Mercury },
  { id: 'venus', name: '金星', englishName: 'Venus', symbol: '♀', body: Body.Venus },
  { id: 'mars', name: '火星', englishName: 'Mars', symbol: '♂', body: Body.Mars },
  { id: 'jupiter', name: '木星', englishName: 'Jupiter', symbol: '♃', body: Body.Jupiter },
  { id: 'saturn', name: '土星', englishName: 'Saturn', symbol: '♄', body: Body.Saturn },
  { id: 'uranus', name: '天王星', englishName: 'Uranus', symbol: '♅', body: Body.Uranus },
  { id: 'neptune', name: '海王星', englishName: 'Neptune', symbol: '♆', body: Body.Neptune },
  { id: 'moon', name: '月球', englishName: 'Moon', symbol: '☾', body: Body.Moon }
] as const;

const geocenter = new Observer(0, 0, 0);

function inside(point: PixelPoint, wcs: WcsSolution): boolean {
  return point.x >= 0 && point.y >= 0 && point.x <= wcs.width && point.y <= wcs.height;
}

export interface CaptureInstant {
  date: Date;
  timezoneKnown: boolean;
}

export function captureInstant(camera?: CameraMetadata): CaptureInstant | null {
  if (!camera?.capturedAt) return null;
  const timezoneKnown = !!camera.capturedTimezone;
  const date = new Date(`${camera.capturedAt}${camera.capturedTimezone ?? 'Z'}`);
  return Number.isFinite(date.getTime()) ? { date, timezoneKnown } : null;
}

/**
 * Compute geocentric J2000 equatorial coordinates from the EXIF capture time.
 * Parallax from the observer's location is negligible at the wide-field and
 * deep-sky focal lengths supported by this version.
 */
export function projectPlanets(
  wcs: WcsSolution,
  camera?: CameraMetadata,
  catalogAnchors: CatalogAlignmentAnchor[] = []
): ProjectedPlanet[] {
  const capture = captureInstant(camera);
  if (!capture) return [];
  return bodies.flatMap(item => {
    const equatorial = Equator(item.body, capture.date, geocenter, false, true);
    const ra = ((equatorial.ra * 15) % 360 + 360) % 360;
    const point = projectSkyPoint(wcs, ra, equatorial.dec, catalogAnchors);
    if (!point || !inside(point, wcs)) return [];
    return [{
      id: item.id,
      name: item.name,
      englishName: item.englishName,
      symbol: item.symbol,
      ra,
      dec: equatorial.dec,
      ...point,
      label: `${item.name} · ${item.symbol}`
    }];
  });
}
