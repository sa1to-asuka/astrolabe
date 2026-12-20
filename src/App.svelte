<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { animate } from 'motion';
  import {
    Aperture, ArrowUpRight, Calculator, Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp,
    CloudDownload, Compass, Copy, Download, Expand, ExternalLink, Eye, EyeOff, GitBranch, Hand, HardDrive,
    Layers3, LoaderCircle, LocateFixed, MapPin, Minus, MousePointer2, Plus, RefreshCw, RotateCcw, Ruler,
    ScanLine, Search, Settings2, ShieldCheck, Sparkles, Square, Trash2, Upload, X
  } from '@lucide/svelte';
  import { Button } from '$lib/components/ui/button';
  import { Slider } from '$lib/components/ui/slider';
  import * as backend from '$lib/backend';
  import { projectConstellations, projectStars, refineCatalogAlignment, selectDetectedGuideQuad, selectVerificationAnchors } from '$lib/sky';
  import {
    isDeepSkyCatalogReady,
    loadDeepSkyCatalog,
    projectChineseAsterisms,
    projectDeepSky,
    projectSeasonalPatterns
  } from '$lib/sky-catalogs';
  import { projectPlanets } from '$lib/planets';
  import { estimateWcsFovLabel, pixelToTanSky, projectEquatorialGrid, projectReferenceCurves } from '$lib/sky-grid';
  import { angularSeparationDeg, formatAngularDistance, formatDecDms, formatRaHms, type CelestialCardInfo } from '$lib/celestial-info';
  import type {
    AnnotationSettings, AnnotationStyle, CacheStats, CustomSkyPin, DetectedStar, ImageAsset, ImportedFolder, JobEvent,
    PixelPoint, PosterFrameOptions, RuntimeStatus, SolveAnchor, SolveResult, UpdateInfo, WorkspaceSession
  } from '$lib/types';
  import AnnotationPanel from '$lib/components/workspace/AnnotationPanel.svelte';
  import PhotoLibrary from '$lib/components/workspace/PhotoLibrary.svelte';
  import StatusBar from '$lib/components/workspace/StatusBar.svelte';
  import SolutionSummary from '$lib/components/workspace/SolutionSummary.svelte';
  import SkyOverlay from '$lib/components/workspace/SkyOverlay.svelte';
  import SolveProcess from '$lib/components/workspace/SolveProcess.svelte';
  import ImageProcessingWorkspace from '$lib/components/workspace/ImageProcessingWorkspace.svelte';
  import StackWorkspace from '$lib/components/workspace/StackWorkspace.svelte';
  import AstroToolboxWorkspace from '$lib/components/workspace/AstroToolboxWorkspace.svelte';
  import { buildSolveJsonExport, renderAnnotatedPng, renderAnnotatedSvg } from '$lib/export';

  let assets = $state<ImageAsset[]>([]);
  let activeAssetId = $state('');
  let solutionsByAsset = $state<Record<string, SolveResult>>({});

  const asset = $derived(assets.find(item => item.id === activeAssetId) ?? null);
  const solution = $derived(activeAssetId ? solutionsByAsset[activeAssetId] ?? null : null);
  const solvedIds = $derived(Object.keys(solutionsByAsset));

  let runtime = $state<RuntimeStatus | null>(null);
  let loading = $state(false);
  let busy = $state(false);
  let jobId = $state('');
  let status = $state('准备探索这片星空');
  let error = $state('');
  let toast = $state('');
  let elapsed = $state(0);
  let exporting = $state(false);
  let documentVersion = 0;
  let selected = $state('');
  let hidden = $state<string[]>([]);
  let query = $state('');
  let settingsOpen = $state(false);
  let compare = $state(false);
  let exampleMode = $state(false);
  let dragOver = $state(false);
  let workspaceMode = $state<'recognition' | 'stacking' | 'processing' | 'toolbox'>('recognition');
  let zoom = $state(1);
  let pan = $state({ x: 0, y: 0 });
  let dragging = $state(false);
  let canvasWidth = $state(800);
  let canvasHeight = $state(600);
  let viewport = $state<HTMLDivElement>();
  let fileInput: HTMLInputElement;
  let photo = $state<HTMLImageElement>();
  let opacity = $state([72]);
  let thickness = $state([1.4]);
  let textSize = $state([22]);
  let skyRange = $state([100]);
  let style = $state<AnnotationStyle>({ color: '#a9d8e8', opacity: 0.72, lineWidth: 1.4, fontSize: 22 });
  let annotation = $state<AnnotationSettings>({
    constellationLines: true, constellationFigures: true, constellationNames: true,
    starChineseNames: true, starDesignations: false, detectedStars: false,
    planets: true, brightDeepSky: true, seasonalStars: false, chineseAsterisms: false,
    messier: false, caldwell: false, melotte: false, ngcIc: false,
    equatorialGrid: false, eclipticEquator: false, galacticPlane: false
  });
  let skyTool = $state<'inspect' | 'ruler' | 'pin'>('inspect');
  let cursorSkyText = $state('');
  let inspectedCard = $state<CelestialCardInfo | null>(null);
  let rulerPoints = $state<PixelPoint[]>([]);
  let pinsByAsset = $state<Record<string, CustomSkyPin[]>>({});
  let editingPin = $state<CustomSkyPin | null>(null);
  let batchSolving = $state(false);
  let batchCancelRequested = false;
  let exportOptionsOpen = $state(false);
  let poster = $state<PosterFrameOptions>({
    enabled: false,
    theme: 'dark',
    title: '',
    location: '',
    author: '',
    showExif: true,
    showFov: true
  });
  let processEvent = $state<JobEvent | null>(null);
  let previewStars = $state<DetectedStar[]>([]);
  let solveAnchors = $state<SolveAnchor[]>([]);
  let seedGuides = $state<SolveAnchor[]>([]);
  let deepSkyCatalogReady = $state(isDeepSkyCatalogReady());
  let cacheStats = $state<CacheStats | null>(null);
  let cacheCleaning = $state(false);
  let selectedCacheScopes = $state<string[]>(['solves', 'processing']);
  let sessionRestored = $state(false);
  let sessionSaveTimer: number | undefined;
  let importedFolders = $state<ImportedFolder[]>([]);
  let excludedPaths = $state<string[]>([]);
  let solveOverlayHidden = $state(false);
  let solveRunToken = 0;
  let activeSolvePrevSolutions: Record<string, SolveResult> | null = null;
  const REPO_URL = 'https://github.com/sa1to-asuka/astrolabe';
  const RELEASES_URL = `${REPO_URL}/releases`;
  let updateChecking = $state(false);
  let updateInfo = $state<UpdateInfo | null>(null);
  let updateError = $state('');
  let updateInstalling = $state(false);
  let updateInstallMessage = $state('');
  let updateAutoChecked = false;

  function normalizePathKey(p: string): string {
    let s = p.replace(/\//g, '\\');
    if (s.startsWith('\\\\?\\')) s = s.slice(4);
    return s.toLowerCase();
  }

  function rememberFolder(path: string, recursive: boolean, preferRawOverJpg: boolean) {
    const key = normalizePathKey(path);
    importedFolders = [
      ...importedFolders.filter(f => normalizePathKey(f.path) !== key),
      { path, recursive, preferRawOverJpg }
    ];
  }

  const cacheColors: Record<string, string> = {
    previews: '#6ea8c4',
    solves: '#d8b46e',
    processing: '#9b8dd1',
    stacks: '#76c298',
    masters: '#e08982'
  };

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
    return `${(bytes / 1073741824).toFixed(2)} GB`;
  }

  function formatFileSize(bytes?: number | null): string {
    if (!bytes) return '';
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  async function checkUpdates() {
    if (!backend.desktop || updateChecking || updateInstalling) return;
    updateChecking = true;
    updateError = '';
    updateInstallMessage = '';
    try {
      updateInfo = await backend.checkForUpdates();
    } catch (e) {
      updateError = String(e);
    } finally {
      updateChecking = false;
    }
  }

  async function runSeamlessUpdate() {
    if (!updateInfo || updateInstalling || !updateInfo.hasUpdate) return;
    if (updateInfo.appMode === 'dev') {
      updateError = '当前为开发模式运行，请从 GitHub Releases 手动下载最新版本。';
      return;
    }
    if (!updateInfo.recommendedDownloadUrl || !updateInfo.recommendedAssetName) {
      updateError = '当前 Release 未包含可自动安装的更新包，请前往 GitHub Releases 手动下载。';
      return;
    }
    updateInstalling = true;
    updateError = '';
    updateInstallMessage = `正在下载更新包 ${updateInfo.recommendedAssetName}…`;
    try {
      await backend.installUpdate(updateInfo.recommendedDownloadUrl, updateInfo.recommendedAssetName);
      updateInstallMessage = '下载完成，应用即将自动关闭并执行无缝更新…';
    } catch (e) {
      updateError = String(e);
      updateInstallMessage = '';
      updateInstalling = false;
    }
  }

  function openExternal(url: string) {
    void backend.openExternalUrl(url).catch(e => (error = String(e)));
  }

  async function refreshCacheStats() {
    try {
      cacheStats = await backend.getCacheStats();
    } catch (e) {
      error = String(e);
    }
  }

  function toggleCacheScope(scope: string) {
    selectedCacheScopes = selectedCacheScopes.includes(scope)
      ? selectedCacheScopes.filter(s => s !== scope)
      : [...selectedCacheScopes, scope];
  }

  async function cleanSelectedCache() {
    if (!selectedCacheScopes.length || cacheCleaning) return;
    cacheCleaning = true;
    try {
      const before = cacheStats?.totalBytes ?? 0;
      const next = await backend.clearCache(selectedCacheScopes);
      cacheStats = next;
      const freed = Math.max(0, before - next.totalBytes);
      notify(`已清理缓存 · 释放 ${formatBytes(freed)}`);
    } catch (e) {
      error = String(e);
    } finally {
      cacheCleaning = false;
    }
  }

  function scheduleSessionSave() {
    if (!sessionRestored) return;
    if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
    sessionSaveTimer = window.setTimeout(() => {
      const assetPaths = assets
        .filter(a =>
          a.id !== 'example' &&
          a.kind !== 'stacked' &&
          a.kind !== 'processed' &&
          a.originalPath &&
          !a.originalPath.startsWith('blob:')
        )
        .map(a => a.originalPath)
        .filter((p): p is string => Boolean(p));
      const solutionsByPath: Record<string, SolveResult> = {};
      const pinsByPath: Record<string, CustomSkyPin[]> = {};
      for (const item of assets) {
        const sol = solutionsByAsset[item.id];
        if (sol && item.originalPath) {
          solutionsByPath[item.originalPath] = sol.log ? { ...sol, log: '' } : sol;
        }
        const ps = pinsByAsset[item.id];
        if (ps?.length && item.originalPath) pinsByPath[item.originalPath] = ps;
      }
      const activeItem = assets.find(a => a.id === activeAssetId);
      const session: WorkspaceSession = {
        schemaVersion: 1,
        savedAt: new Date().toISOString(),
        assetPaths,
        activePath: activeItem?.originalPath,
        solutionsByPath,
        pinsByPath,
        annotation: { ...annotation },
        style: { ...style },
        importedFolders: importedFolders.map(f => ({ ...f })),
        excludedPaths: [...excludedPaths]
      };
      void backend.saveWorkspaceSession(session).catch(() => {});
    }, 900);
  }

  $effect(() => {
    void assets.length;
    void activeAssetId;
    void Object.keys(solutionsByAsset).length;
    void style.color;
    void style.opacity;
    void style.lineWidth;
    void style.fontSize;
    void annotation.constellationLines;
    void annotation.constellationFigures;
    void annotation.constellationNames;
    void annotation.starChineseNames;
    void annotation.equatorialGrid;
    void annotation.eclipticEquator;
    void annotation.galacticPlane;
    void importedFolders.map(f => f.path).join('|');
    void excludedPaths.join('|');
    untrack(() => scheduleSessionSave());
  });

  $effect(() => {
    if (settingsOpen) {
      untrack(() => {
        void refreshCacheStats();
        if (!updateAutoChecked && backend.desktop) {
          updateAutoChecked = true;
          void checkUpdates();
        }
      });
    }
  });

  const constellationProjectionCache = new WeakMap<SolveResult, ReturnType<typeof projectConstellations>>();
  const starProjectionCache = new WeakMap<SolveResult, ReturnType<typeof projectStars>>();
  function cachedConstellations(sol: SolveResult) {
    let hit = constellationProjectionCache.get(sol);
    if (!hit) {
      hit = projectConstellations(sol.wcs, sol.detectedStars ?? previewStars, sol.catalogAnchors ?? []);
      constellationProjectionCache.set(sol, hit);
    }
    return hit;
  }
  function cachedBrightStars(sol: SolveResult) {
    let hit = starProjectionCache.get(sol);
    if (!hit) {
      hit = projectStars(sol.wcs, 6.0, sol.catalogAnchors ?? [], sol.detectedStars ?? previewStars);
      starProjectionCache.set(sol, hit);
    }
    return hit;
  }

  const colors = ['#a9d8e8', '#e8d6ad', '#d3c0ed', '#b6e2c5', '#f2f0e9'];
  const inRecognition = $derived(workspaceMode === 'recognition');
  const projected = $derived(solution && inRecognition ? cachedConstellations(solution) : []);
  const brightStars = $derived(
    solution && inRecognition && (annotation.starChineseNames || annotation.starDesignations)
      ? cachedBrightStars(solution)
      : []
  );
  const effectiveFocalLength = $derived(asset?.camera?.focalLength35mm ?? asset?.camera?.focalLengthMm ?? null);
  const deepSkyActive = $derived(
    annotation.brightDeepSky || annotation.messier || annotation.caldwell || annotation.melotte || annotation.ngcIc
  );
  const deepSky = $derived(solution && inRecognition && deepSkyCatalogReady && deepSkyActive ? projectDeepSky(solution.wcs, {
    settings: annotation,
    focalLength: effectiveFocalLength,
    catalogAnchors: solution.catalogAnchors ?? []
  }) : []);
  const seasonalPatterns = $derived(
    solution && inRecognition && annotation.seasonalStars
      ? projectSeasonalPatterns(solution.wcs, solution.catalogAnchors ?? [])
      : []
  );
  const chineseAsterisms = $derived(
    solution && inRecognition && annotation.chineseAsterisms
      ? projectChineseAsterisms(solution.wcs, solution.catalogAnchors ?? [])
      : []
  );
  const planets = $derived(
    solution && inRecognition && annotation.planets
      ? projectPlanets(solution.wcs, asset?.camera, solution.catalogAnchors ?? [])
      : []
  );
  const gridLines = $derived(
    solution && inRecognition && annotation.equatorialGrid
      ? projectEquatorialGrid(solution.wcs)
      : []
  );
  const referenceCurves = $derived(
    solution && inRecognition && (annotation.eclipticEquator || annotation.galacticPlane)
      ? projectReferenceCurves(solution.wcs)
      : null
  );
  const activePins = $derived(activeAssetId ? pinsByAsset[activeAssetId] ?? [] : []);
  const rulerLabel = $derived.by(() => {
    if (!solution || rulerPoints.length < 2) return '';
    const s1 = pixelToTanSky(solution.wcs, rulerPoints[0].x, rulerPoints[0].y);
    const s2 = pixelToTanSky(solution.wcs, rulerPoints[1].x, rulerPoints[1].y);
    if (!s1 || !s2) return '';
    return formatAngularDistance(angularSeparationDeg(s1.ra, s1.dec, s2.ra, s2.dec));
  });
  const unsolvedAssets = $derived(assets.filter(a => a.id !== 'example' && !solutionsByAsset[a.id]));
  const filtered = $derived(projected.filter(c => `${c.name}${c.latin}`.toLowerCase().includes(query.toLowerCase())));
  const measuredNodes = $derived(projected.reduce((count, constellation) => count + constellation.measuredNodes, 0));
  const totalNodes = $derived(projected.reduce((count, constellation) => count + constellation.totalNodes, 0));
  const catalogNodes = $derived(projected.reduce((count, constellation) =>
    count + constellation.nodes.filter(node => node.binding === 'catalog').length, 0));
  const locallyMeasuredNodes = $derived(projected.reduce((count, constellation) =>
    count + constellation.nodes.filter(node => node.binding === 'measured').length, 0));
  const projectedNodes = $derived(projected.reduce((count, constellation) =>
    count + constellation.nodes.filter(node => node.binding === 'projected').length, 0));
  const fitScale = $derived(asset ? Math.min((canvasWidth - 100) / asset.width, (canvasHeight - 100) / asset.height) : 1);
  const scale = $derived(fitScale * zoom);
  const visibleCount = $derived(projected.filter(c => !hidden.includes(c.id)).length);

  $effect(() => {
    style.opacity = opacity[0] / 100;
    style.lineWidth = thickness[0];
    style.fontSize = textSize[0];
  });

  $effect(() => {
    if (!solution || deepSkyCatalogReady) return;
    void loadDeepSkyCatalog()
      .then(() => (deepSkyCatalogReady = true))
      .catch(cause => (error = `深空星表加载失败：${String(cause)}`));
  });

  function notify(message: string) {
    toast = message;
    setTimeout(() => (toast = ''), 3500);
  }
  function fit() {
    zoom = 1;
    pan = { x: 0, y: 0 };
  }
  function toggle(id: string) {
    hidden = hidden.includes(id) ? hidden.filter(x => x !== id) : [...hidden, id];
  }

  function resetViewForAsset(next: ImageAsset) {
    documentVersion++;
    hidden = [];
    selected = '';
    query = '';
    compare = false;
    error = '';
    processEvent = null;
    const existingSol = solutionsByAsset[next.id];
    previewStars = existingSol?.detectedStars ?? [];
    solveAnchors = [];
    seedGuides = [];
    rulerPoints = [];
    inspectedCard = null;
    editingPin = null;
    cursorSkyText = '';
    fit();
    status = existingSol
      ? '已切换到已识别照片'
      : next.isRaw
        ? 'RAW 相机预览已载入，可开始识别'
        : '照片已导入，可开始识别';
  }

  async function selectAsset(id: string) {
    if (busy || id === activeAssetId) return;
    const found = assets.find(item => item.id === id);
    if (!found) return;
    activeAssetId = id;
    exampleMode = id === 'example';
    resetViewForAsset(found);
  }

  async function closePhoto(id = activeAssetId) {
    if (!id) return;
    documentVersion++;
    const target = assets.find(item => item.id === id);
    if (busy && jobId && id === activeAssetId) {
      await stopSolve();
    }
    const remaining = assets.filter(item => item.id !== id);
    assets = remaining;
    const nextSolutions = { ...solutionsByAsset };
    delete nextSolutions[id];
    solutionsByAsset = nextSolutions;

    if (id === activeAssetId) {
      const next = remaining[remaining.length - 1] ?? null;
      activeAssetId = next?.id ?? '';
      exampleMode = next?.id === 'example';
      if (next) resetViewForAsset(next);
      else {
        selected = ''; hidden = []; query = ''; compare = false; error = '';
        jobId = ''; processEvent = null; previewStars = []; solveAnchors = []; seedGuides = [];
        fit();
        status = '照片已关闭';
      }
    }
    if (target) {
      if (target.id !== 'example' && target.kind !== 'stacked' && target.kind !== 'processed' && target.originalPath) {
        const key = normalizePathKey(target.originalPath);
        if (!excludedPaths.some(p => normalizePathKey(p) === key)) {
          excludedPaths = [...excludedPaths, target.originalPath];
        }
      }
      await backend.closeImage(target).catch(e => (error = String(e)));
    }
  }

  async function loadExample() {
    if (busy || loading || exporting) return;
    loading = true;
    error = '';
    try {
      const data = await backend.example();
      await acceptAsset(data.asset);
      solutionsByAsset = { ...solutionsByAsset, [data.asset.id]: data.solution };
      exampleMode = true;
      skyRange = [78];
      status = '示例已就绪';
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  async function acceptAsset(next: ImageAsset) {
    const exists = assets.some(item => item.id === next.id);
    if (!exists) assets = [...assets, next];
    else assets = assets.map(item => (item.id === next.id ? next : item));
    activeAssetId = next.id;
    exampleMode = false;
    skyRange = [100];
    resetViewForAsset(next);
  }

  async function handleGeneratedAsset(next: ImageAsset, nextMode?: 'recognition' | 'stacking' | 'processing') {
    await acceptAsset(next);
    if (nextMode) workspaceMode = nextMode;
    notify(`已加入工作区：${next.name}`);
  }

  async function acceptBatch(incoming: ImageAsset[]) {
    if (!incoming.length) return;
    const incomingKeys = new Set(
      incoming
        .map(a => (a.originalPath ? normalizePathKey(a.originalPath) : ''))
        .filter(Boolean)
    );
    if (incomingKeys.size && excludedPaths.length) {
      excludedPaths = excludedPaths.filter(p => !incomingKeys.has(normalizePathKey(p)));
    }
    const byId = new Map<string, ImageAsset>(assets.map(item => [item.id, item]));
    const order = assets.map(item => item.id);
    for (const next of incoming) {
      if (!byId.has(next.id)) order.push(next.id);
      byId.set(next.id, next);
    }
    assets = order.map(id => byId.get(id)!);
    exampleMode = false;
    skyRange = [100];
    const current = assets.find(item => item.id === activeAssetId && item.id !== 'example');
    const target = current ?? assets[0];
    if (target) {
      activeAssetId = target.id;
      resetViewForAsset(target);
    }
  }

  async function choose() {
    if (busy || loading || exporting) return;
    if (!backend.desktop) {
      fileInput.click();
      return;
    }
    loading = true;
    error = '';
    try {
      const batch = await backend.chooseImages();
      await acceptBatch(batch);
      if (batch.length > 1) {
        notify(`已并发导入 ${batch.length} 张照片`);
      }
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  async function chooseFolder(preferRaw: boolean) {
    if (busy || loading || exporting || !backend.desktop) return;
    loading = true;
    error = '';
    try {
      const res = await backend.chooseFolderAndImport(true, preferRaw);
      if (!res) return;
      if (res.folder) rememberFolder(res.folder, true, preferRaw);
      await acceptBatch(res.assets);
      const dedupNote = res.scan.pairedSkipped > 0 ? `（已跳过 ${res.scan.pairedSkipped} 张同名 JPG）` : '';
      if (res.assets.length) notify(`已导入 ${res.assets.length} 张照片 · 已记住此文件夹${dedupNote}`);
      else notify('所选文件夹中未找到支持的星空照片');
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  async function clearAllPhotos() {
    if (busy || loading || exporting || !assets.length) return;
    const old = [...assets];
    assets = [];
    activeAssetId = '';
    solutionsByAsset = {};
    importedFolders = [];
    excludedPaths = [];
    exampleMode = false;
    selected = '';
    hidden = [];
    previewStars = [];
    solveAnchors = [];
    fit();
    status = '工作区已清空';
    for (const item of old) {
      await backend.closeImage(item).catch(() => {});
    }
  }

  async function browserFile(file?: File) {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/tiff'].includes(file.type)) {
      error = '请选择 JPEG、PNG 或 TIFF 照片';
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      void acceptAsset({
        id: crypto.randomUUID(),
        name: file.name,
        path: url,
        previewPath: url,
        width: img.width,
        height: img.height,
        bytes: file.size
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      error = '当前浏览器无法解码这张照片，请在桌面端导入';
    };
    img.src = url;
  }

  async function stopSolve() {
    if (!busy && !jobId) {
      solveOverlayHidden = false;
      return;
    }
    const id = jobId;
    solveRunToken++;
    if (activeSolvePrevSolutions) {
      solutionsByAsset = activeSolvePrevSolutions;
      activeSolvePrevSolutions = null;
    }
    busy = false;
    jobId = '';
    processEvent = null;
    solveOverlayHidden = false;
    previewStars = [];
    solveAnchors = [];
    seedGuides = [];
    error = '';
    status = '已停止识别';
    if (id && backend.desktop) {
      await backend.cancelSolve(id).catch(e => (error = String(e)));
    }
    notify('已停止识别');
  }

  async function solve() {
    if (!asset || busy || loading || exporting) return;
    if (!backend.desktop) {
      error = '离线识别需要桌面引擎。请运行桌面版程序；浏览器中可以查看真实解算示例。';
      return;
    }
    const token = ++solveRunToken;
    solveOverlayHidden = false;
    const targetAsset = asset;
    const version = documentVersion;
    const prevMap = { ...solutionsByAsset };
    activeSolvePrevSolutions = prevMap;
    const cleared = { ...solutionsByAsset };
    delete cleared[targetAsset.id];
    solutionsByAsset = cleared;

    const currentJobId = crypto.randomUUID();
    busy = true;
    error = '';
    elapsed = 0;
    jobId = currentJobId;
    processEvent = { jobId: currentJobId, stage: 'preparing', message: '正在准备照片…', elapsedMs: 0, progress: 2 };
    previewStars = [];
    solveAnchors = [];
    seedGuides = [];
    status = '正在准备照片…';

    const started = performance.now();
    const timer = setInterval(() => {
      if (token === solveRunToken) elapsed = (performance.now() - started) / 1000;
    }, 250);
    try {
      const result = await backend.solveImage(targetAsset, currentJobId, 60, skyRange[0] / 100);
      if (token !== solveRunToken || version !== documentVersion) return;
      previewStars = result.detectedStars ?? previewStars;
      processEvent = {
        jobId: currentJobId,
        stage: 'calibrating',
        message: '正在用整幅星表复核实测星点…',
        elapsedMs: Math.round(performance.now() - started),
        progress: 90
      };
      status = '正在复核整幅星点…';
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (token !== solveRunToken || version !== documentVersion) return;

      const alignment = refineCatalogAlignment(result.wcs, result.detectedStars ?? []);
      if (token !== solveRunToken || version !== documentVersion) return;
      const verificationAnchors = selectVerificationAnchors(alignment.anchors, result.wcs.width, result.wcs.height);
      const allAnchors: SolveAnchor[] = alignment.anchors.map(anchor => ({
        x: anchor.predictedX,
        y: anchor.predictedY,
        targetX: anchor.x,
        targetY: anchor.y,
        inlier: true,
        label: anchor.label
      }));
      solveAnchors = verificationAnchors.length ? [...allAnchors, ...verificationAnchors] : [...allAnchors];

      const finalResult: SolveResult = {
        ...result,
        wcs: alignment.wcs,
        catalogAlignment: alignment.quality,
        catalogAnchors: alignment.anchors
      };
      solutionsByAsset = { ...solutionsByAsset, [targetAsset.id]: finalResult };
      activeSolvePrevSolutions = null;
      exampleMode = false;
      hidden = [];
      selected = '';
      status = '这片星空，已经找到';

      const quality = result.quality;
      const calibration = alignment.quality.status === 'aligned'
        ? ` · 全幅 ${alignment.quality.matchedStars} 星对齐 ${alignment.quality.residualBeforePx.toFixed(1)} → ${alignment.quality.residualAfterPx.toFixed(1)} px`
        : '';
      notify(
        quality?.status === 'refined'
          ? `星座定位已精修 · ${quality.residualBeforePx.toFixed(1)} → ${quality.residualAfterPx.toFixed(1)} px${calibration}`
          : `解算完成 · ${(result.elapsedMs / 1000).toFixed(1)} 秒${calibration}`
      );
      processEvent = {
        jobId: currentJobId,
        stage: 'complete',
        message: '星点、星座和星名已完成同步校准',
        elapsedMs: Math.round(performance.now() - started),
        progress: 100
      };
    } catch (e) {
      if (token === solveRunToken && version === documentVersion) {
        solutionsByAsset = prevMap;
        activeSolvePrevSolutions = null;
        error = String(e);
        status = '解算未完成，可调整天空范围后重试';
        processEvent = null;
      }
    } finally {
      clearInterval(timer);
      if (token === solveRunToken) {
        busy = false;
        jobId = '';
        solveOverlayHidden = false;
      }
    }
  }

  async function exportImage() {
    if (!asset || !solution || !photo || exporting) return;
    exporting = true;
    error = '';
    try {
      const sourcePath = await backend.exportSource(asset);
      const png = await renderAnnotatedPng(
        backend.assetUrl(sourcePath),
        asset,
        projected.filter(c => !hidden.includes(c.id)),
        style,
        annotation,
        skyRange[0] / 100,
        brightStars,
        solution.detectedStars ?? previewStars,
        deepSky,
        seasonalPatterns,
        planets,
        chineseAsterisms,
        {
          gridLines,
          referenceCurves,
          customPins: activePins,
          poster,
          fovLabel: estimateWcsFovLabel(solution.wcs)
        }
      );
      const stem = asset.name.replace(/\.[^.]+$/, '');
      if (await backend.savePng(png, `${stem}_${poster.enabled ? '天文海报' : '星野标注'}.png`)) notify('标注图片已导出');
    } catch (e) {
      error = `导出失败：${e}`;
    } finally {
      exporting = false;
    }
  }

  function downloadTextFile(content: string, filename: string, mime: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportSvgVector() {
    if (!asset || !solution) return;
    const svg = renderAnnotatedSvg(
      asset,
      projected.filter(c => !hidden.includes(c.id)),
      style,
      annotation,
      brightStars,
      deepSky,
      activePins
    );
    const stem = asset.name.replace(/\.[^.]+$/, '');
    downloadTextFile(svg, `${stem}_星图矢量.svg`, 'image/svg+xml;charset=utf-8');
    notify('已导出 SVG 矢量标注图层');
  }

  function exportWcsJson() {
    if (!asset || !solution) return;
    const json = buildSolveJsonExport(
      asset,
      solution,
      projected.filter(c => !hidden.includes(c.id)),
      deepSky,
      activePins
    );
    const stem = asset.name.replace(/\.[^.]+$/, '');
    downloadTextFile(json, `${stem}_WCS星表.json`, 'application/json;charset=utf-8');
    notify('已导出 WCS 与天体清单 JSON');
  }

  async function exportFitsWithWcs() {
    if (!asset || !solution || !backend.desktop) return;
    try {
      const res = await backend.exportFits(asset, solution.wcs, false);
      if (res) notify(`已导出带 WCS 头 FITS (${(res.bytes / 1048576).toFixed(1)} MB)`);
    } catch (e) {
      error = `FITS 导出失败：${e}`;
    }
  }

  async function batchSolveAll() {
    if (!backend.desktop || batchSolving || busy || !unsolvedAssets.length) return;
    batchSolving = true;
    batchCancelRequested = false;
    const queue = [...unsolvedAssets];
    let okCount = 0;
    for (let i = 0; i < queue.length; i++) {
      if (batchCancelRequested) break;
      const item = queue[i];
      activeAssetId = item.id;
      resetViewForAsset(item);
      status = `批量识别队列 ${i + 1}/${queue.length}：${item.name}`;
      await solve();
      if (solutionsByAsset[item.id]) okCount++;
    }
    batchSolving = false;
    notify(`批量识别完成 · 成功 ${okCount}/${queue.length} 张`);
  }

  function stagePointFromEvent(e: PointerEvent): PixelPoint | null {
    if (!viewport || !asset) return null;
    const rect = viewport.getBoundingClientRect();
    const vx = e.clientX - rect.left;
    const vy = e.clientY - rect.top;
    const x = (vx - canvasWidth * 0.5 - pan.x) / scale + asset.width * 0.5;
    const y = (vy - canvasHeight * 0.5 - pan.y) / scale + asset.height * 0.5;
    if (x < 0 || y < 0 || x > asset.width || y > asset.height) return null;
    return { x, y };
  }

  function updatePinText(id: string, text: string) {
    if (!activeAssetId) return;
    const list = (pinsByAsset[activeAssetId] ?? []).map(p => (p.id === id ? { ...p, text } : p));
    pinsByAsset = { ...pinsByAsset, [activeAssetId]: list };
  }

  function deletePin(id: string) {
    if (!activeAssetId) return;
    pinsByAsset = { ...pinsByAsset, [activeAssetId]: (pinsByAsset[activeAssetId] ?? []).filter(p => p.id !== id) };
    if (editingPin?.id === id) editingPin = null;
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    zoom = Math.max(0.4, Math.min(8, zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  }

  let start = { x: 0, y: 0, px: 0, py: 0 };
  let movedPx = 0;
  function pointerDown(e: PointerEvent) {
    if (!asset || e.button !== 0) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('button, a, input, select, textarea, .solve-process, .solve-mini-bar, .celestial-card, .pin-editor-bar, .viewport-bottom')) {
      return;
    }
    dragging = true;
    movedPx = 0;
    start = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function pointerMove(e: PointerEvent) {
    if (dragging) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      movedPx = Math.max(movedPx, Math.hypot(dx, dy));
      pan = { x: start.px + dx, y: start.py + dy };
    }
    if (solution && workspaceMode === 'recognition') {
      const pt = stagePointFromEvent(e);
      if (pt) {
        const sky = pixelToTanSky(solution.wcs, pt.x, pt.y);
        cursorSkyText = sky ? `${formatRaHms(sky.ra)}  ${formatDecDms(sky.dec)}` : '';
      } else {
        cursorSkyText = '';
      }
    }
  }
  function pointerUp(e: PointerEvent) {
    if (dragging && movedPx < 5 && asset && activeAssetId) {
      const pt = stagePointFromEvent(e);
      if (pt && skyTool === 'ruler' && solution) {
        rulerPoints = rulerPoints.length >= 2 ? [pt] : [...rulerPoints, pt];
      } else if (pt && skyTool === 'pin') {
        const sky = solution ? pixelToTanSky(solution.wcs, pt.x, pt.y) : null;
        const pin: CustomSkyPin = {
          id: crypto.randomUUID(),
          x: pt.x,
          y: pt.y,
          ra: sky?.ra,
          dec: sky?.dec,
          text: '自定义标点',
          color: '#ffd57a'
        };
        pinsByAsset = { ...pinsByAsset, [activeAssetId]: [...(pinsByAsset[activeAssetId] ?? []), pin] };
        editingPin = pin;
      }
    }
    dragging = false;
  }

  onMount(() => {
    void backend.runtimeStatus().then(s => (runtime = s)).catch(e => (error = String(e)));
    if (backend.desktop) {
      void backend.loadWorkspaceSession().then(async session => {
        if (!session || session.schemaVersion !== 1) {
          sessionRestored = true;
          return;
        }
        try {
          if (session.annotation) annotation = { ...annotation, ...session.annotation };
          if (session.style) {
            style = { ...style, ...session.style };
            opacity = [Math.round(style.opacity * 100)];
            thickness = [style.lineWidth];
            textSize = [style.fontSize];
          }
          const seenFolders = new Set<string>();
          importedFolders = (session.importedFolders ?? []).filter(folder => {
            if (!folder?.path) return false;
            const key = normalizePathKey(folder.path);
            if (seenFolders.has(key)) return false;
            seenFolders.add(key);
            return true;
          });
          excludedPaths = Array.isArray(session.excludedPaths) ? session.excludedPaths.filter(Boolean) : [];

          const savedPaths = session.assetPaths ?? [];
          let restoredCount = 0;
          if (savedPaths.length) {
            status = `正在恢复照片库（${savedPaths.length} 张）…`;
            const restored = await backend.importPathsConcurrently(savedPaths, 4);
            if (restored.length) {
              restoredCount = restored.length;
              assets = restored;
              const nextSolutions: Record<string, SolveResult> = {};
              const nextPins: Record<string, CustomSkyPin[]> = {};
              for (const item of restored) {
                const pathKey = item.originalPath ? normalizePathKey(item.originalPath) : '';
                const savedSol = item.originalPath ? session.solutionsByPath?.[item.originalPath] : undefined;
                const sol = savedSol ?? (
                  pathKey
                    ? Object.entries(session.solutionsByPath ?? {}).find(([k]) => normalizePathKey(k) === pathKey)?.[1]
                    : undefined
                );
                if (sol) nextSolutions[item.id] = sol;
                const savedPins = item.originalPath ? session.pinsByPath?.[item.originalPath] : undefined;
                const ps = savedPins ?? (
                  pathKey
                    ? Object.entries(session.pinsByPath ?? {}).find(([k]) => normalizePathKey(k) === pathKey)?.[1]
                    : undefined
                );
                if (ps?.length) nextPins[item.id] = ps;
              }
              solutionsByAsset = nextSolutions;
              pinsByAsset = nextPins;
              const activeMatch = session.activePath
                ? restored.find(a =>
                    a.originalPath && normalizePathKey(a.originalPath) === normalizePathKey(session.activePath!)
                  )
                : undefined;
              const target = activeMatch ?? restored[0];
              if (target) {
                activeAssetId = target.id;
                resetViewForAsset(target);
              }
              status = `已恢复 ${restored.length} 张照片`;
            }
          }
          sessionRestored = true;

          // Re-check remembered folders for newly added photos and append them automatically
          if (importedFolders.length) {
            const knownKeys = new Set(
              assets.filter(a => a.originalPath).map(a => normalizePathKey(a.originalPath!))
            );
            const excludedKeys = new Set(excludedPaths.map(normalizePathKey));
            const newPaths: string[] = [];
            const seenNew = new Set<string>();
            for (const folder of importedFolders) {
              try {
                const scan = await backend.scanFolderImages(
                  folder.path,
                  folder.recursive,
                  folder.preferRawOverJpg
                );
                for (const p of scan.paths) {
                  const key = normalizePathKey(p);
                  if (!knownKeys.has(key) && !excludedKeys.has(key) && !seenNew.has(key)) {
                    seenNew.add(key);
                    newPaths.push(p);
                  }
                }
              } catch { /* folder moved or unavailable; keep restored photos */ }
            }
            if (newPaths.length) {
              status = `正在补充已记住文件夹的新增照片（${newPaths.length} 张）…`;
              const added = await backend.importPathsConcurrently(newPaths, 4);
              if (added.length) {
                const byId = new Map(assets.map(a => [a.id, a]));
                const order = assets.map(a => a.id);
                for (const next of added) {
                  if (!byId.has(next.id)) order.push(next.id);
                  byId.set(next.id, next);
                }
                assets = order.map(id => byId.get(id)!);
                if (!activeAssetId && assets.length) {
                  activeAssetId = assets[0].id;
                  resetViewForAsset(assets[0]);
                }
                status = `已自动补充 ${added.length} 张文件夹新增照片（共 ${assets.length} 张）`;
                notify(`检测到已记住文件夹新增 ${added.length} 张照片，已自动加入照片库`);
              }
            } else if (restoredCount > 0) {
              notify(`已恢复上次工作区 · ${restoredCount} 张照片`);
            }
          } else if (assets.length) {
            notify(`已恢复上次会话 · ${assets.length} 张照片`);
          }
        } finally {
          sessionRestored = true;
        }
      }).catch(() => {
        sessionRestored = true;
      });
    } else {
      sessionRestored = true;
    }
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate('.app-shell', { opacity: [0, 1], y: [6, 0] }, { duration: 0.45 });
    }
    let disposed = false;
    const cleanups: (() => void)[] = [];
    if (backend.desktop) {
      void import('@tauri-apps/api/event').then(async ({ listen }) => {
        const off = await listen<JobEvent>('solve-progress', ({ payload }) => {
          if (payload.jobId !== jobId) return;
          processEvent = payload;
          status = payload.message;
          if (payload.stars?.length) {
            previewStars = payload.stars;
            if (!solution && payload.stage === 'matching' && asset) {
              seedGuides = selectDetectedGuideQuad(
                payload.stars,
                asset.width,
                asset.height,
                skyRange[0] / 100
              );
              solveAnchors = seedGuides;
            }
          }
          if (payload.anchors?.length) {
            solveAnchors = [
              ...payload.anchors.filter(anchor => !anchor.guideIndex),
              ...seedGuides
            ];
          }
        });
        if (disposed) off();
        else cleanups.push(off);
      });
      void import('@tauri-apps/api/webviewWindow').then(async ({ getCurrentWebviewWindow }) => {
        const off = await getCurrentWebviewWindow().onDragDropEvent(async ({ payload }) => {
          dragOver = payload.type === 'over';
          if (payload.type === 'drop' && !busy && !loading && !exporting) {
            loading = true;
            try {
              for (const p of payload.paths) {
                await acceptAsset(await backend.importPath(p));
              }
            } catch (e) {
              error = String(e);
            } finally {
              loading = false;
            }
          }
        });
        if (disposed) off();
        else cleanups.push(off);
      });
    }
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'o') { e.preventDefault(); void choose(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'w' && asset && !loading && !exporting) { e.preventDefault(); void closePhoto(); }
      if ((e.ctrlKey || e.metaKey) && e.key === '2') { e.preventDefault(); workspaceMode = 'stacking'; }
      if ((e.ctrlKey || e.metaKey) && e.key === '4') { e.preventDefault(); workspaceMode = 'toolbox'; }
      if ((e.ctrlKey || e.metaKey) && e.key === '3') { e.preventDefault(); workspaceMode = 'processing'; }
      if ((e.ctrlKey || e.metaKey) && e.key === '1') { e.preventDefault(); workspaceMode = 'recognition'; }
      if (e.key === '0' && workspaceMode === 'recognition' && !(e.target instanceof HTMLInputElement)) fit();
    };
    window.addEventListener('keydown', key);
    return () => {
      disposed = true;
      cleanups.forEach(fn => fn());
      window.removeEventListener('keydown', key);
    };
  });
</script>

<svelte:head><title>Astrolabe · 星图工坊</title></svelte:head>
<input bind:this={fileInput} type="file" accept="image/jpeg,image/png,image/tiff" onchange={e => browserFile(e.currentTarget.files?.[0])} hidden />

<div class="app-shell">
  <header class="topbar">
    <div class="brand"><span class="brand-mark"><Aperture size={25} strokeWidth={1.4} /></span><strong>astrolabe<span class="brand-dot">.</span></strong><span class="brand-tag">星图工坊</span></div>
    <nav class="main-nav" aria-label="工作区">
      <button class:active={workspaceMode === 'recognition'} title="星野识别 (Ctrl+1)" onclick={() => (workspaceMode = 'recognition')}><ScanLine size={15}/>星野识别</button>
      <button class:active={workspaceMode === 'stacking'} title="图像堆栈 (Ctrl+2)" onclick={() => (workspaceMode = 'stacking')}><Layers3 size={15}/>图像堆栈</button>
      <button class:active={workspaceMode === 'processing'} title="影像处理 (Ctrl+3)" onclick={() => (workspaceMode = 'processing')}><Settings2 size={15}/>影像处理</button>
      <button class:active={workspaceMode === 'toolbox'} title="天文工具 (Ctrl+4)" onclick={() => (workspaceMode = 'toolbox')}><Calculator size={15}/>天文工具</button>
    </nav>
    <div class="header-end">
      <span class="offline"><i></i>本地离线</span>
      <button class="icon-btn" aria-label="运行环境设置" onclick={() => (settingsOpen = !settingsOpen)}><Settings2 size={17}/></button>
    </div>
  </header>

  <div class="workspace" class:toolbox-mode={workspaceMode === 'toolbox'}>
    {#if workspaceMode !== 'toolbox'}
      <PhotoLibrary
        {assets}
        activeId={activeAssetId}
        {solvedIds}
        {loading}
        {busy}
        {exporting}
        {exampleMode}
        onimport={choose}
        onimportFolder={backend.desktop ? chooseFolder : undefined}
        onselect={selectAsset}
        onclose={closePhoto}
        onclearAll={clearAllPhotos}
        onexample={loadExample}
      />
    {/if}

    {#if workspaceMode === 'recognition'}
    <main class="main-workspace">
      <div class="canvas-topbar">
        <div class="breadcrumb"><span>星野识别</span><ChevronRight size={12}/><strong>{asset ? asset.name : '未命名星野'}</strong>{#if exampleMode}<span class="example-tag">示例</span>{/if}</div>
        <div class="canvas-tools">
          <button class:tool-active={!compare && skyTool === 'inspect'} class="icon-btn" title="点选天体百科" onclick={() => { compare = false; skyTool = 'inspect'; }}><MousePointer2 size={15}/></button>
          <button class:tool-active={skyTool === 'ruler'} class="icon-btn" title="角距测量尺（点击两点）" onclick={() => { skyTool = skyTool === 'ruler' ? 'inspect' : 'ruler'; rulerPoints = []; }}><Ruler size={15}/></button>
          <button class:tool-active={skyTool === 'pin'} class="icon-btn" title="添加自定义文字标点" onclick={() => { skyTool = skyTool === 'pin' ? 'inspect' : 'pin'; }}><MapPin size={15}/></button>
          <button class:tool-active={compare} class="icon-btn" title="查看原图" onclick={() => (compare = !compare)}><Eye size={16}/></button>
          {#if asset}<button class="icon-btn" title="关闭照片 (Ctrl+W)" aria-label="关闭照片" onclick={() => closePhoto()} disabled={loading || exporting}><X size={17}/></button>{/if}
          <span class="tool-divider"></span>
          <button class="icon-btn" title="适应画布 (0)" onclick={fit}><Expand size={16}/></button>
        </div>
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class:drag-over={dragOver} class:dragging class="viewport" bind:this={viewport} bind:clientWidth={canvasWidth} bind:clientHeight={canvasHeight} onwheel={wheel} onpointerdown={pointerDown} onpointermove={pointerMove} onpointerup={pointerUp} onpointercancel={() => (dragging = false)} ondragover={e => { e.preventDefault(); dragOver = true; }} ondragleave={() => (dragOver = false)} ondrop={e => { e.preventDefault(); dragOver = false; if (!backend.desktop && !busy && !loading) void browserFile(e.dataTransfer?.files[0]); }}>
        {#if asset}
          <div class="photo-stage" style={`width:${asset.width}px;height:${asset.height}px;transform:translate(-50%,-50%) translate(${pan.x}px,${pan.y}px) scale(${scale})`}>
            <img bind:this={photo} src={backend.assetUrl(asset.previewPath)} alt="导入的星野照片" draggable="false" width={asset.width} height={asset.height}/>
            {#if (solution || busy) && !compare}
              <SkyOverlay
                {asset}
                constellations={solution ? projected : []}
                brightStars={solution ? brightStars : []}
                {deepSky}
                {seasonalPatterns}
                {chineseAsterisms}
                {planets}
                {hidden}
                {selected}
                {style}
                settings={annotation}
                skyFraction={skyRange[0] / 100}
                displayScale={scale}
                previewStars={(busy || annotation.detectedStars) ? previewStars : []}
                anchors={busy ? solveAnchors : []}
                processStage={busy ? processEvent?.stage : null}
                {gridLines}
                {referenceCurves}
                customPins={activePins}
                {rulerPoints}
                {rulerLabel}
                oninspect={card => { if (skyTool === 'inspect') inspectedCard = card; }}
                onpinselect={pin => (editingPin = pin)}
              />
            {/if}
            {#if skyRange[0] < 100}<div class="sky-limit" style={`top:${skyRange[0]}%;border-top-width:${1 / scale}px`}><span style={`font-size:${10 / scale}px`}>天空范围 · 下方地景已排除</span></div>{/if}
          </div>
          <div class="photo-corner top-left"><span></span></div><div class="photo-corner bottom-right"><span></span></div>
          {#if exampleMode}<div class="example-note"><Compass size={12}/>历史真实解算示例 · 导入照片后可本地识别</div>{/if}
          {#if compare}<div class="original-badge">原始照片</div>{/if}
        {:else}
          <div class="welcome"><div class="eyebrow"><span></span> A LITTLE CLOSER TO THE UNIVERSE</div><div class="orbital"><div class="orbit o1"></div><div class="orbit o2"></div><div class="orbit o3"></div><div class="orbital-core"><Sparkles size={32} strokeWidth={1}/></div><span class="orbit-star s1"></span><span class="orbit-star s2"></span><span class="orbit-star s3"></span></div><h1>让星空，有迹可循<span>。</span></h1><p>放入一张星野照片，找回星辰的名字。<br/>从银河到地平线，发现镜头里的宇宙。</p><Button size="lg" class="welcome-upload" onclick={choose} disabled={loading}><Upload size={16}/>{loading ? '正在导入…' : '选择星野照片'}<ArrowUpRight size={15}/></Button><span class="drop-hint">也可以将照片拖到这里 · JPG / PNG / TIFF / RAW</span><button class="example-link" onclick={loadExample} disabled={loading}>先看看示例<ChevronRight size={13}/></button></div>
        {/if}
        {#if dragOver}<div class="drop-overlay"><Upload size={32}/><span>松开，导入这片星空</span></div>{/if}
        {#if loading}<div class="import-overlay" role="status"><LoaderCircle class="spin" size={25}/><strong>正在读取照片预览…</strong><span>首次打开后将保留缓存</span></div>{/if}
        {#if busy && !solveOverlayHidden}<SolveProcess event={processEvent} {elapsed} stars={previewStars} anchors={solveAnchors} imageWidth={asset?.width ?? 0} imageHeight={asset?.height ?? 0} skyFraction={skyRange[0] / 100} oncancel={stopSolve} onhide={() => (solveOverlayHidden = true)}/>{/if}
        {#if busy && solveOverlayHidden && processEvent}
          <div class="solve-mini-bar" role="status">
            <LoaderCircle class="spin" size={13}/>
            <span>{processEvent.message || '正在识别…'} · {processEvent.progress}%</span>
            <button onclick={() => (solveOverlayHidden = false)}>展开进度</button>
            <button class="danger" onclick={stopSolve}><Square size={10}/>停止识别</button>
          </div>
        {/if}
        {#if inspectedCard}
          <div class="celestial-card" role="dialog" aria-label="天体详情">
            <div class="celestial-card-head">
              <div>
                <h3>{inspectedCard.title}</h3>
                <small>{inspectedCard.subtitle}</small>
              </div>
              <button class="icon-btn" aria-label="关闭百科" onclick={() => (inspectedCard = null)}><X size={14}/></button>
            </div>
            <span class="celestial-card-tag">{inspectedCard.badge}</span>
            <dl>
              {#each inspectedCard.fields as f}
                <dt>{f.label}</dt><dd>{f.value}</dd>
              {/each}
            </dl>
            <p>{inspectedCard.note}</p>
            <div class="celestial-card-actions">
              <Button size="sm" variant="outline" onclick={async () => {
                if (!inspectedCard) return;
                const txt = `${inspectedCard.title} (${inspectedCard.subtitle})\n` + inspectedCard.fields.map(f => `${f.label}: ${f.value}`).join('\n');
                await navigator.clipboard.writeText(txt).catch(() => {});
                notify('已复制天体信息');
              }}><Copy size={12}/>复制坐标与信息</Button>
            </div>
          </div>
        {/if}
        {#if editingPin}
          <div class="pin-editor-bar">
            <MapPin size={13} color="#ffd57a"/>
            <input type="text" value={editingPin.text} oninput={e => editingPin && updatePinText(editingPin.id, e.currentTarget.value)} aria-label="标点文字"/>
            <button class="proc-mini-btn" onclick={() => editingPin && deletePin(editingPin.id)}><Trash2 size={12}/>删除</button>
            <button class="proc-mini-btn" onclick={() => (editingPin = null)}>完成</button>
          </div>
        {/if}
        <div class="viewport-bottom"><span><Hand size={12}/>拖动平移<span class="dot-sep">·</span>滚轮缩放{#if cursorSkyText}<span class="ra-dec-hud">J2000 {cursorSkyText}</span>{/if}{#if rulerLabel}<span class="ra-dec-hud" style="color:#7fe3ff">角距 {rulerLabel}</span>{/if}</span><div class="zoom-controls"><button aria-label="缩小" onclick={() => (zoom = Math.max(0.4, zoom / 1.2))}><Minus size={13}/></button><button class="zoom-value" onclick={fit}>{asset ? Math.round(scale * 100) : 100}%<ChevronDown size={10}/></button><button aria-label="放大" onclick={() => (zoom = Math.min(8, zoom * 1.2))}><Plus size={13}/></button></div></div>
      </div>
      <StatusBar {asset} solved={!!solution} status={busy ? `${status} · ${elapsed.toFixed(1)} s` : error ? status : solution ? `${visibleCount} 个星座图层 · ${exampleMode ? '示例已解算' : '本地解算完成'}` : status}/>
    </main>

    <aside class="inspector">
      <div class="inspector-header"><span><Sparkles size={15}/>星野识别</span><span class="tiny-label">PLATE SOLVING</span></div>
      <div class="solve-box">
        <div class="solve-caption"><span class="step-number">01</span><span>找到照片的天空坐标</span></div>
        <p>匹配星点，定位星野，<br/>在原图上描绘星座。</p>
        {#if busy}
          <Button class="solve-button solve-stop-button" onclick={stopSolve}>
            <Square size={14}/>停止识别<span>■</span>
          </Button>
        {:else}
          <Button class="solve-button" onclick={solve} disabled={!asset || loading || exporting}>
            <ScanLine size={16}/>{solution ? '重新识别星空' : '开始识别星空'}<span>↗</span>
          </Button>
        {/if}
        <div class="engine-note"><ShieldCheck size={11}/>{runtime?.ready ? '本地引擎已就绪' : 'ASTROMETRY.NET · 本地解算'}</div>
        {#if backend.desktop && (unsolvedAssets.length >= 2 || batchSolving)}
          <Button variant="outline" size="sm" style="width:100%;margin-top:8px" onclick={() => {
            if (batchSolving) { batchCancelRequested = true; } else { void batchSolveAll(); }
          }}>
            {#if batchSolving}<LoaderCircle class="spin" size={13}/>停止批量识别{:else}<Layers3 size={13}/>批量识别未解算 ({unsolvedAssets.length}){/if}
          </Button>
        {/if}
      </div>
      <div class="inspector-scroll">
        <section class="sky-range-section">
          <div class="slider-control"><div><span>天空范围 · 从照片顶部起</span><span>{skyRange[0]}<small>%</small></span></div><Slider type="multiple" bind:value={skyRange} min={30} max={100} step={1} disabled={busy} aria-label="天空范围"/></div>
          <p>下调范围可排除下方地景，减少误匹配。</p>
        </section>
        <AnnotationPanel
          bind:settings={annotation}
          focalLength={effectiveFocalLength}
          capturedAt={asset?.camera?.capturedAt ?? null}
          captureTimezone={asset?.camera?.capturedTimezone ?? null}
        />
        <section class="annotation-section annotation-visual-section">
          <div class="section-title"><span>标注外观</span><Layers3 size={14}/></div>
          <div class="style-control">
            <div><span>线条颜色</span><span class="hex-value">{style.color.toUpperCase()}</span></div>
            <div class="color-swatches">
              {#each colors as color}<button class:chosen={style.color === color} style={`--swatch:${color}`} title={color} aria-label={`选择颜色 ${color}`} onclick={() => (style.color = color)}>{#if style.color === color}<Check size={12}/>{/if}</button>{/each}
              <label class="custom-color" title="自定义颜色"><Plus size={12}/><input type="color" bind:value={style.color} aria-label="自定义标注颜色"/></label>
            </div>
          </div>
          <div class="slider-control"><div><span>不透明度</span><span>{opacity[0]}<small>%</small></span></div><Slider type="multiple" bind:value={opacity} min={10} max={100} step={1} aria-label="不透明度"/></div>
          <div class="slider-control"><div><span>线条粗细</span><span>{thickness[0].toFixed(1)}<small>px</small></span></div><Slider type="multiple" bind:value={thickness} min={0.5} max={3} step={0.1} aria-label="线条粗细"/></div>
          <div class="slider-control"><div><span>标注字号</span><span>{textSize[0]}<small>px</small></span></div><Slider type="multiple" bind:value={textSize} min={12} max={34} step={1} aria-label="标注字号"/></div>
        </section>
        <section class="constellation-section">
          <div class="section-title"><span>画面中的星座 <span class="count-badge">{projected.length}</span></span>{#if projected.length}<button class="text-button" onclick={() => (hidden = hidden.length ? [] : projected.map(c => c.id))}>{hidden.length ? '显示全部' : '隐藏全部'}</button>{/if}</div>
          {#if projected.length}
            <div class="search-box"><Search size={13}/><input bind:value={query} placeholder="查找星座" aria-label="查找星座"/></div>
            <div class="constellation-list">
              {#each filtered as con}
                <div class:selected={selected === con.id} class:layer-hidden={hidden.includes(con.id)} class="constellation-row">
                  <button class="con-select" onclick={() => (selected = selected === con.id ? '' : con.id)}><span class="con-symbol"><Sparkles size={16} strokeWidth={1}/></span><span><strong>{con.name}</strong><small>{con.latin}</small></span></button>
                  <button class="icon-btn" aria-label={`${hidden.includes(con.id) ? '显示' : '隐藏'}${con.name}`} onclick={() => toggle(con.id)}>{#if hidden.includes(con.id)}<EyeOff size={13}/>{:else}<Eye size={13}/>{/if}</button>
                </div>
              {/each}
            </div>
            {#if selected}<button class="isolate-button" onclick={() => (hidden = projected.filter(c => c.id !== selected).map(c => c.id))}><LocateFixed size={13}/>仅显示所选星座</button>{/if}
          {:else}
            <div class="layers-empty"><Compass size={22} strokeWidth={1}/><p>识别完成后<br/>在这里探索照片中的星座</p></div>
          {/if}
        </section>
        {#if solution}<SolutionSummary {solution} {exampleMode} {measuredNodes} {totalNodes} {catalogNodes} {locallyMeasuredNodes} {projectedNodes}/>{/if}
      </div>
      <div class="export-section">
        <div class="export-toolbar">
          <Button variant="outline" class="export-button" disabled={!solution || exporting || busy || loading} onclick={exportImage}>
            {#if exporting}<LoaderCircle class="spin" size={15}/>渲染中…{:else}<Download size={15}/>{poster.enabled ? '导出天文海报' : '导出标注图片'}{/if}
            {#if !exporting}<ArrowUpRight size={13}/>{/if}
          </Button>
          <Button
            variant="outline"
            class="export-options-toggle"
            title={exportOptionsOpen ? '收起导出选项' : '海报画框与多格式导出'}
            aria-label="导出选项"
            aria-expanded={exportOptionsOpen}
            onclick={() => (exportOptionsOpen = !exportOptionsOpen)}
          ><Settings2 size={15}/></Button>
        </div>
        {#if exportOptionsOpen}
          <div class="export-options-panel">
            <label style="display:flex;align-items:center;justify-content:space-between;cursor:pointer">
              <span>启用 EXIF 天文海报边框</span>
              <input type="checkbox" bind:checked={poster.enabled} style="accent-color:#9bcad9"/>
            </label>
            {#if poster.enabled}
              <div class="segmented-row">
                <button class:active={poster.theme === 'dark'} onclick={() => (poster.theme = 'dark')}>暗夜黑框</button>
                <button class:active={poster.theme === 'light'} onclick={() => (poster.theme = 'light')}>羊皮浅框</button>
              </div>
              <input type="text" bind:value={poster.title} placeholder="作品标题（默认文件名）"/>
              <input type="text" bind:value={poster.location} placeholder="拍摄地点（可选）"/>
              <input type="text" bind:value={poster.author} placeholder="摄影师署名（可选）"/>
            {/if}
            <div class="proc-extra-exports">
              <button class="proc-mini-btn" disabled={!solution} onclick={exportSvgVector}>SVG 矢量</button>
              <button class="proc-mini-btn" disabled={!solution} onclick={exportWcsJson}>WCS JSON</button>
            </div>
            {#if backend.desktop}
              <button class="proc-mini-btn" disabled={!solution} onclick={exportFitsWithWcs}>导出带 WCS 头 FITS</button>
            {/if}
          </div>
        {/if}
        <span>{asset?.isRaw ? '相机预览分辨率 · PNG / SVG / FITS 导出' : '原图分辨率 · PNG 无损 / 海报 / 矢量导出'}</span>
      </div>
    </aside>
    {:else if workspaceMode === 'processing'}
      <ImageProcessingWorkspace {asset} workspaceAssets={assets} skyFraction={skyRange[0] / 100} onimport={choose} onclose={() => closePhoto()} oncreated={handleGeneratedAsset}/>
    {:else if workspaceMode === 'toolbox'}
      <AstroToolboxWorkspace activeAsset={asset} {assets}/>
    {:else}
      <StackWorkspace activeAsset={asset} workspaceAssets={assets} skyFraction={skyRange[0] / 100} onimport={choose} onclose={() => closePhoto()} oncreated={handleGeneratedAsset}/>
    {/if}
  </div>
  <footer class="app-footer"><span><span class="footer-star">✧</span>把宇宙的浪漫，留在你的照片里。</span><span>开源 · 免费 · 为星空而造<button title="运行环境说明" onclick={() => (settingsOpen = !settingsOpen)}><CircleHelp size={13}/></button></span></footer>
</div>

{#if error}<div class="error-toast" role="alert"><span>{error}</span><button aria-label="关闭提示" onclick={() => (error = '')}><X size={15}/></button></div>{/if}
{#if toast}<div class="toast" role="status"><CheckCheck size={16}/>{toast}</div>{/if}
{#if settingsOpen}
  <div class="modal-backdrop" role="presentation" onclick={e => { if (e.target === e.currentTarget) settingsOpen = false; }}>
    <div class="settings-modal" role="dialog" aria-modal="true" aria-label="离线运行环境、更新与缓存" tabindex="-1">
      <div class="section-title">
        <span>离线运行环境与更新</span>
        <button class="icon-btn" aria-label="关闭" onclick={() => (settingsOpen = false)}><X size={17}/></button>
      </div>
      <ShieldCheck size={28} strokeWidth={1.2}/>
      <h2>{runtime?.ready ? '一切就绪，去探索星空吧。' : '准备本地解算环境'}</h2>
      <p>{runtime?.reason || '正在检查运行环境…'}</p>
      <dl>
        <dt>运行模式</dt><dd>{backend.desktop ? 'Windows 桌面' : '浏览器预览'}</dd>
        <dt>索引文件</dt><dd>{runtime?.indexCount ?? 0} 个</dd>
        <dt>引擎</dt><dd>{runtime?.enginePath || '尚未检测到'}</dd>
      </dl>
      <p class="settings-help">开发环境运行 <code>python scripts/setup-runtime.py</code> 准备本地引擎与广角索引。星野解算、堆栈与后期完全离线，不访问网络。</p>
      <div class="settings-inline-actions">
        <Button size="sm" variant="outline" onclick={async () => (runtime = await backend.runtimeStatus())}><RotateCcw size={13}/>重新检测引擎</Button>
      </div>

      <section class="update-panel" aria-label="GitHub 仓库与版本更新">
        <div class="update-panel-head">
          <span><GitBranch size={14}/>开源仓库与版本更新</span>
          <b>当前 v{updateInfo?.currentVersion || '1.0.0'}</b>
        </div>
        <div class="repo-row">
          <button class="repo-url" title={REPO_URL} onclick={() => openExternal(REPO_URL)}>
            <ExternalLink size={12}/>github.com/sa1to-asuka/astrolabe
          </button>
          <span class="repo-links">
            <button onclick={() => openExternal(REPO_URL)}>仓库</button>
            <button onclick={() => openExternal(RELEASES_URL)}>Releases</button>
          </span>
        </div>
        {#if backend.desktop}
          <div class="update-action-row">
            <Button size="sm" variant="outline" disabled={updateChecking || updateInstalling} onclick={checkUpdates}>
              {#if updateChecking}<LoaderCircle class="spin" size={12}/>正在检查 GitHub…{:else}<RefreshCw size={12}/>检查版本更新{/if}
            </Button>
            {#if updateInfo && !updateInfo.hasUpdate && !updateError}
              <span class="update-ok">✓ 已是最新版本</span>
            {/if}
          </div>
          {#if updateError}
            <div class="update-error">{updateError}</div>
          {/if}
          {#if updateInfo?.hasUpdate}
            <div class="update-banner">
              <div class="update-banner-head">
                <span>发现新版本 <b>v{updateInfo.latestVersion}</b></span>
                {#if updateInfo.publishedAt}<small>{updateInfo.publishedAt.slice(0, 10)}</small>{/if}
              </div>
              {#if updateInfo.releaseName}<div class="update-release-name">{updateInfo.releaseName}</div>{/if}
              {#if updateInfo.releaseNotes}
                <pre class="release-notes">{updateInfo.releaseNotes}</pre>
              {/if}
              {#if updateInfo.recommendedAssetName}
                <div class="update-asset-info">
                  <span>{updateInfo.appMode === 'portable' ? '便携版覆盖更新' : updateInfo.appMode === 'installed' ? '安装包静默更新' : '开发模式（需手动下载）'}</span>
                  <small>{updateInfo.recommendedAssetName}{updateInfo.recommendedSize ? ` · ${formatFileSize(updateInfo.recommendedSize)}` : ''}</small>
                </div>
              {/if}
              <div class="update-actions">
                <Button size="sm" class="update-cta" disabled={updateInstalling || updateChecking || updateInfo.appMode === 'dev' || !updateInfo.recommendedDownloadUrl} onclick={runSeamlessUpdate}>
                  {#if updateInstalling}<LoaderCircle class="spin" size={12}/>正在下载更新…{:else}<CloudDownload size={12}/>一键无缝更新{/if}
                </Button>
                <Button size="sm" variant="outline" onclick={() => openExternal(updateInfo!.releaseUrl || RELEASES_URL)}><ExternalLink size={12}/>Release 页面</Button>
              </div>
              {#if updateInstallMessage}<div class="update-status">{updateInstallMessage}</div>{/if}
            </div>
          {/if}
        {/if}
        <p class="settings-offline-note">仅在你主动点击「检查版本更新」或「一键无缝更新」时联网访问 GitHub，其余功能全程离线。</p>
      </section>
{#if backend.desktop && cacheStats}
  <div class="cache-panel">
    <div class="cache-panel-head">
      <span style="display:inline-flex;align-items:center;gap:6px"><HardDrive size={14}/>本地缓存空间</span>
      <b>{formatBytes(cacheStats.totalBytes)} · {cacheStats.totalFiles} 文件</b>
    </div>
    <div class="cache-bar">
      {#each cacheStats.buckets as b}
        {#if cacheStats.totalBytes > 0 && b.bytes > 0}
          <span style={`width:${(b.bytes / cacheStats.totalBytes) * 100}%;background:${cacheColors[b.scope] ?? '#6ea8c4'}`} title={`${b.label}: ${formatBytes(b.bytes)}`}></span>
        {/if}
      {/each}
    </div>
    <div class="cache-list">
      {#each cacheStats.buckets as b}
        <div class="cache-row">
          <label>
            <input type="checkbox" checked={selectedCacheScopes.includes(b.scope)} onchange={() => toggleCacheScope(b.scope)}/>
            <i style={`background:${cacheColors[b.scope] ?? '#6ea8c4'}`}></i>
            <span>{b.label}</span>
          </label>
          <b>{formatBytes(b.bytes)}</b>
        </div>
      {/each}
    </div>
    <div class="cache-actions">
      <Button size="sm" variant="outline" onclick={refreshCacheStats}><RotateCcw size={12}/>刷新</Button>
      <Button size="sm" variant="outline" disabled={!selectedCacheScopes.length || cacheCleaning} onclick={cleanSelectedCache}>
        {#if cacheCleaning}<LoaderCircle class="spin" size={12}/>清理中…{:else}<Trash2 size={12}/>清理所选{/if}
      </Button>
    </div>
  </div>
{/if}
</div></div>{/if}
