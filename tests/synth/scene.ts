/**
 * Générateur de scènes synthétiques : une table texturée, une pizza ou un gâteau avec
 * son épaisseur, filmés par une caméra virtuelle tenue à la main. Une main (avec un
 * couteau) peut passer devant. La position exacte du plat est connue à chaque image.
 */
import { apply, invert, multiply, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import { aimAt, planeToImage, trueK, trueTilt, type Pose } from './camera';

/** Générateur pseudo-aléatoire reproductible. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rgb = [number, number, number];

/** Texture carrée RGB (nombres 0–255), échantillonnée en bilinéaire. */
export class Texture {
  readonly data: Float32Array;
  constructor(readonly size: number) {
    this.data = new Float32Array(size * size * 3);
  }
  fill(fn: (x: number, y: number) => Rgb): this {
    let k = 0;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const c = fn(x, y);
        this.data[k++] = c[0];
        this.data[k++] = c[1];
        this.data[k++] = c[2];
      }
    }
    return this;
  }
  /** Tache aux bords irréguliers. */
  blob(cx: number, cy: number, r: number, color: Rgb, rough: number, rand: () => number, alpha = 1): this {
    const phases = [0, 1, 2, 3].map(() => rand() * 6.28);
    const R = r * (1 + rough) + 2;
    const n = this.size;
    for (let y = Math.max(0, Math.floor(cy - R)); y < Math.min(n, cy + R); y++) {
      for (let x = Math.max(0, Math.floor(cx - R)); x < Math.min(n, cx + R); x++) {
        const dx = x - cx;
        const dy = y - cy;
        const t = Math.atan2(dy, dx);
        let limit = 1;
        phases.forEach((p, i) => (limit += (rough / 2) * Math.sin((i + 2) * t + p)));
        const d = Math.hypot(dx, dy) / (r * limit);
        if (d > 1.05) continue;
        const a = alpha * Math.min(1, (1.05 - d) * 10);
        const shade = 1 - 0.18 * d * d;
        const k = (y * n + x) * 3;
        for (let c = 0; c < 3; c++) {
          this.data[k + c] = this.data[k + c]! * (1 - a) + color[c]! * shade * a;
        }
      }
    }
    return this;
  }
}

/** Bruit de valeur lissé, à plusieurs octaves. */
function valueNoise(seed: number, cells: number): (u: number, v: number) => number {
  const rand = rng(seed);
  const n = 64;
  const grid = Float32Array.from({ length: n * n }, rand);
  const at = (i: number, j: number): number => grid[((j % n) + n) % n * n + (((i % n) + n) % n)]!;
  const one = (x: number, y: number): number => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = at(i, j) * (1 - sx) + at(i + 1, j) * sx;
    const b = at(i, j + 1) * (1 - sx) + at(i + 1, j + 1) * sx;
    return a * (1 - sy) + b * sy;
  };
  return (u, v) =>
    0.55 * one(u * cells, v * cells) + 0.3 * one(u * cells * 2.1, v * cells * 2.1) + 0.15 * one(u * cells * 4.3, v * cells * 4.3);
}

/** Garniture posée sur la texture : position et rayon en fraction de la texture. */
export interface Placed {
  kind: 'pepperoni' | 'olive' | 'basilic' | 'herbe';
  x: number;
  y: number;
  r: number;
}

