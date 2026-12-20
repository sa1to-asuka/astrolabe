<script lang="ts">
  import { RotateCcw } from '@lucide/svelte';
  import { buildMonotoneCurveLut } from '$lib/processing';
  import type { ToneCurves } from '$lib/types';

  let {
    curves = $bindable(),
    onChange
  }: {
    curves: ToneCurves;
    onChange: () => void;
  } = $props();

  type Channel = 'master' | 'r' | 'g' | 'b';
  let channel = $state<Channel>('master');
  let svgEl = $state<SVGSVGElement>();
  let dragIdx = -1;

  const channelMeta: { id: Channel; label: string; color: string }[] = [
    { id: 'master', label: '亮度', color: '#e6f0f5' },
    { id: 'r', label: '红', color: '#f08e84' },
    { id: 'g', label: '绿', color: '#82d89f' },
    { id: 'b', label: '蓝', color: '#83b8f2' }
  ];

  const activeColor = $derived(channelMeta.find(c => c.id === channel)?.color ?? '#e6f0f5');
  const activePts = $derived(curves[channel]);
  const curvePath = $derived.by(() => {
    const lut = buildMonotoneCurveLut(activePts);
    const parts: string[] = [];
    for (let i = 0; i < 256; i += 4) {
      const x = (i / 255) * 240;
      const y = (1 - lut[i] / 255) * 144;
      parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const lastY = (1 - lut[255] / 255) * 144;
    parts.push(`L240,${lastY.toFixed(1)}`);
    return parts.join(' ');
  });

  function toNorm(e: PointerEvent): [number, number] {
    if (!svgEl) return [0, 0];
    const r = svgEl.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
    return [x, y];
  }

  function onSvgDown(e: PointerEvent) {
    const [x, y] = toNorm(e);
    const pts = [...curves[channel]];
    const hit = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.065);
    if (hit >= 0) {
      dragIdx = hit;
    } else {
      pts.push([x, y]);
      pts.sort((a, b) => a[0] - b[0]);
      dragIdx = pts.findIndex(([px, py]) => px === x && py === y);
      curves = { ...curves, [channel]: pts };
      onChange();
    }
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  }

  function onSvgMove(e: PointerEvent) {
    if (dragIdx < 0) return;
    const [nx, ny] = toNorm(e);
    const pts = [...curves[channel]];
    if (!pts[dragIdx]) return;
    const isFirst = dragIdx === 0;
    const isLast = dragIdx === pts.length - 1;
    const minX = isFirst ? 0 : pts[dragIdx - 1][0] + 0.02;
    const maxX = isLast ? 1 : pts[dragIdx + 1][0] - 0.02;
    pts[dragIdx] = [isFirst ? 0 : isLast ? 1 : Math.max(minX, Math.min(maxX, nx)), ny];
    curves = { ...curves, [channel]: pts };
    onChange();
  }

  function onSvgUp() {
    dragIdx = -1;
  }

  function removePoint(idx: number) {
    const pts = [...curves[channel]];
    if (idx <= 0 || idx >= pts.length - 1) return;
    pts.splice(idx, 1);
    curves = { ...curves, [channel]: pts };
    onChange();
  }

  function resetChannel() {
    curves = { ...curves, [channel]: [[0, 0], [1, 1]] };
    onChange();
  }
</script>

<div class="curve-editor">
  <div class="curve-tabs" role="tablist">
    {#each channelMeta as ch}
      <button class:active={channel === ch.id} onclick={() => (channel = ch.id)} style={channel === ch.id ? `color:${ch.color}` : ''}>
        {ch.label}
      </button>
    {/each}
    <button style="flex:0 0 28px" title="重置当前通道曲线" onclick={resetChannel}><RotateCcw size={11}/></button>
  </div>
  <div class="curve-svg-wrap">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <svg
      bind:this={svgEl}
      viewBox="0 0 240 144"
      preserveAspectRatio="none"
      onpointerdown={onSvgDown}
      onpointermove={onSvgMove}
      onpointerup={onSvgUp}
      onpointercancel={onSvgUp}
    >
      {#each [60, 120, 180] as gx}
        <line x1={gx} y1="0" x2={gx} y2="144" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
      {/each}
      {#each [36, 72, 108] as gy}
        <line x1="0" y1={gy} x2="240" y2={gy} stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
      {/each}
      <line x1="0" y1="144" x2="240" y2="0" stroke="rgba(255,255,255,0.12)" stroke-dasharray="3 3" stroke-width="1"/>
      <path d={curvePath} fill="none" stroke={activeColor} stroke-width="2" stroke-linejoin="round"/>
      {#each activePts as [px, py], i}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <circle
          cx={px * 240}
          cy={(1 - py) * 144}
          r="4.5"
          fill="#0f1419"
          stroke={activeColor}
          stroke-width="2"
          ondblclick={e => { e.stopPropagation(); removePoint(i); }}
        />
      {/each}
    </svg>
  </div>
  <small style="font-size:10px;color:#788694">点击添加控制点 · 拖动调整 · 双击中间点删除</small>
</div>
