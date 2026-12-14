import deepSkyData from './data/deep-sky.json';
import seasonalData from './data/seasonal-asterisms.json';
import chineseData from './data/chinese-asterisms.json';
import { projectCatalogPoint, projectSkyPoint } from './sky';
import type {
  AnnotationSettings,
  CatalogAlignmentAnchor,
  ChineseAsterism,
  ChineseAsterismStar,
  DeepSkyCatalogObject,
  PixelPoint,
  ProjectedChineseAsterism,
  ProjectedDeepSky,
  ProjectedSeasonalPattern,
  ProjectedSeasonalStar,
  SeasonalPattern,
  SeasonalStar,
  WcsSolution
} from './types';

interface DeepSkyFile {
  objects: DeepSkyCatalogObject[];
}

interface SeasonalFile {
  patterns: (Omit<SeasonalPattern, 'lines'> & { lines: number[][] })[];
}

interface ChineseAsterismFile {
  nodes: ChineseAsterismStar[];
  asterisms: ChineseAsterism[];
}

export interface DeepSkyProjectionOptions {
  settings: AnnotationSettings;
  focalLength?: number | null;
  catalogAnchors?: CatalogAlignmentAnchor[];
}

const deepSkyObjects: DeepSkyCatalogObject[] = (deepSkyData as DeepSkyFile).objects;
const seasonalPatterns: SeasonalPattern[] = (seasonalData as SeasonalFile).patterns.map(pattern => ({
  ...pattern,
  lines: pattern.lines.flatMap(line =>
    line.length >= 2 ? [[line[0], line[1]] as [number, number]] : []
  )
}));
const chineseFile = chineseData as ChineseAsterismFile;
const chineseStarsByHip = new Map(chineseFile.nodes.map(star => [star.hip, star]));
const rad = Math.PI / 180;

export function isDeepSkyCatalogReady(): boolean {
  return deepSkyObjects.length > 0;
}

export function loadDeepSkyCatalog(): Promise<void> {
  return Promise.resolve();
}

const invalidDeepSkyTypes = new Set(['Dup', 'NonEx', '*', '**', 'Nova']);
const greek: Record<string, string> = {
  Alp: 'α', Bet: 'β', Gam: 'γ', Del: 'δ', Eps: 'ε', Zet: 'ζ', Eta: 'η', The: 'θ',
  Iot: 'ι', Kap: 'κ', Lam: 'λ', Mu: 'μ', Nu: 'ν', Xi: 'ξ', Omi: 'ο', Pi: 'π',
  Rho: 'ρ', Sig: 'σ', Tau: 'τ', Ups: 'υ', Phi: 'φ', Chi: 'χ', Psi: 'ψ', Ome: 'ω'
};

const deepSkyChineseNames: Record<string, string> = {
  'andromeda galaxy': '仙女座星系',
  'bodes galaxy': '波德星系',
  'cigar galaxy': '雪茄星系',
  'crab nebula': '蟹状星云',
  'dumbbell nebula': '哑铃星云',
  'eagle nebula': '鹰状星云',
  'flame nebula': '火焰星云',
  'great orion nebula': '猎户座大星云',
  'hercules cluster': '武仙座球状星团',
  'horseshoe cluster': '马蹄星团',
  'hyades': '毕星团',
  'lagoon nebula': '礁湖星云',
  'north america nebula': '北美洲星云',
  'omega nebula': '欧米伽星云',
  'orion nebula': '猎户座大星云',
  'pileades': '昴星团',
  'pleiades': '昴星团',
  'ring nebula': '环状星云',
  'sombrero galaxy': '草帽星系',
  'sunflower galaxy': '向日葵星系',
  'trifid nebula': '三叶星云',
  'veil nebula': '面纱星云',
  'whirlpool galaxy': '涡状星系',
  'wild duck cluster': '野鸭星团'
};

const deepSkyTypeNames: Record<string, string> = {
  G: '星系', GPair: '星系对', GTrpl: '三重星系', GGroup: '星系群',
  OCl: '疏散星团', GCl: '球状星团', 'Cl+N': '星团与星云', '*Ass': '星协',
  PN: '行星状星云', HII: '电离氢区', Neb: '星云', RfN: '反射星云',
  EmN: '发射星云', SNR: '超新星遗迹'
};

