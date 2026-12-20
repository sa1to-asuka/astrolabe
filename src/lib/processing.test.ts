import { describe, expect, it } from 'vitest';
import {
  apscDenoiseModes,
  buildMonotoneCurveLut,
  defaultProcessing,
  processingPresets,
  processingShaders
} from './processing';

describe('astro processing presets', () => {
  it('keeps default parameters completely neutral', () => {
    expect(defaultProcessing.exposure).toBe(0);
    expect(defaultProcessing.scnr).toBe(0);
    expect(defaultProcessing.lumaDenoise).toBe(0);
    expect(defaultProcessing.chromaDenoise).toBe(0);
    expect(defaultProcessing.mtfMidtone).toBe(0.5);
    expect(defaultProcessing.starProtect).toBeGreaterThanOrEqual(80);
    expect(defaultProcessing.useRawLinear).toBe(false);
    expect(defaultProcessing.denoiseDetailPreserve).toBe(20);
  });

  it('provides 3-tier APS-C denoise modes with star protection', () => {
    expect(apscDenoiseModes.map(m => m.id)).toEqual(['light', 'apsc', 'heavy']);
    const apsc = apscDenoiseModes.find(m => m.id === 'apsc')!;
    expect(apsc.lumaDenoise).toBeGreaterThanOrEqual(70);
    expect(apsc.chromaDenoise).toBeGreaterThanOrEqual(85);
    expect(apsc.starProtect).toBeGreaterThanOrEqual(80);
  });

  it('provides presets with star protection and without purple-cast SCNR on natural night sky', () => {
    const natural = processingPresets.find(p => p.id === 'natural');
    expect(natural).toBeDefined();
    expect(natural!.parameters.scnr).toBe(0);
    expect(natural!.parameters.chromaDenoise).toBeGreaterThan(natural!.parameters.lumaDenoise);
    expect(natural!.parameters.starProtect).toBeGreaterThanOrEqual(80);
    expect(processingPresets.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps WebGL ES 1.00 shaders free of invalid int abs(), float==int comparisons, and GLSL reserved keywords', () => {
    const reserved = [
      'packed', 'input', 'output', 'half', 'fixed', 'filter', 'active', 'asm',
      'class', 'union', 'enum', 'typedef', 'template', 'this', 'goto', 'inline',
      'noinline', 'volatile', 'public', 'static', 'extern', 'external', 'interface',
      'long', 'short', 'double', 'unsigned', 'superp', 'hvec2', 'hvec3', 'hvec4',
      'dvec2', 'dvec3', 'dvec4', 'fvec2', 'fvec3', 'fvec4', 'sizeof', 'cast',
      'namespace', 'using', 'sample', 'smooth', 'flat', 'patch', 'resource',
      'common', 'partition', 'subroutine', 'centroid', 'noperspective'
    ];
    for (const [name, source] of Object.entries(processingShaders)) {
      const stripped = source.replace(/\/\/.*$/gm, '');
      expect(stripped, `${name} shader int abs`).not.toMatch(/\babs\s*\(\s*d[xy]\s*\)/);
      expect(stripped, `${name} shader float==int`).not.toMatch(/\babs\s*\([^)]*\)\s*==\s*\d+(?!\.)/);
      for (const word of reserved) {
        expect(stripped, `${name} shader reserved keyword '${word}'`).not.toMatch(new RegExp(`\\b${word}\\b`));
      }
    }
  });

  it('builds monotonic Fritsch-Carlson cubic spline curve LUT without overshoot', () => {
    const lut = buildMonotoneCurveLut([[0, 0], [0.25, 0.42], [0.75, 0.88], [1, 1]]);
    expect(lut.length).toBe(256);
    expect(lut[0]).toBe(0);
    expect(lut[255]).toBe(255);
    expect(lut[64]).toBeGreaterThan(95);
    expect(lut[64]).toBeLessThan(120);
    for (let i = 1; i < 256; i++) {
      expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
    }
  });
});
