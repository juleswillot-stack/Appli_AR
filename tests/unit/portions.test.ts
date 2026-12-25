/** Parts inégales, contour irrégulier, poids, mesure et répartition des garnitures. */
import { describe, expect, it } from 'vitest';
import { balance, fairest, portions } from '../../src/geometry/balance';
import {
  describeCuts, deviations, normalizeWeights, planCuts, shares, splitWeight, type CutOptions, type GridCuts, type RadialCuts,
} from '../../src/geometry/cuts';
import { apply, pointInPolygon, polygonArea, type Vec2 } from '../../src/geometry/mat3';
import {
  moveHandle, scaleShape, shapeHandles, shapeOutline, translateShape, unitToRectified, type FreeShape, type PlateShape, type RectShape,
} from '../../src/geometry/plate';
import { rng } from '../synth/scene';

const round: PlateShape = { kind: 'round', center: { x: 200, y: 300 }, u: { x: 90, y: 30 }, v: { x: -25, y: 75 } };
const rect: RectShape = { kind: 'rect', corners: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 260 }, { x: 0, y: 260 }] };
const wonky = (seed: number): FreeShape => {
  const rand = rng(seed);
  const waves = [1, 2, 3, 4, 5].map((n) => [n, rand() * 0.09, rand() * 6.28] as const);
  return {
    kind: 'free', center: { x: 150, y: 180 }, u: { x: 120, y: 0 }, v: { x: 0, y: 120 },
    radii: Array.from({ length: 120 }, (_, k) => waves.reduce((s, [n, a, p]) => s + a * Math.cos((n * k * Math.PI) / 60 + p), 1)),
  };
};
const options = (parts: number, more: Partial<CutOptions> = {}): CutOptions => ({ parts, rotation: 0.4, layout: 'grid', quarterTurn: false, ...more });
/** Écart entre les aires des morceaux dessinés et les tailles demandées. */
const spread = (shape: PlateShape, o: CutOptions): number =>
  deviations(shares(shape, planCuts(shape, o).pieces), normalizeWeights(o.parts, o.weights)).spread;
const random = (seed: number, n: number): number[] => {
  const rand = rng(seed);
  return Array.from({ length: n }, () => [0.5, 1, 1.5, 2][Math.floor(rand() * 4)]!);
};

describe('contour irrégulier', () => {
  it('2 à 16 parts : écart d’aire < 0,1 % sur 20 plats bosselés', () => {
    let worst = 0;
    let ellipse = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const s = wonky(seed);
      for (let n = 2; n <= 16; n++) {
        worst = Math.max(worst, spread(s, options(n, { rotation: seed })));
        const equal = Array.from({ length: n }, (_, i) => seed + (i * 2 * Math.PI) / n);
        const plain = describeCuts({ kind: 'radial', center: { x: 0, y: 0 }, angles: equal }, shapeOutline(s)).pieces;
        ellipse = Math.max(ellipse, deviations(shares(s, plain), normalizeWeights(n)).spread);
      }
    }
    console.log(`[aires] contour irrégulier : pire écart ${(worst * 100).toFixed(4)} % (découpe en cercle : ${(ellipse * 100).toFixed(0)} %)`);
    expect(worst).toBeLessThan(0.001);
  });
  it('les morceaux couvrent tout le plat, chaque numéro est dans sa part', () => {
    for (const shape of [round, rect, wonky(4)]) {
      for (const n of [2, 5, 8, 16]) {
        const plan = planCuts(shape, options(n, { weights: random(n, n) }));
        const total = plan.pieces.reduce((a, p) => a + polygonArea(p), 0);
        expect(total / polygonArea(shapeOutline(shape))).toBeCloseTo(1, 6);
        plan.labels.forEach((l, i) => expect(pointInPolygon(l, plan.pieces[i]!)).toBe(true));
      }
    }
  });
  it('tirer une poignée : le bord vient sous le doigt, le côté opposé ne bouge pas', () => {
    const s = wonky(2);
    const at = (x: FreeShape, i: number): Vec2 => shapeHandles(x)[i]!.pos;
    const target = { x: s.center.x + 1.3 * (at(s, 0).x - s.center.x), y: s.center.y };
    const moved = moveHandle(s, 'r0', target) as FreeShape;
    expect(at(moved, 0).x).toBeCloseTo(target.x, 6);
    for (const i of [1, 4, 7]) expect(at(moved, i)).toEqual(at(s, i));
    expect((translateShape(s, 3, 4) as FreeShape).center).toEqual({ x: 153, y: 184 });
    expect((scaleShape(s, 2) as FreeShape).u.x).toBe(240);
  });
});

