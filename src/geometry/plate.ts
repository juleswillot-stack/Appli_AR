/**
 * Forme du plat, exprimée dans le PLAN REDRESSÉ (vue exactement du dessus).
 *
 * - rond : image affine du cercle unité, P(θ) = centre + u·cosθ + v·sinθ.
 *   Une transformation affine conserve les rapports d'aires : des secteurs égaux du
 *   cercle unité donnent des parts égales, même si la caméra est mal calibrée.
 * - rect : image projective du carré unité [0,1]², définie par ses 4 coins.
 * - free : vrai bord d'un plat irrégulier. Même repère affine que le rond, mais le bord est à
 *   la distance radii[k] du centre dans la direction 2πk/K : P(θ) = centre + r(θ)·(u·cosθ + v·sinθ).
 */
import {
  apply,
  dist,
  homographyFrom4,
  invert,
  isConvex,
  multiply,
  polygonArea,
  type Mat3,
  type Vec2,
} from './mat3';

export interface RoundShape {
  kind: 'round';
  center: Vec2;
  /** Demi-axes conjugués (perpendiculaires juste après l'ajustement). */
  u: Vec2;
  v: Vec2;
}
export interface RectShape {
  kind: 'rect';
  /** Coins dans l'ordre : images de (0,0), (1,0), (1,1), (0,1). */
  corners: [Vec2, Vec2, Vec2, Vec2];
}
export interface FreeShape {
  kind: 'free';
  center: Vec2;
  u: Vec2;
  v: Vec2;
  /** Rayons du bord, à angles réguliers, en fraction de |u|. */
  radii: number[];
}
export type PlateShape = RoundShape | RectShape | FreeShape;
export type PlateKind = PlateShape['kind'];

const UNIT_SQUARE: Vec2[] = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/** Repère unité (cercle unité ou carré unité) → plan redressé. */
export function unitToRectified(shape: PlateShape): Mat3 {
  if (shape.kind !== 'rect') {
    const { center: c, u, v } = shape;
    return [u.x, v.x, c.x, u.y, v.y, c.y, 0, 0, 1];
  }
  return homographyFrom4(UNIT_SQUARE, shape.corners);
}

/** Repère unité → image d'origine (non redressée). */
export function unitToImage(shape: PlateShape, rectify: Mat3): Mat3 {
  return multiply(invert(rectify), unitToRectified(shape));
}

/** Contour en coordonnées unité. */
export function unitOutline(kind: 'round' | 'rect', segments = 72): Vec2[] {
  if (kind === 'rect') return UNIT_SQUARE.map((p) => ({ ...p }));
  return Array.from({ length: segments }, (_, i) => {
    const t = (i / segments) * 2 * Math.PI;
    return { x: Math.cos(t), y: Math.sin(t) };
  });
}

/** Contour d'une forme donnée, en coordonnées unité. */
export function shapeOutline(shape: PlateShape): Vec2[] {
  if (shape.kind !== 'free') return unitOutline(shape.kind);
  const n = shape.radii.length;
  return shape.radii.map((r, k) => {
    const t = (k / n) * 2 * Math.PI;
    return { x: r * Math.cos(t), y: r * Math.sin(t) };
  });
}

export function shapeCenter(shape: PlateShape): Vec2 {
  return shape.kind === 'rect'
    ? apply(unitToRectified(shape), { x: 0.5, y: 0.5 })
    : shape.center;
}

/** Dimensions (largeur, hauteur) moyennes d'un rectangle dans le plan redressé. */
export function rectSize(shape: RectShape): { w: number; h: number } {
  const [a, b, c, d] = shape.corners;
  return { w: (dist(a, b) + dist(d, c)) / 2, h: (dist(a, d) + dist(b, c)) / 2 };
}

/** Diamètre moyen (rond) ou diagonale moyenne (rectangle) dans le plan redressé. */
export function shapeDiameter(shape: PlateShape): number {
  if (shape.kind !== 'rect') {
    return Math.hypot(shape.u.x, shape.u.y) + Math.hypot(shape.v.x, shape.v.y);
  }
  const { w, h } = rectSize(shape);
  return Math.hypot(w, h);
}

export function translateShape(shape: PlateShape, dx: number, dy: number): PlateShape {
  const t = (p: Vec2): Vec2 => ({ x: p.x + dx, y: p.y + dy });
  if (shape.kind !== 'rect') return { ...shape, center: t(shape.center) };
  const [a, b, c, d] = shape.corners;
  return { kind: 'rect', corners: [t(a), t(b), t(c), t(d)] };
}

export function scaleShape(shape: PlateShape, factor: number): PlateShape {
  const c = shapeCenter(shape);
  const s = (p: Vec2): Vec2 => ({
    x: c.x + (p.x - c.x) * factor,
    y: c.y + (p.y - c.y) * factor,
  });
  if (shape.kind !== 'rect') {
    const k = (p: Vec2): Vec2 => ({ x: p.x * factor, y: p.y * factor });
    return { ...shape, u: k(shape.u), v: k(shape.v) };
  }
  const [a, b, cc, d] = shape.corners;
  return { kind: 'rect', corners: [s(a), s(b), s(cc), s(d)] };
}

