<script lang="ts">
  import { onMount } from 'svelte';
  import * as backend from '$lib/backend';
  import type { ImageAsset } from '$lib/types';

  let {
    asset,
    skyFraction = 0.72,
    onMaskChange,
    onDone
  }: {
    asset: ImageAsset;
    skyFraction?: number;
    onMaskChange: (mask: { width: number; height: number; data: number[] }) => void;
    onDone: () => void;
  } = $props();

  const MW = 256;
  const MH = $derived(Math.max(96, Math.round((asset.height / Math.max(1, asset.width)) * MW)));

  let canvas = $state<HTMLCanvasElement>();
  let mode = $state<'sky' | 'ground'>('sky');
  let brush = $state(18);
  let drawing = false;
  let maskBytes: Uint8Array = new Uint8Array(MW * 170);

  function renderMaskOverlay() {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(MW, MH);
    for (let i = 0; i < MW * MH; i++) {
      const v = maskBytes[i] ?? 0;
      const o = i * 4;
      if (v > 127) {
        img.data[o] = 92;
        img.data[o + 1] = 224;
        img.data[o + 2] = 152;
        img.data[o + 3] = 88;
      } else {
        img.data[o] = 0;
        img.data[o + 1] = 0;
        img.data[o + 2] = 0;
        img.data[o + 3] = 0;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function emit() {
    onMaskChange({ width: MW, height: MH, data: Array.from(maskBytes) });
  }

  function fillHorizon(frac: number) {
    maskBytes = new Uint8Array(MW * MH);
    const cut = Math.round(MH * frac);
    for (let y = 0; y < cut; y++) {
      maskBytes.fill(255, y * MW, (y + 1) * MW);
    }
    renderMaskOverlay();
    emit();
  }

  function paintAt(e: PointerEvent) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * MW;
    const cy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * MH;
    const r = Math.max(2, brush);
    const r2 = r * r;
    const val = mode === 'sky' ? 255 : 0;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(MW - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(MH - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) {
          maskBytes[y * MW + x] = val;
        }
      }
    }
    renderMaskOverlay();
  }

  function onDown(e: PointerEvent) {
    drawing = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    paintAt(e);
  }
  function onMove(e: PointerEvent) {
    if (drawing) paintAt(e);
  }
  function onUp() {
    if (!drawing) return;
    drawing = false;
    emit();
  }

  function invert() {
    for (let i = 0; i < maskBytes.length; i++) maskBytes[i] = 255 - maskBytes[i];
    renderMaskOverlay();
    emit();
  }

  onMount(() => {
    fillHorizon(skyFraction);
  });
</script>

<div class="horizon-mask-toolbar">
  <span style="color:#9fe8ba;font-weight:600">天空蒙版</span>
  <button class:active={mode === 'sky'} onclick={() => (mode = 'sky')}>画天空</button>
  <button class:active={mode === 'ground'} onclick={() => (mode = 'ground')}>擦地景</button>
  <label style="display:inline-flex;align-items:center;gap:4px">
    笔刷
    <input type="range" min="4" max="42" bind:value={brush}/>
  </label>
  <button onclick={() => fillHorizon(skyFraction)}>按地平线初始化</button>
  <button onclick={invert}>反选</button>
  <button class="active" onclick={onDone}>完成</button>
</div>
<div class="horizon-mask-wrap">
  <img src={backend.assetUrl(asset.previewPath)} alt="基准帧蒙版编辑" draggable="false"/>
  <canvas
    bind:this={canvas}
    width={MW}
    height={MH}
    onpointerdown={onDown}
    onpointermove={onMove}
    onpointerup={onUp}
    onpointercancel={onUp}
  ></canvas>
</div>
