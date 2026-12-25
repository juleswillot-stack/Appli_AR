/**
 * LE test central : les parts sont-elles égales dans le monde réel ?
 * Chaîne complète : téléphone incliné → contour projeté → capteurs → redressement →
 * ajustement → découpe → lignes dans l'image → retour sur le plan réel → aires.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { downFromOrientation, intrinsics, planeNormalInCamera, rectification } from '../../src/geometry/camera';
import { gridFactors, planCuts, type CutOptions } from '../../src/geometry/cuts';
import { apply, clipConvex, IDENTITY, multiply, polygonArea, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import { rectSize, unitToImage, type PlateShape } from '../../src/geometry/plate';
import type { CV } from '../../src/vision/cv';
import { fitShapes } from '../../src/vision/fit';
import { loadCv } from '../loadCv';
import { aimAt, imageToPlane, planeToImage, trueK, trueTilt, type Pose } from '../synth/camera';

const W = 480;
const H = 854;
let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

type Real = { kind: 'round'; rx: number; ry: number } | { kind: 'rect'; w: number; h: number };

/** Contour réel, en cm, tourné de `turn` radians sur la table. */
function outline(real: Real, turn: number): Vec2[] {
  const pts: Vec2[] = [];
  if (real.kind === 'round') {
    for (let i = 0; i < 720; i++) {
      const t = (i / 720) * 2 * Math.PI;
      pts.push({ x: real.rx * Math.cos(t), y: real.ry * Math.sin(t) });
    }
  } else {
    const { w, h } = real;
    pts.push({ x: -w / 2, y: -h / 2 }, { x: w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }, { x: -w / 2, y: h / 2 });
  }
  return pts.map((p) => ({
    x: p.x * Math.cos(turn) - p.y * Math.sin(turn),
    y: p.x * Math.sin(turn) + p.y * Math.cos(turn),
  }));
}

/** Aires réelles des parts : le vrai plat est découpé par les lignes affichées. */
function realAreas(shape: PlateShape, o: CutOptions, toWorld: Mat3, plate: Vec2[]): number[] {
  const m = (p: Vec2): Vec2 => apply(toWorld, p);
  if (shape.kind === 'round') {
    const { lines } = planCuts(shape, o);
    const c = m(lines[0]!.a);
    // Chaque rayon est prolongé bien au-delà du bord, puis le secteur est limité au vrai plat.
    const angles = lines.map((l) => {
      const p = m(l.b);
      return Math.atan2(p.y - c.y, p.x - c.x);
    });
    const first = angles[0]!;
    const full = 2 * Math.PI;
    const turn = Math.sign(Math.sin(angles[1]! - first) || 1) || 1;
    const sorted = angles.map((a) => ((turn * (a - first)) % full + full) % full).sort((a, b) => a - b);
    return sorted.map((a, i) => {
      const b = sorted[i + 1] ?? full;
      const arc = Array.from({ length: 9 }, (_, k) => first + turn * (a + ((b - a) * k) / 8));
      // Deux demi-secteurs : chacun est convexe, même pour N = 2.
      return [arc.slice(0, 5), arc.slice(4)].reduce((sum, half) => {
        const fan = [c, ...half.map((t) => ({ x: c.x + 60 * Math.cos(t), y: c.y + 60 * Math.sin(t) }))];
        return sum + polygonArea(clipConvex(fan, plate));
      }, 0);
    });
  }
  if (shape.kind !== 'rect') throw new Error('rectangle attendu');
  const { w, h } = rectSize(shape);
  const { cols, rows } = gridFactors(o.parts, w, h, o.layout);
  const areas: number[] = [];
  const edge = (i: number, n: number): number => (i === 0 ? -0.08 : i === n ? 1.08 : i / n);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const cell = [
        { x: edge(i, cols), y: edge(j, rows) },
        { x: edge(i + 1, cols), y: edge(j, rows) },
        { x: edge(i + 1, cols), y: edge(j + 1, rows) },
        { x: edge(i, cols), y: edge(j + 1, rows) },
      ].map(m);
      areas.push(polygonArea(clipConvex(cell, plate)));
    }
  }
  return areas;
}

interface Case {
  real: Real;
  beta: number;
  gamma: number;
  trueFov?: number;
  sensorError?: number;
  noSensors?: boolean;
  turn?: number;
  jitter?: number;
}

