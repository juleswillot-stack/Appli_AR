/** Du masque de segmentation à une forme géométrique dans le plan redressé. */
import type { CV } from './cv';
import { scoped } from './cv';
import {
  apply,
  centroid,
  clipConvex,
  dist,
  IDENTITY,
  invert,
  polygonArea,
  pointInPolygon,
  type Mat3,
  type Vec2,
} from '../geometry/mat3';
import {
  unitOutline,
  unitToRectified,
  type FreeShape,
  type PlateKind,
  type RectShape,
  type RoundShape,
} from '../geometry/plate';
import { deviations, openedAt, piecesOf, rayHit } from '../geometry/cuts';

export interface MaskContour {
  /** Enveloppe convexe, en pixels de l'image d'analyse. */
  hull: Vec2[];
  /** Bord exact du masque, creux compris. */
  edge: Vec2[];
  /** Part de l'image occupée. */
  areaRatio: number;
  /** Aire du contour / aire de son enveloppe convexe (1 = forme pleine et convexe). */
  solidity: number;
}

/**
 * Nettoie le masque et renvoie le contour contenant le point touché, ou `null` si la
 * segmentation est incohérente (trop petite, presque toute l'image, déchiquetée…).
 */
export function contourFromMask(cv: CV, mask: Uint8Array, w: number, h: number, touch: Vec2): MaskContour | null {
  const found = readContour(cv, mask, w, h, touch);
  if (!found || found.solidity > 0.94) return found;
  const trimmed = withoutHandle(cv, found.edge, w, h);
  return (trimmed && readContour(cv, trimmed, w, h, touch)) ?? found;
}

/**
 * Couteau ou pelle posé sur le plat et détouré avec lui : une bande étroite et longue qui dépasse.
 * `null` si rien ne dépasse ainsi. Les pointes d'une étoile, courtes ou larges, sont gardées.
 */
function withoutHandle(cv: CV, edge: readonly Vec2[], w: number, h: number): Uint8Array | null {
  return scoped((keep) => {
    const all = fill(edge, w, h);
    const source = keep(new cv.Mat(h, w, cv.CV_8UC1));
    source.data.set(all);
    const size = Math.sqrt(polygonArea(edge));
    const k = Math.round(size * 0.075) * 2 + 1;
    const rest = keep(new cv.Mat());
    cv.morphologyEx(source, rest, cv.MORPH_OPEN, keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k))));
    // Ce que le disque n'a pas pu couvrir : coins, pointes et bandes étroites.
    rest.data.forEach((v, i) => (rest.data[i] = all[i]! && !v ? 255 : 0));
    const parts = keep(new cv.MatVector());
    cv.findContours(rest, parts, keep(new cv.Mat()), cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);
    let cut = false;
    for (let i = 0; i < parts.size(); i++) {
      const c = keep(parts.get(i));
      const area = cv.contourArea(c);
      if (area < 9) continue;
      const box = cv.minAreaRect(c).size;
      const long = Math.max(box.width, box.height);
      if (long < size * 0.28 || area < long * size * 0.02) continue;
      const d = c.data32S;
      const band = fill(Array.from({ length: c.rows }, (_, n) => ({ x: d[n * 2]!, y: d[n * 2 + 1]! })), w, h);
      band.forEach((v, n) => v && (all[n] = 0));
      cut = true;
    }
    return cut ? all : null;
  });
}

/** Remplit un polygone, ligne par ligne. */
export function fill(poly: readonly Vec2[], w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const xs: number[] = [];
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length]!;
      if (a.y > y !== b.y > y) xs.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
    });
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      out.fill(255, y * w + Math.max(0, Math.ceil(xs[k]!)), y * w + Math.min(w, Math.floor(xs[k + 1]!) + 1));
    }
  }
  return out;
}

