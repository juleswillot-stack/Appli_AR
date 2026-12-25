/** Dessin des lignes, des numéros et des poignées. `px` = taille d'un pixel CSS sur la cible. */
import type { CutPlan } from '../geometry/cuts';
import { apply, polygonArea, projectiveW, type Mat3, type Vec2 } from '../geometry/mat3';
import { unitOutline, type PlateKind } from '../geometry/plate';

type Ctx = CanvasRenderingContext2D;

const DARK = 'rgba(20, 10, 8, 0.82)';
const LIGHT = '#ffffff';
const ACCENT = '#f0b13c';
const FONT = "ui-rounded, 'SF Pro Rounded', system-ui, -apple-system, sans-serif";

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

function polyline(points: readonly Vec2[], close: boolean): Path2D {
  const path = new Path2D();
  points.forEach((p, i) => (i === 0 ? path.moveTo(p.x, p.y) : path.lineTo(p.x, p.y)));
  if (close) path.closePath();
  return path;
}

const visible = (m: Mat3, pts: readonly Vec2[]): boolean => pts.every((p) => projectiveW(m, p) > 0);

/** `m` : repère unité du plat → cible. */
export function drawCuts(ctx: Ctx, m: Mat3, kind: PlateKind, plan: CutPlan, px: number): void {
  const outline = unitOutline(kind);
  if (!visible(m, outline)) return;
  const edge = outline.map((p) => apply(m, p));
  stroke(ctx, polyline(edge, true), 2, px);

  const cuts = new Path2D();
  for (const { a, b } of plan.lines) {
    const p = apply(m, a);
    const q = apply(m, b);
    cuts.moveTo(p.x, p.y);
    cuts.lineTo(q.x, q.y);
  }
  stroke(ctx, cuts, 3.4, px);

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
    ctx.fillStyle = DARK;
    ctx.fill();
    ctx.lineWidth = 1.5 * px;
    ctx.strokeStyle = LIGHT;
    ctx.stroke();
    ctx.fillStyle = LIGHT;
    ctx.fillText(String(i + 1), p.x, p.y + r * 0.06);
  });
}

export interface HandleMark {
  pos: Vec2;
  icon: 'edge' | 'move' | 'scale';
  active: boolean;
}

/** Contour en cours de correction, avec ses poignées. */
export function drawEditor(ctx: Ctx, m: Mat3, kind: PlateKind, marks: readonly HandleMark[], px: number): void {
  const outline = unitOutline(kind);
  if (visible(m, outline)) stroke(ctx, polyline(outline.map((p) => apply(m, p)), true), 3.4, px, ACCENT);
  for (const { pos, icon, active } of marks) {
    const r = (icon === 'edge' ? 13 : 19) * px * (active ? 1.25 : 1);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, r, 0, 2 * Math.PI);
    ctx.fillStyle = icon === 'edge' || active ? ACCENT : DARK;
    ctx.fill();
    ctx.lineWidth = 3 * px;
    ctx.strokeStyle = icon === 'edge' ? DARK : LIGHT;
    ctx.stroke();
    if (icon === 'edge') continue;
    const k = r * 0.52;
    const h = r * 0.2;
    const arrows = new Path2D();
    // Quatre flèches droites (déplacer) ou une double flèche en diagonale (agrandir).
    const dirs = icon === 'move' ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : [[0.72, 0.72], [-0.72, -0.72]];
    for (const [dx, dy] of dirs as [number, number][]) {
      const tip = { x: pos.x + dx * k, y: pos.y + dy * k };
      arrows.moveTo(pos.x, pos.y);
      arrows.lineTo(tip.x, tip.y);
      for (const s of [1, -1]) {
        arrows.moveTo(tip.x, tip.y);
        arrows.lineTo(tip.x - dx * h * 1.3 - dy * h * s, tip.y - dy * h * 1.3 + dx * h * s);
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.2 * px;
    ctx.strokeStyle = active ? '#1b1210' : LIGHT;
    ctx.stroke(arrows);
  }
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
