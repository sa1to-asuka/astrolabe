import { beforeAll, describe, expect, it } from 'vitest';
import example from '../../public/example/solution.json';
import {
  isDeepSkyCatalogReady,
  loadDeepSkyCatalog,
  projectChineseAsterisms,
  projectDeepSky,
  projectSeasonalPatterns
} from './sky-catalogs';
import type { AnnotationSettings, WcsSolution } from './types';

const settings: AnnotationSettings = {
  constellationLines: false,
  constellationFigures: false,
  constellationNames: false,
  starChineseNames: false,
  starDesignations: false,
  detectedStars: false,
  planets: false,
  brightDeepSky: true,
  seasonalStars: true,
  chineseAsterisms: false,
  messier: true,
  caldwell: true,
  melotte: true,
  ngcIc: true,
  equatorialGrid: false,
  eclipticEquator: false,
  galacticPlane: false
};

describe('lazy offline object catalogues', () => {
  beforeAll(async () => {
    await loadDeepSkyCatalog();
  });

  it('loads the one-megabyte-class deep-sky catalogue once on demand', async () => {
    expect(isDeepSkyCatalogReady()).toBe(true);
    await Promise.all([loadDeepSkyCatalog(), loadDeepSkyCatalog()]);
    expect(isDeepSkyCatalogReady()).toBe(true);
  });

  it('projects prominent objects and seasonal patterns into the reference frame', () => {
    const deepSky = projectDeepSky(example.wcs as WcsSolution, {
      settings,
      focalLength: 50
    });
    const seasonal = projectSeasonalPatterns(example.wcs as WcsSolution);
    expect(deepSky.length).toBeGreaterThan(0);
    expect(deepSky.some(object =>
      object.aliases.includes('M42') || object.commonNames.some(name => /orion/i.test(name))
    )).toBe(true);
    expect(seasonal.some(pattern => pattern.id === 'winter-triangle')).toBe(true);
    const chinese = projectChineseAsterisms(example.wcs as WcsSolution);
    expect(chinese.length).toBeGreaterThan(0);
    expect(chinese.some(item => item.name === '参宿')).toBe(true);
  });
});