function readContour(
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
    const e = contour.data32S;
    const edge = Array.from({ length: contour.rows }, (_, i) => ({ x: e[i * 2]!, y: e[i * 2 + 1]! }));
    const areaRatio = bestArea / (w * h);
    const solidity = bestArea / Math.max(1, polygonArea(hull));
    if (areaRatio < 0.01 || areaRatio > 0.93 || solidity < 0.45) return null;
    return { hull, edge, areaRatio, solidity };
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

const FREE_SAMPLES = 240;

/**
 * Vrai bord du plat, dans le plan redressé : un rayon tous les 1,5°, à peine lissé. Là où le
 * plat sort de l'image, le bord est complété par l'ellipse (ou par les rayons voisins).
 */
export function fitFree(
  edge: readonly Vec2[], rectify: Mat3, round: RoundShape | null, w: number, h: number,
): FreeShape | null {
  if (edge.length < 24) return null;
  const poly = resample(edge, 720);
  const flat = poly.map((p) => apply(rectify, p));
  const margin = Math.max(2, Math.min(w, h) * 0.006);
  const cut = poly.map((p) => p.x <= margin || p.y <= margin || p.x >= w - 1 - margin || p.y >= h - 1 - margin);
  const truncated = cut.some(Boolean);
  if (truncated && !round) return null;
  const center = truncated ? round!.center : centroid(flat);
  if (!pointInPolygon(center, flat)) return null;
  const base = round && unitOutline('round', 180).map((p) => apply(unitToRectified(round), p));
  const lengths = Array.from({ length: FREE_SAMPLES }, (_, k) => {
    const t = (k / FREE_SAMPLES) * 2 * Math.PI;
    const hit = rayHit(flat, center, t);
    if (truncated) {
      let near = 0;
      flat.forEach((p, i) => {
        if (dist(p, hit) < dist(flat[near]!, hit)) near = i;
      });
      if (cut[near] && base) return dist(center, rayHit(base, center, t));
    }
    return dist(center, hit);
  });
  const soft = lengths.map((_, k) => {
    const at = (d: number): number => lengths[(k + d + FREE_SAMPLES) % FREE_SAMPLES]!;
    const mean = 0.4 * at(0) + 0.24 * (at(2) + at(-2)) + 0.06 * (at(4) + at(-4));
    // Vrai coin (pointe d'un fromage, d'un triangle) : on ne l'arrondit pas.
    return Math.abs(mean - at(0)) > 0.02 * at(0) ? at(0) : mean;
  });
  const R = soft.reduce((a, b) => a + b, 0) / FREE_SAMPLES;
  if (!(R > 4)) return null;
  return { kind: 'free', center, u: { x: R, y: 0 }, v: { x: 0, y: R }, radii: soft.map((r) => r / R) };
}

/** Écart d'aire entre 8 parts si l'on coupait ce plat irrégulier comme une ellipse. */
export function unevenness(free: FreeShape, round: RoundShape): number {
  const m = unitToRectified(free);
  const outline = free.radii.map((r, k) => {
    const t = (k / free.radii.length) * 2 * Math.PI;
    return apply(m, { x: r * Math.cos(t), y: r * Math.sin(t) });
  });
  if (!pointInPolygon(round.center, outline)) return 1;
  const dir = Math.sign(round.u.x * round.v.y - round.u.y * round.v.x) || 1;
  const worst = [0, 0.5].map((shift) => {
    const angles = Array.from({ length: 8 }, (_, i) => {
      const t = ((dir * i + shift) / 8) * 2 * Math.PI;
      const { u, v } = round;
      return Math.atan2(u.y * Math.cos(t) + v.y * Math.sin(t), u.x * Math.cos(t) + v.x * Math.sin(t));
    });
    const areas = piecesOf({ kind: 'radial', center: round.center, angles }, outline).map(polygonArea);
    const total = areas.reduce((a, b) => a + b, 0);
    return deviations(areas.map((a) => a / total), areas.map(() => 1 / 8)).spread;
  });
  return Math.max(...worst);
}

/** Part du bord mesuré qui suit l'ellipse à 2 % près. */
export function agreement(free: FreeShape, round: RoundShape): number {
  const m = unitToRectified(free);
  const back = invert(unitToRectified(round));
  const fits = free.radii.filter((r, k) => {
    const t = (k / free.radii.length) * 2 * Math.PI;
    const p = apply(back, apply(m, { x: r * Math.cos(t), y: r * Math.sin(t) }));
    return Math.abs(Math.hypot(p.x, p.y) - 1) < 0.02;
  });
  return fits.length / free.radii.length;
}

/** Intersection sur union de deux polygones convexes. */
export function convexIou(a: readonly Vec2[], b: readonly Vec2[]): number {
  const out = clipConvex(a, b);
  const inter = out.length > 2 ? polygonArea(out) : 0;
  return inter / (polygonArea(a) + polygonArea(b) - inter);
}

/**
 * Écart d'aire entre les cases d'une grille posée sur le vrai bord, dans le repère du rectangle :
 * la perspective n'y compte pas. Le pire des découpages 4 × 2 et 2 × 4.
 */
export function gridUnevenness(free: FreeShape, rect: RectShape): number {
  const back = invert(unitToRectified(rect));
  const m = unitToRectified(free);
  const edge = free.radii.map((r, k) => {
    const t = (k / free.radii.length) * 2 * Math.PI;
    return apply(back, apply(m, { x: r * Math.cos(t), y: r * Math.sin(t) }));
  });
  const side = (i: number, n: number): number => (i === 0 ? -1 : i === n ? 2 : i / n);
  return Math.max(
    ...([[4, 2], [2, 4]] as const).map(([cols, rows]) => {
      const areas = Array.from({ length: 8 }, (_, k) => {
        const i = k % cols;
        const j = Math.floor(k / cols);
        const cell = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([x, y]) => ({ x: side(x!, cols), y: side(y!, rows) }));
        const inside = clipConvex(edge, cell);
        return inside.length > 2 ? polygonArea(inside) : 0;
      });
      return ((Math.max(...areas) - Math.min(...areas)) * 8) / areas.reduce((a, b) => a + b, 0);
    }),
  );
}

