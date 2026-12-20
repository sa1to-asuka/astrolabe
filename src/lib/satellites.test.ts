import { describe, expect, it } from 'vitest';
import bundled from './data/satellites-tle.json';
import {
  computeSatelliteTrack,
  isSatelliteSunlit,
  predictNextSatellitePass,
  prepareSatellites,
  propagateSatellites,
  type SatelliteTlePayload
} from './satellites';

const beijing = { latitude: 39.9042, longitude: 116.4074, elevation: 44 };
const payload = bundled as SatelliteTlePayload;

describe('artificial satellites SGP4 engine', () => {
  it('loads bundled CelesTrak catalog with ISS and Chinese Space Station', () => {
    const sats = prepareSatellites(payload.satellites);
    expect(sats.length).toBeGreaterThan(100);
    expect(sats.some(s => s.norad === 25544)).toBe(true);
    expect(sats.some(s => s.norad === 48274)).toBe(true);
  });

  it('propagates ISS and Tiangong to realistic LEO altitudes and speeds', () => {
    const sats = prepareSatellites(payload.satellites.filter(s => s.norad === 25544 || s.norad === 48274));
    const date = new Date(payload.updatedAt);
    const states = propagateSatellites(sats, date, beijing);
    expect(states.length).toBe(2);
    for (const st of states) {
      expect(st.altitudeKm).toBeGreaterThan(330);
      expect(st.altitudeKm).toBeLessThan(480);
      expect(st.velocityKmS).toBeGreaterThan(7.3);
      expect(st.velocityKmS).toBeLessThan(7.9);
      const len = Math.hypot(st.enu[0], st.enu[1], st.enu[2]);
      expect(len).toBeCloseTo(1, 5);
    }
  });

  it('computes cylindrical Earth shadow test correctly', () => {
    expect(isSatelliteSunlit([6800, 0, 0], [1, 0, 0])).toBe(true); // sun side
    expect(isSatelliteSunlit([-6800, 0, 0], [1, 0, 0])).toBe(false); // behind Earth umbra
    expect(isSatelliteSunlit([-6800, 6800, 0], [1, 0, 0])).toBe(true); // clear of shadow cylinder
  });

  it('generates sky trajectory arcs and finds an upcoming pass for ISS', () => {
    const iss = prepareSatellites(payload.satellites.filter(s => s.norad === 25544))[0];
    const start = new Date(payload.updatedAt);
    const track = computeSatelliteTrack(iss, start, beijing, 4, 8, 30);
    expect(track.length).toBeGreaterThan(20);
    const pass = predictNextSatellitePass(iss, start, beijing, 48, 5);
    expect(pass).toBeTruthy();
    expect(pass!.maxAlt).toBeGreaterThan(5);
    expect(pass!.setTime.getTime()).toBeGreaterThan(pass!.riseTime.getTime());
  });
});
