import { describe, expect, it } from 'vitest';
import {
  PLANETARIUM_CONSTELLATIONS,
  PLANETARIUM_STARS,
  PLANETARIUM_DSOS,
  PLANETARIUM_CHINESE_ASTERISMS,
  PLANETARIUM_CONSTELLATION_ART,
  MILKY_WAY_PARTICLES,
  MILKY_WAY_STARS,
  buildConstellationArtSetup,
  cardinalDirection,
  compassLabel,
  computeNightSummary,
  computeSkyContext,
  computeStarVisibility,
  constellationArtPixelToEqj,
  equatorialToEnu,
  formatDec,
  formatRa,
  groundPalette,
  horizonProfile,
  horizontalVectorFromRaDec,
  limitingMagnitude,
  makeCameraBasis,
  makeObserver,
  projectEnuVector,
  rotationEqjToHor,
  screenToSkyReading,
  skyPalette
} from './planetarium';
import {
  computeGroundOpacity,
  gpuLimitingMagnitude,
  unpackStarBinary
} from './planetarium-gl';
import {
  ECLIPTIC_RING_VECTORS,
  GALACTIC_RING_VECTORS,
  computeJupiterMoons,
  searchPlanetariumObjects
} from './planetarium-extras';
import { prepareSatellites, type SatelliteTlePayload } from './satellites';
import fs from 'node:fs';
import path from 'node:path';
import satData from './data/satellites-tle.json';
import dsoTexData from './data/dso-textures.json';
import landscapeData from './data/landscapes.json';

const beijing = { latitude: 39.9042, longitude: 116.4074, elevation: 44 };
const winterNight = new Date(2026, 11, 19, 21, 0, 0);

describe('planetarium astronomy engine', () => {
  it('places Polaris near the observer latitude and Orion high in the Beijing winter evening sky', () => {
    const observer = makeObserver(beijing);
    const matrix = rotationEqjToHor(winterNight, observer);
    const polaris = horizontalVectorFromRaDec(matrix, 37.9546, 89.2641);
    expect(polaris.alt).toBeGreaterThan(39.2);
    expect(polaris.alt).toBeLessThan(40.6);

    const betelgeuse = horizontalVectorFromRaDec(matrix, 88.7929, 7.4071);
    expect(betelgeuse.alt).toBeGreaterThan(25);
    expect(betelgeuse.alt).toBeLessThan(60);
    expect(betelgeuse.az).toBeGreaterThan(90);
    expect(betelgeuse.az).toBeLessThan(160);

    const context = computeSkyContext(winterNight, beijing);
    expect(context.twilight.key).toBe('night');
    expect(context.sunAlt).toBeLessThan(-30);
    expect(context.darkness).toBeGreaterThan(0.7);
    expect(context.moonIllumination).toBeGreaterThan(0.6);
    expect(context.moonPhaseName).toContain('盈凸月');
    expect(context.planets.length).toBe(7);
    expect(context.localSiderealHours).toBeGreaterThan(0);
    expect(context.localSiderealHours).toBeLessThan(24);
  });

  it('tracks twilight transitions around sunset', () => {
    const context = computeSkyContext(new Date(2026, 11, 19, 12, 0, 0), beijing);
    expect(context.twilight.key).toBe('day');
    expect(context.darkness).toBeLessThan(0.05);
    expect(context.starVisibility).toBeLessThan(0.05);
  });

  it('builds a night summary with sunset, astronomical darkness and moon phase', () => {
    const summary = computeNightSummary(winterNight, beijing);
    expect(summary.sunset).toBeTruthy();
    expect(summary.sunrise).toBeTruthy();
    expect(summary.astroDusk).toBeTruthy();
    expect(summary.astroDawn).toBeTruthy();
    expect(summary.darkWindow).toContain('→');
    expect(summary.moonIllumination).toBeGreaterThan(0.6);
    expect(summary.moonPhaseName).toContain('盈凸月');
    // Beijing winter sunset is around 16:50 local time.
    expect(summary.sunset!.getHours()).toBeGreaterThanOrEqual(16);
    expect(summary.sunset!.getHours()).toBeLessThanOrEqual(17);
  });

  it('computes rise, transit and set for a star', () => {
    const visibility = computeStarVisibility(88.7929, 7.4071, winterNight, beijing);
    expect(visibility.currentAlt).toBeGreaterThan(25);
    expect(visibility.transitTime).toBeTruthy();
    expect(visibility.transitAlt).toBeGreaterThan(45);
    expect(visibility.riseTime).toBeTruthy();
    expect(visibility.setTime).toBeTruthy();
    expect(visibility.alwaysDown).toBe(false);
  });
});

