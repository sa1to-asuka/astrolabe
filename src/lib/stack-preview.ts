import { assetUrl } from './backend';
import type { ImageAsset } from './types';

export type StackMethod = 'mean' | 'median' | 'sigmaClip';

async function loadPixels(asset: ImageAsset, width: number, height: number): Promise<Uint8ClampedArray> {
  const image = new Image();
  image.src = assetUrl(asset.previewPath);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法创建堆栈预览画布');
  context.drawImage(image, 0, 0, width, height);
  return context.getImageData(0, 0, width, height).data;
}

export async function renderQuickStack(
  assets: ImageAsset[], method: StackMethod,
  onProgress?: (completed: number, total: number, message: string) => void
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (assets.length < 2) throw new Error('快速预堆栈至少需要 2 张照片');
  const reference = assets[0];
  const scale = Math.min(1, 960 / Math.max(reference.width, reference.height));
  const width = Math.max(2, Math.round(reference.width * scale));
  const height = Math.max(2, Math.round(reference.height * scale));
  const total = width * height * 4;
  const maximumPreviewFrames = method === 'mean' ? 24 : 12;
  const selected = assets.slice(0, maximumPreviewFrames);
  const sums = method === 'mean' ? new Uint32Array(total) : null;
  const framePixels = method === 'mean' ? null : selected.map(() => new Uint8Array(total));
  for (let index = 0; index < selected.length; index++) {
    onProgress?.(index, selected.length, `读取第 ${index + 1}/${selected.length} 帧`);
    const pixels = await loadPixels(selected[index], width, height);
    if (method === 'mean') {
      for (let pixel = 0; pixel < total; pixel++) sums![pixel] += pixels[pixel];
    } else {
      framePixels![index].set(pixels);
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }
  onProgress?.(selected.length, selected.length, '正在合成像素');
  const output = new ImageData(width, height);
  if (method === 'mean') {
    for (let pixel = 0; pixel < total; pixel++) {
      output.data[pixel] = Math.round(sums![pixel] / selected.length);
    }
  } else {
    const frames = framePixels!;
    const samples = new Uint8Array(frames.length);
    for (let pixel = 0; pixel < total; pixel++) {
      for (let frame = 0; frame < frames.length; frame++) samples[frame] = frames[frame][pixel];
      samples.sort();
      if (method === 'median') output.data[pixel] = samples[Math.floor(samples.length / 2)];
      else {
        const median = samples[Math.floor(samples.length / 2)];
        let sum = 0, count = 0;
        for (const sample of samples) if (Math.abs(sample - median) <= 32) { sum += sample; count++; }
        output.data[pixel] = count ? Math.round(sum / count) : median;
      }
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d')?.putImageData(output, 0, 0);
  onProgress?.(selected.length, selected.length, '预览完成');
  return { dataUrl: canvas.toDataURL('image/jpeg', .92), width, height };
}
