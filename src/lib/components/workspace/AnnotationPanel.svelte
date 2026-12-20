<script lang="ts">
  import {
    Asterisk, CircleDot, Compass, Crosshair, Ellipsis, Flag, Focus,
    Landmark, Orbit, Sparkles, Star, Telescope
  } from '@lucide/svelte';
  import { Switch } from '$lib/components/ui/switch';
  import type { AnnotationSettings } from '$lib/types';

  let {
    settings = $bindable(), focalLength = null, capturedAt = null, captureTimezone = null
  }: {
    settings: AnnotationSettings;
    focalLength?: number | null;
    capturedAt?: string | null;
    captureTimezone?: string | null;
  } = $props();

  const standard = [
    { key: 'constellationLines', label: '星座连线', note: '按真实赤经赤纬投影', icon: Asterisk },
    { key: 'constellationFigures', label: '星座图形', note: '星图插画与主星节点', icon: Sparkles },
    { key: 'constellationNames', label: '星座名称', note: '中文名称与辅助引线', icon: Compass },
    { key: 'starChineseNames', label: '亮星中文名', note: '天狼星、织女一、参宿四等', icon: Star },
    { key: 'starDesignations', label: '亮星编号', note: '希腊字母编号 · 放大显示更暗星', icon: Focus },
    { key: 'detectedStars', label: '已识别星点', note: '保留检测星点供核对', icon: CircleDot }
  ] as const;

  const extended = [
    { key: 'planets', label: '行星名称', note: '按 EXIF 拍摄时间计算 J2000 位置', icon: Orbit, minimum: 0, reason: '缺少 EXIF 拍摄时间' },
    { key: 'brightDeepSky', label: '亮深空天体', note: '梅西耶、星云、星团与亮星系', icon: Telescope, minimum: 0, reason: '' },
    { key: 'seasonalStars', label: '季节标志星', note: '北斗与四季大三角／大钻石', icon: Flag, minimum: 0, reason: '' },
    { key: 'chineseAsterisms', label: '三垣二十八宿', note: '中国传统星官连线与名称', icon: Landmark, minimum: 0, reason: '' },
    { key: 'messier', label: '梅西耶天体', note: '按焦距、视场与星等筛选', icon: Ellipsis, minimum: 30, reason: '焦距需大于 30mm' },
    { key: 'caldwell', label: '科德韦尔天体', note: '按焦距、视场与星等筛选', icon: Ellipsis, minimum: 30, reason: '焦距需大于 30mm' },
    { key: 'melotte', label: '梅洛特天体', note: '按焦距、视场与星等筛选', icon: Ellipsis, minimum: 30, reason: '焦距需大于 30mm' },
    { key: 'ngcIc', label: 'NGC / IC 天体', note: '按焦距、视场与星等筛选', icon: Crosshair, minimum: 100, reason: '焦距需大于 100mm' },
    { key: 'equatorialGrid', label: '赤道坐标网格', note: 'J2000 RA / Dec 经纬参考线与刻度', icon: Compass, minimum: 0, reason: '' },
    { key: 'eclipticEquator', label: '黄道与天赤道', note: '标注黄道面与天球赤道弧线', icon: Orbit, minimum: 0, reason: '' },
    { key: 'galacticPlane', label: '银道面与银心', note: '描绘银河脊线与人马座 A* 方向', icon: Sparkles, minimum: 0, reason: '' }
  ] as const;

  const allKeys = [...standard.map(s => s.key), ...extended.map(e => e.key)] as (keyof AnnotationSettings)[];
  const enabledCount = $derived(allKeys.filter(k => settings[k]).length);

  function unavailable(key: string, minimum: number, reason: string) {
    if (key === 'planets' && !capturedAt) return reason;
    if (minimum > 0 && (!focalLength || focalLength <= minimum)) return reason;
    return '';
  }

  function enableAll() {
    for (const key of allKeys) settings[key] = true;
  }

  function enableCleanAtlas() {
    for (const key of allKeys) settings[key] = false;
    settings.constellationLines = true;
    settings.constellationFigures = true;
    settings.constellationNames = true;
    settings.starChineseNames = true;
    settings.brightDeepSky = true;
    settings.planets = true;
  }

  function enableLinesOnly() {
    for (const key of allKeys) settings[key] = false;
    settings.constellationLines = true;
    settings.constellationFigures = true;
  }
</script>

<section class="annotation-settings-section">
  <div class="section-title">
    <span>天体标注 <span class="annotation-count">已开启 {enabledCount} / {allKeys.length}</span></span>
    <span class="annotation-quick">
      <button class="text-button" title="仅保留星座连线，不显示任何文字标签" onclick={enableLinesOnly}>纯连线</button>
      <button class="text-button" title="简洁浮动星图（无标签底框）" onclick={enableCleanAtlas}>纯净</button>
      <button class="text-button" onclick={enableAll}>全选</button>
    </span>
  </div>

  <div class="annotation-group">
    {#each standard as item}
      {@const Icon = item.icon}
      <label class="annotation-toggle">
        <span class="annotation-copy"><Icon size={14}/><span><b>{item.label}</b><small>{item.note}</small></span></span>
        <Switch bind:checked={settings[item.key]} aria-label={`显示${item.label}`} size="sm"/>
      </label>
    {/each}
  </div>

  <div class="annotation-divider"><span>深空、星官与坐标参考线</span><i></i></div>
  <div class="annotation-group annotation-group-extended">
    {#each extended as item}
      {@const Icon = item.icon}
      {@const blocked = unavailable(item.key, item.minimum, item.reason)}
      <label class:hard-disabled={!!blocked} class="annotation-toggle" title={blocked || item.note}>
        <span class="annotation-copy"><Icon size={14}/><span><b>{item.label}</b><small>{blocked || item.note}</small></span></span>
        <Switch bind:checked={settings[item.key]} aria-label={`显示${item.label}`} size="sm" disabled={!!blocked}/>
      </label>
    {/each}
  </div>
  <p class="annotation-footnote">
    {focalLength ? `当前焦段 ${Number.isInteger(focalLength) ? focalLength : focalLength.toFixed(1)}mm` : '当前照片未读取到焦段'}
    · 高倍率目录会按焦距、视场和目标亮度自动筛选
    {#if capturedAt}
      <br/>EXIF {capturedAt.replace('T', ' ')}{captureTimezone ? ` · UTC${captureTimezone}` : ' · 按本机时区解释'}
    {/if}
  </p>
</section>