/** `placed` reçoit la vérité terrain ; `lopsided` tasse les olives d'un côté (0 à 1). */
export function pizzaTexture(size = 900, seed = 3, placed: Placed[] = [], lopsided = 0): Texture {
  const rand = rng(seed);
  const noise = valueNoise(seed + 1, 14);
  const t = new Texture(size).fill((x, y) => {
    const u = x / size;
    const v = y / size;
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    const n = noise(u, v);
    if (r > 0.88) return [196 + 40 * (n - 0.5), 142 + 50 * (n - 0.5), 78 + 40 * (n - 0.5)];
    // Sauce et fromage fondu.
    const cheese = Math.min(1, Math.max(0, (n - 0.42) * 6));
    return [186 + cheese * 52, 62 + cheese * 130, 36 + cheese * 66];
  });
  const put = (kind: Placed['kind'], count: number, rMin: number, rMax: number, color: Rgb, rough: number, alpha = 1): void => {
    for (let i = 0; i < count; i++) {
      const a = rand() * 2 * Math.PI * (kind === 'olive' ? 1 - lopsided : 1);
      const d = Math.sqrt(rand()) * 0.4 * size;
      const jitter = (c: number): number => c * (0.85 + 0.3 * rand());
      const r = (rMin + (rMax - rMin) * rand()) * size;
      placed.push({ kind, x: 0.5 + (d * Math.cos(a)) / size, y: 0.5 + (d * Math.sin(a)) / size, r: r / size });
      t.blob(
        size / 2 + d * Math.cos(a), size / 2 + d * Math.sin(a), r,
        [jitter(color[0]), jitter(color[1]), jitter(color[2])], rough, rand, alpha,
      );
    }
  };
  put('pepperoni', 17, 0.042, 0.052, [168, 40, 30], 0.06); // pepperoni
  put('olive', 22, 0.012, 0.022, [38, 32, 30], 0.2); // olives
  put('basilic', 18, 0.018, 0.034, [62, 104, 44], 0.45); // basilic
  put('herbe', 90, 0.004, 0.009, [96, 52, 28], 0.4, 0.8); // herbes, grillé
  return t;
}

export function cakeTexture(size = 900, seed = 11): Texture {
  const rand = rng(seed);
  const noise = valueNoise(seed + 1, 9);
  const t = new Texture(size).fill((x, y) => {
    const n = noise(x / size, y / size);
    return [92 + 46 * (n - 0.5), 54 + 30 * (n - 0.5), 34 + 22 * (n - 0.5)];
  });
  const place = (r: number): [number, number] => [r + rand() * (size - 2 * r), r + rand() * (size - 2 * r)];
  for (let i = 0; i < 26; i++) {
    const [x, y] = place(30);
    t.blob(x, y, 15 + 13 * rand(), [198, 28, 44], 0.12, rand); // fraises
  }
  for (let i = 0; i < 60; i++) {
    const [x, y] = place(12);
    t.blob(x, y, 5 + 6 * rand(), [240, 226, 200], 0.5, rand); // amandes
  }
  for (let i = 0; i < 160; i++) {
    const [x, y] = place(6);
    t.blob(x, y, 2 + 3 * rand(), [40 + 180 * rand(), 40 + 160 * rand(), 60 + 160 * rand()], 0.2, rand);
  }
  return t;
}

/** Glaçage uni : presque aucune texture, le suivi doit le dire. */
export function plainTexture(size = 256): Texture {
  return new Texture(size).fill((x, y) => {
    const v = 226 + 6 * Math.sin(x / size) - 5 * (y / size);
    return [v, v - 6, v - 16];
  });
}

export function tableTexture(size = 900, seed = 21): Texture {
  const noise = valueNoise(seed, 5);
  const grain = valueNoise(seed + 1, 40);
  return new Texture(size).fill((x, y) => {
    const u = x / size;
    const v = y / size;
    const plank = Math.floor(u * 7);
    const seam = Math.abs(u * 7 - Math.round(u * 7)) < 0.02 ? 0.55 : 1;
    const g = 0.8 + 0.25 * noise(u * 3 + plank, v * 0.4) + 0.2 * (grain(u * 2, v * 0.15) - 0.5);
    return [88 * g * seam, 66 * g * seam, 48 * g * seam];
  });
}

export type Plate =
  | { kind: 'round'; radius: number; height: number; wobble?: [size: number, waves: number, phase: number][] }
  | { kind: 'rect'; w: number; h: number; height: number };

/** Rayon du bord dans la direction `t` : pizza irrégulière si `wobble` est donné. */
export const edgeAt = (p: Extract<Plate, { kind: 'round' }>, t: number): number =>
  p.radius * (p.wobble ?? []).reduce((s, [size, waves, phase]) => s + size * Math.cos(waves * t + phase), 1);

