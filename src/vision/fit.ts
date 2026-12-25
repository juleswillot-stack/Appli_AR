/** Du masque de segmentation à une forme géométrique dans le plan redressé. */
import type { CV } from './cv';
import { scoped } from './cv';
import {
  apply,
  clipConvex,
  dist,
  polygonArea,
  pointInPolygon,
  type Mat3,
  type Vec2,
} from '../geometry/mat3';
import {
  unitOutline,
  unitToRectified,
  type PlateKind,
  type RectShape,
  type RoundShape,
} from '../geometry/plate';

export interface MaskContour {
  /** Enveloppe convexe, en pixels de l'image d'analyse. */
  hull: Vec2[];
  /** Part de l'image occupée. */
  areaRatio: number;
  /** Aire du contour / aire de son enveloppe convexe (1 = forme pleine et convexe). */
  solidity: number;
}

/**
 * Nettoie le masque et renvoie le contour contenant le point touché, ou `null` si la
 * segmentation est incohérente (trop petite, presque toute l'image, déchiquetée…).
 */
export function contourFromMask(
  cv: CV,
  mask: Uint8Array,
  w: number,
  h: number,
  touch: Vec2,
): MaskContour | null {
  return scoped((keep) => {
    const m = keep(new cv.Mat(h, w, cv.CV_8UC1));
    m.data.set(mask);
    const k = Math.max(3, Math.round(Math.min(w, h) / 80) * 2 + 1);
    const kernel = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k)));
    // Ouverture : supprime les filaments (couvert, doigt). Fermeture : bouche les trous.
    cv.morphologyEx(m, m, cv.MORPH_OPEN, kernel);
    cv.morphologyEx(m, m, cv.MORPH_CLOSE, kernel);
    const contours = keep(new cv.MatVector());
    const hierarchy = keep(new cv.Mat());
    cv.findContours(m, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);

    let best = -1;
    let bestArea = 0;
    let bestInside = false;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const area = cv.contourArea(c);
      const inside = cv.pointPolygonTest(c, touch, true) >= -k;
      c.delete();
      if ((inside && !bestInside) || (inside === bestInside && area > bestArea)) {
        best = i;
        bestArea = area;
        bestInside = inside;
      }
    }
    if (best < 0 || !bestInside) return null;

    const contour = keep(contours.get(best));
    const hullMat = keep(new cv.Mat());
    cv.convexHull(contour, hullMat);
    const d = hullMat.data32S;
    const hull: Vec2[] = [];
    for (let i = 0; i < hullMat.rows; i++) hull.push({ x: d[i * 2]!, y: d[i * 2 + 1]! });
    if (hull.length < 5) return null;
    const areaRatio = bestArea / (w * h);
    const solidity = bestArea / Math.max(1, polygonArea(hull));
    if (areaRatio < 0.01 || areaRatio > 0.93 || solidity < 0.75) return null;
    return { hull, areaRatio, solidity };
  });
}

