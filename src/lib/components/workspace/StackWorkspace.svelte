<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    AlignCenter, ArrowUpRight, CheckCircle2, Download, Eye, Layers3, LoaderCircle,
    Paintbrush, Plus, Save, ScanLine, ShieldCheck, SlidersHorizontal, Sparkles, Trash2, Upload, X, XCircle
  } from '@lucide/svelte';
  import { Button } from '$lib/components/ui/button';
  import { Switch } from '$lib/components/ui/switch';
  import * as backend from '$lib/backend';
  import { defaultProcessing } from '$lib/processing';
  import { renderQuickStack } from '$lib/stack-preview';
  import StackBlinkModal from './StackBlinkModal.svelte';
  import HorizonMaskCanvas from './HorizonMaskCanvas.svelte';
  import type {
    FrameAlignmentReport,
    ImageAsset,
    MasterFrameRecord,
    StackMethod,
    StackProgressEvent,
    StackResult,
    SubframeQuality
  } from '$lib/types';

  let {
    activeAsset,
    workspaceAssets = [],
    skyFraction = 1,
    onimport,
    onclose,
    oncreated
  }: {
    activeAsset: ImageAsset | null;
    workspaceAssets?: ImageAsset[];
    skyFraction?: number;
    onimport: () => void;
    onclose: () => void;
    oncreated: (asset: ImageAsset, nextMode?: 'recognition' | 'processing') => void;
  } = $props();

  interface Frame {
    asset: ImageAsset;
    enabled: boolean;
  }

  let frames = $state<Frame[]>([]);
  let darks = $state<ImageAsset[]>([]);
  let flats = $state<ImageAsset[]>([]);
  let biases = $state<ImageAsset[]>([]);

  let importing = $state(false);
  let stacking = $state(false);
  let exporting = $state(false);
  let progress = $state(0);
  let jobId = $state('');
  let message = $state('等待添加连续拍摄的星野照片');
  let error = $state('');

  let method = $state<StackMethod>('winsorized');
  let sigmaThreshold = $state(2.5);
  let alignStars = $state(true);
  let drizzle2x = $state(false);
  let useRawLinear = $state(true);
  let fullResolution = $state(false);
  let freezeForeground = $state(false);
  let editingMask = $state(false);
  let skyMask = $state<{ width: number; height: number; data: number[] } | null>(null);
  let maskFeatherPx = $state(14);
  let trailDecay = $state(0.94);
  let rejectStreaks = $state(true);

  let scoring = $state(false);
  let qualities = $state<SubframeQuality[]>([]);
  let minScoreThreshold = $state(45);
  let blinkOpen = $state(false);

  let masterFrames = $state<MasterFrameRecord[]>([]);
  let selectedMasterDark = $state('');
  let selectedMasterFlat = $state('');
  let selectedMasterBias = $state('');
  let savingMaster = $state('');

  let stackResult = $state<StackResult | null>(null);
  let browserPreviewUrl = $state('');
  let lastAssetId = '';

  const enabledFrames = $derived(frames.filter(f => f.enabled));
  const reportById = $derived(
    new Map<string, FrameAlignmentReport>(
      (stackResult?.reports ?? []).map(report => [report.assetId, report])
    )
  );
  const qualityById = $derived(
    new Map<string, SubframeQuality>(qualities.map(q => [q.assetId, q]))
  );
  const previewSrc = $derived(
    stackResult ? backend.assetUrl(stackResult.asset.previewPath) : browserPreviewUrl
  );

  $effect(() => {
    if (!activeAsset || activeAsset.id === lastAssetId) return;
    lastAssetId = activeAsset.id;
    untrack(() => {
      if (activeAsset.kind === 'stacked') return;
      if (!frames.some(frame => frame.asset.id === activeAsset.id)) {
        frames = [...frames, { asset: activeAsset, enabled: true }];
      }
    });
  });

  async function runQualityScoring() {
    if (!frames.length || scoring || !backend.desktop) return;
    scoring = true;
    error = '';
    message = '正在并行分析各帧星点数、FWHM 清晰度与拖线圆度…';
    try {
      const list = await backend.analyzeSubframes(frames.map(f => f.asset.id), skyFraction);
      qualities = list;
      const keepCount = list.filter(q => q.recommendedKeep).length;
      message = `质量评分完成：建议保留 ${keepCount}/${list.length} 帧（可打开 Blink 看片或按分数剔除）`;
    } catch (cause) {
      error = String(cause);
    } finally {
      scoring = false;
    }
  }

  function applyScoreThreshold(minScore: number) {
    minScoreThreshold = minScore;
    if (!qualities.length) return;
    const map = new Map(qualities.map(q => [q.assetId, q]));
    frames = frames.map(f => {
      const q = map.get(f.asset.id);
      return q ? { ...f, enabled: q.score >= minScore && q.recommendedKeep ? true : q.score >= minScore } : f;
    });
  }

  function toggleFrameEnabled(id: string) {
    frames = frames.map(f => (f.asset.id === id ? { ...f, enabled: !f.enabled } : f));
  }

  async function refreshMasters() {
    if (!backend.desktop) return;
    try {
      masterFrames = await backend.listMasterFrames();
    } catch { /* ignore */ }
  }

  async function saveCurrentAsMaster(kind: 'dark' | 'flat' | 'bias') {
    const list = kind === 'dark' ? darks : kind === 'flat' ? flats : biases;
    if (!list.length || savingMaster) return;
    savingMaster = kind;
    try {
      const label = `${kind.toUpperCase()} · ${list.length}帧 · ${list[0].camera?.iso ? `ISO${list[0].camera.iso}` : ''}`;
      const rec = await backend.saveMasterFrame(kind, list.map(x => x.id), label, useRawLinear);
      await refreshMasters();
      if (kind === 'dark') selectedMasterDark = rec.id;
      else if (kind === 'flat') selectedMasterFlat = rec.id;
      else selectedMasterBias = rec.id;
      message = `已归档主校准帧：${rec.name}`;
    } catch (cause) {
      error = String(cause);
    } finally {
      savingMaster = '';
    }
  }

  async function addFrames() {
    if (stacking) return;
    if (!backend.desktop) {
      onimport();
      return;
    }
    importing = true;
    error = '';
    try {
      const imported = await backend.chooseImages();
      for (const item of imported) {
        if (!frames.some(frame => frame.asset.id === item.id)) {
          frames = [...frames, { asset: item, enabled: true }];
        }
      }
      if (imported.length) {
        message = `已加入 ${imported.length} 帧亮场（共 ${frames.length} 帧）`;
      }
    } catch (cause) {
      error = String(cause);
    } finally {
      importing = false;
    }
  }

  async function pickCalibration(kind: 'dark' | 'flat' | 'bias') {
    if (stacking || !backend.desktop) return;
    importing = true;
    error = '';
    try {
      const imported = await backend.chooseImages();
      if (!imported.length) return;
      if (kind === 'dark') darks = [...darks, ...imported.filter(x => !darks.some(d => d.id === x.id))];
      else if (kind === 'flat') flats = [...flats, ...imported.filter(x => !flats.some(d => d.id === x.id))];
      else biases = [...biases, ...imported.filter(x => !biases.some(d => d.id === x.id))];
    } catch (cause) {
      error = String(cause);
    } finally {
      importing = false;
    }
  }

  const loadableWorkspaceAssets = $derived(
    workspaceAssets.filter(item => item.kind !== 'stacked')
  );

  function loadAllFromWorkspace() {
    if (stacking) return;
    let added = 0;
    for (const item of loadableWorkspaceAssets) {
      if (!frames.some(frame => frame.asset.id === item.id)) {
        frames = [...frames, { asset: item, enabled: true }];
        added++;
      }
    }
    if (added > 0) {
      message = `已从照片库载入 ${added} 帧亮场（共 ${frames.length} 帧）`;
    }
  }

  function removeFrame(id: string) {
    if (!stacking) frames = frames.filter(frame => frame.asset.id !== id);
  }

  async function runStack() {
    const selected = enabledFrames.map(frame => frame.asset);
    if (selected.length < 2 || stacking) return;
    stacking = true;
    error = '';
    stackResult = null;
    browserPreviewUrl = '';
    progress = 2;

    if (!backend.desktop) {
      message = '浏览器快速预览堆栈中…';
      try {
        const previewMethod = method === 'mean' ? 'mean' : method === 'median' ? 'median' : 'sigmaClip';
        const output = await renderQuickStack(selected, previewMethod, (done, total, text) => {
          progress = Math.round(8 + (done / total) * 84);
          message = text;
        });
        progress = 100;
        browserPreviewUrl = output.dataUrl;
        message = `快速预堆栈完成 · ${selected.length} 帧 · ${output.width} × ${output.height}`;
      } catch (cause) {
        error = String(cause);
        message = '堆栈未完成';
      } finally {
        stacking = false;
      }
      return;
    }

    jobId = crypto.randomUUID();
    message = '正在启动 Rust 原生多核堆栈引擎…';
    try {
      const res = await backend.stackFrames({
        jobId,
        lightIds: selected.map(item => item.id),
        darkIds: darks.map(item => item.id),
        flatIds: flats.map(item => item.id),
        biasIds: biases.map(item => item.id),
        method,
        sigmaLow: sigmaThreshold,
        sigmaHigh: sigmaThreshold,
        alignStars,
        drizzle2x,
        skyFraction,
        useRawLinear,
        fullResolution,
        freezeForeground: freezeForeground && alignStars && method !== 'maximum' && method !== 'cometTrail',
        skyMaskWidth: skyMask?.width ?? 0,
        skyMaskHeight: skyMask?.height ?? 0,
        skyMask: freezeForeground && skyMask ? skyMask.data : undefined,
        maskFeatherPx,
        trailDecay,
        rejectStreaks,
        masterDarkId: selectedMasterDark || null,
        masterFlatId: selectedMasterFlat || null,
        masterBiasId: selectedMasterBias || null
      });
      stackResult = res;
      progress = 100;
      message = `堆栈完成 · ${res.framesAccepted}/${res.framesTotal} 帧合成 · 平均 RMS ${res.averageRmsPx.toFixed(2)} px · ${(res.elapsedMs / 1000).toFixed(1)} s`;
      oncreated(res.asset);
    } catch (cause) {
      error = String(cause);
      message = '堆栈未完成';
    } finally {
      stacking = false;
      jobId = '';
    }
  }

  async function cancel() {
    if (jobId && backend.desktop) {
      await backend.cancelSolve(jobId).catch(() => {});
    }
  }

  async function exportTiff() {
    if (!stackResult || exporting) return;
    exporting = true;
    error = '';
    try {
      const saved = await backend.exportProcessed(
        stackResult.asset,
        defaultProcessing,
        skyFraction,
        'tiff16'
      );
      if (saved) {
        message = `已导出 16-bit TIFF（${(saved.bytes / 1048576).toFixed(1)} MB）`;
      }
    } catch (cause) {
      error = `导出失败：${String(cause)}`;
    } finally {
      exporting = false;
    }
  }

  async function closeCurrent() {
    if (activeAsset && !stacking) await onclose();
  }

  onMount(() => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      void import('motion').then(({ animate }) =>
        animate('.stack-stage', { opacity: [0, 1], y: [5, 0] }, { duration: 0.35 })
      );
    }
    if (!backend.desktop) return;
    void refreshMasters();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const off = await listen<StackProgressEvent>('stack-progress', ({ payload }) => {
        if (payload.jobId !== jobId) return;
        progress = payload.progress;
        message = payload.message;
      });
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  });
</script>