export interface HandEvent {
  /** Images de début et de fin. */
  from: number;
  to: number;
  /** partial : l'avant-bras traverse le plat (avec son ombre) ; full : la main masque tout. */
  mode: 'partial' | 'full';
}

export interface SceneOptions {
  plate: Plate;
  top: Texture;
  table?: Texture;
  width?: number;
  height?: number;
  fovDeg?: number;
  frames: number;
  fps?: number;
  /** Pose de la caméra à l'image i. */
  pose: (i: number) => Pose;
  hands?: HandEvent[];
  /** Écart-type du bruit du capteur (niveaux sur 255). */
  noise?: number;
  /** Flou de bougé : nombre de sous-images moyennées sur 1/60 s. */
  motionSamples?: number;
  seed?: number;
  /** Relief des garnitures, en cm : le dessus n'est plus un plan parfait. */
  relief?: number;
  /** Distorsion radiale de l'objectif (k1, rayon normalisé par la demi-diagonale). */
  distortion?: number;
  /** Reflets brillants qui se déplacent avec le point de vue (0 à 1). */
  gloss?: number;
  /** Coupes au couteau, en cm sur le dessus du plat, visibles à partir de l'image `from`. */
  cuts?: { lines: { a: Vec2; b: Vec2 }[]; width: number; from?: number; color?: Rgb };
  /** Écartement des parts en cm à l'image i (le plat est en train d'être coupé). */
  gap?: { slices: number; at: (i: number) => number };
}

export interface Frame {
  width: number;
  height: number;
  /** RGB, 3 octets par pixel. */
  rgb: Uint8ClampedArray;
}

const DEG = Math.PI / 180;

/** Trajectoire « à main levée » : translation, rotation, inclinaison et zoom mêlés. */
export function handheld(o: {
  distance?: number;
  tilt?: number;
  tiltSwing?: number;
  roll?: number;
  drift?: number;
  zoom?: number;
  speed?: number;
  /** Images immobiles au début (verrouillage). */
  still?: number;
  alpha0?: number;
  fps?: number;
}): (i: number) => Pose {
  const { distance = 60, tilt = 12, tiltSwing = 8, roll = 25, drift = 4, zoom = 0.12, speed = 1, still = 0, alpha0 = 0, fps = 30 } = o;
  return (i) => {
    const t = (Math.max(0, i - still) / fps) * speed;
    const ease = Math.min(1, t / 0.6);
    const s = (f: number, p = 0): number => ease * (Math.sin(2 * Math.PI * f * t + p) - Math.sin(p));
    // Tremblement naturel de la main.
    const shake = 0.12 * s(3.1, 1) + 0.08 * s(4.7, 2);
    return aimAt(
      { x: drift * s(0.23, 0.4) + shake, y: drift * s(0.31, 1.1) + shake * 0.7 },
      distance * (1 + zoom * s(0.19, 0.2)),
      { alpha: alpha0 + roll * s(0.17, 0.3) + shake * 2, beta: tilt + tiltSwing * s(0.21), gamma: tiltSwing * 0.6 * s(0.27, 0.5) },
    );
  };
}

export class Scene {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly K: Mat3;
  private readonly table: Texture;
  private readonly noiseTile: Float32Array;

  constructor(readonly o: SceneOptions) {
    this.width = o.width ?? 480;
    this.height = o.height ?? 854;
    this.fps = o.fps ?? 30;
    this.K = trueK(this.width, this.height, o.fovDeg ?? 65);
    this.table = o.table ?? tableTexture();
    const rand = rng((o.seed ?? 1) + 99);
    this.noiseTile = Float32Array.from({ length: 65536 }, () => {
      // Somme de 4 uniformes ≈ gaussienne d'écart-type 1.
      return (rand() + rand() + rand() + rand() - 2) * Math.sqrt(3);
    });
  }

  pose(i: number): Pose {
    return this.o.pose(i);
  }

