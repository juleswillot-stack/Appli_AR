/** Dessin des lignes, des numéros et des poignées. `px` = taille d'un pixel CSS sur la cible. */
import type { CutPlan } from '../geometry/cuts';
import { apply, polygonArea, projectiveW, type Mat3, type Vec2 } from '../geometry/mat3';

type Ctx = CanvasRenderingContext2D;

const DARK = 'rgba(12, 10, 10, 0.72)';
const LIGHT = '#ffffff';
const ACCENT = '#ffd24a';
const FONT = 'system-ui, -apple-system, sans-serif';

/** Trait clair avec liseré sombre : visible sur tout fond. */
function stroke(ctx: Ctx, path: Path2D, width: number, px: number, color = LIGHT): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = DARK;
  ctx.lineWidth = (width + 3.2) * px;
  ctx.stroke(path);
  ctx.strokeStyle = color;
  ctx.lineWidth = width * px;
  ctx.stroke(path);
}

/**
 * Traits de coupe : blanc translucide, pour voir le plat dessous, entre deux filets sombres qui le
 * détachent d'un fond clair. Rien de sombre sous le blanc : il ne ferait que cacher le plat.
 */
function strokeCuts(ctx: Ctx, lines: readonly (readonly [Vec2, Vec2])[], px: number): void {
  const width = 2.2 * px;
  const edge = 0.9 * px;
  const light = new Path2D();
  const rails = new Path2D();
  for (const [p, q] of lines) {
    const n = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const dx = (-(q.y - p.y) / n) * ((width + edge) / 2);
    const dy = ((q.x - p.x) / n) * ((width + edge) / 2);
    light.moveTo(p.x, p.y);
    light.lineTo(q.x, q.y);
    for (const s of [1, -1]) {
      rails.moveTo(p.x + dx * s, p.y + dy * s);
      rails.lineTo(q.x + dx * s, q.y + dy * s);
    }
  }
  ctx.lineCap = 'butt';
  ctx.lineWidth = edge;
  ctx.strokeStyle = 'rgba(12, 10, 10, 0.5)';
  ctx.stroke(rails);
  ctx.lineWidth = width;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.stroke(light);
}

function polyline(points: readonly Vec2[], close: boolean): Path2D {
  const path = new Path2D();
  points.forEach((p, i) => (i === 0 ? path.moveTo(p.x, p.y) : path.lineTo(p.x, p.y)));
  if (close) path.closePath();
  return path;
}

const visible = (m: Mat3, pts: readonly Vec2[]): boolean => pts.every((p) => projectiveW(m, p) > 0);

export interface CutStyle {
  /** Une à deux lignes de texte par part (poids, écart). */
  tags?: readonly (readonly string[])[] | null;
  /** Part mise en avant. */
  selected?: number | null;
  /** Traits à confirmer, en pointillés. */
  doubtful?: readonly boolean[] | null;
}

