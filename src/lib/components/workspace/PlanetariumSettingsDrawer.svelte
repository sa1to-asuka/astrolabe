<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Camera,
    Calculator,
    Check,
    Copy,
    Database,
    Eye,
    FileText,
    Focus,
    LocateFixed,
    MapPin,
    Mountain,
    RefreshCw,
    Satellite,
    SlidersHorizontal,
    Trash2,
    X
  } from '@lucide/svelte';
  import * as backend from '$lib/backend';
  import {
    CAMERA_SENSORS,
    calculateFov,
    calculateNpfExposure,
    summarizeSessionExif
  } from '$lib/astro-tools';
  import { LOCATION_PRESETS } from '$lib/planetarium';
  import type { GroundMode, LandscapeMeta } from '$lib/planetarium-gl';
  import type { SatelliteCategory } from '$lib/satellites';
  import type { ImageAsset, MasterFrameRecord } from '$lib/types';

  let {
    open = false,
    tab = 'tools',
    activeAsset = null,
    assets = [],
    latitude = 39.9042,
    longitude = 116.4074,
    elevation = 44,
    presetId = 'beijing',
    geoBusy = false,
    geoStatus = '',
    landscapes = [],
    landscapeId = 'grossmugl',
    groundMode = 'xray',
    milkyWayIntensity = 1.15,
    starScale = 1.0,
    deepSkyImages = true,
    nightVision = false,
    mountMode = 'altaz',
    cameraOverlay = false,
    cameraAngleDeg = 0,
    satCategories = { station: true, bright: true, weather: false, nav: false, starlink: true },
    satTracks = true,
    satCount = 0,
    satUpdatedAt = '',
    satBusy = false,
    satStatus = '',
    onTab,
    onClose,
    onPreset,
    onLatitude,
    onLongitude,
    onElevation,
    onLocate,
    onLandscape,
    onGroundMode,
    onMilkyWayIntensity,
    onStarScale,
    onDeepSkyImages,
    onNightVision,
    onMountMode,
    onCameraOverlay,
    onCameraAngle,
    onCameraSpec,
    onSatCategory,
    onSatTracks,
    onRefreshSatellites
  }: {
    open?: boolean;
    tab?: 'place' | 'sky' | 'tools';
    activeAsset?: ImageAsset | null;
    assets?: ImageAsset[];
    latitude?: number;
    longitude?: number;
    elevation?: number;
    presetId?: string;
    geoBusy?: boolean;
    geoStatus?: string;
    landscapes?: LandscapeMeta[];
    landscapeId?: string;
    groundMode?: GroundMode;
    milkyWayIntensity?: number;
    starScale?: number;
    deepSkyImages?: boolean;
    nightVision?: boolean;
    mountMode?: 'altaz' | 'eq';
    cameraOverlay?: boolean;
    cameraAngleDeg?: number;
    satCategories?: Record<SatelliteCategory, boolean>;
    satTracks?: boolean;
    satCount?: number;
    satUpdatedAt?: string;
    satBusy?: boolean;
    satStatus?: string;
    onTab: (tab: 'place' | 'sky' | 'tools') => void;
    onClose: () => void;
    onPreset: (id: string) => void;
    onLatitude: (value: number) => void;
    onLongitude: (value: number) => void;
    onElevation: (value: number) => void;
    onLocate: () => void;
    onLandscape?: (id: string) => void;
    onGroundMode?: (mode: GroundMode) => void;
    onMilkyWayIntensity?: (val: number) => void;
    onStarScale?: (val: number) => void;
    onDeepSkyImages?: (val: boolean) => void;
    onNightVision?: (val: boolean) => void;
    onMountMode?: (mode: 'altaz' | 'eq') => void;
    onCameraOverlay?: (val: boolean) => void;
    onCameraAngle?: (deg: number) => void;
    onCameraSpec?: (spec: { label: string; widthDeg: number; heightDeg: number }) => void;
    onSatCategory?: (cat: SatelliteCategory, enabled: boolean) => void;
    onSatTracks?: (val: boolean) => void;
    onRefreshSatellites?: () => void;
  } = $props();

  let sensorId = $state('nikon-z30');
  let focalMm = $state(21);
  let aperture = $state(3.8);
  let declinationDeg = $state(0);
  let copied = $state(false);
  let masters = $state<MasterFrameRecord[]>([]);

  const sensor = $derived(CAMERA_SENSORS.find(s => s.id === sensorId) ?? CAMERA_SENSORS[0]);
  const pixelPitchUm = $derived((sensor.sensorWidthMm * 1000) / Math.max(1, sensor.resWidth));
  const npf = $derived(calculateNpfExposure(focalMm, aperture, pixelPitchUm, declinationDeg));
  const fov = $derived(
    calculateFov(focalMm, sensor.sensorWidthMm, sensor.sensorHeightMm, sensor.resWidth, sensor.resHeight)
  );
  $effect(() => {
    onCameraSpec?.({
      label: `${sensor.name.split(' (')[0]} · ${focalMm}mm`,
      widthDeg: fov.widthDeg,
      heightDeg: fov.heightDeg
    });
  });
  const frameW = 280;
  const frameH = $derived(Math.min(156, (frameW * fov.heightDeg) / Math.max(1, fov.widthDeg)));
  const pxPerDeg = $derived(frameW / Math.max(1, fov.widthDeg));
  const fx = (360 - frameW) / 2;
  const fy = $derived((190 - frameH) / 2);
  const report = $derived(summarizeSessionExif(assets));

  const targets = [
    { name: 'M31 仙女座星系', wDeg: 3.1, hDeg: 1.0, color: '#a9d8e8' },
    { name: 'M42 猎户座大星云', wDeg: 1.1, hDeg: 1.0, color: '#f0a79b' },
    { name: 'M45 昴星团', wDeg: 1.8, hDeg: 1.8, color: '#9cc2f8' },
    { name: '北斗七星斗身', wDeg: 25, hDeg: 10, color: '#f3d286' }
  ];

  function pullFromActiveExif() {
    if (!activeAsset?.camera) return;
    if (activeAsset.camera.focalLengthMm) focalMm = Math.round(activeAsset.camera.focalLengthMm * 10) / 10;
    if (activeAsset.camera.aperture) aperture = Math.round(activeAsset.camera.aperture * 10) / 10;
    const model = `${activeAsset.camera.make ?? ''} ${activeAsset.camera.model ?? ''}`.toLowerCase();
    if (model.includes('z 30') || model.includes('z30') || model.includes('z 50') || model.includes('z50')) sensorId = 'nikon-z30';
    else if (model.includes('z 6') || model.includes('z6')) sensorId = 'nikon-z6ii';
    else if (model.includes('z 8') || model.includes('z8') || model.includes('z 9')) sensorId = 'nikon-z8';
    else if (model.includes('6400') || model.includes('6600')) sensorId = 'sony-a6400';
    else if (model.includes('6700')) sensorId = 'sony-a6700';
    else if (model.includes('a7m4') || model.includes('ilce-7m4')) sensorId = 'sony-a7m4';
    else if (model.includes('x-t5')) sensorId = 'fuji-xt5';
    else if (model.includes('r7')) sensorId = 'canon-r7';
    else if (model.includes('r6')) sensorId = 'canon-r6ii';
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(report.markdown);
      copied = true;
      setTimeout(() => (copied = false), 2200);
    } catch {
      /* ignore clipboard errors */
    }
  }

  async function refreshMasters() {
    if (!backend.desktop) return;
    masters = await backend.listMasterFrames().catch(() => []);
  }

  async function removeMaster(id: string) {
    masters = await backend.deleteMasterFrame(id);
  }

  onMount(() => {
    void refreshMasters();
  });
