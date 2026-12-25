import { describe, expect, it } from 'vitest';
import {
  apply, chain, clipConvex, homographyFrom4, IDENTITY, invert, isConvex, multiply, pointInPolygon, polygonArea,
  type Vec2,
} from '../../src/geometry/mat3';
import {
  downFromOrientation, intrinsics, planeNormalInCamera, rectification, rotationToOpticalAxis, tiltDeg,
} from '../../src/geometry/camera';
import { applyVec3 } from '../../src/geometry/mat3';
import { worldToCamera, trueTilt, type Pose } from '../synth/camera';

const close = (a: Vec2, b: Vec2, eps = 1e-6): void => {
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(eps);
};

describe('matrices', () => {
  it('inverse et produit', () => {
    const m = [2, 1, 3, 0.5, 4, -1, 0.001, 0.002, 1];
    multiply(m, invert(m)).forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i]!, 10));
  });
  it('homographie exacte par 4 points', () => {
    const src = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const dst = [{ x: 10, y: 20 }, { x: 200, y: 35 }, { x: 180, y: 240 }, { x: -5, y: 190 }];
    const h = homographyFrom4(src, dst);
    src.forEach((p, i) => close(apply(h, p), dst[i]!));
  });
  it('polygones : aire, convexité, inclusion, découpage', () => {
    const sq = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
    expect(polygonArea(sq)).toBe(16);
    expect(isConvex(sq)).toBe(true);
    expect(isConvex([sq[0]!, sq[2]!, sq[1]!, sq[3]!])).toBe(false);
    expect(pointInPolygon({ x: 1, y: 1 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 5, y: 1 }, sq)).toBe(false);
    const shifted = sq.map((p) => ({ x: p.x + 2, y: p.y + 2 }));
    expect(polygonArea(clipConvex(sq, shifted))).toBeCloseTo(4);
    expect(polygonArea(clipConvex(sq, [...shifted].reverse()))).toBeCloseTo(4);
  });
});

describe('gravité et repère caméra', () => {
  it('téléphone à plat, écran vers le haut : la caméra regarde pile vers le bas', () => {
    const n = planeNormalInCamera(downFromOrientation(0, 0), 0);
    expect(tiltDeg(n)).toBeCloseTo(0);
  });
  it('haut du téléphone relevé de 30° : le bas est vers le bas de l’image', () => {
    const n = planeNormalInCamera(downFromOrientation(30, 0), 0);
    expect(n.x).toBeCloseTo(0);
    expect(n.y).toBeCloseTo(0.5);
    expect(n.z).toBeCloseTo(Math.cos(Math.PI / 6));
  });

  const poses: Pose[] = [];
  for (const alpha of [0, 77, 200]) {
    for (const beta of [-40, 0, 25, 60]) {
      for (const gamma of [-35, 0, 20]) {
        for (const screenAngle of [0, 90, 180, 270]) {
          poses.push({ position: { x: 0, y: 0, z: 40 }, alpha, beta, gamma, screenAngle });
        }
      }
    }
  }
  it('correspond à la rotation physique complète, pour toute orientation d’écran', () => {
    for (const p of poses) {
      const n = planeNormalInCamera(downFromOrientation(p.beta, p.gamma), p.screenAngle!);
      const truth = applyVec3(worldToCamera(p), { x: 0, y: 0, z: -1 });
      expect(n.x).toBeCloseTo(truth.x, 9);
      expect(n.y).toBeCloseTo(truth.y, 9);
      expect(n.z).toBeCloseTo(truth.z, 9);
      expect(tiltDeg(n)).toBeCloseTo(trueTilt(p), 6);
    }
  });
  it('même résultat avec les signes opposés d’iOS et d’Android', () => {
    const down = downFromOrientation(20, -15);
    const ios = { x: down.x * 9.81, y: down.y * 9.81, z: down.z * 9.81 };
    const android = { x: -ios.x, y: -ios.y, z: -ios.z };
    const a = planeNormalInCamera(ios, 90);
    const b = planeNormalInCamera(android, 90);
    expect(a.x).toBeCloseTo(b.x);
    expect(a.y).toBeCloseTo(b.y);
    expect(a.z).toBeCloseTo(b.z);
  });
  it('la rotation amène la normale sur l’axe optique et reste une rotation', () => {
    const n = planeNormalInCamera(downFromOrientation(33, 21), 0);
    const R = rotationToOpticalAxis(n);
    const z = applyVec3(R, n);
    expect([z.x, z.y, z.z].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0, 0, 1]);
    const t = [R[0]!, R[3]!, R[6]!, R[1]!, R[4]!, R[7]!, R[2]!, R[5]!, R[8]!];
    multiply(R, t).forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i]!, 10));
  });
  it('sans inclinaison, le redressement ne change rien', () => {
    const H = rectification(intrinsics(480, 853), { x: 0, y: 0, z: 1 });
    close(apply(H, { x: 100, y: 700 }), { x: 100, y: 700 }, 1e-6);
    expect(chain(H, invert(H))[0]).toBeCloseTo(1);
  });
});
