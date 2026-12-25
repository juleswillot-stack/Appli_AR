/** Matrices 3×3 (ordre ligne par ligne) et homographies. Aucune dépendance. */

export interface Vec2 {
  x: number;
  y: number;
}
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
/** 9 nombres, ligne par ligne. */
export type Mat3 = readonly number[];

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
    }
  }
  return r;
}

export function chain(...ms: Mat3[]): Mat3 {
  return ms.reduce((acc, m) => multiply(acc, m));
}

export function determinant(m: Mat3): number {
  return (
    m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) -
    m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) +
    m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!)
  );
}

export function invert(m: Mat3): Mat3 {
  const d = determinant(m);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-300) throw new Error('Matrice non inversible');
  return [
    (m[4]! * m[8]! - m[5]! * m[7]!) / d,
    (m[2]! * m[7]! - m[1]! * m[8]!) / d,
    (m[1]! * m[5]! - m[2]! * m[4]!) / d,
    (m[5]! * m[6]! - m[3]! * m[8]!) / d,
    (m[0]! * m[8]! - m[2]! * m[6]!) / d,
    (m[2]! * m[3]! - m[0]! * m[5]!) / d,
    (m[3]! * m[7]! - m[4]! * m[6]!) / d,
    (m[1]! * m[6]! - m[0]! * m[7]!) / d,
    (m[0]! * m[4]! - m[1]! * m[3]!) / d,
  ];
}

/** Ramène m[8] à 1 quand c'est possible (une homographie est définie à un facteur près). */
export function normalize(m: Mat3): Mat3 {
  const s = Math.abs(m[8]!) > 1e-12 ? m[8]! : 1;
  return m.map((v) => v / s);
}

export function translation(tx: number, ty: number): Mat3 {
  return [1, 0, tx, 0, 1, ty, 0, 0, 1];
}

export function scaling(sx: number, sy = sx): Mat3 {
  return [sx, 0, 0, 0, sy, 0, 0, 0, 1];
}

/** Applique une homographie à un point. */
export function apply(m: Mat3, p: Vec2): Vec2 {
  const w = m[6]! * p.x + m[7]! * p.y + m[8]!;
  return {
    x: (m[0]! * p.x + m[1]! * p.y + m[2]!) / w,
    y: (m[3]! * p.x + m[4]! * p.y + m[5]!) / w,
  };
}

/** Dénominateur projectif : change de signe quand un point passe derrière la caméra. */
export function projectiveW(m: Mat3, p: Vec2): number {
  return m[6]! * p.x + m[7]! * p.y + m[8]!;
}

export function applyVec3(m: Mat3, v: Vec3): Vec3 {
  return {
    x: m[0]! * v.x + m[1]! * v.y + m[2]! * v.z,
    y: m[3]! * v.x + m[4]! * v.y + m[5]! * v.z,
    z: m[6]! * v.x + m[7]! * v.y + m[8]! * v.z,
  };
}

/** Homographie exacte envoyant 4 points sur 4 autres (élimination de Gauss avec pivot). */
export function homographyFrom4(src: readonly Vec2[], dst: readonly Vec2[]): Mat3 {
  if (src.length !== 4 || dst.length !== 4) throw new Error('Il faut exactement 4 points');
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-12) throw new Error('Points dégénérés');
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const row = a[col]!;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = a[r]![col]! / row[col]!;
      if (f === 0) continue;
      for (let c = col; c < 9; c++) a[r]![c]! -= f * row[c]!;
    }
  }
  const h = a.map((row, i) => row[8]! / row[i]!);
  return [...h, 1];
}

export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Aire signée d'un polygone (formule du lacet). */
export function signedArea(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

export const polygonArea = (poly: readonly Vec2[]): number => Math.abs(signedArea(poly));

export function isConvex(poly: readonly Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const c = poly[(i + 2) % poly.length]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return sign !== 0;
}

export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

export function centroid(poly: readonly Vec2[]): Vec2 {
  const a = signedArea(poly);
  if (Math.abs(a) < 1e-12) {
    const n = Math.max(1, poly.length);
    return {
      x: poly.reduce((s, p) => s + p.x, 0) / n,
      y: poly.reduce((s, p) => s + p.y, 0) / n,
    };
  }
  let x = 0;
  let y = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const c = p.x * q.y - q.x * p.y;
    x += (p.x + q.x) * c;
    y += (p.y + q.y) * c;
  }
  return { x: x / (6 * a), y: y / (6 * a) };
}

/** Partie de `subject` située dans le polygone convexe `clip` (Sutherland-Hodgman). */
export function clipConvex(subject: readonly Vec2[], clip: readonly Vec2[]): Vec2[] {
  const orient = Math.sign(signedArea(clip));
  let out = [...subject];
  for (let i = 0; i < clip.length && out.length > 0; i++) {
    const p = clip[i]!;
    const q = clip[(i + 1) % clip.length]!;
    const side = (r: Vec2): number =>
      orient * ((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const c = input[k]!;
      const n = input[(k + 1) % input.length]!;
      const sc = side(c);
      const sn = side(n);
      if (sc >= 0) out.push(c);
      if (sc >= 0 !== sn >= 0) {
        const t = sc / (sc - sn);
        out.push({ x: c.x + (n.x - c.x) * t, y: c.y + (n.y - c.y) * t });
      }
    }
  }
  return out;
}

/** Enveloppe convexe (chaîne monotone d'Andrew). */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 4) return pts;
  const half = (list: Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of list) {
      while (out.length > 1) {
        const a = out[out.length - 2]!;
        const b = out[out.length - 1]!;
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half(pts.reverse())];
}

/** Garde la partie du polygone située du côté de `inside` par rapport à la droite pq. */
export function clipByLine(poly: readonly Vec2[], p: Vec2, q: Vec2, inside: Vec2): Vec2[] {
  const side = (r: Vec2): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const s = Math.sign(side(inside)) || 1;
  const out: Vec2[] = [];
  poly.forEach((c, k) => {
    const n = poly[(k + 1) % poly.length]!;
    const a = s * side(c);
    const b = s * side(n);
    if (a >= 0) out.push(c);
    if (a >= 0 !== b >= 0) {
      const t = a / (a - b);
      out.push({ x: c.x + (n.x - c.x) * t, y: c.y + (n.y - c.y) * t });
    }
  });
  return out;
}