  /** Vérité terrain : dessus du plat (cm) → pixels de l'image i. */
  truth(i: number): Mat3 {
    return planeToImage(this.pose(i), this.K, this.o.plate.height);
  }

  /** Vérité terrain : image `ref` → image i, pour le plan du dessus du plat. */
  truthBetween(ref: number, i: number): Mat3 {
    return multiply(this.truth(i), invert(this.truth(ref)));
  }

  tilt(i: number): number {
    return trueTilt(this.pose(i));
  }

  /** Point réel du dessus du plat (cm) → pixel, distorsion de l'objectif comprise. */
  pixel(i: number, p: Vec2): Vec2 {
    return this.distort(apply(this.truth(i), p));
  }

  private distort(p: Vec2): Vec2 {
    const k = this.o.distortion ?? 0;
    if (!k) return p;
    const cx = this.width / 2;
    const cy = this.height / 2;
    const r2 = ((p.x - cx) ** 2 + (p.y - cy) ** 2) / (cx * cx + cy * cy);
    const f = 1 + k * r2;
    return { x: cx + (p.x - cx) * f, y: cy + (p.y - cy) * f };
  }

  /** Pixel réel de l'image i → point du dessus du plat, en cm. */
  plate(i: number, p: Vec2): Vec2 {
    const k = this.o.distortion ?? 0;
    const cx = this.width / 2;
    const cy = this.height / 2;
    let q = p;
    for (let it = 0; k && it < 8; it++) {
      const f = 1 + k * (((q.x - cx) ** 2 + (q.y - cy) ** 2) / (cx * cx + cy * cy));
      q = { x: cx + (p.x - cx) / f, y: cy + (p.y - cy) / f };
    }
    return apply(invert(this.truth(i)), q);
  }

  /** Contour réel du dessus du plat, en cm. */
  outline(): Vec2[] {
    const p = this.o.plate;
    if (p.kind === 'round') {
      return Array.from({ length: 180 }, (_, k) => {
        const t = (k / 180) * 2 * Math.PI;
        const r = edgeAt(p, t);
        return { x: r * Math.cos(t), y: r * Math.sin(t) };
      });
    }
    return [
      { x: -p.w / 2, y: -p.h / 2 }, { x: p.w / 2, y: -p.h / 2 },
      { x: p.w / 2, y: p.h / 2 }, { x: -p.w / 2, y: p.h / 2 },
    ];
  }

  outlineInImage(i: number): Vec2[] {
    return this.outline().map((p) => this.pixel(i, p));
  }

  /** Diamètre apparent (rond) ou diagonale apparente (rectangle), en pixels. */
  diameter(i: number): number {
    const pts = this.outlineInImage(i);
    if (this.o.plate.kind === 'rect') {
      return (Math.hypot(pts[0]!.x - pts[2]!.x, pts[0]!.y - pts[2]!.y) + Math.hypot(pts[1]!.x - pts[3]!.x, pts[1]!.y - pts[3]!.y)) / 2;
    }
    let sum = 0;
    for (let k = 0; k < 90; k++) sum += Math.hypot(pts[k]!.x - pts[k + 90]!.x, pts[k]!.y - pts[k + 90]!.y);
    return sum / 90;
  }

  render(i: number): Frame {
    const n = Math.max(1, this.o.motionSamples ?? 1);
    const acc = new Float32Array(this.width * this.height * 3);
    for (let s = 0; s < n; s++) this.shoot(i + (n > 1 ? (s / n - 0.5) * 0.5 : 0), acc);
    for (let k = 0; k < acc.length; k++) acc[k]! /= n;
    this.hand(i, acc);
    return this.sensor(i, acc);
  }

