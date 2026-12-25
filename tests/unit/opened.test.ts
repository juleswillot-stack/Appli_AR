/** Fromage ou gâteau entamé : flanc retiré du contour, coupes depuis la pointe, parts égales. */
import { beforeAll, describe, expect, it } from 'vitest';
import { describeCuts, linesOf, openedAt, planCuts, shares } from '../../src/geometry/cuts';
import { cutHandles, moveCut } from '../../src/geometry/editCuts';
import { apply, IDENTITY, invert, pointInPolygon, polygonArea, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import { shapeOutline, unitToRectified, type FreeShape } from '../../src/geometry/plate';
import type { CV } from '../../src/vision/cv';
import { contourFromMask, fitShapes } from '../../src/vision/fit';
import { topSurface } from '../../src/vision/top';
import { loadCv } from '../loadCv';
import { rng } from '../synth/scene';

const TAU = 2 * Math.PI;
const [W, H] = [480, 854];
let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

/** Secteur de `sweep` radians, rayon 1, bord vers les angles croissants depuis `from`. */
const sector = (sweep: number, from: number, R = 1): Vec2[] => [
  { x: 0, y: 0 },
  ...Array.from({ length: 90 }, (_, i) => ({ x: R * Math.cos(from + (sweep * i) / 89), y: R * Math.sin(from + (sweep * i) / 89) })),
];

/** Fromage vu de haut : pointe en `at`, rayon R (px), pied réduit de `s` autour du centre de l'image. */
function photo(sweep: number, from: number, at: Vec2, R: number, s: number, seed: number) {
  const rand = rng(seed);
  const top = sector(sweep, from, R).map((p) => ({ x: at.x + p.x, y: at.y + p.y }));
  const N = { x: W / 2, y: H / 2 };
  const spots = Array.from({ length: 40 }, () => ({ x: rand() * W, y: rand() * H, r: 6 + rand() * 14, v: (rand() - 0.5) * 26 }));
  const rgba = new Uint8Array(W * H * 4).fill(255);
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let c = [150, 105, 55];
      if (pointInPolygon({ x, y }, top)) c = [232, 222, 198];
      else {
        for (let t = s; t < 1; t += 0.04) {
          if (!pointInPolygon({ x: N.x + (x - N.x) / t, y: N.y + (y - N.y) / t }, top)) continue;
          c = [212, 194, 152];
          break;
        }
      }
      if (c[0] !== 150) mask[y * W + x] = 255;
      let v = (rand() - 0.5) * 16;
      for (const q of spots) if (Math.hypot(x - q.x, y - q.y) < q.r) v += q.v;
      for (let k = 0; k < 3; k++) rgba[(y * W + x) * 4 + k] = Math.max(0, Math.min(255, c[k]! + v));
    }
  }
  return { rgba, mask, top };
}

/** Aire réelle des parts posées sur le vrai dessus : écart entre la plus grosse et la plus petite. */
function spread(shape: FreeShape, top: Vec2[], parts: number): number {
  const m: Mat3 = unitToRectified(shape);
  const plan = planCuts(shape, { parts, rotation: 0, layout: 'grid', quarterTurn: false });
  if (plan.cuts.kind !== 'radial') throw new Error();
  const back = invert(m);
  const { center, angles } = plan.cuts;
  const count = new Array<number>(parts).fill(0);
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      if (!pointInPolygon({ x, y }, top)) continue;
      const q = apply(back, { x, y });
      const t = (((Math.atan2(q.y - center.y, q.x - center.x) - angles[0]!) % TAU) + TAU) % TAU;
      count[angles.findLastIndex((a) => a - angles[0]! <= t)]!++;
    }
  }
  const sum = count.reduce((a, b) => a + b, 0);
  return ((Math.max(...count) - Math.min(...count)) * parts) / sum;
}

const free = (edge: Vec2[]): FreeShape => {
  const c = { x: edge.reduce((a, p) => a + p.x, 0) / edge.length, y: edge.reduce((a, p) => a + p.y, 0) / edge.length };
  const radii = Array.from({ length: 240 }, (_, k) => {
    const t = (k / 240) * TAU;
    let [lo, hi] = [0, 3];
    for (let i = 0; i < 30; i++) {
      const r = (lo + hi) / 2;
      if (pointInPolygon({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) }, edge)) lo = r;
      else hi = r;
    }
    return lo;
  });
  return { kind: 'free', center: { x: 0, y: 0 }, u: { x: 100, y: 0 }, v: { x: 0, y: 100 }, radii };
};

