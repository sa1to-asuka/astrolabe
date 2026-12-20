import type {
  AnnotationSettings,
  AnnotationStyle,
  CustomSkyPin,
  DetectedStar,
  ImageAsset,
  PosterFrameOptions,
  ProjectedChineseAsterism,
  ProjectedConstellation,
  ProjectedDeepSky,
  ProjectedPlanet,
  ProjectedSeasonalPattern,
  ProjectedStar,
  SolveResult
} from './types';
import type { GridLine, ReferenceCurvesResult } from './sky-grid';
import { placeStarLabel, type LabelBox, type LabelPlacement } from './label-layout';

/** Export and viewport share original raster coordinates and annotation sizes. */
export async function renderAnnotatedPng(
  url: string,
  asset: ImageAsset,
  layers: ProjectedConstellation[],
  style: AnnotationStyle,
  settings: AnnotationSettings,
  skyFraction: number,
  brightStars: ProjectedStar[] = [],
  detectedStars: DetectedStar[] = [],
  deepSky: ProjectedDeepSky[] = [],
  seasonalPatterns: ProjectedSeasonalPattern[] = [],
  planets: ProjectedPlanet[] = [],
  chineseAsterisms: ProjectedChineseAsterism[] = [],
  extras?: {
    gridLines?: GridLine[];
    referenceCurves?: ReferenceCurvesResult | null;
    customPins?: CustomSkyPin[];
    poster?: PosterFrameOptions;
    fovLabel?: string;
  }
): Promise<string> {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = url;
  await image.decode();

  const canvas = document.createElement('canvas');
  canvas.width = asset.width;
  canvas.height = asset.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建导出画布');

  ctx.drawImage(image, 0, 0, asset.width, asset.height);
  const scale = Math.max(1, asset.width / 1440);
  const skyHeight = asset.height * skyFraction;
  const lineWidth = style.lineWidth * scale;
  const nodeRadius = 2.8 * scale;
  const labelGap = 7 * scale;
  const constellationFont = style.fontSize * scale;
  const starFont = 13.5 * scale;
  const objectFont = Math.max(10.5 * scale, 12);
  const seasonalFont = Math.max(12 * scale, 14);
  const chineseFont = Math.max(12.5 * scale, 14);
  const planetFont = Math.max(13 * scale, 15);
  const chineseLabelMagnitude = asset.width >= 4000 ? 5.15 : asset.width >= 2500 ? 4.8 : 4.45;
  const designationLabelMagnitude = asset.width >= 4000
    ? 6.0
    : asset.width >= 2500 ? 5.5 : 4.9;
  const constellationVertexKeys = new Set(layers.flatMap(constellation =>
    constellation.nodes.flatMap(node =>
      node.ra === undefined || node.dec === undefined ? [] : [`${node.ra}:${node.dec}`]
    )
  ));
  const constellationNodeByKey = new Map(layers.flatMap(constellation =>
    constellation.nodes.flatMap(node =>
      node.ra === undefined || node.dec === undefined || !node.measured
        ? []
        : [[`${node.ra}:${node.dec}`, node] as const]
    )
  ));
  const starPosition = (star: ProjectedStar) =>
    constellationNodeByKey.get(`${star.ra}:${star.dec}`) ?? star;
  const pathBinding = (constellation: ProjectedConstellation, path: { x: number; y: number }[]) => {
    if (path.length < 2) return 'projected';
    const at = (point: { x: number; y: number }) => constellation.nodes.find(node =>
      Math.hypot(node.x - point.x, node.y - point.y) < .25
    );
    const first = at(path[0])?.measured ?? false;
    const last = at(path[path.length - 1])?.measured ?? false;
    return first && last ? 'measured' : first || last ? 'mixed' : 'projected';
  };
  const trimPath = (points: { x: number; y: number }[], gap: number) => {
    if (points.length < 2 || gap <= 0) return points;
    const out = points.map(p => ({ ...p }));
    const first = out[0], next = out[1];
    const d0 = Math.hypot(next.x - first.x, next.y - first.y);
    if (d0 > gap * 2.2) {
      out[0] = { x: first.x + ((next.x - first.x) / d0) * gap, y: first.y + ((next.y - first.y) / d0) * gap };
    }
    const last = out[out.length - 1], prev = out[out.length - 2];
    const d1 = Math.hypot(last.x - prev.x, last.y - prev.y);
    if (d1 > gap * 2.2) {
      out[out.length - 1] = { x: last.x - ((last.x - prev.x) / d1) * gap, y: last.y - ((last.y - prev.y) / d1) * gap };
    }
    return out;
  };
  const chineseStarText = (star: ProjectedStar) => star.chineseName || star.name || '';
  const designationStarText = (star: ProjectedStar) => star.bayerLabel || '';
  const occupiedLabels: LabelBox[] = [];

  const layoutLabel = (
    label: string,
    point: { x: number; y: number },
    font: number,
    gap: number
  ) => {
    ctx.font = `600 ${font}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    const placement = placeStarLabel(
      point,
      ctx.measureText(label).width,
      font,
      gap,
      asset.width,
      skyHeight,
      occupiedLabels
    );
    if (placement) occupiedLabels.push(placement.box);
    return placement;
  };

  const drawPlacedLabel = (
    label: string,
    placement: LabelPlacement,
    font: number,
    colour: string
  ) => {
    ctx.font = `600 ${font}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = placement.anchor;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(4, 9, 15, 0.78)';
    ctx.lineWidth = Math.max(2.4 * scale, 2);
    ctx.globalAlpha = .92;
    ctx.strokeText(label, placement.x, placement.y);
    ctx.fillStyle = colour;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 4 * scale;
    ctx.fillText(label, placement.x, placement.y);
    ctx.shadowBlur = 0;
  };

  // Lay out every object label even when its layer is currently hidden. That
  // keeps bright-star labels in stable slots while display switches change.
  const deepSkyPlacements = new Map<ProjectedDeepSky, LabelPlacement>();
  for (const object of deepSky) {
    if (object.y > skyHeight) continue;
    const placement = layoutLabel(object.label, object, objectFont, 6 * scale);
    if (placement) deepSkyPlacements.set(object, placement);
  }
  const seasonalPlacements = new Map<ProjectedSeasonalPattern, LabelPlacement>();
  for (const pattern of seasonalPatterns) {
    const placement = layoutLabel(
      `${pattern.name} · ${pattern.season}`,
      pattern.label,
      seasonalFont,
      6 * scale
    );
    if (placement) seasonalPlacements.set(pattern, placement);
  }
  const asterismPlacements = new Map<ProjectedChineseAsterism, LabelPlacement>();
  for (const asterism of chineseAsterisms) {
    const placement = layoutLabel(asterism.name, asterism.label, chineseFont, 6 * scale);
    if (placement) asterismPlacements.set(asterism, placement);
  }
  const planetPlacements = new Map<ProjectedPlanet, LabelPlacement>();
  for (const planet of planets) {
    const placement = layoutLabel(planet.label, planet, planetFont, 8 * scale);
    if (placement) planetPlacements.set(planet, placement);
  }

  const chineseCandidates = brightStars
    .filter(star => {
      const key = `${star.ra}:${star.dec}`;
      return chineseStarText(star) && starPosition(star).y <= skyHeight &&
        (star.mag <= chineseLabelMagnitude || constellationVertexKeys.has(key));
    })
    .sort((a, b) => {
      const aVertex = constellationVertexKeys.has(`${a.ra}:${a.dec}`) ? 1 : 0;
      const bVertex = constellationVertexKeys.has(`${b.ra}:${b.dec}`) ? 1 : 0;
      return bVertex - aVertex || a.mag - b.mag;
    });
  const chinesePlacements = new Map<string, LabelPlacement>();
  for (const star of chineseCandidates) {
    const placement = layoutLabel(
      chineseStarText(star),
      starPosition(star),
      starFont,
      labelGap
    );
    if (placement) chinesePlacements.set(`${star.ra}:${star.dec}`, placement);
  }

  // Bayer labels reserve the settled Chinese-name boxes before being laid out.
  // Hiding either text class therefore cannot move or suppress the other one.
  const designationCandidates = brightStars
    .filter(star => {
      const key = `${star.ra}:${star.dec}`;
      return designationStarText(star) && starPosition(star).y <= skyHeight &&
        (star.mag <= designationLabelMagnitude || constellationVertexKeys.has(key));
    })
    .sort((a, b) => {
      const aVertex = constellationVertexKeys.has(`${a.ra}:${a.dec}`) ? 1 : 0;
      const bVertex = constellationVertexKeys.has(`${b.ra}:${b.dec}`) ? 1 : 0;
      return bVertex - aVertex || a.mag - b.mag;
    });
  const designationPlacements = new Map<string, LabelPlacement>();
  for (const star of designationCandidates) {
    const placement = layoutLabel(
      designationStarText(star),
      starPosition(star),
      starFont,
      labelGap
    );
    if (placement) designationPlacements.set(`${star.ra}:${star.dec}`, placement);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, asset.width, skyHeight);
  ctx.clip();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (settings.detectedStars) {
    ctx.strokeStyle = '#c7ecff';
    ctx.lineWidth = Math.max(.55 * scale, .7);
    ctx.globalAlpha = .46;
    ctx.beginPath();
    for (const point of detectedStars) {
      if (point.y > skyHeight) continue;
      const radius = Math.max((.62 + point.intensity * 1.05) * scale, 1);
      ctx.moveTo(point.x - radius, point.y);
      ctx.lineTo(point.x + radius, point.y);
      ctx.moveTo(point.x, point.y - radius);
      ctx.lineTo(point.x, point.y + radius);
    }
    ctx.stroke();
  }

  if (settings.brightDeepSky || settings.messier || settings.caldwell || settings.melotte || settings.ngcIc) {
    ctx.globalAlpha = .82;
    ctx.strokeStyle = style.color;
    ctx.fillStyle = style.color;
    for (const object of deepSky) {
      if (object.y > skyHeight) continue;
      const radius = Math.max(3.2 * scale, Math.min(26 * scale, object.angularScalePx * .24 || 4 * scale));
      ctx.lineWidth = Math.max(.72 * scale, .55);
      ctx.setLineDash([]);
      if (object.type === 'G' || object.type === 'GPair' || object.type === 'GTrpl' || object.type === 'GGroup') {
        ctx.beginPath();
        ctx.ellipse(
          object.x,
          object.y,
          radius,
          Math.max(radius * .58, radius * ((object.minorAxis ?? object.majorAxis ?? 1) / (object.majorAxis ?? 1)) * .65),
          0,
          0,
          Math.PI * 2
        );
        ctx.stroke();
      } else if (object.type === 'OCl' || object.type === 'GCl' || object.type === '*Ass' || object.type === 'Cl+N') {
        ctx.setLineDash([Math.max(2 * scale, 1.5), Math.max(2 * scale, 1.5)]);
        ctx.beginPath();
        ctx.arc(object.x, object.y, radius * .7, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(object.x - radius, object.y);
        ctx.lineTo(object.x + radius, object.y);
        ctx.moveTo(object.x, object.y - radius);
        ctx.lineTo(object.x, object.y + radius);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const placement = deepSkyPlacements.get(object);
      if (placement) drawPlacedLabel(object.label, placement, objectFont, style.color);
    }
    ctx.globalAlpha = 1;
  }

  if (settings.seasonalStars) {
    for (const pattern of seasonalPatterns) {
      ctx.strokeStyle = style.color;
      ctx.lineWidth = Math.max(lineWidth * .82, .7 * scale);
      ctx.setLineDash([Math.max(7 * scale, 5), Math.max(4 * scale, 3)]);
      ctx.globalAlpha = Math.min(.82, style.opacity);
      for (const [first, second] of pattern.segments) {
        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        ctx.lineTo(second.x, second.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const placement = seasonalPlacements.get(pattern);
      if (placement) {
        drawPlacedLabel(
          pattern.name + ' \u00b7 ' + pattern.season,
          placement,
          seasonalFont,
          style.color
        );
      }
    }
    ctx.globalAlpha = 1;
  }

  if (settings.chineseAsterisms) {
    for (const asterism of chineseAsterisms) {
      ctx.strokeStyle = '#e8c67d';
      ctx.lineWidth = Math.max(lineWidth * .85, .85 * scale);
      if (asterism.group === 'enclosure') {
        ctx.setLineDash([Math.max(6 * scale, 4), Math.max(4 * scale, 3)]);
      } else {
        ctx.setLineDash([]);
      }
      ctx.globalAlpha = Math.min(.88, style.opacity + .12) * .78;
      for (const path of asterism.paths) {
        if (path.length < 2) continue;
        ctx.beginPath();
        path.forEach((pt, idx) => (idx ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffe5ad';
      for (const node of asterism.nodes) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, Math.max(2.1 * scale, 1.8), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      const placement = asterismPlacements.get(asterism);
      if (placement) drawPlacedLabel(asterism.name, placement, chineseFont, '#f4d898');
    }
    ctx.globalAlpha = 1;
  }

  if (settings.planets) {
    for (const planet of planets) {
      ctx.globalAlpha = .96;
      ctx.strokeStyle = '#f2ce82';
      ctx.fillStyle = '#f2ce82';
      ctx.lineWidth = Math.max(1.1 * scale, .8);
      ctx.beginPath();
      ctx.arc(planet.x, planet.y, Math.max(3.4 * scale, 3), 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(planet.x - 6 * scale, planet.y);
      ctx.lineTo(planet.x + 6 * scale, planet.y);
      ctx.moveTo(planet.x, planet.y - 6 * scale);
      ctx.lineTo(planet.x, planet.y + 6 * scale);
      ctx.stroke();
      const placement = planetPlacements.get(planet);
      if (placement) drawPlacedLabel(planet.label, placement, planetFont, '#f2ce82');
    }
    ctx.globalAlpha = 1;
  }

  if (settings.constellationFigures) {
    const artworkDraws = await Promise.all(
      layers
        .filter(constellation => constellation.art)
        .map(async constellation => {
          const art = constellation.art!;
          const img = new Image();
          img.src = `constellations/art/${art.file}`;
          try {
            await img.decode();
            return { art, img };
          } catch {
            return null;
          }
        })
    );
    const artAlpha = Math.min(.52, Math.max(.26, style.opacity * .56));
    for (const item of artworkDraws) {
      if (!item) continue;
      const [a, b, c, d, e, f] = item.art.matrix;
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = artAlpha;
      ctx.setTransform(a, b, c, d, e, f);
      ctx.drawImage(item.img, 0, 0, item.art.width, item.art.height);
      ctx.restore();
    }
  }

  for (const constellation of layers) {
    if (settings.constellationLines) {
      const gap = settings.constellationFigures ? nodeRadius * 2.1 : 0;
      for (const path of constellation.paths) {
        const binding = pathBinding(constellation, path);
        const trimmed = trimPath(path, gap);
        ctx.beginPath();
        trimmed.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
        if (binding !== 'measured') {
          ctx.setLineDash(binding === 'mixed'
            ? [Math.max(9 * scale, 6), Math.max(5 * scale, 4)]
            : [Math.max(3 * scale, 2), Math.max(6 * scale, 5)]);
        }
        ctx.strokeStyle = '#040a10';
        ctx.lineWidth = lineWidth * 1.6 + .6;
        ctx.globalAlpha = binding === 'measured' ? .35 : .2;
        ctx.stroke();
        ctx.strokeStyle = style.color;
        ctx.lineWidth = lineWidth * .9;
        ctx.globalAlpha = style.opacity * (binding === 'measured' ? .92 : binding === 'mixed' ? .64 : .36);
        ctx.shadowColor = style.color;
        ctx.shadowBlur = Math.max(.8, .6 * scale);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.setLineDash([]);
      }
    }

    if (settings.constellationFigures) {
      for (const node of constellation.nodes) {
        if (node.measured) {
          ctx.globalAlpha = .78;
          ctx.strokeStyle = style.color;
          ctx.lineWidth = Math.max(.75 * scale, .6);
          ctx.beginPath();
          ctx.arc(node.x, node.y, nodeRadius * 1.45, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.globalAlpha = .58;
          ctx.fillStyle = style.color;
          ctx.beginPath();
          ctx.arc(node.x, node.y, Math.max(1.1 * scale, .85), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    if (settings.constellationNames && constellation.label.y <= skyHeight) {
      ctx.font = `500 ${constellationFont}px "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const labelY = constellation.label.y - 12 * scale;
      ctx.strokeStyle = 'rgba(4, 9, 15, 0.78)';
      ctx.lineWidth = Math.max(2.6 * scale, 2);
      ctx.globalAlpha = .92;
      ctx.strokeText(constellation.name, constellation.label.x, labelY);
      ctx.fillStyle = style.color;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 4 * scale;
      ctx.fillText(constellation.name, constellation.label.x, labelY);
      ctx.shadowBlur = 0;
    }
  }

  if (settings.starChineseNames || settings.starDesignations) {
    for (const star of brightStars) {
      const key = `${star.ra}:${star.dec}`;
      const chinesePlacement = chinesePlacements.get(key);
      const designationPlacement = designationPlacements.get(key);
      if (!chinesePlacement && !designationPlacement) continue;
      const point = starPosition(star);
      const radius = Math.max(1.4, (1.2 + (5.5 - star.mag) * .54) * scale);
      ctx.strokeStyle = style.color;
      ctx.lineWidth = Math.max(.75 * scale, .6);
      ctx.globalAlpha = Math.min(1, style.opacity + (5.5 - star.mag) * .05);
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      if (settings.starChineseNames && chinesePlacement) {
        drawPlacedLabel(chineseStarText(star), chinesePlacement, starFont, style.color);
      }
      if (settings.starDesignations && designationPlacement) {
        drawPlacedLabel(
          designationStarText(star),
          designationPlacement,
          starFont,
          style.color
        );
      }
    }
  }

  ctx.restore();

  // Draw optional equatorial grid, ecliptic, equator, galactic plane & custom pins
  if (extras?.gridLines?.length && settings.equatorialGrid) {
    ctx.save();
    ctx.strokeStyle = 'rgba(140, 184, 204, 0.42)';
    ctx.lineWidth = Math.max(0.7 * scale, 0.8);
    ctx.font = `500 ${Math.max(10 * scale, 11)}px "Segoe UI", sans-serif`;
    ctx.fillStyle = 'rgba(168, 209, 226, 0.78)';
    for (const line of extras.gridLines) {
      ctx.setLineDash(line.axis === 'ra' ? [4 * scale, 4 * scale] : []);
      ctx.beginPath();
      line.points.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      if (line.labelPoint) ctx.fillText(line.label, line.labelPoint.x + 4 * scale, line.labelPoint.y - 4 * scale);
    }
    ctx.restore();
  }
  if (extras?.referenceCurves) {
    ctx.save();
    for (const curve of extras.referenceCurves.curves) {
      const show = curve.id === 'galactic' ? settings.galacticPlane : settings.eclipticEquator;
      if (!show) continue;
      ctx.strokeStyle = curve.color;
      ctx.lineWidth = Math.max(1.25 * scale, 1.4);
      ctx.setLineDash(curve.id === 'equator' ? [6 * scale, 5 * scale] : []);
      for (const seg of curve.paths) {
        ctx.beginPath();
        seg.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
      }
    }
    if (settings.galacticPlane && extras.referenceCurves.galacticCenter) {
      const gc = extras.referenceCurves.galacticCenter;
      ctx.setLineDash([]);
      ctx.strokeStyle = '#d9b4ff';
      ctx.fillStyle = '#e5c8ff';
      ctx.beginPath();
      ctx.arc(gc.x, gc.y, 6 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = `600 ${Math.max(11 * scale, 12)}px "Microsoft YaHei", sans-serif`;
      ctx.fillText('银心 Sgr A*', gc.x + 9 * scale, gc.y + 4 * scale);
    }
    ctx.restore();
  }
  if (extras?.customPins?.length) {
    ctx.save();
    ctx.font = `600 ${Math.max(12 * scale, 13)}px "Microsoft YaHei", sans-serif`;
    for (const pin of extras.customPins) {
      const col = pin.color ?? '#ffd57a';
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, 4.5 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 2.5 * scale;
      ctx.strokeText(pin.text, pin.x + 8 * scale, pin.y + 4 * scale);
      ctx.fillText(pin.text, pin.x + 8 * scale, pin.y + 4 * scale);
    }
    ctx.restore();
  }

  // Optional astronomical poster EXIF frame
  const poster = extras?.poster;
  if (poster?.enabled) {
    const padX = Math.round(asset.width * 0.032);
    const padTop = Math.round(asset.width * 0.032);
    const barH = Math.round(Math.max(asset.height * 0.11, 110 * scale));
    const framed = document.createElement('canvas');
    framed.width = asset.width + padX * 2;
    framed.height = asset.height + padTop + barH;
    const fctx = framed.getContext('2d');
    if (fctx) {
      const dark = poster.theme !== 'light';
      fctx.fillStyle = dark ? '#090c10' : '#f4f1ea';
      fctx.fillRect(0, 0, framed.width, framed.height);
      fctx.drawImage(canvas, padX, padTop);
      fctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)';
      fctx.lineWidth = Math.max(1, scale);
      fctx.strokeRect(padX, padTop, asset.width, asset.height);

      const textMain = dark ? '#eef3f7' : '#1b2026';
      const textSub = dark ? '#92a4b4' : '#5f6b76';
      const baseY = padTop + asset.height + barH * 0.44;
      const titleText = poster.title.trim() || asset.name.replace(/\.[^.]+$/, '');
      fctx.fillStyle = textMain;
      fctx.textAlign = 'left';
      fctx.font = `600 ${Math.round(24 * scale)}px "Microsoft YaHei", "Segoe UI", sans-serif`;
      fctx.fillText(titleText, padX, baseY);

      const subParts: string[] = [];
      if (poster.location.trim()) subParts.push(poster.location.trim());
      if (poster.author.trim()) subParts.push(`© ${poster.author.trim()}`);
      if (asset.camera?.capturedAt) subParts.push(asset.camera.capturedAt.replace('T', ' '));
      fctx.fillStyle = textSub;
      fctx.font = `400 ${Math.round(13.5 * scale)}px "Microsoft YaHei", "Segoe UI", sans-serif`;
      if (subParts.length) fctx.fillText(subParts.join(' · '), padX, baseY + 24 * scale);

      const rightParts: string[] = [];
      if (poster.showExif && asset.camera) {
        const c = asset.camera;
        const cam = [c.make, c.model].filter(Boolean).join(' ');
        if (cam) rightParts.push(cam);
        const exp = c.exposureSeconds ? (c.exposureSeconds >= 1 ? `${c.exposureSeconds}s` : `1/${Math.round(1 / c.exposureSeconds)}s`) : '';
        const params = [
          c.focalLengthMm ? `${Math.round(c.focalLengthMm)}mm` : '',
          c.aperture ? `f/${c.aperture.toFixed(1)}` : '',
          exp,
          c.iso ? `ISO ${c.iso}` : ''
        ].filter(Boolean).join(' · ');
        if (params) rightParts.push(params);
      }
      if (poster.showFov && extras?.fovLabel) rightParts.push(`视场 ${extras.fovLabel}`);
      if (layers.length) rightParts.push(`已标注 ${layers.length} 个星座`);

      fctx.textAlign = 'right';
      fctx.fillStyle = textMain;
      fctx.font = `500 ${Math.round(14.5 * scale)}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      if (rightParts[0]) fctx.fillText(rightParts[0], framed.width - padX, baseY);
      fctx.fillStyle = textSub;
      fctx.font = `400 ${Math.round(12.5 * scale)}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      if (rightParts.slice(1).length) fctx.fillText(rightParts.slice(1).join('  |  '), framed.width - padX, baseY + 24 * scale);

      return framed.toDataURL('image/png');
    }
  }

  return canvas.toDataURL('image/png');
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderAnnotatedSvg(
  asset: ImageAsset,
  layers: ProjectedConstellation[],
  style: AnnotationStyle,
  settings: AnnotationSettings,
  brightStars: ProjectedStar[] = [],
  deepSky: ProjectedDeepSky[] = [],
  customPins: CustomSkyPin[] = []
): string {
  const scale = Math.max(1, asset.width / 1440);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${asset.width} ${asset.height}" width="${asset.width}" height="${asset.height}">`,
    `<rect width="100%" height="100%" fill="#080c12"/>`
  ];
  for (const con of layers) {
    if (settings.constellationLines) {
      for (const path of con.paths) {
        const pts = path.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        parts.push(`<polyline fill="none" stroke="${escXml(style.color)}" stroke-width="${(style.lineWidth * scale).toFixed(2)}" stroke-opacity="${style.opacity.toFixed(2)}" points="${pts}"/>`);
      }
    }
    if (settings.constellationNames) {
      parts.push(`<text x="${con.label.x.toFixed(1)}" y="${(con.label.y - 12 * scale).toFixed(1)}" fill="${escXml(style.color)}" font-family="Microsoft YaHei, sans-serif" font-size="${(style.fontSize * scale).toFixed(1)}" text-anchor="middle">${escXml(con.name)}</text>`);
    }
  }
  if (settings.starChineseNames) {
    for (const s of brightStars.filter(x => x.chineseName && x.mag <= 4.8)) {
      parts.push(`<circle cx="${s.x.toFixed(1)}" cy="${s.y.toFixed(1)}" r="${(2 * scale).toFixed(1)}" fill="${escXml(style.color)}"/>`);
      parts.push(`<text x="${(s.x + 6 * scale).toFixed(1)}" y="${(s.y + 4 * scale).toFixed(1)}" fill="${escXml(style.color)}" font-family="Microsoft YaHei, sans-serif" font-size="${(13 * scale).toFixed(1)}">${escXml(s.chineseName)}</text>`);
    }
  }
  for (const d of deepSky.slice(0, 80)) {
    parts.push(`<text x="${(d.x + 6 * scale).toFixed(1)}" y="${(d.y + 3 * scale).toFixed(1)}" fill="#d8e8f2" font-family="Segoe UI, sans-serif" font-size="${(10.5 * scale).toFixed(1)}">${escXml(d.label)}</text>`);
  }
  for (const p of customPins) {
    parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(4 * scale).toFixed(1)}" fill="${escXml(p.color ?? '#ffd57a')}"/>`);
    parts.push(`<text x="${(p.x + 8 * scale).toFixed(1)}" y="${(p.y + 4 * scale).toFixed(1)}" fill="${escXml(p.color ?? '#ffd57a')}" font-family="Microsoft YaHei, sans-serif" font-size="${(12 * scale).toFixed(1)}">${escXml(p.text)}</text>`);
  }
  parts.push(`</svg>`);
  return parts.join('\n');
}

export function buildSolveJsonExport(
  asset: ImageAsset,
  solution: SolveResult,
  constellations: ProjectedConstellation[],
  deepSky: ProjectedDeepSky[],
  customPins: CustomSkyPin[]
): string {
  return JSON.stringify({
    schema: 'astrolabe-export-v1',
    asset: { name: asset.name, width: asset.width, height: asset.height, camera: asset.camera },
    wcs: solution.wcs,
    quality: solution.quality,
    catalogAlignment: solution.catalogAlignment,
    constellations: constellations.map(c => ({ id: c.id, name: c.name, latin: c.latin, measuredNodes: c.measuredNodes, totalNodes: c.totalNodes })),
    deepSky: deepSky.slice(0, 200).map(d => ({ name: d.name, label: d.label, type: d.type, ra: d.ra, dec: d.dec, mag: d.magnitude })),
    customPins
  }, null, 2);
}
