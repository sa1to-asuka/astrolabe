<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    Aperture, ArrowLeftRight, ArrowUpRight, Check, Cpu, Crop, Download, Droplets, Expand,
    ImagePlus, Layers3, LoaderCircle, Minus, Plus, Redo2, RotateCcw, Save, ScanLine, SlidersHorizontal,
    Sparkles, SunMedium, Telescope, Trash2, Undo2, WandSparkles, X
  } from '@lucide/svelte';
  import { Button } from '$lib/components/ui/button';
  import { Switch } from '$lib/components/ui/switch';
  import * as backend from '$lib/backend';
  import {
    apscDenoiseModes, defaultProcessing, defaultToneCurves, ImageRenderer, processingPresets, renderProcessedDataUrl,
    type ApscDenoiseMode, type ProcessingParameters
  } from '$lib/processing';
  import ToneCurveEditor from './ToneCurveEditor.svelte';
  import type { DenoiseMetrics, DenoiseProgressEvent, ImageAsset, UserPreset } from '$lib/types';

  let {
    asset,
    workspaceAssets = [],
    skyFraction = 1,
    onimport,
    onclose,
    oncreated
  }: {
    asset: ImageAsset | null;
    workspaceAssets?: ImageAsset[];
    skyFraction?: number;
    onimport: () => void;
    onclose: () => void;
    oncreated?: (asset: ImageAsset, nextMode?: 'recognition' | 'stacking') => void;
  } = $props();

  function makeApscParams(mode: ApscDenoiseMode = apscDenoiseModes[1]): ProcessingParameters {
    return {
      ...defaultProcessing,
      bgOffset: [...defaultProcessing.bgOffset] as [number, number, number],
      lumaDenoise: mode.lumaDenoise,
      chromaDenoise: mode.chromaDenoise,
      hotPixelRemoval: mode.hotPixelRemoval,
      bandingReduction: mode.bandingReduction,
      starProtect: mode.starProtect,
      denoiseDetailPreserve: mode.denoiseDetailPreserve
    };
  }

  let canvas = $state<HTMLCanvasElement>();
  let histCanvas = $state<HTMLCanvasElement>();
  let stageEl = $state<HTMLDivElement>();
  let stageWidth = $state(800);
  let stageHeight = $state(600);
  let renderer: ImageRenderer | null = null;

  let loading = $state(false);
  let ready = $state(false);
  let rendering = $state(false);
  let analyzing = $state(false);
  let denoiseRunning = $state(false);
  let denoiseJobId = $state('');
  let denoiseProgress = $state<DenoiseProgressEvent | null>(null);
  let rustPreviewPath = $state('');
  let rustDenoisedBasePath = $state('');
  let rustSourcePath = $state('');
  let rustDbeBgPath = $state('');
  let rustPreviewMs = $state(0);
  let rustMetrics = $state<DenoiseMetrics | null>(null);
  let usedRawLinear = $state(false);
  let appliedDenoiseSig = $state('');
  let appliedToneSig = $state('');
  let loadedWebglUrl = '';

  let editingDbe = $state(false);
  let showDbeModel = $state(false);
  let generatingDbe = $state(false);
  let showCropGuide = $state(false);
  let batchExporting = $state(false);
  let userPresets = $state<UserPreset[]>([]);
  let newPresetName = $state('');

  let exporting = $state(false);
  let committing = $state(false);
  let exportFormat = $state<'png' | 'tiff16' | 'jpg'>('png');

  let splitMode = $state(true);
  let compare = $state(50);
  let holdOriginal = $state(false);
  let draggingSplit = $state(false);
  let zoom = $state(1);
  let pan = $state({ x: 0, y: 0 });
  let panning = $state(false);
  let panStart = { x: 0, y: 0, px: 0, py: 0 };

  let params = $state<ProcessingParameters>(makeApscParams());
  let apscMode = $state<'light' | 'apsc' | 'heavy' | 'custom'>('apsc');
  let history = $state<ProcessingParameters[]>([]);
  let redoStack = $state<ProcessingParameters[]>([]);
  let preset = $state('custom');
  let toast = $state('');
  let error = $state('');
  let loadVersion = 0;
  let rustJobVersion = 0;
  let histTimer: number | undefined;

  function denoiseSignature(p: ProcessingParameters): string {
    return JSON.stringify([
      p.lumaDenoise,
      p.chromaDenoise,
      p.hotPixelRemoval,
      p.bandingReduction,
      p.starProtect,
      p.denoiseDetailPreserve,
      p.useRawLinear,
      p.lightPollution,
      p.scnr,
      p.defringe,
      p.bgOffset,
      p.dbeEnabled,
      p.dbeSamples,
      p.dbeStrength,
      p.dbeSmoothing,
      p.dbeMode,
      p.starlessStretch,
      p.starColorBoost,
      p.layerView,
      p.rotateDeg,
      p.cropRect
    ]);
  }

  function toneSignature(p: ProcessingParameters): string {
    return JSON.stringify([
      p.exposure,
      p.contrast,
      p.highlights,
      p.shadows,
      p.whites,
      p.blacks,
      p.mtfShadow,
      p.mtfMidtone,
      p.ghsStretch,
      p.ghsLocal,
      p.ghsSymmetry,
      p.temperature,
      p.tint,
      p.saturation,
      p.vibrance,
      p.clarity,
      p.milkyWay,
      p.starSize,
      p.vignetteAmount,
      p.vignetteMidpoint,
      p.curves
    ]);
  }

  const currentDenoiseSig = $derived(denoiseSignature(params));
  const currentToneSig = $derived(toneSignature(params));
  const hasDenoised = $derived(!!rustPreviewPath);
  const denoiseDirty = $derived(hasDenoised && currentDenoiseSig !== appliedDenoiseSig);
  const toneDirtyAfterDenoise = $derived(hasDenoised && currentToneSig !== appliedToneSig);
  const originalDisplaySrc = $derived(
    asset ? backend.assetUrl(rustSourcePath || asset.previewPath) : ''
  );

  const fitScale = $derived(
    asset ? Math.min((stageWidth - 48) / asset.width, (stageHeight - 84) / asset.height) : 1
  );
  const totalScale = $derived(Math.max(0.02, fitScale * zoom));
  const frameBox = $derived.by(() => {
    if (!asset) {
      return {
        left: 0, top: 0, right: stageWidth, bottom: stageHeight,
        width: stageWidth, height: stageHeight,
        vTop: 0, vHeight: stageHeight,
        dividerX: stageWidth * 0.5,
        labelTop: 12, labelLeft: 12, labelRight: 12
      };
    }
    const width = asset.width * totalScale;
    const height = asset.height * totalScale;
    const left = stageWidth * 0.5 + pan.x - width * 0.5;
    const top = stageHeight * 0.5 + pan.y - height * 0.5;
    const right = left + width;
    const bottom = top + height;
    const vTop = Math.max(0, top);
    const vBottom = Math.min(stageHeight, bottom);
    const vHeight = Math.max(0, vBottom - vTop);
    const minDiv = Math.max(10, left);
    const maxDiv = Math.min(stageWidth - 10, right);
    const dividerX = Math.max(minDiv, Math.min(maxDiv, left + (compare / 100) * width));
    const labelTop = Math.max(10, Math.min(stageHeight - 48, top + 10));
    const labelLeft = Math.max(12, Math.min(stageWidth - 96, left + 10));
    const labelRight = Math.max(12, Math.min(stageWidth - 116, stageWidth - right + 10));
    return { left, top, right, bottom, width, height, vTop, vHeight, dividerX, labelTop, labelLeft, labelRight };
  });

  const denoiseControls = [
    ['lumaDenoise', '亮度降噪强度 (6尺度+双NLM)', 0, 100, 1, ''],
    ['chromaDenoise', '彩噪 / 色斑消除', 0, 100, 1, ''],
    ['hotPixelRemoval', '热 / 冷噪点剔除', 0, 100, 1, ''],
    ['bandingReduction', 'CMOS 横条纹抑制', 0, 100, 1, ''],
    ['starProtect', '星点保护强度', 0, 100, 1, '%'],
    ['denoiseDetailPreserve', '纹理细节保留', 0, 100, 1, '%']
  ] as const;

  const toneGroups = [
    {
      title: '光害校正与消杂色',
      icon: Telescope,
      controls: [
        ['lightPollution', '去光害 (2D ABE)', 0, 100, 1, ''],
        ['scnr', '保亮去绿噪 (SCNR)', 0, 100, 1, ''],
        ['defringe', '星点紫边消除', 0, 100, 1, '']
      ]
    },
    {
      title: '天文非线性拉伸',
      icon: WandSparkles,
      controls: [
        ['ghsStretch', 'GHS 广义双曲拉伸', 0, 100, 1, ''],
        ['ghsLocal', 'GHS 局部对比 (b)', -5, 15, 0.2, ''],
        ['ghsSymmetry', 'GHS 保护中心 (SP)', 0, 100, 1, '%'],
        ['mtfMidtone', 'MTF 中间调', 0.02, 0.95, 0.01, ''],
        ['mtfShadow', 'MTF 黑场裁切', 0, 0.5, 0.005, '']
      ]
    },
    {
      title: '光线与色彩',
      icon: SunMedium,
      controls: [
        ['exposure', '曝光', -2, 2, 0.01, 'EV'],
        ['contrast', '对比度', -100, 100, 1, ''],
        ['highlights', '高光', -100, 100, 1, ''],
        ['shadows', '阴影', -100, 100, 1, ''],
        ['whites', '白色阶', -100, 100, 1, ''],
        ['blacks', '黑色阶', -100, 100, 1, ''],
        ['temperature', '色温', -100, 100, 1, ''],
        ['tint', '色调', -100, 100, 1, ''],
        ['saturation', '饱和度', -100, 100, 1, ''],
        ['vibrance', '自然饱和度', -100, 100, 1, '']
      ]
    },
    {
      title: '银河与星点形态',
      icon: Droplets,
      controls: [
        ['milkyWay', '银河尘埃对比', 0, 100, 1, ''],
        ['clarity', '清晰度', -100, 100, 1, ''],
        ['starSize', '星点大小 (-缩/+放)', -100, 100, 1, '']
      ]
    }
  ] as const;

  function cloneParams(p: ProcessingParameters): ProcessingParameters {
    return {
      ...p,
      bgOffset: [...p.bgOffset] as [number, number, number],
      dbeSamples: (p.dbeSamples ?? []).map(s => ({ ...s })),
      curves: p.curves
        ? {
            master: p.curves.master.map(pt => [pt[0], pt[1]] as [number, number]),
            r: p.curves.r.map(pt => [pt[0], pt[1]] as [number, number]),
            g: p.curves.g.map(pt => [pt[0], pt[1]] as [number, number]),
            b: p.curves.b.map(pt => [pt[0], pt[1]] as [number, number])
          }
        : defaultToneCurves(),
      cropRect: p.cropRect ? ([...p.cropRect] as [number, number, number, number]) : [0, 0, 1, 1]
    };
  }

  /** Build WebGL parameter snapshot so desktop pre-denoise/post-denoise layering never doubles or loses denoising. */
  function webglRenderParams(p: ProcessingParameters): ProcessingParameters {
    const copy = cloneParams(p);
    if (backend.desktop) {
      copy.lumaDenoise = 0;
      copy.chromaDenoise = 0;
      copy.hotPixelRemoval = 0;
      if (rustDenoisedBasePath) {
        copy.lightPollution = 0;
        copy.scnr = 0;
        copy.defringe = 0;
        copy.bgOffset = [0, 0, 0];
      }
    }
    return copy;
  }

  function pushHistory() {
    history = [...history.slice(-24), cloneParams(params)];
    redoStack = [];
  }

  function undo() {
    if (!history.length) return;
    redoStack = [...redoStack, cloneParams(params)];
    params = history[history.length - 1];
    history = history.slice(0, -1);
    preset = 'custom';
    apscMode = 'custom';
  }

  function redo() {
    if (!redoStack.length) return;
    history = [...history, cloneParams(params)];
    params = redoStack[redoStack.length - 1];
    redoStack = redoStack.slice(0, -1);
    preset = 'custom';
    apscMode = 'custom';
  }

  function drawHistogram(hist: [number[], number[], number[]]) {
    if (!histCanvas) return;
    const ctx = histCanvas.getContext('2d');
    if (!ctx) return;
    const w = histCanvas.width;
    const h = histCanvas.height;
    ctx.clearRect(0, 0, w, h);

    let peak = 1;
    for (let c = 0; c < 3; c++) {
      for (let i = 3; i < 253; i++) peak = Math.max(peak, hist[c][i]);
    }
    const colors = ['rgba(236, 107, 107, 0.55)', 'rgba(116, 214, 158, 0.55)', 'rgba(114, 178, 240, 0.58)'];
    ctx.globalCompositeOperation = 'screen';
    for (let c = 0; c < 3; c++) {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * w;
        const norm = Math.sqrt(Math.min(1, hist[c][i] / peak));
        ctx.lineTo(x, h - norm * (h - 4));
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = colors[c];
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function fitView() {
    zoom = 1;
    pan = { x: 0, y: 0 };
  }

  function zoomToScaleRatio(pixelRatio: number) {
    if (!asset) return;
    zoom = Math.max(0.5, Math.min(8, pixelRatio / fitScale));
    pan = { x: 0, y: 0 };
  }

  function zoomOneToOne() {
    zoomToScaleRatio(1);
  }

  function clearRustDenoiseState() {
    if (denoiseRunning && denoiseJobId && backend.desktop) {
      void backend.cancelSolve(denoiseJobId).catch(() => {});
    }
    rustJobVersion++;
    denoiseRunning = false;
    denoiseJobId = '';
    denoiseProgress = null;
    rustPreviewPath = '';
    rustDenoisedBasePath = '';
    rustSourcePath = '';
    rustDbeBgPath = '';
    showDbeModel = false;
    editingDbe = false;
    rustMetrics = null;
    appliedDenoiseSig = '';
    appliedToneSig = '';
    usedRawLinear = false;
  }

  $effect(() => {
    const id = asset?.id;
    const path = asset?.previewPath;
    const target = canvas;
    untrack(() => {
      window.clearTimeout(histTimer);
      clearRustDenoiseState();
      loadedWebglUrl = '';
      if (!id || !path || !target) {
        ready = false;
        return;
      }
      const version = ++loadVersion;
      loading = true;
      error = '';
      ready = false;
      fitView();
      const url = backend.assetUrl(path);
      queueMicrotask(async () => {
        try {
          if (!renderer || renderer.canvas !== target) {
            renderer?.dispose();
            renderer = new ImageRenderer(target);
          }
          await renderer.load(url, 2400);
          if (version !== loadVersion) return;
          loadedWebglUrl = url;
          renderer.render(webglRenderParams(params), skyFraction);
          drawHistogram(renderer.sampleHistogram());
          ready = true;
        } catch (cause) {
          if (version === loadVersion) error = String(cause);
        } finally {
          if (version === loadVersion) loading = false;
        }
      });
    });
  });

  function scheduleHistogramRefresh() {
    window.clearTimeout(histTimer);
    histTimer = window.setTimeout(() => {
      if (ready && renderer && (!rustPreviewPath || toneDirtyAfterDenoise)) {
        drawHistogram(renderer.sampleHistogram());
      }
    }, 110);
  }

  $effect(() => {
    const snapshot = webglRenderParams(params);
    const activeBaseUrl = rustDenoisedBasePath
      ? backend.assetUrl(rustDenoisedBasePath)
      : asset
        ? backend.assetUrl(asset.previewPath)
        : '';
    const isReady = ready;
    const sf = skyFraction;
    untrack(() => {
      if (!isReady || !renderer || !activeBaseUrl) return;
      if (loadedWebglUrl !== activeBaseUrl) {
        const version = ++loadVersion;
        const targetUrl = activeBaseUrl;
        queueMicrotask(async () => {
          try {
            if (!renderer) return;
            await renderer.load(targetUrl, 2400);
            if (version !== loadVersion || !renderer) return;
            loadedWebglUrl = targetUrl;
            renderer.render(snapshot, sf);
            if (!rustPreviewPath || toneDirtyAfterDenoise) {
              drawHistogram(renderer.sampleHistogram());
            }
          } catch (cause) {
            if (version === loadVersion) error = String(cause);
          }
        });
        return;
      }
      rendering = true;
      renderer.render(snapshot, sf);
      scheduleHistogramRefresh();
      queueMicrotask(() => (rendering = false));
    });
  });

  function applyApscMode(id: ApscDenoiseMode['id']) {
    const mode = apscDenoiseModes.find(item => item.id === id);
    if (!mode) return;
    pushHistory();
    apscMode = id;
    preset = 'custom';
    params.lumaDenoise = mode.lumaDenoise;
    params.chromaDenoise = mode.chromaDenoise;
    params.hotPixelRemoval = mode.hotPixelRemoval;
    params.bandingReduction = mode.bandingReduction;
    params.starProtect = mode.starProtect;
    params.denoiseDetailPreserve = mode.denoiseDetailPreserve;
    notify(`已切换降噪档位「${mode.name}」，点击「${hasDenoised ? '重新降噪' : '开始降噪'}」生效`);
  }

  function applyPreset(id: string) {
    const item = processingPresets.find(candidate => candidate.id === id);
    if (!item) return;
    pushHistory();
    preset = id;
    apscMode = 'custom';
    params = { ...cloneParams(item.parameters), useRawLinear: params.useRawLinear };
    notify(`已应用「${item.name}」（点击「${hasDenoised ? '重新降噪' : '开始降噪'}」运行 APS-C 降噪）`);
  }

  function reset() {
    pushHistory();
    clearRustDenoiseState();
    params = { ...makeApscParams(), useRawLinear: params.useRawLinear };
    apscMode = 'apsc';
    preset = 'custom';
  }

  function notify(message: string) {
    toast = message;
    window.setTimeout(() => (toast = ''), 3200);
  }

  async function refreshUserPresets() {
    userPresets = await backend.listUserPresets().catch(() => []);
  }

  async function saveCustomPreset() {
    const name = newPresetName.trim();
    if (!name) {
      notify('请输入自定义预设名称');
      return;
    }
    const list = await backend.saveUserPreset({
      id: '',
      name,
      description: '自定义参数预设',
      createdAt: new Date().toISOString(),
      params: cloneParams(params) as unknown as Record<string, unknown>
    });
    userPresets = list;
    newPresetName = '';
    notify(`已保存预设「${name}」`);
  }

  function applyUserPreset(up: UserPreset) {
    pushHistory();
    params = { ...defaultProcessing, ...(up.params as unknown as Partial<ProcessingParameters>) };
    preset = up.id;
    apscMode = 'custom';
    notify(`已套用预设「${up.name}」`);
  }

  async function removeUserPreset(id: string) {
    userPresets = await backend.deleteUserPreset(id);
  }

  async function autoGenerateDbe() {
    if (!asset || generatingDbe || !backend.desktop) return;
    generatingDbe = true;
    try {
      const pts = await backend.generateDbeSamples(asset, skyFraction, 7, 5, params.useRawLinear);
      params.dbeSamples = pts;
      params.dbeEnabled = true;
      editingDbe = true;
      notify(`已生成 ${pts.length} 个避星采样点，点击「重新降噪」应用 DBE`);
    } catch (cause) {
      error = String(cause);
    } finally {
      generatingDbe = false;
    }
  }

  function onDbeOverlayClick(e: MouseEvent) {
    if (!editingDbe || !asset) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / Math.max(1, rect.height)));
    params.dbeSamples = [...params.dbeSamples, { x, y, radius: 0.018 }];
    params.dbeEnabled = true;
  }

  function removeDbePoint(idx: number) {
    params.dbeSamples = params.dbeSamples.filter((_, i) => i !== idx);
  }

  function applyCropAspect(ratio: number | null) {
    if (!asset || ratio === null) {
      params.cropRect = [0, 0, 1, 1];
      return;
    }
    const cur = asset.width / Math.max(1, asset.height);
    if (cur > ratio) {
      const nw = ratio / cur;
      const pad = (1 - nw) * 0.5;
      params.cropRect = [pad, 0, 1 - pad, 1];
    } else {
      const nh = cur / ratio;
      const pad = (1 - nh) * 0.5;
      params.cropRect = [0, pad, 1, 1 - pad];
    }
    showCropGuide = true;
  }

  async function runBatchExport() {
    if (!backend.desktop || batchExporting || !workspaceAssets.length) return;
    batchExporting = true;
    error = '';
    const jid = crypto.randomUUID();
    try {
      const saved = await backend.batchProcessExport(
        workspaceAssets.map(a => a.id),
        cloneParams(params),
        skyFraction,
        exportFormat,
        jid
      );
      if (saved?.length) notify(`批量处理完成 · 已导出 ${saved.length} 张照片`);
    } catch (cause) {
      error = String(cause);
    } finally {
      batchExporting = false;
    }
  }

  async function exportCollage(layout: 'split' | 'sideBySide') {
    if (!asset || !backend.desktop) return;
    try {
      const saved = await backend.exportComparisonCollage(asset, cloneParams(params), skyFraction, layout);
      if (saved) notify(`已导出前后对比拼图 (${saved.width}×${saved.height})`);
    } catch (cause) {
      error = String(cause);
    }
  }

  async function runAutoAnalyze(mode: 'stf' | 'neutral') {
    if (!asset || analyzing || !backend.desktop) return;
    analyzing = true;
    error = '';
    try {
      const res = await backend.autoAnalyzeImage(asset, skyFraction, params.useRawLinear);
      pushHistory();
      if (mode === 'stf') {
        params.mtfShadow = Number(res.mtfShadow.toFixed(4));
        params.mtfMidtone = Number(res.mtfMidtone.toFixed(3));
        notify(`Auto-STF 已应用 · 背景中值 ${(res.skyMedian * 100).toFixed(1)}%`);
      } else {
        params.bgOffset = res.bgOffset;
        notify('背景中和（自动白平衡）已应用');
      }
      preset = 'custom';
    } catch (cause) {
      error = String(cause);
    } finally {
      analyzing = false;
    }
  }

  async function runDenoise() {
    if (!asset) return;
    if (!backend.desktop) {
      notify('当前为浏览器预览模式，请使用桌面端运行 Rust APS-C 6 尺度 + Dual NLM 降噪引擎');
      return;
    }
    if (denoiseRunning && denoiseJobId) {
      await backend.cancelSolve(denoiseJobId).catch(() => {});
      return;
    }
    const job = ++rustJobVersion;
    const jid = crypto.randomUUID();
    const snapshot = cloneParams(params);
    denoiseJobId = jid;
    denoiseRunning = true;
    denoiseProgress = { jobId: jid, stage: 'decoding', message: '正在启动 APS-C 降噪引擎…', progress: 2, elapsedMs: 0 };
    error = '';

    try {
      const res = await backend.processPreview(asset, snapshot, skyFraction, jid);
      if (job !== rustJobVersion) return;
      rustPreviewPath = res.previewPath;
      rustDenoisedBasePath = res.denoisedBasePath;
      rustSourcePath = res.sourcePreviewPath ?? '';
      rustDbeBgPath = res.dbeBackgroundPath ?? '';
      rustPreviewMs = res.elapsedMs;
      rustMetrics = res.metrics;
      usedRawLinear = res.usedRawLinear;
      appliedDenoiseSig = denoiseSignature(snapshot);
      appliedToneSig = toneSignature(snapshot);
      drawHistogram(res.histogram);
      const m = res.metrics;
      notify(
        `APS-C 降噪完成 · 亮度噪点 -${m.noiseReductionPct.toFixed(0)}% · 彩噪 -${m.chromaReductionPct.toFixed(0)}% · ${(res.elapsedMs / 1000).toFixed(2)}s`
      );
    } catch (cause) {
      if (job === rustJobVersion) {
        const msg = String(cause);
        if (msg.includes('取消')) notify('已取消降噪任务');
        else error = msg;
      }
    } finally {
      if (job === rustJobVersion) {
        denoiseRunning = false;
        denoiseJobId = '';
        denoiseProgress = null;
      }
    }
  }

  async function exportImage() {
    if (!asset || exporting) return;
    exporting = true;
    error = '';
    try {
      if (backend.desktop) {
        const res = await backend.exportProcessed(asset, cloneParams(params), skyFraction, exportFormat);
        if (res) {
          notify(`已导出 ${res.format.toUpperCase()} (${res.width}×${res.height}) · ${(res.elapsedMs / 1000).toFixed(1)} s`);
        }
      } else {
        const source = await backend.exportSource(asset);
        const image = await renderProcessedDataUrl(backend.assetUrl(source), asset, params, skyFraction);
        if (await backend.savePng(image, '星野后期.png')) notify('处理后的 PNG 已导出');
      }
    } catch (cause) {
      error = `导出失败：${String(cause)}`;
    } finally {
      exporting = false;
    }
  }

  async function commitAndSolve() {
    if (!asset || committing || !backend.desktop || !oncreated) return;
    committing = true;
    error = '';
    try {
      const next = await backend.commitProcessedAsset(asset, cloneParams(params), skyFraction);
      oncreated({ ...next, kind: 'processed' }, 'recognition');
    } catch (cause) {
      error = String(cause);
    } finally {
      committing = false;
    }
  }

  function onWheel(e: WheelEvent) {
    if (!asset) return;
    e.preventDefault();
    zoom = Math.max(0.4, Math.min(8, zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  }

  function updateSplitFromClientX(clientX: number) {
    if (!stageEl || !asset) return;
    const rect = stageEl.getBoundingClientRect();
    const frameWidth = asset.width * totalScale;
    if (frameWidth <= 0) return;
    const frameLeft = rect.left + stageWidth * 0.5 + pan.x - frameWidth * 0.5;
    compare = Math.round(Math.max(0, Math.min(100, ((clientX - frameLeft) / frameWidth) * 100)));
  }

  function onStagePointerDown(e: PointerEvent) {
    if (!asset || e.button !== 0 || draggingSplit) return;
    panning = true;
    panStart = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  }

  function onSplitPointerDown(e: PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    draggingSplit = true;
    updateSplitFromClientX(e.clientX);
  }

  onMount(() => {
    void refreshUserPresets();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      void import('motion').then(({ animate }) =>
        animate('.processing-stage', { opacity: [0, 1], scale: [0.985, 1] }, { duration: 0.35 })
      );
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (backend.desktop) {
      void import('@tauri-apps/api/event').then(async ({ listen }) => {
        const off = await listen<DenoiseProgressEvent>('denoise-progress', ({ payload }) => {
          if (payload.jobId === denoiseJobId) {
            denoiseProgress = payload;
          }
        });
        if (disposed) off();
        else unlisten = off;
      });
    }

    const onMove = (e: PointerEvent) => {
      if (draggingSplit) {
        updateSplitFromClientX(e.clientX);
      } else if (panning) {
        pan = { x: panStart.px + e.clientX - panStart.x, y: panStart.py + e.clientY - panStart.y };
      }
    };
    const onUp = () => {
      draggingSplit = false;
      panning = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')) {
        e.preventDefault();
        redo();
      } else if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        holdOriginal = true;
      } else if (e.key === '0' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        fitView();
      } else if (e.key === '1' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        zoomOneToOne();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') holdOriginal = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      disposed = true;
      unlisten?.();
      if (denoiseRunning && denoiseJobId && backend.desktop) {
        void backend.cancelSolve(denoiseJobId).catch(() => {});
      }
      window.clearTimeout(histTimer);
      renderer?.dispose();
      renderer = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  });
</script>

<main class="main-workspace feature-workspace processing-workspace">
  <div class="canvas-topbar">
    <div class="breadcrumb">
      <span>影像处理</span>
      <span class="crumb-separator">/</span>
      <strong>{asset?.name ?? '等待导入照片'}</strong>
      {#if asset}
        <span class="live-badge">
          {hasDenoised
            ? (usedRawLinear ? 'RUST RAW 16-BIT 降噪' : 'RUST APS-C 6尺度+NLM')
            : '点击右侧「开始降噪」'}
        </span>
      {/if}
    </div>
    <div class="canvas-tools">
      {#if asset}
        <Button size="sm" variant="outline" class={`compare-mode-btn ${splitMode ? 'active' : ''}`} title="左右分屏对比" onclick={() => (splitMode = !splitMode)}>
          <ArrowLeftRight size={13}/>分屏
        </Button>
        <Button
          size="sm"
          variant="outline"
          class={`compare-mode-btn ${holdOriginal ? 'active' : ''}`}
          title="按住查看原图 (空格)"
          onpointerdown={() => (holdOriginal = true)}
          onpointerup={() => (holdOriginal = false)}
          onpointerleave={() => (holdOriginal = false)}
        >
          <Aperture size={13}/>按住看原图
        </Button>
        <Button size="sm" variant="outline" class="compare-mode-btn" title="1:1 原像素查看降噪细节 (1)" onclick={zoomOneToOne}>1:1</Button>
        <Button size="sm" variant="outline" class="compare-mode-btn" title="200% 放大检视噪点与星点" onclick={() => zoomToScaleRatio(2)}>200%</Button>
        {#if backend.desktop}
          <Button size="sm" variant="outline" class="rust-preview-btn" disabled={!asset} onclick={runDenoise}>
            {#if denoiseRunning}<LoaderCircle class="spin" size={13}/>取消 ({denoiseProgress?.progress ?? 0}%)
            {:else}<Sparkles size={13}/>{denoiseDirty ? '重新降噪' : hasDenoised ? '已降噪' : '开始降噪'}{/if}
          </Button>
        {/if}
      {/if}
      <button class="icon-btn" title="适应窗口 (0)" onclick={fitView}><Expand size={15}/></button>
      {#if asset}<button class="icon-btn" title="关闭照片" aria-label="关闭照片" onclick={onclose}><X size={16}/></button>{/if}
    </div>
  </div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={stageEl}
    bind:clientWidth={stageWidth}
    bind:clientHeight={stageHeight}
    class="processing-stage"
    class:panning
    onwheel={onWheel}
    onpointerdown={onStagePointerDown}
  >
    {#if asset}
      {@const clipLeft = holdOriginal ? 100 : splitMode ? compare : 0}
      <div
        class="processing-frame"
        class:rendering
        style={`width:${asset.width}px;height:${asset.height}px;transform:translate(-50%,-50%) translate(${pan.x}px,${pan.y}px) scale(${totalScale})`}
      >
        <img src={originalDisplaySrc} alt="原始照片" draggable="false"/>
        <canvas bind:this={canvas} style={`clip-path:inset(0 0 0 ${clipLeft}%)`} aria-label="WebGL 处理预览"></canvas>
        {#if rustPreviewPath && !holdOriginal && !toneDirtyAfterDenoise}
          <img
            class="rust-preview-layer"
            src={backend.assetUrl(showDbeModel && rustDbeBgPath ? rustDbeBgPath : rustPreviewPath)}
            alt="APS-C Rust 无损降噪预览"
            draggable="false"
            style={`clip-path:inset(0 0 0 ${clipLeft}%)`}
          />
        {/if}
        {#if editingDbe && asset}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="dbe-overlay" onclick={onDbeOverlayClick} title="左键添加背景采样点，点击圆点移除">
            {#each params.dbeSamples as pt, i}
              <button
                class="dbe-point"
                style={`left:${pt.x * 100}%;top:${pt.y * 100}%`}
                title="点击移除该采样点"
                onclick={ev => { ev.stopPropagation(); removeDbePoint(i); }}
                aria-label={`移除采样点 ${i + 1}`}
              ></button>
            {/each}
          </div>
        {/if}
        {#if showCropGuide && asset}
          <div class="crop-overlay">
            <div
              class="crop-frame"
              style={`left:${params.cropRect[0] * 100}%;top:${params.cropRect[1] * 100}%;width:${(params.cropRect[2] - params.cropRect[0]) * 100}%;height:${(params.cropRect[3] - params.cropRect[1]) * 100}%`}
            ></div>
          </div>
        {/if}
      </div>

      {#if splitMode && !holdOriginal && frameBox.vHeight > 8}
        <div
          class="compare-divider"
          class:dragging={draggingSplit}
          style={`left:${frameBox.dividerX}px;top:${frameBox.vTop}px;height:${frameBox.vHeight}px`}
          onpointerdown={onSplitPointerDown}
        ><i title="左右拖动对比降噪前后"><ArrowLeftRight size={13}/></i></div>
        <span class="compare-label compare-label-original" style={`left:${frameBox.labelLeft}px;top:${frameBox.labelTop}px`}>原图</span>
        <span class="compare-label compare-label-processed" style={`right:${frameBox.labelRight}px;top:${frameBox.labelTop}px`}>
          {hasDenoised ? (toneDirtyAfterDenoise ? '已降噪 + 实时调色' : 'APS-C 降噪后') : '未降噪预览'}
        </span>
      {:else if holdOriginal}
        <div class="original-badge">原始照片（松开恢复处理视图）</div>
      {/if}

      {#if loading}
        <div class="processing-loading"><LoaderCircle class="spin" size={22}/><span>正在加载高分辨率预览…</span></div>
      {/if}

      {#if denoiseRunning && denoiseProgress}
        <div class="denoise-progress-overlay" role="status">
          <div class="denoise-progress-head">
            <span><LoaderCircle class="spin" size={14}/>{denoiseProgress.message}</span>
            <b>{denoiseProgress.progress}% · {(denoiseProgress.elapsedMs / 1000).toFixed(1)}s</b>
          </div>
          <div class="denoise-progress-track"><i style={`width:${denoiseProgress.progress}%`}></i></div>
          <button onclick={runDenoise}>取消降噪</button>
        </div>
      {/if}

      <div class="processing-corner">
        <span>
          {hasDenoised
            ? `RUST APS-C 6-SCALE + DUAL NLM · ${rustPreviewMs}ms${toneDirtyAfterDenoise ? ' + WEBGL TONE' : ''}`
            : 'READY · 点击右侧「开始降噪」执行半画幅 6 尺度 + Dual NLM 降噪'}
        </span>
        <b>{rendering ? 'RENDERING' : `${Math.round(totalScale * 100)}%`}</b>
      </div>

      <div class="viewport-bottom processing-zoom-bar">
        <span>拖动画面平移 · 滚轮缩放 · 拖动中线对比 · 1键1:1 · 空格看原图</span>
        <div class="zoom-controls">
          <button aria-label="缩小" onclick={() => (zoom = Math.max(0.4, zoom / 1.2))}><Minus size={13}/></button>
          <button class="zoom-value" onclick={fitView}>{Math.round(totalScale * 100)}%</button>
          <button aria-label="放大" onclick={() => (zoom = Math.min(8, zoom * 1.2))}><Plus size={13}/></button>
        </div>
      </div>
    {:else}
      <div class="processing-empty-center">
        <div class="feature-empty">
          <span class="feature-empty-icon"><WandSparkles size={30}/></span>
          <small>ASTRO PHOTO LAB</small>
          <h1>把夜色，调成你看见的样子。</h1>
          <p>APS-C 6 尺度护星小波 + 引导滤色 + 双尺度快速 NLM 降噪、GHS 广义双曲拉伸与 16-bit 导出。</p>
          <Button onclick={onimport}><ImagePlus size={15}/>选择照片</Button>
        </div>
      </div>
    {/if}
  </div>

  <div class="feature-statusbar">
    <span>
      <i class:ready={hasDenoised || ready}></i>
      {asset
        ? hasDenoised
          ? `已完成 APS-C 无损降噪（亮度噪点 -${rustMetrics?.noiseReductionPct.toFixed(0) ?? 0}% · 彩噪 -${rustMetrics?.chromaReductionPct.toFixed(0) ?? 0}%）`
          : ready
            ? '预览就绪 · 点击右侧「开始降噪」启动半画幅降噪引擎'
            : '正在准备预览'
        : '等待照片'}
    </span>
    <span>{asset ? `${asset.width.toLocaleString()} × ${asset.height.toLocaleString()} px` : 'RAW · TIFF · JPEG · PNG'}</span>
  </div>
</main>

<aside class="inspector processing-inspector">
  <div class="inspector-header">
    <span><SlidersHorizontal size={15}/>影像处理</span>
    <span class="annotation-quick">
      <button class="icon-btn" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={!history.length} onclick={undo}><Undo2 size={14}/></button>
      <button class="icon-btn" title="重做 (Ctrl+Y)" aria-label="重做" disabled={!redoStack.length} onclick={redo}><Redo2 size={14}/></button>
      <button class="icon-btn" title="恢复默认" aria-label="恢复默认" onclick={reset}><RotateCcw size={14}/></button>
    </span>
  </div>

  <div class="histogram-box">
    <canvas bind:this={histCanvas} width="268" height="52" aria-label="RGB 直方图"></canvas>
    <div class="histogram-legend"><span>0</span><span>RGB 直方图</span><span>255</span></div>
  </div>

  <div class="inspector-scroll processing-controls">
    <section class="denoise-hero-card">
      <div class="denoise-hero-head">
        <span><Sparkles size={14}/>APS-C 星空降噪</span>
        <span class={`denoise-state ${denoiseRunning ? 'running' : denoiseDirty ? 'dirty' : hasDenoised ? 'done' : ''}`}>
          {denoiseRunning ? '降噪中…' : denoiseDirty ? '参数已改' : hasDenoised ? '已降噪' : '待启动'}
        </span>
      </div>

      <div class="apsc-tier-grid" role="group" aria-label="APS-C 降噪档位">
        {#each apscDenoiseModes as mode}
          <button
            class:active={apscMode === mode.id}
            onclick={() => applyApscMode(mode.id)}
            title={mode.description}
            disabled={denoiseRunning}
          >
            <span>{mode.name}</span>
            {#if mode.badge}<small>{mode.badge}</small>{/if}
          </button>
        {/each}
      </div>

      {#each denoiseControls as control}
        {@const [key, label, min, max, step, unit] = control}
        <label class="processing-slider compact-slider">
          <span>{label}<b>{Math.round(params[key])}{unit}</b></span>
          <input
            type="range"
            {min}
            {max}
            {step}
            value={params[key]}
            onpointerdown={pushHistory}
            oninput={event => {
              params[key] = Number(event.currentTarget.value);
              apscMode = 'custom';
              preset = 'custom';
            }}
            aria-label={label}
          />
        </label>
      {/each}

      {#if asset?.isRaw}
        <div class="raw-linear-toggle">
          <span><Cpu size={12}/>RAW 16-bit 线性原片解码</span>
          <Switch bind:checked={params.useRawLinear} size="sm" aria-label="RAW 16-bit 线性原片解码"/>
        </div>
      {/if}

      <Button
        class={`denoise-cta-btn ${denoiseRunning ? 'running' : denoiseDirty ? 'dirty' : hasDenoised ? 'done' : ''}`}
        disabled={!asset}
        onclick={runDenoise}
      >
        {#if denoiseRunning}
          <LoaderCircle class="spin" size={15}/>取消降噪 ({denoiseProgress?.progress ?? 0}%)
        {:else if denoiseDirty}
          <Sparkles size={15}/>重新降噪（应用新参数）
        {:else if hasDenoised}
          <Check size={15}/>降噪已生效 · 点击重新降噪
        {:else}
          <Sparkles size={15}/>开始降噪
        {/if}
      </Button>

      {#if rustMetrics && hasDenoised}
        <div class="denoise-telemetry">
          <span>
            <Check size={12}/>
            亮度噪点 <b>-{rustMetrics.noiseReductionPct.toFixed(0)}%</b> · 彩噪 <b>-{rustMetrics.chromaReductionPct.toFixed(0)}%</b> · 保护 <b>{rustMetrics.starsProtected}</b> 星 · {(rustPreviewMs / 1000).toFixed(1)}s
          </span>
          <button onclick={zoomOneToOne} title="缩放至 1:1 像素查看前后对比">1:1 放大对比</button>
        </div>
      {:else}
        <p class="denoise-hint">针对半画幅高感夜空粒子感、暗部色斑与星点保护深度优化，点击上方按钮生效。</p>
      {/if}
    </section>

    {#if backend.desktop && asset}
      <div class="astro-quick-actions">
        <Button size="sm" variant="outline" disabled={analyzing || !asset} onclick={() => runAutoAnalyze('stf')}>
          <WandSparkles size={12}/>一键智能拉伸
        </Button>
        <Button size="sm" variant="outline" disabled={analyzing || !asset} onclick={() => runAutoAnalyze('neutral')}>
          <Aperture size={12}/>背景中和白平衡
        </Button>
      </div>
    {/if}

    <div class="processing-toolbar">
      <div class="preset-label"><span>风格预设</span><button onclick={reset}><RotateCcw size={12}/>恢复默认</button></div>
      <div class="preset-grid">
        {#each processingPresets as item}
          <button class:active={preset === item.id} onclick={() => applyPreset(item.id)}>
            <span>{item.name}</span><small>{item.description}</small>
          </button>
        {/each}
      </div>
      {#if userPresets.length}
        {#each userPresets as up (up.id)}
          <div class="user-preset-row">
            <button class="apply" onclick={() => applyUserPreset(up)}>{up.name}</button>
            <button class="del" title="删除预设" onclick={() => removeUserPreset(up.id)}><Trash2 size={11}/></button>
          </div>
        {/each}
      {/if}
      <div class="user-preset-row" style="margin-top:6px">
        <input
          type="text"
          bind:value={newPresetName}
          placeholder="保存当前为预设…"
          style="flex:1;padding:4px 7px;border-radius:5px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:#e2ebf2;font-size:11px"
        />
        <button class="proc-mini-btn" onclick={saveCustomPreset}><Save size={11}/>保存</button>
      </div>
    </div>

    {#if backend.desktop}
      <section class="processing-group">
        <div class="section-title">
          <span><Aperture size={14}/>交互式光害提取 (DBE)</span>
          <Switch bind:checked={params.dbeEnabled} size="sm" aria-label="启用 DBE"/>
        </div>
        <div class="proc-extra-exports" style="margin-bottom:6px">
          <button class="proc-mini-btn" disabled={!asset || generatingDbe} onclick={autoGenerateDbe}>
            {#if generatingDbe}<LoaderCircle class="spin" size={11}/>{/if}自动避星布点
          </button>
          <button class="proc-mini-btn" onclick={() => (editingDbe = !editingDbe)}>
            {editingDbe ? '完成点选' : `编辑点 (${params.dbeSamples.length})`}
          </button>
        </div>
        {#if params.dbeEnabled}
          <label class="processing-slider compact-slider">
            <span>扣除强度<b>{Math.round(params.dbeStrength)}%</b></span>
            <input type="range" min="0" max="100" bind:value={params.dbeStrength}/>
          </label>
          <label class="processing-slider compact-slider">
            <span>背景平滑度<b>{Math.round(params.dbeSmoothing)}%</b></span>
            <input type="range" min="5" max="100" bind:value={params.dbeSmoothing}/>
          </label>
          <div class="segmented-row">
            <button class:active={params.dbeMode === 'subtract'} onclick={() => (params.dbeMode = 'subtract')}>减法去光害</button>
            <button class:active={params.dbeMode === 'divide'} onclick={() => (params.dbeMode = 'divide')}>除法平暗角</button>
          </div>
          {#if rustDbeBgPath}
            <div class="toggle-row" style="margin-top:6px;font-size:11px;color:#9eb0be">
              <span>预览提取的光害模型图</span>
              <Switch bind:checked={showDbeModel} size="sm"/>
            </div>
          {/if}
        {/if}
      </section>

      <section class="processing-group">
        <div class="section-title"><span><Layers3 size={14}/>星点 / 银河分离 (Starless)</span></div>
        <div class="segmented-row">
          <button class:active={params.layerView === 'combined'} onclick={() => (params.layerView = 'combined')}>融合视图</button>
          <button class:active={params.layerView === 'starless'} onclick={() => (params.layerView = 'starless')}>纯无星层</button>
          <button class:active={params.layerView === 'starsOnly'} onclick={() => (params.layerView = 'starsOnly')}>纯星点层</button>
        </div>
        <label class="processing-slider compact-slider" style="margin-top:6px">
          <span>独立拉亮银河 (不爆星)<b>{Math.round(params.starlessStretch)}</b></span>
          <input type="range" min="-50" max="100" bind:value={params.starlessStretch}/>
        </label>
        <label class="processing-slider compact-slider">
          <span>星色恢复增强<b>{Math.round(params.starColorBoost)}</b></span>
          <input type="range" min="-50" max="100" bind:value={params.starColorBoost}/>
        </label>
      </section>
    {/if}

    <section class="processing-group">
      <div class="section-title"><span><SlidersHorizontal size={14}/>四通道曲线 (Tone Curve)</span></div>
      <ToneCurveEditor bind:curves={params.curves} onChange={() => { preset = 'custom'; }}/>
    </section>

    <section class="processing-group">
      <div class="section-title">
        <span><Crop size={14}/>暗角校正与裁剪拉直</span>
        <button class="text-button" style="font-size:10px" onclick={() => (showCropGuide = !showCropGuide)}>{showCropGuide ? '隐藏框' : '裁剪框'}</button>
      </div>
      <label class="processing-slider compact-slider">
        <span>广角暗角补偿<b>{Math.round(params.vignetteAmount)}</b></span>
        <input type="range" min="-100" max="100" bind:value={params.vignetteAmount}/>
      </label>
      <label class="processing-slider compact-slider">
        <span>暗角过渡中点<b>{Math.round(params.vignetteMidpoint)}%</b></span>
        <input type="range" min="15" max="90" bind:value={params.vignetteMidpoint}/>
      </label>
      <label class="processing-slider compact-slider">
        <span>地平线旋转拉直<b>{params.rotateDeg.toFixed(1)}°</b></span>
        <input type="range" min="-15" max="15" step="0.2" bind:value={params.rotateDeg}/>
      </label>
      <div class="segmented-row">
        <button onclick={() => applyCropAspect(null)}>原图</button>
        <button onclick={() => applyCropAspect(16 / 9)}>16:9</button>
        <button onclick={() => applyCropAspect(3 / 2)}>3:2</button>
        <button onclick={() => applyCropAspect(4 / 3)}>4:3</button>
        <button onclick={() => applyCropAspect(1)}>1:1</button>
      </div>
    </section>

    {#each toneGroups as group}
      {@const Icon = group.icon}
      <section class="processing-group">
        <div class="section-title"><span><Icon size={14}/>{group.title}</span></div>
        {#each group.controls as control}
          {@const [key, label, min, max, step, unit] = control}
          <label class="processing-slider">
            <span>{label}<b>{step < 0.1 ? params[key].toFixed(2) : step < 1 ? params[key].toFixed(1) : Math.round(params[key])}{unit}</b></span>
            <input
              type="range"
              {min}
              {max}
              {step}
              value={params[key]}
              onpointerdown={pushHistory}
              oninput={event => {
                params[key] = Number(event.currentTarget.value);
                preset = 'custom';
              }}
              aria-label={label}
            />
          </label>
        {/each}
      </section>
    {/each}
  </div>

  <div class="processing-export">
    {#if backend.desktop}
      <div class="export-format-row" role="group" aria-label="导出格式">
        <button class:active={exportFormat === 'png'} onclick={() => (exportFormat = 'png')}>PNG 无损</button>
        <button class:active={exportFormat === 'tiff16'} onclick={() => (exportFormat = 'tiff16')}>16-bit TIFF</button>
        <button class:active={exportFormat === 'jpg'} onclick={() => (exportFormat = 'jpg')}>JPEG 95%</button>
      </div>
    {/if}
    <Button class="export-primary-btn" disabled={!asset || exporting || loading} onclick={exportImage}>
      {#if exporting}<LoaderCircle class="spin" size={15}/>正在用 Rust 渲染原尺寸…{:else}<Download size={15}/>导出{exportFormat === 'tiff16' ? ' 16-bit TIFF' : exportFormat === 'jpg' ? ' JPEG' : ' PNG'}<ArrowUpRight size={12}/>{/if}
    </Button>
    {#if backend.desktop && oncreated}
      <Button variant="outline" class="commit-solve-btn" disabled={!asset || committing || exporting || loading} onclick={commitAndSolve}>
        {#if committing}<LoaderCircle class="spin" size={14}/>正在生成后期副本…{:else}<ScanLine size={14}/>生成后期副本并识别星空{/if}
      </Button>
      <div class="proc-extra-exports">
        <button class="proc-mini-btn" disabled={!asset} onclick={() => exportCollage('split')}>导出分屏对比图</button>
        <button class="proc-mini-btn" disabled={batchExporting || workspaceAssets.length < 2} onclick={runBatchExport}>
          {#if batchExporting}批量中…{:else}批量应用 ({workspaceAssets.length}){/if}
        </button>
      </div>
    {/if}
    <span>{asset?.isRaw && params.useRawLinear ? '导出将使用 RAW 16-bit 线性去马赛克' : '原图全分辨率 · Rust 多核渲染导出'}</span>
  </div>
</aside>

{#if toast}<div class="toast" role="status"><Check size={15}/>{toast}</div>{/if}
{#if error}<div class="error-toast" role="alert"><span>{error}</span><button onclick={() => (error = '')}><X size={14}/></button></div>{/if}