/** Une poignée étire un bord (rond), déplace un coin (rectangle) ou creuse le bord (irrégulier). */
export type HandleId = 'u+' | 'u-' | 'v+' | 'v-' | 'c0' | 'c1' | 'c2' | 'c3' | `r${number}`;

/** Poignées du contour irrégulier. */
export const FREE_HANDLES = 8;

/** Poignées de la forme, dans le plan redressé. */
export function shapeHandles(shape: PlateShape): { id: HandleId; pos: Vec2 }[] {
  if (shape.kind === 'rect') {
    return shape.corners.map((pos, i) => ({ id: `c${i}` as HandleId, pos }));
  }
  if (shape.kind === 'free') {
    const m = unitToRectified(shape);
    const outline = shapeOutline(shape);
    return Array.from({ length: FREE_HANDLES }, (_, i) => ({
      id: `r${i}` as HandleId,
      pos: apply(m, outline[Math.round((i * outline.length) / FREE_HANDLES)]!),
    }));
  }
  const { center: c, u, v } = shape;
  return [
    { id: 'u+', pos: { x: c.x + u.x, y: c.y + u.y } },
    { id: 'v+', pos: { x: c.x + v.x, y: c.y + v.y } },
    { id: 'u-', pos: { x: c.x - u.x, y: c.y - u.y } },
    { id: 'v-', pos: { x: c.x - v.x, y: c.y - v.y } },
  ];
}

/**
 * Déplace une poignée. Pour un rond, le bord opposé reste fixe : on pose chaque
 * poignée sur le bord réel du plat, l'une après l'autre.
 * Renvoie la forme inchangée si le résultat serait dégénéré.
 */
export function moveHandle(shape: PlateShape, id: HandleId, to: Vec2, minSize = 20): PlateShape {
  if (shape.kind === 'rect') {
    const i = Number(id[1]);
    if (!id.startsWith('c')) return shape;
    const corners = shape.corners.map((p, k) => (k === i ? to : p)) as RectShape['corners'];
    if (!isConvex(corners) || polygonArea(corners) < minSize * minSize) return shape;
    return { kind: 'rect', corners };
  }
  if (shape.kind === 'free') return id[0] === 'r' ? pullEdge(shape, Number(id.slice(1)), to) : shape;
  if (id[0] !== 'u' && id[0] !== 'v') return shape;
  const axis = id[0] as 'u' | 'v';
  const sign = id[1] === '+' ? 1 : -1;
  const a = shape[axis];
  const opposite = { x: shape.center.x - sign * a.x, y: shape.center.y - sign * a.y };
  const half = { x: ((to.x - opposite.x) / 2) * sign, y: ((to.y - opposite.y) / 2) * sign };
  const len = Math.hypot(half.x, half.y);
  if (len < minSize / 2) return shape;
  const center = { x: (to.x + opposite.x) / 2, y: (to.y + opposite.y) / 2 };
  // L'autre axe garde sa longueur et reste perpendiculaire.
  const other = axis === 'u' ? shape.v : shape.u;
  const otherLen = Math.hypot(other.x, other.y);
  const perp = { x: (-half.y / len) * otherLen, y: (half.x / len) * otherLen };
  const flip = perp.x * other.x + perp.y * other.y < 0 ? -1 : 1;
  const kept = { x: perp.x * flip, y: perp.y * flip };
  return axis === 'u'
    ? { kind: 'round', center, u: half, v: kept }
    : { kind: 'round', center, u: kept, v: half };
}

/** Tire le bord irrégulier : le point suivi va sous le doigt, ses voisins suivent en douceur. */
function pullEdge(shape: FreeShape, handle: number, to: Vec2): FreeShape {
  const n = shape.radii.length;
  const k0 = Math.round((handle * n) / FREE_HANDLES);
  const p = apply(invert(unitToRectified(shape)), to);
  const t = (k0 / n) * 2 * Math.PI;
  const wanted = Math.min(3, Math.max(0.25, p.x * Math.cos(t) + p.y * Math.sin(t)));
  const delta = wanted - shape.radii[k0]!;
  const reach = n / FREE_HANDLES;
  const radii = shape.radii.map((r, k) => {
    const d = Math.abs(((k - k0 + n * 1.5) % n) - n / 2);
    return d >= reach ? r : Math.max(0.2, r + (delta * (1 + Math.cos((Math.PI * d) / reach))) / 2);
  });
  return { ...shape, radii };
}

/** Rond → irrégulier de même contour : point de départ des retouches. */
export function freeFromRound(s: RoundShape, samples = 120): FreeShape {
  return { kind: 'free', center: s.center, u: s.u, v: s.v, radii: new Array<number>(samples).fill(1) };
}

/** Forme par défaut, centrée sur le point touché, quand la détection échoue. */
export function defaultShape(kind: PlateKind, center: Vec2, radius: number): PlateShape {
  if (kind !== 'rect') {
    const round: RoundShape = { kind: 'round', center, u: { x: radius, y: 0 }, v: { x: 0, y: radius } };
    return kind === 'round' ? round : freeFromRound(round);
  }
  const { x, y } = center;
  const r = radius * 0.9;
  return {
    kind,
    corners: [
      { x: x - r, y: y - r },
      { x: x + r, y: y - r },
      { x: x + r, y: y + r },
      { x: x - r, y: y + r },
    ],
  };
}
