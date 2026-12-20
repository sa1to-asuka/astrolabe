<script lang="ts">
  import { BadgeCheck, Check, Crosshair, Focus, LoaderCircle, Minus, ScanSearch, Sparkles, Square, Waypoints, X } from '@lucide/svelte';
  import type { DetectedStar, JobEvent, SolveAnchor } from '$lib/types';

  let {
    event, elapsed, stars, anchors, imageWidth = 0, imageHeight = 0,
    skyFraction = 1, oncancel, onhide = () => {}
  }: {
    event: JobEvent | null;
    elapsed: number;
    stars: DetectedStar[];
    anchors: SolveAnchor[];
    imageWidth?: number;
    imageHeight?: number;
    skyFraction?: number;
    oncancel: () => void;
    onhide?: () => void;
  } = $props();

  const steps = [
    { stage: 'preparing', label: '读取图像', icon: ScanSearch },
    { stage: 'extracting', label: '提取星点', icon: Sparkles },
    { stage: 'matching', label: '星图初解', icon: Crosshair },
    { stage: 'verifying', label: '星表复核', icon: Waypoints },
    { stage: 'refining', label: '镜头精修', icon: Focus },
    { stage: 'calibrating', label: '四星验证', icon: BadgeCheck },
    { stage: 'positioning', label: '残差校准', icon: Crosshair },
    { stage: 'projecting', label: '绘制星名', icon: Sparkles }
  ] as const;
  const order: Record<string, number> = Object.fromEntries(steps.map((step, index) => [step.stage, index]));
  const target = $derived(order[event?.stage ?? ''] ?? -1);
  const inliers = $derived(anchors.filter(anchor => anchor.inlier).length);
  const progress = $derived(event?.progress ?? 0);
  const stageLabel = $derived(steps[Math.max(0, target)]?.label ?? '本地解算');
  const guideAnchors = $derived(
    anchors
      .filter(anchor => anchor.guideIndex)
      .sort((a, b) => (a.guideIndex ?? 0) - (b.guideIndex ?? 0))
  );
  const guideCount = $derived(guideAnchors.length);
  const explanations: Record<string, string> = {
    preparing: '解码照片、归一化方向，并准备灰度星点图。',
    extracting: '标出照片里的全部可确认星心，过滤热噪点、拉伸星和地景高光。',
    matching: '先从全体星点中找出四颗跨度最大、约明亮的基准星，再比较它们的相对位置。',
    verifying: '把四星构型与离线星表逐项核对，排除重复星、噪点与偶然相似。',
    refining: '用数百组已知星点估计镜头的全幅残差，不移动照片本体。',
    calibrating: '四颗彼此远离的基准星组成校验四边形，用它确认真实星点并建立全幅关系网。',
    positioning: '把有保护的局部残差传给每一条星座折线和每一个星名。',
    projecting: '同步绘制星线、星座名、中文星名和 α / β / φ 编号。',
    complete: '星点、星座、星名和导出图层已完成同步校准。'
  };
  const explanation = $derived(explanations[event?.stage ?? 'preparing'] ?? explanations.preparing);
  const guideRms = $derived.by(() => {
    if (!guideAnchors.length) return 0;
    return Math.sqrt(guideAnchors.reduce((sum, anchor) =>
      sum + (anchor.targetX - anchor.x) ** 2 + (anchor.targetY - anchor.y) ** 2, 0
    ) / guideAnchors.length);
  });
  const guideGeometry = $derived.by(() => {
    const points = guideAnchors.map(anchor => ({ x: anchor.targetX, y: anchor.targetY }));
    if (points.length < 4 || imageWidth <= 0 || imageHeight <= 0) {
      return null;
    }
    const edges = points.map((point, index) => {
      const next = points[(index + 1) % points.length];
      return Math.hypot(next.x - point.x, next.y - point.y);
    });
    const shortest = Math.min(...edges);
    const longest = Math.max(...edges);
    const area = Math.abs(points.reduce((sum, point, index) => {
      const next = points[(index + 1) % points.length];
      return sum + point.x * next.y - next.x * point.y;
    }, 0)) / 2;
    const frameArea = Math.max(1, imageWidth * imageHeight * skyFraction);
    return {
      edgeBalance: longest > 0 ? shortest / longest : 0,
      coverage: area / frameArea,
      shortest,
      longest
    };
  });
  const guidePoints = $derived.by(() => {
    if (guideAnchors.length !== 4 || imageWidth <= 0 || imageHeight <= 0) return [];
    return guideAnchors.map((anchor, index) => ({
      x: 8 + anchor.targetX / imageWidth * 84,
      y: 8 + anchor.targetY / Math.max(1, imageHeight * skyFraction) * 74,
      index: index + 1,
      label: anchor.label || `候选星 ${index + 1}`
    }));
  });
