<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { CheckCircle2, ChevronLeft, ChevronRight, Pause, Play, X, XCircle, ZoomIn, ZoomOut } from '@lucide/svelte';
  import * as backend from '$lib/backend';
  import type { ImageAsset, SubframeQuality } from '$lib/types';

  interface BlinkFrame {
    asset: ImageAsset;
    enabled: boolean;
  }

  let {
    frames,
    qualities,
    onToggleEnabled,
    onClose
  }: {
    frames: BlinkFrame[];
    qualities: Map<string, SubframeQuality>;
    onToggleEnabled: (id: string) => void;
    onClose: () => void;
  } = $props();

  let index = $state(0);
  let playing = $state(false);
  let intervalMs = $state(420);
  let zoom = $state(1);
  let pan = $state({ x: 0, y: 0 });
  let dragging = false;
  let dragStart = { x: 0, y: 0, px: 0, py: 0 };
  let timer: number | undefined;

  const current = $derived(frames[index] ?? null);
  const currentQuality = $derived(current ? qualities.get(current.asset.id) ?? null : null);

  function prev() {
    if (!frames.length) return;
    index = (index - 1 + frames.length) % frames.length;
  }
  function next() {
    if (!frames.length) return;
    index = (index + 1) % frames.length;
  }
  function togglePlay() {
    playing = !playing;
    restartTimer();
  }
  function restartTimer() {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    if (playing && frames.length > 1) {
      timer = window.setInterval(next, intervalMs);
    }
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
    else if (e.key === ' ' && current) { e.preventDefault(); onToggleEnabled(current.asset.id); }
    else if (e.key.toLowerCase() === 'p') { e.preventDefault(); togglePlay(); }
  }
  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    dragging = true;
    dragStart = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent) {
    if (!dragging) return;
    pan = { x: dragStart.px + e.clientX - dragStart.x, y: dragStart.py + e.clientY - dragStart.y };
  }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    zoom = Math.max(1, Math.min(6, zoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
  }

  onMount(() => {
    window.addEventListener('keydown', onKey);
  });
  onDestroy(() => {
    window.removeEventListener('keydown', onKey);
    if (timer) clearInterval(timer);
  });
</script>

<div class="blink-backdrop" role="dialog" aria-modal="true" aria-label="Blink 闪烁看片器">
  <div class="blink-header">
    <div>
      <strong>Blink 闪烁选片</strong>
      {#if current}
        <span style="margin-left:10px;color:#93a2b0">{index + 1} / {frames.length} · {current.asset.name}</span>
      {/if}
    </div>
    <div class="blink-metrics">
      {#if currentQuality}
        <span>得分 <b>{currentQuality.score.toFixed(0)}</b></span>
        <span>星数 <b>{currentQuality.starCount}</b></span>
        <span>FWHM <b>{currentQuality.medianFwhmPx.toFixed(2)}px</b></span>
        <span>圆度 <b>{currentQuality.medianEccentricity.toFixed(2)}</b></span>
        {#if currentQuality.rejectReason}<span style="color:#f3a199">{currentQuality.rejectReason}</span>{/if}
      {/if}
      <button class="blink-btn" onclick={onClose} aria-label="关闭"><X size={14}/>关闭</button>
    </div>
  </div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="blink-stage"
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={() => (dragging = false)}
    onpointercancel={() => (dragging = false)}
    onwheel={onWheel}
  >
    {#if current}
      <img
        src={backend.assetUrl(current.asset.previewPath)}
        alt={current.asset.name}
        style={`transform:translate(${pan.x}px,${pan.y}px) scale(${zoom})`}
        draggable="false"
      />
      <div class:excluded={!current.enabled} class="blink-badge">
        {current.enabled ? '✓ 已保留参与堆栈' : '✕ 已剔除'}
      </div>
    {/if}
  </div>

  <div class="blink-footer">
    <span>快捷键：←/→ 切帧 · 空格 保留/剔除 · P 自动播放 · 滚轮缩放锁定位置</span>
    <div class="blink-controls">
      <button class="blink-btn" onclick={prev}><ChevronLeft size={14}/>上一帧</button>
      <button class:active={playing} class="blink-btn" onclick={togglePlay}>
        {#if playing}<Pause size={13}/>暂停{:else}<Play size={13}/>循环播放{/if}
      </button>
      <button class="blink-btn" onclick={next}>下一帧<ChevronRight size={14}/></button>
      <label style="display:inline-flex;align-items:center;gap:5px;font-size:11px">
        速度
        <input type="range" min="150" max="1000" step="50" bind:value={intervalMs} oninput={restartTimer} style="width:72px;accent-color:#9bcad9"/>
        {intervalMs}ms
      </label>
      <button class="blink-btn" onclick={() => { zoom = 1; pan = { x: 0, y: 0 }; }}><ZoomOut size={13}/>适应</button>
      <button class="blink-btn" onclick={() => { zoom = 2; }}><ZoomIn size={13}/>200%</button>
      {#if current}
        <button class:active={current.enabled} class="blink-btn" onclick={() => onToggleEnabled(current.asset.id)}>
          {#if current.enabled}<CheckCircle2 size={13}/>保留中{:else}<XCircle size={13}/>已剔除{/if}
        </button>
      {/if}
    </div>
  </div>
</div>
