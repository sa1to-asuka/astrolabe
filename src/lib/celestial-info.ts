import type {
  ProjectedConstellation,
  ProjectedDeepSky,
  ProjectedPlanet,
  ProjectedStar
} from './types';

export interface CelestialCardInfo {
  kind: 'star' | 'dso' | 'constellation' | 'planet';
  title: string;
  subtitle: string;
  badge: string;
  raDeg?: number;
  decDeg?: number;
  fields: { label: string; value: string }[];
  note: string;
}

const DSO_TYPE_ZH: Record<string, string> = {
  G: '星系',
  GPair: '星系对',
  GTrpl: '三重星系',
  GGroup: '星系群',
  GCl: '球状星团',
  OCl: '疏散星团',
  '*Ass': '星协',
  Cl: '星团',
  HII: '发射星云 (H II 区)',
  PN: '行星状星云',
  SNR: '超新星遗迹',
  RfN: '反射星云',
  DrkN: '暗星云',
  Neb: '弥漫星云',
  'Cl+N': '星团与星云',
  '**': '双星',
  '*': '恒星'
};

export function formatRaHms(raDeg: number): string {
  const norm = ((raDeg % 360) + 360) % 360;
  const totalSec = (norm / 15) * 3600;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${s.toFixed(1).padStart(4, '0')}s`;
}

export function formatDecDms(decDeg: number): string {
  const sign = decDeg >= 0 ? '+' : '-';
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  const s = (abs - d - m / 60) * 3600;
  return `${sign}${String(d).padStart(2, '0')}° ${String(m).padStart(2, '0')}′ ${s.toFixed(0).padStart(2, '0')}″`;
}

export function angularSeparationDeg(
  ra1Deg: number,
  dec1Deg: number,
  ra2Deg: number,
  dec2Deg: number
): number {
  const rad = Math.PI / 180;
  const a1 = ra1Deg * rad;
  const d1 = dec1Deg * rad;
  const a2 = ra2Deg * rad;
  const d2 = dec2Deg * rad;
  const cosSep =
    Math.sin(d1) * Math.sin(d2) +
    Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2);
  return Math.acos(Math.max(-1, Math.min(1, cosSep))) / rad;
}

export function formatAngularDistance(deg: number): string {
  if (deg >= 1) return `${deg.toFixed(2)}°`;
  const arcmin = deg * 60;
  if (arcmin >= 1) return `${arcmin.toFixed(1)}′`;
  return `${(arcmin * 60).toFixed(0)}″`;
}

export function buildStarCard(star: ProjectedStar): CelestialCardInfo {
  const fields: { label: string; value: string }[] = [
    { label: '视星等', value: `${star.mag.toFixed(2)} m` },
    { label: '所属星座', value: star.con || '—' },
    { label: '赤经 (J2000)', value: formatRaHms(star.ra) },
    { label: '赤纬 (J2000)', value: formatDecDms(star.dec) }
  ];
  if (star.bayerLabel) fields.unshift({ label: '拜耳编号', value: star.bayerLabel });
  return {
    kind: 'star',
    title: star.chineseName || star.name || star.bayerLabel || '恒星',
    subtitle: [star.name, star.bayer].filter(Boolean).join(' · ') || '亮星星表',
    badge: '恒星',
    raDeg: star.ra,
    decDeg: star.dec,
    fields,
    note: star.mag <= 1.5 ? '一等/超亮导航星，肉眼在城市郊区也极易辨认。' : '可通过双筒或星野长曝光拍摄记录其真实星色。'
  };
}

export function buildDeepSkyCard(dso: ProjectedDeepSky): CelestialCardInfo {
  const typeZh = DSO_TYPE_ZH[dso.type] ?? dso.type;
  const fields: { label: string; value: string }[] = [
    { label: '分类', value: typeZh },
    { label: '所属星座', value: dso.constellation || '—' },
    { label: '赤经 (J2000)', value: formatRaHms(dso.ra) },
    { label: '赤纬 (J2000)', value: formatDecDms(dso.dec) }
  ];
  if (dso.magnitude !== null) fields.splice(1, 0, { label: '视星等', value: `${dso.magnitude.toFixed(2)} m` });
  if (dso.majorAxis !== null) {
    const size = dso.minorAxis ? `${dso.majorAxis.toFixed(1)}′ × ${dso.minorAxis.toFixed(1)}′` : `${dso.majorAxis.toFixed(1)}′`;
    fields.push({ label: '视角尺寸', value: size });
  }
  if (dso.surfaceBrightness !== null) {
    fields.push({ label: '面亮度', value: `${dso.surfaceBrightness.toFixed(1)} mag/arcsec²` });
  }
  return {
    kind: 'dso',
    title: dso.label || dso.name,
    subtitle: dso.commonNames.join(' / ') || dso.aliases.slice(0, 3).join(', ') || dso.name,
    badge: typeZh,
    raDeg: dso.ra,
    decDeg: dso.dec,
    fields,
    note: dso.aliases.length > 1 ? `别名：${dso.aliases.slice(0, 5).join(' · ')}` : '源自本地离线 OpenNGC 天体表。'
  };
}

export function buildConstellationCard(con: ProjectedConstellation): CelestialCardInfo {
  return {
    kind: 'constellation',
    title: con.name,
    subtitle: `${con.latin} (${con.id})`,
    badge: 'IAU 星座',
    fields: [
      { label: '缩写', value: con.id },
      { label: '实测主星', value: `${con.measuredNodes} / ${con.totalNodes}` },
      { label: '入画比例', value: `${Math.round(con.visibleFraction * 100)}%` }
    ],
    note: '已通过本地 Astrometry.net 与全幅亮星星表联合精修对齐。'
  };
}

export function buildPlanetCard(planet: ProjectedPlanet): CelestialCardInfo {
  return {
    kind: 'planet',
    title: planet.name,
    subtitle: `${planet.englishName} ${planet.symbol}`,
    badge: '太阳系行星',
    raDeg: planet.ra,
    decDeg: planet.dec,
    fields: [
      { label: '赤经 (J2000)', value: formatRaHms(planet.ra) },
      { label: '赤纬 (J2000)', value: formatDecDms(planet.dec) }
    ],
    note: '位置根据照片 EXIF 拍摄时间离线解算。'
  };
}