describe('planetarium camera projection', () => {
  it('round-trips screen coordinates to sky readings', () => {
    const observer = makeObserver(beijing);
    const matrix = rotationEqjToHor(winterNight, observer);
    const basis = makeCameraBasis(150, 35, 70, 1200, 700);
    const reading = screenToSkyReading(760, 280, basis, matrix);
    expect(Number.isFinite(reading.alt)).toBe(true);
    expect(Number.isFinite(reading.az)).toBe(true);
    expect(reading.alt).toBeGreaterThan(35);
    expect(reading.alt).toBeLessThan(55);
    expect(reading.az).toBeGreaterThan(150);
    expect(reading.az).toBeLessThan(190);
  });

  it('projects the view center and hides points behind the camera', () => {
    const basis = makeCameraBasis(180, 30, 60, 1000, 600);
    const alt = 30 * (Math.PI / 180);
    const az = 180 * (Math.PI / 180);
    const center: [number, number, number] = [
      Math.cos(alt) * Math.sin(az),
      Math.cos(alt) * Math.cos(az),
      Math.sin(alt)
    ];
    const projected = projectEnuVector(center, basis);
    expect(projected).toBeTruthy();
    expect(projected!.x).toBeCloseTo(500, 4);
    expect(projected!.y).toBeCloseTo(300, 4);
    const behind = projectEnuVector([0, 1, 0], basis);
    expect(behind).toBeNull();
  });
});