function catalogCode(alias: string): string {
  const compact = alias.toUpperCase().replace(/\s+/g, '');
  let match = compact.match(/^M(\d{1,3})$/);
  if (match) return `M${Number(match[1])}`;
  match = compact.match(/^C(\d{1,3})$/);
  if (match) return `C${Number(match[1])}`;
  match = compact.match(/^MEL(\d{1,3})$/);
  if (match) return `Melotte ${Number(match[1])}`;
  match = compact.match(/^NGC(\d{1,5})$/);
  if (match) return `NGC ${Number(match[1])}`;
  match = compact.match(/^IC(\d{1,5})$/);
  if (match) return `IC ${Number(match[1])}`;
  return alias;
}

function preferredLabel(object: DeepSkyCatalogObject): string {
  const codes = object.aliases.map(catalogCode);
  return codes.find(code => code.startsWith('M')) ??
    codes.find(code => /^C\d/.test(code)) ??
    codes.find(code => code.startsWith('Melotte')) ??
    codes.find(code => code.startsWith('NGC')) ??
    codes.find(code => code.startsWith('IC')) ??
    catalogCode(object.name);
}

function chineseCommonName(object: DeepSkyCatalogObject): string {
  for (const name of object.commonNames) {
    const translated = deepSkyChineseNames[name.toLowerCase()];
    if (translated) return translated;
  }
  return '';
}

function isProminent(object: DeepSkyCatalogObject): boolean {
  if (invalidDeepSkyTypes.has(object.type)) return false;
  if (object.magnitude !== null && object.magnitude <= 6.5) return true;
  return object.commonNames.length > 0 && (object.majorAxis ?? 0) >= 45;
}

function sizeLimit(focalLength: number, catalog: string): number {
  if (catalog === 'ngcIc') {
    if (focalLength >= 400) return 14.8;
    if (focalLength >= 200) return 13.2;
    if (focalLength >= 140) return 12;
    return 10.8;
  }
  if (catalog === 'melotte') return 11;
  if (catalog === 'caldwell') return 12.2;
  return 12.5;
}

function selectedCatalog(
  object: DeepSkyCatalogObject,
  settings: AnnotationSettings,
  focalLength: number
): { catalog: string; bright: boolean } | null {
  const bright = settings.brightDeepSky && isProminent(object);
  const candidates = [
    ['messier', 30],
    ['caldwell', 30],
    ['melotte', 30],
    ['ngcIc', 100]
  ] as const;
  for (const [catalog, minimumFocal] of candidates) {
    if (!settings[catalog] || focalLength <= minimumFocal || !object.catalogs.includes(catalog)) continue;
    if (invalidDeepSkyTypes.has(object.type)) return null;
    const magnitude = object.magnitude ?? Infinity;
    const majorAxis = object.majorAxis ?? 0;
    if (magnitude <= sizeLimit(focalLength, catalog)) return { catalog, bright };
    if (catalog !== 'ngcIc' && majorAxis >= (focalLength > 100 ? 4 : 12)) return { catalog, bright };
    if (catalog === 'ngcIc' && majorAxis >= (focalLength >= 300 ? 2.5 : 8)) return { catalog, bright };
  }
  return bright ? { catalog: 'bright', bright } : null;
}

function pixelScaleArcsec(wcs: WcsSolution): number {
  const [[cd11, cd12], [cd21, cd22]] = wcs.cd;
  const x = Math.hypot(cd11, cd21) * 3600;
  const y = Math.hypot(cd12, cd22) * 3600;
  return Math.max(.01, (x + y) / 2);
}

function insideFrame(point: PixelPoint, wcs: WcsSolution, margin = 0): boolean {
  return point.x >= -margin && point.y >= -margin &&
    point.x <= wcs.width + margin && point.y <= wcs.height + margin;
}