  /** Rendu géométrique : dessus du plat, flanc, ombre, table. */
  private shoot(i: number, acc: Float32Array): void {
    const { width: w, height: h, o } = this;
    const { plate, top } = o;
    const pose = this.pose(i);
    const toTop = invert(planeToImage(pose, this.K, plate.height));
    const toMid = invert(planeToImage(pose, this.K, plate.height / 2));
    const toTable = invert(planeToImage(pose, this.K, 0));
    const inside = (x: number, y: number): boolean =>
      plate.kind === 'round'
        ? Math.hypot(x, y) <= (plate.wobble ? edgeAt(plate, Math.atan2(y, x)) : plate.radius)
        : Math.abs(x) <= plate.w / 2 && Math.abs(y) <= plate.h / 2;
    const sx = plate.kind === 'round' ? 2 * plate.radius : plate.w;
    const sy = plate.kind === 'round' ? 2 * plate.radius : plate.h;
    const tableSize = 110;
    const out: Rgb = [0, 0, 0];
    const sample = (t: Texture, u: number, v: number): void => {
      const n = t.size;
      const x = Math.min(n - 1.001, Math.max(0, u * n - 0.5));
      const y = Math.min(n - 1.001, Math.max(0, v * n - 0.5));
      const xi = x | 0;
      const yi = y | 0;
      const fx = x - xi;
      const fy = y - yi;
      const a = (yi * n + xi) * 3;
      const b = a + n * 3;
      const d = t.data;
      for (let c = 0; c < 3; c++) {
        out[c as 0 | 1 | 2] =
          (d[a + c]! * (1 - fx) + d[a + 3 + c]! * fx) * (1 - fy) + (d[b + c]! * (1 - fx) + d[b + 3 + c]! * fx) * fy;
      }
    };
    const relief = o.relief ?? 0;
    const bumps = valueNoise(77, 11);
    const gloss = o.gloss ?? 0;
    const slices = o.gap?.slices ?? 0;
    const gap = o.gap ? o.gap.at(i) : 0;
    const knife = o.cuts && i >= (o.cuts.from ?? 0) ? o.cuts : null;
    const k1 = o.distortion ?? 0;
    const cx = w / 2;
    const cy = h / 2;
    const diag2 = cx * cx + cy * cy;
    let k = 0;
    for (let py0 = 0; py0 < h; py0++) {
      for (let px0 = 0; px0 < w; px0++, k += 3) {
        // Pixel réel → pixel idéal (inversion de la distorsion par point fixe).
        let x = px0;
        let y = py0;
        if (k1) {
          for (let it = 0; it < 3; it++) {
            const f = 1 + k1 * (((x - cx) ** 2 + (y - cy) ** 2) / diag2);
            x = cx + (px0 - cx) / f;
            y = cy + (py0 - cy) / f;
          }
        }
        let q = toTop[6]! * x + toTop[7]! * y + toTop[8]!;
        let px = (toTop[0]! * x + toTop[1]! * y + toTop[2]!) / q;
        let py = (toTop[3]! * x + toTop[4]! * y + toTop[5]!) / q;
        if (inside(px, py)) {
          let shine = 0;
          if (relief) {
            // Le long du rayon, la position varie linéairement avec la hauteur.
            const qt = toTable[6]! * x + toTable[7]! * y + toTable[8]!;
            const bx = (toTable[0]! * x + toTable[1]! * y + toTable[2]!) / qt;
            const by = (toTable[3]! * x + toTable[4]! * y + toTable[5]!) / qt;
            const ax = px;
            const ay = py;
            for (let it = 0; it < 3; it++) {
              const z = 1 + (relief * (bumps(px / sx + 0.5, py / sy + 0.5) - 0.5) * 2) / plate.height;
              px = bx + (ax - bx) * z;
              py = by + (ay - by) * z;
            }
          }
          if (gloss) {
            // Reflets fixes par rapport à la lampe : ils glissent sur la garniture.
            const b = bumps(px / sx + 0.5 + pose.position.x / 60, py / sy + 0.5 + pose.position.y / 60);
            shine = b > 0.66 ? Math.min(1, (b - 0.66) * 12) * 150 * gloss : 0;
          }
          let dark = false;
          if (gap > 0) {
            const a = ((Math.atan2(py, px) / (2 * Math.PI)) * slices + slices) % slices;
            const mid = ((Math.floor(a) + 0.5) / slices) * 2 * Math.PI;
            const ux = px - gap * Math.cos(mid);
            const uy = py - gap * Math.sin(mid);
            const a2 = ((Math.atan2(uy, ux) / (2 * Math.PI)) * slices + slices) % slices;
            dark = Math.floor(a2) !== Math.floor(a);
            px = ux;
            py = uy;
          }
          if (dark) {
            out[0] = 58;
            out[1] = 42;
            out[2] = 30;
            shine = 0;
          } else {
            // Pizza irrégulière : la croûte suit le bord.
            const k = plate.kind === 'round' && plate.wobble ? plate.radius / edgeAt(plate, Math.atan2(py, px)) : 1;
            sample(top, (px * k) / sx + 0.5, (py * k) / sy + 0.5);
          }
          if (knife) {
            let near = Infinity;
            for (const { a, b } of knife.lines) {
              const ex = b.x - a.x;
              const ey = b.y - a.y;
              const f = Math.max(0, Math.min(1, ((px - a.x) * ex + (py - a.y) * ey) / (ex * ex + ey * ey)));
              near = Math.min(near, Math.hypot(px - a.x - f * ex, py - a.y - f * ey));
            }
            // Fente aux bords doux, qui laisse voir la planche.
            const depth = Math.min(1, Math.max(0, (knife.width / 2 - near) / 0.05 + 0.5));
            for (const c of [0, 1, 2] as const) out[c] = out[c] * (1 - depth) + (knife.color ?? [58, 42, 30])[c] * depth;
          }
          acc[k]! += out[0] + shine;
          acc[k + 1]! += out[1] + shine;
          acc[k + 2]! += out[2] + shine;
          continue;
        }
        q = toTable[6]! * x + toTable[7]! * y + toTable[8]!;
        const tx = (toTable[0]! * x + toTable[1]! * y + toTable[2]!) / q;
        const ty = (toTable[3]! * x + toTable[4]! * y + toTable[5]!) / q;
        q = toMid[6]! * x + toMid[7]! * y + toMid[8]!;
        const mx = (toMid[0]! * x + toMid[1]! * y + toMid[2]!) / q;
        const my = (toMid[3]! * x + toMid[4]! * y + toMid[5]!) / q;
        if (inside(tx, ty) || inside(mx, my)) {
          acc[k]! += 132;
          acc[k + 1]! += 92;
          acc[k + 2]! += 54;
          continue;
        }
        sample(this.table, (((tx / tableSize + 0.5) % 1) + 1) % 1, (((ty / tableSize + 0.5) % 1) + 1) % 1);
        const near = inside(tx * 0.94, ty * 0.94) ? 0.72 : 1;
        acc[k]! += out[0] * near;
        acc[k + 1]! += out[1] * near;
        acc[k + 2]! += out[2] * near;
      }
    }
  }