/** Points régulièrement espacés le long d'un polygone (l'enveloppe convexe ne l'est pas). */
export function resample(poly: readonly Vec2[], n: number): Vec2[] {
  const lengths = poly.map((p, i) => dist(p, poly[(i + 1) % poly.length]!));
  const total = lengths.reduce((a, b) => a + b, 0);
  const out: Vec2[] = [];
  let seg = 0;
  let before = 0;
  for (let i = 0; i < n; i++) {
    const target = (i / n) * total;
    while (seg < poly.length - 1 && before + lengths[seg]! < target) before += lengths[seg++]!;
    const a = poly[seg]!;
    const b = poly[(seg + 1) % poly.length]!;
    const t = lengths[seg]! > 0 ? (target - before) / lengths[seg]! : 0;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

/** Points du contour utilisables : ceux collés au bord de l'image sont tronqués. */
export function usableContour(hull: readonly Vec2[], w: number, h: number, n = 240): Vec2[] {
  const margin = Math.max(2, Math.min(w, h) * 0.006);
  return resample(hull, n).filter(
    (p) => p.x > margin && p.y > margin && p.x < w - 1 - margin && p.y < h - 1 - margin,
  );
}

function ellipseOf(cv: CV, pts: readonly Vec2[]): RoundShape {
  return scoped((keep) => {
    const m = keep(new cv.Mat(pts.length, 1, cv.CV_32FC2));
    m.data32F.set(pts.flatMap((p) => [p.x, p.y]));
    const e = cv.fitEllipse(m);
    const a = (e.angle * Math.PI) / 180;
    const { width, height } = e.size;
    return {
      kind: 'round' as const,
      center: { x: e.center.x, y: e.center.y },
      u: { x: (Math.cos(a) * width) / 2, y: (Math.sin(a) * width) / 2 },
      v: { x: (-Math.sin(a) * height) / 2, y: (Math.cos(a) * height) / 2 },
    };
  });
}

/** Écart relatif d'un point au bord de l'ellipse (0 = dessus, 0,05 = 5 % du rayon). */
function radialError(s: RoundShape, p: Vec2): number {
  const det = s.u.x * s.v.y - s.u.y * s.v.x;
  const dx = p.x - s.center.x;
  const dy = p.y - s.center.y;
  const a = (dx * s.v.y - dy * s.v.x) / det;
  const b = (s.u.x * dy - s.u.y * dx) / det;
  return Math.hypot(a, b) - 1;
}

/** Ellipse robuste : on écarte les bosses (croûte, manche, doigt) et on recommence. */
export function fitRound(cv: CV, pts: readonly Vec2[]): RoundShape | null {
  if (pts.length < 12) return null;
  let kept = [...pts];
  let shape = ellipseOf(cv, kept);
  for (let i = 0; i < 4; i++) {
    const errors = kept.map((p) => Math.abs(radialError(shape, p)));
    const median = [...errors].sort((a, b) => a - b)[errors.length >> 1]!;
    const limit = Math.max(0.012, 3 * median);
    const next = kept.filter((_, k) => errors[k]! <= limit);
    if (next.length === kept.length || next.length < Math.max(12, pts.length * 0.5)) break;
    kept = next;
    shape = ellipseOf(cv, kept);
  }
  const lu = Math.hypot(shape.u.x, shape.u.y);
  const lv = Math.hypot(shape.v.x, shape.v.y);
  const ok = [shape.center.x, shape.center.y, lu, lv].every(Number.isFinite);
  return ok && Math.min(lu, lv) > 4 && Math.max(lu, lv) / Math.min(lu, lv) < 4 ? shape : null;
}

interface Line {
  p: Vec2;
  d: Vec2;
}

function fitLine(pts: readonly Vec2[]): Line {
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const my = pts.reduce((s, p) => s + p.y, 0) / n;
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (const p of pts) {
    xx += (p.x - mx) ** 2;
    xy += (p.x - mx) * (p.y - my);
    yy += (p.y - my) ** 2;
  }
  const t = 0.5 * Math.atan2(2 * xy, xx - yy);
  return { p: { x: mx, y: my }, d: { x: Math.cos(t), y: Math.sin(t) } };
}

function intersect(a: Line, b: Line): Vec2 | null {
  const det = a.d.x * b.d.y - a.d.y * b.d.x;
  if (Math.abs(det) < 1e-6) return null;
  const t = ((b.p.x - a.p.x) * b.d.y - (b.p.y - a.p.y) * b.d.x) / det;
  return { x: a.p.x + a.d.x * t, y: a.p.y + a.d.y * t };
}

/** Quadrilatère : rectangle minimal, puis chaque côté est ajusté sur ses propres points. */
export function fitRect(cv: CV, pts: readonly Vec2[]): RectShape | null {
  if (pts.length < 12) return null;
  const box = scoped((keep) => {
    const m = keep(new cv.Mat(pts.length, 1, cv.CV_32FC2));
    m.data32F.set(pts.flatMap((p) => [p.x, p.y]));
    return cv.minAreaRect(m);
  });
  const a = (box.angle * Math.PI) / 180;
  const ux = { x: (Math.cos(a) * box.size.width) / 2, y: (Math.sin(a) * box.size.width) / 2 };
  const uy = { x: (-Math.sin(a) * box.size.height) / 2, y: (Math.cos(a) * box.size.height) / 2 };
  const at = (i: number, j: number): Vec2 => ({
    x: box.center.x + i * ux.x + j * uy.x,
    y: box.center.y + i * ux.y + j * uy.y,
  });
  let corners: Vec2[] = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];

  for (let iter = 0; iter < 4; iter++) {
    const sides: Vec2[][] = [[], [], [], []];
    for (const p of pts) {
      let best = -1;
      let bestD = Infinity;
      let bestAlong = 0;
      for (let i = 0; i < 4; i++) {
        const c = corners[i]!;
        const n = corners[(i + 1) % 4]!;
        const len = dist(c, n);
        if (len < 1) return null;
        const dx = (n.x - c.x) / len;
        const dy = (n.y - c.y) / len;
        const along = ((p.x - c.x) * dx + (p.y - c.y) * dy) / len;
        const d = Math.abs((p.x - c.x) * dy - (p.y - c.y) * dx);
        if (d < bestD) {
          bestD = d;
          best = i;
          bestAlong = along;
        }
      }
      // Les coins d'un gâteau sont souvent arrondis : on les ignore. Ce tri vient APRÈS
      // le choix du côté, sinon un point proche d'un coin irait au côté opposé.
      if (bestAlong > 0.15 && bestAlong < 0.85) sides[best]!.push(p);
    }
    const lines = sides.map((side, i) => {
      if (side.length >= 6) return fitLine(side);
      const c = corners[i]!;
      const n = corners[(i + 1) % 4]!;
      return { p: c, d: { x: n.x - c.x, y: n.y - c.y } };
    });
    const next: Vec2[] = [];
    for (let i = 0; i < 4; i++) {
      const p = intersect(lines[(i + 3) % 4]!, lines[i]!);
      if (!p) return null;
      next.push(p);
    }
    corners = next;
  }

  // Ordre stable : (0,0) est le coin le plus en haut à gauche, puis sens horaire.
  const area = corners.reduce((s, p, i) => {
    const q = corners[(i + 1) % 4]!;
    return s + p.x * q.y - q.x * p.y;
  }, 0);
  if (area < 0) corners.reverse();
  let first = 0;
  corners.forEach((p, i) => {
    if (p.x + p.y < corners[first]!.x + corners[first]!.y) first = i;
  });
  const o = [0, 1, 2, 3].map((i) => corners[(first + i) % 4]!) as RectShape['corners'];
  return polygonArea(o) > 100 ? { kind: 'rect', corners: o } : null;
}

/** Intersection sur union de deux polygones convexes. */
export function convexIou(a: readonly Vec2[], b: readonly Vec2[]): number {
  const out = clipConvex(a, b);
  const inter = out.length > 2 ? polygonArea(out) : 0;
  return inter / (polygonArea(a) + polygonArea(b) - inter);
}

export interface FitResult {
  round: RoundShape | null;
  rect: RectShape | null;
  /** Forme qui épouse le mieux le contour. */
  best: PlateKind;
  /** Recouvrement contour / forme retenue. */
  iou: number;
}

/** Ajuste rond ET rectangle dans le plan redressé, et propose le meilleur des deux. */
export function fitShapes(
  cv: CV,
  hull: readonly Vec2[],
  rectify: Mat3,
  w: number,
  h: number,
  touch: Vec2,
): FitResult | null {
  const image = usableContour(hull, w, h);
  // Plus de la moitié du contour hors champ : on ne peut pas deviner le reste.
  if (image.length < 120) return null;
  const pts = image.map((p) => apply(rectify, p));
  const flat = hull.map((p) => apply(rectify, p));
  const target = apply(rectify, touch);
  const score = (s: RoundShape | RectShape | null): number => {
    if (!s) return 0;
    const m = unitToRectified(s);
    const poly = unitOutline(s.kind).map((p) => apply(m, p));
    return pointInPolygon(target, poly) ? convexIou(flat, poly) : 0;
  };
  const round = fitRound(cv, pts);
  const rect = fitRect(cv, pts);
  const sRound = score(round);
  const sRect = score(rect);
  const iou = Math.max(sRound, sRect);
  if (iou < 0.8) return null;
  return { round, rect, best: sRect > sRound ? 'rect' : 'round', iou };
}