/** Écart d'aire maximal (plus grande part − plus petite) / moyenne, pour N de 2 à 16. */
function worstSpread(c: Case): { spread: number; tilt: number } {
  const angles = { alpha: 35, beta: c.beta, gamma: c.gamma };
  const pose: Pose = aimAt({ x: 1.5, y: -1 }, 62, angles);
  const K = trueK(W, H, c.trueFov ?? 65);
  const plate = outline(c.real, c.turn ?? 0.4);
  const toImage = planeToImage(pose, K);
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  const contour = plate.map((p) => {
    const q = apply(toImage, p);
    return { x: q.x + rnd() * (c.jitter ?? 0), y: q.y + rnd() * (c.jitter ?? 0) };
  });
  for (const p of contour) expect(p.x > 4 && p.y > 4 && p.x < W - 4 && p.y < H - 4).toBe(true);

  const e = c.sensorError ?? 0;
  const rectify = c.noSensors
    ? IDENTITY
    : rectification(intrinsics(W, H), planeNormalInCamera(downFromOrientation(c.beta + e, c.gamma - e), 0));
  const fit = fitShapes(cv, { hull: contour, edge: contour, solidity: 1 }, rectify, W, H, apply(toImage, { x: 0, y: 0 }));
  expect(fit).not.toBeNull();
  expect(fit!.best).toBe(c.real.kind);
  const shape = c.real.kind === 'round' ? fit!.round! : fit!.rect!;
  const toWorld = multiply(imageToPlane(pose, K), unitToImage(shape, rectify));
  const total = polygonArea(plate);

  let spread = 0;
  for (let parts = 2; parts <= 16; parts++) {
    for (const layout of ['grid', 'strips'] as const) {
      const areas = realAreas(shape, { parts, rotation: 0.2, layout, quarterTurn: false }, toWorld, plate);
      expect(areas).toHaveLength(parts);
      const sum = areas.reduce((a, b) => a + b, 0);
      expect(Math.abs(sum / total - 1)).toBeLessThan(0.002);
      spread = Math.max(spread, (Math.max(...areas) - Math.min(...areas)) / (total / parts));
    }
  }
  return { spread, tilt: trueTilt(pose) };
}

const pizza: Real = { kind: 'round', rx: 15, ry: 15 };
const oval: Real = { kind: 'round', rx: 16, ry: 12 };
const cake: Real = { kind: 'rect', w: 26, h: 18 };
const square: Real = { kind: 'rect', w: 20, h: 20 };

describe('parts égales dans le plan réel (N = 2 à 16)', () => {
  for (const [name, real] of Object.entries({ pizza, oval, cake, square })) {
    it(`${name}, inclinaison de 0 à 45°, capteurs simulés : écart < 3 %`, () => {
      const rows: string[] = [];
      for (const beta of [0, 5, 10, 15, 20, 25, 30, 35, 40, 45]) {
        for (const gamma of beta <= 30 ? [0, -beta / 2] : [0]) {
          const r = worstSpread({ real, beta, gamma, jitter: 0.6 });
          rows.push(`${r.tilt.toFixed(0)}°:${(r.spread * 100).toFixed(2)}%`);
          expect(r.spread).toBeLessThan(0.03);
        }
      }
      console.log(`[aires] ${name} ${rows.join(' ')}`);
    });
  }

  /**
   * Robustesse. Une erreur sur K ou sur la gravité laisse un petit résidu PROJECTIF que
   * l'ajustement affine n'absorbe pas : le centre est décalé d'environ
   * (rayon/distance)·tan(inclinaison)·erreur. L'erreur croît donc avec l'inclinaison, d'où
   * la jauge de l'écran de visée, verte sous 10°.
   */
  const worstOver = (tilts: number[], fovs: number[], errors: number[]): number => {
    let worst = 0;
    for (const real of [pizza, cake]) {
      for (const beta of tilts) {
        for (const trueFov of fovs) {
          for (const sensorError of errors) {
            worst = Math.max(worst, worstSpread({ real, beta, gamma: 0, trueFov, sensorError, jitter: 0.6 }).spread);
          }
        }
      }
    }
    return worst;
  };

  it('zone verte (≤ 10°), champ réel de 60 à 70° et capteurs faux de 0,5° : écart < 3 %', () => {
    const worst = worstOver([0, 5, 10], [60, 70], [-0.5, 0.5]);
    console.log(`[aires] zone verte, calibration imparfaite : pire écart ${(worst * 100).toFixed(2)} %`);
    expect(worst).toBeLessThan(0.03);
  });

  it('mesure (sans seuil exigé) : effet d’une mauvaise calibration selon l’inclinaison', () => {
    for (const [tilt, fovs, errors] of [
      [10, [60, 70], [-1, 1]],
      [25, [60, 70], [0]],
      [25, [60, 70], [-1, 1]],
      [25, [55, 75], [-1, 1]],
    ] as [number, number[], number[]][]) {
      const w = worstOver([tilt], fovs, errors);
      console.log(`[aires] ${tilt}°, champ réel ${fovs.join('/')}°, capteurs ±${errors[errors.length - 1]}° : ${(w * 100).toFixed(1)} %`);
      expect(w).toBeLessThan(0.15);
    }
  });

  it('sans capteurs : écart < 3 % pile au-dessus (≤ 1,5°), et le rectangle reste juste même incliné', () => {
    const spread = (real: Real, beta: number): number =>
      worstSpread({ real, beta, gamma: 0, noSensors: true, jitter: 0.6 }).spread;
    console.log(
      `[aires] sans capteurs, pizza : ${[0, 1.5, 5, 10].map((b) => `${b}°:${(spread(pizza, b) * 100).toFixed(1)}%`).join(' ')}` +
        ` | gâteau 25° : ${(spread(cake, 25) * 100).toFixed(1)}%`,
    );
    expect(spread(pizza, 0)).toBeLessThan(0.03);
    expect(spread(pizza, 1.5)).toBeLessThan(0.03);
    expect(spread(cake, 25)).toBeLessThan(0.03);
  });
});