<main class="main-workspace feature-workspace stack-workspace">
  <div class="canvas-topbar">
    <div class="breadcrumb">
      <span>图像堆栈</span>
      <span class="crumb-separator">/</span>
      <strong>{frames.length ? `${frames.length} 帧序列` : '新建堆栈任务'}</strong>
      {#if frames.length}<span class="live-badge">RUST 32-BIT LINEAR</span>{/if}
    </div>
    <div class="canvas-tools">
      {#if activeAsset}
        <button class="icon-btn" title="关闭当前照片" aria-label="关闭照片" disabled={stacking} onclick={closeCurrent}><X size={16}/></button>
      {/if}
    </div>
  </div>

  <div class="stack-stage">
    {#if frames.length || previewSrc}
      <div class="stack-preview">
        {#if editingMask && enabledFrames[0]}
          <HorizonMaskCanvas
            asset={enabledFrames[0].asset}
            skyFraction={skyFraction > 0.95 ? 0.72 : skyFraction}
            onMaskChange={m => (skyMask = m)}
            onDone={() => (editingMask = false)}
          />
        {:else if previewSrc}
          <img src={previewSrc} alt="堆栈输出预览"/>
          {#if stackResult}
            <div class="stack-handoff-bar">
              <span>{stackResult.asset.width} × {stackResult.asset.height} · {stackResult.usedRawLinear ? 'RAW 16-bit 线性合成' : '线性浮点合成'}</span>
              <div>
                <Button size="sm" variant="outline" onclick={() => oncreated(stackResult!.asset, 'processing')}><SlidersHorizontal size={13}/>去后期降噪</Button>
                <Button size="sm" variant="outline" onclick={() => oncreated(stackResult!.asset, 'recognition')}><ScanLine size={13}/>去识别星空</Button>
                <Button size="sm" variant="outline" disabled={exporting} onclick={exportTiff}><Download size={13}/>导出 16-bit TIFF</Button>
              </div>
            </div>
          {/if}
        {:else}
          <div class="stack-placeholder">
            {#if stacking}<LoaderCircle class="spin" size={30}/>{:else}<Layers3 size={30}/>{/if}
            <strong>{message}</strong>
            <span>{stacking ? `${progress}% · 可在右侧随时取消` : '支持星点三角配准、暗/平/偏置校准与 Winsorized Sigma 降噪'}</span>
          </div>
        {/if}
        {#if stacking}<div class="stack-progress"><i style={`width:${progress}%`}></i></div>{/if}
      </div>
    {:else}
      <div class="feature-empty">
        <span class="feature-empty-icon"><Layers3 size={30}/></span>
        <small>NATIVE RUST STACKER</small>
        <h1>让微弱星光，一层层累积。</h1>
        <p>多核并行星点三角配准、暗/平/偏置校准帧校正、Winsorized Sigma 降噪与 16-bit 输出。</p>
        <Button onclick={addFrames} disabled={importing}>
          {#if importing}<LoaderCircle class="spin" size={15}/>正在导入…{:else}<Upload size={15}/>选择多张亮场照片{/if}
        </Button>
      </div>
    {/if}
  </div>

  <section class="stack-filmstrip">
    <div class="filmstrip-head">
      <span>亮场序列 <b>{frames.length}</b></span>
      <div class="filmstrip-actions">
        {#if backend.desktop && frames.length >= 2}
          <button onclick={runQualityScoring} disabled={scoring || stacking}>
            {#if scoring}<LoaderCircle class="spin" size={12}/>{:else}<Sparkles size={12}/>{/if}智能评分
          </button>
        {/if}
        {#if frames.length >= 1}
          <button onclick={() => (blinkOpen = true)} disabled={stacking}><Eye size={12}/>Blink 看片</button>
        {/if}
        {#if qualities.length}
          <label class="stack-quality-bar" title="自动剔除低于该分数的帧">
            ≥{Math.round(minScoreThreshold)}分
            <input type="range" min="10" max="90" step="5" value={minScoreThreshold} oninput={e => applyScoreThreshold(Number(e.currentTarget.value))}/>
          </label>
        {/if}
        {#if loadableWorkspaceAssets.length >= 2}
          <button onclick={loadAllFromWorkspace} disabled={stacking}><Layers3 size={12}/>载入照片库全部 ({loadableWorkspaceAssets.length})</button>
        {/if}
        <button onclick={addFrames} disabled={importing || stacking}><Plus size={12}/>添加亮场</button>
        {#if frames.length && !stacking}
          <button onclick={() => { frames = []; qualities = []; stackResult = null; browserPreviewUrl = ''; skyMask = null; }}>清空</button>
        {/if}
      </div>
    </div>
    <div class="frame-list">
      {#each frames as frame, index (frame.asset.id)}
        {@const report = reportById.get(frame.asset.id)}
        {@const qual = qualityById.get(frame.asset.id)}
        <article class:disabled={!frame.enabled} class:rejected={report && !report.accepted}>
          <img src={backend.assetUrl(frame.asset.thumbPath ?? frame.asset.previewPath)} alt={frame.asset.name} loading="lazy" decoding="async"/>
          <span class="frame-index">{String(index + 1).padStart(2, '0')}</span>
          {#if qual}
            <span
              class={`frame-score-badge ${qual.score >= 70 ? '' : qual.score >= 45 ? 'warn' : 'bad'}`}
              title={`${qual.starCount}星 · FWHM ${qual.medianFwhmPx.toFixed(2)}px · 圆度 ${qual.medianEccentricity.toFixed(2)}${qual.rejectReason ? ' · ' + qual.rejectReason : ''}`}
            >
              {Math.round(qual.score)}分
            </span>
          {/if}
          {#if report}
            <span class:ok={report.accepted} class="frame-diag" title={report.reason || `匹配 ${report.matchedStars} 星 · RMS ${report.rmsPx.toFixed(2)} px`}>
              {#if report.isReference}基准
              {:else if report.accepted}<CheckCircle2 size={9}/> {report.rmsPx.toFixed(1)}px
              {:else}<XCircle size={9}/> 剔除{/if}
            </span>
          {/if}
          <button class="frame-remove" aria-label={`移除 ${frame.asset.name}`} onclick={() => removeFrame(frame.asset.id)}><Trash2 size={11}/></button>
          <div class="frame-meta">
            <strong>{frame.asset.name}</strong>
            <small>{frame.asset.isRaw ? 'RAW' : 'IMG'} · {frame.asset.bytes ? `${(frame.asset.bytes / 1048576).toFixed(1)} MB` : '示例'}</small>
          </div>
          <Switch bind:checked={frame.enabled} aria-label={`启用 ${frame.asset.name}`} size="sm"/>
        </article>
      {/each}
      {#if !frames.length}
        <button class="filmstrip-empty" onclick={addFrames}><Plus size={15}/>添加连续拍摄的亮场帧（至少 2 帧）</button>
      {/if}
    </div>
  </section>
  <div class="feature-statusbar">
    <span><i class:ready={!stacking}></i>{message}</span>
    <span>{frames.length ? `${enabledFrames.length} 帧亮场 · ${darks.length}暗 / ${flats.length}平 / ${biases.length}偏置` : 'RAW · TIFF · JPEG · PNG'}</span>
  </div>
</main>

<aside class="inspector stack-inspector">
  <div class="inspector-header"><span><Layers3 size={15}/>堆栈引擎</span><span class="tiny-label">32-BIT FLOAT</span></div>
  <div class="inspector-scroll stack-controls">
    <section>
      <div class="section-title"><span>堆栈算法</span><span class="settings-state">{method.toUpperCase()}</span></div>
      <div class="method-list">
        <button class:active={method === 'winsorized'} onclick={() => method = 'winsorized'}>
          <span><Sparkles size={13}/>Winsorized Sigma</span>
          <small>推荐 · 稳健剔除卫星轨迹、飞机与热噪点</small>
        </button>
        <button class:active={method === 'sigmaClip'} onclick={() => method = 'sigmaClip'}>
          <span>Sigma 裁剪</span>
          <small>迭代均值离群剔除，适合大样本序列</small>
        </button>
        <button class:active={method === 'median'} onclick={() => method = 'median'}>
          <span>中位数合成</span>
          <small>抗异常值，适合 3–7 张少量帧</small>
        </button>
        <button class:active={method === 'mean'} onclick={() => method = 'mean'}>
          <span>线性平均</span>
          <small>最高信噪比增益，适合无干扰稳定帧</small>
        </button>
        <button class:active={method === 'maximum'} onclick={() => method = 'maximum'}>
          <span>最大值（星轨）</span>
          <small>叠加明亮像素轨迹，配合关闭配准使用</small>
        </button>
        <button class:active={method === 'cometTrail'} onclick={() => { method = 'cometTrail'; alignStars = false; }}>
          <span>彗星渐隐星轨</span>
          <small>平滑拖尾渐隐，自带飞机/卫星闪光剔除</small>
        </button>
      </div>
      {#if method === 'cometTrail' || method === 'maximum'}
        <div class="toggle-row" style="margin-top:8px">
          <span>剔除单帧飞机/卫星闪光</span>
          <Switch bind:checked={rejectStreaks} size="sm" disabled={stacking}/>
        </div>
        {#if method === 'cometTrail'}
          <label class="processing-slider stack-sigma-slider">
            <span>拖尾渐隐系数<b>{trailDecay.toFixed(2)}</b></span>
            <input type="range" min="0.80" max="0.99" step="0.01" bind:value={trailDecay} disabled={stacking}/>
          </label>
        {/if}
      {/if}
      {#if method === 'winsorized' || method === 'sigmaClip'}
        <label class="processing-slider stack-sigma-slider">
          <span>裁剪阈值 (σ)<b>{sigmaThreshold.toFixed(1)} σ</b></span>
          <input type="range" min="1.4" max="4.2" step="0.1" bind:value={sigmaThreshold} disabled={stacking}/>
        </label>
      {/if}
    </section>

    <section>
      <div class="section-title"><span>配准与解码</span><AlignCenter size={14}/></div>
      <div class="toggle-row"><span>星点三角配准 (RANSAC)</span><Switch bind:checked={alignStars} size="sm" disabled={stacking}/></div>
      <div class="toggle-row"><span>2× Drizzle 超采样</span><Switch bind:checked={drizzle2x} size="sm" disabled={stacking}/></div>
      <div class="toggle-row"><span>RAW 16-bit 线性去马赛克</span><Switch bind:checked={useRawLinear} size="sm" disabled={stacking}/></div>
      <div class="toggle-row"><span>原生全分辨率输出</span><Switch bind:checked={fullResolution} size="sm" disabled={stacking}/></div>
      {#if alignStars && method !== 'maximum' && method !== 'cometTrail'}
        <div class="toggle-row"><span>地景冻结融合 (双堆栈)</span><Switch bind:checked={freezeForeground} size="sm" disabled={stacking}/></div>
        {#if freezeForeground}
          <div style="display:flex;align-items:center;gap:6px;margin-top:6px">
            <Button size="sm" variant="outline" disabled={!enabledFrames.length || stacking} onclick={() => (editingMask = !editingMask)}>
              <Paintbrush size={12}/>{editingMask ? '关闭蒙版编辑' : skyMask ? '修改天空蒙版' : '涂抹天空蒙版'}
            </Button>
            <small style="color:#8594a2;font-size:10px">{skyMask ? '已自定义' : '按地平线默认'}</small>
          </div>
          <label class="processing-slider stack-sigma-slider">
            <span>地平线羽化半径<b>{maskFeatherPx}px</b></span>
            <input type="range" min="0" max="48" step="2" bind:value={maskFeatherPx} disabled={stacking}/>
          </label>
        {/if}
      {/if}
    </section>

    <section>
      <div class="section-title"><span>校准帧（可选）</span><span class="tiny-label">点击添加</span></div>
      <div class="calibration-grid">
        <div class="calibration-card clickable" role="button" tabindex="0" onclick={() => pickCalibration('dark')} onkeydown={e => e.key === 'Enter' && pickCalibration('dark')}>
          <span>DARK</span>
          <strong>{darks.length}</strong>
          <small>{darks.length ? '点击续加' : '暗场'}</small>
          {#if darks.length}<button class="cal-clear" title="清空暗场" onclick={e => { e.stopPropagation(); darks = []; }}><X size={10}/></button>{/if}
        </div>
        <div class="calibration-card clickable" role="button" tabindex="0" onclick={() => pickCalibration('flat')} onkeydown={e => e.key === 'Enter' && pickCalibration('flat')}>
          <span>FLAT</span>
          <strong>{flats.length}</strong>
          <small>{flats.length ? '点击续加' : '平场'}</small>
          {#if flats.length}<button class="cal-clear" title="清空平场" onclick={e => { e.stopPropagation(); flats = []; }}><X size={10}/></button>{/if}
        </div>
        <div class="calibration-card clickable" role="button" tabindex="0" onclick={() => pickCalibration('bias')} onkeydown={e => e.key === 'Enter' && pickCalibration('bias')}>
          <span>BIAS</span>
          <strong>{biases.length}</strong>
          <small>{biases.length ? '点击续加' : '偏置'}</small>
          {#if biases.length}<button class="cal-clear" title="清空偏置" onclick={e => { e.stopPropagation(); biases = []; }}><X size={10}/></button>{/if}
        </div>
      </div>
      {#if backend.desktop && (darks.length || flats.length || biases.length)}
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:8px">
          {#if darks.length}<button class="proc-mini-btn" disabled={!!savingMaster} onclick={() => saveCurrentAsMaster('dark')}><Save size={11}/>归档暗场</button>{/if}
          {#if flats.length}<button class="proc-mini-btn" disabled={!!savingMaster} onclick={() => saveCurrentAsMaster('flat')}><Save size={11}/>归档平场</button>{/if}
          {#if biases.length}<button class="proc-mini-btn" disabled={!!savingMaster} onclick={() => saveCurrentAsMaster('bias')}><Save size={11}/>归档偏置</button>{/if}
        </div>
      {/if}
      {#if masterFrames.length}
        <div class="master-lib-list">
          {#each masterFrames as mf (mf.id)}
            {@const isSel = (mf.kind === 'dark' && selectedMasterDark === mf.id) || (mf.kind === 'flat' && selectedMasterFlat === mf.id) || (mf.kind === 'bias' && selectedMasterBias === mf.id)}
            <div class:selected={isSel} class="master-chip">
              <button style="flex:1;text-align:left" onclick={() => {
                if (mf.kind === 'dark') selectedMasterDark = selectedMasterDark === mf.id ? '' : mf.id;
                else if (mf.kind === 'flat') selectedMasterFlat = selectedMasterFlat === mf.id ? '' : mf.id;
                else selectedMasterBias = selectedMasterBias === mf.id ? '' : mf.id;
              }}>{mf.kind.toUpperCase()} · {mf.name}</button>
              <button title="删除主校准帧" onclick={async () => {
                masterFrames = await backend.deleteMasterFrame(mf.id);
                if (selectedMasterDark === mf.id) selectedMasterDark = '';
                if (selectedMasterFlat === mf.id) selectedMasterFlat = '';
                if (selectedMasterBias === mf.id) selectedMasterBias = '';
              }}><Trash2 size={11}/></button>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <section class="engine-card ready-card">
      <div class="ai-head"><span><ShieldCheck size={15}/>Astrolabe 原生引擎</span><span class="ai-state">RAYON + F32</span></div>
      <p>内置 Rust 多核浮点堆栈器：自动对齐星点旋转偏移、匹配天光背景并输出 16-bit 线性 TIFF，可直接送入后期降噪或星空识别。</p>
    </section>
  </div>

  <div class="stack-actions">
    {#if stacking}
      <Button class="quick-stack" onclick={cancel}>取消堆栈任务</Button>
    {:else}
      <Button class="quick-stack" disabled={enabledFrames.length < 2} onclick={runStack}>
        <Layers3 size={15}/>开始原生堆栈
        <span>{enabledFrames.length} FRAMES</span>
      </Button>
    {/if}
    <small>{fullResolution ? '全分辨率可能需要较长时间与内存' : '当前为 ≤2400px 快速堆栈，可随时开启全分辨率'}<ArrowUpRight size={10}/></small>
  </div>
</aside>

{#if blinkOpen && frames.length}
  <StackBlinkModal
    {frames}
    qualities={qualityById}
    onToggleEnabled={toggleFrameEnabled}
    onClose={() => (blinkOpen = false)}
  />
{/if}

{#if error}<div class="error-toast" role="alert"><span>{error}</span><button onclick={() => error = ''}><X size={14}/></button></div>{/if}
