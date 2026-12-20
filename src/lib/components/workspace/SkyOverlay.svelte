<script lang="ts">
  import type {
    AnnotationSettings, AnnotationStyle, CustomSkyPin, DetectedStar, ImageAsset, JobStage,
    PixelPoint, ProjectedChineseAsterism, ProjectedConstellation, ProjectedDeepSky, ProjectedPlanet,
    ProjectedSeasonalPattern, ProjectedStar, SolveAnchor
  } from '$lib/types';
  import type { GridLine, ReferenceCurvesResult } from '$lib/sky-grid';
  import { buildConstellationCard, buildDeepSkyCard, buildPlanetCard, buildStarCard, type CelestialCardInfo } from '$lib/celestial-info';
  import { placeStarLabel, type LabelBox, type LabelPlacement } from '$lib/label-layout';

  let {
    asset, constellations, brightStars, deepSky = [], seasonalPatterns = [], chineseAsterisms = [], planets = [],
    hidden, selected, style, settings, skyFraction,
    previewStars = [], anchors = [], displayScale = 1, processStage = null,
    gridLines = [], referenceCurves = null, customPins = [], rulerPoints = [], rulerLabel = '',
    oninspect, onpinselect
  }: {
    asset: ImageAsset;
    constellations: ProjectedConstellation[];
    brightStars: ProjectedStar[];
    deepSky?: ProjectedDeepSky[];
    seasonalPatterns?: ProjectedSeasonalPattern[];
    chineseAsterisms?: ProjectedChineseAsterism[];
    planets?: ProjectedPlanet[];
    hidden: string[];
    selected: string;
    style: AnnotationStyle;
    settings: AnnotationSettings;
    skyFraction: number;
    previewStars?: DetectedStar[];
    anchors?: SolveAnchor[];
    displayScale?: number;
    processStage?: JobStage | null;
    gridLines?: GridLine[];
    referenceCurves?: ReferenceCurvesResult | null;
    customPins?: CustomSkyPin[];
    rulerPoints?: PixelPoint[];
    rulerLabel?: string;
    oninspect?: (card: CelestialCardInfo) => void;
    onpinselect?: (pin: CustomSkyPin) => void;
  } = $props();

  const visible = $derived(constellations.filter(constellation => !hidden.includes(constellation.id)));
  const guideAnchors = $derived(
    anchors.filter(anchor => anchor.guideIndex)
      .sort((a, b) => (a.guideIndex ?? 0) - (b.guideIndex ?? 0))
  );
  const calibrationAnchors = $derived(anchors.filter(anchor => !anchor.guideIndex));
  const guideRelations = $derived.by(() => {
    if (guideAnchors.length < 4 || calibrationAnchors.length < 4) return [];
    return calibrationAnchors
      .slice(0, 140)
      .map(anchor => {
        let nearest = guideAnchors[0];
        let nearestDistance = Infinity;
        for (const guide of guideAnchors) {
          const distance = (guide.targetX - anchor.targetX) ** 2 +
            (guide.targetY - anchor.targetY) ** 2;
          if (distance < nearestDistance) {
            nearest = guide;
            nearestDistance = distance;
          }
        }
        return { anchor, guide: nearest };
      });
  });
  const guideDiagonals = $derived(guideAnchors.length === 4
    ? [[guideAnchors[0], guideAnchors[2]], [guideAnchors[1], guideAnchors[3]]]
    : []
  );
  const scale = $derived(Math.max(1, asset.width / 1440));
  const skyHeight = $derived(asset.height * skyFraction);
  const screen = $derived(Math.max(.05, displayScale));
  const lineWidth = $derived(Math.max(style.lineWidth * scale, 1 / screen));
  const underlayWidth = $derived(lineWidth * 2.45 + 1 / screen);
  const nodeRadius = $derived(Math.max(2.8 * scale, 2.15 / screen));
  const nodeHalo = $derived(nodeRadius * 2.15);
  const constellationFont = $derived(Math.max(style.fontSize * scale, 13 / screen));
  const starFont = $derived(Math.max(13.5 * scale, 9.5 / screen));
  const objectFont = $derived(Math.max(10.5 * scale, 8.5 / screen));
  const seasonalFont = $derived(Math.max(12 * scale, 9 / screen));
  const chineseFont = $derived(Math.max(12.5 * scale, 9.5 / screen));
  const planetFont = $derived(Math.max(13 * scale, 9.5 / screen));
  const labelGap = $derived(Math.max(7 * scale, 7 / screen));
  // Keep the fitted wide-field view legible, then reveal fainter Bayer and
  // proper-name labels naturally as the user zooms toward the actual pixels.
  const chineseLabelMagnitude = $derived(
    screen < .24 ? 4.65 : screen < .45 ? 5.15 : 5.75
  );
  const designationLabelMagnitude = $derived(
    screen < .24 ? 4.9 : screen < .45 ? 5.5 : 6.0
  );
  const showStarLayer = $derived(settings.starChineseNames || settings.starDesignations);
  const constellationVertexKeys = $derived(new Set(
    visible.flatMap(constellation => constellation.nodes
      .filter(node => node.ra !== undefined && node.dec !== undefined)
      .map(node => `${node.ra}:${node.dec}`)
    )
  ));
  const constellationNodeByKey = $derived(new Map(
    visible.flatMap(constellation => constellation.nodes
      .filter(node => node.ra !== undefined && node.dec !== undefined && node.measured)
      .map(node => [`${node.ra}:${node.dec}`, node] as const)
    )
  ));
  const processActive = $derived(
    !!processStage && !['complete', 'failed', 'cancelled'].includes(processStage)
  );
  const detectedStarPath = $derived.by(() => previewStars
    .filter(point => point.y <= skyHeight)
    .map(point => {
      const radius = Math.max((.62 + point.intensity * 1.05) * scale, .72 / screen);
      return `M${point.x - radius},${point.y}H${point.x + radius}M${point.x},${point.y - radius}V${point.y + radius}`;
    })
    .join('')
  );
  function chineseStarText(star: ProjectedStar): string {
    return star.chineseName || star.name || '';
  }
  function designationStarText(star: ProjectedStar): string {
    return star.bayerLabel || '';
  }
  function starPosition(star: ProjectedStar) {
    return constellationNodeByKey.get(`${star.ra}:${star.dec}`) ?? star;
  }
  function guideNamePosition(anchor: SolveAnchor) {
    const flip = anchor.targetX > asset.width * .78;
    return {
      x: anchor.targetX + (flip ? -1 : 1) * Math.max(18 * scale, 14 / screen),
      y: anchor.targetY - Math.max(12 * scale, 9 / screen),
      anchor: flip ? 'end' as const : 'start' as const
    };
  }
  function trimPath(points: { x: number; y: number }[], gap: number): { x: number; y: number }[] {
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
  }
  function pathBinding(constellation: ProjectedConstellation, path: { x: number; y: number }[]) {
    if (path.length < 2) return 'projected';
    const at = (point: { x: number; y: number }) => constellation.nodes.find(node =>
      Math.hypot(node.x - point.x, node.y - point.y) < .25
    );
    const first = at(path[0])?.measured ?? false;
    const last = at(path[path.length - 1])?.measured ?? false;
    return first && last ? 'measured' : first || last ? 'mixed' : 'projected';
  }
  function textWidth(text: string, font: number): number {
    return [...text].reduce((width, character) =>
      width + font * (/[\u2e80-\u9fff]/.test(character) ? .94 : .62), 0
    );
  }
  const objectLabels = $derived.by(() => {
    const occupied: LabelBox[] = [];
    const placements = new Map<string, LabelPlacement>();
    const candidates = [
      ...(settings.planets ? planets.map(object => ({
        key: `planet:${object.id}`, label: object.label, point: object,
        font: planetFont, gap: Math.max(8 * scale, 8 / screen)
      })) : []),
      ...(settings.seasonalStars ? seasonalPatterns.map(object => ({
        key: `season:${object.id}`, label: `${object.name} · ${object.season}`,
        point: object.label, font: seasonalFont, gap: Math.max(7 * scale, 7 / screen)
      })) : []),
      ...(settings.chineseAsterisms ? chineseAsterisms.map(object => ({
        key: `chinese:${object.id}`, label: object.name,
        point: object.label, font: chineseFont, gap: Math.max(7 * scale, 7 / screen)
      })) : []),
      ...deepSky.map(object => ({
        key: `deep-sky:${object.name}`, label: object.label, point: object,
        font: objectFont, gap: Math.max(6 * scale, 6 / screen)
      }))
    ];
    for (const candidate of candidates) {
      const placement = placeStarLabel(
        candidate.point,
        textWidth(candidate.label, candidate.font),
        candidate.font,
        candidate.gap,
        asset.width,
        skyHeight,
        occupied
      );
      if (!placement) continue;
      occupied.push(placement.box);
      placements.set(candidate.key, placement);
    }
    return { occupied, placements };
  });
  const chineseStarLabels = $derived.by(() => {
    const occupied = [...objectLabels.occupied];
    const placements = new Map<string, LabelPlacement>();
    const candidates = brightStars
      .filter(star => {
        const key = `${star.ra}:${star.dec}`;
        const point = starPosition(star);
        return chineseStarText(star) && point.y <= skyHeight &&
          (star.mag <= chineseLabelMagnitude || constellationVertexKeys.has(key));
      })
      .sort((a, b) => {
        const aVertex = constellationVertexKeys.has(`${a.ra}:${a.dec}`) ? 1 : 0;
        const bVertex = constellationVertexKeys.has(`${b.ra}:${b.dec}`) ? 1 : 0;
        return bVertex - aVertex || a.mag - b.mag;
      });
    for (const star of candidates) {
      const point = starPosition(star);
      const placement = placeStarLabel(
        point,
        textWidth(chineseStarText(star), starFont),
        starFont,
        labelGap,
        asset.width,
        skyHeight,
        occupied
      );
      if (!placement) continue;
      occupied.push(placement.box);
      placements.set(`${star.ra}:${star.dec}`, placement);
    }
    return placements;
  });
  // Reserve Bayer slots even while that layer is hidden. Toggling either label
  // class then cannot move or hide labels belonging to the other class.
  const designationStarLabels = $derived.by(() => {
    const occupied = [
      ...objectLabels.occupied,
      ...[...chineseStarLabels.values()].map(placement => placement.box)
    ];
    const placements = new Map<string, LabelPlacement>();
    const candidates = brightStars
      .filter(star => {
        const key = `${star.ra}:${star.dec}`;
        const point = starPosition(star);
        return designationStarText(star) && point.y <= skyHeight &&
          (star.mag <= designationLabelMagnitude || constellationVertexKeys.has(key));
      })
      .sort((a, b) => {
        const aVertex = constellationVertexKeys.has(`${a.ra}:${a.dec}`) ? 1 : 0;
        const bVertex = constellationVertexKeys.has(`${b.ra}:${b.dec}`) ? 1 : 0;
        return bVertex - aVertex || a.mag - b.mag;
      });
    for (const star of candidates) {
      const point = starPosition(star);
      const placement = placeStarLabel(
        point,
        textWidth(designationStarText(star), starFont),
        starFont,
        labelGap,
        asset.width,
        skyHeight,
        occupied
      );
      if (!placement) continue;
      occupied.push(placement.box);
      placements.set(`${star.ra}:${star.dec}`, placement);
    }
    return placements;
  });
  const visibleStarKeys = $derived(new Set([
    ...chineseStarLabels.keys(),
    ...designationStarLabels.keys()
  ]));