  /** Avant-bras, main et couteau, avec leur propre texture mobile. */
  private hand(i: number, acc: Float32Array): void {
    const e = (this.o.hands ?? []).find((ev) => i >= ev.from && i < ev.to);
    if (!e) return;
    const { width: w, height: h } = this;
    const p = (i - e.from) / Math.max(1, e.to - e.from);
    if (e.mode === 'full') {
      for (let y = 0, k = 0; y < h; y++) {
        for (let x = 0; x < w; x++, k += 3) {
          const s = 0.75 + 0.12 * Math.sin(x / 37 + p * 5) + 0.1 * Math.sin(y / 53 - p * 4);
          acc[k] = 205 * s;
          acc[k + 1] = 150 * s;
          acc[k + 2] = 122 * s;
        }
      }
      return;
    }
    // Le bras entre par la droite, avance vers le centre, scie d'avant en arrière, repart.
    const reach = Math.sin(Math.PI * p);
    const saw = 0.03 * Math.sin(p * 40);
    const hx = w * (1.12 - 0.62 * reach + saw);
    const hy = h * (0.62 - 0.14 * reach + saw);
    const ax = w * 1.4;
    const ay = h * 1.05;
    const arm = w * 0.13;
    const len = Math.hypot(ax - hx, ay - hy);
    const dx = (ax - hx) / len;
    const dy = (ay - hy) / len;
    for (let y = 0, k = 0; y < h; y++) {
      for (let x = 0; x < w; x++, k += 3) {
        const along = (x - hx) * dx + (y - hy) * dy;
        const side = -(x - hx) * dy + (y - hy) * dx;
        const cl = Math.max(0, along);
        const d = Math.hypot(along - cl, side);
        if (d < arm) {
          const s = 0.95 - 0.35 * (d / arm) ** 2 + 0.06 * Math.sin(along / 7) * Math.sin(side / 5);
          const sleeve = along > w * 0.35;
          acc[k] = (sleeve ? 58 : 214) * s;
          acc[k + 1] = (sleeve ? 84 : 158) * s;
          acc[k + 2] = (sleeve ? 140 : 128) * s;
        } else if (Math.hypot(along - Math.max(0, along) - 14, side - w * 0.1) < arm * 1.15) {
          // Ombre portée du bras, molle.
          for (let c = 0; c < 3; c++) acc[k + c]! *= 0.6;
        } else if (along < 0 && along > -w * 0.3 && Math.abs(side) < w * 0.022) {
          const s = 0.85 + 0.15 * Math.sin(along / 11);
          acc[k] = 196 * s;
          acc[k + 1] = 202 * s;
          acc[k + 2] = 210 * s;
        }
      }
    }
  }

