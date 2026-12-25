/** Contour irrégulier et contrôle après coupe, sur images synthétiques. */
import { beforeAll, describe, expect, it } from 'vitest';
import { describeCuts, deviations, normalizeWeights, planCuts, shares, type Cuts, type CutPlan } from '../../src/geometry/cuts';
import { intrinsics, rectification } from '../../src/geometry/camera';
import { apply, invert, multiply, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import { shapeOutline, unitToRectified, type FreeShape, type PlateShape } from '../../src/geometry/plate';
import type { CV } from '../../src/vision/cv';
import { detectCuts } from '../../src/vision/cutlines';
import { contourFromMask, fitShapes } from '../../src/vision/fit';
import { loadCv } from '../loadCv';
import { CAKE, cakeTexture, handheld, PIZZA, pizzaTexture, rng, Scene, toRgba, WONKY, type Plate } from '../synth/scene';

let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});
const pc = (v: number): string => `${(v * 100).toFixed(2)} %`;
const pose = (seed: number, distance = 52) => handheld({ distance, tilt: 6, tiltSwing: 8, roll: 40, drift: 2, alpha0: seed * 37 });

/** Forme exacte du dessus du plat, en cm. */
const shapeOf = (p: Plate): PlateShape => {
  if (p.kind === 'rect') {
    const [x, y] = [p.w / 2, p.h / 2];
    return { kind: 'rect', corners: [{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }] };
  }
  const base = { center: { x: 0, y: 0 }, u: { x: p.radius, y: 0 }, v: { x: 0, y: p.radius } };
  if (!p.wobble) return { kind: 'round', ...base };
  const scene = new Scene({ plate: p, top: pizzaTexture(64), frames: 1, pose: pose(0) });
  return { kind: 'free', ...base, radii: scene.outline().map((q) => Math.hypot(q.x, q.y) / p.radius) };
};

describe('contour irrégulier', () => {
  it('bord mesuré sur le masque : parts égales à moins de 3 % près sur la vraie pizza', () => {
    let worst = 0;
    let ellipse = 0;
    for (let i = 0; i < 6; i++) {
      const scene = new Scene({ plate: { ...WONKY, wobble: [[0.07, 1, i], [0.05, 3, 2 * i], [0.025, 5, i]] } as Plate, top: pizzaTexture(), frames: 60, pose: pose(i) });
      const f = 10 * i;
      const [w, h] = [scene.width, scene.height];
      const mask = new Uint8Array(w * h);
      const back = invert(scene.truth(f));
      const p = scene.o.plate as Extract<Plate, { kind: 'round' }>;
      const real = shapeOf(p) as FreeShape;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const q = apply(back, { x, y });
          const k = Math.round((Math.atan2(q.y, q.x) / (2 * Math.PI)) * 180 + 180) % 180;
          mask[y * w + x] = Math.hypot(q.x, q.y) <= real.radii[k]! * p.radius ? 255 : 0;
        }
      }
      const touch = scene.pixel(f, { x: 0, y: 0 });
      // Gravité réelle, comme la donnent les capteurs.
      const rectify = rectification(intrinsics(w, h, 65), normalOf(scene, f));
      const fit = fitShapes(cv, contourFromMask(cv, mask, w, h, touch)!, rectify, w, h, touch)!;
      expect(fit.best).toBe('free');
      const measure = (s: PlateShape): number => {
        const plan = planCuts(s, { parts: 8, rotation: 0.2, layout: 'grid', quarterTurn: false });
        const toCm = multiply(back, multiply(invert(rectify), unitToRectified(s)));
        const c = apply(toCm, (plan.cuts as { center: Vec2 }).center);
        const outline = scene.outline();
        const angles = plan.lines.map((l) => {
          const e = apply(toCm, l.b);
          return Math.atan2(e.y - c.y, e.x - c.x);
        });
        const dir = Math.sign(Math.sin(angles[1]! - angles[0]!));
        const pieces = describeCuts({ kind: 'radial', center: c, angles: dir > 0 ? angles : [...angles].reverse() }, outline).pieces;
        return deviations(shares({ kind: 'round', center: { x: 0, y: 0 }, u: { x: 1, y: 0 }, v: { x: 0, y: 1 } }, pieces), normalizeWeights(8)).spread;
      };
      worst = Math.max(worst, measure(fit.free!));
      ellipse = Math.max(ellipse, measure(fit.round!));
    }
    console.log(`[irrégulier] pire écart réel entre 8 parts : ${pc(worst)} (avec l’ellipse : ${pc(ellipse)})`);
    expect(worst).toBeLessThan(0.03);
  });
});

