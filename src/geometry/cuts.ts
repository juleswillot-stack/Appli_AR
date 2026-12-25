/**
 * Calcul des lignes de coupe, dans le repère unité du plat (jamais à l'écran).
 *
 * Tout passe par deux descriptions de coupes, qui servent aussi à mesurer un plat déjà coupé :
 * - radial : des rayons partant d'un centre ;
 * - grid   : des rangées, chacune partagée par ses propres lignes.
 */
import { apply, centroid, clipByLine, polygonArea, type Vec2 } from './mat3';
import { rectSize, shapeOutline, unitToRectified, type PlateShape, type RectShape } from './plate';

export const MIN_PARTS = 2;
export const MAX_PARTS = 16;

export interface Segment {
  a: Vec2;
  b: Vec2;
}
export interface RadialCuts {
  kind: 'radial';
  center: Vec2;
  /** Angles croissants ; la part i va de angles[i] à angles[i + 1]. */
  angles: number[];
}
export interface GridCuts {
  kind: 'grid';
  /** Lignes entre deux rangées, de la gauche (x = 0) vers la droite (x = 1). */
  rows: Segment[];
  /** Pour chaque rangée, ses lignes, du haut (y = 0) vers le bas (y = 1). Partagées si égales. */
  cols: Segment[][];
}
export type Cuts = RadialCuts | GridCuts;

export interface CutPlan {
  cuts: Cuts;
  lines: Segment[];
  /** Position des numéros de parts, dans l'ordre. */
  labels: Vec2[];
  /** Contour de chaque part, dans l'ordre. */
  pieces: Vec2[][];
}
export interface CutOptions {
  parts: number;
  /** Rond ou irrégulier : rotation de la découpe, en radians. */
  rotation: number;
  /** Rectangle : grille a×b ou bandes parallèles. */
  layout: 'grid' | 'strips';
  /** Rectangle : échange lignes et colonnes. */
  quarterTurn: boolean;
  /** Taille relative de chaque part (toutes égales par défaut). */
  weights?: readonly number[];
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

/** Exactement `parts` tailles, dont la somme vaut 1. */
export function normalizeWeights(parts: number, weights?: readonly number[]): number[] {
  const w = Array.from({ length: parts }, (_, i) => Math.max(0.01, weights?.[i] ?? 1));
  const total = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / total);
}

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

// ------------------------------------------------------------------ Coupes en rayons

const TAU = 2 * Math.PI;
const wrap = (a: number): number => ((a % TAU) + TAU) % TAU;
const ray = (t: number): Vec2 => ({ x: Math.cos(t), y: Math.sin(t) });

/** Point où le rayon d'angle t, parti de c, sort du contour (le plus loin s'il le recoupe). */
export function rayHit(outline: readonly Vec2[], c: Vec2, t: number): Vec2 {
  const d = ray(t);
  let best = 0;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]!;
    const q = outline[(i + 1) % outline.length]!;
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const det = ex * d.y - ey * d.x;
    if (Math.abs(det) < 1e-12) continue;
    const s = (ex * (p.y - c.y) - ey * (p.x - c.x)) / det;
    const k = (d.x * (p.y - c.y) - d.y * (p.x - c.x)) / det;
    if (k >= -1e-9 && k <= 1 + 1e-9 && s > best) best = s;
  }
  return { x: c.x + d.x * best, y: c.y + d.y * best };
}

/** Bord vu du centre, trié par angle croissant à partir de `from`. */
function fan(outline: readonly Vec2[], c: Vec2, from: number): { t: number; p: Vec2 }[] {
  return outline
    .map((p) => ({ t: wrap(Math.atan2(p.y - c.y, p.x - c.x) - from), p }))
    .filter((v) => v.t > 1e-9 && v.t < TAU - 1e-9)
    .sort((a, b) => a.t - b.t);
}

/**
 * Angles des rayons qui donnent à chaque part l'aire voulue. Le long d'un côté du contour,
 * l'aire balayée est proportionnelle à la longueur parcourue : le calcul est exact.
 */
