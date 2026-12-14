<script lang="ts">
  import { Plus, X, FileImage, Compass, ArrowUpRight, Check, LoaderCircle, Camera, Sparkles } from '@lucide/svelte';
  import { Button } from '$lib/components/ui/button';
  import { assetUrl } from '$lib/backend';
  import type { ImageAsset } from '$lib/types';
  import manifest from '../../../../package.json';

  let {
    assets, activeId, solvedIds = [], loading, busy, exporting, exampleMode,
    onimport, onselect, onclose, onexample
  }: {
    assets: ImageAsset[];
    activeId: string;
    solvedIds?: string[];
    loading: boolean;
    busy: boolean;
    exporting: boolean;
    exampleMode: boolean;
    onimport: () => void;
    onselect: (id: string) => void;
    onclose: (id: string) => void;
    onexample: () => void;
  } = $props();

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
  <Button variant="outline" class="import-button" onclick={onimport} disabled={busy || loading || exporting}>
    {#if loading}<LoaderCircle class="spin" size={16}/>{:else}<Plus size={16}/>{/if}
    {loading ? '正在读取照片…' : '导入照片'}<kbd>Ctrl O</kbd>
  </Button>
  <div class="section-caption">工作区照片<span>{String(assets.length).padStart(2, '0')}</span></div>

  {#if assets.length}
    <div class="asset-list">
      {#each assets as item, index (item.id)}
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
            {item.width} × {item.height}
            <span>{badgeLabel(item)}</span>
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
      <span>导入 JPG、PNG、TIFF<br/>或 NEF 等相机 RAW</span>
    </div>
  {/if}

  <div class="library-bottom">
    <div class="tip-icon"><Compass size={18} strokeWidth={1.3}/></div>
    <p>照片始终留在本机。<br/>为你拍下的星空找到名字。</p>
    <button onclick={onexample} disabled={busy || loading || exporting}>探索示例照片<ArrowUpRight size={14}/></button>
    <div class="library-foot">ASTROLABE<span>v{appVersion}</span></div>
  </div>
</aside>