</script>

<aside class="sky-settings-drawer" class:open={open} aria-hidden={!open} aria-label="星图详细设置与拍摄辅助">
  <div class="sky-drawer-head">
    <div class="sky-drawer-title">
      <SlidersHorizontal size={15} />
      <span>星图详细设置</span>
    </div>
    <button class="sky-drawer-close" onclick={onClose} aria-label="关闭设置">
      <X size={16} />
    </button>
  </div>
  <div class="sky-drawer-tabs" role="tablist" aria-label="设置分类">
    <button
      role="tab"
      aria-selected={tab === 'place'}
      class:active={tab === 'place'}
      onclick={() => onTab('place')}
    >
      <MapPin size={13} /> 地点地景
    </button>
    <button
      role="tab"
      aria-selected={tab === 'sky'}
      class:active={tab === 'sky'}
      onclick={() => onTab('sky')}
    >
      <Satellite size={13} /> 外观卫星
    </button>
    <button
      role="tab"
      aria-selected={tab === 'tools'}
      class:active={tab === 'tools'}
      onclick={() => onTab('tools')}
    >
      <Calculator size={13} /> 拍摄辅助
    </button>
  </div>

  <div class="sky-drawer-body">
    {#if tab === 'place'}
      <section class="tb-card sky-place-card">
        <div class="tb-card-title">
          <span><MapPin size={15} /> 观测地点</span>
          <small style="font-weight:400;color:#8295a6">
            {Math.abs(latitude).toFixed(2)}°{latitude >= 0 ? 'N' : 'S'} · {Math.abs(longitude).toFixed(2)}°{longitude >= 0 ? 'E' : 'W'}
          </small>
        </div>
        <label class="tb-field">
          城市 / 暗夜台址预设
          <select value={presetId} onchange={e => onPreset((e.currentTarget as HTMLSelectElement).value)}>
            {#each LOCATION_PRESETS as preset}
              <option value={preset.id}>{preset.name} · {preset.region}</option>
            {/each}
            <option value="custom">自定义坐标</option>
          </select>
        </label>
        <div class="sky-loc-grid">
          <label class="tb-field">
            纬度 (°N，南纬为负)
            <input
              type="number"
              min="-90"
              max="90"
              step="0.001"
              value={latitude}
              onchange={e => onLatitude(Number((e.currentTarget as HTMLInputElement).value))}
            />
          </label>
          <label class="tb-field">
            经度 (°E，西经为负)
            <input
              type="number"
              min="-180"
              max="180"
              step="0.001"
              value={longitude}
              onchange={e => onLongitude(Number((e.currentTarget as HTMLInputElement).value))}
            />
          </label>
        </div>
        <label class="tb-field">
          海拔 (m，用于地平视差与折射修正)
          <input
            type="number"
            min="-100"
            max="9000"
            step="10"
            value={elevation}
            onchange={e => onElevation(Number((e.currentTarget as HTMLInputElement).value))}
          />
        </label>
        <div class="sky-loc-actions">
          <button class="sky-locate-btn" onclick={onLocate} disabled={geoBusy}>
            <LocateFixed size={13} /> {geoBusy ? '定位中…' : '使用我的定位'}
          </button>
        </div>
        {#if geoStatus}<p class="sky-geo-status">{geoStatus}</p>{/if}
        <p class="sky-loc-hint">
          星空按所选经纬度与当前 UTC 时刻实时计算；时钟按设备本地时区显示。首次「使用我的定位」可能会弹出系统权限请求。
        </p>
      </section>
      <section class="tb-card sky-place-card">
        <div class="tb-card-title">
          <span><Mountain size={15} /> 全景地景与透视</span>
        </div>
        <label class="tb-field">
          地景透视模式（快捷键 G 切换）
          <select value={groundMode} onchange={e => onGroundMode?.((e.currentTarget as HTMLSelectElement).value as GroundMode)}>
            <option value="xray">低头自动透视（推荐）</option>
            <option value="solid">实体地景遮挡</option>
            <option value="off">完全隐藏地景</option>
          </select>
        </label>
        <div class="sky-landscape-grid">
          {#each landscapes as item}
            <button
              class="sky-landscape-chip"
              class:active={landscapeId === item.id}
              onclick={() => onLandscape?.(item.id)}
            >
              <strong>{item.name}</strong>
              <small>{item.subtitle}</small>
            </button>
          {/each}
        </div>
      </section>
      <section class="tb-card sky-place-tips">
        <div class="tb-card-title"><span>操作提示</span></div>
        <ul>
          <li>默认开启<b>低头自动透视</b>：平视/仰视显示真实地景，向下拖拽低头时自动变为半透明玻璃层，直接透视脚下全部南半球星座、银河与麦哲伦云。</li>
          <li>滚轮缩放范围已扩展至 <b>0.4°–120°</b>，放大后自动加载 <b>58 万+ 真实 Gaia DR3 暗星</b> 与 <b>58 幅深空实景照片</b>。</li>
          <li>快捷键：<code>Ctrl+F</code> 搜索天体 · <code>G</code> 地景透视 · <code>A</code> 大气 · <code>M</code> 银河 · <code>O</code> 相机框 · <code>N</code> 夜视红光 · <code>T</code> 锁定追踪。</li>
        </ul>
      </section>
    {:else if tab === 'sky'}
      <section class="tb-card">
        <div class="tb-card-title">
          <span><Eye size={15} /> 星空视觉与观测模式</span>
        </div>
        <div class="tb-fields" style="grid-template-columns:1fr">
          <label class="tb-field">
            银河亮度：{Math.round(milkyWayIntensity * 100)}%
            <input
              type="range"
              min="0.3"
              max="2.2"
              step="0.05"
              value={milkyWayIntensity}
              style="accent-color:#9bcad9"
              oninput={e => onMilkyWayIntensity?.(Number((e.currentTarget as HTMLInputElement).value))}
            />
          </label>
          <label class="tb-field">
            星点尺度：{starScale.toFixed(2)}×
            <input
              type="range"
              min="0.65"
              max="1.55"
              step="0.05"
              value={starScale}
              style="accent-color:#9bcad9"
              oninput={e => onStarScale?.(Number((e.currentTarget as HTMLInputElement).value))}
            />
          </label>
        </div>
        <div class="sky-toggle-list">
          <label><input type="checkbox" checked={deepSkyImages} onchange={e => onDeepSkyImages?.((e.currentTarget as HTMLInputElement).checked)} /> 深空实景照片（M31/M42/玫瑰/面纱等）</label>
          <label><input type="checkbox" checked={nightVision} onchange={e => onNightVision?.((e.currentTarget as HTMLInputElement).checked)} /> 夜视红光模式（保护暗适应 · N）</label>
          <label><input type="checkbox" checked={mountMode === 'eq'} onchange={e => onMountMode?.((e.currentTarget as HTMLInputElement).checked ? 'eq' : 'altaz')} /> 赤道仪视角（北天极朝上）</label>
        </div>
      </section>

      <section class="tb-card">
        <div class="tb-card-title">
          <span><Focus size={15} /> 相机构图取景框 (O)</span>
        </div>
        <div class="sky-toggle-list">
          <label><input type="checkbox" checked={cameraOverlay} onchange={e => onCameraOverlay?.((e.currentTarget as HTMLInputElement).checked)} /> 在星图上叠加相机传感器取景框</label>
        </div>
        <label class="tb-field">
          构图旋转角：{Math.round(cameraAngleDeg)}°
          <input
            type="range"
            min="0"
            max="359"
            step="1"
            value={cameraAngleDeg}
            style="accent-color:#9bcad9"
            oninput={e => onCameraAngle?.(Number((e.currentTarget as HTMLInputElement).value))}
          />
        </label>
        <p class="sky-loc-hint">联动「拍摄辅助」中的传感器型号与物理焦距（当前 {focalMm}mm · {fov.widthDeg}°×{fov.heightDeg}°）。</p>
      </section>

      <section class="tb-card">
        <div class="tb-card-title">
          <span><Satellite size={15} /> 人造卫星追踪</span>
          <small style="font-weight:400;color:#8295a6">{satCount} 颗</small>
        </div>
        <div class="sky-toggle-list">
          <label><input type="checkbox" checked={satCategories.station} onchange={e => onSatCategory?.('station', (e.currentTarget as HTMLInputElement).checked)} /> 空间站（ISS / 中国天宫 CSS）</label>
          <label><input type="checkbox" checked={satCategories.bright} onchange={e => onSatCategory?.('bright', (e.currentTarget as HTMLInputElement).checked)} /> 肉眼亮卫星（HST / 火箭残骸等）</label>
          <label><input type="checkbox" checked={satCategories.weather} onchange={e => onSatCategory?.('weather', (e.currentTarget as HTMLInputElement).checked)} /> 气象与地球观测（NOAA / 风云）</label>
          <label><input type="checkbox" checked={satCategories.nav} onchange={e => onSatCategory?.('nav', (e.currentTarget as HTMLInputElement).checked)} /> 导航卫星（北斗 / GPS）</label>
          <label><input type="checkbox" checked={satTracks} onchange={e => onSatTracks?.((e.currentTarget as HTMLInputElement).checked)} /> 选中卫星时绘制前后轨道弧</label>
        </div>
        <div class="sky-loc-actions">
          <button class="sky-locate-btn" onclick={() => onRefreshSatellites?.()} disabled={satBusy}>
            <RefreshCw size={13} /> {satBusy ? '正在更新…' : '更新 CelesTrak 实时轨道'}
          </button>
        </div>
        {#if satUpdatedAt}
          <p class="sky-loc-hint">星历时间：{satUpdatedAt.slice(0, 16).replace('T', ' ')} UTC</p>
        {/if}
        {#if satStatus}<p class="sky-geo-status">{satStatus}</p>{/if}
      </section>
    {:else}
      {#if activeAsset?.camera}
        <div class="sky-drawer-exif-row">
          <button class="sky-drawer-exif-btn" onclick={pullFromActiveExif}>
            <Camera size={13} /> 读取当前照片 EXIF ({activeAsset.name})
          </button>
        </div>
      {/if}

      <!-- 1. NPF & 500 rule -->
      <section class="tb-card">
        <div class="tb-card-title">
          <span><Calculator size={15} /> NPF / 500 法则防拖线计算器</span>
          <small style="font-weight:400;color:#8295a6">像元 {npf.pixelPitchUm} μm</small>
        </div>
        <div class="tb-fields">
          <label class="tb-field" style="grid-column:1 / -1">
            相机传感器预设
            <select bind:value={sensorId}>
              {#each CAMERA_SENSORS as s}
                <option value={s.id}>{s.name}</option>
              {/each}
            </select>
          </label>
          <label class="tb-field">
            实际物理焦距 (mm)
            <input type="number" min="8" max="800" step="1" bind:value={focalMm} />
          </label>
          <label class="tb-field">
            光圈值 (f/)
            <input type="number" min="0.95" max="16" step="0.1" bind:value={aperture} />
          </label>
          <label class="tb-field" style="grid-column:1 / -1">
            目标赤纬 δ：{declinationDeg}°（0° 天赤道最严苛，60° 靠近北极星可更长）
            <input type="range" min="0" max="75" step="5" bind:value={declinationDeg} style="accent-color:#9bcad9" />
          </label>
        </div>
        <div class="tb-results">
          <div class="tb-stat">
            <small>NPF 精确安全快门</small>
            <strong>{npf.npfStrictSec}s</strong>
          </div>
          <div class="tb-stat">
            <small>中纬 (δ=30°)</small>
            <strong>{npf.npfDec30Sec}s</strong>
          </div>
          <div class="tb-stat">
            <small>高纬 (δ=60°)</small>
            <strong>{npf.npfDec60Sec}s</strong>
          </div>
        </div>
        <div class="tb-kv-row">
          <span>经典 500 法则：<b>{npf.rule500Sec}s</b>（偏宽松易微拖）</span>
          <span>保守 300 法则：<b>{npf.rule300Sec}s</b></span>
        </div>
      </section>

      <!-- 2. FOV & framing -->
      <section class="tb-card">
        <div class="tb-card-title">
          <span><Focus size={15} /> 视场角 (FOV) 与目标构图尺</span>
          <small style="font-weight:400;color:#8295a6">等效 {Math.round(focalMm * sensor.cropFactor)}mm</small>
        </div>
        <div class="tb-results">
          <div class="tb-stat">
            <small>水平 × 垂直视场</small>
            <strong style="font-size:14px">{fov.widthDeg}° × {fov.heightDeg}°</strong>
          </div>
          <div class="tb-stat">
            <small>对角线视场</small>
            <strong>{fov.diagDeg}°</strong>
          </div>
          <div class="tb-stat">
            <small>像元采样率</small>
            <strong style="font-size:14px">{fov.arcsecPerPx}"/px</strong>
          </div>
        </div>
        <svg class="tb-fov-svg" viewBox="0 0 360 190" aria-label="视场角目标比例图">
          <rect x={fx} y={fy} width={frameW} height={frameH} fill="rgba(155,202,217,0.05)" stroke="#9bcad9" stroke-width="1.4" stroke-dasharray="4 3" />
          <text x={fx + 6} y={fy + 14} fill="#a9d8e8" font-size="10">当前画幅 {fov.widthDeg}° × {fov.heightDeg}°</text>
          {#each targets as t, i}
            {@const rw = Math.max(4, t.wDeg * pxPerDeg)}
            {@const rh = Math.max(4, t.hDeg * pxPerDeg)}
            {#if rw <= 340 && rh <= 180}
              <ellipse cx="180" cy="95" rx={rw / 2} ry={rh / 2} fill="none" stroke={t.color} stroke-width="1.3" opacity="0.85" />
            {/if}
            <text x="14" y={176 - i * 13} fill={t.color} font-size="9.5">
              ● {t.name} ({t.wDeg}°×{t.hDeg}°) — 占比 {Math.min(999, Math.round((t.wDeg / Math.max(0.1, fov.widthDeg)) * 100))}%
            </text>
          {/each}
        </svg>
      </section>

      <!-- 3. Session EXIF report -->
      <section class="tb-card">
        <div class="tb-card-title">
          <span><FileText size={15} /> 拍摄夜 EXIF 汇总报告</span>
          <button class="tb-mini-btn" onclick={copyReport} disabled={!assets.length}>
            {#if copied}<Check size={12} />已复制{:else}<Copy size={12} />复制 Markdown{/if}
          </button>
        </div>
        <div class="tb-results">
          <div class="tb-stat">
            <small>照片总数</small>
            <strong>{report.count}</strong>
          </div>
          <div class="tb-stat" style="grid-column:span 2">
            <small>累计曝光总时长</small>
            <strong>{report.totalFormatted}</strong>
          </div>
        </div>
        <small style="color:#8595a4;font-size:11px">时间跨度：{report.dateSpan}</small>
        {#if report.byFocal.length}
          <div class="tb-bars">
            {#each report.byFocal.slice(0, 5) as [label, count]}
              <div class="tb-bar-row">
                <span>{label}</span>
                <div class="tb-bar-track"><i style={`width:${(count / Math.max(1, report.count)) * 100}%`}></i></div>
                <b style="text-align:right">{count} 张</b>
              </div>
            {/each}
          </div>
        {:else}
          <p style="font-size:11.5px;color:#7d8c99;margin:0">导入照片后将自动统计焦段、ISO 与总累计曝光时长。</p>
        {/if}
        {#if report.byIso.length}
          <div class="tb-bars" style="margin-top:4px">
            {#each report.byIso.slice(0, 4) as [label, count]}
              <div class="tb-bar-row">
                <span>{label}</span>
                <div class="tb-bar-track"><i style={`width:${(count / Math.max(1, report.count)) * 100}%;background:linear-gradient(90deg,#9b8dd1,#cfc4f4)`}></i></div>
                <b style="text-align:right">{count} 张</b>
              </div>
            {/each}
          </div>
        {/if}
      </section>

      <!-- 4. Master calibration library -->
      <section class="tb-card">
        <div class="tb-card-title">
          <span><Database size={15} /> 主校准帧库 (Master Library)</span>
          <small style="font-weight:400;color:#8295a6">{masters.length} 个归档</small>
        </div>
        {#if masters.length}
          <div class="master-lib-list">
            {#each masters as mf (mf.id)}
              <div class="master-chip">
                <div style="flex:1;min-width:0">
                  <strong style="color:#e3edf5;font-weight:500">{mf.kind.toUpperCase()} · {mf.name}</strong>
                  <div style="font-size:10px;color:#7d8d9b">
                    {mf.width}×{mf.height} · {mf.frameCount} 帧{mf.iso ? ` · ISO ${mf.iso}` : ''}{mf.exposureSeconds ? ` · ${mf.exposureSeconds}s` : ''}
                  </div>
                </div>
                <button title="删除主校准帧" onclick={() => removeMaster(mf.id)}><Trash2 size={13} /></button>
              </div>
            {/each}
          </div>
        {:else}
          <p style="font-size:11.5px;color:#7d8c99;margin:0;line-height:1.6">
            暂无已归档的主校准帧。在「图像堆栈」添加暗场/平场/偏置帧后，点击「归档暗场/平场/偏置」即可跨夜复用，免去重复合成时间。
          </p>
        {/if}
      </section>
    {/if}
  </div>
</aside>
