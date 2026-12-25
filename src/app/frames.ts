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

interface Surface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function surface(options: CanvasRenderingContext2DSettings): Surface {
  const canvas = document.createElement('canvas');
  return { canvas, ctx: context(canvas, options) };
}

/**
 * Deux tampons : l'un reçoit la nouvelle image pendant que l'autre, déjà analysé, reste
 * affiché. `commit()` les échange quand les lignes de la nouvelle image sont prêtes : une
 * image figée ou une photo a donc toujours SES lignes, jamais celles de l'image d'avant.
 */
export class FrameGrabber {
  private shown = surface({ alpha: false });
  private next = surface({ alpha: false });
  /** Image réduite pour l'analyse, gardée en mémoire centrale pour une lecture rapide. */
  private readonly reduced = surface({ willReadFrequently: true });

  /** Image affichée, à pleine résolution. */
  get buffer(): HTMLCanvasElement {
    return this.shown.canvas;
  }
  get small(): HTMLCanvasElement {
    return this.reduced.canvas;
  }
  get video(): Size {
    return { w: this.buffer.width, h: this.buffer.height };
  }

  /** Copie l'image courante de la vidéo dans le tampon caché. Faux si elle n'est pas prête. */
  capture(video: HTMLVideoElement): boolean {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h || video.readyState < 2) return false;
    const { canvas, ctx } = this.next;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    return true;
  }

  /** La dernière image capturée devient l'image affichée. */
  commit(): void {
    [this.shown, this.next] = [this.next, this.shown];
  }

  /** Réduit une image à la taille d'analyse et en lit les pixels. */
  private reduce(source: HTMLCanvasElement, shortSide: number): Grab {
    const size = analysisSize({ w: source.width, h: source.height }, shortSide);
    const { canvas, ctx } = this.reduced;
    if (canvas.width !== size.w || canvas.height !== size.h) {
      canvas.width = size.w;
      canvas.height = size.h;
    }
    ctx.drawImage(source, 0, 0, size.w, size.h);
    return { size, rgba: ctx.getImageData(0, 0, size.w, size.h).data.buffer as ArrayBuffer };
  }

  /** Image capturée, pas encore affichée. */
  shrinkNext(shortSide: number): Grab {
    return this.reduce(this.next.canvas, shortSide);
  }

  /** Image affichée (ou une autre image donnée). */
  shrink(shortSide: number, source = this.buffer): Grab {
    return this.reduce(source, shortSide);
  }

  /** Copie indépendante de l'image affichée (référence, image figée). */
  snapshot(): HTMLCanvasElement {
    return copyCanvas(this.buffer);
  }
}

export function copyCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = source.width;
  c.height = source.height;
  context(c, { alpha: false }).drawImage(source, 0, 0);
  return c;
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
