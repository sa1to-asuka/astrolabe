import type { ImageAsset } from './types';

export interface CameraSensorPreset {
  id: string;
  name: string;
  sensorWidthMm: number;
  sensorHeightMm: number;
  resWidth: number;
  resHeight: number;
  cropFactor: number;
}

export const CAMERA_SENSORS: CameraSensorPreset[] = [
  { id: 'nikon-z30', name: 'Nikon Z30 / Z50 / Zfc (APS-C 21MP)', sensorWidthMm: 23.5, sensorHeightMm: 15.7, resWidth: 5568, resHeight: 3712, cropFactor: 1.5 },
  { id: 'nikon-z6ii', name: 'Nikon Z6 II / Zf (FF 24MP)', sensorWidthMm: 35.9, sensorHeightMm: 23.9, resWidth: 6048, resHeight: 4024, cropFactor: 1.0 },
  { id: 'nikon-z8', name: 'Nikon Z8 / Z9 (FF 45MP)', sensorWidthMm: 35.9, sensorHeightMm: 23.9, resWidth: 8256, resHeight: 5504, cropFactor: 1.0 },
  { id: 'sony-a6400', name: 'Sony A6400 / A6600 (APS-C 24MP)', sensorWidthMm: 23.5, sensorHeightMm: 15.6, resWidth: 6000, resHeight: 4000, cropFactor: 1.5 },
  { id: 'sony-a6700', name: 'Sony A6700 (APS-C 26MP)', sensorWidthMm: 23.3, sensorHeightMm: 15.5, resWidth: 6192, resHeight: 4128, cropFactor: 1.5 },
  { id: 'sony-a7m4', name: 'Sony A7 IV (FF 33MP)', sensorWidthMm: 35.9, sensorHeightMm: 23.9, resWidth: 7008, resHeight: 4672, cropFactor: 1.0 },
  { id: 'sony-a7s3', name: 'Sony A7S III (FF 12MP)', sensorWidthMm: 35.6, sensorHeightMm: 23.8, resWidth: 4240, resHeight: 2832, cropFactor: 1.0 },
  { id: 'canon-r7', name: 'Canon EOS R7 (APS-C 32MP)', sensorWidthMm: 22.3, sensorHeightMm: 14.8, resWidth: 6960, resHeight: 4640, cropFactor: 1.6 },
  { id: 'canon-r6ii', name: 'Canon EOS R6 II (FF 24MP)', sensorWidthMm: 36.0, sensorHeightMm: 24.0, resWidth: 6000, resHeight: 4000, cropFactor: 1.0 },
  { id: 'fuji-xt5', name: 'Fujifilm X-T5 (APS-C 40MP)', sensorWidthMm: 23.5, sensorHeightMm: 15.6, resWidth: 7728, resHeight: 5152, cropFactor: 1.5 },
  { id: 'm43-20', name: 'M4/3 通用 (20MP)', sensorWidthMm: 17.3, sensorHeightMm: 13.0, resWidth: 5184, resHeight: 3888, cropFactor: 2.0 },
  { id: 'generic-ff', name: '全画幅通用 (24MP)', sensorWidthMm: 36.0, sensorHeightMm: 24.0, resWidth: 6000, resHeight: 4000, cropFactor: 1.0 }
];

export interface NpfResult {
  npfStrictSec: number;
  npfDec30Sec: number;
  npfDec60Sec: number;
  rule500Sec: number;
  rule300Sec: number;
  pixelPitchUm: number;
}

export function calculateNpfExposure(
  focalMm: number,
  aperture: number,
  pixelPitchUm: number,
  declinationDeg = 0
): NpfResult {
  const f = Math.max(4, focalMm);
  const n = Math.max(0.95, aperture);
  const p = Math.max(0.8, pixelPitchUm);
  const base = (35 * n + 30 * p) / f;
  const atDec = (d: number) => {
    const cosD = Math.max(0.15, Math.cos((d * Math.PI) / 180));
    return base / cosD;
  };
  return {
    npfStrictSec: Number(atDec(declinationDeg).toFixed(1)),
    npfDec30Sec: Number(atDec(30).toFixed(1)),
    npfDec60Sec: Number(atDec(60).toFixed(1)),
    rule500Sec: Number((500 / f).toFixed(1)),
    rule300Sec: Number((300 / f).toFixed(1)),
    pixelPitchUm: Number(p.toFixed(2))
  };
}

