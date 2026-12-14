import { describe, it, expect } from 'vitest';
import { projectSkyPoint, skyToPixel, projectConstellations, projectStars, refineCatalogAlignment, selectDetectedGuideQuad, selectVerificationAnchors } from './sky';
import example from '../../public/example/solution.json';
import alignmentRegressions from './data/alignment-regressions.json';
import type { CatalogAlignmentAnchor, DetectedStar, WcsSolution } from './types';

const wcs = example.wcs as WcsSolution;
describe('Photo coordinate projection', () => {
  it('maps the reference sky coordinate to the 0-based reference pixel without flipping the raster', () => {
    const p = skyToPixel(wcs, ...wcs.crval)!;
    expect(p.x).toBeCloseTo(wcs.crpix[0] - 1, 4);
    expect(p.y).toBeCloseTo(wcs.crpix[1] - 1, 4);
  });
  it('projects Sirius onto the known bright star in the reference photo', () => {
    const p = skyToPixel(wcs, 101.287155, -16.716116)!;
    expect(p.x).toBeGreaterThan(450); expect(p.x).toBeLessThan(530);
    expect(p.y).toBeGreaterThan(330); expect(p.y).toBeLessThan(420);
  });
  it('rejects the opposite hemisphere', () => {
    expect(skyToPixel(wcs, wcs.crval[0] + 180, -wcs.crval[1])).toBeNull();
  });
  it('applies the conservative pixel correction after projection', () => {
    const corrected: WcsSolution = {
      ...wcs,
      pixelCorrection: {
        coefficients: [{ i: 0, j: 0, dx: 0, dy: 0 }, { i: 1, j: 0, dx: .01, dy: 0 }],
        maxCorrectionPx: 20
      }
    };
    const base = skyToPixel(wcs, ...wcs.crval)!;
    const refined = skyToPixel(corrected, ...wcs.crval)!;
    const referenceU = (wcs.crpix[0] - 1) / wcs.width * 2 - 1;
    expect(refined.x - base.x).toBeCloseTo(referenceU * .01 * wcs.width, 6);
    const right = skyToPixel(corrected, 101.287155, -16.716116)!;
    const direct = skyToPixel(wcs, 101.287155, -16.716116)!;
    const starU = direct.x / wcs.width * 2 - 1;
    expect(right.x - direct.x).toBeCloseTo(starU * .01 * wcs.width, 6);
    expect(Math.hypot(right.x - direct.x, right.y - direct.y)).toBeLessThanOrEqual(20.000001);
  });
  it('carries a bounded local residual from nearby confirmed stars', () => {
    const direct = skyToPixel(wcs, ...wcs.crval)!;
    const anchors: CatalogAlignmentAnchor[] = [
      [-50, -40], [50, -40], [-50, 40], [50, 40]
    ].map(([dx, dy], index) => ({
      ra: 0, dec: 0, label: `guide-${index}`, mag: 2,
      predictedX: direct.x + dx, predictedY: direct.y + dy,
      x: direct.x + dx + 1.4, y: direct.y + dy - .8,
      residualPx: Math.hypot(1.4, .8)
    }));
    const corrected = projectSkyPoint(wcs, ...wcs.crval, anchors)!;
    expect(corrected.x - direct.x).toBeCloseTo(1.4, 5);
    expect(corrected.y - direct.y).toBeCloseTo(-.8, 5);
    expect(projectSkyPoint(wcs, ...wcs.crval, anchors.slice(0, 3))).toEqual(direct);
  });
  it('keeps projected paths finite and includes the expected constellations', () => {
    const results = projectConstellations(wcs);
    expect(results.map(c => c.id)).toContain('Ori');
    expect(results.map(c => c.id)).toContain('CMa');
    expect(results.every(c => c.paths.flat().every(p => Number.isFinite(p.x) && Number.isFinite(p.y)))).toBe(true);
    const ori = results.find(c => c.id === 'Ori');
    expect(ori?.art?.file).toBe('orion.png');
    expect(ori?.art?.matrix).toHaveLength(6);
    expect(ori?.art?.matrix.every(Number.isFinite)).toBe(true);
  });
  it('maps constellation artwork anchor pixels exactly to projected anchor stars', async () => {
    const { default: artData } = await import('./data/constellation-art.json');
    const { projectCatalogPoint } = await import('./sky');
    const jpg = alignmentRegressions.cases.find(c => c.id === 'jpeg-wide')!;
    const aligned = refineCatalogAlignment(jpg.wcs as WcsSolution, jpg.detectedStars as DetectedStar[]);
    const results = projectConstellations(aligned.wcs, jpg.detectedStars as DetectedStar[], aligned.anchors);
    for (const id of ['Her', 'Cyg', 'Lyr'] as const) {
      const con = results.find(c => c.id === id);
      expect(con?.art, `${id} art`).toBeDefined();
      const [a, b, c, d, e, f] = con!.art!.matrix;
      const entry = (artData as Record<string, { anchors: { x: number; y: number; ra: number; dec: number }[] }>)[id];
      for (const anchor of entry.anchors) {
        const expected = projectCatalogPoint(aligned.wcs, anchor.ra, anchor.dec, aligned.anchors)!;
        const mappedX = a * anchor.x + c * anchor.y + e;
        const mappedY = b * anchor.x + d * anchor.y + f;
        expect(Math.hypot(mappedX - expected.x, mappedY - expected.y)).toBeLessThan(1e-4);
      }
    }
  });
  it('projects the bright-star layer with readable Bayer labels', () => {
    const results = projectStars(wcs);
    expect(results.length).toBeGreaterThan(10);
    expect(results.some(star => star.label.includes('α') || star.label.includes('β'))).toBe(true);
  });
  it('selects four widely separated detected sources for the visible seed quadrilateral', () => {
    const detected: DetectedStar[] = [
      { x: 600, y: 160, intensity: .98 }, { x: 2600, y: 220, intensity: .87 },
      { x: 300, y: 1500, intensity: .94 }, { x: 2800, y: 1700, intensity: .9 },
      { x: 1200, y: 800, intensity: .7 }, { x: 1700, y: 900, intensity: .65 }
    ];
    const guides = selectDetectedGuideQuad(detected, 3000, 2000);
    expect(guides).toHaveLength(4);
    expect(guides.every(guide => guide.guideIndex && guide.inlier)).toBe(true);
    expect(Math.max(...guides.map(guide => guide.targetX)) - Math.min(...guides.map(guide => guide.targetX)))
      .toBeGreaterThan(1800);
    expect(Math.max(...guides.map(guide => guide.targetY)) - Math.min(...guides.map(guide => guide.targetY)))
      .toBeGreaterThan(1000);
  });
});

