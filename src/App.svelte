<script lang="ts">
  import { onMount } from 'svelte';
  import { animate } from 'motion';
  import {
    Aperture, ArrowUpRight, Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp,
    Compass, Download, Expand, Eye, EyeOff, Hand, Layers3, LoaderCircle, LocateFixed,
    Minus, MousePointer2, Plus, RotateCcw, ScanLine, Search, Settings2, ShieldCheck,
    Sparkles, Upload, X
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
  import type {
    AnnotationSettings, AnnotationStyle, DetectedStar, ImageAsset, JobEvent,
    RuntimeStatus, SolveAnchor, SolveResult
  } from '$lib/types';
  import AnnotationPanel from '$lib/components/workspace/AnnotationPanel.svelte';
  import PhotoLibrary from '$lib/components/workspace/PhotoLibrary.svelte';
  import StatusBar from '$lib/components/workspace/StatusBar.svelte';
  import SolutionSummary from '$lib/components/workspace/SolutionSummary.svelte';
  import SkyOverlay from '$lib/components/workspace/SkyOverlay.svelte';
  import SolveProcess from '$lib/components/workspace/SolveProcess.svelte';
  import ImageProcessingWorkspace from '$lib/components/workspace/ImageProcessingWorkspace.svelte';
  import StackWorkspace from '$lib/components/workspace/StackWorkspace.svelte';
  import { renderAnnotatedPng } from '$lib/export';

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
  let workspaceMode = $state<'recognition' | 'stacking' | 'processing'>('recognition');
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
    messier: false, caldwell: false, melotte: false, ngcIc: false
  });
  let processEvent = $state<JobEvent | null>(null);
  let previewStars = $state<DetectedStar[]>([]);
  let solveAnchors = $state<SolveAnchor[]>([]);
  let seedGuides = $state<SolveAnchor[]>([]);
  let deepSkyCatalogReady = $state(isDeepSkyCatalogReady());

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
      await backend.cancelSolve(jobId).catch(e => (error = String(e)));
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
    if (target) await backend.closeImage(target).catch(e => (error = String(e)));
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
      for (const next of batch) {
        await acceptAsset(next);
      }
      if (batch.length > 1) {
        notify(`已并发导入 ${batch.length} 张照片`);
      }
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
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

  async function solve() {
    if (!asset || busy || loading || exporting) return;
    if (!backend.desktop) {
      error = '离线识别需要桌面引擎。请运行桌面版程序；浏览器中可以查看真实解算示例。';
      return;
    }
    const targetAsset = asset;
    const version = documentVersion;
    const prevMap = { ...solutionsByAsset };
    const cleared = { ...solutionsByAsset };
    delete cleared[targetAsset.id];
    solutionsByAsset = cleared;

    busy = true;
    error = '';
    elapsed = 0;
    jobId = crypto.randomUUID();
    processEvent = { jobId, stage: 'preparing', message: '正在准备照片…', elapsedMs: 0, progress: 2 };
    previewStars = [];
    solveAnchors = [];
    seedGuides = [];
    status = '正在准备照片…';

    const started = performance.now();
    const timer = setInterval(() => (elapsed = (performance.now() - started) / 1000), 250);
    try {
      const result = await backend.solveImage(targetAsset, jobId, 60, skyRange[0] / 100);
      if (version !== documentVersion) return;
      previewStars = result.detectedStars ?? previewStars;
      processEvent = {
        jobId,
        stage: 'calibrating',
        message: '正在用整幅星表复核实测星点…',
        elapsedMs: Math.round(performance.now() - started),
        progress: 90
      };
      status = '正在复核整幅星点…';
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

      const alignment = refineCatalogAlignment(result.wcs, result.detectedStars ?? []);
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
        jobId,
        stage: 'complete',
        message: '星点、星座和星名已完成同步校准',
        elapsedMs: Math.round(performance.now() - started),
        progress: 100
      };
    } catch (e) {
      if (version === documentVersion) {
        solutionsByAsset = prevMap;
        error = String(e);
        status = '解算未完成，可调整天空范围后重试';
      }
    } finally {
      clearInterval(timer);
      busy = false;
      jobId = '';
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
        chineseAsterisms
      );
      const stem = asset.name.replace(/\.[^.]+$/, '');
      if (await backend.savePng(png, `${stem}_星野标注.png`)) notify('标注图片已导出');
    } catch (e) {
      error = `导出失败：${e}`;
    } finally {
      exporting = false;
    }
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    zoom = Math.max(0.4, Math.min(8, zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  }

  let start = { x: 0, y: 0, px: 0, py: 0 };
  function pointerDown(e: PointerEvent) {
    if (!asset || e.button !== 0) return;
    dragging = true;
    start = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function pointerMove(e: PointerEvent) {
    if (dragging) pan = { x: start.px + e.clientX - start.x, y: start.py + e.clientY - start.y };
  }

  onMount(() => {
    void backend.runtimeStatus().then(s => (runtime = s)).catch(e => (error = String(e)));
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
      <button class:active={workspaceMode === 'recognition'} onclick={() => (workspaceMode = 'recognition')}><ScanLine size={15}/>星野识别<kbd>⌘1</kbd></button>
      <button class:active={workspaceMode === 'stacking'} onclick={() => (workspaceMode = 'stacking')}><Layers3 size={15}/>图像堆栈<kbd>⌘2</kbd></button>
      <button class:active={workspaceMode === 'processing'} onclick={() => (workspaceMode = 'processing')}><Settings2 size={15}/>影像处理<kbd>⌘3</kbd></button>
    </nav>
    <div class="header-end">
      <span class="offline"><i></i>本地离线</span>
      <button class="icon-btn" aria-label="运行环境设置" onclick={() => (settingsOpen = !settingsOpen)}><Settings2 size={17}/></button>
    </div>
  </header>

  <div class="workspace">
    <PhotoLibrary
      {assets}
      activeId={activeAssetId}
      {solvedIds}
      {loading}
      {busy}
      {exporting}
      {exampleMode}
      onimport={choose}
      onselect={selectAsset}
      onclose={closePhoto}
      onexample={loadExample}
    />

    {#if workspaceMode === 'recognition'}
    <main class="main-workspace">
      <div class="canvas-topbar">
        <div class="breadcrumb"><span>星野识别</span><ChevronRight size={12}/><strong>{asset ? asset.name : '未命名星野'}</strong>{#if exampleMode}<span class="example-tag">示例</span>{/if}</div>
        <div class="canvas-tools">
          <button class:tool-active={!compare} class="icon-btn" title="显示标注" onclick={() => (compare = false)}><MousePointer2 size={15}/></button>
          <button class:tool-active={compare} class="icon-btn" title="查看原图" onclick={() => (compare = !compare)}><Eye size={16}/></button>
          {#if asset}<button class="icon-btn" title="关闭照片 (Ctrl+W)" aria-label="关闭照片" onclick={() => closePhoto()} disabled={loading || exporting}><X size={17}/></button>{/if}
          <span class="tool-divider"></span>
          <button class="icon-btn" title="适应画布 (0)" onclick={fit}><Expand size={16}/></button>
        </div>
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class:drag-over={dragOver} class:dragging class="viewport" bind:this={viewport} bind:clientWidth={canvasWidth} bind:clientHeight={canvasHeight} onwheel={wheel} onpointerdown={pointerDown} onpointermove={pointerMove} onpointerup={() => (dragging = false)} onpointercancel={() => (dragging = false)} ondragover={e => { e.preventDefault(); dragOver = true; }} ondragleave={() => (dragOver = false)} ondrop={e => { e.preventDefault(); dragOver = false; if (!backend.desktop && !busy && !loading) void browserFile(e.dataTransfer?.files[0]); }}>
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
        {#if busy}<SolveProcess event={processEvent} {elapsed} stars={previewStars} anchors={solveAnchors} imageWidth={asset?.width ?? 0} imageHeight={asset?.height ?? 0} skyFraction={skyRange[0] / 100} oncancel={() => backend.cancelSolve(jobId).catch(e => (error = String(e)))}/>{/if}
        <div class="viewport-bottom"><span><Hand size={12}/>拖动平移<span class="dot-sep">·</span>滚轮缩放</span><div class="zoom-controls"><button aria-label="缩小" onclick={() => (zoom = Math.max(0.4, zoom / 1.2))}><Minus size={13}/></button><button class="zoom-value" onclick={fit}>{asset ? Math.round(scale * 100) : 100}%<ChevronDown size={10}/></button><button aria-label="放大" onclick={() => (zoom = Math.min(8, zoom * 1.2))}><Plus size={13}/></button></div></div>
      </div>
      <StatusBar {asset} solved={!!solution} status={busy ? `${status} · ${elapsed.toFixed(1)} s` : error ? status : solution ? `${visibleCount} 个星座图层 · ${exampleMode ? '示例已解算' : '本地解算完成'}` : status}/>
    </main>

    <aside class="inspector">
      <div class="inspector-header"><span><Sparkles size={15}/>星野识别</span><span class="tiny-label">PLATE SOLVING</span></div>
      <div class="solve-box">
        <div class="solve-caption"><span class="step-number">01</span><span>找到照片的天空坐标</span></div>
        <p>匹配星点，定位星野，<br/>在原图上描绘星座。</p>
        <Button class="solve-button" onclick={solve} disabled={!asset || busy || loading || exporting}>
          {#if busy}<LoaderCircle class="spin" size={16}/>正在识别{:else}<ScanLine size={16}/>{solution ? '重新识别星空' : '开始识别星空'}{/if}
          <span>↗</span>
        </Button>
        <div class="engine-note"><ShieldCheck size={11}/>{runtime?.ready ? '本地引擎已就绪' : 'ASTROMETRY.NET · 本地解算'}</div>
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
        <Button variant="outline" class="export-button" disabled={!solution || exporting || busy || loading} onclick={exportImage}>
          {#if exporting}<LoaderCircle class="spin" size={15}/>准备原图与导出…{:else}<Download size={15}/>导出标注图片<ArrowUpRight size={13}/>{/if}
        </Button>
        <span>{asset?.isRaw ? '相机预览分辨率 · PNG 导出' : '原图分辨率 · PNG 无损导出'}</span>
      </div>
    </aside>
    {:else if workspaceMode === 'processing'}
      <ImageProcessingWorkspace {asset} skyFraction={skyRange[0] / 100} onimport={choose} onclose={() => closePhoto()} oncreated={handleGeneratedAsset}/>
    {:else}
      <StackWorkspace activeAsset={asset} workspaceAssets={assets} skyFraction={skyRange[0] / 100} onimport={choose} onclose={() => closePhoto()} oncreated={handleGeneratedAsset}/>
    {/if}
  </div>
  <footer class="app-footer"><span><span class="footer-star">✧</span>把宇宙的浪漫，留在你的照片里。</span><span>开源 · 免费 · 为星空而造<button title="运行环境说明" onclick={() => (settingsOpen = !settingsOpen)}><CircleHelp size={13}/></button></span></footer>
</div>

{#if error}<div class="error-toast" role="alert"><span>{error}</span><button aria-label="关闭提示" onclick={() => (error = '')}><X size={15}/></button></div>{/if}
{#if toast}<div class="toast" role="status"><CheckCheck size={16}/>{toast}</div>{/if}
{#if settingsOpen}<div class="modal-backdrop" role="presentation" onclick={e => { if (e.target === e.currentTarget) settingsOpen = false; }}><div class="settings-modal" role="dialog" aria-modal="true" aria-label="离线运行环境" tabindex="-1"><div class="section-title"><span>离线运行环境</span><button class="icon-btn" aria-label="关闭" onclick={() => (settingsOpen = false)}><X size={17}/></button></div><ShieldCheck size={28} strokeWidth={1.2}/><h2>{runtime?.ready ? '一切就绪，去探索星空吧。' : '准备本地解算环境'}</h2><p>{runtime?.reason || '正在检查运行环境…'}</p><dl><dt>运行模式</dt><dd>{backend.desktop ? 'Windows 桌面' : '浏览器预览'}</dd><dt>索引文件</dt><dd>{runtime?.indexCount ?? 0} 个</dd><dt>引擎</dt><dd>{runtime?.enginePath || '尚未检测到'}</dd></dl><p class="settings-help">开发环境运行 <code>python scripts/setup-runtime.py</code> 准备本地引擎与广角索引。照片解算过程不访问网络。</p><Button onclick={async () => (runtime = await backend.runtimeStatus())}><RotateCcw size={14}/>重新检测</Button></div></div>{/if}
