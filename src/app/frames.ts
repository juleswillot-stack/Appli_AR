/**
 * Capture des images de la vidéo.
 *
 * L'image affichée est TOUJOURS celle qui a servi au calcul : on copie la vidéo dans un
 * tampon, on analyse ce tampon, puis on dessine ce même tampon avec ses lignes. La vidéo
 * peut avancer entre-temps sans créer de décalage.
 */
import { analysisSize, type Size } from '../coords';

export interface Grab {
  /** Taille de l'image d'analyse. */
  size: Size;
  rgba: ArrayBuffer;
}

function context(canvas: HTMLCanvasElement, options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', options);
  if (!ctx) throw new Error('Canvas 2D indisponible');
  return ctx;
}

export class FrameGrabber {
  /** Copie de l'image vidéo en cours, à pleine résolution. */
  readonly buffer = document.createElement('canvas');
  private readonly bufferCtx = context(this.buffer, { alpha: false });
  /** Image réduite pour l'analyse, gardée en mémoire centrale pour une lecture rapide. */
  readonly small = document.createElement('canvas');
  private readonly smallCtx = context(this.small, { willReadFrequently: true });

  get video(): Size {
    return { w: this.buffer.width, h: this.buffer.height };
  }

  /** Copie l'image courante de la vidéo. Faux si elle n'est pas prête. */
  capture(video: HTMLVideoElement): boolean {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h || video.readyState < 2) return false;
    if (this.buffer.width !== w || this.buffer.height !== h) {
      this.buffer.width = w;
      this.buffer.height = h;
    }
    this.bufferCtx.drawImage(video, 0, 0, w, h);
    return true;
  }

  /** Réduit le tampon à la taille d'analyse et en lit les pixels. */
  shrink(shortSide: number): Grab {
    const size = analysisSize(this.video, shortSide);
    if (this.small.width !== size.w || this.small.height !== size.h) {
      this.small.width = size.w;
      this.small.height = size.h;
    }
    this.smallCtx.drawImage(this.buffer, 0, 0, size.w, size.h);
    return { size, rgba: this.smallCtx.getImageData(0, 0, size.w, size.h).data.buffer as ArrayBuffer };
  }

  /** Copie indépendante du tampon (image de référence, image figée). */
  snapshot(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = this.buffer.width;
    c.height = this.buffer.height;
    context(c, { alpha: false }).drawImage(this.buffer, 0, 0);
    return c;
  }
}

/** iOS limite la mémoire totale des canevas : on la rend tout de suite. */
export function releaseCanvas(c: HTMLCanvasElement | null): void {
  if (c) c.width = c.height = 0;
}

/**
 * Appelle `onFrame` à chaque nouvelle image de la vidéo. Utilise requestVideoFrameCallback,
 * et passe à requestAnimationFrame s'il manque ou s'il ne se déclenche pas.
 */
export function videoClock(video: HTMLVideoElement, onFrame: () => void): () => void {
  let stopped = false;
  let lastCall = performance.now();
  let lastTime = -1;
  let fallback = !('requestVideoFrameCallback' in HTMLVideoElement.prototype);

  const byVideo = (): void => {
    if (stopped || fallback) return;
    lastCall = performance.now();
    onFrame();
    video.requestVideoFrameCallback(byVideo);
  };
  const byScreen = (): void => {
    if (stopped) return;
    if (!fallback) {
      const silent = performance.now() - lastCall > 700;
      if (silent && !document.hidden && !video.paused && video.currentTime !== lastTime && lastTime >= 0) {
        fallback = true;
      }
      lastTime = video.currentTime;
      if (!silent) lastTime = -1;
    } else if (video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      onFrame();
    }
    requestAnimationFrame(byScreen);
  };
  if (!fallback) video.requestVideoFrameCallback(byVideo);
  requestAnimationFrame(byScreen);
  return () => {
    stopped = true;
  };
}