</script>

<svg class="sky-overlay" viewBox={`0 0 ${asset.width} ${asset.height}`} aria-label="星座、节点和亮星标注层">
  <defs>
    <filter id="label-shadow" x="-30%" y="-50%" width="160%" height="200%">
      <feDropShadow dx="0" dy="1" stdDeviation="3" flood-opacity=".9"/>
    </filter>
    <filter id="line-glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation={Math.max(.7 * scale, .4 / screen)} result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <radialGradient id="node-core">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".98"/>
      <stop offset=".35" stop-color={style.color} stop-opacity=".95"/>
      <stop offset="1" stop-color={style.color} stop-opacity=".12"/>
    </radialGradient>
    <clipPath id="sky-frame"><rect width={asset.width} height={skyHeight}/></clipPath>
  </defs>
  <g clip-path="url(#sky-frame)">
    {#if processActive}
      <g class="process-canvas-layer" data-stage={processStage}>
        <rect width={asset.width} height={skyHeight} fill="#06131b" opacity=".12"/>
        <line
          class="process-scan-line"
          x1="0" y1="0" x2={asset.width} y2="0"
          stroke="#8ee7df"
          stroke-width={Math.max(1.6 * scale, 1 / screen)}
          opacity=".62"
        >
          <animate attributeName="y1" values={`0;${skyHeight};0`} dur="3.8s" repeatCount="indefinite"/>
          <animate attributeName="y2" values={`0;${skyHeight};0`} dur="3.8s" repeatCount="indefinite"/>
        </line>
        <g
          fill="none"
          stroke="#84d8e4"
          stroke-width={Math.max(1.2 * scale, .8 / screen)}
          opacity=".3"
        >
          <path d={`M${asset.width * .035},${skyHeight * .08}v${Math.max(20 * scale, 12)}M${asset.width * .035},${skyHeight * .08}h${Math.max(20 * scale, 12)}`}/>
          <path d={`M${asset.width * .965},${skyHeight * .08}v${Math.max(20 * scale, 12)}M${asset.width * .965},${skyHeight * .08}h-${Math.max(20 * scale, 12)}`}/>
          <path d={`M${asset.width * .035},${skyHeight * .92}v-${Math.max(20 * scale, 12)}M${asset.width * .035},${skyHeight * .92}h${Math.max(20 * scale, 12)}`}/>
          <path d={`M${asset.width * .965},${skyHeight * .92}v-${Math.max(20 * scale, 12)}M${asset.width * .965},${skyHeight * .92}h-${Math.max(20 * scale, 12)}`}/>
        </g>
      </g>
    {/if}

    {#if previewStars.length}
      <g class="detected-stars" data-stage={processStage} opacity={anchors.length ? .2 : .6}>
        <path
          d={detectedStarPath}
          fill="none"
          stroke="#c7ecff"
          stroke-width={Math.max(.55 * scale, .64 / screen)}
          stroke-linecap="round"
        />
      </g>
    {/if}

    {#if deepSky.length && (settings.brightDeepSky || settings.messier || settings.caldwell || settings.melotte || settings.ngcIc)}
      <g class="deep-sky-layer">
        {#each deepSky as object}
          {#if object.y <= skyHeight}
            {@const radius = Math.max(3.2 * scale, Math.min(26 * scale, object.angularScalePx * .24 || 4 * scale))}
            {@const label = objectLabels.placements.get(`deep-sky:${object.name}`)}
            <g class="deep-sky-object" class:galaxy={['G', 'GPair', 'GTrpl', 'GGroup'].includes(object.type)}>
              <title>{object.label} · {object.detail} · {object.constellation}</title>
              {#if ['G', 'GPair', 'GTrpl', 'GGroup'].includes(object.type)}
                <ellipse
                  cx={object.x}
                  cy={object.y}
                  rx={radius}
                  ry={Math.max(radius * .48, radius * ((object.minorAxis ?? object.majorAxis ?? 1) / (object.majorAxis ?? 1)) * .65)}
                  fill={style.color}
                  fill-opacity=".035"
                  stroke={style.color}
                  stroke-width={Math.max(.72 * scale, .55 / screen)}
                  opacity=".78"
                />
              {:else if ['OCl', 'GCl', '*Ass', 'Cl+N'].includes(object.type)}
                <circle
                  cx={object.x} cy={object.y} r={radius * .7}
                  fill={style.color} fill-opacity=".035"
                  stroke={style.color}
                  stroke-width={Math.max(.78 * scale, .58 / screen)}
                  stroke-dasharray={`${Math.max(2.2 * scale, 1.5 / screen)} ${Math.max(2.2 * scale, 1.5 / screen)}`}
                  opacity=".82"
                />
              {:else}
                <path
                  d={`M${object.x - radius},${object.y}H${object.x + radius}M${object.x},${object.y - radius}V${object.y + radius}`}
                  fill="none" stroke={style.color}
                  stroke-width={Math.max(.72 * scale, .54 / screen)}
                  opacity=".75"
                />
              {/if}
              {#if label}
                <g class="deep-sky-label">
                  <text
                    x={label.x} y={label.y}
                    fill={style.color} font-size={objectFont}
                    text-anchor={label.anchor}
                    filter="url(#label-shadow)"
                    opacity=".86"
                  >{object.label}</text>
                </g>
              {/if}
            </g>
          {/if}
        {/each}
      </g>
    {/if}

    {#if settings.seasonalStars}
      <g class="seasonal-layer" opacity={Math.min(.86, style.opacity + .1)}>
        {#each seasonalPatterns as pattern}
          {@const label = objectLabels.placements.get(`season:${pattern.id}`)}
          <g class="seasonal-pattern">
            {#each pattern.segments as segment}
              <line
                x1={segment[0].x} y1={segment[0].y}
                x2={segment[1].x} y2={segment[1].y}
                stroke={style.color}
                stroke-width={Math.max(.95 * scale, .75 / screen)}
                stroke-dasharray={`${Math.max(8 * scale, 5 / screen)} ${Math.max(4 * scale, 3 / screen)}`}
              />
            {/each}
            {#each pattern.nodes as node}
              <circle
                cx={node.x} cy={node.y}
                r={Math.max((node.measured ? 2.5 : 1.65) * scale, 1.55 / screen)}
                fill={node.measured ? '#eafff5' : style.color}
                fill-opacity={node.measured ? .94 : .42}
                stroke={style.color}
                stroke-width={Math.max(.58 * scale, .46 / screen)}
              ><title>{node.label || node.properName} · HIP {node.hip} · {node.magnitude.toFixed(1)} 等</title></circle>
            {/each}
            {#if label}
              <g class="seasonal-label">
                <text
                  x={label.x} y={label.y}
                  fill={style.color} font-size={seasonalFont}
                  text-anchor={label.anchor}
                  filter="url(#label-shadow)"
                  opacity=".88"
                >{pattern.name} · {pattern.season}</text>
              </g>
            {/if}
          </g>
        {/each}
      </g>
    {/if}

    {#if settings.chineseAsterisms && chineseAsterisms.length}
      <g class="chinese-asterism-layer" opacity={Math.min(.88, style.opacity + .12)}>
        {#each chineseAsterisms as asterism}
          {@const label = objectLabels.placements.get(`chinese:${asterism.id}`)}
          <g class="chinese-asterism">
            {#each asterism.paths as path}
              <polyline
                points={path.map(point => `${point.x},${point.y}`).join(' ')}
                fill="none"
                stroke="#e8c67d"
                stroke-width={Math.max(lineWidth * .85, .85 / screen)}
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-dasharray={asterism.group === 'enclosure' ? `${Math.max(6 * scale, 4 / screen)} ${Math.max(4 * scale, 3 / screen)}` : undefined}
                opacity=".78"
              />
            {/each}
            {#each asterism.nodes as node}
              <circle
                cx={node.x} cy={node.y}
                r={Math.max(2.1 * scale, 1.5 / screen)}
                fill="#ffe5ad"
                stroke="#e8c67d"
                stroke-width={Math.max(.55 * scale, .45 / screen)}
                opacity=".85"
              ><title>{asterism.name} · {node.properName || `HIP ${node.hip}`} · {node.magnitude.toFixed(1)} 等</title></circle>
            {/each}
            {#if label}
              <g class="chinese-asterism-label">
                <text
                  x={label.x} y={label.y}
                  fill="#f4d898" font-size={chineseFont}
                  text-anchor={label.anchor}
                  filter="url(#label-shadow)"
                  opacity=".9"
                >{asterism.name}</text>
              </g>
            {/if}
          </g>
        {/each}
      </g>
    {/if}

    {#if settings.planets}
      <g class="planet-layer">
        {#each planets as planet}
          {@const label = objectLabels.placements.get(`planet:${planet.id}`)}
          <g class="planet-marker">
            <title>{planet.name} · {planet.englishName} · RA {planet.ra.toFixed(4)}° · DEC {planet.dec.toFixed(4)}°</title>
            <circle
              cx={planet.x} cy={planet.y}
              r={Math.max(4 * scale, 3 / screen)}
              fill="#f2ce82" fill-opacity=".08"
              stroke="#f2ce82" stroke-width={Math.max(1.05 * scale, .75 / screen)}
            />
            <path
              d={`M${planet.x - Math.max(7 * scale, 5 / screen)},${planet.y}H${planet.x + Math.max(7 * scale, 5 / screen)}M${planet.x},${planet.y - Math.max(7 * scale, 5 / screen)}V${planet.y + Math.max(7 * scale, 5 / screen)}`}
              stroke="#f2ce82" stroke-width={Math.max(.72 * scale, .52 / screen)}
              opacity=".72"
            />
            {#if label}
              <g class="planet-label">
                <text
                  x={label.x} y={label.y}
                  fill="#f4d99f" font-size={planetFont}
                  text-anchor={label.anchor}
                  filter="url(#label-shadow)"
                >{planet.label}</text>
              </g>
            {/if}
          </g>
        {/each}
      </g>
    {/if}

    {#if calibrationAnchors.length}
      <g class="calibration-web" opacity=".58">
        {#each calibrationAnchors as anchor}
          <line
            x1={anchor.x} y1={anchor.y} x2={anchor.targetX} y2={anchor.targetY}
            stroke="#79d5c1"
            stroke-width={Math.max(.55 * scale, .55 / screen)}
            opacity={anchor.inlier ? .22 : .08}
          />
          <circle
            cx={anchor.targetX} cy={anchor.targetY}
            r={Math.max(.8 * scale, .75 / screen)}
            fill={anchor.inlier ? '#91ead2' : 'none'} stroke="#91ead2"
            stroke-width={Math.max(.5 * scale, .45 / screen)} opacity={anchor.inlier ? .48 : .18}
          />
        {/each}
      </g>
    {/if}

    {#if guideAnchors.length}
      <g class="solve-anchors" data-stage={processStage}>
        {#if guideRelations.length}
          <g class="relation-web" opacity=".34">
            {#each guideRelations as relation}
              <line
                x1={relation.guide.targetX}
                y1={relation.guide.targetY}
                x2={relation.anchor.targetX}
                y2={relation.anchor.targetY}
                stroke="#79ddc1"
                stroke-width={Math.max(.38 * scale, .34 / screen)}
                opacity=".12"
              />
            {/each}
          </g>
        {/if}
        {#if guideAnchors.length >= 4}
          {#each guideDiagonals as diagonal}
            <line
              class="anchor-diagonal"
              x1={diagonal[0].targetX}
              y1={diagonal[0].targetY}
              x2={diagonal[1].targetX}
              y2={diagonal[1].targetY}
                stroke="#8ef4dc"
                stroke-width={Math.max(.7 * scale, 1 / screen)}
                stroke-dasharray={`${Math.max(2 * scale, 1.5 / screen)} ${Math.max(7 * scale, 5 / screen)}`}
                opacity=".42"
            />
          {/each}
          <polygon
            class="anchor-quadrilateral"
            points={guideAnchors.map(anchor => `${anchor.targetX},${anchor.targetY}`).join(' ')}
            fill="#79ddc114"
            stroke="#78e0c1"
            stroke-width={Math.max(1.7 * scale, 1.8 / screen)}
            stroke-dasharray={`${Math.max(7 * scale, 5 / screen)} ${Math.max(5 * scale, 4 / screen)}`}
            opacity=".88"
          />
        {/if}
        {#each guideAnchors as anchor, index}
          {@const namePosition = guideNamePosition(anchor)}
          <line
            x1={anchor.x} y1={anchor.y} x2={anchor.targetX} y2={anchor.targetY}
            stroke={anchor.inlier ? '#75e5c1' : '#f2b36f'}
            stroke-width={Math.max((anchor.inlier ? 1.2 : .8) * scale, .7 / screen)}
            opacity={anchor.inlier ? .65 : .24}
          />
          <circle
            cx={anchor.targetX} cy={anchor.targetY} r={Math.max((anchor.inlier ? 5 : 3) * scale, 4 / screen)}
            fill={anchor.inlier ? '#75e5c1' : 'none'} stroke={anchor.inlier ? '#75e5c1' : '#f2b36f'}
            stroke-width={Math.max(1.1 * scale, 1 / screen)} opacity={anchor.inlier ? 1 : .45}
          />
          {#if anchor.guideIndex}
            <circle
              class="anchor-guide-pulse"
              cx={anchor.targetX} cy={anchor.targetY}
              r={Math.max(24 * scale, 18 / screen)}
              fill="none"
              stroke="#83e9c8"
              stroke-width={Math.max(1.1 * scale, 1.15 / screen)}
              style={`animation-delay:${index * 70}ms`}
            />
            <circle
              class="anchor-guide"
              cx={anchor.targetX} cy={anchor.targetY}
              r={Math.max(16 * scale, 12 / screen)}
              fill="#0b1b20" fill-opacity=".78"
              stroke="#8ff0d3" stroke-width={Math.max(1.4 * scale, 1.4 / screen)}
              style={`animation-delay:${index * 70}ms`}
            />
            <path
              class="anchor-guide-bracket"
              d={`M${anchor.targetX - Math.max(25 * scale, 18 / screen)},${anchor.targetY - Math.max(14 * scale, 11 / screen)}v-${Math.max(8 * scale, 6 / screen)}h${Math.max(8 * scale, 6 / screen)}M${anchor.targetX + Math.max(25 * scale, 18 / screen)},${anchor.targetY - Math.max(14 * scale, 11 / screen)}v-${Math.max(8 * scale, 6 / screen)}h-${Math.max(8 * scale, 6 / screen)}M${anchor.targetX - Math.max(25 * scale, 18 / screen)},${anchor.targetY + Math.max(14 * scale, 11 / screen)}v${Math.max(8 * scale, 6 / screen)}h${Math.max(8 * scale, 6 / screen)}M${anchor.targetX + Math.max(25 * scale, 18 / screen)},${anchor.targetY + Math.max(14 * scale, 11 / screen)}v${Math.max(8 * scale, 6 / screen)}h-${Math.max(8 * scale, 6 / screen)}`}
              fill="none" stroke="#a8ffe4"
              stroke-width={Math.max(1.1 * scale, .8 / screen)}
              style={`animation-delay:${index * 70}ms`}
            />
            <text
              class="anchor-guide-label"
              x={anchor.targetX} y={anchor.targetY + Math.max(3.2 * scale, 3 / screen)}
              text-anchor="middle"
              fill="#d9fff4"
              font-size={Math.max(10 * scale, 9 / screen)}
              style={`animation-delay:${index * 70}ms`}
            >{anchor.guideIndex}</text>
            {#if anchor.label}
              <text
                class="anchor-guide-name"
                x={namePosition.x}
                y={namePosition.y}
                text-anchor={namePosition.anchor}
                fill="#c8f8e8"
                font-size={Math.max(11.5 * scale, 9.5 / screen)}
                style={`animation-delay:${index * 70 + 60}ms`}
              >{anchor.label}</text>
            {/if}
          {/if}
        {/each}
      </g>
    {/if}

    {#if settings.constellationFigures}
      <g class="constellation-artwork-layer">
        {#each visible as constellation}
          {#if constellation.art}
            <image
              href={`constellations/art/${constellation.art.file}`}
              width={constellation.art.width}
              height={constellation.art.height}
              transform={`matrix(${constellation.art.matrix.join(' ')})`}
              opacity={selected && selected !== constellation.id ? .14 : Math.min(.52, Math.max(.26, style.opacity * .56))}
              style="pointer-events: none;"
            />
          {/if}
        {/each}
      </g>
    {/if}

    <g class="constellation-lines" opacity={style.opacity}>
      {#each visible as constellation}
        <g class="constellation-overlay" opacity={selected && selected !== constellation.id ? .22 : 1}>
          {#if settings.constellationLines || settings.constellationFigures}
            {#each constellation.paths as path}
              {@const binding = pathBinding(constellation, path)}
              {@const trimmed = trimPath(path, settings.constellationFigures ? nodeRadius * 2.1 : 0)}
              {#if settings.constellationLines}
                <polyline
                  points={trimmed.map(point => `${point.x},${point.y}`).join(' ')}
                  fill="none" stroke="#040a10"
                  stroke-width={lineWidth * 1.6 + .6 / screen}
                  stroke-linecap="round" stroke-linejoin="round"
                  stroke-dasharray={binding === 'measured' ? undefined : binding === 'mixed'
                    ? `${Math.max(9 * scale, 6 / screen)} ${Math.max(5 * scale, 4 / screen)}`
                    : `${Math.max(3 * scale, 2 / screen)} ${Math.max(6 * scale, 5 / screen)}`}
                  opacity={binding === 'measured' ? .35 : .2}
                />
                <polyline
                  class="constellation-line"
                  points={trimmed.map(point => `${point.x},${point.y}`).join(' ')}
                  fill="none" stroke={style.color}
                  stroke-width={lineWidth * .9}
                  stroke-linecap="round" stroke-linejoin="round"
                  stroke-dasharray={binding === 'measured' ? undefined : binding === 'mixed'
                    ? `${Math.max(9 * scale, 6 / screen)} ${Math.max(5 * scale, 4 / screen)}`
                    : `${Math.max(3 * scale, 2 / screen)} ${Math.max(6 * scale, 5 / screen)}`}
                  opacity={binding === 'measured' ? .92 : binding === 'mixed' ? .64 : .36}
                  filter="url(#line-glow)"
                />
              {/if}
            {/each}
            {#if settings.constellationFigures}{#each constellation.nodes as node}
              <g class:node-projected={!node.measured}>
                <title>{node.designation || node.chineseName || '星座节点'} · {node.measured ? '照片星心实测锁定' : '星表预测，无可靠实测星心'} · 置信度 {Math.round(node.confidence * 100)}%</title>
                {#if node.measured}
                  <circle
                    cx={node.x} cy={node.y} r={nodeRadius * 1.45}
                    fill="none" stroke={style.color}
                    stroke-width={Math.max(.75 * scale, .6 / screen)}
                    opacity=".78"
                  />
                {:else}
                  <circle
                    cx={node.x} cy={node.y} r={Math.max(1.1 * scale, .85 / screen)}
                    fill={style.color} opacity=".58"
                  />
                {/if}
              </g>
            {/each}{/if}
          {/if}
          {#if settings.constellationNames && constellation.label.y <= skyHeight}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <g class="constellation-label" style={oninspect ? 'pointer-events:auto;cursor:pointer' : ''} onclick={() => oninspect?.(buildConstellationCard(constellation))}>
              <text
                x={constellation.label.x} y={constellation.label.y - 12 * scale}
                fill={style.color} text-anchor="middle"
                font-size={constellationFont} filter="url(#label-shadow)"
                dominant-baseline="middle"
                opacity=".92"
              >{constellation.name}</text>
            </g>
          {/if}
        </g>
      {/each}
    </g>

    {#if settings.equatorialGrid && gridLines.length}
      <g class="equatorial-grid-layer" opacity="0.42">
        {#each gridLines as line}
          <polyline
            fill="none"
            stroke="#8cb8cc"
            stroke-width={Math.max(0.65 * scale, 0.7 / screen)}
            stroke-dasharray={line.axis === 'ra' ? `${4 / screen} ${4 / screen}` : undefined}
            points={line.points.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
          />
          {#if line.labelPoint}
            <text
              x={line.labelPoint.x + 4 / screen}
              y={line.labelPoint.y - 4 / screen}
              fill="#a8d1e2"
              font-size={Math.max(10 * scale, 9.5 / screen)}
              filter="url(#label-shadow)"
            >{line.label}</text>
          {/if}
        {/each}
      </g>
    {/if}

    {#if referenceCurves}
      <g class="reference-curves-layer">
        {#each referenceCurves.curves as curve}
          {#if (curve.id === 'galactic' && settings.galacticPlane) || (curve.id !== 'galactic' && settings.eclipticEquator)}
            {#each curve.paths as seg}
              <polyline
                fill="none"
                stroke={curve.color}
                stroke-width={Math.max(1.2 * scale, 1.35 / screen)}
                stroke-dasharray={curve.id === 'equator' ? `${6 / screen} ${5 / screen}` : undefined}
                points={seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
              />
            {/each}
            {#if curve.paths[0]?.length}
              {@const mid = curve.paths[0][Math.floor(curve.paths[0].length * 0.5)]}
              <text
                x={mid.x}
                y={mid.y - 6 / screen}
                fill={curve.color}
                font-size={Math.max(11 * scale, 10.5 / screen)}
                filter="url(#label-shadow)"
                text-anchor="middle"
              >{curve.label}</text>
            {/if}
          {/if}
        {/each}
        {#if settings.galacticPlane && referenceCurves.galacticCenter}
          {@const gc = referenceCurves.galacticCenter}
          <g>
            <circle cx={gc.x} cy={gc.y} r={Math.max(6 * scale, 6 / screen)} fill="none" stroke="#d9b4ff" stroke-width={Math.max(1.2 * scale, 1.3 / screen)}/>
            <circle cx={gc.x} cy={gc.y} r={Math.max(2 * scale, 2.2 / screen)} fill="#eedcff"/>
            <text x={gc.x + 8 / screen} y={gc.y + 4 / screen} fill="#e5c8ff" font-size={Math.max(11 * scale, 10.5 / screen)} filter="url(#label-shadow)">银心 Sgr A*</text>
          </g>
        {/if}
      </g>
    {/if}

    {#if showStarLayer}
      <g class="bright-star-layer" opacity={Math.max(.72, style.opacity)}>
        {#each brightStars as star}
          {#if star.y <= skyHeight}
            {@const point = starPosition(star)}
            {@const key = `${star.ra}:${star.dec}`}
            {@const chinesePlacement = chineseStarLabels.get(key)}
            {@const designationPlacement = designationStarLabels.get(key)}
            {#if visibleStarKeys.has(key)}
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <g style={oninspect ? 'pointer-events:auto;cursor:pointer' : ''} onclick={() => oninspect?.(buildStarCard(star))}>
                <circle
                  cx={point.x} cy={point.y} r={Math.max((1.15 + (6.0 - star.mag) * .52) * scale, 1.15 / screen)}
                  fill="none" stroke={style.color} stroke-width={Math.max(.75 * scale, .6 / screen)}
                ><title>{star.label || star.name || '亮星'} · {star.mag.toFixed(1)} 等</title></circle>
                {#if settings.starChineseNames && chinesePlacement}
                  <text
                    class="star-label star-chinese-label"
                    x={chinesePlacement.x} y={chinesePlacement.y}
                    fill={style.color} filter="url(#label-shadow)"
                    font-size={starFont}
                    text-anchor={chinesePlacement.anchor}
                  >{chineseStarText(star)}</text>
                {/if}
                {#if settings.starDesignations && designationPlacement}
                  <text
                    class="star-label star-designation-label"
                    x={designationPlacement.x} y={designationPlacement.y}
                    fill={style.color} filter="url(#label-shadow)"
                    font-size={starFont}
                    text-anchor={designationPlacement.anchor}
                  >{designationStarText(star)}</text>
                {/if}
              </g>
            {/if}
          {/if}
        {/each}
      </g>
    {/if}

    {#if oninspect}
      <g class="inspect-hit-targets" style="pointer-events:auto">
        {#each deepSky as dso}
          {#if dso.y <= skyHeight}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <circle cx={dso.x} cy={dso.y} r={Math.max(10 * scale, 12 / screen)} fill="transparent" style="cursor:pointer" onclick={() => oninspect?.(buildDeepSkyCard(dso))}><title>{dso.label}</title></circle>
          {/if}
        {/each}
        {#each planets as p}
          {#if p.y <= skyHeight}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <circle cx={p.x} cy={p.y} r={Math.max(12 * scale, 14 / screen)} fill="transparent" style="cursor:pointer" onclick={() => oninspect?.(buildPlanetCard(p))}><title>{p.label}</title></circle>
          {/if}
        {/each}
      </g>
    {/if}

    {#if customPins.length}
      <g class="custom-pins-layer" style="pointer-events:auto">
        {#each customPins as pin (pin.id)}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <g style="cursor:pointer" onclick={() => onpinselect?.(pin)}>
            <circle cx={pin.x} cy={pin.y} r={Math.max(4.5 * scale, 5 / screen)} fill={pin.color ?? '#ffd57a'} stroke="#0b1014" stroke-width={1.5 / screen}/>
            <text x={pin.x + 8 / screen} y={pin.y + 4 / screen} fill={pin.color ?? '#ffd57a'} font-size={Math.max(12 * scale, 12 / screen)} filter="url(#label-shadow)">{pin.text}</text>
          </g>
        {/each}
      </g>
    {/if}

    {#if rulerPoints.length}
      <g class="ruler-layer">
        {#each rulerPoints as rp}
          <circle cx={rp.x} cy={rp.y} r={Math.max(4.5 * scale, 5 / screen)} fill="#7fe3ff" stroke="#081016" stroke-width={1.5 / screen}/>
        {/each}
        {#if rulerPoints.length === 2}
          {@const p1 = rulerPoints[0]}
          {@const p2 = rulerPoints[1]}
          <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#7fe3ff" stroke-width={Math.max(1.5 * scale, 1.8 / screen)} stroke-dasharray={`${6 / screen} ${4 / screen}`}/>
          {#if rulerLabel}
            <text
              x={(p1.x + p2.x) * 0.5}
              y={(p1.y + p2.y) * 0.5 - 8 / screen}
              fill="#e4f9ff"
              font-size={Math.max(13 * scale, 12.5 / screen)}
              text-anchor="middle"
              filter="url(#label-shadow)"
            >{rulerLabel}</text>
          {/if}
        {/if}
      </g>
    {/if}
  </g>
</svg>
