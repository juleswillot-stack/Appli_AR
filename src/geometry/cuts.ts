/** Calcul des lignes de coupe, dans le repère unité du plat (jamais à l'écran). */
import type { PlateShape, RectShape } from './plate';
import { rectSize } from './plate';
import type { Vec2 } from './mat3';

export const MIN_PARTS = 2;
export const MAX_PARTS = 16;

export interface Segment {
  a: Vec2;
  b: Vec2;
}
export interface CutPlan {
  lines: Segment[];
  /** Position des numéros de parts, dans l'ordre. */
  labels: Vec2[];
}
export interface CutOptions {
  parts: number;
  /** Rond : rotation de la découpe, en radians. */
  rotation: number;
  /** Rectangle : grille a×b ou bandes parallèles. */
  layout: 'grid' | 'strips';
  /** Rectangle : échange lignes et colonnes. */
  quarterTurn: boolean;
}

export const clampParts = (n: number): number =>
  Math.min(MAX_PARTS, Math.max(MIN_PARTS, Math.round(n)));

export function isPrime(n: number): boolean {
  if (n < 2) return false;
  for (let i = 2; i * i <= n; i++) if (n % i === 0) return false;
  return true;
}

/** Une grille n'a de sens que si N n'est pas premier. */
export const gridAvailable = (parts: number): boolean => !isPrime(parts);

/**
 * Nombre de colonnes (le long de w) et de lignes (le long de h).
 * Grille : les facteurs qui donnent les parts les plus proches du carré.
 * Bandes (ou N premier) : N bandes parallèles au petit côté.
 */
export function gridFactors(
  parts: number,
  w: number,
  h: number,
  layout: CutOptions['layout'],
): { cols: number; rows: number } {
  if (layout === 'strips' || !gridAvailable(parts)) {
    return w >= h ? { cols: parts, rows: 1 } : { cols: 1, rows: parts };
  }
  let best = { cols: parts, rows: 1 };
  let bestScore = Infinity;
  for (let cols = 1; cols <= parts; cols++) {
    if (parts % cols !== 0) continue;
    const rows = parts / cols;
    const score = Math.abs(Math.log(w / cols / (h / rows)));
    if (score < bestScore - 1e-9) {
      bestScore = score;
      best = { cols, rows };
    }
  }
  return best;
}

export function roundCuts(parts: number, rotation: number): CutPlan {
  const lines: Segment[] = [];
  const labels: Vec2[] = [];
  // Plus les parts sont fines, plus le numéro s'éloigne du centre.
  const r = parts <= 4 ? 0.55 : parts <= 9 ? 0.66 : 0.76;
  for (let i = 0; i < parts; i++) {
    const t = rotation + (i * 2 * Math.PI) / parts;
    const mid = t + Math.PI / parts;
    lines.push({ a: { x: 0, y: 0 }, b: { x: Math.cos(t), y: Math.sin(t) } });
    labels.push({ x: r * Math.cos(mid), y: r * Math.sin(mid) });
  }
  return { lines, labels };
}

export function rectCuts(cols: number, rows: number): CutPlan {
  const lines: Segment[] = [];
  const labels: Vec2[] = [];
  for (let i = 1; i < cols; i++) lines.push({ a: { x: i / cols, y: 0 }, b: { x: i / cols, y: 1 } });
  for (let j = 1; j < rows; j++) lines.push({ a: { x: 0, y: j / rows }, b: { x: 1, y: j / rows } });
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) labels.push({ x: (i + 0.5) / cols, y: (j + 0.5) / rows });
  }
  return { lines, labels };
}

export function rectLayout(shape: RectShape, o: CutOptions): { cols: number; rows: number } {
  const { w, h } = rectSize(shape);
  const { cols, rows } = gridFactors(o.parts, w, h, o.layout);
  return o.quarterTurn ? { cols: rows, rows: cols } : { cols, rows };
}

export function planCuts(shape: PlateShape, o: CutOptions): CutPlan {
  const parts = clampParts(o.parts);
  if (shape.kind === 'round') return roundCuts(parts, o.rotation);
  const { cols, rows } = rectLayout(shape, { ...o, parts });
  return rectCuts(cols, rows);
}
