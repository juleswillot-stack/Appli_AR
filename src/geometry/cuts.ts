/**
 * Calcul des lignes de coupe, dans le repère unité du plat (jamais à l'écran).
 *
 * Tout passe par deux descriptions de coupes, qui servent aussi à mesurer un plat déjà coupé :
 * - radial : des rayons partant d'un centre ;
 * - grid   : des rangées, chacune partagée par ses propres lignes ;
 * - slices : des tranches en travers d'un plat allongé (pain, bûche), quel que soit son bord.
 */
import { apply, centroid, clipByLine, invert, multiply, polygonArea, type Mat3, type Vec2 } from './mat3';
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
  /**
   * Plat rond déjà entamé : angles[0] passe dans le vide juste avant le premier bord coupé, et `end`
   * juste après le second. Aucun trait à ces deux endroits.
   */
  end?: number;
}
export interface GridCuts {
  kind: 'grid';
  /** Lignes entre deux rangées, de la gauche (x = 0) vers la droite (x = 1). */
  rows: Segment[];
  /** Pour chaque rangée, ses lignes, du haut (y = 0) vers le bas (y = 1). Partagées si égales. */
  cols: Segment[][];
}
export interface SliceCuts {
  kind: 'slices';
  /** Carré unité → repère unité du plat : x suit la longueur, y la largeur, au plus juste. */
  box: Mat3;
  /** Lignes dans ce carré, du haut (y = 0) vers le bas (y = 1), x croissant. */
  lines: Segment[];
}
export type Cuts = RadialCuts | GridCuts | SliceCuts;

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
  /** Irrégulier : toujours partir du milieu, même si le plat est entamé. */
  middle?: boolean;
  /** Rond ou irrégulier : tranches en travers, tournées de cet angle (0 = perpendiculaires à la longueur). */
  slices?: number;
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

/** Pointe d'un plat rond entamé, et directions qui encadrent ce qu'il en reste. */
export interface Opened {
  apex: Vec2;
  from: number;
  end: number;
}
const opened = new WeakMap<readonly number[], Opened | null>();

/**
 * Camembert ou tarte dont il manque des parts, demi-pizza, grosse part : le bord est un arc de cercle
 * autour d'une pointe, fermé par deux bords droits. On coupe alors depuis cette pointe.
 */
export function openedAt(shape: PlateShape): Opened | null {
  if (shape.kind !== 'free') return null;
  let known = opened.get(shape.radii);
  if (known === undefined) opened.set(shape.radii, (known = findOpening(shapeOutline(shape))));
  return known;
}

/** Coupes depuis la pointe : aire balayée d'un bord coupé à l'autre, sans rien compter dans le vide. */
function tipAngles(outline: readonly Vec2[], { apex, from, end }: Opened, weights: readonly number[]): number[] {
  const n = 480;
  const start = from;
  const step = (end - from) / n;
  const area = Array.from({ length: n }, (_, i) => {
    const p = rayHit(outline, apex, start + (i + 0.5) * step);
    return (p.x - apex.x) ** 2 + (p.y - apex.y) ** 2;
  });
  const total = area.reduce((a, b) => a + b, 0);
  const angles = [from];
  let i = 0;
  let before = 0;
  let target = 0;
  for (const w of weights.slice(0, -1)) {
    target += w * total;
    while (i < n - 1 && before + area[i]! < target) before += area[i++]!;
    angles.push(start + (i + (target - before) / Math.max(1e-9, area[i]!)) * step);
  }
  return angles;
}

