/**
 * Caméra virtuelle indépendante du code testé : elle part de l'orientation physique
 * du téléphone (α, β, γ) et projette des points du monde réel (table = plan Z = 0).
 */
import { invert, multiply, type Mat3, type Vec2, type Vec3 } from '../../src/geometry/mat3';

const RAD = Math.PI / 180;

export interface Pose {
  /** Position de la caméra dans le monde, en cm (Z vers le haut). */
  position: Vec3;
  alpha: number;
  beta: number;
  gamma: number;
  /** Rotation de l'écran (0, 90, 180, 270). */
  screenAngle?: number;
}

const rotX = (a: number): Mat3 => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const rotY = (a: number): Mat3 => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const rotZ = (a: number): Mat3 => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
const transpose = (m: Mat3): Mat3 => [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!];

/** Rotation monde → caméra (x droite, y bas, z avant). */
export function worldToCamera(pose: Pose): Mat3 {
  const deviceToWorld = multiply(
    multiply(rotZ(pose.alpha * RAD), rotX(pose.beta * RAD)),
    rotY(pose.gamma * RAD),
  );
  // L'image est redressée pour suivre l'écran.
  const screen = rotZ((pose.screenAngle ?? 0) * RAD);
  const flip: Mat3 = [1, 0, 0, 0, -1, 0, 0, 0, -1];
  return multiply(multiply(flip, screen), transpose(deviceToWorld));
}

export function trueK(w: number, h: number, fovDeg: number): Mat3 {
  const f = Math.max(w, h) / 2 / Math.tan((fovDeg * RAD) / 2);
  return [f, 0, w / 2, 0, f, h / 2, 0, 0, 1];
}

/** Homographie du plan Z = `height` (coordonnées en cm) vers les pixels de l'image. */
export function planeToImage(pose: Pose, K: Mat3, height = 0): Mat3 {
  const R = worldToCamera(pose);
  const { x, y, z } = pose.position;
  const t = [0, 1, 2].map((i) => -(R[i * 3]! * x + R[i * 3 + 1]! * y + R[i * 3 + 2]! * (z - height)));
  const Rt: Mat3 = [R[0]!, R[1]!, t[0]!, R[3]!, R[4]!, t[1]!, R[6]!, R[7]!, t[2]!];
  return multiply(K, Rt);
}

export const imageToPlane = (pose: Pose, K: Mat3, height = 0): Mat3 =>
  invert(planeToImage(pose, K, height));

/** Place la caméra à `distance` cm d'une cible, en la gardant à l'endroit visé de l'image. */
export function aimAt(
  target: Vec2,
  distance: number,
  angles: Omit<Pose, 'position'>,
): Pose {
  const R = worldToCamera({ ...angles, position: { x: 0, y: 0, z: 0 } });
  // Axe optique dans le monde = 3e ligne de R.
  const fwd = { x: R[6]!, y: R[7]!, z: R[8]! };
  return {
    ...angles,
    position: { x: target.x - fwd.x * distance, y: target.y - fwd.y * distance, z: -fwd.z * distance },
  };
}

/** Inclinaison réelle : angle entre l'axe optique et la verticale. */
export function trueTilt(pose: Pose): number {
  const R = worldToCamera(pose);
  return Math.acos(Math.min(1, -R[8]!)) / RAD;
}
