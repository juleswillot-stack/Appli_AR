import { describe, expect, it } from 'vitest';
import { describeCuts, linesOf, planCuts, shares, type Cuts } from '../../src/geometry/cuts';
import { cutHandles, moveCut } from '../../src/geometry/editCuts';
import { shapeOutline, type PlateShape } from '../../src/geometry/plate';

const round: PlateShape = { kind: 'round', center: { x: 0, y: 0 }, u: { x: 1, y: 0 }, v: { x: 0, y: 1 } };
const rect: PlateShape = { kind: 'rect', corners: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 0, y: 2 }] };
const plan = (s: PlateShape, parts: number): Cuts =>
  planCuts(s, { parts, rotation: 0.3, layout: 'grid', quarterTurn: false }).cuts;
const total = (s: PlateShape, c: Cuts): number =>
  shares(s, describeCuts(c, shapeOutline(s)).pieces).reduce((a, b) => a + b, 0);

describe('correction des coupes au doigt', () => {
  it('plat rond : le trait suit le doigt et ne dépasse jamais ses voisins', () => {
    const o = shapeOutline(round);
    const start = plan(round, 6);
    for (const { id, line } of cutHandles(start, o)) {
      const t = Math.atan2(line.b.y, line.b.x) + 0.2;
      const moved = moveCut(start, o, id, { x: Math.cos(t), y: Math.sin(t) });
      const got = linesOf(moved, o)[(id as { line: number }).line]!.b;
      expect(Math.hypot(got.x - Math.cos(t), got.y - Math.sin(t))).toBeLessThan(0.01);
      const far = moveCut(start, o, id, { x: Math.cos(t + 1.6), y: Math.sin(t + 1.6) });
      if (far.kind !== 'radial') throw new Error();
      far.angles.forEach((a, i) => i && expect(a).toBeGreaterThan(far.angles[i - 1]!));
      expect(far.angles.at(-1)! - far.angles[0]!).toBeLessThan(2 * Math.PI);
      expect(total(round, far)).toBeCloseTo(1, 3);
    }
  });

  it('plat rond : déplacer le croisement laisse les traits en place sur le bord', () => {
    const o = shapeOutline(round);
    const start = plan(round, 8);
    const moved = moveCut(start, o, 'center', { x: 0.2, y: -0.15 });
    const before = linesOf(start, o);
    linesOf(moved, o).forEach((l, i) => {
      expect(l.a).toEqual({ x: 0.2, y: -0.15 });
      expect(Math.hypot(l.b.x - before[i]!.b.x, l.b.y - before[i]!.b.y)).toBeLessThan(0.01);
    });
    expect(total(round, moved)).toBeCloseTo(1, 3);
  });

  it('gâteau : chaque bout de trait suit le doigt, l’autre bout reste fixe', () => {
    const o = shapeOutline(rect);
    for (const parts of [6, 7, 9]) {
      const start = plan(rect, parts);
      for (const { id, line, end } of cutHandles(start, o)) {
        const { line: i } = id as { line: number };
        const other = end === 'a' ? 'b' : 'a';
        const vertical = Math.abs(line.a.x - line.b.x) < Math.abs(line.a.y - line.b.y);
        const to = vertical ? { x: line[end].x + 0.05, y: line[end].y } : { x: line[end].x, y: line[end].y + 0.05 };
        const got = linesOf(moveCut(start, o, id, to), o)[i]!;
        expect(Math.hypot(got[end].x - to.x, got[end].y - to.y)).toBeLessThan(0.001);
        expect(Math.hypot(got[other].x - line[other].x, got[other].y - line[other].y)).toBeLessThan(0.001);
        const far = moveCut(start, o, id, vertical ? { x: 3, y: line[end].y } : { x: line[end].x, y: 3 });
        expect(total(rect, far)).toBeCloseTo(1, 2);
      }
    }
  });
});