describe('plat entamé', () => {
  it('les deux tiers d’un fromage épais : parts égales sur le dessus, quelle que soit la hauteur', () => {
    const all: string[] = [];
    let worst = 0;
    let before = 0;
    [0.68, 0.79, 0.9].forEach((s, i) => {
      for (const [sweep, from] of [[4.1, 2.6], [4.7, 2.4], [3.3, 3.0]] as const) {
        const { rgba, mask, top } = photo(sweep, from, { x: 246, y: 330 }, 190, s, i + 1);
        const touch = { x: 250, y: 260 };
        const seen = contourFromMask(cv, mask, W, H, touch)!;
        const clean = topSurface(cv, seen, rgba, W, H, touch, IDENTITY);
        const fit = fitShapes(cv, clean, IDENTITY, W, H, touch)!;
        expect(fit.best).toBe('free');
        expect(openedAt(fit.free!)).not.toBeNull();
        const e = spread(fit.free!, top, 4);
        const old = fitShapes(cv, seen, IDENTITY, W, H, touch);
        if (old?.free) before = Math.max(before, spread(old.free, top, 4));
        worst = Math.max(worst, e);
        all.push(`${(e * 100).toFixed(1)} %`);
      }
    });
    console.log(`[entamé] écart entre 4 parts : ${all.join(', ')} (flanc compris : jusqu’à ${(before * 100).toFixed(0)} %)`);
    expect(worst).toBeLessThan(0.05);
  });

  it('la pointe est trouvée, et seulement sur un plat vraiment entamé', () => {
    for (const sweep of [1.6, Math.PI, 4.2, 5.2]) {
      const shape = free(sector(sweep, 0.7));
      const open = openedAt(shape);
      expect(open, `${sweep}`).not.toBeNull();
      const o = shapeOutline(shape);
      const plan = planCuts(shape, { parts: 5, rotation: 1, layout: 'grid', quarterTurn: false });
      expect(plan.lines).toHaveLength(4);
      expect(plan.pieces).toHaveLength(5);
      for (const v of shares(shape, plan.pieces)) expect(Math.abs(v * 5 - 1)).toBeLessThan(0.03);
      for (const l of plan.labels) expect(pointInPolygon(l, o)).toBe(true);
    }
    const polar = (r: (t: number) => number): FreeShape => ({ ...free(sector(4, 0)), radii: Array.from({ length: 240 }, (_, k) => r((k / 240) * TAU)) });
    expect(openedAt(polar(() => 1))).toBeNull();
    expect(openedAt(polar((t) => 1 + 0.12 * Math.cos(3 * t)))).toBeNull();
    expect(openedAt(polar((t) => 1 + 0.2 * Math.cos(6 * t)))).toBeNull();
    expect(openedAt(polar((t) => 1 / Math.hypot(Math.cos(t), Math.sin(t) / 0.6)))).toBeNull();
    expect(openedAt(polar((t) => 1 / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t)))))).toBeNull();
  });

  it('correction au doigt : le trait bouge entre les deux bords, le plat reste entier', () => {
    const shape = free(sector(4.2, 0.7));
    const o = shapeOutline(shape);
    const { cuts } = planCuts(shape, { parts: 4, rotation: 0, layout: 'grid', quarterTurn: false });
    if (cuts.kind !== 'radial') throw new Error();
    const area = polygonArea(o);
    for (const { id, line } of cutHandles(cuts, o)) {
      for (const to of [{ x: line.b.x + 0.05, y: line.b.y - 0.05 }, { x: -line.b.x, y: -line.b.y }]) {
        const moved = moveCut(cuts, o, id, to);
        if (moved.kind !== 'radial') throw new Error();
        [...moved.angles, moved.end!].forEach((t, i, v) => i && expect(t).toBeGreaterThan(v[i - 1]!));
        expect(describeCuts(moved, o).pieces.reduce((a, p) => a + polygonArea(p), 0)).toBeCloseTo(area, 1);
      }
    }
    const tip = moveCut(cuts, o, 'center', { x: cuts.center.x * 0.8, y: cuts.center.y * 0.8 });
    linesOf(tip, o).forEach((l, i) => expect(Math.hypot(l.b.x - linesOf(cuts, o)[i]!.b.x, l.b.y - linesOf(cuts, o)[i]!.b.y)).toBeLessThan(0.02));
  });
});
