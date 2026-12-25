import { describe, expect, it } from 'vitest';
import { clampParts, gridFactors, planCuts } from '../../src/geometry/cuts';
import { moveHandle, rectSize, scaleShape, shapeHandles, translateShape, type RectShape, type RoundShape } from '../../src/geometry/plate';

const round: RoundShape = { kind: 'round', center: { x: 100, y: 100 }, u: { x: 50, y: 0 }, v: { x: 0, y: 40 } };

describe('découpe', () => {
  it('nombre de parts borné entre 2 et 16', () => {
    expect([1, 2, 9, 16, 40].map(clampParts)).toEqual([2, 2, 9, 16, 16]);
  });
  it('rond : N rayons partant du centre, espacés de 2π/N', () => {
    for (let n = 2; n <= 16; n++) {
      const { lines, labels } = planCuts(round, { parts: n, rotation: 0.3, layout: 'grid', quarterTurn: false });
      expect(lines).toHaveLength(n);
      expect(labels).toHaveLength(n);
      lines.forEach((l, i) => {
        expect(l.a).toEqual({ x: 0, y: 0 });
        const t = Math.atan2(l.b.y, l.b.x) - 0.3 - (i * 2 * Math.PI) / n;
        expect(Math.cos(t)).toBeCloseTo(1, 10);
      });
    }
  });
  it('rectangle : facteurs donnant les parts les plus carrées', () => {
    expect(gridFactors(12, 40, 30, 'grid')).toEqual({ cols: 4, rows: 3 });
    expect(gridFactors(12, 30, 40, 'grid')).toEqual({ cols: 3, rows: 4 });
    expect(gridFactors(8, 40, 20, 'grid')).toEqual({ cols: 4, rows: 2 });
    expect(gridFactors(16, 30, 30, 'grid')).toEqual({ cols: 4, rows: 4 });
    expect(gridFactors(4, 80, 10, 'grid')).toEqual({ cols: 4, rows: 1 });
  });
  it('N premier ou mode bandes : bandes parallèles au petit côté', () => {
    for (const n of [2, 3, 5, 7, 11, 13]) {
      expect(gridFactors(n, 40, 20, 'grid')).toEqual({ cols: n, rows: 1 });
      expect(gridFactors(n, 20, 40, 'grid')).toEqual({ cols: 1, rows: n });
    }
    expect(gridFactors(12, 40, 20, 'strips')).toEqual({ cols: 12, rows: 1 });
  });
  it('rectangle : autant de numéros que de parts, et a-1 + b-1 lignes', () => {
    const shape: RectShape = { kind: 'rect', corners: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }] };
    const p = planCuts(shape, { parts: 12, rotation: 0, layout: 'grid', quarterTurn: false });
    expect(p.lines).toHaveLength(5);
    expect(p.labels).toHaveLength(12);
  });
  it('le quart de tour échange lignes et colonnes', () => {
    const shape: RectShape = { kind: 'rect', corners: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 200 }, { x: 0, y: 200 }] };
    const o = { parts: 5, rotation: 0, layout: 'grid' as const };
    expect(planCuts(shape, { ...o, quarterTurn: false }).lines[0]!.a.y).toBe(0);
    expect(planCuts(shape, { ...o, quarterTurn: true }).lines[0]!.a.x).toBe(0);
  });
});

describe('poignées', () => {
  it('rond : tirer un bord garde le bord opposé fixe', () => {
    const s = moveHandle(round, 'u+', { x: 190, y: 100 }) as RoundShape;
    const opp = shapeHandles(s).find((h) => h.id === 'u-')!.pos;
    expect(opp.x).toBeCloseTo(50);
    expect(opp.y).toBeCloseTo(100);
    expect(s.center.x).toBeCloseTo(120);
    expect(Math.hypot(s.v.x, s.v.y)).toBeCloseTo(40);
    expect(s.u.x * s.v.x + s.u.y * s.v.y).toBeCloseTo(0);
  });
  it('chaque poignée suit exactement le doigt', () => {
    for (const id of ['u+', 'u-', 'v+', 'v-'] as const) {
      const s = moveHandle(round, id, { x: 133, y: 171 });
      const p = shapeHandles(s).find((h) => h.id === id)!.pos;
      expect(p.x).toBeCloseTo(133);
      expect(p.y).toBeCloseTo(171);
    }
  });
  it('rectangle : refuse un quadrilatère croisé ou minuscule', () => {
    const r: RectShape = { kind: 'rect', corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }] };
    expect(moveHandle(r, 'c0', { x: 150, y: 120 })).toBe(r);
    expect(rectSize(moveHandle(r, 'c1', { x: 120, y: 0 }) as RectShape).w).toBeGreaterThan(100);
  });
  it('déplacer et agrandir', () => {
    expect((translateShape(round, 5, -5) as RoundShape).center).toEqual({ x: 105, y: 95 });
    expect((scaleShape(round, 2) as RoundShape).u.x).toBe(100);
  });
});
