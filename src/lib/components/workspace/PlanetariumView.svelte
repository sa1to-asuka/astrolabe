<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Camera,
    ChevronDown,
    Clock,
    Compass,
    Crosshair,
    Eye,
    Layers,
    MapPin,
    Maximize2,
    Minimize2,
    Pause,
    Play,
    RotateCcw,
    Search,
    SlidersHorizontal,
    X
  } from '@lucide/svelte';
  import type { ImageAsset } from '$lib/types';
  import * as backend from '$lib/backend';
  import PlanetariumSettingsDrawer from '$lib/components/workspace/PlanetariumSettingsDrawer.svelte';
  import dsoTexturesData from '$lib/data/dso-textures.json';
  import landscapesData from '$lib/data/landscapes.json';
  import bundledSatellitesData from '$lib/data/satellites-tle.json';
  import {
    CONSTELLATIONS_BY_ID,
    DEG,
    DSOS_BY_ID,
    LOCATION_PRESETS,
    MILKY_WAY_PARTICLES,
    MILKY_WAY_STARS,
    PLANETARIUM_CHINESE_ASTERISMS,
    PLANETARIUM_CONSTELLATION_ART,
    PLANETARIUM_CONSTELLATIONS,
    PLANETARIUM_DSOS,
    PLANETARIUM_STARS,
    SOLAR_BODY_BY_ID,
    STARS_BY_ID,
    altAzToHor,
    buildConstellationArtSetup,
    cardinalDirection,
    clamp,
    compassLabel,
    computeAffine,
    computeBodyVisibility,
    computeNightSummary,
    computeSkyContext,
    computeStarVisibility,
    constellationArtPixelToEqj,
    equatorialToEnu,
    formatAngle,
    formatClock,
    formatDec,
    formatRa,
    groundPalette,
    horToEnu,
    horizonProfile,
    horizontalVectorFromRaDec,
    localDateKey,
    makeCameraBasis,
    norm360,
    planetDisplayRadius,
    projectEnuVector,
    rgbCss,
    screenToSkyReading,
    skyColorAtAltitude,
    skyPalette,
    starAngularSize,
    sunAltitudeAt,
    timezoneOffsetLabel,
    vecFromRaDec
  } from '$lib/planetarium';
  import type {
    ConstellationArtSetup,
    GeoLocation,
    Rotation3,
    SkyCameraBasis,
    Vec3
  } from '$lib/planetarium';
  import {
    PlanetariumGlRenderer,
    computeGroundOpacity,
    gpuLimitingMagnitude,
    unpackStarBinary,
    type DsoTextureMeta,
    type GlBodyDraw,
    type GroundMode,
    type LandscapeMeta
  } from '$lib/planetarium-gl';
  import {
    ECLIPTIC_RING_VECTORS,
    GALACTIC_RING_VECTORS,
    METEOR_SHOWERS,
    computeJupiterMoons,
    makeEquatorialBasis,
    meteorShowerActivity,
    searchPlanetariumObjects,
    shortestAzDelta,
    type GalileanMoonPos,
    type SearchResultItem
  } from '$lib/planetarium-extras';
  import {
    computeSatelliteTrack,
    formatSatAlt,
    predictNextSatellitePass,
    prepareSatellites,
    propagateSatellites,
    satelliteCategoryLabel,
    type PreparedSatellite,
    type SatelliteCategory,
    type SatelliteState,
    type SatelliteTlePayload
  } from '$lib/satellites';

  let {
    activeAsset = null,
    assets = []
  }: {
    activeAsset?: ImageAsset | null;
    assets?: ImageAsset[];
  } = $props();

  const LANDSCAPES = landscapesData.landscapes as LandscapeMeta[];
  const DSO_TEXTURES = dsoTexturesData.objects as DsoTextureMeta[];

  type LayerKey =
    | 'atmosphere'
    | 'milkyWay'
    | 'constellationLines'
    | 'constellationArt'
    | 'constellationNames'
    | 'starNames'
    | 'deepSky'
    | 'satellites'
    | 'chineseAsterisms'
    | 'ecliptic'
    | 'galactic'
    | 'meridian'
    | 'horizonGrid'
    | 'equatorialGrid'
    | 'cameraOverlay'
    | 'meteorShowers';

  interface Toggles {
    atmosphere: boolean;
    milkyWay: boolean;
    constellationLines: boolean;
    constellationArt: boolean;
    constellationNames: boolean;
    starNames: boolean;
    deepSky: boolean;
    satellites: boolean;
    chineseAsterisms: boolean;
    ecliptic: boolean;
    galactic: boolean;
    meridian: boolean;
    horizonGrid: boolean;
    equatorialGrid: boolean;
    cameraOverlay: boolean;
    meteorShowers: boolean;
  }

  const LAYER_META: { key: LayerKey; label: string; title: string }[] = [
    { key: 'atmosphere', label: '大气', title: '显示/隐藏大气散射 (A)：关闭后白昼也可直视深空与银河' },
    { key: 'milkyWay', label: '银河', title: '显示/隐藏真实银河全景 (M)' },
    { key: 'constellationLines', label: '星座连线', title: '显示/隐藏星座连线 (C)' },
    { key: 'constellationArt', label: '星座插画', title: '显示/隐藏星座插画 (R)' },
    { key: 'constellationNames', label: '星座名称', title: '显示/隐藏星座名称 (V)' },
    { key: 'starNames', label: '亮星名', title: '显示/隐藏亮星中文名与专名' },
    { key: 'deepSky', label: '深空天体', title: '显示/隐藏梅西耶/NGC 深空标识与实景照片' },
    { key: 'satellites', label: '人造卫星', title: '显示/隐藏 ISS / 天宫 / 哈勃等人造卫星实时轨道' },
    { key: 'chineseAsterisms', label: '中国星官', title: '显示/隐藏中国三垣二十八宿星官' },
    { key: 'ecliptic', label: '黄道', title: '显示/隐藏黄道参考线' },
    { key: 'galactic', label: '银道', title: '显示/隐藏银道面参考线' },
    { key: 'meridian', label: '子午线', title: '显示/隐藏当地天球子午线' },
    { key: 'horizonGrid', label: '地平网', title: '显示/隐藏地平坐标网格' },
    { key: 'equatorialGrid', label: '赤道网', title: '显示/隐藏赤道坐标网格' },
    { key: 'cameraOverlay', label: '相机框', title: '叠加相机传感器构图取景框 (O)' },
    { key: 'meteorShowers', label: '流星雨', title: '显示活跃流星雨辐射点与流星划痕' }
  ];

  const DEFAULT_TOGGLES: Toggles = {
    atmosphere: true,
    milkyWay: true,
    constellationLines: true,
    constellationArt: true,
    constellationNames: true,
    starNames: true,
    deepSky: true,
    satellites: true,
    chineseAsterisms: false,
    ecliptic: false,
    galactic: false,
    meridian: false,
    horizonGrid: false,
    equatorialGrid: false,
    cameraOverlay: false,
    meteorShowers: true
  };

  interface StoredSettings {
    latitude?: number;
    longitude?: number;
    elevation?: number;
    locationName?: string;
    presetId?: string;
    speed?: number;
    groundMode?: GroundMode;
    landscapeId?: string;
    milkyWayIntensity?: number;
    starScale?: number;
    deepSkyImages?: boolean;
    nightVision?: boolean;
    mountMode?: 'altaz' | 'eq';
    cameraAngleDeg?: number;
    satCategories?: Partial<Record<SatelliteCategory, boolean>>;
    satTracks?: boolean;
    toggles?: Partial<Toggles>;
    camera?: { az?: number; alt?: number; fov?: number };
    cameraVersion?: number;
  }

  const STORAGE_KEY = 'astrolabe.planetarium.v2';

  function loadStoredSettings(): StoredSettings {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as StoredSettings;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  const stored = loadStoredSettings();
  const initialPreset = LOCATION_PRESETS.find(p => p.id === (stored.presetId ?? 'beijing')) ?? LOCATION_PRESETS[0];

  let simMs = $state(Date.now());
  let playing = $state(false);
  let speed = $state(typeof stored.speed === 'number' && stored.speed > 0 ? stored.speed : 3600);

  let latitude = $state(typeof stored.latitude === 'number' ? clamp(stored.latitude, -90, 90) : initialPreset.latitude);
  let longitude = $state(typeof stored.longitude === 'number' ? clamp(stored.longitude, -180, 180) : initialPreset.longitude);
  let elevation = $state(typeof stored.elevation === 'number' ? stored.elevation : initialPreset.elevation);
  let locationName = $state(stored.locationName ?? initialPreset.name);
  let presetId = $state(stored.presetId ?? initialPreset.id);

  let groundMode = $state<GroundMode>(stored.groundMode ?? 'xray');
  let landscapeId = $state<string>(
    LANDSCAPES.some(l => l.id === stored.landscapeId) ? stored.landscapeId! : 'grossmugl'
  );
  let milkyWayIntensity = $state(typeof stored.milkyWayIntensity === 'number' ? clamp(stored.milkyWayIntensity, 0.3, 2.2) : 1.18);
  let starScale = $state(typeof stored.starScale === 'number' ? clamp(stored.starScale, 0.65, 1.55) : 1.0);
  let deepSkyImages = $state(typeof stored.deepSkyImages === 'boolean' ? stored.deepSkyImages : true);
  let nightVision = $state(typeof stored.nightVision === 'boolean' ? stored.nightVision : false);
  let mountMode = $state<'altaz' | 'eq'>(stored.mountMode === 'eq' ? 'eq' : 'altaz');
  let cameraAngleDeg = $state(typeof stored.cameraAngleDeg === 'number' ? stored.cameraAngleDeg : 0);
  let cameraSpec = $state({ label: 'Nikon Z30 · 21mm', widthDeg: 58.46, heightDeg: 40.99 });

  let satCategories = $state<Record<SatelliteCategory, boolean>>({
    station: true,
    bright: true,
    weather: false,
    nav: false,
    starlink: true,
    ...(stored.satCategories ?? {})
  });
  let satTracks = $state(typeof stored.satTracks === 'boolean' ? stored.satTracks : true);
  let satPayload = $state<SatelliteTlePayload>(bundledSatellitesData as SatelliteTlePayload);
  let satBusy = $state(false);
  let satStatus = $state('');
  let preparedSats = $state<PreparedSatellite[]>(
    prepareSatellites((bundledSatellitesData as SatelliteTlePayload).satellites)
  );
  let loadedStarCount = $state(0);

  let settingsOpen = $state(false);
  let settingsTab = $state<'place' | 'sky' | 'tools'>('place');
  let geoBusy = $state(false);
  let geoStatus = $state('');

  let toggles = $state<Toggles>({ ...DEFAULT_TOGGLES, ...(stored.toggles ?? {}) });
  let selected = $state<SelectedKey | null>(null);
  let tracking = $state(false);
  let fullscreen = $state(false);
  let fovBadge = $state('80°');
  let glActive = $state(true);
  let hoverReading = $state<{ alt: number; az: number; ra: number; dec: number } | null>(null);

  // Global search state
  let searchOpen = $state(false);
  let searchQuery = $state('');
  let searchInputEl = $state<HTMLInputElement | null>(null);
  const searchResults = $derived(searchPlanetariumObjects(searchQuery, preparedSats, 14));

  type SelectedKey = { kind: 'star' | 'dso' | 'body' | 'moon' | 'constellation' | 'satellite'; id: string };

  interface SelectedDisplay {
    kindLabel: string;
    title: string;
    subtitle: string;
    ra: number;
    dec: number;
    alt: number;
    az: number;
    magnitude: number | null;
    transitLabel: string;
    riseLabel: string;
    setLabel: string;
    note: string;
    coordLabel: string;
  }

  interface Pickable {
    kind: SelectedKey['kind'];
    id: string;
    x: number;
    y: number;
    radius: number;
    priority: number;
  }

  interface LabelBox {
    x: number;
    y: number;
    w: number;
    h: number;
  }

  interface LabelPlacement {
    tx: number;
    ty: number;
    align: 'left' | 'right';
    box: LabelBox;
  }

  interface PointLabelCandidate {
    x: number;
    y: number;
    text: string;
    color: string;
    font: string;
    rank: number;
    kind: 'dso' | 'star' | 'constellation' | 'asterism' | 'sat' | 'moon';
    id?: string;
  }

  const activeLandscape = $derived(LANDSCAPES.find(l => l.id === landscapeId) ?? LANDSCAPES[0]);
  const groundModeLabel = $derived(
    groundMode === 'xray' ? '自动透视' : groundMode === 'solid' ? '实体地景' : '隐藏地景'
  );

  // Mutable camera state driven by pointer / wheel / fly-to animation
  const DEFAULT_CAMERA = { az: 178, alt: 28, fov: 80 };
  const CAMERA_VERSION = 3;
  const hasCurrentCamera = stored.cameraVersion === CAMERA_VERSION;
  const initialCamera = {
    az: hasCurrentCamera && typeof stored.camera?.az === 'number' ? norm360(stored.camera.az) : DEFAULT_CAMERA.az,
    alt: hasCurrentCamera && typeof stored.camera?.alt === 'number' ? clamp(stored.camera.alt, -89.5, 89.5) : DEFAULT_CAMERA.alt,
    fov: hasCurrentCamera && typeof stored.camera?.fov === 'number' ? clamp(stored.camera.fov, 0.4, 120) : DEFAULT_CAMERA.fov
  };
  let cam = { ...initialCamera };
  fovBadge = formatFov(cam.fov);

  function formatFov(fov: number): string {
    return fov < 10 ? `${fov.toFixed(1)}°` : `${Math.round(fov)}°`;
  }

  // Smooth Fly-To animation state
  let flyAnim: {
    startMs: number;
    durationMs: number;
    fromAz: number;
    fromAlt: number;
    fromFov: number;
    toAz: number;
    toAlt: number;
    toFov: number;
  } | null = null;

  const location = $derived<GeoLocation>({ latitude, longitude, elevation });
  const localDate = $derived(new Date(simMs));
  const dateKey = $derived(localDateKey(localDate));
  const dateInputValue = $derived(dateKey);
  const minutesOfDay = $derived(localDate.getHours() * 60 + localDate.getMinutes() + localDate.getSeconds() / 60);
  const clockLabel = $derived(formatClock(localDate));
  const weekdayLabel = $derived(
    new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' }).format(localDate)
  );
  const tzLabel = $derived(timezoneOffsetLabel(localDate));
  const dayAnchor = $derived.by(() => {
    const [y, m, d] = dateKey.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  });

  const skyContext = $derived(computeSkyContext(localDate, location));
  const nightSummary = $derived(computeNightSummary(dayAnchor, location));
  const trackGradient = $derived(buildDayTrackGradient(dayAnchor, location));

  const photoTimeMs = $derived.by(() => {
    const camera = activeAsset?.camera;
    if (!camera?.capturedAt) return null;
    const raw = camera.capturedAt;
    const hasZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw);
    const parsed = new Date(!hasZone && camera.capturedTimezone ? `${raw}${camera.capturedTimezone}` : raw);
    return Number.isFinite(parsed.getTime()) ? parsed.getTime() : null;
  });

  const visiblePlanetsLabel = $derived.by(() => {
    const visible = skyContext.planets
      .filter(planet => planet.alt > 4 && planet.magnitude <= 6.2)
      .sort((a, b) => a.magnitude - b.magnitude)
      .slice(0, 4)
      .map(planet => `${planet.name} ${formatAngle(planet.alt, 0)}`);
    return visible.length ? visible.join(' · ') : '暂无明亮行星升起';
  });

  const lsHourLabel = $derived.by(() => {
    const hours = skyContext.localSiderealHours;
    const h = Math.floor(hours);
    const m = Math.floor((hours - h) * 60);
    return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
  });

  function visibilityLabels(visibility: {
    transitTime: Date | null;
    transitAlt: number | null;
    riseTime: Date | null;
    setTime: Date | null;
    alwaysUp: boolean;
    alwaysDown: boolean;
  }): { transitLabel: string; riseLabel: string; setLabel: string } {
    if (visibility.alwaysUp) {
      return {
        transitLabel: visibility.transitTime
          ? `${formatClock(visibility.transitTime)} · ${formatAngle(visibility.transitAlt ?? 0, 0)}`
          : '整夜可见',
        riseLabel: '拱极星 · 不落',
        setLabel: '—'
      };
    }
    if (visibility.alwaysDown) {
      return { transitLabel: '—', riseLabel: '今夜不升起', setLabel: '—' };
    }
    return {
      transitLabel: visibility.transitTime
        ? `${formatClock(visibility.transitTime)} · ${formatAngle(visibility.transitAlt ?? 0, 0)}`
        : '—',
      riseLabel: visibility.riseTime ? formatClock(visibility.riseTime) : '—',
      setLabel: visibility.setTime ? formatClock(visibility.setTime) : '—'
    };
  }

  // Last computed frame positions for tracking & details
  let lastSatStates: SatelliteState[] = [];
  let lastJupiterMoons: GalileanMoonPos[] = [];
  let lastSatCacheMs = 0;

  const selectedDisplay = $derived.by((): SelectedDisplay | null => {
    if (!selected) return null;
    const date = localDate;
    const loc = location;
    const context = skyContext;
    try {
      if (selected.kind === 'satellite') {
        const sat = preparedSats.find(s => s.id === selected!.id);
        if (!sat) return null;
        const st =
          lastSatStates.find(s => s.sat.id === sat.id) ??
          propagateSatellites([sat], date, loc)[0];
        if (!st) return null;
        const nextPass = predictNextSatellitePass(sat, date, loc, 24, 8);
        return {
          kindLabel: `人造卫星 · ${satelliteCategoryLabel(sat.category)}`,
          title: sat.displayName,
          subtitle: `${sat.name} · NORAD ${sat.norad}`,
          ra: 0,
          dec: 0,
          alt: st.alt,
          az: st.az,
          magnitude: st.magnitude,
          transitLabel: nextPass
            ? `${formatClock(nextPass.maxTime)} · ${formatAngle(nextPass.maxAlt, 0)}${nextPass.sunlitAtMax ? ' ☀' : ''}`
            : '24h 内无 >8° 过境',
          riseLabel: nextPass ? `${formatClock(nextPass.riseTime)} (${cardinalDirection(nextPass.riseAz)})` : '—',
          setLabel: nextPass ? `${formatClock(nextPass.setTime)} (${cardinalDirection(nextPass.setAz)})` : '—',
          coordLabel: `轨道高 ${formatSatAlt(st.altitudeKm)} · 速度 ${st.velocityKmS.toFixed(2)} km/s`,
          note: `${st.sunlit ? '受阳光照射可见' : '处于地影中（暗淡）'} · 斜距 ${Math.round(st.rangeKm)} km · 星下点 ${st.subLat.toFixed(1)}°, ${st.subLon.toFixed(1)}°。`
        };
      }
      if (selected.kind === 'moon') {
        const jup = context.bodyById.get('jupiter');
        if (!jup) return null;
        const moons = computeJupiterMoons(date, vecFromRaDec(jup.ra, jup.dec), jup.distAu);
        const m = moons.find(x => x.id === selected!.id);
        if (!m) return null;
        const h = horizontalVectorFromRaDec(context.matrix, m.ra, m.dec);
        return {
          kindLabel: '木星伽利略卫星',
          title: m.name,
          subtitle: `${m.englishName} · 围绕木星运行`,
          ra: m.ra,
          dec: m.dec,
          alt: h.alt,
          az: h.az,
          magnitude: m.mag,
          transitLabel: '—',
          riseLabel: '—',
          setLabel: '—',
          coordLabel: 'J2000 赤经 / 赤纬',
          note: `放大至 FOV < 6° 可在木星两侧清楚分辨四颗伽利略卫星实时排列。`
        };
      }
      if (selected.kind === 'star') {
        const star = STARS_BY_ID.get(selected.id);
        if (!star) return null;
        const visibility = computeStarVisibility(star.ra, star.dec, date, loc, star.id);
        const labels = visibilityLabels(visibility);
        return {
          kindLabel: '恒星',
          title: star.chineseName || star.properName || star.designation,
          subtitle: [star.chineseName ? star.properName : '', star.designation, star.constellationName]
            .filter(Boolean)
            .join(' · '),
          ra: star.ra,
          dec: star.dec,
          alt: visibility.currentAlt,
          az: visibility.currentAz,
          magnitude: star.mag,
          ...labels,
          coordLabel: 'J2000 赤经 / 赤纬',
          note: `位于 ${star.constellationName}，视星等 ${star.mag.toFixed(2)}。`
        };
      }
      if (selected.kind === 'dso') {
        const dso = DSOS_BY_ID.get(selected.id);
        if (!dso) return null;
        const visibility = computeStarVisibility(dso.ra, dso.dec, date, loc, dso.id);
        const labels = visibilityLabels(visibility);
        const common = dso.commonName && dso.commonName !== dso.chineseName ? dso.commonName : '';
        const sizePart = dso.majorAxis ? `视直径约 ${dso.majorAxis.toFixed(1)}′` : '';
        return {
          kindLabel: '深空天体',
          title: dso.label,
          subtitle: [dso.typeName, common, dso.constellationName].filter(Boolean).join(' · '),
          ra: dso.ra,
          dec: dso.dec,
          alt: visibility.currentAlt,
          az: visibility.currentAz,
          magnitude: dso.magnitude,
          ...labels,
          coordLabel: 'J2000 赤经 / 赤纬',
          note: [sizePart, dso.magnitude != null ? `视星等 ${dso.magnitude.toFixed(1)}` : '亮度较暗，需长曝光'].join(' · ')
        };
      }
      if (selected.kind === 'body') {
        const body = context.bodyById.get(selected.id);
        const def = SOLAR_BODY_BY_ID.get(selected.id);
        if (!body || !def) return null;
        const visibility = computeBodyVisibility(selected.id, date, loc);
        const labels = visibility
          ? visibilityLabels(visibility)
          : { transitLabel: '—', riseLabel: '—', setLabel: '—' };
        let subtitle = body.englishName;
        if (body.kind === 'moon') {
          subtitle = `${body.englishName} · ${context.moonPhaseName} ${Math.round(body.phaseFraction * 100)}%`;
        } else if (body.kind === 'planet') {
          subtitle = `${body.englishName} · 照亮 ${Math.round(body.phaseFraction * 100)}%`;
        }
        return {
          kindLabel: body.kind === 'sun' ? '恒星' : body.kind === 'moon' ? '卫星' : '行星',
          title: `${body.name} ${body.symbol}`,
          subtitle,
          ra: body.ra,
          dec: body.dec,
          alt: body.alt,
          az: body.az,
          magnitude: body.magnitude,
          ...labels,
          coordLabel: '当日赤经 / 赤纬',
          note:
            body.kind === 'moon'
              ? `${context.moonPhaseName}，照亮 ${Math.round(body.phaseFraction * 100)}%，视直径约 ${(body.angularRadiusDeg * 2).toFixed(2)}°。`
              : body.id === 'jupiter'
                ? `地平高度 ${formatAngle(body.alt)}，距地球 ${body.distAu.toFixed(2)} AU。放大至 FOV < 4° 可见木星条纹与四大伽利略卫星。`
                : body.id === 'saturn'
                  ? `地平高度 ${formatAngle(body.alt)}，距地球 ${body.distAu.toFixed(2)} AU。放大至 FOV < 2° 可见真实土星光环。`
                  : `地平高度 ${formatAngle(body.alt)}，方位 ${compassLabel(body.az)}，距地球 ${body.distAu.toFixed(2)} AU。`
        };
      }
      if (selected.kind === 'constellation') {
        const con = CONSTELLATIONS_BY_ID.get(selected.id);
        if (!con) return null;
        const horizontal = horizontalVectorFromRaDec(context.matrix, con.anchor[0], con.anchor[1]);
        return {
          kindLabel: '星座',
          title: con.name,
          subtitle: `${con.latin} · ${con.name}`,
          ra: con.anchor[0],
          dec: con.anchor[1],
          alt: horizontal.alt,
          az: horizontal.az,
          magnitude: null,
          transitLabel: '—',
          riseLabel: '—',
          setLabel: '—',
          coordLabel: '中心 J2000 赤经 / 赤纬',
          note: '星座连线为国际天文学联合会标准骨架线，插画按球面切平面网格无畸变投影。'
        };
      }
    } catch {
      return null;
    }
    return null;
  });

  let stageEl: HTMLDivElement;
  let cardEl: HTMLDivElement;
  let glCanvasEl: HTMLCanvasElement;
  let canvasEl: HTMLCanvasElement;
  let ctx2d: CanvasRenderingContext2D | null = null;
  let glRenderer: PlanetariumGlRenderer | null = null;

  let cssW = 1200;
  let cssH = 640;
  let dpr = 1;
  let dirty = true;
  let raf = 0;
  let lastUiSync = 0;
  let lastDrawPerf = 0;
  let lastDrawMatrix: Rotation3 | null = null;
  let lastDrawBasis: SkyCameraBasis | null = null;
  let pickables: Pickable[] = [];
  let resizeObserver: ResizeObserver | null = null;

  let playAnchorMs = Date.now();
  let playAnchorPerf = 0;

  let drag: {
    pointerId: number;
    lastX: number;
    lastY: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null = null;
  let hoverPos: { x: number; y: number } | null = null;
  let hoverPending = false;
  let currentCursor: 'grab' | 'grabbing' | 'pointer' = 'grab';

  function invalidate() {
    dirty = true;
  }

  function currentLiveMs(): number {
    if (!playing) return simMs;
    return playAnchorMs + (performance.now() - playAnchorPerf) * speed;
  }

  function stopPlaying() {
    if (playing) {
      simMs = currentLiveMs();
      playing = false;
    }
  }

  function togglePlay() {
    if (playing) {
      stopPlaying();
    } else {
      playAnchorMs = simMs;
      playAnchorPerf = performance.now();
      lastUiSync = performance.now();
      playing = true;
      invalidate();
    }
  }

  function setSpeed(value: number) {
    if (playing) {
      playAnchorMs = currentLiveMs();
      playAnchorPerf = performance.now();
    }
    speed = value;
  }

  function setDateValue(value: string) {
    if (!value) return;
    const [y, m, d] = value.split('-').map(Number);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return;
    stopPlaying();
    const prev = new Date(simMs);
    simMs = new Date(y, m - 1, d, prev.getHours(), prev.getMinutes(), prev.getSeconds()).getTime();
  }

  function setMinutes(value: number) {
    stopPlaying();
    const prev = new Date(simMs);
    const h = Math.floor(value / 60);
    const m = Math.floor(value % 60);
    simMs = new Date(prev.getFullYear(), prev.getMonth(), prev.getDate(), h, m, 0).getTime();
  }

  function stepTime(deltaMs: number) {
    stopPlaying();
    simMs += deltaMs;
  }

  function goNow() {
    stopPlaying();
    simMs = Date.now();
  }

  function goTonight() {
    stopPlaying();
    const now = new Date(simMs);
    simMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 22, 0, 0).getTime();
  }

  function applyPhotoTime() {
    if (photoTimeMs == null) return;
    stopPlaying();
    simMs = photoTimeMs;
  }

  function toggleLayer(key: LayerKey) {
    toggles[key] = !toggles[key];
  }

  function cycleGroundMode() {
    groundMode = groundMode === 'xray' ? 'solid' : groundMode === 'solid' ? 'off' : 'xray';
    invalidate();
  }

  function openSettings(tab: 'place' | 'sky' | 'tools') {
    settingsTab = tab;
    settingsOpen = true;
    searchOpen = false;
    invalidate();
  }

  function closeSettings() {
    settingsOpen = false;
  }

  function toggleSearch() {
    searchOpen = !searchOpen;
    if (searchOpen) {
      settingsOpen = false;
      searchQuery = '';
      setTimeout(() => searchInputEl?.focus(), 20);
    }
  }

  function getTargetAltAz(target: SelectedKey, date: Date, loc: GeoLocation): { alt: number; az: number } | null {
    const ctx = computeSkyContext(date, loc);
    if (target.kind === 'body') {
      const b = ctx.bodyById.get(target.id);
      return b ? { alt: b.alt, az: b.az } : null;
    }
    if (target.kind === 'moon') {
      const jup = ctx.bodyById.get('jupiter');
      if (!jup) return null;
      const moons = computeJupiterMoons(date, vecFromRaDec(jup.ra, jup.dec), jup.distAu);
      const m = moons.find(x => x.id === target.id);
      if (!m) return null;
      return horizontalVectorFromRaDec(ctx.matrix, m.ra, m.dec);
    }
    if (target.kind === 'star') {
      const s = STARS_BY_ID.get(target.id);
      return s ? horizontalVectorFromRaDec(ctx.matrix, s.ra, s.dec) : null;
    }
    if (target.kind === 'dso') {
      const d = DSOS_BY_ID.get(target.id);
      return d ? horizontalVectorFromRaDec(ctx.matrix, d.ra, d.dec) : null;
    }
    if (target.kind === 'constellation') {
      const c = CONSTELLATIONS_BY_ID.get(target.id);
      return c ? horizontalVectorFromRaDec(ctx.matrix, c.anchor[0], c.anchor[1]) : null;
    }
    if (target.kind === 'satellite') {
      const sat = preparedSats.find(s => s.id === target.id);
      if (!sat) return null;
      const st = propagateSatellites([sat], date, loc)[0];
      return st ? { alt: st.alt, az: st.az } : null;
    }
    return null;
  }

  function flyTo(target: SelectedKey, suggestedFov?: number, enableTrack = true) {
    const pos = getTargetAltAz(target, new Date(currentLiveMs()), location);
    if (!pos) return;
    selected = target;
    tracking = enableTrack;
    if (target.kind === 'satellite') toggles.satellites = true;
    // If target is below horizon and ground is strictly solid, switch to auto-xray so user sees it!
    if (pos.alt < 0 && groundMode === 'solid') {
      groundMode = 'xray';
    }
    flyAnim = {
      startMs: performance.now(),
      durationMs: 650,
      fromAz: cam.az,
      fromAlt: cam.alt,
      fromFov: cam.fov,
      toAz: norm360(pos.az),
      toAlt: clamp(pos.alt, -89.5, 89.5),
      toFov: clamp(suggestedFov ?? cam.fov, 0.4, 115)
    };
    invalidate();
  }

  function selectSearchResult(item: SearchResultItem) {
    searchOpen = false;
    searchQuery = '';
    flyTo({ kind: item.kind, id: item.id }, item.suggestedFov, true);
  }

  function toggleTracking() {
    if (!selected) return;
    tracking = !tracking;
    if (tracking) {
      const pos = getTargetAltAz(selected, new Date(currentLiveMs()), location);
      if (pos) {
        flyAnim = {
          startMs: performance.now(),
          durationMs: 420,
          fromAz: cam.az,
          fromAlt: cam.alt,
          fromFov: cam.fov,
          toAz: norm360(pos.az),
          toAlt: clamp(pos.alt, -89.5, 89.5),
          toFov: cam.fov
        };
      }
    }
    invalidate();
  }

  async function refreshSatellitesOnline() {
    if (satBusy) return;
    satBusy = true;
    satStatus = '正在从 CelesTrak 获取最新星历…';
    try {
      const fresh = await backend.fetchSatelliteTles();
      satPayload = fresh;
      preparedSats = prepareSatellites(fresh.satellites);
      lastSatCacheMs = 0;
      satStatus = `已更新 ${preparedSats.length} 颗卫星实时星历。`;
      invalidate();
    } catch (e) {
      satStatus = e instanceof Error ? e.message : String(e);
    } finally {
      satBusy = false;
    }
  }

  function onPresetChange(value: string) {
    if (value === 'custom') {
      presetId = 'custom';
      locationName = '自定义位置';
      return;
    }
    const preset = LOCATION_PRESETS.find(item => item.id === value);
    if (!preset) return;
    presetId = preset.id;
    latitude = preset.latitude;
    longitude = preset.longitude;
    elevation = preset.elevation;
    locationName = preset.name;
    selected = null;
    tracking = false;
    geoStatus = '';
    lastSatCacheMs = 0;
    invalidate();
  }

  function customCoordinateName(): string {
    return `自定义 · ${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? 'N' : 'S'}, ${Math.abs(longitude).toFixed(2)}°${longitude >= 0 ? 'E' : 'W'}`;
  }

  function updateLatitude(value: number) {
    if (!Number.isFinite(value)) return;
    latitude = clamp(value, -90, 90);
    presetId = 'custom';
    locationName = customCoordinateName();
    lastSatCacheMs = 0;
    invalidate();
  }

  function updateLongitude(value: number) {
    if (!Number.isFinite(value)) return;
    longitude = clamp(value, -180, 180);
    presetId = 'custom';
    locationName = customCoordinateName();
    lastSatCacheMs = 0;
    invalidate();
  }

  function updateElevation(value: number) {
    if (!Number.isFinite(value)) return;
    elevation = clamp(value, -100, 9000);
    lastSatCacheMs = 0;
  }

  function locateMe() {
    if (!navigator.geolocation) {
      geoStatus = '当前环境不支持系统定位，请手动输入经纬度。';
      return;
    }
    geoBusy = true;
    geoStatus = '正在获取本机定位…';
    navigator.geolocation.getCurrentPosition(
      position => {
        geoBusy = false;
        latitude = Number(position.coords.latitude.toFixed(4));
        longitude = Number(position.coords.longitude.toFixed(4));
        if (Number.isFinite(position.coords.altitude)) {
          elevation = Math.round(position.coords.altitude ?? 0);
        }
        presetId = 'custom';
        locationName = '我的位置';
        geoStatus = `已定位：${latitude.toFixed(3)}°, ${longitude.toFixed(3)}°`;
        selected = null;
        tracking = false;
        lastSatCacheMs = 0;
        invalidate();
      },
      error => {
        geoBusy = false;
        geoStatus =
          error.code === 1
            ? '定位权限被拒绝，可手动输入经纬度或选择城市预设。'
            : '无法获取本机定位，请检查系统权限或网络后重试。';
      },
      { enableHighAccuracy: false, timeout: 9000, maximumAge: 300000 }
    );
  }

  function resetView() {
    tracking = false;
    flyAnim = {
      startMs: performance.now(),
      durationMs: 420,
      fromAz: cam.az,
      fromAlt: cam.alt,
      fromFov: cam.fov,
      toAz: DEFAULT_CAMERA.az,
      toAlt: DEFAULT_CAMERA.alt,
      toFov: DEFAULT_CAMERA.fov
    };
    invalidate();
    scheduleSaveCamera();
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (cardEl) {
        await cardEl.requestFullscreen();
      }
    } catch {
      /* fullscreen may be unavailable in embedded webviews */
    }
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleSaveCamera() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistSettings();
    }, 350);
  }

  function persistSettings() {
    try {
      const payload: StoredSettings = {
        latitude,
        longitude,
        elevation,
        locationName,
        presetId,
        speed,
        groundMode,
        landscapeId,
        milkyWayIntensity,
        starScale,
        deepSkyImages,
        nightVision,
        mountMode,
        cameraAngleDeg,
        satCategories: { ...satCategories },
        satTracks,
        toggles: { ...toggles },
        camera: { az: cam.az, alt: cam.alt, fov: cam.fov },
        cameraVersion: CAMERA_VERSION
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* ignore storage failures */
    }
  }

  $effect(() => {
    void simMs;
    void latitude;
    void longitude;
    void elevation;
    void playing;
    void speed;
    void selected;
    void tracking;
    void groundMode;
    void landscapeId;
    void milkyWayIntensity;
    void starScale;
    void deepSkyImages;
    void nightVision;
    void mountMode;
    void cameraAngleDeg;
    void cameraSpec;
    void satTracks;
    void preparedSats;
    void fullscreen;
    void settingsOpen;
    for (const k of Object.keys(satCategories) as SatelliteCategory[]) void satCategories[k];
    for (const layer of LAYER_META) void toggles[layer.key];
    dirty = true;
  });

  $effect(() => {
    void latitude;
    void longitude;
    void elevation;
    void locationName;
    void presetId;
    void speed;
    void groundMode;
    void landscapeId;
    void milkyWayIntensity;
    void starScale;
    void deepSkyImages;
    void nightVision;
    void mountMode;
    void cameraAngleDeg;
    void satTracks;
    for (const k of Object.keys(satCategories) as SatelliteCategory[]) void satCategories[k];
    for (const layer of LAYER_META) void toggles[layer.key];
    persistSettings();
  });

  // -------------------------------------------------------------------------
  // Canvas helpers & fallback sprites
  // -------------------------------------------------------------------------

  const glowSprites = new Map<string, HTMLCanvasElement>();
  const milkySprites = new Map<number, HTMLCanvasElement>();
  const artImages = new Map<string, HTMLImageElement>();
  const artLoading = new Set<string>();
  const artSetups = new Map<string, ConstellationArtSetup | null>();

  function parseHex(hex: string): [number, number, number] {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = Number.parseInt(h, 16);
    if (!Number.isFinite(n)) return [220, 230, 245];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgba(hex: string, alpha: number): string {
    const [r, g, b] = parseHex(hex);
    if (nightVision) {
      const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      return `rgba(${Math.min(255, Math.round(lum * 1.15))},${Math.round(lum * 0.08)},${Math.round(lum * 0.04)},${alpha.toFixed(3)})`;
    }
    return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
  }

  function nvColor(r: number, g: number, b: number, a: number): string {
    if (nightVision) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      return `rgba(${Math.min(255, Math.round(lum * 1.2))},${Math.round(lum * 0.08)},${Math.round(lum * 0.04)},${a.toFixed(3)})`;
    }
    return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a.toFixed(3)})`;
  }

  function makeRadialSprite(size: number, inner: string, mid: string, outer: string): HTMLCanvasElement {
    const sprite = document.createElement('canvas');
    sprite.width = size;
    sprite.height = size;
    const g = sprite.getContext('2d');
    if (g) {
      const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      grad.addColorStop(0, inner);
      grad.addColorStop(0.32, mid);
      grad.addColorStop(1, outer);
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
    }
    return sprite;
  }

  function getGlowSprite(color: string): HTMLCanvasElement {
    const key = `${color}:${nightVision ? 1 : 0}`;
    let sprite = glowSprites.get(key);
    if (!sprite) {
      sprite = makeRadialSprite(64, rgba(color, 0.95), rgba(color, 0.28), rgba(color, 0));
      glowSprites.set(key, sprite);
    }
    return sprite;
  }

  function getMilkySprite(tint: number): HTMLCanvasElement {
    let sprite = milkySprites.get(tint);
    if (!sprite) {
      if (tint === 1) {
        sprite = makeRadialSprite(96, 'rgba(255,222,182,0.9)', 'rgba(232,196,162,0.34)', 'rgba(210,178,154,0)');
      } else if (tint === 2) {
        sprite = makeRadialSprite(96, 'rgba(138,174,242,0.82)', 'rgba(104,142,216,0.28)', 'rgba(88,124,198,0)');
      } else if (tint === 3) {
        sprite = makeRadialSprite(96, 'rgba(5,9,19,0.92)', 'rgba(5,9,19,0.42)', 'rgba(5,9,19,0)');
      } else {
        sprite = makeRadialSprite(96, 'rgba(206,224,255,0.9)', 'rgba(164,194,246,0.32)', 'rgba(148,180,238,0)');
      }
      milkySprites.set(tint, sprite);
    }
    return sprite;
  }

  function loadArtImage(file: string): HTMLImageElement | null {
    const existing = artImages.get(file);
    if (existing) return existing.complete && existing.naturalWidth > 0 ? existing : null;
    if (artLoading.has(file)) return null;
    artLoading.add(file);
    const img = new Image();
    img.onload = () => {
      artImages.set(file, img);
      dirty = true;
    };
    img.onerror = () => {
      artLoading.delete(file);
    };
    img.src = `constellations/art/${file}`;
    return null;
  }

  function getArtSetup(art: (typeof PLANETARIUM_CONSTELLATION_ART)[number]): ConstellationArtSetup | null {
    if (artSetups.has(art.id)) return artSetups.get(art.id) ?? null;
    const setup = buildConstellationArtSetup(art);
    artSetups.set(art.id, setup);
    return setup;
  }

  function eqjToEnu(matrix: Rotation3, v: Vec3): Vec3 {
    const hx = matrix[0][0] * v[0] + matrix[0][1] * v[1] + matrix[0][2] * v[2];
    const hy = matrix[1][0] * v[0] + matrix[1][1] * v[1] + matrix[1][2] * v[2];
    const hz = matrix[2][0] * v[0] + matrix[2][1] * v[1] + matrix[2][2] * v[2];
    return [-hy, hx, hz];
  }

  function placeLabel(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    occupied: LabelBox[],
    w: number,
    h: number,
    gap = 7
  ): LabelPlacement | null {
    const width = ctx.measureText(text).width + 4;
    const height = 14;
    const pad = 1.5;
    const candidates: LabelPlacement[] = [
      { tx: x + gap, ty: y - gap, align: 'left', box: { x: x + gap - pad, y: y - gap - 11, w: width, h: height } },
      { tx: x - gap, ty: y - gap, align: 'right', box: { x: x - gap - width + pad, y: y - gap - 11, w: width, h: height } },
      { tx: x + gap, ty: y + gap + 12, align: 'left', box: { x: x + gap - pad, y: y + gap - 1, w: width, h: height } },
      { tx: x - gap, ty: y + gap + 12, align: 'right', box: { x: x - gap - width + pad, y: y + gap - 1, w: width, h: height } }
    ];
    for (const candidate of candidates) {
      const box = candidate.box;
      if (box.x < 4 || box.y < 4 || box.x + box.w > w - 4 || box.y + box.h > h - 4) continue;
      const overlaps = occupied.some(
        other => box.x < other.x + other.w && box.x + box.w > other.x && box.y < other.y + other.h && box.y + box.h > other.y
      );
      if (!overlaps) return candidate;
    }
    return null;
  }

  function enuAboveHorizon(enu: Vec3, marginDeg = 0): boolean {
    if (enu[2] <= 0) return false;
    const alt = Math.asin(clamp(enu[2], -1, 1)) / DEG;
    const az = norm360(Math.atan2(enu[0], enu[1]) / DEG);
    return alt > (activeLandscape.file ? 0 : horizonProfile(az)) + marginDeg;
  }

  // -------------------------------------------------------------------------
  // Main frame draw (WebGL GPU layer + transparent 2D Canvas overlay)
  // -------------------------------------------------------------------------

  function drawSky(simTimeMs: number, perfNow: number) {
    const ctx = ctx2d;
    if (!ctx || cssW < 20 || cssH < 20) return;
    const w = cssW;
    const h = cssH;
    const date = new Date(simTimeMs);
    const loc: GeoLocation = { latitude, longitude, elevation };
    const context = computeSkyContext(date, loc);
    const matrix = context.matrix;
    lastDrawMatrix = matrix;

    // Auto-X-Ray smooth ground opacity based on camera pitch
    const groundOpacity = computeGroundOpacity(groundMode, cam.alt);
    const showOpaqueGround = groundOpacity >= 0.99;

    const basis =
      mountMode === 'eq'
        ? makeEquatorialBasis(cam.az, cam.alt, cam.fov, w, h, matrix)
        : makeCameraBasis(cam.az, cam.alt, cam.fov, w, h);
    lastDrawBasis = basis;

    const showAtmo = toggles.atmosphere;
    const skySunAlt = showAtmo ? context.sunAlt : -26;
    const moonGlow = showAtmo ? context.moonGlow : 0;
    const palette = skyPalette(skySunAlt, moonGlow);
    const terrain = groundPalette(showAtmo ? context.sunAlt : -26, moonGlow);
    const dark = showAtmo ? context.darkness : 1;
    const starVis = showAtmo ? context.starVisibility : 1;
    const sunAlt = skySunAlt;
    const limitMag = gpuLimitingMagnitude(starVis, cam.fov);
    const zoomBoost = clamp((80 - cam.fov) / 80, 0, 1) * 0.65;
    const visibleAboveGround = (enu: Vec3, marginDeg = 0) => !showOpaqueGround || enuAboveHorizon(enu, marginDeg);

    // Prepare textured solar system body list for WebGL (rendered crisply when zoomed or Moon)
    const glBodies: GlBodyDraw[] = [];
    const moonBody = context.bodyById.get('moon');
    const sunBody = context.bodyById.get('sun');
    const jupBody = context.bodyById.get('jupiter');
    const satBody = context.bodyById.get('saturn');
    const marsBody = context.bodyById.get('mars');
    const venusBody = context.bodyById.get('venus');
    const mercBody = context.bodyById.get('mercury');
    const bodySunDir = (b: { enu: Vec3 }): Vec3 => {
      if (!sunBody) return [1, 0, 0.3];
      const dx = sunBody.enu[0] - b.enu[0];
      const dy = sunBody.enu[1] - b.enu[1];
      const dz = sunBody.enu[2] - b.enu[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      return [dx / l, dy / l, dz / l];
    };
    const pushGlBody = (b: typeof moonBody, id: string, minPx: number, isMoon = false, isSaturn = false, tilt = 0) => {
      if (!b) return;
      const p = projectEnuVector(b.enu, basis);
      if (!p) return;
      const rPx = (b.angularRadiusDeg * DEG * basis.scale) / Math.max(0.25, p.depth);
      const showZoomedDisc = !isMoon && cam.fov < 4.5;
      if (!isMoon && !showZoomedDisc && rPx < minPx) return;
      glBodies.push({
        id,
        enu: b.enu,
        angularRadiusDeg: b.angularRadiusDeg,
        sunDirEnu: bodySunDir(b),
        phaseAngleDeg: context.moonPhaseAngle,
        phaseFraction: b.phaseFraction,
        tiltRad: tilt,
        spinRad: (simTimeMs / 86_400_000) * Math.PI * 2 * (id === 'jupiter' ? 2.4 : id === 'saturn' ? 2.2 : id === 'moon' ? 0 : 0.9),
        isMoon,
        isSaturn
      });
    };
    const glBodyIds = new Set<string>();
    if (glRenderer) {
      pushGlBody(moonBody, 'moon', 2.5, true, false, 0.12);
      if (moonBody) glBodyIds.add('moon');
      pushGlBody(jupBody, 'jupiter', 3.4, false, false, 0.05);
      pushGlBody(satBody, 'saturn', 2.8, false, true, -0.38);
      pushGlBody(marsBody, 'mars', 3.4, false, false, 0.42);
      pushGlBody(venusBody, 'venus', 3.4, false, false, 0.05);
      pushGlBody(mercBody, 'mercury', 3.4, false, false, 0.03);
      for (const gb of glBodies) glBodyIds.add(gb.id);

      const eqjToEnuMat: Rotation3 = [
        [-matrix[1][0], -matrix[1][1], -matrix[1][2]],
        [matrix[0][0], matrix[0][1], matrix[0][2]],
        [matrix[2][0], matrix[2][1], matrix[2][2]]
      ];

      glRenderer.render({
        width: w,
        height: h,
        dpr,
        timeSec: perfNow * 0.001,
        camera: {
          forward: basis.forward,
          right: basis.right,
          up: basis.up,
          scale: basis.scale,
          fov: cam.fov,
          alt: cam.alt,
          az: cam.az
        },
        eqjToEnu: eqjToEnuMat,
        sunEnu: context.sun.enu,
        sunAltDeg: showAtmo ? context.sunAlt : -26,
        moonEnu: context.moon.enu,
        moonAltDeg: context.moonAlt,
        moonPhaseFraction: context.moon.phaseFraction,
        darkness: dark,
        moonGlow,
        starVisibility: starVis,
        limitMag,
        showAtmosphere: showAtmo,
        showMilkyWay: toggles.milkyWay,
        milkyWayIntensity,
        showDeepSkyImages: toggles.deepSky && deepSkyImages,
        showStars: true,
        starScale,
        groundOpacity,
        landscape: activeLandscape,
        skyZenith: palette.zenith,
        skyHorizon: palette.horizon,
        groundHorizon: terrain.horizon,
        groundMid: terrain.mid,
        groundNear: terrain.near,
        groundFarRidge: terrain.farRidge,
        groundRidge: terrain.ridge,
        bodies: glBodies,
        nightVision
      });
    }

    // Clear transparent 2D overlay canvas
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);

    // Fallback 2D sky & stars if WebGL is unavailable
    if (!glRenderer) {
      draw2dFallbackSky(ctx, basis, matrix, context, palette, w, h, dark, starVis, showOpaqueGround, showAtmo, zoomBoost);
    }

    const framePickables: Pickable[] = [];
    const occupied: LabelBox[] = [];

    // --- 1. Reference grids & planes --------------------------------------
    if (toggles.horizonGrid) drawHorizontalGrid(ctx, basis, w, h, cam.az, !showOpaqueGround);
    if (toggles.equatorialGrid) drawEquatorialGrid(ctx, basis, matrix, w, h);
    if (toggles.ecliptic) drawGreatCircle(ctx, basis, matrix, ECLIPTIC_RING_VECTORS, nvColor(245, 200, 108, 0.42), [6, 5], '黄道', w, h);
    if (toggles.galactic) drawGreatCircle(ctx, basis, matrix, GALACTIC_RING_VECTORS, nvColor(124, 198, 255, 0.42), [5, 5], '银道面', w, h);
    if (toggles.meridian) drawMeridianLine(ctx, basis, w, h);

    // --- 2. Constellation art, lines & Chinese asterisms ------------------
    // Clip above horizon when ground is opaque so art/lines never bleed through ground
    ctx.save();
    if (showOpaqueGround && cam.alt < 86 && cam.alt - cam.fov * 0.5 < 2.2) {
      const hPts: { x: number; y: number }[] = [];
      for (let delta = -98; delta <= 98.001; delta += 1.5) {
        const az = norm360(cam.az + delta);
        const alt = activeLandscape.file ? 0 : horizonProfile(az);
        const hp = projectEnuVector(horToEnu(altAzToHor(alt, az)), basis);
        if (hp) hPts.push({ x: clamp(hp.x, -7000, w + 7000), y: clamp(hp.y, -7000, h + 7000) });
      }
      if (hPts.length >= 2) {
        ctx.beginPath();
        ctx.rect(0, 0, w, h);
        ctx.moveTo(hPts[0].x, hPts[0].y);
        for (let i = 1; i < hPts.length; i++) ctx.lineTo(hPts[i].x, hPts[i].y);
        ctx.lineTo(hPts[hPts.length - 1].x, h + 10000);
        ctx.lineTo(hPts[0].x, h + 10000);
        ctx.closePath();
        ctx.clip('evenodd');
      }
    }
    if (toggles.constellationArt && sunAlt < -1.2 && cam.fov <= 106) {
      drawConstellationArt(ctx, basis, matrix, w, h, dark, !showOpaqueGround);
    }
    if (toggles.constellationLines) {
      ctx.save();
      ctx.lineWidth = 1.0;
      ctx.strokeStyle = nvColor(126, 168, 228, 0.24 + 0.18 * clamp(starVis, 0, 1));
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const con of PLANETARIUM_CONSTELLATIONS) {
        for (const line of con.lineVectors) {
          let started = false;
          for (const v of line) {
            const enu = eqjToEnu(matrix, v);
            if (showOpaqueGround && enu[2] < 0) {
              started = false;
              continue;
            }
            const p = projectEnuVector(enu, basis);
            if (!p || p.x < -w * 3 || p.x > w * 4 || p.y < -h * 3 || p.y > h * 4) {
              started = false;
              continue;
            }
            if (!started) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
          }
        }
      }
      ctx.stroke();
      ctx.restore();
    }
    if (toggles.chineseAsterisms) {
      ctx.save();
      ctx.lineWidth = 0.9;
      ctx.strokeStyle = nvColor(236, 192, 132, 0.36);
      ctx.beginPath();
      for (const asterism of PLANETARIUM_CHINESE_ASTERISMS) {
        for (const line of asterism.lines) {
          let started = false;
          for (const v of line) {
            const enu = eqjToEnu(matrix, v);
            if (showOpaqueGround && enu[2] < 0) {
              started = false;
              continue;
            }
            const p = projectEnuVector(enu, basis);
            if (!p) {
              started = false;
              continue;
            }
            if (!started) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
          }
        }
      }
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore(); // end opaque-ground horizon clip

    // --- 3. DSO overlays & pickables --------------------------------------
    const dsoLabelCandidates: PointLabelCandidate[] = [];
    if (toggles.deepSky && sunAlt < -2 && dark > 0.04) {
      const dsoLimit = Math.min(12, 5.4 + 4.8 * dark + zoomBoost * 2.2);
      const dsoAlpha = clamp((-sunAlt - 2) / 9, 0, 1) * (1 - 0.14 * moonGlow);
      ctx.save();
      ctx.lineWidth = 1.05;
      for (const dso of PLANETARIUM_DSOS) {
        if (dso.magnitude != null && dso.magnitude > dsoLimit) continue;
        const enu = eqjToEnu(matrix, dso.vector);
        if (!visibleAboveGround(enu, 0.12)) continue;
        const p = projectEnuVector(enu, basis);
        if (!p || p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
        const sizeDeg = (dso.majorAxis ?? 4) / 60;
        const pxDiameter = (sizeDeg * DEG * basis.scale) / Math.max(0.25, p.depth);
        const r = clamp(pxDiameter * 0.5, 3.0, 180);
        const ratio = dso.majorAxis && dso.minorAxis ? clamp(dso.minorAxis / dso.majorAxis, 0.28, 1) : 1;
        const colorHex =
          dso.category === 'galaxy'
            ? '#ffc18c'
            : dso.category === 'nebula'
              ? '#9be8c9'
              : dso.category === 'cluster'
                ? '#b6ddff'
                : '#d6dde6';
        // Fade outline marker softly when real photograph is large on screen
        const markerFade = deepSkyImages && r > 22 ? 0.35 : 1;
        const alpha = clamp(0.42 + (dsoLimit - (dso.magnitude ?? 6)) * 0.06, 0.32, 0.88) * dsoAlpha * markerFade;
        ctx.strokeStyle = rgba(colorHex, alpha);
        ctx.fillStyle = rgba(colorHex, alpha);
        if (dso.category === 'galaxy') {
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, r, r * ratio, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (dso.category === 'cluster') {
          ctx.save();
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else {
          const s = r * 0.72;
          ctx.strokeRect(p.x - s, p.y - s, s * 2, s * 2);
        }
        framePickables.push({ kind: 'dso', id: dso.id, x: p.x, y: p.y, radius: Math.max(9, Math.min(r, 40)), priority: 2.5 });
        const showLabel =
          dso.catalogLabel.startsWith('M') ||
          (dso.chineseName && dark > 0.32) ||
          (dso.commonName && dark > 0.45) ||
          (dso.magnitude != null && dso.magnitude <= 8.2 && dark > 0.35) ||
          cam.fov < 22;
        if (showLabel) {
          dsoLabelCandidates.push({
            x: p.x,
            y: p.y,
            text: dso.chineseName ? dso.label : dso.catalogLabel,
            color: rgba(colorHex, 0.86),
            font: '11.5px "Segoe UI", "Microsoft YaHei", sans-serif',
            rank: dso.prominence + (dso.magnitude ?? 6.5) * 0.25,
            kind: 'dso',
            id: dso.id
          });
        }
      }
      ctx.restore();
    }
    dsoLabelCandidates.sort((a, b) => a.rank - b.rank);

    // --- 4. Star pickables & labels (GPU draws all 581k stars) ------------
    const starLabelCandidates: PointLabelCandidate[] = [];
    if (starVis > 0.015) {
      const labelMagCap = Math.min(3.25 + clamp((50 - cam.fov) / 14, 0, 3.1), limitMag - 0.35);
      for (const star of PLANETARIUM_STARS) {
        if (star.mag > Math.min(6.4, limitMag)) continue;
        const enu = eqjToEnu(matrix, star.vector);
        if (!visibleAboveGround(enu, 0.12)) continue;
        const p = projectEnuVector(enu, basis);
        if (!p || p.x < -8 || p.x > w + 8 || p.y < -8 || p.y > h + 8) continue;
        framePickables.push({ kind: 'star', id: star.id, x: p.x, y: p.y, radius: 9, priority: 1 });
        if (
          toggles.starNames &&
          (star.chineseName || star.properName) &&
          star.mag <= labelMagCap &&
          p.x > 16 &&
          p.x < w - 16 &&
          p.y > 16 &&
          p.y < h - 16
        ) {
          starLabelCandidates.push({
            x: p.x,
            y: p.y,
            text: star.chineseName || star.properName,
            color: star.chineseName ? nvColor(218, 232, 246, 0.88) : nvColor(188, 208, 230, 0.72),
            font: star.chineseName ? '12px "Segoe UI", "Microsoft YaHei", sans-serif' : '11px "Segoe UI", sans-serif',
            rank: star.mag,
            kind: 'star',
            id: star.id
          });
        }
      }
      starLabelCandidates.sort((a, b) => a.rank - b.rank);
    }

    // --- 5. Solar system bodies & Jupiter's Galilean moons ----------------
    const bodyLabelItems: { x: number; y: number; text: string; color: string; priority: number }[] = [];
    for (const id of ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']) {
      const body = context.bodyById.get(id);
      if (!body || !visibleAboveGround(body.enu, body.kind === 'planet' ? 0.04 : -0.35)) continue;
      const p = projectEnuVector(body.enu, basis);
      if (!p || p.x < -80 || p.x > w + 80 || p.y < -80 || p.y > h + 80) continue;

      if (body.kind === 'sun') {
        const rawR = (body.angularRadiusDeg * DEG * basis.scale) / Math.max(0.25, p.depth);
        const R = clamp(rawR * 1.15, 5.5, 240);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haloSize = clamp(R * 18, 60, 480);
        ctx.globalAlpha = clamp(0.55 + clamp((sunAlt + 6) / 10, 0, 0.4), 0.38, 0.92);
        ctx.drawImage(getGlowSprite('#ffe6ac'), p.x - haloSize * 0.5, p.y - haloSize * 0.5, haloSize, haloSize);
        ctx.restore();
        const disc = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
        disc.addColorStop(0, nightVision ? '#ff7060' : '#fffdf2');
        disc.addColorStop(0.75, nightVision ? '#d92820' : '#ffe9a8');
        disc.addColorStop(1, nightVision ? '#981010' : '#ffd074');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
        ctx.fill();
        framePickables.push({ kind: 'body', id: 'sun', x: p.x, y: p.y, radius: Math.max(16, Math.min(R + 4, 80)), priority: 4 });
        bodyLabelItems.push({ x: p.x, y: p.y, text: '太阳 ☉', color: nvColor(255, 240, 200, 0.96), priority: 5 });
      } else if (body.kind === 'moon') {
        const rawR = (body.angularRadiusDeg * DEG * basis.scale) / Math.max(0.25, p.depth);
        const R = clamp(rawR, 5, 280);
        if (!glBodyIds.has('moon')) {
          ctx.fillStyle = nightVision ? '#b82020' : '#ece4d0';
          ctx.beginPath();
          ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
          ctx.fill();
        }
        // Soft lunar glow
        if (dark > 0.1) {
          const halo = clamp(R * 6, 32, 320);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = clamp((0.12 + 0.24 * body.phaseFraction) * dark, 0, 0.45);
          ctx.drawImage(getGlowSprite('#dfe8ff'), p.x - halo * 0.5, p.y - halo * 0.5, halo, halo);
          ctx.restore();
        }
        framePickables.push({ kind: 'body', id: 'moon', x: p.x, y: p.y, radius: Math.max(15, Math.min(R + 6, 90)), priority: 4.4 });
        bodyLabelItems.push({
          x: p.x,
          y: p.y,
          text: `月球 · ${context.moonPhaseName} ${Math.round(body.phaseFraction * 100)}%`,
          color: nvColor(244, 238, 218, 0.95),
          priority: 4.2
        });
      } else {
        const planetLimit = 1.5 + 7.2 * dark + (cam.fov < 35 ? 1.2 : 0);
        if (body.magnitude > planetLimit) continue;
        const R = glBodyIds.has(body.id)
          ? clamp((body.angularRadiusDeg * DEG * basis.scale) / Math.max(0.25, p.depth), 3.2, 160)
          : planetDisplayRadius(body.magnitude, 'planet', cam.fov);
        if (!glBodyIds.has(body.id)) {
          const glowSize = clamp(R * 10, 14, 100);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = clamp(0.62 - body.magnitude * 0.045, 0.25, 0.72);
          ctx.drawImage(getGlowSprite(body.color), p.x - glowSize * 0.5, p.y - glowSize * 0.5, glowSize, glowSize);
          ctx.restore();
          ctx.fillStyle = rgba(body.color, 1);
          ctx.beginPath();
          ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
          ctx.fill();
        }
        framePickables.push({ kind: 'body', id: body.id, x: p.x, y: p.y, radius: Math.max(11, Math.min(R + 7, 50)), priority: 3.8 });
        bodyLabelItems.push({
          x: p.x,
          y: p.y,
          text: `${body.name} ${body.symbol}`,
          color: nvColor(232, 236, 246, 0.94),
          priority: 3.5 - body.magnitude * 0.1
        });
      }
    }

    // Jupiter's 4 Galilean moons when zoomed in (FOV < 14°)
    if (jupBody && cam.fov < 14 && visibleAboveGround(jupBody.enu, 0)) {
      lastJupiterMoons = computeJupiterMoons(date, vecFromRaDec(jupBody.ra, jupBody.dec), jupBody.distAu);
      for (const m of lastJupiterMoons) {
        const enu = eqjToEnu(matrix, m.vector);
        const p = projectEnuVector(enu, basis);
        if (!p || p.x < -10 || p.x > w + 10 || p.y < -10 || p.y > h + 10) continue;
        const mr = clamp(2.1 + (6 - cam.fov) * 0.16, 1.8, 3.6);
        ctx.fillStyle = rgba(m.color, 0.96);
        ctx.beginPath();
        ctx.arc(p.x, p.y, mr, 0, Math.PI * 2);
        ctx.fill();
        framePickables.push({ kind: 'moon', id: m.id, x: p.x, y: p.y, radius: 10, priority: 3.2 });
        bodyLabelItems.push({ x: p.x, y: p.y, text: m.name, color: nvColor(220, 228, 242, 0.88), priority: 2.2 });
      }
    }

    // --- 6. Artificial Satellites (SGP4 + live trajectory arc) ------------
    if (toggles.satellites && preparedSats.length > 0) {
      if (Math.abs(simTimeMs - lastSatCacheMs) > (playing ? 120 : 1000) || lastSatStates.length === 0) {
        lastSatCacheMs = simTimeMs;
        lastSatStates = propagateSatellites(preparedSats, date, loc);
      }
      // Draw selected satellite trajectory arc first
      if (satTracks && selected?.kind === 'satellite') {
        const targetSat = preparedSats.find(s => s.id === selected!.id);
        if (targetSat) {
          const track = computeSatelliteTrack(targetSat, date, loc, 6, 14, 20);
          ctx.save();
          // Past track (dashed)
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = nvColor(168, 206, 228, 0.5);
          ctx.beginPath();
          let started = false;
          for (const pt of track) {
            if (pt.timeMs > simTimeMs) continue;
            if (showOpaqueGround && pt.alt < 0) { started = false; continue; }
            const p = projectEnuVector(pt.enu, basis);
            if (!p) { started = false; continue; }
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
          // Future track (solid glowing)
          ctx.setLineDash([]);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = nvColor(126, 224, 255, 0.78);
          ctx.beginPath();
          started = false;
          for (const pt of track) {
            if (pt.timeMs < simTimeMs) continue;
            if (showOpaqueGround && pt.alt < 0) { started = false; continue; }
            const p = projectEnuVector(pt.enu, basis);
            if (!p) { started = false; continue; }
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      const satLabels: PointLabelCandidate[] = [];
      for (const st of lastSatStates) {
        if (!satCategories[st.sat.category]) continue;
        if (showOpaqueGround && st.alt < 0.2) continue;
        if (!st.sunlit && st.sat.category !== 'station' && selected?.id !== st.sat.id && cam.fov > 45) continue;
        const p = projectEnuVector(st.enu, basis);
        if (!p || p.x < -12 || p.x > w + 12 || p.y < -12 || p.y > h + 12) continue;
        const isStation = st.sat.category === 'station';
        const isSel = selected?.kind === 'satellite' && selected.id === st.sat.id;
        const r = isStation || isSel ? 5.2 : st.sunlit ? 3.4 : 2.6;
        ctx.save();
        ctx.strokeStyle = isStation
          ? nvColor(255, 228, 152, 0.95)
          : st.sunlit
            ? nvColor(148, 226, 252, 0.88)
            : nvColor(126, 148, 174, 0.55);
        ctx.fillStyle = st.sunlit ? nvColor(255, 250, 232, 0.95) : nvColor(126, 148, 174, 0.65);
        ctx.lineWidth = isStation || isSel ? 1.5 : 1.1;
        // Diamond icon matching Stellarium satellite marker style
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - r);
        ctx.lineTo(p.x + r, p.y);
        ctx.lineTo(p.x, p.y + r);
        ctx.lineTo(p.x - r, p.y);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, isStation ? 2.1 : 1.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        framePickables.push({ kind: 'satellite', id: st.sat.id, x: p.x, y: p.y, radius: Math.max(12, r + 6), priority: isStation ? 3.9 : 2.8 });
        if (isStation || isSel || (st.sunlit && st.magnitude <= 4.2) || cam.fov < 35) {
          satLabels.push({
            x: p.x,
            y: p.y,
            text: st.sat.displayName,
            color: isStation ? nvColor(255, 232, 168, 0.95) : nvColor(168, 228, 250, 0.84),
            font: isStation ? '600 11.5px "Segoe UI", "Microsoft YaHei", sans-serif' : '11px "Segoe UI", "Microsoft YaHei", sans-serif',
            rank: isStation ? -5 : st.magnitude,
            kind: 'sat',
            id: st.sat.id
          });
        }
      }
      satLabels.sort((a, b) => a.rank - b.rank);
      let drawnSats = 0;
      for (const s of satLabels) {
        if (drawnSats >= (cam.fov < 35 ? 24 : 10) && s.kind === 'sat' && s.id !== selected?.id) continue;
        ctx.font = s.font;
        const pl = placeLabel(ctx, s.text, s.x, s.y, occupied, w, h, 8);
        if (!pl) continue;
        ctx.textAlign = pl.align;
        ctx.fillStyle = s.color;
        ctx.fillText(s.text, pl.tx, pl.ty);
        ctx.textAlign = 'left';
        occupied.push(pl.box);
        drawnSats++;
      }
    }

    // --- 7. Meteor shower radiants & subtle animated streaks --------------
    if (toggles.meteorShowers && dark > 0.3) {
      drawMeteorShowers(ctx, basis, matrix, date, w, h, showOpaqueGround, perfNow);
    }

    // --- 8. Labels (collision-free) ---------------------------------------
    bodyLabelItems.sort((a, b) => a.priority - b.priority);
    for (const item of bodyLabelItems) {
      ctx.font = '12.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      const pl = placeLabel(ctx, item.text, item.x, item.y, occupied, w, h, 10);
      if (pl) {
        ctx.textAlign = pl.align;
        ctx.fillStyle = item.color;
        ctx.fillText(item.text, pl.tx, pl.ty);
        ctx.textAlign = 'left';
        occupied.push(pl.box);
      }
    }

    if (toggles.constellationNames && sunAlt < 2) {
      const conColor = nvColor(194, 218, 240, 0.48 + 0.25 * clamp(starVis + 0.2, 0, 1));
      ctx.font = '13.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      for (const con of PLANETARIUM_CONSTELLATIONS) {
        const enu = eqjToEnu(matrix, con.labelEnuVector);
        if (!visibleAboveGround(enu, 0.4)) continue;
        const p = projectEnuVector(enu, basis);
        if (!p || p.x < 12 || p.x > w - 12 || p.y < 12 || p.y > h - 12) continue;
        const pl = placeLabel(ctx, con.name, p.x, p.y, occupied, w, h, 5);
        if (!pl) continue;
        ctx.textAlign = pl.align;
        ctx.fillStyle = conColor;
        ctx.fillText(con.name, pl.tx, pl.ty);
        ctx.textAlign = 'left';
        occupied.push(pl.box);
        framePickables.push({ kind: 'constellation', id: con.id, x: p.x, y: p.y, radius: 24, priority: 1.8 });
      }
    }

    if (toggles.chineseAsterisms) {
      ctx.font = '11.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      for (const asterism of PLANETARIUM_CHINESE_ASTERISMS) {
        const enu = eqjToEnu(matrix, asterism.labelVector);
        if (!visibleAboveGround(enu, 0.35)) continue;
        const p = projectEnuVector(enu, basis);
        if (!p || p.x < 12 || p.x > w - 12 || p.y < 12 || p.y > h - 12) continue;
        const pl = placeLabel(ctx, asterism.name, p.x, p.y, occupied, w, h, 5);
        if (!pl) continue;
        ctx.textAlign = pl.align;
        ctx.fillStyle = nvColor(238, 205, 162, 0.72);
        ctx.fillText(asterism.name, pl.tx, pl.ty);
        ctx.textAlign = 'left';
        occupied.push(pl.box);
      }
    }

    let dsoCount = 0;
    const dsoCap = cam.fov < 25 ? 28 : 14;
    for (const c of dsoLabelCandidates) {
      if (dsoCount >= dsoCap) break;
      ctx.font = c.font;
      const pl = placeLabel(ctx, c.text, c.x, c.y, occupied, w, h, 9);
      if (!pl) continue;
      ctx.textAlign = pl.align;
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, pl.tx, pl.ty);
      ctx.textAlign = 'left';
      occupied.push(pl.box);
      dsoCount++;
    }

    let starCount = 0;
    const starCap = cam.fov < 25 ? 30 : 20;
    for (const c of starLabelCandidates) {
      if (starCount >= starCap) break;
      ctx.font = c.font;
      const pl = placeLabel(ctx, c.text, c.x, c.y, occupied, w, h, 7);
      if (!pl) continue;
      ctx.textAlign = pl.align;
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, pl.tx, pl.ty);
      ctx.textAlign = 'left';
      occupied.push(pl.box);
      starCount++;
    }

    // --- 9. Horizon ring & cardinal markers -------------------------------
    if (groundOpacity < 0.78) {
      drawHorizonReferenceRing(ctx, basis, w, h, groundOpacity < 0.05 ? 0.42 : 0.34);
    } else {
      drawCardinalLabels(ctx, basis, w, h);
    }

    // --- 10. Camera sensor framing overlay (O) ----------------------------
    if (toggles.cameraOverlay) {
      drawCameraFramingOverlay(ctx, basis, w, h);
    }

    // --- 11. Selected target reticle --------------------------------------
    if (selected) {
      const target = framePickables.find(p => p.kind === selected!.kind && p.id === selected!.id);
      if (target) drawReticle(ctx, target.x, target.y, Math.max(12, target.radius + 5), tracking);
    }

    pickables = framePickables;
  }

  function draw2dFallbackSky(
    ctx: CanvasRenderingContext2D,
    basis: SkyCameraBasis,
    matrix: Rotation3,
    context: ReturnType<typeof computeSkyContext>,
    palette: { zenith: [number, number, number]; horizon: [number, number, number] },
    w: number,
    h: number,
    dark: number,
    starVis: number,
    showOpaqueGround: boolean,
    showAtmo: boolean,
    zoomBoost: number
  ) {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, rgbCss(skyColorAtAltitude(65, palette)));
    bg.addColorStop(1, rgbCss(skyColorAtAltitude(5, palette)));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    if (toggles.milkyWay && dark > 0.04) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (const p of MILKY_WAY_PARTICLES) {
        if (p.streak) continue;
        const enu = eqjToEnu(matrix, p.vector);
        if (showOpaqueGround && enu[2] < -0.15) continue;
        const sp = projectEnuVector(enu, basis);
        if (!sp) continue;
        const sz = clamp((p.sizeDeg * DEG * 2 * basis.scale) / Math.max(0.35, sp.depth), 10, 480);
        ctx.globalAlpha = clamp(p.alpha * dark * 1.4, 0, 0.72);
        ctx.drawImage(getMilkySprite(p.tint), sp.x - sz * 0.5, sp.y - sz * 0.5, sz, sz);
      }
      ctx.globalCompositeOperation = 'source-over';
      for (const s of MILKY_WAY_STARS) {
        const enu = eqjToEnu(matrix, s.vector);
        if (showOpaqueGround && enu[2] < 0) continue;
        const sp = projectEnuVector(enu, basis);
        if (!sp) continue;
        ctx.globalAlpha = clamp(s.alpha * dark, 0, 0.85);
        ctx.fillStyle = s.color;
        ctx.fillRect(sp.x, sp.y, s.size, s.size);
      }
      ctx.restore();
    }
    const lim = gpuLimitingMagnitude(starVis, cam.fov);
    for (const st of PLANETARIUM_STARS) {
      if (st.mag > lim) continue;
      const enu = eqjToEnu(matrix, st.vector);
      if (showOpaqueGround && enu[2] < 0) continue;
      const sp = projectEnuVector(enu, basis);
      if (!sp) continue;
      const sz = Math.max(1, starAngularSize(st.mag, lim, zoomBoost));
      ctx.fillStyle = rgba(st.color, clamp(0.45 + starVis * 0.55, 0.3, 1));
      ctx.fillRect(sp.x - sz * 0.5, sp.y - sz * 0.5, sz, sz);
    }
    void context;
    void showAtmo;
  }

  function drawGreatCircle(
    ctx: CanvasRenderingContext2D,
    basis: SkyCameraBasis,
    matrix: Rotation3,
    vectors: Vec3[],
    color: string,
    dash: number[],
    label: string,
    w: number,
    h: number
  ) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let started = false;
    let labelPt: { x: number; y: number } | null = null;
    for (const v of vectors) {
      const p = projectEnuVector(eqjToEnu(matrix, v), basis);
      if (!p || p.x < -w || p.x > w * 2 || p.y < -h || p.y > h * 2) {
        started = false;
        continue;
      }
      if (!labelPt && p.x > 60 && p.x < w - 80 && p.y > 60 && p.y < h - 100) labelPt = p;
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (labelPt) {
      ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = color;
      ctx.fillText(label, labelPt.x + 6, labelPt.y - 6);
    }
    ctx.restore();
  }

  function drawMeridianLine(ctx: CanvasRenderingContext2D, basis: SkyCameraBasis, w: number, h: number) {
    ctx.save();
    ctx.strokeStyle = nvColor(152, 232, 184, 0.36);
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (const az of [0, 180]) {
      let started = false;
      for (let alt = -90; alt <= 90; alt += 3) {
        const p = projectEnuVector(horToEnu(altAzToHor(alt, az)), basis);
        if (!p || p.x < -w || p.x > w * 2 || p.y < -h || p.y > h * 2) {
          started = false;
          continue;
        }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  function drawMeteorShowers(
    ctx: CanvasRenderingContext2D,
    basis: SkyCameraBasis,
    matrix: Rotation3,
    date: Date,
    w: number,
    h: number,
    showOpaqueGround: boolean,
    perfNow: number
  ) {
    for (const shower of METEOR_SHOWERS) {
      const act = meteorShowerActivity(shower, date);
      if (act <= 0) continue;
      const enu = eqjToEnu(matrix, shower.vector);
      if (showOpaqueGround && enu[2] < 0) continue;
      const p = projectEnuVector(enu, basis);
      if (!p || p.x < 10 || p.x > w - 10 || p.y < 10 || p.y > h - 10) continue;
      ctx.save();
      ctx.strokeStyle = nvColor(168, 224, 255, 0.55 * act);
      ctx.lineWidth = 1.1;
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(p.x + Math.cos(a) * 5, p.y + Math.sin(a) * 5);
        ctx.lineTo(p.x + Math.cos(a) * 11, p.y + Math.sin(a) * 11);
        ctx.stroke();
      }
      ctx.font = '10.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = nvColor(186, 232, 255, 0.72 * act);
      ctx.fillText(`${shower.name} (ZHR ${shower.zhr})`, p.x + 13, p.y + 4);
      // Periodic gentle shooting star streak radiating away from radiant
      const cycle = (perfNow * 0.00028 + shower.ra * 0.01) % 1;
      if (cycle < 0.14) {
        const prog = cycle / 0.14;
        const ang = (Math.floor(perfNow / 3570) * 1.7 + shower.dec) % (Math.PI * 2);
        const startR = 35 + prog * 140;
        const tailLen = 34 * Math.sin(prog * Math.PI);
        const x0 = p.x + Math.cos(ang) * startR;
        const y0 = p.y + Math.sin(ang) * startR;
        const x1 = x0 + Math.cos(ang) * tailLen;
        const y1 = y0 + Math.sin(ang) * tailLen;
        const grad = ctx.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, nvColor(255, 255, 255, 0));
        grad.addColorStop(1, nvColor(235, 248, 255, 0.85 * act));
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawCameraFramingOverlay(ctx: CanvasRenderingContext2D, basis: SkyCameraBasis, w: number, h: number) {
    const halfW = Math.tan((cameraSpec.widthDeg * DEG) * 0.5) * basis.scale;
    const halfH = Math.tan((cameraSpec.heightDeg * DEG) * 0.5) * basis.scale;
    const rectW = halfW * 2;
    const rectH = halfH * 2;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate((cameraAngleDeg * DEG));
    const stroke = nvColor(255, 118, 98, 0.88);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-halfW, -halfH, rectW, rectH);
    // Rule-of-thirds guides
    ctx.strokeStyle = nvColor(255, 118, 98, 0.28);
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-halfW / 3, -halfH); ctx.lineTo(-halfW / 3, halfH);
    ctx.moveTo(halfW / 3, -halfH); ctx.lineTo(halfW / 3, halfH);
    ctx.moveTo(-halfW, -halfH / 3); ctx.lineTo(halfW, -halfH / 3);
    ctx.moveTo(-halfW, halfH / 3); ctx.lineTo(halfW, halfH / 3);
    ctx.stroke();
    // Crosshair center
    ctx.strokeStyle = stroke;
    ctx.beginPath();
    ctx.moveTo(-7, 0); ctx.lineTo(7, 0);
    ctx.moveTo(0, -7); ctx.lineTo(0, 7);
    ctx.stroke();
    // Label badge with dark backing pill for crisp readability
    const badgeText = `${cameraSpec.label} (${cameraSpec.widthDeg}° × ${cameraSpec.heightDeg}° · ${Math.round(cameraAngleDeg)}°)`;
    ctx.font = '600 11px "Segoe UI", "Microsoft YaHei", sans-serif';
    const bw = ctx.measureText(badgeText).width + 12;
    ctx.fillStyle = nightVision ? 'rgba(30,4,4,0.82)' : 'rgba(8,14,22,0.78)';
    ctx.fillRect(-halfW, -halfH - 22, bw, 18);
    ctx.fillStyle = stroke;
    ctx.fillText(badgeText, -halfW + 6, -halfH - 9);
    ctx.restore();
  }

  function drawHorizontalGrid(
    ctx: CanvasRenderingContext2D,
    basis: SkyCameraBasis,
    w: number,
    h: number,
    cameraAz: number,
    showUnder: boolean
  ) {
    ctx.save();
    ctx.lineWidth = 0.75;
    ctx.strokeStyle = nvColor(155, 202, 217, 0.16);
    ctx.beginPath();
    const alts = showUnder ? [-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75] : [-15, 0, 15, 30, 45, 60, 75];
    for (const alt of alts) {
      let started = false;
      for (let az = 0; az <= 360; az += 4) {
        const p = projectEnuVector(horToEnu(altAzToHor(alt, az)), basis);
        if (!p) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
      }
    }
    const minAlt = showUnder ? -90 : -15;
    for (let az = 0; az < 360; az += 30) {
      let started = false;
      for (let alt = minAlt; alt <= 90; alt += 3) {
        const p = projectEnuVector(horToEnu(altAzToHor(alt, az)), basis);
        if (!p) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.fillStyle = nvColor(168, 202, 222, 0.55);
    ctx.textAlign = 'center';
    for (const alt of showUnder ? [-60, -30, 0, 30, 60] : [0, 30, 60]) {
      for (let delta = -120; delta <= 120; delta += 30) {
        const p = projectEnuVector(horToEnu(altAzToHor(alt, cameraAz + delta)), basis);
        if (p && p.x > 20 && p.x < w - 20 && p.y > 20 && p.y < h - 20) ctx.fillText(`${alt}°`, p.x, p.y - 4);
      }
    }
    ctx.textAlign = 'left';
    ctx.restore();
  }

  function drawEquatorialGrid(ctx: CanvasRenderingContext2D, basis: SkyCameraBasis, matrix: Rotation3, w: number, h: number) {
    ctx.save();
    ctx.lineWidth = 0.75;
    ctx.strokeStyle = nvColor(155, 202, 217, 0.14);
    ctx.beginPath();
    for (const dec of [-60, -30, 0, 30, 60]) {
      let started = false;
      for (let ra = 0; ra <= 360; ra += 5) {
        const p = projectEnuVector(equatorialToEnu(matrix, vecFromRaDec(ra, dec)), basis);
        if (!p) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
      }
    }
    for (let ra = 0; ra < 360; ra += 30) {
      let started = false;
      for (let dec = -85; dec <= 85; dec += 5) {
        const p = projectEnuVector(equatorialToEnu(matrix, vecFromRaDec(ra, dec)), basis);
        if (!p) { started = false; continue; }
        if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.fillStyle = nvColor(168, 202, 222, 0.55);
    for (let ra = 0; ra < 360; ra += 30) {
      const p = projectEnuVector(equatorialToEnu(matrix, vecFromRaDec(ra, 0)), basis);
      if (p && p.x > 24 && p.x < w - 24 && p.y > 20 && p.y < h - 20) ctx.fillText(`${ra / 15}h`, p.x, p.y - 4);
    }
    ctx.restore();
  }

  function drawConstellationArt(
    ctx: CanvasRenderingContext2D,
    basis: SkyCameraBasis,
    matrix: Rotation3,
    w: number,
    h: number,
    darkness: number,
    showUnder: boolean
  ) {
    // Fade artwork smoothly out at telescope zoom (< 18°) so deep-sky photos stay crisp
    const fade = clamp((104 - cam.fov) / 56, 0.08, 1) * clamp((cam.fov - 8) / 12, 0, 1);
    const alpha = (0.28 + 0.24 * darkness) * fade * (nightVision ? 0.55 : 1);
    if (alpha < 0.025) return;
    const camHalfDiagRad = Math.atan(Math.hypot(w * 0.5, h * 0.5) / Math.max(1, basis.scale));

    const drawTexturedTriangle = (
      img: HTMLImageElement,
      s0: [number, number],
      s1: [number, number],
      s2: [number, number],
      d0: { x: number; y: number } | null,
      d1: { x: number; y: number } | null,
      d2: { x: number; y: number } | null,
      imgW: number,
      imgH: number,
      expectedDiagPx: number
    ) => {
      if (!d0 || !d1 || !d2) return;
      const minX = Math.min(d0.x, d1.x, d2.x);
      const maxX = Math.max(d0.x, d1.x, d2.x);
      const minY = Math.min(d0.y, d1.y, d2.y);
      const maxY = Math.max(d0.y, d1.y, d2.y);
      if (maxX < -4 || minX > w + 4 || maxY < -4 || minY > h + 4) return;
      const maxEdgePx = Math.max(
        Math.hypot(d1.x - d0.x, d1.y - d0.y),
        Math.hypot(d2.x - d1.x, d2.y - d1.y),
        Math.hypot(d0.x - d2.x, d0.y - d2.y)
      );
      const stretch = maxEdgePx / Math.max(1, expectedDiagPx);
      if (!Number.isFinite(stretch) || stretch > 3.6) return;
      const cellAlpha = alpha * clamp((3.6 - stretch) / 1.6, 0, 1);
      if (cellAlpha < 0.012) return;
      const affine = computeAffine([
        { x: s0[0], y: s0[1], X: d0.x, Y: d0.y },
        { x: s1[0], y: s1[1], X: d1.x, Y: d1.y },
        { x: s2[0], y: s2[1], X: d2.x, Y: d2.y }
      ]);
      if (!affine) return;
      const cx = (d0.x + d1.x + d2.x) / 3;
      const cy = (d0.y + d1.y + d2.y) / 3;
      const expand = (p: { x: number; y: number }) => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const len = Math.hypot(dx, dy) || 1;
        return { x: p.x + (dx / len) * 0.45, y: p.y + (dy / len) * 0.45 };
      };
      const e0 = expand(d0);
      const e1 = expand(d1);
      const e2 = expand(d2);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(e0.x, e0.y);
      ctx.lineTo(e1.x, e1.y);
      ctx.lineTo(e2.x, e2.y);
      ctx.closePath();
      ctx.clip();
      ctx.globalAlpha = cellAlpha;
      ctx.transform(affine[0], affine[1], affine[2], affine[3], affine[4], affine[5]);
      ctx.drawImage(img, 0, 0, imgW, imgH);
      ctx.restore();
    };

    for (const art of PLANETARIUM_CONSTELLATION_ART) {
      const setup = getArtSetup(art);
      if (!setup) continue;
      const centerEnu = eqjToEnu(matrix, setup.boundCenter);
      const centerAltRad = Math.asin(clamp(centerEnu[2], -1, 1));
      if (!showUnder && centerAltRad + setup.boundRadiusRad < -0.02) continue;
      const cosSep =
        centerEnu[0] * basis.forward[0] +
        centerEnu[1] * basis.forward[1] +
        centerEnu[2] * basis.forward[2];
      const angSep = Math.acos(clamp(cosSep, -1, 1));
      if (angSep > camHalfDiagRad + setup.boundRadiusRad + 0.04) continue;

      const img = loadArtImage(setup.file);
      if (!img) continue;
      const n = setup.grid;
      const cols = n + 1;
      const imgW = setup.width;
      const imgH = setup.height;
      const verts: ({ x: number; y: number } | null)[] = new Array(cols * cols);
      let anyValid = false;
      for (let iy = 0; iy <= n; iy++) {
        for (let ix = 0; ix <= n; ix++) {
          const vec = constellationArtPixelToEqj(setup, (ix / n) * imgW, (iy / n) * imgH);
          if (!vec) { verts[iy * cols + ix] = null; continue; }
          const p = projectEnuVector(eqjToEnu(matrix, vec), basis);
          if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { verts[iy * cols + ix] = null; continue; }
          verts[iy * cols + ix] = { x: p.x, y: p.y };
          anyValid = true;
        }
      }
      if (!anyValid) continue;
      const expectedDiagPx = Math.max(2, setup.cellDiagRad * basis.scale);
      for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
          const tl = verts[iy * cols + ix];
          const tr = verts[iy * cols + ix + 1];
          const bl = verts[(iy + 1) * cols + ix];
          const br = verts[(iy + 1) * cols + ix + 1];
          if (!tl && !tr && !bl && !br) continue;
          const u0 = (ix / n) * imgW;
          const u1 = ((ix + 1) / n) * imgW;
          const v0 = (iy / n) * imgH;
          const v1 = ((iy + 1) / n) * imgH;
          drawTexturedTriangle(img, [u0, v0], [u1, v0], [u0, v1], tl, tr, bl, imgW, imgH, expectedDiagPx);
          drawTexturedTriangle(img, [u1, v0], [u1, v1], [u0, v1], tr, br, bl, imgW, imgH, expectedDiagPx);
        }
      }
    }
  }

  function drawCardinalLabels(ctx: CanvasRenderingContext2D, basis: SkyCameraBasis, w: number, h: number) {
    const labels: Record<number, string> = { 0: '北', 45: '东北', 90: '东', 135: '东南', 180: '南', 225: '西南', 270: '西', 315: '西北' };
    ctx.save();
    for (let az = 0; az < 360; az += 45) {
      const cardinal = az % 90 === 0;
      const p = projectEnuVector(horToEnu(altAzToHor(cardinal ? 2.1 : 1.5, az)), basis);
      if (!p || p.x < 10 || p.x > w - 10 || p.y < 14 || p.y > h - 10) continue;
      ctx.font = cardinal ? '600 18px "Segoe UI", "Microsoft YaHei", sans-serif' : '12px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.shadowColor = 'rgba(6,12,22,0.72)';
      ctx.shadowBlur = 5;
      ctx.fillStyle = cardinal ? nvColor(232, 242, 252, 0.92) : nvColor(194, 216, 234, 0.72);
      ctx.fillText(labels[az], p.x, p.y);
    }
    ctx.textAlign = 'left';
    ctx.restore();
  }

  function drawHorizonReferenceRing(ctx: CanvasRenderingContext2D, basis: SkyCameraBasis, w: number, h: number, alpha: number) {
    ctx.save();
    ctx.strokeStyle = nvColor(142, 204, 226, alpha);
    ctx.lineWidth = 1.1;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    let prev: { x: number; y: number } | null = null;
    for (let az = 0; az <= 360; az += 2) {
      const p = projectEnuVector(horToEnu(altAzToHor(0, az)), basis);
      if (!p || p.x < -w * 2 || p.x > w * 3 || p.y < -h * 2 || p.y > h * 3) { prev = null; continue; }
      if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > Math.max(w, h) * 0.6) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
      prev = p;
    }
    ctx.stroke();
    ctx.setLineDash([]);
    drawCardinalLabels(ctx, basis, w, h);
    for (const [alt, label] of [[90, '天顶 +90°'], [-90, '天底 −90°']] as const) {
      const p = projectEnuVector(horToEnu(altAzToHor(alt, 0)), basis);
      if (!p || p.x < 18 || p.x > w - 18 || p.y < 18 || p.y > h - 18) continue;
      ctx.strokeStyle = nvColor(155, 202, 217, 0.5);
      ctx.beginPath();
      ctx.moveTo(p.x - 6, p.y); ctx.lineTo(p.x + 6, p.y);
      ctx.moveTo(p.x, p.y - 6); ctx.lineTo(p.x, p.y + 6);
      ctx.stroke();
      ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = nvColor(168, 214, 230, 0.72);
      ctx.fillText(label, p.x + 9, p.y + 4);
    }
    ctx.restore();
  }

  function drawReticle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, locked: boolean) {
    ctx.save();
    ctx.strokeStyle = locked ? nvColor(255, 198, 108, 0.95) : nvColor(165, 214, 228, 0.92);
    ctx.lineWidth = locked ? 1.6 : 1.3;
    const corner = Math.max(5, r * 0.36);
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(x + sx * r, y + sy * r - sy * corner);
      ctx.lineTo(x + sx * r, y + sy * r);
      ctx.lineTo(x + sx * r - sx * corner, y + sy * r);
    }
    ctx.stroke();
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Day timeline gradient
  // -------------------------------------------------------------------------

  const trackCache = new Map<string, string>();
  function buildDayTrackGradient(day: Date, loc: GeoLocation): string {
    const key = `${localDateKey(day)}:${loc.latitude.toFixed(2)}:${loc.longitude.toFixed(2)}`;
    const cached = trackCache.get(key);
    if (cached) return cached;
    const stops: string[] = [];
    const start = day.getTime();
    for (let i = 0; i <= 24; i++) {
      const frac = i / 24;
      const alt = sunAltitudeAt(new Date(start + frac * 86_400_000), loc);
      const rgb = skyColorAtAltitude(22, skyPalette(alt, 0));
      stops.push(`${rgbCss(rgb, 0.95)} ${(frac * 100).toFixed(1)}%`);
    }
    const gradient = `linear-gradient(90deg, ${stops.join(', ')})`;
    if (trackCache.size > 32) trackCache.clear();
    trackCache.set(key, gradient);
    return gradient;
  }

  // -------------------------------------------------------------------------
  // Interaction loop, pointer & keyboard shortcuts
  // -------------------------------------------------------------------------

  function findPickableAt(x: number, y: number): Pickable | null {
    let best: Pickable | null = null;
    let bestScore = Infinity;
    for (const item of pickables) {
      const d = Math.hypot(item.x - x, item.y - y);
      const threshold = Math.max(18, item.radius + 7);
      if (d > threshold) continue;
      const score = d - item.priority * 3.5;
      if (score < bestScore) { bestScore = score; best = item; }
    }
    return best;
  }

  function updateCursor(hover: Pickable | null) {
    let next: 'grab' | 'grabbing' | 'pointer' = 'grab';
    if (drag) next = 'grabbing';
    else if (hover) next = 'pointer';
    if (next !== currentCursor && canvasEl) {
      currentCursor = next;
      canvasEl.style.cursor = next;
    }
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    let liveMs = simMs;
    if (playing) {
      liveMs = playAnchorMs + (now - playAnchorPerf) * speed;
      if (now - lastUiSync > 180) {
        lastUiSync = now;
        simMs = liveMs;
      }
    }

    // Smooth spherical Fly-To animation
    if (flyAnim) {
      const t = clamp((now - flyAnim.startMs) / flyAnim.durationMs, 0, 1);
      const ease = 1 - Math.pow(1 - t, 3);
      cam.az = norm360(flyAnim.fromAz + shortestAzDelta(flyAnim.fromAz, flyAnim.toAz) * ease);
      cam.alt = clamp(flyAnim.fromAlt + (flyAnim.toAlt - flyAnim.fromAlt) * ease, -89.5, 89.5);
      // Logarithmic FOV zoom feel
      cam.fov = flyAnim.fromFov * Math.pow(flyAnim.toFov / flyAnim.fromFov, ease);
      fovBadge = formatFov(cam.fov);
      dirty = true;
      if (t >= 1) {
        flyAnim = null;
        scheduleSaveCamera();
      }
    } else if (tracking && selected && !drag) {
      const pos = getTargetAltAz(selected, new Date(liveMs), location);
      if (pos) {
        const dAz = shortestAzDelta(cam.az, pos.az);
        const dAlt = pos.alt - cam.alt;
        if (Math.abs(dAz) > 0.01 || Math.abs(dAlt) > 0.01) {
          cam.az = norm360(cam.az + dAz);
          cam.alt = clamp(cam.alt + dAlt, -89.5, 89.5);
          dirty = true;
        }
      }
    }

    const shouldDraw = dirty || (playing && now - lastDrawPerf >= 30);
    if (shouldDraw) {
      dirty = false;
      lastDrawPerf = now;
      drawSky(liveMs, now);
    }

    if (hoverPending && !drag && hoverPos && lastDrawMatrix && lastDrawBasis) {
      hoverPending = false;
      const reading = screenToSkyReading(hoverPos.x, hoverPos.y, lastDrawBasis, lastDrawMatrix);
      const prev = hoverReading;
      if (
        !prev ||
        Math.abs(prev.alt - reading.alt) > 0.04 ||
        Math.abs(prev.az - reading.az) > 0.04 ||
        Math.abs(prev.ra - reading.ra) > 0.04 ||
        Math.abs(prev.dec - reading.dec) > 0.04
      ) {
        hoverReading = reading;
      }
      updateCursor(findPickableAt(hoverPos.x, hoverPos.y));
    }
  }

  function pointerCoords(event: PointerEvent): { x: number; y: number } {
    const rect = canvasEl.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function handlePointerDown(event: PointerEvent) {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) active.blur();
    searchOpen = false;
    flyAnim = null;
    const pos = pointerCoords(event);
    drag = { pointerId: event.pointerId, lastX: pos.x, lastY: pos.y, startX: pos.x, startY: pos.y, moved: false };
    try { canvasEl.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    updateCursor(null);
    hoverReading = null;
    event.preventDefault();
  }

  function handlePointerMove(event: PointerEvent) {
    const pos = pointerCoords(event);
    if (drag && event.pointerId === drag.pointerId) {
      const dx = pos.x - drag.lastX;
      const dy = pos.y - drag.lastY;
      if (Math.hypot(pos.x - drag.startX, pos.y - drag.startY) > 3.5) {
        drag.moved = true;
        tracking = false;
      }
      drag.lastX = pos.x;
      drag.lastY = pos.y;
      if (drag.moved) {
        const degPerPx = cam.fov / Math.max(1, cssH);
        cam.az = norm360(cam.az - dx * degPerPx * 1.02);
        cam.alt = clamp(cam.alt + dy * degPerPx * 1.02, -89.5, 89.5);
        dirty = true;
        scheduleSaveCamera();
      }
      return;
    }
    hoverPos = pos;
    hoverPending = true;
  }

  function handlePointerUp(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const pos = pointerCoords(event);
    const wasMoved = drag.moved;
    drag = null;
    try { canvasEl.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (!wasMoved) {
      const picked = findPickableAt(pos.x, pos.y);
      selected = picked ? { kind: picked.kind, id: picked.id } : null;
      if (!picked) tracking = false;
    }
    hoverPos = pos;
    hoverPending = true;
    updateCursor(null);
    invalidate();
  }

  function handlePointerCancel(event: PointerEvent) {
    if (drag && event.pointerId === drag.pointerId) {
      drag = null;
      updateCursor(null);
    }
  }

  function handlePointerLeave() {
    if (!drag) {
      hoverPos = null;
      hoverReading = null;
      updateCursor(null);
    }
  }

  function handleWheel(event: WheelEvent) {
    event.preventDefault();
    flyAnim = null;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    const factor = Math.exp(delta * 0.0012);
    const nextFov = clamp(cam.fov * factor, 0.4, 120);
    if (Math.abs(nextFov - cam.fov) < 0.005) return;
    cam.fov = nextFov;
    fovBadge = formatFov(cam.fov);
    dirty = true;
    hoverPending = true;
    scheduleSaveCamera();
  }

  function handleFullscreenChange() {
    fullscreen = !!document.fullscreenElement && document.fullscreenElement === cardEl;
    invalidate();
  }

  function handleKeyDown(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      toggleSearch();
      return;
    }
    if (event.key === 'Escape') {
      if (searchOpen) searchOpen = false;
      else if (settingsOpen) settingsOpen = false;
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const isTextInput =
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range');
      if (isTextInput) return;
    }
    const key = event.key.toLowerCase();
    if (key === 'g') cycleGroundMode();
    else if (key === 'a') toggleLayer('atmosphere');
    else if (key === 'm') toggleLayer('milkyWay');
    else if (key === 'c') toggleLayer('constellationLines');
    else if (key === 'r') toggleLayer('constellationArt');
    else if (key === 'v') toggleLayer('constellationNames');
    else if (key === 'o') toggleLayer('cameraOverlay');
    else if (key === 'n') { nightVision = !nightVision; invalidate(); }
    else if (key === 't') toggleTracking();
    else if (key === '/') { event.preventDefault(); toggleSearch(); }
    else if (event.code === 'Space') { event.preventDefault(); togglePlay(); }
  }

  async function loadTieredStarCatalogs(renderer: PlanetariumGlRenderer) {
    try {
      const midResp = await fetch('planetarium/stars-mid.bin');
      if (midResp.ok) {
        const mid = unpackStarBinary(await midResp.arrayBuffer());
        renderer.uploadStarsMid(mid);
        loadedStarCount = mid.count;
      }
      const deepResp = await fetch('planetarium/stars-deep.bin');
      if (deepResp.ok) {
        const deep = unpackStarBinary(await deepResp.arrayBuffer());
        renderer.uploadStarsDeep(deep);
        loadedStarCount = renderer.getStarCounts().mid + deep.count;
      }
    } catch {
      /* gracefully keep 2D star subset if offline fetch fails */
    }
  }

  onMount(() => {
    ctx2d = canvasEl.getContext('2d');
    try {
      glRenderer = new PlanetariumGlRenderer(glCanvasEl, () => { dirty = true; });
      glRenderer.setDsoCatalog(DSO_TEXTURES);
      glActive = true;
      void loadTieredStarCatalogs(glRenderer);
    } catch {
      glRenderer = null;
      glActive = false;
    }

    // Load fresher cached TLEs if desktop backend has them
    void backend.loadCachedSatelliteTles().then(cached => {
      if (cached && cached.satellites?.length) {
        satPayload = cached;
        preparedSats = prepareSatellites(cached.satellites);
        lastSatCacheMs = 0;
        invalidate();
      }
    });

    const resize = () => {
      if (!stageEl || !canvasEl || !glCanvasEl) return;
      const rect = stageEl.getBoundingClientRect();
      cssW = Math.max(320, Math.round(rect.width));
      cssH = Math.max(260, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(cssW * dpr);
      const ph = Math.round(cssH * dpr);
      canvasEl.width = pw;
      canvasEl.height = ph;
      glCanvasEl.width = pw;
      glCanvasEl.height = ph;
      dirty = true;
    };
    resize();
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stageEl);
    canvasEl.addEventListener('wheel', handleWheel, { passive: false });
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', handleKeyDown);
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
      canvasEl?.removeEventListener('wheel', handleWheel);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', handleKeyDown);
      glRenderer?.dispose();
      glRenderer = null;
      if (saveTimer) clearTimeout(saveTimer);
    };
  });
</script>

<div class="planetarium-card" class:night-vision={nightVision} bind:this={cardEl}>
  <div class="sky-stage" bind:this={stageEl}>
    <canvas bind:this={glCanvasEl} class="sky-gl-canvas" aria-hidden="true"></canvas>
    <canvas
      bind:this={canvasEl}
      class="sky-canvas"
      aria-label="交互式实时数字星空模拟器"
      onpointerdown={handlePointerDown}
      onpointermove={handlePointerMove}
      onpointerup={handlePointerUp}
      onpointercancel={handlePointerCancel}
      onpointerleave={handlePointerLeave}
    ></canvas>

    <!-- Top-left HUD -->
    <div class="sky-hud">
      <div class="sky-hud-top">
        <div class="sky-hud-clock">
          <strong>{weekdayLabel}</strong>
          <span class="sky-hud-time">{clockLabel}</span>
          <small>{tzLabel}</small>
        </div>
        <button
          class="sky-loc-btn"
          class:open={settingsOpen && settingsTab === 'place'}
          onclick={() => openSettings('place')}
          title="切换观测地点与全景地景"
        >
          <MapPin size={14} />
          <span>{locationName}</span>
          <ChevronDown size={12} />
        </button>
        <button
          class="sky-search-trigger"
          class:open={searchOpen}
          onclick={toggleSearch}
          title="全局搜索天体 / 卫星 (Ctrl+F)"
        >
          <Search size={14} />
          <span>搜索</span>
          <kbd>Ctrl+F</kbd>
        </button>
      </div>
      <div class="sky-hud-meta">
        <span class="sky-pill" data-phase={skyContext.twilight.key}>
          <i class="sky-phase-dot"></i>{skyContext.twilight.label}
        </span>
        {#if !toggles.atmosphere}
          <span class="sky-pill sky-pill-mode" title="已关闭大气散射（按 A 恢复）">无大气</span>
        {/if}
        {#if groundMode === 'xray'}
          <span class="sky-pill sky-pill-mode" title="低头向下看时地景自动半透明透视南天（按 G 切换模式）">自动透视</span>
        {:else if groundMode === 'off'}
          <span class="sky-pill sky-pill-mode" title="已完全隐藏地景（按 G 切换模式）">无地景</span>
        {/if}
        {#if mountMode === 'eq'}
          <span class="sky-pill sky-pill-mode">赤道仪</span>
        {/if}
        {#if nightVision}
          <span class="sky-pill sky-pill-nv">夜视红光</span>
        {/if}
        <span>
          {Math.abs(latitude).toFixed(2)}°{latitude >= 0 ? 'N' : 'S'} · {Math.abs(longitude).toFixed(2)}°{longitude >= 0 ? 'E' : 'W'}
        </span>
        <span>LST {lsHourLabel}</span>
        <span>FOV {fovBadge}</span>
        {#if glActive && loadedStarCount > 0}
          <span title="WebGL GPU 实时渲染 Hipparcos + Gaia DR3 星表">{(loadedStarCount / 10000).toFixed(1)}万星</span>
        {/if}
      </div>
      <div class="sky-hud-strip">
        <span>今夜暗夜 <b>{nightSummary.darkWindow}</b></span>
        <span>月相 <b>{nightSummary.moonPhaseName} {Math.round(nightSummary.moonIllumination * 100)}%</b></span>
        <span>行星 <b>{visiblePlanetsLabel}</b></span>
      </div>

      {#if searchOpen}
        <div class="sky-search-popover">
          <div class="sky-search-input-row">
            <Search size={14} />
            <input
              bind:this={searchInputEl}
              bind:value={searchQuery}
              type="text"
              placeholder="搜索恒星、星座、M31、木星、ISS、天宫…"
              onkeydown={e => {
                if (e.key === 'Enter' && searchResults.length > 0) selectSearchResult(searchResults[0]);
              }}
            />
            <button onclick={() => (searchOpen = false)} aria-label="关闭搜索"><X size={13} /></button>
          </div>
          <div class="sky-search-list">
            {#each searchResults as item}
              <button class="sky-search-item" onclick={() => selectSearchResult(item)}>
                <div>
                  <strong>{item.label}</strong>
                  <small>{item.subLabel}</small>
                </div>
                <span class="sky-search-badge">{item.badge}</span>
              </button>
            {:else}
              <div class="sky-search-empty">未找到匹配的天体或卫星</div>
            {/each}
          </div>
        </div>
      {/if}
    </div>

    <!-- Top-right actions -->
    <div class="sky-stage-actions">
      <button
        class:active={mountMode === 'eq'}
        title="切换经纬仪 / 赤道仪视角"
        aria-label="切换经纬仪 / 赤道仪视角"
        onclick={() => { mountMode = mountMode === 'eq' ? 'altaz' : 'eq'; invalidate(); }}
      >
        <Compass size={15} />
      </button>
      <button
        class:active={nightVision}
        title="切换夜视红光模式 (N)"
        aria-label="切换夜视红光模式"
        onclick={() => { nightVision = !nightVision; invalidate(); }}
      >
        <Eye size={15} />
      </button>
      <button
        class="sky-settings-btn"
        class:active={settingsOpen}
        title="打开星图详细设置、全景地景、卫星轨道与拍摄辅助"
        aria-label="星图详细设置"
        onclick={() => openSettings(settingsOpen ? settingsTab : 'place')}
      >
        <SlidersHorizontal size={15} />
        <span>设置</span>
      </button>
      <button title="重置视角" aria-label="重置视角" onclick={resetView}><RotateCcw size={15} /></button>
      <button
        title={fullscreen ? '退出全屏' : '全屏星空'}
        aria-label={fullscreen ? '退出全屏' : '全屏星空'}
        onclick={toggleFullscreen}
      >
        {#if fullscreen}<Minimize2 size={15} />{:else}<Maximize2 size={15} />{/if}
      </button>
    </div>

    <!-- Embedded detailed settings drawer -->
    <PlanetariumSettingsDrawer
      open={settingsOpen}
      tab={settingsTab}
      {activeAsset}
      {assets}
      {latitude}
      {longitude}
      {elevation}
      {presetId}
      {geoBusy}
      {geoStatus}
      landscapes={LANDSCAPES}
      {landscapeId}
      {groundMode}
      {milkyWayIntensity}
      {starScale}
      {deepSkyImages}
      {nightVision}
      {mountMode}
      cameraOverlay={toggles.cameraOverlay}
      {cameraAngleDeg}
      {satCategories}
      {satTracks}
      satCount={preparedSats.length}
      satUpdatedAt={satPayload.updatedAt}
      {satBusy}
      {satStatus}
      onTab={next => (settingsTab = next)}
      onClose={closeSettings}
      onPreset={onPresetChange}
      onLatitude={updateLatitude}
      onLongitude={updateLongitude}
      onElevation={updateElevation}
      onLocate={locateMe}
      onLandscape={id => { landscapeId = id; invalidate(); }}
      onGroundMode={m => { groundMode = m; invalidate(); }}
      onMilkyWayIntensity={v => { milkyWayIntensity = v; invalidate(); }}
      onStarScale={v => { starScale = v; invalidate(); }}
      onDeepSkyImages={v => { deepSkyImages = v; invalidate(); }}
      onNightVision={v => { nightVision = v; invalidate(); }}
      onMountMode={m => { mountMode = m; invalidate(); }}
      onCameraOverlay={v => { toggles.cameraOverlay = v; invalidate(); }}
      onCameraAngle={deg => { cameraAngleDeg = deg; invalidate(); }}
      onCameraSpec={spec => { cameraSpec = spec; }}
      onSatCategory={(cat, en) => { satCategories[cat] = en; invalidate(); }}
      onSatTracks={v => { satTracks = v; invalidate(); }}
      onRefreshSatellites={refreshSatellitesOnline}
    />

    <!-- Selected object card -->
    {#if selectedDisplay && !settingsOpen}
      <aside class="sky-object-card">
        <button class="sky-object-close" onclick={() => { selected = null; tracking = false; }} aria-label="关闭天体信息">
          <X size={14} />
        </button>
        <div class="sky-object-kind">{selectedDisplay.kindLabel}</div>
        <h3>{selectedDisplay.title}</h3>
        {#if selectedDisplay.subtitle}<p class="sky-object-sub">{selectedDisplay.subtitle}</p>{/if}
        <div class="sky-object-actions">
          <button class="sky-track-btn" class:active={tracking} onclick={toggleTracking}>
            <Crosshair size={13} /> {tracking ? '已锁定追踪 (T)' : '锁定追踪 (T)'}
          </button>
        </div>
        <div class="sky-object-grid">
          <div class="wide">
            <small>{selectedDisplay.coordLabel}</small>
            <strong>
              {#if selected?.kind === 'satellite'}
                {formatAngle(selectedDisplay.alt)} · {compassLabel(selectedDisplay.az)}
              {:else}
                {formatRa(selectedDisplay.ra)} · {formatDec(selectedDisplay.dec)}
              {/if}
            </strong>
          </div>
          <div class="wide">
            <small>此刻高度 / 方位</small>
            <strong>{formatAngle(selectedDisplay.alt)} · {compassLabel(selectedDisplay.az)}</strong>
          </div>
          <div>
            <small>视星等</small>
            <strong>{selectedDisplay.magnitude != null ? selectedDisplay.magnitude.toFixed(2) : '—'}</strong>
          </div>
          <div>
            <small>{selected?.kind === 'satellite' ? '下次过境' : '中天 / 最大高度'}</small>
            <strong>{selectedDisplay.transitLabel}</strong>
          </div>
          <div>
            <small>升起</small>
            <strong>{selectedDisplay.riseLabel}</strong>
          </div>
          <div>
            <small>落下</small>
            <strong>{selectedDisplay.setLabel}</strong>
          </div>
        </div>
        {#if selectedDisplay.note}<p class="sky-object-note">{selectedDisplay.note}</p>{/if}
      </aside>
    {/if}

    <!-- Cursor coordinate readout -->
    {#if hoverReading}
      <div class="sky-cursor-hud">
        <span>光标</span>
        <b>{formatAngle(hoverReading.alt)} · {cardinalDirection(hoverReading.az)}</b>
        <b>RA {formatRa(hoverReading.ra)}</b>
        <b>Dec {formatDec(hoverReading.dec)}</b>
      </div>
    {/if}

    <!-- Bottom time machine -->
    <div class="sky-timebar">
      <div class="sky-timebar-row">
        <div class="sky-time-controls">
          <button title="后退 1 天" onclick={() => stepTime(-86_400_000)}>−1天</button>
          <button title="后退 1 小时" onclick={() => stepTime(-3_600_000)}>−1时</button>
          <button
            class="sky-play-btn"
            class:playing
            title={playing ? '暂停时间流动 (空格)' : '让时间流动 (空格)'}
            aria-label={playing ? '暂停时间流动' : '播放时间流动'}
            onclick={togglePlay}
          >
            {#if playing}<Pause size={15} />{:else}<Play size={15} />{/if}
          </button>
          <button title="前进 1 小时" onclick={() => stepTime(3_600_000)}>+1时</button>
          <button title="前进 1 天" onclick={() => stepTime(86_400_000)}>+1天</button>
        </div>
        <div class="sky-time-fields">
          <input
            class="sky-date-input"
            type="date"
            value={dateInputValue}
            aria-label="日期"
            onchange={e => setDateValue((e.currentTarget as HTMLInputElement).value)}
          />
          <span class="sky-clock" title="本地时间"><Clock size={13} /> {clockLabel}</span>
          <select
            class="sky-speed-select"
            value={speed}
            aria-label="时间流速"
            onchange={e => setSpeed(Number((e.currentTarget as HTMLSelectElement).value))}
          >
            <option value={1}>1× 实时</option>
            <option value={60}>60× 1分/秒</option>
            <option value={600}>600× 10分/秒</option>
            <option value={3600}>3600× 1时/秒</option>
            <option value={86400}>86400× 1天/秒</option>
          </select>
        </div>
        <div class="sky-time-quick">
          <button onclick={goNow}>此刻</button>
          <button onclick={goTonight}>今晚 22:00</button>
          {#if photoTimeMs != null}
            <button onclick={applyPhotoTime} title="跳转到当前照片 EXIF 拍摄时间">
              <Camera size={12} /> 照片时间
            </button>
          {/if}
        </div>
      </div>
      <div class="sky-slider-row">
        <span>00</span>
        <input
          class="sky-time-slider"
          type="range"
          min="0"
          max="1439"
          step="5"
          value={Math.round(minutesOfDay)}
          style={`--sky-track: ${trackGradient}`}
          aria-label="一天中的时间"
          oninput={e => setMinutes(Number((e.currentTarget as HTMLInputElement).value))}
        />
        <span>24</span>
      </div>
    </div>
  </div>

  <div class="sky-layers-bar">
    <div class="sky-layer-chips">
      <span class="sky-layers-label"><Layers size={13} /> 图层</span>
      <button
        class="sky-layer-chip"
        class:active={groundMode !== 'off'}
        title="点击循环切换地景模式 (G)：低头自动透视 → 实体地景 → 隐藏地景"
        onclick={cycleGroundMode}
      >
        地景·{groundModeLabel}
      </button>
      {#each LAYER_META as layer}
        <button
          class="sky-layer-chip"
          class:active={toggles[layer.key]}
          aria-pressed={toggles[layer.key]}
          title={layer.title}
          onclick={() => toggleLayer(layer.key)}
        >
          {layer.label}
        </button>
      {/each}
    </div>
    <span class="sky-view-hint">低头自动透视南天 · 滚轮 0.4°–120° 无损缩放 · Ctrl+F 搜索天体与卫星</span>
  </div>
</div>
