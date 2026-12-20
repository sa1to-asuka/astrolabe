<script lang="ts">
  import { Plus, X, FileImage, Compass, ArrowUpRight, Check, LoaderCircle, Camera, Sparkles, FolderOpen } from '@lucide/svelte';
  import { Button } from '$lib/components/ui/button';
  import { assetUrl } from '$lib/backend';
  import type { ImageAsset } from '$lib/types';
  import manifest from '../../../../package.json';

  let {
    assets, activeId, solvedIds = [], loading, busy, exporting, exampleMode,
    onimport, onimportFolder, onselect, onclose, onclearAll, onexample
  }: {
    assets: ImageAsset[];
    activeId: string;
    solvedIds?: string[];
    loading: boolean;
    busy: boolean;
    exporting: boolean;
    exampleMode: boolean;
    onimport: () => void;
    onimportFolder?: (preferRaw: boolean) => void;
    onselect: (id: string) => void;
    onclose: (id: string) => void;
    onclearAll?: () => void;
    onexample: () => void;
  } = $props();

  let preferRawDedup = $state(true);
  let activeGroup = $state('__all__');

  function groupKeyFor(item: ImageAsset): string {
    const c = item.camera;
    if (!c) return '无 EXIF';
    if (c.focalLengthMm) return `${Math.round(c.focalLengthMm)}mm`;
    if (c.lens) return c.lens;
    if (c.model) return c.model;
    return '无 EXIF';
  }

  const groupBuckets = $derived.by(() => {
    const map = new Map<string, number>();
    for (const item of assets) {
      const k = groupKeyFor(item);
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  });

  $effect(() => {
    if (activeGroup !== '__all__' && !groupBuckets.some(([k]) => k === activeGroup)) {
      activeGroup = '__all__';
    }
  });

  const visibleAssets = $derived(
    activeGroup === '__all__'
      ? assets
      : assets.filter(item => groupKeyFor(item) === activeGroup)
  );

  const appVersion = manifest.version;
  const activeAsset = $derived(assets.find(a => a.id === activeId) ?? null);

  function exposure(seconds?: number) {
    if (!seconds) return '';
    if (seconds >= 1) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
    return `1/${Math.round(1 / seconds)}s`;
  }

  function formatFocal(focal?: number, equivalent?: number) {
    if (!focal && !equivalent) return '';
    const physical = focal
      ? `${Math.abs(focal - Math.round(focal)) < .05 ? Math.round(focal) : focal.toFixed(1)}mm`
      : '';
    const eq = equivalent && (!focal || Math.abs(equivalent - focal) >= 1.5)
      ? `等效 ${Math.round(equivalent)}mm`
      : '';
    return physical && eq ? `${physical} (${eq})` : (physical || eq);
  }

  const cameraLine = $derived(activeAsset?.camera ? [
    formatFocal(activeAsset.camera.focalLengthMm, activeAsset.camera.focalLength35mm),
    activeAsset.camera.aperture ? `f/${activeAsset.camera.aperture.toFixed(1)}` : '',
    exposure(activeAsset.camera.exposureSeconds),
    activeAsset.camera.iso ? `ISO ${activeAsset.camera.iso}` : ''
  ].filter(Boolean).join(' · ') : '');

  const cameraName = $derived(activeAsset?.camera ? [activeAsset.camera.make, activeAsset.camera.model].filter(Boolean).join(' ') : '');

  function badgeLabel(item: ImageAsset) {
    if (item.kind === 'stacked') return '堆栈';
    if (item.kind === 'processed') return '后期';
    if (item.id === 'example' || (exampleMode && item.id === activeId)) return '示例';
    if (item.isRaw) return 'RAW';
    return '原图';
  }
</script>

<aside class="library">
  <div class="panel-heading"><span>照片库</span><span class="tiny-label">WORKSPACE</span></div>
  <div class="lib-import-row">
    <Button variant="outline" class="import-button" title="导入单张或多张照片 (Ctrl+O)" onclick={onimport} disabled={busy || loading || exporting}>
      {#if loading}<LoaderCircle class="spin" size={15}/>{:else}<Plus size={15}/>{/if}
      <span>{loading ? '读取中…' : '导入照片'}</span>
    </Button>
    {#if onimportFolder}
      <button class="lib-folder-btn" title="递归导入整个文件夹并记住它，下次启动自动检查新增照片（支持 RAW/JPG/FITS）" disabled={busy || loading || exporting} onclick={() => onimportFolder?.(preferRawDedup)}>
        <FolderOpen size={14}/>
        <span>文件夹</span>
      </button>
    {/if}
  </div>
  {#if onimportFolder}
    <div class="lib-dedup-row">
      <label title="同目录同名同时有 RAW 和 JPG 时自动跳过 JPG">
        <input type="checkbox" bind:checked={preferRawDedup}/>
        <span>RAW+JPG 去重</span>
      </label>
      <kbd>Ctrl+O</kbd>
    </div>
  {/if}
  <div class="section-caption">
    <span class="section-caption-label">工作区照片</span>
    <span class="section-caption-actions">
      {#if assets.length > 1 && onclearAll && !busy}
        <button class="lib-clear-btn" onclick={onclearAll}>清空</button>
      {/if}
      <b>{String(assets.length).padStart(2, '0')}</b>
    </span>
  </div>

  {#if assets.length > 0}
    {#if groupBuckets.length > 1}
      <div class="lib-filter-row">
        <select class="lib-group-select" bind:value={activeGroup} aria-label="按焦段分组筛选">
          <option value="__all__">全部照片 ({assets.length})</option>
          {#each groupBuckets as [label, count]}
            <option value={label}>{label} ({count} 张)</option>
          {/each}
        </select>
      </div>
    {/if}
    <div class="asset-list">
      {#each visibleAssets as item, index (item.id)}
        {@const isActive = item.id === activeId}
        {@const isSolved = solvedIds.includes(item.id)}
        <div
          class:active={isActive}
          class="asset-card"
          role="button"
          tabindex="0"
          onclick={() => !busy && onselect(item.id)}
          onkeydown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!busy) onselect(item.id); } }}
        >
          <div class="asset-thumbnail">
            <img
              class="asset-thumb-img"
              src={assetUrl(item.thumbPath ?? item.previewPath)}
              alt=""
              loading="lazy"
              decoding="async"
              draggable="false"
            />
            <span class="asset-number">{String(index + 1).padStart(2, '0')}</span>
            {#if isSolved}<span class="asset-solved-dot" title="已完成星野识别"><Sparkles size={10}/></span>{/if}
            <button
              class="close-photo"
              aria-label={`关闭 ${item.name}`}
              title="关闭照片 (Ctrl+W)"
              onclick={e => { e.stopPropagation(); onclose(item.id); }}
              disabled={loading || exporting || (busy && isActive)}
            ><X size={15}/></button>
          </div>
          <div class="asset-name" title={item.name}>{item.name}</div>
          <div class="asset-meta">
            <span>{item.width} × {item.height}</span>
            <span class="asset-badge">{badgeLabel(item)}</span>
          </div>
          {#if isActive && item.importMs !== undefined}
            <div class="import-timing">
              <Check size={11}/>{item.cacheHit ? '缓存命中' : '已就绪'} · {(item.importMs / 1000).toFixed(2)} s
            </div>
          {/if}
          {#if isActive && (cameraLine || cameraName)}
            <div class="camera-meta" title={activeAsset?.camera?.lens || cameraName}>
              <Camera size={11}/><span>{cameraName}{cameraName && cameraLine ? ' · ' : ''}{cameraLine}</span>
            </div>
          {/if}
        </div>
      {/each}
    </div>
    {#if activeAsset?.isRaw}
      <p class="raw-note">预览与识别使用相机内嵌图像；堆栈与后期可开启 RAW 16-bit 线性解码。</p>
    {/if}
  {:else}
    <div class="library-empty">
      <FileImage size={25} strokeWidth={1}/>
      <span>导入 JPG、PNG、TIFF<br/>或 NEF 等相机 RAW / FITS</span>
    </div>
  {/if}

  <div class:compact={assets.length > 0} class="library-bottom">
    {#if assets.length === 0}
      <div class="tip-icon"><Compass size={18} strokeWidth={1.3}/></div>
      <p>照片始终留在本机。<br/>为你拍下的星空找到名字。</p>
    {/if}
    <button onclick={onexample} disabled={busy || loading || exporting}>探索示例照片<ArrowUpRight size={13}/></button>
    <div class="library-foot">ASTROLABE<span>v{appVersion}</span></div>
  </div>
</aside>
