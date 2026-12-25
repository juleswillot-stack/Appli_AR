/**
 * TOUTES les conversions de coordonnées passent par ce module.
 *
 * Trois repères :
 * - écran   : pixels CSS, origine en haut à gauche du canevas plein écran ;
 * - vidéo   : pixels de l'image de la caméra (videoWidth × videoHeight) ;
 * - analyse : image réduite envoyée à la vision (petit côté ≈ 480 px).
 *
 * La vidéo est affichée en « cover » : agrandie pour remplir l'écran, centrée, rognée.
 */
import type { Mat3, Vec2 } from './geometry/mat3';
import { invert, scaling } from './geometry/mat3';

export interface Size {
  w: number;
  h: number;
}

/** Tailles possibles du petit côté de l'image d'analyse, de la plus fine à la plus rapide. */
export const ANALYSIS_LEVELS = [480, 400, 320, 256] as const;

/** Taille de l'image d'analyse : petit côté ≈ `shortSide`, dimensions paires. */
export function analysisSize(video: Size, shortSide: number): Size {
  const s = Math.min(1, shortSide / Math.min(video.w, video.h));
  const even = (n: number): number => Math.max(2, Math.round((n * s) / 2) * 2);
  return { w: even(video.w), h: even(video.h) };
}

/** Échelle et décalage de la vidéo « cover » dans l'écran. */
export function coverTransform(video: Size, screen: Size): { scale: number; dx: number; dy: number } {
  const scale = Math.max(screen.w / video.w, screen.h / video.h);
  return {
    scale,
    dx: (screen.w - video.w * scale) / 2,
    dy: (screen.h - video.h * scale) / 2,
  };
}

export function videoToScreen(video: Size, screen: Size): Mat3 {
  const { scale, dx, dy } = coverTransform(video, screen);
  return [scale, 0, dx, 0, scale, dy, 0, 0, 1];
}

export function screenToVideo(video: Size, screen: Size): Mat3 {
  return invert(videoToScreen(video, screen));
}

export function analysisToVideo(analysis: Size, video: Size): Mat3 {
  return scaling(video.w / analysis.w, video.h / analysis.h);
}

export function analysisToScreen(analysis: Size, video: Size, screen: Size): Mat3 {
  const { scale, dx, dy } = coverTransform(video, screen);
  return [(video.w / analysis.w) * scale, 0, dx, 0, (video.h / analysis.h) * scale, dy, 0, 0, 1];
}

export function screenToAnalysis(analysis: Size, video: Size, screen: Size): Mat3 {
  return invert(analysisToScreen(analysis, video, screen));
}

/** Coordonnées normalisées [0,1]², utilisées par MediaPipe. */
export function toNormalized(p: Vec2, size: Size): Vec2 {
  const c = (v: number): number => Math.min(1, Math.max(0, v));
  return { x: c(p.x / size.w), y: c(p.y / size.h) };
}