/** Plus grand rapport entre deux côtés opposés (1 = vrai rectangle, 2 = trapèze marqué). */
function taper({ corners }: RectShape): number {
  const side = corners.map((p, i) => dist(p, corners[(i + 1) % 4]!));
  return Math.max(...[0, 1].map((i) => Math.max(side[i]!, side[i + 2]!) / Math.max(1e-6, Math.min(side[i]!, side[i + 2]!))));
}

/**
 * Défaut de symétrie du bord : écart moyen avec son reflet, en part du rayon, pour le meilleur axe.
 * Un cœur, une étoile ou une fleur ont un axe ; un contour déformé par une main n'en a pas.
 */
export function asymmetry({ radii }: FreeShape): number {
  const n = radii.length;
  let best = Infinity;
  for (let axis = 0; axis < n; axis++) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += Math.abs(radii[k]! - radii[(axis - k + n) % n]!);
    best = Math.min(best, sum / n);
  }
  return best;
}

export interface FitResult {
  round: RoundShape | null;
  rect: RectShape | null;
  free: FreeShape | null;
  /** Écart entre parts que donnerait l'ellipse sur le vrai bord. */
  uneven: number;
  /** Forme qui épouse le mieux le contour. */
  best: PlateKind;
  /** Recouvrement contour / forme retenue. */
  iou: number;
}

/** Au-delà, le vrai bord est proposé d'office. En dessous, l'ellipse est plus robuste. */
const UNEVEN_LIMIT = 0.08;
/**
 * Au-delà, le plat est bien rond et l'écart vient d'un seul endroit : morceau de croûte oublié
 * par le modèle, couvert ou doigt posé sur le bord. L'ellipse est alors la bonne réponse.
 */
const ROUND_AGREEMENT = 0.7;

/** Au-delà, la grille ne convient plus : ce n'est pas un rectangle, même à coins très arrondis. */
const GRID_LIMIT = 0.2;
/**
 * Côtés opposés trop différents : trapèze, triangle… Sans capteurs, la perspective suffit à
 * donner un trapèze ; il en faut alors bien plus pour conclure.
 */
const TAPER_LIMIT = { sensors: 1.25, blind: 1.8 };
/** En dessous, un creux est pris pour une vraie forme (cœur, étoile) et non pour une erreur. */
const SYMMETRY_LIMIT = 0.03;

/** Ajuste rond ET rectangle dans le plan redressé, et propose le meilleur des deux. */
export function fitShapes(
  cv: CV,
  contour: Pick<MaskContour, 'hull' | 'edge' | 'solidity'>,
  rectify: Mat3,
  w: number,
  h: number,
  touch: Vec2,
): FitResult | null {
  const { hull } = contour;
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
  const free = fitFree(contour.edge, rectify, round, w, h);
  const margin = Math.max(2, Math.min(w, h) * 0.006);
  const whole = contour.edge.every((p) => p.x > margin && p.y > margin && p.x < w - 1 - margin && p.y < h - 1 - margin);
  // Un creux n'est cru que si le plat est entier dans l'image et symétrique.
  const trusted = free !== null && (contour.solidity > 0.95 || (whole && (asymmetry(free) < SYMMETRY_LIMIT || openedAt(free) !== null)));
  if (iou < 0.8 || contour.solidity < 0.75) {
    if (!free || !whole || !trusted) return null;
    return { round, rect, free, uneven: 1, best: 'free', iou };
  }
  const uneven = free && round ? unevenness(free, round) : 0;
  let best: PlateKind = sRect > sRound ? 'rect' : 'round';
  // Bord franchement irrégulier : l'ellipse donnerait des parts visiblement inégales.
  if (best === 'round' && free && uneven > UNEVEN_LIMIT && trusted && agreement(free, round!) < ROUND_AGREEMENT) best = 'free';
  // Il manque des parts : on coupe ce qui reste, depuis la pointe.
  if (free && whole && contour.solidity < 0.96 && openedAt(free)) best = 'free';
  if (best === 'rect' && free && whole && trusted) {
    const limit = rectify.every((v, i) => v === IDENTITY[i]) ? TAPER_LIMIT.blind : TAPER_LIMIT.sensors;
    if (taper(rect!) > limit || gridUnevenness(free, rect!) > GRID_LIMIT) best = 'free';
  }
  return { round, rect, free, uneven, best, iou };
}
