/** Formes variées : l'app choisit-elle seule celle qui donne des parts égales ? */
import { beforeAll, describe, expect, it } from 'vitest';
import { downFromOrientation, intrinsics, planeNormalInCamera, rectification } from '../../src/geometry/camera';
import { planCuts } from '../../src/geometry/cuts';
import { apply, IDENTITY, invert, pointInPolygon, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import { shapeOutline, unitToImage, type PlateShape } from '../../src/geometry/plate';
import type { CV } from '../../src/vision/cv';
import { contourFromMask, fitShapes } from '../../src/vision/fit';
import { loadCv } from '../loadCv';
import { aimAt, planeToImage, trueK } from '../synth/camera';
import { rng } from '../synth/scene';

const W = 480;
const H = 854;
const TAU = 2 * Math.PI;
let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

const polar = (n: number, r: (t: number, i: number) => number): Vec2[] =>
  Array.from({ length: n }, (_, i) => ({ x: r((i / n) * TAU, i) * Math.cos((i / n) * TAU), y: r((i / n) * TAU, i) * Math.sin((i / n) * TAU) }));
const box = (...p: [number, number][]): Vec2[] => p.map(([x, y]) => ({ x, y }));
/** En cm, vues du dessus. */
const SHAPES: Record<string, { edge: Vec2[]; kind: string }> = {
  rond: { edge: polar(180, () => 13), kind: 'round' },
  ovale: { edge: polar(180, (t) => 1 / Math.hypot(Math.cos(t) / 14, Math.sin(t) / 10)), kind: 'round' },
  carré: { edge: polar(4, () => 14), kind: 'rect' },
  rectangle: { edge: box([-13, -8], [13, -8], [13, 8], [-13, 8]), kind: 'rect' },
  triangle: { edge: polar(3, () => 14), kind: 'free' },
  trapèze: { edge: box([-7, -8], [7, -8], [13, 8], [-13, 8]), kind: 'free' },
  pentagone: { edge: polar(5, () => 14), kind: 'free' },
  octogone: { edge: polar(8, () => 14), kind: '' },
  'demi-cercle': { edge: Array.from({ length: 60 }, (_, i) => ({ x: 13 * Math.cos((i / 59) * Math.PI), y: -5 + 13 * Math.sin((i / 59) * Math.PI) })), kind: 'free' },
  cœur: {
    edge: Array.from({ length: 200 }, (_, i) => {
      const t = (i / 200) * TAU;
      return { x: 0.8 * 16 * Math.sin(t) ** 3, y: -0.8 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) };
    }),
    kind: 'free',
  },
  fleur: { edge: polar(240, (t) => 12 + 2.4 * Math.cos(6 * t)), kind: 'free' },
  étoile: { edge: polar(10, (_, i) => (i % 2 ? 8 : 14)), kind: 'free' },
  L: { edge: box([-12, -12], [0, -12], [0, 0], [12, 0], [12, 12], [-12, 12]), kind: 'free' },
};

/** Écart réel entre 8 parts : chaque point du vrai plat est attribué à la part où il tombe. */
function realSpread(shape: PlateShape, rectify: Mat3, edge: Vec2[], toImage: Mat3): number {
  const back = invert(unitToImage(shape, rectify));
  const plan = planCuts(shape, { parts: 8, rotation: 0.35, layout: 'grid', quarterTurn: false });
  const box = shapeOutline(shape);
  const [x0, x1] = [Math.min(...box.map((p) => p.x)), Math.max(...box.map((p) => p.x))];
  const [y0, y1] = [Math.min(...box.map((p) => p.y)), Math.max(...box.map((p) => p.y))];
  const count = new Array<number>(8).fill(0);
  // Plat entamé : le premier angle est un bord déjà coupé, sans trait à tracer.
  const { center: o, angles } = plan.cuts.kind === 'radial' ? plan.cuts : { center: { x: 0, y: 0 }, angles: [0] };
  const turned = angles.map((a) => (((a - angles[0]!) % TAU) + TAU) % TAU).sort((a, b) => a - b);
  for (let y = -15; y < 15; y += 0.12) {
    for (let x = -15; x < 15; x += 0.12) {
      if (!pointInPolygon({ x, y }, edge)) continue;
      const q = apply(back, apply(toImage, { x, y }));
      if (shape.kind === 'rect') {
        const e = 1e-6;
        const inside = { x: Math.min(x1 - e, Math.max(x0 + e, q.x)), y: Math.min(y1 - e, Math.max(y0 + e, q.y)) };
        const k = plan.pieces.findIndex((p) => pointInPolygon(inside, p));
        if (k >= 0) count[k]!++;
      } else {
        const t = (((Math.atan2(q.y - o.y, q.x - o.x) - angles[0]!) % TAU) + TAU) % TAU;
        count[turned.findLastIndex((a) => a <= t)]!++;
      }
    }
  }
  return ((Math.max(...count) - Math.min(...count)) * 8) / count.reduce((a, b) => a + b, 0);
}

