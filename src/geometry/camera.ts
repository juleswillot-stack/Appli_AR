/**
 * Caméra et gravité.
 *
 * Repère caméra (celui de l'image) : x à droite, y vers le bas, z vers l'avant.
 * Repère appareil (W3C) : x à droite du téléphone, y vers le haut du téléphone,
 * z sortant de l'écran vers l'utilisateur. La caméra arrière regarde donc vers -z.
 */
import { chain, invert, type Mat3, type Vec3 } from './mat3';

/** Champ de vision par défaut sur le GRAND côté de l'image. */
export const DEFAULT_FOV_DEG = 65;
/** Au-delà, le flanc du gâteau fausse le contour : on demande de se placer au-dessus. */
export const MAX_LOCK_TILT_DEG = 25;

const RAD = Math.PI / 180;

/** Matrice intrinsèque K pour une image de w × h pixels. */
export function intrinsics(w: number, h: number, fovLongSideDeg = DEFAULT_FOV_DEG): Mat3 {
  const f = Math.max(w, h) / 2 / Math.tan((fovLongSideDeg * RAD) / 2);
  return [f, 0, w / 2, 0, f, h / 2, 0, 0, 1];
}

export function unit(v: Vec3): Vec3 {
  const n = Math.hypot(v.x, v.y, v.z);
  if (!(n > 1e-9)) throw new Error('Vecteur nul');
  return { x: v.x / n, y: v.y / n, z: v.z / n };
}

/**
 * Direction du bas (gravité) dans le repère appareil, à partir de DeviceOrientation.
 * L'orientation W3C est R = Rz(α)·Rx(β)·Ry(γ) ; le bas du monde (0,0,-1) vu de
 * l'appareil est l'opposé de la 3e ligne de R. α (le cap) n'intervient pas.
 */
export function downFromOrientation(betaDeg: number, gammaDeg: number): Vec3 {
  const b = betaDeg * RAD;
  const g = gammaDeg * RAD;
  return {
    x: Math.cos(b) * Math.sin(g),
    y: -Math.sin(b),
    z: -Math.cos(b) * Math.cos(g),
  };
}

/**
 * Normale du plan (horizontal) du plat dans le repère caméra, orientée vers l'avant.
 *
 * `device` peut être la gravité OU son opposé : iOS et Android donnent des signes
 * contraires pour `accelerationIncludingGravity`. Comme la caméra regarde le plat
 * par le dessus, on choisit simplement le sens où la normale s'éloigne de la caméra.
 *
 * `screenAngleDeg` est `screen.orientation.angle` : le flux vidéo est redressé par le
 * système pour suivre l'écran, il faut donc tourner la gravité de la même façon.
 */
export function planeNormalInCamera(device: Vec3, screenAngleDeg: number): Vec3 {
  const a = screenAngleDeg * RAD;
  const sx = Math.cos(a) * device.x - Math.sin(a) * device.y;
  const sy = Math.sin(a) * device.x + Math.cos(a) * device.y;
  const cam = unit({ x: sx, y: -sy, z: -device.z });
  return cam.z < 0 ? { x: -cam.x, y: -cam.y, z: -cam.z } : cam;
}

/** Angle entre l'axe optique et la verticale, en degrés (0 = pile au-dessus). */
export function tiltDeg(normal: Vec3): number {
  return Math.acos(Math.min(1, Math.max(-1, unit(normal).z))) / RAD;
}

/** Rotation minimale qui amène `n` sur l'axe optique (0,0,1) — formule de Rodrigues. */
export function rotationToOpticalAxis(normal: Vec3): Mat3 {
  const n = unit(normal);
  const c = n.z;
  if (c < -0.999999) throw new Error('La caméra tourne le dos au plat');
  // v = n × z = (n.y, -n.x, 0)
  const vx = n.y;
  const vy = -n.x;
  const k = 1 / (1 + c);
  return [
    1 - k * vy * vy, k * vx * vy, vy,
    k * vx * vy, 1 - k * vx * vx, -vx,
    -vy, vx, c,
  ];
}

/** H = K · R · K⁻¹ : image → image vue exactement du dessus. */
export function rectification(K: Mat3, normal: Vec3): Mat3 {
  return chain(K, rotationToOpticalAxis(normal), invert(K));
}