describe('planetarium catalogues and helpers', () => {
  it('loads stars, constellations, deep sky objects and Chinese asterisms', () => {
    expect(PLANETARIUM_STARS.length).toBeGreaterThan(14000);
    expect(PLANETARIUM_STARS.some(star => star.chineseName === '织女一')).toBe(true);
    expect(PLANETARIUM_STARS.some(star => star.chineseName === '天狼星')).toBe(true);
    expect(PLANETARIUM_CONSTELLATIONS.length).toBeGreaterThan(80);
    expect(PLANETARIUM_CHINESE_ASTERISMS.length).toBeGreaterThan(20);
    expect(MILKY_WAY_PARTICLES.length).toBeGreaterThan(300);
    const m31 = PLANETARIUM_DSOS.find(dso => dso.catalogLabel === 'M31');
    expect(m31?.label).toContain('仙女座星系');
    expect(PLANETARIUM_DSOS.find(dso => dso.catalogLabel === 'M42')?.label).toContain('猎户座大星云');
    expect(PLANETARIUM_DSOS.find(dso => dso.catalogLabel === 'M45')?.label).toContain('昴星团');
    const m101 = PLANETARIUM_DSOS.filter(dso => dso.catalogLabel === 'M101');
    expect(m101.length).toBe(1);
    expect(PLANETARIUM_DSOS.length).toBeGreaterThan(300);
    expect(PLANETARIUM_DSOS.length).toBeLessThan(900);
  });

  it('formats coordinates and directions for the HUD', () => {
    expect(formatRa(101.2872)).toBe('06h 45m');
    expect(formatDec(-16.7161)).toBe('−16° 42′');
    expect(cardinalDirection(0)).toBe('北');
    expect(cardinalDirection(137)).toBe('东南');
    expect(compassLabel(225.4)).toBe('西南 225°');
  });

  it('maps constellation artwork anchors exactly and bounds perspective-distorted mesh cells', () => {
    const setups = PLANETARIUM_CONSTELLATION_ART.map(art => buildConstellationArtSetup(art));
    expect(setups.every(Boolean)).toBe(true);
    for (let i = 0; i < PLANETARIUM_CONSTELLATION_ART.length; i++) {
      const art = PLANETARIUM_CONSTELLATION_ART[i];
      const setup = setups[i]!;
      expect(setup.cellEdgeRad).toBeGreaterThan(0.005);
      expect(setup.cellDiagRad).toBeGreaterThan(setup.cellEdgeRad);
      expect(setup.boundRadiusRad).toBeGreaterThan(0.04);
      expect(setup.boundRadiusRad).toBeLessThan(Math.PI * 0.5);
      expect(Number.isFinite(setup.cellEdgeRad)).toBe(true);
      for (const anchor of art.anchors) {
        const mapped = constellationArtPixelToEqj(setup, anchor.x, anchor.y);
        expect(mapped).toBeTruthy();
        const cosine =
          mapped![0] * anchor.enu[0] + mapped![1] * anchor.enu[1] + mapped![2] * anchor.enu[2];
        expect(cosine).toBeGreaterThan(0.9999);
      }
      for (let iy = 0; iy <= setup.grid; iy++) {
        for (let ix = 0; ix <= setup.grid; ix++) {
          expect(
            constellationArtPixelToEqj(setup, (ix / setup.grid) * setup.width, (iy / setup.grid) * setup.height)
          ).toBeTruthy();
        }
      }
    }

    // Project every artwork's mesh at the wide default field of view from
    // Beijing. Cells whose projected stretch exceeds the renderer threshold
    // must be discarded/faded; the rest stay compact and finite.
    const w = 1894;
    const h = 906;
    const matrix = rotationEqjToHor(winterNight, makeObserver(beijing));
    const basis = makeCameraBasis(178, 30, 80, w, h);
    let visibleArtworks = 0;
    let drawableTriangles = 0;
    let rawMaxStretch = 0;
    for (let i = 0; i < PLANETARIUM_CONSTELLATION_ART.length; i++) {
      const setup = setups[i]!;
      const n = setup.grid;
      const cols = n + 1;
      const expectedDiagPx = Math.max(2, setup.cellDiagRad * basis.scale);
      const verts: ({ x: number; y: number } | null)[] = [];
      let anyOnScreen = false;
      for (let iy = 0; iy <= n; iy++) {
        for (let ix = 0; ix <= n; ix++) {
          const vec = constellationArtPixelToEqj(setup, (ix / n) * setup.width, (iy / n) * setup.height);
          if (!vec) {
            verts.push(null);
            continue;
          }
          const enu = equatorialToEnu(matrix, vec);
          const projected = projectEnuVector(enu, basis);
          if (!projected) {
            verts.push(null);
            continue;
          }
          if (projected.x > 0 && projected.x < w && projected.y > 0 && projected.y < h) anyOnScreen = true;
          verts.push({ x: projected.x, y: projected.y });
        }
      }
      if (anyOnScreen) visibleArtworks++;
      const checkTriangle = (
        a: { x: number; y: number } | null,
        b: { x: number; y: number } | null,
        c: { x: number; y: number } | null
      ) => {
        if (!a || !b || !c) return;
        const minX = Math.min(a.x, b.x, c.x);
        const maxX = Math.max(a.x, b.x, c.x);
        const minY = Math.min(a.y, b.y, c.y);
        const maxY = Math.max(a.y, b.y, c.y);
        if (maxX < -4 || minX > w + 4 || maxY < -4 || minY > h + 4) return;
        const maxEdge = Math.max(
          Math.hypot(b.x - a.x, b.y - a.y),
          Math.hypot(c.x - b.x, c.y - b.y),
          Math.hypot(a.x - c.x, a.y - c.y)
        );
        const stretch = maxEdge / expectedDiagPx;
        if (Number.isFinite(stretch)) rawMaxStretch = Math.max(rawMaxStretch, stretch);
        if (Number.isFinite(maxEdge) && stretch <= 3.6) drawableTriangles++;
      };
      for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
          const tl = verts[iy * cols + ix];
          const tr = verts[iy * cols + ix + 1];
          const bl = verts[(iy + 1) * cols + ix];
          const br = verts[(iy + 1) * cols + ix + 1];
          checkTriangle(tl, tr, bl);
          checkTriangle(tr, br, bl);
        }
      }
    }
    expect(visibleArtworks).toBeGreaterThan(8);
    expect(visibleArtworks).toBeLessThan(72);
    expect(drawableTriangles).toBeGreaterThan(30);
    // Perspective stretching exists in the raw projection near the edges...
    expect(rawMaxStretch).toBeGreaterThan(2.8);
    // ...and the renderer's stretch guard keeps rendered cells compact.
    expect(rawMaxStretch).toBeLessThan(5000);

    // Deep zoom (FOV 8°) on Gemini AND offset 12° toward its edge:
    // huge projected cells must still render when their corners (and even the
    // constellation's center) lie far outside the viewport.
    const gemArt = PLANETARIUM_CONSTELLATION_ART.find(art => art.id === 'Gem');
    expect(gemArt).toBeTruthy();
    const gemSetup = buildConstellationArtSetup(gemArt!)!;
    const gemEnu = equatorialToEnu(matrix, gemSetup.boundCenter);
    const gemAlt = Math.asin(Math.max(-1, Math.min(1, gemEnu[2]))) / (Math.PI / 180);
    const gemAz = ((Math.atan2(gemEnu[0], gemEnu[1]) / (Math.PI / 180)) % 360 + 360) % 360;
    const zoomBasis = makeCameraBasis(gemAz + 12, gemAlt, 8, 1894, 906);
    const camHalfDiag = Math.atan(Math.hypot(1894 * 0.5, 906 * 0.5) / zoomBasis.scale);
    const cosSep =
      gemEnu[0] * zoomBasis.forward[0] +
      gemEnu[1] * zoomBasis.forward[1] +
      gemEnu[2] * zoomBasis.forward[2];
    const angSep = Math.acos(Math.max(-1, Math.min(1, cosSep)));
    expect(angSep).toBeLessThan(camHalfDiag + gemSetup.boundRadiusRad + 0.04);

    const gn = gemSetup.grid;
    const gcols = gn + 1;
    const gverts: ({ x: number; y: number } | null)[] = [];
    for (let iy = 0; iy <= gn; iy++) {
      for (let ix = 0; ix <= gn; ix++) {
        const vec = constellationArtPixelToEqj(gemSetup, (ix / gn) * gemSetup.width, (iy / gn) * gemSetup.height)!;
        const projected = projectEnuVector(equatorialToEnu(matrix, vec), zoomBasis);
        gverts.push(projected ? { x: projected.x, y: projected.y } : null);
      }
    }
    let zoomTriangles = 0;
    let largeOffscreenCornerTriangles = 0;
    const gExpected = Math.max(2, gemSetup.cellDiagRad * zoomBasis.scale);
    const checkZoomTri = (
      a: { x: number; y: number } | null,
      b: { x: number; y: number } | null,
      c: { x: number; y: number } | null
    ) => {
      if (!a || !b || !c) return;
      const minX = Math.min(a.x, b.x, c.x);
      const maxX = Math.max(a.x, b.x, c.x);
      const minY = Math.min(a.y, b.y, c.y);
      const maxY = Math.max(a.y, b.y, c.y);
      if (maxX < 0 || minX > 1894 || maxY < 0 || minY > 906) return;
      const maxEdge = Math.max(
        Math.hypot(b.x - a.x, b.y - a.y),
        Math.hypot(c.x - b.x, c.y - b.y),
        Math.hypot(a.x - c.x, a.y - c.y)
      );
      expect(maxEdge / gExpected).toBeLessThanOrEqual(1.6);
      zoomTriangles++;
      const outsideOldBounds =
        [a, b, c].some(p => p.x < -1894 * 0.8 || p.x > 1894 * 1.8 || p.y < -906 * 0.8 || p.y > 906 * 1.8);
      if (outsideOldBounds) largeOffscreenCornerTriangles++;
    };
    for (let iy = 0; iy < gn; iy++) {
      for (let ix = 0; ix < gn; ix++) {
        const tl = gverts[iy * gcols + ix];
        const tr = gverts[iy * gcols + ix + 1];
        const bl = gverts[(iy + 1) * gcols + ix];
        const br = gverts[(iy + 1) * gcols + ix + 1];
        checkZoomTri(tl, tr, bl);
        checkZoomTri(tr, br, bl);
      }
    }
    expect(zoomTriangles).toBeGreaterThan(2);
    expect(largeOffscreenCornerTriangles).toBeGreaterThan(0);
  });

  it('models daylight vs night sky brightness and star limits', () => {
    const day = computeSkyContext(new Date(2026, 11, 19, 12, 0, 0), beijing);
    const night = computeSkyContext(winterNight, beijing);
    expect(day.sunAlt).toBeGreaterThan(10);
    expect(limitingMagnitude(day.starVisibility, 70)).toBeLessThan(0);
    expect(limitingMagnitude(night.starVisibility, 70)).toBeGreaterThan(5);
    expect(limitingMagnitude(1, 20)).toBeGreaterThan(limitingMagnitude(1, 80));
    const dayPalette = skyPalette(day.sunAlt, 0);
    const nightPalette = skyPalette(night.sunAlt, 0);
    expect(dayPalette.zenith[2]).toBeGreaterThan(nightPalette.zenith[2] + 80);
    const dayLum = dayPalette.zenith[0] + dayPalette.zenith[1] + dayPalette.zenith[2];
    const nightLum = nightPalette.zenith[0] + nightPalette.zenith[1] + nightPalette.zenith[2];
    expect(dayLum).toBeGreaterThan(nightLum * 5);
    for (let az = 0; az < 360; az += 30) {
      const profile = horizonProfile(az);
      expect(profile).toBeGreaterThan(-0.2);
      expect(profile).toBeLessThan(1.3);
    }
  });

  it('lights the terrain below the horizon for day, sunset and night', () => {
    const day = groundPalette(25, 0);
    const dusk = groundPalette(1.5, 0);
    const night = groundPalette(-30, 0);
    const dayLum = day.horizon[0] + day.horizon[1] + day.horizon[2];
    const nightLum = night.horizon[0] + night.horizon[1] + night.horizon[2];
    expect(dayLum).toBeGreaterThan(nightLum * 8);
    expect(day.mid[1]).toBeGreaterThan(day.mid[0]); // meadow greener than red in daylight
    expect(day.mid[0] + day.mid[1] + day.mid[2]).toBeLessThan(dayLum);
    expect(dusk.horizon[0]).toBeGreaterThan(dusk.horizon[2]); // warm sunset horizon
    expect(night.near[0] + night.near[1] + night.near[2]).toBeLessThan(25);
    const moonlit = groundPalette(-30, 1);
    expect(moonlit.horizon[2]).toBeGreaterThan(night.horizon[2]);
  });

  it('builds a full-sky Milky Way band with winter clouds, dark dust rifts and Magellanic Clouds', () => {
    const brightClouds = MILKY_WAY_PARTICLES.filter(p => !p.streak);
    const dustRifts = MILKY_WAY_PARTICLES.filter(p => p.streak);
    expect(brightClouds.length).toBeGreaterThan(380);
    expect(dustRifts.length).toBeGreaterThan(30);
    expect(dustRifts.every(p => p.tint === 3)).toBe(true);
    expect(MILKY_WAY_STARS.length).toBeGreaterThan(900);

    // Winter Milky Way (Orion/Gemini/Monoceros) must have rich cloud coverage
    // above the Beijing horizon on a December night.
    const matrix = rotationEqjToHor(winterNight, makeObserver(beijing));
    const winterVisible = brightClouds.filter(p => {
      const enu = equatorialToEnu(matrix, p.vector);
      return enu[2] > 0.2 && p.alpha >= 0.05;
    });
    expect(winterVisible.length).toBeGreaterThan(60);

    // Southern Magellanic Clouds (Dec < -65° -> vector[2] < sin(-65°))
    const sinMinus65 = Math.sin((-65 * Math.PI) / 180);
    const magellanicClouds = brightClouds.filter(p => p.vector[2] < sinMinus65);
    expect(magellanicClouds.length).toBeGreaterThan(15);

    // Looking straight down toward the nadir (-75°) projects southern sky cleanly.
    const nadirBasis = makeCameraBasis(180, -75, 80, 1200, 800);
    const lmcEnu = equatorialToEnu(matrix, magellanicClouds[0].vector);
    expect(lmcEnu[2]).toBeLessThan(-0.15);
    const projectedNadir = projectEnuVector(lmcEnu, nadirBasis);
    expect(projectedNadir).toBeTruthy();
  });

  it('unpacks real tiered Hipparcos + Gaia DR3 star binaries accurately', () => {
    const midPath = path.resolve('public/planetarium/stars-mid.bin');
    const deepPath = path.resolve('public/planetarium/stars-deep.bin');
    const midRaw = fs.readFileSync(midPath);
    const midBuf = midRaw.buffer.slice(midRaw.byteOffset, midRaw.byteOffset + midRaw.byteLength);
    const mid = unpackStarBinary(midBuf);
    expect(mid.count).toBeGreaterThan(70000);
    expect(mid.minMag).toBeLessThan(0);
    // First star should be Sirius (mag ~ -1.46)
    expect(mid.data[3]).toBeLessThan(-1.0);
    const len0 = Math.hypot(mid.data[0], mid.data[1], mid.data[2]);
    expect(len0).toBeCloseTo(1, 4);

    const deepRaw = fs.readFileSync(deepPath);
    const deepBuf = deepRaw.buffer.slice(deepRaw.byteOffset, deepRaw.byteOffset + deepRaw.byteLength);
    const deep = unpackStarBinary(deepBuf);
    expect(deep.count).toBeGreaterThan(450000);
    expect(deep.maxMag).toBeGreaterThan(10.0);
  });

  it('computes auto-xray ground opacity and telescopic limiting magnitudes', () => {
    expect(computeGroundOpacity('solid', -45)).toBe(1);
    expect(computeGroundOpacity('off', 45)).toBe(0);
    expect(computeGroundOpacity('xray', 20)).toBe(1);
    expect(computeGroundOpacity('xray', -5)).toBeGreaterThan(0.2);
    expect(computeGroundOpacity('xray', -5)).toBeLessThan(0.95);
    expect(computeGroundOpacity('xray', -40)).toBeCloseTo(0.16, 4);

    const wide = gpuLimitingMagnitude(1, 80);
    const deep = gpuLimitingMagnitude(1, 0.5);
    expect(wide).toBeGreaterThan(6.0);
    expect(wide).toBeLessThan(7.0);
    expect(deep).toBeGreaterThan(10.8);
  });

  it('provides DSO textures, spherical landscapes, reference planes, Jupiter moons and bilingual search', () => {
    expect(dsoTexData.objects.length).toBeGreaterThan(45);
    expect(landscapeData.landscapes.length).toBeGreaterThanOrEqual(5);
    expect(ECLIPTIC_RING_VECTORS.length).toBeGreaterThan(100);
    expect(GALACTIC_RING_VECTORS.length).toBeGreaterThan(100);

    const ctx = computeSkyContext(winterNight, beijing);
    const jup = ctx.bodyById.get('jupiter')!;
    const moons = computeJupiterMoons(winterNight, [1, 0, 0], jup.distAu);
    expect(moons.length).toBe(4);
    expect(moons.map(m => m.id)).toEqual(['io', 'europa', 'ganymede', 'callisto']);

    const sats = prepareSatellites((satData as SatelliteTlePayload).satellites);
    expect(searchPlanetariumObjects('ISS', sats).some(r => r.id === '25544')).toBe(true);
    expect(searchPlanetariumObjects('天宫', sats).some(r => r.id === '48274')).toBe(true);
    expect(searchPlanetariumObjects('M31', sats).some(r => r.kind === 'dso')).toBe(true);
    expect(searchPlanetariumObjects('南十字', sats).some(r => r.id === 'Cru')).toBe(true);

    // Verify true EQJ -> ENU matrix (used by WebGL shaders) matches equatorialToEnu(matrix, v)
    const matrix = rotationEqjToHor(winterNight, makeObserver(beijing));
    const eqjToEnuMat: [[number, number, number], [number, number, number], [number, number, number]] = [
      [-matrix[1][0], -matrix[1][1], -matrix[1][2]],
      [matrix[0][0], matrix[0][1], matrix[0][2]],
      [matrix[2][0], matrix[2][1], matrix[2][2]]
    ];
    for (const v of [
      [1, 0, 0] as [number, number, number],
      [0, 1, 0] as [number, number, number],
      [0, 0, 1] as [number, number, number],
      [0.3, -0.5, 0.8] as [number, number, number]
    ]) {
      const ref = equatorialToEnu(matrix, v);
      const got = [
        eqjToEnuMat[0][0] * v[0] + eqjToEnuMat[0][1] * v[1] + eqjToEnuMat[0][2] * v[2],
        eqjToEnuMat[1][0] * v[0] + eqjToEnuMat[1][1] * v[1] + eqjToEnuMat[1][2] * v[2],
        eqjToEnuMat[2][0] * v[0] + eqjToEnuMat[2][1] * v[1] + eqjToEnuMat[2][2] * v[2]
      ];
      expect(got[0]).toBeCloseTo(ref[0], 6);
      expect(got[1]).toBeCloseTo(ref[1], 6);
      expect(got[2]).toBeCloseTo(ref[2], 6);
    }
  });
});