export interface FovResult {
  widthDeg: number;
  heightDeg: number;
  diagDeg: number;
  arcsecPerPx: number;
}

export function calculateFov(
  focalMm: number,
  sensorW: number,
  sensorH: number,
  resW: number,
  resH: number
): FovResult {
  const f = Math.max(4, focalMm);
  const widthDeg = (2 * Math.atan(sensorW / (2 * f)) * 180) / Math.PI;
  const heightDeg = (2 * Math.atan(sensorH / (2 * f)) * 180) / Math.PI;
  const diagDeg = Math.hypot(widthDeg, heightDeg);
  const pixelPitchUm = (sensorW * 1000) / Math.max(1, resW);
  const arcsecPerPx = (206.265 * pixelPitchUm) / f;
  return {
    widthDeg: Number(widthDeg.toFixed(2)),
    heightDeg: Number(heightDeg.toFixed(2)),
    diagDeg: Number(diagDeg.toFixed(2)),
    arcsecPerPx: Number(arcsecPerPx.toFixed(2))
  };
}

export interface SessionSummaryReport {
  count: number;
  totalExposureSec: number;
  totalFormatted: string;
  byFocal: [string, number][];
  byIso: [string, number][];
  dateSpan: string;
  markdown: string;
}

function formatTotalDuration(sec: number): string {
  if (sec < 60) return `${sec.toFixed(0)} 秒`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m} 分 ${s} 秒`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return `${h} 小时 ${rm} 分`;
}

export function summarizeSessionExif(assets: ImageAsset[]): SessionSummaryReport {
  let totalSec = 0;
  const focalMap = new Map<string, number>();
  const isoMap = new Map<string, number>();
  const dates: string[] = [];

  for (const a of assets) {
    const c = a.camera;
    if (!c) continue;
    if (c.exposureSeconds) totalSec += c.exposureSeconds;
    if (c.focalLengthMm) {
      const k = `${Math.round(c.focalLengthMm)}mm`;
      focalMap.set(k, (focalMap.get(k) ?? 0) + 1);
    }
    if (c.iso) {
      const k = `ISO ${c.iso}`;
      isoMap.set(k, (isoMap.get(k) ?? 0) + 1);
    }
    if (c.capturedAt) dates.push(c.capturedAt);
  }
  dates.sort();
  const byFocal = [...focalMap.entries()].sort((a, b) => b[1] - a[1]);
  const byIso = [...isoMap.entries()].sort((a, b) => b[1] - a[1]);
  const dateSpan = dates.length >= 2
    ? `${dates[0].replace('T', ' ')} → ${dates[dates.length - 1].replace('T', ' ')}`
    : dates[0]?.replace('T', ' ') ?? '无 EXIF 时间记录';
  const totalFormatted = formatTotalDuration(totalSec);

  const mdLines = [
    `## Astrolabe 拍摄夜报告`,
    `- **照片总数**：${assets.length} 张`,
    `- **累计曝光**：${totalFormatted} (${totalSec.toFixed(1)}s)`,
    `- **时间跨度**：${dateSpan}`,
    `- **焦段分布**：${byFocal.map(([k, v]) => `${k} (${v})`).join(' · ') || '—'}`,
    `- **ISO 分布**：${byIso.map(([k, v]) => `${k} (${v})`).join(' · ') || '—'}`
  ];

  return {
    count: assets.length,
    totalExposureSec: Number(totalSec.toFixed(1)),
    totalFormatted,
    byFocal,
    byIso,
    dateSpan,
    markdown: mdLines.join('\n')
  };
}