describe('rond ou irrégulier ?', () => {
  it('un bout de croûte oublié par le modèle ne rend pas une pizza ronde « irrégulière »', () => {
    for (const [from, to, depth] of [[2.8, 3.5, 0.91], [0.2, 1.1, 0.93], [4, 4.9, 0.88]] as const) {
      const scene = new Scene({ plate: PIZZA, top: pizzaTexture(64), frames: 1, pose: pose(1) });
      const [w, h] = [scene.width, scene.height];
      const back = invert(scene.truth(0));
      const mask = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const q = apply(back, { x, y });
          const t = (Math.atan2(q.y, q.x) + 2 * Math.PI) % (2 * Math.PI);
          mask[y * w + x] = Math.hypot(q.x, q.y) <= 15 * (t > from && t < to ? depth : 1) ? 255 : 0;
        }
      }
      const touch = scene.pixel(0, { x: 0, y: 0 });
      const rectify = rectification(intrinsics(w, h, 65), normalOf(scene, 0));
      expect(fitShapes(cv, contourFromMask(cv, mask, w, h, touch)!, rectify, w, h, touch)!.best).toBe('round');
    }
  });
});

function normalOf(scene: Scene, i: number): { x: number; y: number; z: number } {
  // Verticale du monde vue par la caméra : direction des lignes de fuite du plan de la table.
  const H = multiply(invert(scene.K), scene.truth(i));
  const a = { x: H[0]!, y: H[3]!, z: H[6]! };
  const b = { x: H[1]!, y: H[4]!, z: H[7]! };
  const n = { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
  const l = Math.hypot(n.x, n.y, n.z) * (n.z < 0 ? -1 : 1);
  return { x: n.x / l, y: n.y / l, z: n.z / l };
}

interface Trial {
  error: number;
  spreadError: number;
  sure: number;
  ms: number;
}

/** Coupe le plat de travers, le photographie, et compare la mesure de l'app à la vraie. */
function trial(plate: Plate, parts: number, seed: number, o: { width: number; layout?: 'grid' | 'strips'; lost?: boolean; quarterTurn?: boolean; slices?: number; top?: number; frame?: number; color?: [number, number, number]; pixels?: number }): Trial {
  const rand = rng(seed * 101 + parts);
  const shape = shapeOf(plate);
  const outline = shapeOutline(shape);
  const rotation = rand() * 6;
  const plan = planCuts(shape, { parts, rotation, layout: o.layout ?? 'grid', quarterTurn: o.quarterTurn ?? false, slices: o.slices });
  const wobble = (a: number): number => (rand() - 0.5) * 2 * a;
  let real: Cuts;
  if (plan.cuts.kind === 'radial') {
    const step = (2 * Math.PI) / parts;
    const c = plan.cuts.center;
    real = { kind: 'radial', center: { x: c.x + wobble(0.05), y: c.y + wobble(0.05) }, angles: plan.cuts.angles.map((t) => t + wobble(0.16 * step)) };
  } else if (plan.cuts.kind === 'slices') {
    real = { ...plan.cuts, lines: plan.cuts.lines.map(({ a, b }) => ({ a: { x: a.x + wobble(0.12 / parts), y: 0 }, b: { x: b.x + wobble(0.12 / parts), y: 1 } })) };
  } else {
    const nx = plan.cuts.cols[0]!.length + 1;
    const ny = plan.cuts.rows.length + 1;
    const cols = plan.cuts.cols[0]!.map(({ a, b }) => ({ a: { x: a.x + wobble(0.12 / nx), y: 0 }, b: { x: b.x + wobble(0.12 / nx), y: 1 } }));
    real = {
      kind: 'grid', cols: plan.cuts.cols.map(() => cols),
      rows: plan.cuts.rows.map(({ a, b }) => ({ a: { x: 0, y: a.y + wobble(0.12 / ny) }, b: { x: 1, y: b.y + wobble(0.12 / ny) } })),
    };
  }
  const truth: CutPlan = describeCuts(real, outline);
  const cm = unitToRectified(shape);
  const scene = new Scene({
    plate, frames: 60, noise: 3, relief: 0.3, gloss: 0.4, distortion: 0.01, seed,
    width: o.pixels ?? 720, height: Math.round(((o.pixels ?? 720) * 16) / 9), pose: pose(seed), top: plate.kind === 'rect' ? cakeTexture(900, o.top ?? seed + 5) : pizzaTexture(900, seed + 1),
    cuts: { lines: truth.lines.map((l) => ({ a: apply(cm, l.a), b: apply(cm, l.b) })), width: o.width, color: o.color },
  });
  const f = o.frame ?? Math.floor(rand() * 60);
  const m: Mat3 = multiply(scene.truth(f), cm);
  // Plat perdu puis retrouvé : le repère de l'app peut être tourné n'importe comment.
  const candidates = [plan.cuts];
  if (o.lost && plan.cuts.kind === 'radial') candidates[0] = { ...plan.cuts, angles: plan.cuts.angles.map((t) => t + rand() * 0.001 + 1.234) };
  const rgba = new Uint8Array(toRgba(scene.render(f)).buffer);
  const t0 = performance.now();
  const got = detectCuts(rgba, scene.width, scene.height, m, outline, candidates, o.lost ?? false);
  const ms = performance.now() - t0;
  const weights = normalizeWeights(parts);
  const a = deviations(shares(shape, truth.pieces), weights);
  const b = deviations(shares(shape, describeCuts(got.cuts, outline).pieces), weights);
  // Repère tourné : on aligne les parts sur la rotation la plus proche.
  const turns = o.lost ? parts : 1;
  const error = Math.min(...Array.from({ length: turns }, (_, k) => Math.max(...a.each.map((v, i) => Math.abs(v - b.each[(i + k) % parts]!)))));
  return { error, spreadError: Math.abs(a.spread - b.spread), sure: got.sure.filter(Boolean).length / got.sure.length, ms };
}

const CASES: [string, Plate, number[], Parameters<typeof trial>[3]][] = [
  ['pizza, coupe fine (1,5 mm)', PIZZA, [4, 6, 8, 12], { width: 0.15 }],
  ['pizza, fentes de 4 mm', PIZZA, [4, 6, 8, 12], { width: 0.4 }],
  ['pizza sur assiette blanche', PIZZA, [6, 8], { width: 0.3, color: [226, 224, 218] }],
  ['pizza irrégulière', WONKY, [6, 8], { width: 0.3 }],
  ['pizza retrouvée dans un autre sens', PIZZA, [6, 8], { width: 0.3, lost: true }],
  ['pizza en tranches', PIZZA, [4, 6, 8], { width: 0.3, slices: 0.2 }],
  ['gâteau en grille', CAKE, [6, 8, 12], { width: 0.3 }],
  ['gâteau en bandes', CAKE, [5, 8, 12], { width: 0.3, layout: 'strips' }],
];

describe('contrôle après coupe', () => {
  for (const [name, plate, counts, o] of CASES) {
    it(`${name} : écart mesuré juste à 5 points près`, () => {
      const all = counts.flatMap((n) => [1, 2, 3].map((seed) => ({ n, seed, ...trial(plate, n, seed, o) })));
      const mean = (f: (t: Trial) => number): number => all.reduce((a, t) => a + f(t), 0) / all.length;
      const worst = all.reduce((a, b) => (b.spreadError > a.spreadError ? b : a));
      console.log(
        `[contrôle] ${name} : erreur sur l’écart ${pc(mean((t) => t.spreadError))} en moyenne, ${pc(worst.spreadError)} au pire (${worst.n} parts) ; ` +
        `pire part ${pc(Math.max(...all.map((t) => t.error)))} ; coupes vues ${pc(mean((t) => t.sure))} ; ${mean((t) => t.ms).toFixed(0)} ms`,
      );
      expect(mean((t) => t.spreadError)).toBeLessThan(0.02);
      expect(worst.spreadError).toBeLessThan(0.05);
      expect(mean((t) => t.sure)).toBeGreaterThan(0.9);
    });
  }
  it('plat pas encore coupé : presque aucune coupe annoncée', () => {
    let sure = 0;
    let n = 0;
    // Traits affichés : 8 rayons, 4 lignes de grille, 7 ou 12 bandes étroites.
    const cases: [Plate, number, number, 'grid' | 'strips'][] = [
      [PIZZA, 8, 8, 'grid'], [CAKE, 8, 4, 'grid'], [CAKE, 8, 7, 'strips'], [CAKE, 13, 12, 'strips'],
    ];
    for (const [plate, parts, lines, layout] of cases) {
      let here = 0;
      for (const seed of [1, 2, 3, 4]) {
        for (const pixels of [480, 720]) here += trial(plate, parts, seed, { width: 0, layout, pixels }).sure * lines;
      }
      console.log(`[contrôle] plat entier, ${parts} parts (${plate.kind}, ${layout}) : ${Math.round(here)} fausses coupes sur ${8 * lines}`);
      sure += here;
      n += 8 * lines;
    }
    console.log(`[contrôle] plat entier : ${sure} fausses coupes sur ${n}`);
    expect(sure / n).toBeLessThan(0.15);
  });
  it('gâteau entier en 13 bandes très étroites : aucune coupe annoncée', () => {
    const seen = Array.from({ length: 28 }, (_, i) => {
      const q = Math.floor(i / 7);
      const k = i % 7;
      return trial(CAKE, 13, 1 + q * 20 + k, {
        width: 0, layout: 'strips', quarterTurn: true, top: 11, pixels: 480, frame: (k * 13 + q * 5) % 60,
      }).sure;
    });
    console.log(`[contrôle] 13 bandes étroites : ${seen.filter((v) => v > 0).length} gâteaux entiers sur ${seen.length} avec de fausses coupes`);
    expect(Math.max(...seen)).toBe(0);
  });
});
