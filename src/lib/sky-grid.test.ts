import { describe, expect, it } from 'vitest';
import { angularSeparationDeg, formatAngularDistance, formatDecDms, formatRaHms } from './celestial-info';
import { galacticToEquatorial } from './sky-grid';

describe('sky grid and celestial utilities', () => {
  it('formats RA HMS and Dec DMS accurately', () => {
    expect(formatRaHms(180)).toBe('12h 00m 00.0s');
    expect(formatRaHms(90 + 15 / 2)).toBe('06h 30m 00.0s');
    expect(formatDecDms(-16.7161)).toBe('-16° 42′ 58″');
    expect(formatDecDms(38.7837)).toBe('+38° 47′ 01″');
  });

  it('computes spherical angular separation accurately', () => {
    expect(angularSeparationDeg(0, 0, 90, 0)).toBeCloseTo(90, 4);
    expect(angularSeparationDeg(100, 20, 100, 20)).toBeCloseTo(0, 6);
    expect(angularSeparationDeg(0, 0, 0, 0.5)).toBeCloseTo(0.5, 4);
    expect(formatAngularDistance(14.321)).toBe('14.32°');
    expect(formatAngularDistance(0.5)).toBe('30.0′');
  });

  it('maps galactic center near Sgr A* J2000 coordinates', () => {
    const [ra, dec] = galacticToEquatorial(0, 0);
    expect(ra).toBeGreaterThan(265);
    expect(ra).toBeLessThan(268);
    expect(dec).toBeGreaterThan(-30.5);
    expect(dec).toBeLessThan(-27.5);
  });
});