</script>

<div class="solve-process" role="status" aria-live="polite" data-stage={event?.stage}>
  <div class="process-head">
    <span class="process-kicker"><span></span>PLATE SOLVING</span>
    <div class="process-head-actions">
      <button class="process-mini" aria-label="隐藏面板（后台继续识别）" title="隐藏面板，后台继续识别" onclick={onhide}><Minus size={14}/></button>
      <button class="process-stop-btn" aria-label="停止识别" title="立即停止本地识别" onclick={oncancel}><Square size={11}/>停止识别</button>
      <button class="process-close" aria-label="停止并关闭识别" title="停止并关闭 PLATE SOLVING 面板" onclick={oncancel}><X size={15}/></button>
    </div>
  </div>
  <div class="process-title-row">
    <div>
      <strong>{event?.message || '正在准备本地解算引擎…'}</strong>
      <span>{stageLabel} · {progress.toString().padStart(2, '0')}% · {elapsed.toFixed(1)} 秒</span>
    </div>
    {#if guidePoints.length === 4}
      <div class="quad-mini-map" aria-label="四颗基准星的相对位置">
        <svg viewBox="0 0 100 90" aria-hidden="true">
          <path class="quad-grid" d="M10 10H90M10 82H90M10 10V82M90 10V82"/>
          <path
            class="quad-diagonal"
            d={`M${guidePoints[0].x},${guidePoints[0].y}L${guidePoints[2].x},${guidePoints[2].y}M${guidePoints[1].x},${guidePoints[1].y}L${guidePoints[3].x},${guidePoints[3].y}`}
          />
          <polygon
            points={guidePoints.map(point => `${point.x},${point.y}`).join(' ')}
          />
          {#each guidePoints as point}
            <circle cx={point.x} cy={point.y} r="2.5"/>
            <text x={point.x} y={point.y + 1.1} text-anchor="middle">{point.index}</text>
          {/each}
        </svg>
        <small>四星相对关系</small>
      </div>
    {:else}
      <span class="process-orbit" aria-hidden="true">
        <i></i><i></i><LoaderCircle class="spin" size={17}/>
      </span>
    {/if}
  </div>
  <div class="progress-track" aria-hidden="true"><i style={`width:${Math.max(progress, 4)}%`}></i></div>
  <p class="process-explanation"><span>{String(Math.max(1, target + 1)).padStart(2, '0')}</span>{explanation}</p>
  <div class="process-steps">
    {#each steps as step, index}
      <div class:active={index === target} class:complete={index < target || event?.stage === 'complete'}>
        <span class="step-icon">
          {#if index < target || event?.stage === 'complete'}<Check size={13}/>{:else}<step.icon size={13}/>{/if}
        </span>
        <small>{step.label}</small>
      </div>
    {/each}
  </div>
  <div class="process-metrics">
    <span><b>{stars.length.toLocaleString()}</b> 预览星点</span>
    <span><b>{guideCount || inliers || '—'}</b> {guideCount ? '四点基准' : '可靠锚点'}</span>
    <span><b>{anchors.length ? `${inliers}/${anchors.length}` : '—'}</b> 星点相对关系</span>
    {#if guideCount}
      <span class="guide-relations"><b>{anchors.filter(anchor => !anchor.guideIndex).length}</b> 星点关系网</span>
      <span class="guide-rms"><b>{guideRms.toFixed(2)}</b> px 基准偏差</span>
    {/if}
    {#if guideGeometry}
      <span
        class="guide-geometry"
        title={`四星构型覆盖画面的 ${(guideGeometry.coverage * 100).toFixed(1)}%，最短边 ${guideGeometry.shortest.toFixed(0)} px，最长边 ${guideGeometry.longest.toFixed(0)} px`}
      ><b>{(guideGeometry.coverage * 100).toFixed(1)}%</b> 四星覆盖</span>
      <span class="guide-balance" title="四边形最短边与最长边的比例，越接近 1 越均衡">
        <b>{guideGeometry.edgeBalance.toFixed(2)}</b> 边长均衡
      </span>
    {/if}
  </div>
  {#if guideCount}
    <div class="guide-names" aria-label="四颗基准星">
      {#each anchors.filter(anchor => anchor.guideIndex) as anchor}
        <span><i>{anchor.guideIndex}</i>{anchor.label || '基准星'}</span>
      {/each}
    </div>
  {/if}
</div>