export function radialAngles(outline: readonly Vec2[], center: Vec2, weights: readonly number[], rotation: number): number[] {
  const start = rayHit(outline, center, rotation);
  const pts = [start, ...fan(outline, center, rotation).map((v) => v.p), start];
  const tri = (a: Vec2, b: Vec2): number =>
    ((a.x - center.x) * (b.y - center.y) - (a.y - center.y) * (b.x - center.x)) / 2;
  const areas = pts.slice(1).map((p, i) => Math.max(0, tri(pts[i]!, p)));
  const total = areas.reduce((a, b) => a + b, 0);
  const angles = [rotation];
  let seg = 0;
  let before = 0;
  let target = 0;
  for (const w of weights.slice(0, -1)) {
    target += w * total;
    while (seg < areas.length - 1 && before + areas[seg]! < target) before += areas[seg++]!;
    const k = areas[seg]! > 0 ? (target - before) / areas[seg]! : 0;
    const a = pts[seg]!;
    const b = pts[seg + 1]!;
    const p = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    angles.push(rotation + wrap(Math.atan2(p.y - center.y, p.x - center.x) - rotation));
  }
  return angles;
}

// ------------------------------------------------------------------ Coupes en rangées

/** Rangées et lignes d'un rectangle, chaque part ayant l'aire voulue. */
export function gridCuts(cols: number, rows: number, weights: readonly number[]): GridCuts {
  const row = (j: number): number[] => weights.slice(j * cols, (j + 1) * cols) as number[];
  const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
  const out: GridCuts = { kind: 'grid', rows: [], cols: [] };
  let y = 0;
  let shared: { key: string; lines: Segment[] } = { key: '-', lines: [] };
  for (let j = 0; j < rows; j++) {
    const w = row(j);
    const total = sum(w);
    if (j > 0) out.rows.push({ a: { x: 0, y }, b: { x: 1, y } });
    y += total;
    let x = 0;
    const lines = w.slice(0, -1).map((v) => {
      x += v / total;
      return { a: { x, y: 0 }, b: { x, y: 1 } };
    });
    // Mêmes proportions que la rangée du dessus : un seul coup de couteau pour les deux.
    const key = lines.map((l) => l.a.x.toFixed(6)).join();
    if (shared.key !== key) shared = { key, lines };
    out.cols.push(shared.lines);
  }
  return out;
}

const SQUARE: Vec2[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

function crossing(p: Segment, q: Segment): Vec2 {
  const dx = p.b.x - p.a.x;
  const dy = p.b.y - p.a.y;
  const ex = q.b.x - q.a.x;
  const ey = q.b.y - q.a.y;
  const t = ((q.a.x - p.a.x) * ey - (q.a.y - p.a.y) * ex) / (dx * ey - dy * ex);
  return { x: p.a.x + dx * t, y: p.a.y + dy * t };
}

const TOP: Segment = { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } };
const BOTTOM: Segment = { a: { x: 0, y: 1 }, b: { x: 1, y: 1 } };

// ------------------------------------------------------------------ Parts et lignes

/** Contour de chaque part, dans le repère unité. */
export function piecesOf(cuts: Cuts, outline: readonly Vec2[]): Vec2[][] {
  if (cuts.kind === 'radial') {
    const { center, angles } = cuts;
    return angles.map((from, i) => {
      const next = angles[(i + 1) % angles.length]!;
      const span = wrap(next - from) || TAU;
      return [
        center, rayHit(outline, center, from),
        ...fan(outline, center, from).filter((v) => v.t < span - 1e-9).map((v) => v.p),
        rayHit(outline, center, next),
      ];
    });
  }
  const out: Vec2[][] = [];
  cuts.cols.forEach((cols, j) => {
    let band = SQUARE;
    const above = cuts.rows[j - 1];
    const below = cuts.rows[j];
    if (above) band = clipByLine(band, above.a, above.b, { x: 0.5, y: 9 });
    if (below) band = clipByLine(band, below.a, below.b, { x: 0.5, y: -9 });
    for (let i = 0; i <= cols.length; i++) {
      let piece = band;
      const left = cols[i - 1];
      const right = cols[i];
      if (left) piece = clipByLine(piece, left.a, left.b, { x: 9, y: 0.5 });
      if (right) piece = clipByLine(piece, right.a, right.b, { x: -9, y: 0.5 });
      out.push(piece);
    }
  });
  return out;
}