function findOpening(outline: readonly Vec2[]): Opened | null {
  const n = outline.length;
  let best: (Opened & { error: number }) | null = null;
  for (let i = 0; i < n; i++) {
    const p = outline[i]!;
    // Juste à l'intérieur, pour voir tout le bord.
    const apex = { x: p.x * 0.97, y: p.y * 0.97 };
    const d = outline.map((q) => Math.hypot(q.x - apex.x, q.y - apex.y));
    const R = [...d].sort((a, b) => a - b)[Math.floor(n * 0.7)]!;
    const at = (k: number): number => (i + k) % n;
    const on = (k: number): boolean => Math.abs(d[at(k)]! / R - 1) < 0.13;
    // L'arc : du premier au dernier point à bonne distance, en faisant le tour depuis la pointe.
    let a = 1;
    let b = n - 1;
    while (a < n && !on(a)) a++;
    while (b > a && !on(b)) b--;
    if (b - a < 8) continue;
    let sweep = 0;
    let error = 0;
    let off = 0;
    const dir = (k: number): number => Math.atan2(outline[at(k)]!.y - apex.y, outline[at(k)]!.x - apex.x);
    for (let k = a; k <= b; k++) {
      if (k > a) sweep += dir(k) - dir(k - 1) - TAU * Math.round((dir(k) - dir(k - 1)) / TAU);
      error += (d[at(k)]! / R - 1) ** 2 / (b - a + 1);
      if (!on(k)) off++;
    }
    if (off > (b - a) * 0.06 || sweep < 1.3 || sweep > 5.76) continue;
    // Les deux bords coupés doivent être droits.
    let bend = 0;
    for (const [end, lo, hi] of [[a, 1, a], [b, b + 1, n]] as const) {
      const t = dir(end);
      const lean: number[] = [];
      for (let k = lo; k < hi; k++) {
        const q = outline[at(k)]!;
        const off = ((q.x - apex.x) * Math.sin(t) - (q.y - apex.y) * Math.cos(t)) / R;
        bend = Math.max(bend, Math.abs(off));
        if (d[at(k)]! > 0.15 * R && d[at(k)]! < 0.5 * R) lean.push((Math.abs(off) * R) / d[at(k)]!);
      }
      // Tôt sur le bord, on doit déjà aller vers son bout : sinon ce n'est pas une pointe, mais un bord rond.
      lean.sort((x, y) => x - y);
      if ((lean[lean.length >> 1] ?? 1) > 0.3) bend = 1;
    }
    if (bend > 0.2) continue;
    error = Math.sqrt(error) + 0.3 * bend;
    if (!best || error < best.error) best = { apex, from: dir(a), end: dir(a) + sweep, error };
  }
  if (!best || best.error >= 0.12) return null;
  // Limites prises dans le vide, un peu au-delà des bords coupés : chaque part garde tout son bord.
  const slack = Math.min(0.25, (TAU - (best.end - best.from)) * 0.45);
  return { apex: best.apex, from: best.from - slack, end: best.end + slack };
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

// ------------------------------------------------------------------ Coupes en tranches

/** Direction de la longueur du plat dans le plan redressé, et rapport longueur / largeur. */
export function longAxis(shape: PlateShape): { angle: number; ratio: number } {
  const m = unitToRectified(shape);
  const pts = shapeOutline(shape).map((p) => apply(m, p));
  const c = centroid(pts);
  let xx = 0;
  let xy = 0;
  let yy = 0;
  let area = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    const [ax, ay, bx, by] = [p.x - c.x, p.y - c.y, q.x - c.x, q.y - c.y];
    const k = ax * by - ay * bx;
    area += k;
    xx += k * (ax * ax + ax * bx + bx * bx);
    yy += k * (ay * ay + ay * by + by * by);
    xy += (k * (2 * ax * ay + ax * by + bx * ay + 2 * bx * by)) / 2;
  });
  const s = Math.sign(area) || 1;
  const mean = (s * (xx + yy)) / 2;
  const spread = Math.hypot((xx - yy) / 2, xy);
  let angle = 0.5 * Math.atan2(2 * s * xy, s * (xx - yy));
  // Toujours du haut vers le bas de l'image, ou de gauche à droite : la part 1 est la première.
  if (Math.sin(angle) < -0.2 || (Math.abs(Math.sin(angle)) <= 0.2 && Math.cos(angle) < 0)) angle += Math.PI;
  return { angle, ratio: Math.sqrt((mean + spread) / Math.max(1e-9, mean - spread)) };
}

/** Au-delà, on coupe naturellement en travers. Une pizza ovale reste en dessous. */
export const LONG_RATIO = 1.8;