  /** Optique et capteur : léger flou, vignettage, dérive d'exposition, bruit. */
  private sensor(i: number, acc: Float32Array): Frame {
    const { width: w, height: h } = this;
    const rgb = new Uint8ClampedArray(w * h * 3);
    const noise = this.o.noise ?? 3;
    const gain = 1 + 0.06 * Math.sin(i / 23);
    const offset = Math.imul(i + 1, 40503) & 0xffff;
    for (let y = 0, k = 0; y < h; y++) {
      const up = y > 0 ? -w * 3 : 0;
      const dn = y < h - 1 ? w * 3 : 0;
      for (let x = 0; x < w; x++) {
        const lf = x > 0 ? -3 : 0;
        const rt = x < w - 1 ? 3 : 0;
        const r2 = ((x / w - 0.5) ** 2 + (y / h - 0.5) ** 2) * 2;
        const g = gain * (1 - 0.18 * r2);
        const nz = noise * this.noiseTile[(y * 251 + x * 7 + ((x * y) >> 3) + offset) & 0xffff]!;
        for (let c = 0; c < 3; c++, k++) {
          const v = 0.4 * acc[k]! + 0.15 * (acc[k + lf]! + acc[k + rt]! + acc[k + up]! + acc[k + dn]!);
          rgb[k] = v * g + nz;
        }
      }
    }
    return { width: w, height: h, rgb };
  }
}

export function toGray(f: Frame): Uint8Array {
  const g = new Uint8Array(f.width * f.height);
  for (let i = 0, k = 0; i < g.length; i++, k += 3) {
    g[i] = (f.rgb[k]! * 77 + f.rgb[k + 1]! * 150 + f.rgb[k + 2]! * 29) >> 8;
  }
  return g;
}

export function toRgba(f: Frame): Uint8ClampedArray {
  const out = new Uint8ClampedArray(f.width * f.height * 4);
  for (let i = 0, k = 0; i < out.length; i += 4, k += 3) {
    out[i] = f.rgb[k]!;
    out[i + 1] = f.rgb[k + 1]!;
    out[i + 2] = f.rgb[k + 2]!;
    out[i + 3] = 255;
  }
  return out;
}

export const PIZZA: Plate = { kind: 'round', radius: 15, height: 1.5 };
/** Pizza maison : bosse d'un côté, creux de l'autre (rayon de 12,6 à 17 cm environ). */
export const WONKY: Plate = {
  kind: 'round', radius: 15, height: 1.5, wobble: [[0.07, 1, 0.6], [0.05, 3, 1.1], [0.025, 5, 2.4]],
};
export const CAKE: Plate = { kind: 'rect', w: 24, h: 17, height: 5 };
export { DEG };