export function projectDeepSky(
  wcs: WcsSolution,
  options: DeepSkyProjectionOptions
): ProjectedDeepSky[] {
  if (!isDeepSkyCatalogReady()) return [];
  const focalLength = options.focalLength ?? 0;
  const anchors = options.catalogAnchors ?? [];
  const pixelScale = pixelScaleArcsec(wcs);
  const projected: ProjectedDeepSky[] = [];

  for (const object of deepSkyObjects) {
    const selection = selectedCatalog(object, options.settings, focalLength);
    if (!selection) continue;
    const point = projectSkyPoint(wcs, object.ra, object.dec, anchors);
    if (!point || !insideFrame(point, wcs, 40)) continue;
    const label = preferredLabel(object);
    const chineseName = chineseCommonName(object);
    const typeName = deepSkyTypeNames[object.type] ?? object.type;
    projected.push({
      ...object,
      ...point,
      label: chineseName ? `${label} · ${chineseName}` : label,
      detail: [
        typeName,
        object.magnitude === null ? '' : `${object.magnitude.toFixed(1)} 等`,
        object.majorAxis === null ? '' : `${object.majorAxis.toFixed(1)}′`
      ].filter(Boolean).join(' · '),
      preferredCatalog: selection.catalog,
      angularScalePx: object.majorAxis === null ? 0 : object.majorAxis * 60 / pixelScale
    });
  }

  projected.sort((a, b) => {
    const rank = (value: ProjectedDeepSky) => value.preferredCatalog === 'bright' ? 0 :
      value.preferredCatalog === 'messier' ? 1 :
      value.preferredCatalog === 'caldwell' ? 2 :
      value.preferredCatalog === 'melotte' ? 3 : 4;
    return rank(a) - rank(b) ||
      (a.magnitude ?? 20) - (b.magnitude ?? 20) ||
      (b.majorAxis ?? 0) - (a.majorAxis ?? 0);
  });
  return projected.slice(0, focalLength >= 100 ? 240 : 140);
}

function starLabel(star: SeasonalStar): string {
  const [base, suffix] = star.bayer.split('-');
  const designation = base ? `${greek[base] ?? base}${suffix ?? ''} ${star.constellation}`.trim() : '';
  return star.chineseName || star.properName || designation;
}

export function projectSeasonalPatterns(
  wcs: WcsSolution,
  catalogAnchors: CatalogAlignmentAnchor[] = []
): ProjectedSeasonalPattern[] {
  return seasonalPatterns.flatMap(pattern => {
    const nodesById = new Map<number, ProjectedSeasonalStar>();
    const nodes = pattern.nodes.flatMap(star => {
      const point = projectCatalogPoint(wcs, star.ra, star.dec, catalogAnchors);
      if (!point || !insideFrame(point, wcs, 80)) return [];
      const node: ProjectedSeasonalStar = {
        ...star,
        ...point,
        label: starLabel(star),
        measured: catalogAnchors.some(anchor =>
          Math.abs(anchor.ra - star.ra) < 1e-5 && Math.abs(anchor.dec - star.dec) < 1e-5
        )
      };
      nodesById.set(star.hip, node);
      return [node];
    });
    const segments: [PixelPoint, PixelPoint][] = [];
    let visibleSegments = 0;
    for (const [firstHip, secondHip] of pattern.lines) {
      const first = nodesById.get(firstHip);
      const second = nodesById.get(secondHip);
      if (!first || !second) continue;
      segments.push([{ x: first.x, y: first.y }, { x: second.x, y: second.y }]);
      if (insideFrame(first, wcs) || insideFrame(second, wcs)) visibleSegments++;
    }
    if (!nodes.length || !visibleSegments) return [];
    const projectedLabel = projectSkyPoint(wcs, pattern.ra, pattern.dec, catalogAnchors);
    const visibleNodes = nodes.filter(node => insideFrame(node, wcs));
    const label = projectedLabel && insideFrame(projectedLabel, wcs)
      ? projectedLabel
      : {
          x: visibleNodes.reduce((sum, node) => sum + node.x, 0) / Math.max(1, visibleNodes.length),
          y: visibleNodes.reduce((sum, node) => sum + node.y, 0) / Math.max(1, visibleNodes.length)
        };
    return [{
      id: pattern.id,
      name: pattern.name,
      season: pattern.season,
      segments,
      nodes,
      label,
      visibleFraction: visibleSegments / pattern.lines.length
    }];
  });
}

