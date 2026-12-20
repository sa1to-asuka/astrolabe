import { describe, expect, it } from 'vitest';
import { calculateFov, calculateNpfExposure, summarizeSessionExif } from './astro-tools';

describe('offline astro toolbox calculators', () => {
  it('computes NPF and 500/300 exposure times for Nikon Z30 21mm f/3.8', () => {
    const pitchUm = (23.5 * 1000) / 5568; // ~4.22 um
    const res = calculateNpfExposure(21, 3.8, pitchUm, 0);
    expect(res.npfStrictSec).toBeGreaterThan(10);
    expect(res.npfStrictSec).toBeLessThan(15);
    expect(res.npfDec60Sec).toBeGreaterThan(res.npfStrictSec * 1.8);
    expect(res.rule500Sec).toBeCloseTo(23.8, 1);
  });

  it('computes FOV and arcsec/pixel sampling', () => {
    const fov = calculateFov(21, 23.5, 15.7, 5568, 3712);
    expect(fov.widthDeg).toBeGreaterThan(55);
    expect(fov.widthDeg).toBeLessThan(62);
    expect(fov.arcsecPerPx).toBeGreaterThan(35);
    expect(fov.arcsecPerPx).toBeLessThan(48);
  });

  it('summarizes session EXIF metadata and builds markdown report', () => {
    const report = summarizeSessionExif([
      {
        id: '1', name: 'a.NEF', path: '', previewPath: '', width: 5568, height: 3712, bytes: 100,
        camera: { focalLengthMm: 21, exposureSeconds: 15, iso: 1250, capturedAt: '2026-10-01T22:00:00' }
      },
      {
        id: '2', name: 'b.NEF', path: '', previewPath: '', width: 5568, height: 3712, bytes: 100,
        camera: { focalLengthMm: 21, exposureSeconds: 15, iso: 1250, capturedAt: '2026-10-01T22:01:00' }
      }
    ]);
    expect(report.totalExposureSec).toBe(30);
    expect(report.byFocal[0]).toEqual(['21mm', 2]);
    expect(report.markdown).toContain('21mm (2)');
  });
});
