/** Plats allongés : tranches en travers, de même aire, jamais dans la longueur. */
import { describe, expect, it } from 'vitest';
import { describeCuts, LONG_RATIO, longAxis, planCuts, shares, type CutPlan } from '../../src/geometry/cuts';
import { cutHandles, moveCut } from '../../src/geometry/editCuts';
import { apply, polygonArea, type Vec2 } from '../../src/geometry/mat3';
import { shapeOutline, unitToRectified, type FreeShape, type PlateShape } from '../../src/geometry/plate';

/** Pain de longueur `l` et de largeur `w` : un bout arrondi, l'autre coupé net, tourné de `t`. */
function loaf(l: number, w: number, t: number): FreeShape {
  const radii = Array.from({ length: 120 }, (_, i) => {
    const a = (i / 120) * 2 * Math.PI - t;
    let [lo, hi] = [0, l];
    for (let k = 0; k < 40; k++) {
      const r = (lo + hi) / 2;
      const [x, y] = [r * Math.cos(a), r * Math.sin(a)];
      const cap = l / 2 - w / 2;
      const inside = Math.abs(y) <= w / 2 && x >= -l / 2 && (x <= cap || Math.hypot(x - cap, y) <= w / 2);
      if (inside) lo = r;
      else hi = r;
    }
    return lo;
  });
  return { kind: 'free', center: { x: 300, y: 400 }, u: { x: 1, y: 0 }, v: { x: 0, y: 1 }, radii };
}
const oval: PlateShape = { kind: 'round', center: { x: 50, y: 60 }, u: { x: 30, y: 40 }, v: { x: -12, y: 9 } };
const plan = (s: PlateShape, parts: number, slices = 0, weights?: number[]): CutPlan =>
  planCuts(s, { parts, rotation: 0, layout: 'grid', quarterTurn: false, slices, weights });

/** Longueur du trait et angle avec la longueur du plat, dans le plan redressé. */
function real(s: PlateShape, l: { a: Vec2; b: Vec2 }): { length: number; angle: number } {
  const m = unitToRectified(s);
  const [a, b] = [apply(m, l.a), apply(m, l.b)];
  const t = Math.atan2(b.y - a.y, b.x - a.x) - longAxis(s).angle;
  return { length: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.abs(Math.sin(t)) };
}

describe('plat allongé', () => {
  it('le pain de la capture est reconnu comme long ; une pizza un peu ovale ne l’est pas', () => {
    expect(longAxis(loaf(300, 80, 1.8)).ratio).toBeGreaterThan(LONG_RATIO);
    expect(longAxis(oval).ratio).toBeCloseTo(50 / 15, 1);
    const pizza: PlateShape = { kind: 'round', center: { x: 0, y: 0 }, u: { x: 13, y: 0 }, v: { x: 0, y: 10 } };
    expect(longAxis(pizza).ratio).toBeLessThan(LONG_RATIO);
  });

  it('tranches en travers et de même aire, quel que soit le sens du plat', () => {
    for (let k = 0; k < 12; k++) {
      const s = loaf(300, 80, k * 0.55);
      for (const parts of [2, 3, 5, 8, 16]) {
        const p = plan(s, parts);
        expect(p.lines).toHaveLength(parts - 1);
        for (const l of p.lines) {
          const { length, angle } = real(s, l);
          expect(angle).toBeGreaterThan(0.99);
          expect(length).toBeLessThan(90);
        }
        const all = shares(s, p.pieces);
        expect(all.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 4);
        for (const v of all) expect(Math.abs(v * parts - 1)).toBeLessThan(0.005);
      }
    }
  });

  it('tailles inégales et coupes penchées : les aires restent justes', () => {
    for (const s of [loaf(300, 80, 0.7), oval]) {
      for (const turn of [-1.2, -0.4, 0.3, 1.5]) {
        const got = shares(s, plan(s, 4, turn, [1, 2, 1, 0.5]).pieces);
        [1, 2, 1, 0.5].forEach((w, i) => expect(got[i]!).toBeCloseTo(w / 4.5, 2));
      }
    }
  });

  it('un trait déplacé au doigt suit le doigt, reste entre ses voisins et garde tout le plat', () => {
    const s = loaf(300, 80, 1.8);
    const o = shapeOutline(s);
    const { cuts } = plan(s, 4);
    const total = polygonArea(o);
    for (const { id, line, end } of cutHandles(cuts, o)) {
      const to = { x: line[end].x + 3, y: line[end].y + 8 };
      const moved = describeCuts(moveCut(cuts, o, id, to), o);
      const l = moved.lines[(id as { line: number }).line]!;
      // Le doigt se retrouve sur le trait.
      const off = Math.abs((to.x - l.a.x) * (l.b.y - l.a.y) - (to.y - l.a.y) * (l.b.x - l.a.x)) / Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);
      expect(off).toBeLessThan(0.5);
      const far = describeCuts(moveCut(cuts, o, id, { x: line[end].x + 200, y: line[end].y + 900 }), o);
      for (const plan of [moved, far]) {
        const areas = plan.pieces.map((q) => Math.abs(polygonArea(q)));
        expect(areas.reduce((a, b) => a + b, 0)).toBeCloseTo(Math.abs(total), 0);
      }
    }
  });
});