/** Masque comme en donne le modèle : bord ondulé d'environ 1 %. `bite` : une main cache un bout du bord. */
function maskOf(edge: Vec2[], toImage: Mat3, seed: number, bite = false): Uint8Array {
  const rand = rng(seed);
  const waves = Array.from({ length: 6 }, () => ({ n: 3 + Math.floor(rand() * 14), a: 0.004 * rand(), p: rand() * TAU }));
  const dense = edge.flatMap((a, i) => {
    const b = edge[(i + 1) % edge.length]!;
    const steps = Math.max(1, Math.round(Math.hypot(a.x - b.x, a.y - b.y) / 0.3));
    return Array.from({ length: steps }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }));
  });
  const poly = dense.map((p) => {
    const t = Math.atan2(p.y, p.x);
    const k = 1 + waves.reduce((s, w) => s + w.a * Math.cos(w.n * t + w.p), 0);
    return apply(toImage, { x: p.x * k, y: p.y * k });
  });
  const hand = apply(toImage, { x: 12, y: 3 });
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (bite && Math.hypot(x - hand.x, y - hand.y) < 45) continue;
      if (pointInPolygon({ x, y }, poly)) mask[y * W + x] = 255;
    }
  }
  return mask;
}

const VIEWS = [
  { beta: 0.5, gamma: 0.5, sensors: false },
  { beta: 3, gamma: -2, sensors: true },
  { beta: 14, gamma: 6, sensors: true },
];

function look(edge: Vec2[], view: (typeof VIEWS)[number], seed: number, bite = false) {
  const pose = aimAt({ x: 0, y: 0 }, 62, { alpha: 25, beta: view.beta, gamma: view.gamma });
  const toImage = planeToImage(pose, trueK(W, H, 65));
  const rectify = view.sensors
    ? rectification(intrinsics(W, H), planeNormalInCamera(downFromOrientation(view.beta, view.gamma), 0))
    : IDENTITY;
  const contour = contourFromMask(cv, maskOf(edge, toImage, seed, bite), W, H, apply(toImage, { x: -1, y: 1 }));
  const fit = contour && fitShapes(cv, contour, rectify, W, H, apply(toImage, { x: -1, y: 1 }));
  return { fit, rectify, toImage };
}

describe('la bonne forme, sans rien toucher', () => {
  for (const [name, { edge, kind }] of Object.entries(SHAPES)) {
    it(`${name} : 8 parts à moins de 10 % d’écart`, () => {
      const spreads = VIEWS.map((view, i) => {
        const { fit, rectify, toImage } = look(edge, view, i + 1);
        expect(fit, 'forme reconnue').not.toBeNull();
        if (kind) expect(fit!.best).toBe(kind);
        return realSpread(fit![fit!.best]!, rectify, edge, toImage);
      });
      console.log(`[formes] ${name} : écart ${spreads.map((s) => `${(s * 100).toFixed(1)} %`).join(', ')}`);
      expect(Math.max(...spreads)).toBeLessThan(0.1);
    });
  }

  it('une main qui mord le bord ne change pas la forme', () => {
    for (const name of ['rond', 'rectangle']) {
      const { edge, kind } = SHAPES[name]!;
      for (const view of VIEWS) expect(look(edge, view, 9, true).fit?.best, name).toBe(kind);
    }
  });
});
