<script lang="ts">
  import type { SolveResult } from '$lib/types';

  let {
    solution, exampleMode, measuredNodes = 0, totalNodes = 0,
    catalogNodes = 0, locallyMeasuredNodes = 0, projectedNodes = 0
  }: {
    solution: SolveResult; exampleMode: boolean;
    measuredNodes?: number; totalNodes?: number;
    catalogNodes?: number; locallyMeasuredNodes?: number; projectedNodes?: number;
  } = $props();
  const quality = $derived(solution.quality);
  const alignment = $derived(solution.catalogAlignment);
  const refined = $derived(quality?.status === 'refined');
  const accuracy = $derived(quality?.matchedStars
    ? refined
      ? `${quality.residualBeforePx.toFixed(1)} → ${quality.residualAfterPx.toFixed(1)} px`
      : `${quality.residualBeforePx.toFixed(1)} px`
    : '');
</script>

<section class="solution-section">
  <div class="section-title">天空坐标<span>J2000</span></div>
  <div><span>赤经 RA</span><code>{solution.wcs.crval[0].toFixed(4)}°</code></div>
  <div><span>赤纬 DEC</span><code>{solution.wcs.crval[1].toFixed(4)}°</code></div>
  <div><span>{exampleMode ? '历史耗时' : '解算耗时'}</span><code>{(solution.elapsedMs / 1000).toFixed(1)} s</code></div>
  {#if quality?.matchedStars}
    <div class:quality-refined={refined} title={`${quality.matchedStars} 个高置信匹配星点 · 交叉验证 ${quality.crossValidationPx.toFixed(1)} px`}>
      <span>{refined ? '畸变精修' : '星点定位精度'}</span>
      <code>{accuracy}</code>
    </div>
  {/if}
  {#if alignment?.status === 'aligned'}
    <div class="quality-refined alignment-proof" title={`${alignment.matchedStars} 个星表星点参与全幅二次拟合 · ${alignment.modelTerms} 项畸变模型 · 交叉验证 ${alignment.crossValidationPx.toFixed(2)} px`}>
      <span>四点关系网 <small>{alignment.matchedStars} 星</small></span>
      <code>{alignment.residualBeforePx.toFixed(1)} → {alignment.residualAfterPx.toFixed(1)} px</code>
      <small>奇偶交叉验证 {alignment.crossValidationPx.toFixed(2)} px · {alignment.modelTerms} 项畸变</small>
    </div>
  {/if}
  {#if totalNodes}
    <div
      class:quality-refined={measuredNodes / totalNodes >= .6}
      title="已在照片星心中锁定身份的星座节点。未锁定的微弱恒星继续使用星表预测位置。"
    >
      <span>星座端点 <small>实测锁定</small></span>
      <code>{measuredNodes} / {totalNodes}</code>
      <small>{measuredNodes === totalNodes ? '全部端点已落到实测星心' : '其余微弱端点保留星表预测'}</small>
    </div>
    <div class="node-binding-legend" aria-label="星座端点绑定状态">
      <span class="catalog"><i></i>星表锚定 <b>{catalogNodes}</b></span>
      <span class="measured"><i></i>局部实测 <b>{locallyMeasuredNodes}</b></span>
      <span class="projected"><i></i>预测 <b>{projectedNodes}</b></span>
    </div>
  {/if}
</section>