function interpolateSky(
  first: [number, number],
  second: [number, number],
  t: number
): [number, number] {
  const vector = ([ra, dec]: [number, number]) => [
    Math.cos(dec * rad) * Math.cos(ra * rad),
    Math.cos(dec * rad) * Math.sin(ra * rad),
    Math.sin(dec * rad)
  ];
  const a = vector(first), b = vector(second);
  const angle = Math.acos(Math.max(-1, Math.min(1,
    a.reduce((sum, value, index) => sum + value * b[index], 0)
  )));
  if (angle < 1e-9) return first;
  const v = a.map((value, index) =>
    (value * Math.sin((1 - t) * angle) + b[index] * Math.sin(t * angle)) / Math.sin(angle)
  );
  return [
    Math.atan2(v[1], v[0]) / rad,
    Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad
  ];
}

/**
 * Projects the compact offline Three Enclosures and Twenty-Eight Mansions
 * catalogue. Each HIP endpoint is identity matched against the same measured
 * anchors as the western figures, while intermediate samples follow the WCS
 * and smooth residual field.
 */
export function projectChineseAsterisms(
  wcs: WcsSolution,
  catalogAnchors: CatalogAlignmentAnchor[] = []
): ProjectedChineseAsterism[] {
  return chineseFile.asterisms.flatMap(asterism => {
    const nodeByHip = new Map<number, ReturnType<typeof projectCatalogPoint> & ChineseAsterismStar>();
    for (const hip of asterism.lines.flat()) {
      if (nodeByHip.has(hip)) continue;
      const star = chineseStarsByHip.get(hip);
      if (!star) continue;
      const point = projectCatalogPoint(wcs, star.ra, star.dec, catalogAnchors);
      if (!point || !insideFrame(point, wcs, 60)) continue;
      nodeByHip.set(hip, { ...star, ...point });
    }
    if (!nodeByHip.size) return [];

    const paths: PixelPoint[][] = [];
    let visibleSamples = 0;
    let totalSamples = 0;
    for (const line of asterism.lines) {
      const path: PixelPoint[] = [];
      for (let index = 0; index < line.length - 1; index++) {
        const start = nodeByHip.get(line[index]);
        const end = nodeByHip.get(line[index + 1]);
        if (!start || !end) continue;
        const startSky: [number, number] = [start.ra, start.dec];
        const endSky: [number, number] = [end.ra, end.dec];
        const angular = Math.acos(Math.max(-1, Math.min(1,
          Math.sin(start.dec * rad) * Math.sin(end.dec * rad) +
          Math.cos(start.dec * rad) * Math.cos(end.dec * rad) *
            Math.cos((start.ra - end.ra) * rad)
        ))) / rad;
        const samples = Math.max(2, Math.ceil(angular / .55));
        for (let sample = 0; sample <= samples; sample++) {
          const t = sample / samples;
          const projected = sample === 0
            ? start
            : sample === samples
              ? end
              : projectSkyPoint(wcs, ...interpolateSky(startSky, endSky, t), catalogAnchors);
          totalSamples++;
          if (!projected) continue;
          path.push(projected);
          if (insideFrame(projected, wcs)) visibleSamples++;
        }
      }
      if (path.length >= 2) paths.push(path);
    }
    const nodes = [...nodeByHip.entries()].map(([hip, node]) => ({
      ...node,
      hip
    }));
    const visibleNodes = nodes.filter(node => insideFrame(node, wcs));
    if (!paths.length || !visibleNodes.length) return [];
    const projectedLabel = projectSkyPoint(wcs, asterism.labelRa, asterism.labelDec, catalogAnchors);
    const label = projectedLabel && insideFrame(projectedLabel, wcs)
      ? projectedLabel
      : {
          x: visibleNodes.reduce((sum, node) => sum + node.x, 0) / visibleNodes.length,
          y: visibleNodes.reduce((sum, node) => sum + node.y, 0) / visibleNodes.length
        };
    return [{
      id: asterism.id,
      name: asterism.name,
      englishName: asterism.englishName,
      group: asterism.group,
      paths,
      nodes,
      label,
      visibleFraction: visibleSamples / Math.max(1, totalSamples)
    }];
  });
}
