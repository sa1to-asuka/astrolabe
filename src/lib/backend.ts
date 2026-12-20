import { invoke, convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type {
  AutoAnalysisResult,
  CacheStats,
  DbeSample,
  ExportProcessedResult,
  FolderScanResult,
  ImageAsset,
  MasterFrameRecord,
  ProcessPreviewResult,
  RuntimeStatus,
  SolveResult,
  StackRequest,
  StackResult,
  SubframeQuality,
  UpdateInfo,
  UserPreset,
  WcsSolution,
  WorkspaceSession
} from './types';
import type { ProcessingParameters } from './processing';

export const desktop = isTauri();
export const assetUrl = (path: string) => (desktop ? convertFileSrc(path) : path);

const IMAGE_FILTERS = [
  {
    name: '星野照片、RAW 与 FITS',
    extensions: [
      'jpg', 'jpeg', 'png', 'tif', 'tiff',
      'fits', 'fit', 'fts',
      'nef', 'nrw', 'arw', 'cr2', 'cr3', 'dng', 'raf', 'rw2', 'orf', 'pef', 'srw', 'raw'
    ]
  },
  {
    name: '天文 FITS',
    extensions: ['fits', 'fit', 'fts']
  },
  {
    name: '相机 RAW',
    extensions: ['nef', 'nrw', 'arw', 'cr2', 'cr3', 'dng', 'raf', 'rw2', 'orf', 'pef', 'srw', 'raw']
  }
];

export async function runtimeStatus(): Promise<RuntimeStatus> {
  if (!desktop) {
    return {
      ready: false,
      enginePath: null,
      indexPath: '',
      indexCount: 0,
      reason: '浏览器预览模式 · 请启动桌面应用进行离线识别、堆栈与后期'
    };
  }
  return invoke('runtime_status');
}

export async function chooseImage(): Promise<ImageAsset | null> {
  if (!desktop) return null;
  const path = await open({ multiple: false, filters: IMAGE_FILTERS });
  return typeof path === 'string' ? invoke('import_image', { path }) : null;
}

export async function chooseImages(): Promise<ImageAsset[]> {
  if (!desktop) return [];
  const selected = await open({ multiple: true, filters: IMAGE_FILTERS });
  if (!Array.isArray(selected) || !selected.length) return [];
  return importPathsConcurrently(selected, 4);
}

export async function importPath(path: string): Promise<ImageAsset> {
  return invoke('import_image', { path });
}

export async function solveImage(
  asset: ImageAsset,
  jobId: string,
  timeoutSecs: number,
  skyFraction = 1
): Promise<SolveResult> {
  return invoke('solve_image', { assetId: asset.id, jobId, timeoutSecs, skyFraction });
}

export async function cancelSolve(jobId: string) {
  return invoke('cancel_job', { jobId });
}

export async function closeImage(asset: ImageAsset) {
  if (desktop) await invoke('close_image', { assetId: asset.id });
  else if (asset.path.startsWith('blob:')) URL.revokeObjectURL(asset.path);
}

export async function exportSource(asset: ImageAsset): Promise<string> {
  return desktop ? invoke('prepare_export', { assetId: asset.id }) : asset.path;
}

export async function example(): Promise<{ asset: ImageAsset; solution: SolveResult }> {
  const data = await fetch('/example/solution.json').then(r => r.json());
  if (desktop) return { asset: await invoke('import_example'), solution: data };
  return {
    asset: {
      id: 'example',
      name: '冬夜星野 · 示例照片',
      path: '/example/sky.jpg',
      previewPath: '/example/sky.jpg',
      width: data.wcs.width,
      height: data.wcs.height,
      bytes: 0
    },
    solution: data
  };
}

export async function savePng(dataUrl: string, defaultName = '星野标注.png'): Promise<boolean> {
  if (desktop) {
    const path = await save({
      defaultPath: defaultName,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    });
    if (!path) return false;
    await invoke('export_png', { path, data: dataUrl.split(',')[1] });
    return true;
  }
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = defaultName;
  a.click();
  return true;
}

export async function stackFrames(request: StackRequest): Promise<StackResult> {
  if (!desktop) throw new Error('原生多帧堆栈需要桌面端支持，请在桌面版运行。');
  return invoke('stack_frames', { request });
}

export async function autoAnalyzeImage(
  asset: ImageAsset,
  skyFraction = 1,
  useRawLinear = false
): Promise<AutoAnalysisResult> {
  if (!desktop) throw new Error('智能分析需要桌面端支持。');
  return invoke('auto_analyze_image', { assetId: asset.id, skyFraction, useRawLinear });
}

export async function processPreview(
  asset: ImageAsset,
  params: ProcessingParameters,
  skyFraction = 1,
  jobId?: string
): Promise<ProcessPreviewResult> {
  if (!desktop) throw new Error('Rust 高精度降噪需要桌面端支持。');
  return invoke('process_preview', { assetId: asset.id, params, skyFraction, jobId });
}

export async function exportProcessed(
  asset: ImageAsset,
  params: ProcessingParameters,
  skyFraction: number,
  format: 'png' | 'tiff16' | 'jpg'
): Promise<ExportProcessedResult | null> {
  if (!desktop) return null;
  const stem = asset.name.replace(/\.[^.]+$/, '');
  const ext = format === 'tiff16' ? 'tif' : format;
  const filterName = format === 'tiff16' ? '16-bit TIFF' : format === 'jpg' ? 'JPEG 图片' : 'PNG 图片';
  const path = await save({
    defaultPath: `${stem}_后期.${ext}`,
    filters: [{ name: filterName, extensions: [ext] }]
  });
  if (!path) return null;
  return invoke('export_processed', {
    assetId: asset.id,
    params,
    skyFraction,
    outputPath: path,
    format
  });
}

export async function commitProcessedAsset(
  asset: ImageAsset,
  params: ProcessingParameters,
  skyFraction: number
): Promise<ImageAsset> {
  if (!desktop) throw new Error('生成后期工作副本需要桌面端支持。');
  return invoke('commit_processed_asset', { assetId: asset.id, params, skyFraction });
}

export async function importPathsConcurrently(
  paths: string[],
  concurrency = 4
): Promise<ImageAsset[]> {
  if (!desktop || !paths.length) return [];
  const imported = new Array<ImageAsset | null>(paths.length).fill(null);
  const limit = Math.min(concurrency, paths.length);
  let cursor = 0;
  async function worker() {
    while (cursor < paths.length) {
      const idx = cursor++;
      try {
        imported[idx] = await invoke<ImageAsset>('import_image', { path: paths[idx] });
      } catch {
        imported[idx] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()));
  return imported.filter((item): item is ImageAsset => item !== null);
}

export async function scanFolderImages(
  folderPath: string,
  recursive = true,
  preferRawOverJpg = true
): Promise<FolderScanResult> {
  if (!desktop) return { paths: [], totalFound: 0, pairedSkipped: 0 };
  return invoke<FolderScanResult>('scan_folder_images', {
    folderPath,
    recursive,
    preferRawOverJpg
  });
}

export async function chooseFolderAndImport(
  recursive = true,
  preferRawOverJpg = true
): Promise<{ assets: ImageAsset[]; scan: FolderScanResult; folder: string } | null> {
  if (!desktop) return null;
  const folder = await open({ directory: true, multiple: false });
  if (typeof folder !== 'string') return null;
  const scan = await scanFolderImages(folder, recursive, preferRawOverJpg);
  const assets = await importPathsConcurrently(scan.paths, 4);
  return { assets, scan, folder };
}

export async function exportFits(
  asset: ImageAsset,
  wcs?: WcsSolution | null,
  bitpix16 = false
): Promise<ExportProcessedResult | null> {
  if (!desktop) return null;
  const stem = asset.name.replace(/\.[^.]+$/, '');
  const path = await save({
    defaultPath: `${stem}.fits`,
    filters: [{ name: 'FITS 天文图像', extensions: ['fits', 'fit'] }]
  });
  if (!path) return null;
  return invoke('export_fits', {
    assetId: asset.id,
    outputPath: path,
    wcs: wcs ?? null,
    bitpix16
  });
}

export async function saveWorkspaceSession(session: WorkspaceSession): Promise<void> {
  if (!desktop) {
    try {
      localStorage.setItem('astrolabe.session.v1', JSON.stringify(session));
    } catch { /* ignore quota */ }
    return;
  }
  await invoke('save_workspace_session', { session });
}

export async function loadWorkspaceSession(): Promise<WorkspaceSession | null> {
  if (!desktop) {
    try {
      const raw = localStorage.getItem('astrolabe.session.v1');
      return raw ? (JSON.parse(raw) as WorkspaceSession) : null;
    } catch {
      return null;
    }
  }
  return invoke('load_workspace_session');
}

export async function listUserPresets(): Promise<UserPreset[]> {
  if (!desktop) {
    try {
      const raw = localStorage.getItem('astrolabe.presets.v1');
      return raw ? (JSON.parse(raw) as UserPreset[]) : [];
    } catch {
      return [];
    }
  }
  return (await invoke<UserPreset[]>('list_user_presets')) ?? [];
}

export async function saveUserPreset(preset: UserPreset): Promise<UserPreset[]> {
  if (!desktop) {
    const all = await listUserPresets();
    const id = preset.id || `preset-${Date.now()}`;
    const next = [...all.filter(p => p.id !== id), { ...preset, id }];
    localStorage.setItem('astrolabe.presets.v1', JSON.stringify(next));
    return next;
  }
  return (await invoke<UserPreset[]>('save_user_preset', { preset })) ?? [];
}

export async function deleteUserPreset(id: string): Promise<UserPreset[]> {
  if (!desktop) {
    const all = await listUserPresets();
    const next = all.filter(p => p.id !== id);
    localStorage.setItem('astrolabe.presets.v1', JSON.stringify(next));
    return next;
  }
  return (await invoke<UserPreset[]>('delete_user_preset', { id })) ?? [];
}

export async function getCacheStats(): Promise<CacheStats> {
  const empty: CacheStats = { totalBytes: 0, totalFiles: 0, buckets: [] };
  if (!desktop) return empty;
  return (await invoke<CacheStats>('get_cache_stats')) ?? empty;
}

export async function clearCache(scopes: string[]): Promise<CacheStats> {
  const empty: CacheStats = { totalBytes: 0, totalFiles: 0, buckets: [] };
  if (!desktop) return empty;
  return (await invoke<CacheStats>('clear_cache', { scopes })) ?? empty;
}

export async function analyzeSubframes(
  assetIds: string[],
  skyFraction = 1
): Promise<SubframeQuality[]> {
  if (!desktop) return [];
  return (await invoke<SubframeQuality[]>('analyze_subframes', { assetIds, skyFraction })) ?? [];
}

export async function listMasterFrames(): Promise<MasterFrameRecord[]> {
  if (!desktop) return [];
  return (await invoke<MasterFrameRecord[]>('list_master_frames')) ?? [];
}

export async function saveMasterFrame(
  kind: 'dark' | 'flat' | 'bias',
  frameIds: string[],
  name: string,
  useRawLinear = true
): Promise<MasterFrameRecord> {
  if (!desktop) throw new Error('保存主校准帧需要桌面端支持。');
  return invoke('save_master_frame', { kind, frameIds, name, useRawLinear });
}

export async function deleteMasterFrame(id: string): Promise<MasterFrameRecord[]> {
  if (!desktop) return [];
  return (await invoke<MasterFrameRecord[]>('delete_master_frame', { id })) ?? [];
}

export async function checkForUpdates(): Promise<UpdateInfo | null> {
  if (!desktop) return null;
  return invoke<UpdateInfo>('check_for_updates');
}

export async function installUpdate(downloadUrl: string, assetName: string): Promise<void> {
  if (!desktop) throw new Error('自动更新需要桌面端支持。');
  return invoke('install_update', { downloadUrl, assetName });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!desktop) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  return invoke('open_external_url', { url });
}

export async function generateDbeSamples(
  asset: ImageAsset,
  skyFraction = 1,
  cols = 7,
  rows = 5,
  useRawLinear = false
): Promise<DbeSample[]> {
  if (!desktop) return [];
  return (await invoke<DbeSample[]>('generate_dbe_samples', {
    assetId: asset.id,
    skyFraction,
    cols,
    rows,
    useRawLinear
  })) ?? [];
}

export async function batchProcessExport(
  assetIds: string[],
  params: ProcessingParameters,
  skyFraction: number,
  format: 'png' | 'tiff16' | 'jpg',
  jobId: string
): Promise<string[] | null> {
  if (!desktop) return null;
  const dir = await open({ directory: true, multiple: false });
  if (typeof dir !== 'string') return null;
  return invoke('batch_process_export', {
    assetIds,
    params,
    skyFraction,
    outputDir: dir,
    format,
    jobId
  });
}

export async function exportComparisonCollage(
  asset: ImageAsset,
  params: ProcessingParameters,
  skyFraction: number,
  layout: 'split' | 'sideBySide' = 'split'
): Promise<ExportProcessedResult | null> {
  if (!desktop) return null;
  const stem = asset.name.replace(/\.[^.]+$/, '');
  const path = await save({
    defaultPath: `${stem}_对比.png`,
    filters: [{ name: 'PNG 对比拼图', extensions: ['png'] }]
  });
  if (!path) return null;
  return invoke('export_comparison_collage', {
    assetId: asset.id,
    params,
    skyFraction,
    outputPath: path,
    layout
  });
}

export async function loadCachedSatelliteTles(): Promise<import('./satellites').SatelliteTlePayload | null> {
  if (!desktop) return null;
  try {
    return await invoke('load_cached_satellite_tles');
  } catch {
    return null;
  }
}

export async function fetchSatelliteTles(): Promise<import('./satellites').SatelliteTlePayload> {
  if (!desktop) throw new Error('浏览器预览模式下无法更新实时星历，请使用桌面应用');
  return invoke('fetch_satellite_tles');
}
