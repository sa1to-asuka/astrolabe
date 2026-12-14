import { invoke, convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type {
  AutoAnalysisResult,
  ExportProcessedResult,
  ImageAsset,
  ProcessPreviewResult,
  RuntimeStatus,
  SolveResult,
  StackRequest,
  StackResult
} from './types';
import type { ProcessingParameters } from './processing';

export const desktop = isTauri();
export const assetUrl = (path: string) => (desktop ? convertFileSrc(path) : path);

const IMAGE_FILTERS = [
  {
    name: '星野照片与相机 RAW',
    extensions: [
      'jpg', 'jpeg', 'png', 'tif', 'tiff',
      'nef', 'nrw', 'arw', 'cr2', 'cr3', 'dng', 'raf', 'rw2', 'orf', 'pef', 'srw', 'raw'
    ]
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
  const paths: string[] = selected;
  const imported = new Array<ImageAsset>(paths.length);
  const concurrency = Math.min(4, paths.length);
  let cursor = 0;
  async function worker() {
    while (cursor < paths.length) {
      const idx = cursor++;
      imported[idx] = await invoke<ImageAsset>('import_image', { path: paths[idx] });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return imported;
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