/** `m` : repère unité du plat → cible. */
export function drawCuts(
  ctx: Ctx, m: Mat3, outline: readonly Vec2[], plan: CutPlan, px: number, style: CutStyle = {},
): void {
  if (!visible(m, outline)) return;
  const edge = outline.map((p) => apply(m, p));
  const picked = style.selected != null ? plan.pieces[style.selected] : undefined;
  if (picked) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
    ctx.fill(polyline(picked.map((p) => apply(m, p)), true));
  }
  // Même transparence pour le tour du plat.
  const closed = [...edge, edge[0]!];
  strokeCuts(ctx, edge.map((p, i) => [p, closed[i + 1]!] as const), px * 0.8);

  const cuts: [Vec2, Vec2][] = [];
  const doubtful = new Path2D();
  plan.lines.forEach(({ a, b }, i) => {
    const p = apply(m, a);
    const q = apply(m, b);
    if (!style.doubtful?.[i]) {
      cuts.push([p, q]);
      return;
    }
    doubtful.moveTo(p.x, p.y);
    doubtful.lineTo(q.x, q.y);
  });
  strokeCuts(ctx, cuts, px);
  if (style.doubtful?.some(Boolean)) {
    ctx.setLineDash([9 * px, 9 * px]);
    stroke(ctx, doubtful, 3.4, px, ACCENT);
    ctx.setLineDash([]);
  }

  // La taille des numéros suit celle des parts à l'écran.
  const part = Math.sqrt(polygonArea(edge) / Math.max(1, plan.labels.length));
  const at = plan.labels.map((l) => apply(m, l));
  // Bandes étroites : les numéros rétrécissent plutôt que de se chevaucher.
  const gap = Math.min(...at.slice(1).map((p, i) => Math.hypot(p.x - at[i]!.x, p.y - at[i]!.y)), Infinity);
  const r = Math.max(5 * px, Math.min(18 * px, Math.max(9 * px, part * 0.17), gap * 0.45));
  ctx.font = `800 ${r * 1.15}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  at.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    // Pastille de verre : le plat se voit au travers, le chiffre reste net grâce à son contour sombre.
    ctx.fillStyle = 'rgba(20, 17, 18, 0.24)';
    ctx.fill();
    ctx.lineWidth = 1.2 * px;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.stroke();
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.min(3 * px, r * 0.24);
    ctx.strokeStyle = 'rgba(12, 10, 10, 0.6)';
    ctx.strokeText(String(i + 1), p.x, p.y + r * 0.06);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.fillText(String(i + 1), p.x, p.y + r * 0.06);
  });
  if (style.tags) drawTags(ctx, at, style.tags, r, gap, px);
}

/** Étiquettes sous les numéros. */
function drawTags(ctx: Ctx, at: readonly Vec2[], tags: readonly (readonly string[])[], r: number, gap: number, px: number): void {
  const size = Math.max(9 * px, Math.min(13 * px, r * 0.95));
  ctx.font = `700 ${size}px ${FONT}`;
  const line = size * 1.18;
  at.forEach((p, i) => {
    const text = tags[i] ?? [];
    if (text.length === 0) return;
    const w = Math.max(...text.map((t) => ctx.measureText(t).width)) + size * 0.9;
    const h = line * text.length + size * 0.35;
    // Bandes étroites : une étiquette sur deux passe au-dessus du numéro.
    const up = w > gap && i % 2 === 1;
    const top = up ? p.y - r - 3 * px - h : p.y + r + 3 * px;
    ctx.beginPath();
    ctx.roundRect(p.x - w / 2, top, w, h, Math.min(h / 2, size * 0.7));
    ctx.fillStyle = DARK;
    ctx.fill();
    ctx.lineWidth = px;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.stroke();
    ctx.fillStyle = LIGHT;
    text.forEach((t, k) => ctx.fillText(t, p.x, top + size * 0.2 + line * (k + 0.5)));
  });
}

/** Garnitures repérées, en surbrillance. */
export function drawToppings(ctx: Ctx, masks: readonly HTMLCanvasElement[], x: number, y: number, w: number, h: number): void {
  for (const mask of masks) ctx.drawImage(mask, x, y, w, h);
}

export interface HandleMark {
  pos: Vec2;
  icon: 'edge' | 'move' | 'scale';
  active: boolean;
}

/** Contour en cours de correction, avec ses poignées. */
export function drawEditor(ctx: Ctx, m: Mat3, outline: readonly Vec2[], marks: readonly HandleMark[], px: number): void {
  if (visible(m, outline)) stroke(ctx, polyline(outline.map((p) => apply(m, p)), true), 3.4, px, ACCENT);
  drawHandles(ctx, marks, px);
}

export function drawHandles(ctx: Ctx, marks: readonly HandleMark[], px: number): void {
  for (const { pos, icon, active } of marks) {
    if (icon === 'edge') {
      disc(ctx, pos, 13 * px * (active ? 1.25 : 1), ACCENT, DARK, 3 * px);
      continue;
    }
    // Pendant le geste, le doigt couvre le rond : il s'ouvre en viseur, plus large que le doigt, et
    // laisse voir le point exact.
    if (active && icon === 'move') {
      disc(ctx, pos, 40 * px, 'rgba(255, 255, 255, 0.12)', DARK, 5 * px);
      disc(ctx, pos, 40 * px, null, ACCENT, 2.5 * px);
      const cross = new Path2D();
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        cross.moveTo(pos.x + x * 5 * px, pos.y + y * 5 * px);
        cross.lineTo(pos.x + x * 40 * px, pos.y + y * 40 * px);
      }
      stroke(ctx, cross, 1.6, px, ACCENT);
      continue;
    }
    const r = 24 * px;
    disc(ctx, pos, r, 'rgba(20, 17, 18, 0.5)', active ? ACCENT : 'rgba(255, 255, 255, 0.9)', (active ? 4 : 2) * px);
    const arrows = new Path2D();
    // Quatre flèches droites (déplacer) ou une double flèche en diagonale (agrandir).
    const d = Math.SQRT1_2;
    const dirs = icon === 'move' ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : [[d, d], [-d, -d]];
    const [from, to, head] = icon === 'move' ? [0.2 * r, 0.64 * r, 0.17 * r] : [0, 0.52 * r, 0.26 * r];
    for (const [x, y] of dirs as [number, number][]) {
      const tip = { x: pos.x + x * to, y: pos.y + y * to };
      arrows.moveTo(pos.x + x * from, pos.y + y * from);
      arrows.lineTo(tip.x, tip.y);
      for (const s of [1, -1]) {
        arrows.moveTo(tip.x, tip.y);
        arrows.lineTo(tip.x - (x + y * s) * head, tip.y - (y - x * s) * head);
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.2 * px;
    ctx.strokeStyle = LIGHT;
    ctx.stroke(arrows);
  }
}

function disc(ctx: Ctx, p: Vec2, r: number, fill: string | null, line: string, width: number): void {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.lineWidth = width;
  ctx.strokeStyle = line;
  ctx.stroke();
}

/** Mode debug : contour brut de la segmentation et points suivis. */
export function drawDebug(ctx: Ctx, m: Mat3, hull: readonly Vec2[] | null, points: Float32Array | null, px: number): void {
  if (hull && hull.length > 2) {
    ctx.setLineDash([5 * px, 5 * px]);
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = '#39e0ff';
    ctx.stroke(polyline(hull.map((p) => apply(m, p)), true));
    ctx.setLineDash([]);
  }
  if (points) {
    ctx.fillStyle = '#7dff6a';
    for (let i = 0; i < points.length; i += 2) {
      const p = apply(m, { x: points[i]!, y: points[i + 1]! });
      ctx.fillRect(p.x - 1.5 * px, p.y - 1.5 * px, 3 * px, 3 * px);
    }
  }
}