/** Traits à dessiner : un par coup de couteau. */
export function linesOf(cuts: Cuts, outline: readonly Vec2[]): Segment[] {
  if (cuts.kind === 'radial') {
    return cuts.angles.map((t) => ({ a: cuts.center, b: rayHit(outline, cuts.center, t) }));
  }
  const out: Segment[] = [...cuts.rows];
  for (let j = 0; j < cuts.cols.length; ) {
    let end = j;
    while (end + 1 < cuts.cols.length && cuts.cols[end + 1] === cuts.cols[j]) end++;
    const top = cuts.rows[j - 1] ?? TOP;
    const bottom = cuts.rows[end] ?? BOTTOM;
    for (const l of cuts.cols[j]!) out.push({ a: crossing(l, top), b: crossing(l, bottom) });
    j = end + 1;
  }
  return out;
}

/** Plus les parts sont fines, plus le numéro s'éloigne du centre. */
const labelRadius = (share: number): number => (share >= 0.24 ? 0.55 : share >= 0.11 ? 0.66 : 0.76);

export function describeCuts(cuts: Cuts, outline: readonly Vec2[]): CutPlan {
  const pieces = piecesOf(cuts, outline);
  const labels =
    cuts.kind === 'radial'
      ? cuts.angles.map((from, i) => {
          const span = wrap(cuts.angles[(i + 1) % cuts.angles.length]! - from) || TAU;
          const edge = rayHit(outline, cuts.center, from + span / 2);
          const r = labelRadius(span / TAU);
          return { x: cuts.center.x + (edge.x - cuts.center.x) * r, y: cuts.center.y + (edge.y - cuts.center.y) * r };
        })
      : pieces.map((p) => centroid(p));
  return { cuts, lines: linesOf(cuts, outline), labels, pieces };
}

export function rectLayout(shape: RectShape, o: CutOptions): { cols: number; rows: number } {
  const { w, h } = rectSize(shape);
  const { cols, rows } = gridFactors(o.parts, w, h, o.layout);
  return o.quarterTurn ? { cols: rows, rows: cols } : { cols, rows };
}

export function planCuts(shape: PlateShape, o: CutOptions): CutPlan {
  const parts = clampParts(o.parts);
  const weights = normalizeWeights(parts, o.weights);
  const outline = shapeOutline(shape);
  if (shape.kind === 'rect') {
    const { cols, rows } = rectLayout(shape, { ...o, parts });
    return describeCuts(gridCuts(cols, rows, weights), outline);
  }
  if (shape.kind === 'free') {
    const center = centroid(outline);
    return describeCuts({ kind: 'radial', center, angles: radialAngles(outline, center, weights, o.rotation) }, outline);
  }
  // Rond : l'angle est proportionnel à l'aire, sans passer par le polygone du contour.
  let turn = 0;
  const angles = weights.map((w) => {
    const t = o.rotation + turn * TAU;
    turn += w;
    return t;
  });
  const plan = describeCuts({ kind: 'radial', center: { x: 0, y: 0 }, angles }, outline);
  plan.lines = angles.map((t) => ({ a: { x: 0, y: 0 }, b: ray(t) }));
  return plan;
}

// ------------------------------------------------------------------ Mesure

/** Part de chaque morceau dans l'aire totale, mesurée vue du dessus. La somme vaut 1. */
export function shares(shape: PlateShape, pieces: readonly (readonly Vec2[])[]): number[] {
  const m = unitToRectified(shape);
  const areas = pieces.map((p) => polygonArea(p.map((q) => apply(m, q))));
  const total = areas.reduce((a, b) => a + b, 0);
  return areas.map((a) => a / total);
}

/** Écart de chaque part à la taille voulue (0,05 = 5 % trop grande), et écart total. */
export function deviations(measured: readonly number[], weights: readonly number[]): { each: number[]; spread: number } {
  const each = measured.map((s, i) => s / weights[i]! - 1);
  return { each, spread: Math.max(...each) - Math.min(...each) };
}

/** Répartit un poids en grammes entiers dont la somme est exactement le total. */
export function splitWeight(total: number, share: readonly number[]): number[] {
  const exact = share.map((s) => s * total);
  const out = exact.map(Math.floor);
  const order = exact.map((v, i) => ({ i, rest: v - Math.floor(v) })).sort((a, b) => b.rest - a.rest);
  let left = Math.round(total) - out.reduce((a, b) => a + b, 0);
  for (const { i } of order) if (left-- > 0) out[i]!++;
  return out;
}
