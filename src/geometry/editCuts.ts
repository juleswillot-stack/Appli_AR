/** Correction au doigt des coupes retrouvées : poignées et déplacements, en repère unité. */
import { linesOf, rayHit, sliceLines, type Cuts, type Segment } from './cuts';
import { apply, invert, pointInPolygon, type Vec2 } from './mat3';

/** Une extrémité de trait, ou le croisement de tous les rayons. */
export type CutHandle = { line: number; end: 'a' | 'b' } | 'center';

const TAU = 2 * Math.PI;
const near = (a: number): number => a - TAU * Math.round(a / TAU);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function cutHandles(cuts: Cuts, outline: readonly Vec2[]): { id: CutHandle; line: Segment; end: 'a' | 'b' }[] {
  return linesOf(cuts, outline).flatMap((line, i) =>
    cuts.kind === 'radial'
      ? [{ id: { line: i, end: 'b' as const }, line, end: 'b' as const }]
      : (['a', 'b'] as const).map((end) => ({ id: { line: i, end }, line, end })),
  );
}

/** Déplace une coupe sans jamais la faire passer par-dessus sa voisine. */
export function moveCut(cuts: Cuts, outline: readonly Vec2[], handle: CutHandle, to: Vec2): Cuts {
  if (cuts.kind === 'radial') {
    const { center, angles } = cuts;
    if (handle === 'center') {
      const open = cuts.end !== undefined;
      if (open && !pointInPolygon(to, outline)) return cuts;
      const r = Math.hypot(to.x, to.y);
      const k = r > 0.4 && !open ? 0.4 / r : 1;
      const c = { x: to.x * k, y: to.y * k };
      // Chaque trait garde son point sur le bord.
      const ends = angles.map((t, i) => {
        if (open && i === 0) return t;
        const b = rayHit(outline, center, t);
        return Math.atan2(b.y - c.y, b.x - c.x);
      });
      let last = ends[0]!;
      const turned = ends.map((t, i) => {
          if (i === 0) return t;
          while (t <= last) t += TAU;
          last = t;
          return t;
        });
      if (open && turned.at(-1)! >= cuts.end!) return cuts;
      return { kind: 'radial', center: c, angles: turned, ...(open ? { end: cuts.end! } : {}) };
    }
    // Plat entamé : le premier angle est un bord déjà coupé, sans trait.
    const i = handle.line + (cuts.end === undefined ? 0 : 1);
    const n = angles.length;
    const wanted = angles[i]! + near(Math.atan2(to.y - center.y, to.x - center.x) - angles[i]!);
    const before = i > 0 ? angles[i - 1]! : angles[n - 1]! - TAU;
    const after = i + 1 < n ? angles[i + 1]! : (cuts.end ?? angles[0]! + TAU);
    const next = [...angles];
    next[i] = clamp(wanted, before + 0.05, after - 0.05);
    return { ...cuts, angles: next };
  }
  if (handle === 'center') return cuts;
  // Tranches : même calcul que les colonnes d'une grille, dans leur propre carré.
  if (cuts.kind === 'slices') to = apply(invert(cuts.box), to);

  /** Fait passer `line` par le doigt, l'autre bout restant fixe ; `u` : coordonnée qui bouge. */
  const slide = (list: readonly Segment[], k: number, shown: Segment, u: 'x' | 'y'): Segment[] => {
    const v = u === 'x' ? 'y' : 'x';
    const fixed = shown[handle.end === 'a' ? 'b' : 'a'];
    const at = shown[handle.end][v];
    const slope = (to[u] - fixed[u]) / (at - fixed[v]);
    const read = (l: Segment, pos: number): number => l.a[u] + (l.b[u] - l.a[u]) * pos;
    const end = (pos: 0 | 1): Vec2 => {
      const lo = list[k - 1] ? read(list[k - 1]!, pos) : 0;
      const hi = list[k + 1] ? read(list[k + 1]!, pos) : 1;
      const value = clamp(fixed[u] + slope * (pos - fixed[v]), lo + 0.01, hi - 0.01);
      return u === 'x' ? { x: value, y: pos } : { x: pos, y: value };
    };
    return list.map((l, i) => (i === k ? { a: end(0), b: end(1) } : l));
  };
  if (cuts.kind === 'slices') {
    return { ...cuts, lines: slide(cuts.lines, handle.line, sliceLines(cuts, outline)[handle.line]!, 'x') };
  }
  const shown = linesOf(cuts, outline)[handle.line]!;
  if (handle.line < cuts.rows.length) return { ...cuts, rows: slide(cuts.rows, handle.line, shown, 'y') };
  let k = handle.line - cuts.rows.length;
  let j = 0;
  while (k >= cuts.cols[j]!.length) {
    k -= cuts.cols[j]!.length;
    const group = cuts.cols[j]!;
    while (cuts.cols[j] === group) j++;
  }
  const group = cuts.cols[j]!;
  const moved = slide(group, k, shown, 'x');
  return { ...cuts, cols: cuts.cols.map((c) => (c === group ? moved : c)) };
}