/** Tranches parallèles, chacune ayant l'aire voulue. */
export function sliceCuts(shape: PlateShape, weights: readonly number[], turn: number): SliceCuts {
  const m = unitToRectified(shape);
  const pts = shapeOutline(shape).map((p) => apply(m, p));
  const t = longAxis(shape).angle + turn;
  const [cos, sin] = [Math.cos(t), Math.sin(t)];
  const along = pts.map((p) => p.x * cos + p.y * sin);
  const across = pts.map((p) => p.y * cos - p.x * sin);
  const [x0, x1, y0, y1] = [Math.min(...along), Math.max(...along), Math.min(...across), Math.max(...across)];
  const [w, h] = [x1 - x0, y1 - y0];
  const flat: Mat3 = [cos * w, -sin * h, cos * x0 - sin * y0, sin * w, cos * h, sin * x0 + cos * y0, 0, 0, 1];
  /** Aire à gauche de x (formule de Green : le trait vertical qui ferme n'y compte pas). */
  const left = (x: number): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const j = (i + 1) % pts.length;
      const [ax, bx] = [along[i]!, along[j]!];
      const [ay, by] = [across[i]! - y0, across[j]! - y0];
      const [cx, dx] = [Math.min(ax, x), Math.min(bx, x)];
      if (cx === dx) continue;
      const at = (v: number): number => ay + ((by - ay) * (v - ax)) / (bx - ax);
      sum += ((at(cx) + at(dx)) / 2) * (dx - cx);
    }
    return Math.abs(sum);
  };
  const total = left(x1);
  let done = 0;
  const lines = weights.slice(0, -1).map((share) => {
    done += share;
    let [lo, hi] = [x0, x1];
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (left(mid) < done * total) lo = mid;
      else hi = mid;
    }
    const x = ((lo + hi) / 2 - x0) / w;
    return { a: { x, y: 0 }, b: { x, y: 1 } };
  });
  return { kind: 'slices', box: multiply(invert(m), flat), lines };
}

/** Traits des tranches dans leur carré, raccourcis au bord du plat. */
export function sliceLines({ box, lines }: SliceCuts, outline: readonly Vec2[]): Segment[] {
  const back = invert(box);
  const edge = outline.map((p) => apply(back, p));
  return lines.map((l) => {
    const dx = l.b.x - l.a.x;
    const dy = l.b.y - l.a.y;
    const side = (p: Vec2): number => (p.x - l.a.x) * dy - (p.y - l.a.y) * dx;
    let lo = Infinity;
    let hi = -Infinity;
    edge.forEach((p, i) => {
      const q = edge[(i + 1) % edge.length]!;
      const [s, e] = [side(p), side(q)];
      if (s > 0 === e > 0) return;
      const k = s / (s - e);
      const x = p.x + (q.x - p.x) * k;
      const y = p.y + (q.y - p.y) * k;
      const t = ((x - l.a.x) * dx + (y - l.a.y) * dy) / (dx * dx + dy * dy);
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    });
    if (!(hi > lo)) return l;
    const at = (t: number): Vec2 => ({ x: l.a.x + dx * t, y: l.a.y + dy * t });
    return { a: at(lo), b: at(hi) };
  });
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
  if (cuts.kind === 'slices') {
    const back = invert(cuts.box);
    const edge = outline.map((p) => apply(back, p));
    return Array.from({ length: cuts.lines.length + 1 }, (_, i) => {
      let piece: Vec2[] = edge;
      const left = cuts.lines[i - 1];
      const right = cuts.lines[i];
      if (left) piece = clipByLine(piece, left.a, left.b, { x: 9, y: 0.5 });
      if (right) piece = clipByLine(piece, right.a, right.b, { x: -9, y: 0.5 });
      return piece.map((p) => apply(cuts.box, p));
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
    const cutting = cuts.end === undefined ? cuts.angles : cuts.angles.slice(1);
    return cutting.map((t) => ({ a: cuts.center, b: rayHit(outline, cuts.center, t) }));
  }
  if (cuts.kind === 'slices') {
    return sliceLines(cuts, outline).map(({ a, b }) => ({ a: apply(cuts.box, a), b: apply(cuts.box, b) }));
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
          const next = cuts.angles[i + 1] ?? cuts.end ?? cuts.angles[0]!;
          const span = wrap(next - from) || TAU;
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
  if (o.slices !== undefined) return describeCuts(sliceCuts(shape, weights, o.slices), outline);
  if (shape.kind === 'free') {
    const open = o.middle ? null : openedAt(shape);
    if (open) {
      const { apex, end } = open;
      return describeCuts({ kind: 'radial', center: apex, angles: tipAngles(outline, open, weights), end }, outline);
    }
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
