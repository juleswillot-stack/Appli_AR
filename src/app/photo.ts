/** Partage de la photo du contrôle : menu de partage de l'iPhone, sinon téléchargement. */
import type { Size } from '../coords';
import type { CutPlan } from '../geometry/cuts';
import type { Mat3, Vec2 } from '../geometry/mat3';
import { releaseCanvas } from './frames';
import { drawCuts, type CutStyle } from './overlay';

export async function composePhoto(
  source: HTMLCanvasElement,
  size: Size,
  unitToVideo: Mat3,
  outline: readonly Vec2[],
  plan: CutPlan,
  style: CutStyle = {},
  caption = '',
): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D indisponible');
  ctx.drawImage(source, 0, 0, size.w, size.h);
  const px = Math.min(size.w, size.h) / 390;
  drawCuts(ctx, unitToVideo, outline, plan, px, style);
  if (caption) {
    ctx.font = `800 ${22 * px}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = Math.min(size.w - 24 * px, ctx.measureText(caption).width + 40 * px);
    ctx.beginPath();
    ctx.roundRect((size.w - w) / 2, size.h - 78 * px, w, 50 * px, 25 * px);
    ctx.fillStyle = 'rgba(20, 17, 18, 0.78)';
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(caption, size.w / 2, size.h - 53 * px, w - 24 * px);
  }
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
  releaseCanvas(canvas);
  if (!blob) throw new Error('La photo n’a pas pu être créée');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return new File([blob], `parts-egales-${stamp}.jpg`, { type: 'image/jpeg' });
}

export type ShareOutcome = 'shared' | 'cancelled' | 'unavailable' | 'needs-gesture';

export async function sharePhoto(file: File): Promise<ShareOutcome> {
  if (typeof navigator.share !== 'function' || !navigator.canShare?.({ files: [file] })) return 'unavailable';
  try {
    await navigator.share({ files: [file] });
    return 'shared';
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'AbortError') return 'cancelled';
    // Safari exige un geste récent : on proposera un nouveau bouton.
    return name === 'NotAllowedError' || name === 'InvalidStateError' ? 'needs-gesture' : 'unavailable';
  }
}

export function downloadPhoto(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