describe('Real wide-field catalogue alignment', () => {
  for (const regression of alignmentRegressions.cases) {
    it(`aligns ${regression.camera} across the full frame`, () => {
      const result = refineCatalogAlignment(
        regression.wcs as WcsSolution,
        regression.detectedStars as DetectedStar[]
      );

      expect(result.quality.status).toBe('aligned');
      expect([6, 10]).toContain(result.quality.modelTerms);
      expect(result.quality.matchedStars).toBeGreaterThanOrEqual(regression.expected.matchedStars);
      expect(result.quality.residualBeforePx).toBeGreaterThanOrEqual(regression.expected.residualBeforeMinPx);
      expect(result.quality.residualAfterPx).toBeLessThanOrEqual(regression.expected.residualAfterMaxPx);
      expect(result.quality.crossValidationPx).toBeLessThanOrEqual(regression.expected.crossValidationMaxPx);
      expect(result.quality.residualAfterPx).toBeLessThan(result.quality.residualBeforePx * .4);
      expect(result.anchors.length).toBe(result.quality.matchedStars);
      expect(result.anchors.every(anchor =>
        Number.isFinite(anchor.x) && Number.isFinite(anchor.y) &&
        anchor.residualPx >= 0 && anchor.residualPx <= 2
      )).toBe(true);
      const guides = selectVerificationAnchors(result.anchors, result.wcs.width, result.wcs.height);
      expect(guides).toHaveLength(4);
      expect(guides.every(anchor => anchor.guideIndex && anchor.inlier)).toBe(true);
      expect(Math.max(...guides.map(anchor => anchor.targetX)) - Math.min(...guides.map(anchor => anchor.targetX)))
        .toBeGreaterThan(result.wcs.width * .2);
      expect(Math.max(...guides.map(anchor => anchor.targetY)) - Math.min(...guides.map(anchor => anchor.targetY)))
        .toBeGreaterThan(result.wcs.height * .2);

      const constellations = projectConstellations(
        result.wcs,
        regression.detectedStars as DetectedStar[],
        result.anchors
      );
      expect(constellations.length).toBeGreaterThan(0);
      expect(constellations.reduce((count, constellation) => count + constellation.nodes.length, 0))
        .toBeGreaterThan(constellations.length * 4);
      expect(constellations.reduce((count, constellation) => count + constellation.measuredNodes, 0))
        .toBeGreaterThanOrEqual(28);
      expect(constellations.every(constellation =>
        constellation.measuredNodes <= constellation.totalNodes &&
        constellation.totalNodes === constellation.nodes.length
      )).toBe(true);
      expect(constellations.flatMap(constellation => constellation.nodes).some(node =>
        node.binding === 'catalog' && node.measured && node.confidence === 1
      )).toBe(true);
      expect(constellations.flatMap(constellation => constellation.nodes)
        .filter(node => node.binding === 'catalog')
        .every(node => result.anchors.some(anchor =>
          Math.abs(anchor.ra - (node.ra ?? -999)) < 1e-7 &&
          Math.abs(anchor.dec - (node.dec ?? -999)) < 1e-7 &&
          Math.abs(anchor.x - node.x) < 1e-7 &&
          Math.abs(anchor.y - node.y) < 1e-7
        ))).toBe(true);
      expect(constellations.flatMap(constellation => constellation.nodes).every(node =>
        node.confidence >= 0 && node.confidence <= 1
      )).toBe(true);
      expect(constellations.flatMap(constellation => constellation.paths.flat()).every(point =>
        Number.isFinite(point.x) && Number.isFinite(point.y)
      )).toBe(true);

      if (regression.id === 'jpeg-wide') {
        const edgeRegressions = [
          { ra: 296.24355, dec: 45.13081, x: 2831.031826171875, y: 54.561444269124884 },
          { ra: 286.35255, dec: 13.86348, x: 224.94926879882811, y: 1422.764618234536 },
          { ra: 292.6803, dec: 27.95968, x: 1378.526044921875, y: 575.8537151476102 }
        ];
        for (const expected of edgeRegressions) {
          const node = constellations.flatMap(constellation => constellation.nodes).find(candidate =>
            candidate.ra !== undefined && candidate.dec !== undefined &&
            Math.abs(candidate.ra - expected.ra) < 1e-6 &&
            Math.abs(candidate.dec - expected.dec) < 1e-6
          );
          expect(node?.measured, `edge star RA ${expected.ra}`).toBe(true);
          expect(['measured', 'catalog'], `edge star RA ${expected.ra}`).toContain(node?.binding);
          expect(Math.hypot((node?.x ?? Infinity) - expected.x, (node?.y ?? Infinity) - expected.y))
            .toBeLessThan(.02);
        }
      }

      const brightStars = projectStars(result.wcs, 5.5, result.anchors);
      expect(brightStars.length).toBeGreaterThan(0);
      expect(brightStars.every(star =>
        star.x >= 0 && star.y >= 0 &&
        star.x <= result.wcs.width && star.y <= result.wcs.height
      )).toBe(true);

      for (const anchor of result.anchors.slice(0, 8)) {
        const projectedStar = brightStars.find(star =>
          Math.abs(star.ra - anchor.ra) < 1e-7 && Math.abs(star.dec - anchor.dec) < 1e-7
        );
        if (projectedStar) {
          expect(projectedStar.x).toBeCloseTo(anchor.x, 6);
          expect(projectedStar.y).toBeCloseTo(anchor.y, 6);
        }
      }
    });
  }

  it('rescues an off-axis wide-field solve with radial barrel distortion and aligns all four quadrants', async () => {
    const { default: catalogStars } = await import('./data/stars.json');
    const width = 5568, height = 3712;
    const rad = Math.PI / 180;
    const roll = 109.34 * rad;
    const degPerPx = 64.0 / width;
    // True optical axis is at image center (2784, 1856) looking at Hercules/Cygnus/Lyra;
    // radial barrel distortion k1 = -0.022 bends all corners inward/outward.
    const trueWcs: WcsSolution = {
      crval: [269.7, 38.45],
      crpix: [width / 2 + 1, height / 2 + 1],
      cd: [
        [Math.cos(roll) * degPerPx, -Math.sin(roll) * degPerPx],
        [Math.sin(roll) * degPerPx, Math.cos(roll) * degPerPx]
      ],
      width,
      height
    };
    const distort = (p: { x: number; y: number }) => {
      const u = (p.x - width / 2) / (width / 2);
      const v = (p.y - height / 2) / (height / 2);
      const r2 = u * u + v * v;
      const scale = 1 - 0.022 * r2;
      return {
        x: width / 2 + (p.x - width / 2) * scale,
        y: height / 2 + (p.y - height / 2) * scale
      };
    };

    const detected: DetectedStar[] = [];
    const bottomRightChecks: { ra: number; dec: number; trueX: number; trueY: number }[] = [];
    for (const s of catalogStars as { ra: number; dec: number; mag: number }[]) {
      if (s.mag > 7.2) continue;
      const base = skyToPixel(trueWcs, s.ra, s.dec);
      if (!base || base.x < -120 || base.x > width + 120 || base.y < -120 || base.y > height + 120) continue;
      const real = distort(base);
      if (real.x < 12 || real.x > width - 12 || real.y < 12 || real.y > height - 12) continue;
      detected.push({
        x: real.x,
        y: real.y,
        intensity: Math.max(.08, Math.min(1, 1 - s.mag / 8))
      });
      if (real.x > width * .6 && real.y > height * .65 && s.mag <= 4.5) {
        bottomRightChecks.push({ ra: s.ra, dec: s.dec, trueX: real.x, trueY: real.y });
      }
    }
    expect(bottomRightChecks.length).toBeGreaterThanOrEqual(4);

    // Deliberately shift the TAN tangent plane 630px off-axis to mirror solve-field anchoring
    // on an upper-half quad, causing >40px projective keystone + barrel offset in the bottom-right corner.
    const u0 = (2602 - 1 - width / 2) * degPerPx * rad;
    const v0 = (1224 - 1 - height / 2) * degPerPx * rad;
    const xi0 = Math.cos(roll) * u0 - Math.sin(roll) * v0;
    const eta0 = Math.sin(roll) * u0 + Math.cos(roll) * v0;
    const d0 = 38.45 * rad, a0 = 269.7 * rad;
    const denom0 = Math.cos(d0) - eta0 * Math.sin(d0);
    const offRa = ((a0 + Math.atan2(xi0, denom0)) / rad + 360) % 360;
    const offDec = Math.atan2(Math.sin(d0) + eta0 * Math.cos(d0), Math.hypot(xi0, denom0)) / rad;
    const stepDeg = 0.01;
    const pOff = skyToPixel(trueWcs, offRa, offDec)!;
    const pEast = skyToPixel(trueWcs, offRa + stepDeg / Math.cos(offDec * rad), offDec)!;
    const pNorth = skyToPixel(trueWcs, offRa, offDec + stepDeg)!;
    const jA = (pEast.x - pOff.x) / stepDeg, jB = (pNorth.x - pOff.x) / stepDeg;
    const jC = (pEast.y - pOff.y) / stepDeg, jD = (pNorth.y - pOff.y) / stepDeg;
    const jDet = jA * jD - jB * jC;
    const skewedWcs: WcsSolution = {
      crval: [offRa, offDec],
      crpix: [2602, 1224],
      cd: [
        [jD / jDet, -jB / jDet],
        [-jC / jDet, jA / jDet]
      ],
      width,
      height
    };
    const worstBefore = Math.max(...bottomRightChecks.map(target => {
      const before = skyToPixel(skewedWcs, target.ra, target.dec)!;
      return Math.hypot(before.x - target.trueX, before.y - target.trueY);
    }));
    expect(worstBefore).toBeGreaterThan(30);
    const aligned = refineCatalogAlignment(skewedWcs, detected);
    expect(aligned.quality.status).toBe('aligned');
    const quads = [0, 0, 0, 0];
    for (const a of aligned.anchors) {
      quads[(a.y >= height / 2 ? 2 : 0) + (a.x >= width / 2 ? 1 : 0)]++;
    }
    expect(Math.min(...quads)).toBeGreaterThanOrEqual(15);
    expect(aligned.quality.residualAfterPx).toBeLessThan(1.5);
    for (const target of bottomRightChecks) {
      const proj = projectSkyPoint(aligned.wcs, target.ra, target.dec, aligned.anchors)!;
      expect(Math.hypot(proj.x - target.trueX, proj.y - target.trueY)).toBeLessThan(1.5);
    }
  });
});