describe('parts inégales', () => {
  it('rond, rectangle et irrégulier : chaque part a la taille demandée', () => {
    let worst = 0;
    for (let n = 2; n <= 16; n++) {
      for (let seed = 0; seed < 6; seed++) {
        const weights = random(seed * 31 + n, n);
        for (const o of [options(n, { weights }), options(n, { weights, quarterTurn: true }), options(n, { weights, layout: 'strips' })]) {
          for (const s of [round, rect, wonky(seed + 1)]) worst = Math.max(worst, spread(s, o));
        }
      }
    }
    // Le rond est mesuré sur un polygone de 72 côtés, d'où le petit écart restant.
    console.log(`[aires] parts inégales : pire écart ${(worst * 100).toFixed(2)} %`);
    expect(worst).toBeLessThan(0.005);
  });
  it('« 2 grandes, 4 petites » : les grandes font bien le double', () => {
    const plan = planCuts(round, options(6, { weights: [2, 2, 1, 1, 1, 1] }));
    const s = shares(round, plan.pieces);
    expect(s[0]! / s[5]!).toBeCloseTo(2, 2);
    expect(s[0]).toBeCloseTo(0.25, 2);
  });
  it('tailles égales : une grille garde ses grandes lignes droites', () => {
    expect(planCuts(rect, options(12)).lines).toHaveLength(5);
    expect((planCuts(rect, options(12, { weights: [2] })).cuts as GridCuts).cols[1]).toHaveLength(3);
  });
});

describe('mesure et poids', () => {
  it('retrouve l’écart d’une découpe ratée', () => {
    const weights = normalizeWeights(4);
    const quarter = Math.PI / 2;
    const plan = describeCuts({ kind: 'radial', center: { x: 0, y: 0 }, angles: [0, quarter * 1.1, 2 * quarter, 3 * quarter] }, shapeOutline(round));
    const { each, spread } = deviations(shares(round, plan.pieces), weights);
    expect(each[0]).toBeCloseTo(0.1, 2);
    expect(each[1]).toBeCloseTo(-0.1, 2);
    expect(spread).toBeCloseTo(0.2, 2);
  });
  it('grammes entiers, somme exacte', () => {
    for (const total of [1, 437, 1000]) {
      for (let n = 2; n <= 16; n++) {
        const g = splitWeight(total, normalizeWeights(n, random(n, n)));
        expect(g.reduce((a, b) => a + b, 0)).toBe(total);
      }
    }
    expect(splitWeight(600, normalizeWeights(3, [1, 1, 2]))).toEqual([150, 150, 300]);
  });
});

describe('garnitures équitables', () => {
  /** Morceaux groupés : quatre tas, un par quart, décalés par rapport aux lignes. */
  const piles = (shift: readonly number[]): Vec2[] =>
    [0, 1, 2, 3].flatMap((q) => Array.from({ length: 50 }, (_, i) => {
      const t = shift[q]! + (q * Math.PI) / 2 + ((i % 10) - 4.5) * 0.03;
      const r = 0.4 + 0.08 * Math.floor(i / 10);
      return { x: r * Math.cos(t), y: r * Math.sin(t) };
    }));
  it('tourne les lignes pour que chaque part ait son tas', () => {
    const weights = normalizeWeights(4);
    const points = [piles([0.12, -0.1, 0.05, -0.12])];
    const plan = (rotation: number) => planCuts(round, options(4, { rotation }));
    const turns = Array.from({ length: 90 }, (_, i) => (i * Math.PI) / 180);
    expect(balance(plan(0), points, weights).worst).toBeLessThan(0.95);
    expect(fairest(turns, plan, points, weights).balance.worst).toBeCloseTo(1, 6);
  });
  it('compte dans la bonne part, rond comme rectangle, et respecte les tailles', () => {
    const w = [2, 1, 1];
    for (const s of [round, rect] as PlateShape[]) {
      const plan = planCuts(s, options(3, { weights: w, layout: 'strips' }));
      const inv = plan.pieces.map((p) => ({ x: p.reduce((a, q) => a + q.x, 0) / p.length, y: p.reduce((a, q) => a + q.y, 0) / p.length }));
      const got = portions(plan, [inv[0]!, inv[0]!, inv[1]!, inv[2]!], normalizeWeights(3, w));
      got.forEach((v) => expect(v).toBeCloseTo(1, 6));
    }
    expect((planCuts(round, options(3)).cuts as RadialCuts).angles).toHaveLength(3);
    expect(apply(unitToRectified(round), { x: 0, y: 0 })).toEqual({ x: 200, y: 300 });
  });
});
