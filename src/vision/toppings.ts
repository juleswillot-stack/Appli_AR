/**
 * Garnitures : à partir d'un morceau touché (olive, pepperoni…), retrouve tous les morceaux de
 * la même couleur et de taille comparable sur le plat.
 */
import { pointInPolygon, type Vec2 } from '../geometry/mat3';

export interface Topping {
  /** 1 là où se trouve la garniture, à la taille de l'image d'analyse. */
  mask: Uint8Array<ArrayBuffer>;
  /** Nombre approximatif de morceaux. */
  pieces: number;
  color: [number, number, number];
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Moyenne glissante (carré de côté 2r + 1), trois fois de suite : proche d'un flou gaussien. */
function smooth(values: Float32Array, w: number, h: number, r: number): void {
  const line = new Float32Array(Math.max(w, h));
  const pass = (start: number, step: number, n: number): void => {
    for (let k = 0; k < n; k++) line[k] = values[start + k * step]!;
    const at = (k: number): number => line[Math.min(n - 1, Math.max(0, k))]!;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += at(k);
    for (let k = 0; k < n; k++) {
      values[start + k * step] = sum / (2 * r + 1);
      sum += at(k + r + 1) - at(k - r);
    }
  };
  for (let i = 0; i < 2; i++) {
    for (let y = 0; y < h; y++) pass(y * w, 1, w);
    for (let x = 0; x < w; x++) pass(x, w, h);
  }
}

/** Couleurs perceptuelles (CIE Lab), adoucies : un vrai pepperoni est marbré et brillant. */
function toLab(rgba: Uint8Array, w: number, h: number, blur: number): [Float32Array, Float32Array, Float32Array] {
  const n = w * h;
  const lab: [Float32Array, Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  for (let i = 0; i < n; i++) {
    const R = LINEAR[rgba[i * 4]!]!;
    const G = LINEAR[rgba[i * 4 + 1]!]!;
    const B = LINEAR[rgba[i * 4 + 2]!]!;
    const X = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
    const Y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
    const Z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    lab[0][i] = 116 * Y - 16;
    lab[1][i] = 500 * (X - Y);
    lab[2][i] = 200 * (Y - Z);
  }
  for (const channel of lab) smooth(channel, w, h, blur);
  return lab;
}

/** Bouche les trous d'un morceau (reflet, herbe posée dessus). */
function fillHoles(blob: readonly number[], w: number): number[] {
  let x0 = Infinity;
  let x1 = 0;
  let y0 = Infinity;
  let y1 = 0;
  for (const i of blob) {
    const x = i % w;
    const y = (i - x) / w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  // Cadre d'un pixel autour du morceau : tout ce que l'extérieur atteint n'est pas un trou.
  const bw = x1 - x0 + 3;
  const bh = y1 - y0 + 3;
  const solid = new Uint8Array(bw * bh);
  for (const i of blob) solid[(Math.floor(i / w) - y0 + 1) * bw + (i % w) - x0 + 1] = 1;
  const outside = new Uint8Array(bw * bh);
  flood(0, bw, bh, (j) => !solid[j], outside);
  const out: number[] = [];
  for (let y = 1; y < bh - 1; y++) {
    for (let x = 1; x < bw - 1; x++) if (!outside[y * bw + x]) out.push((y + y0 - 1) * w + x + x0 - 1);
  }
  return out;
}

/** Remplit les pixels voisins de `start` acceptés par `ok` ; s'arrête au-delà de `max`. */
function flood(start: number, w: number, h: number, ok: (i: number) => boolean, seen: Uint8Array, max = Infinity): number[] {
  const out = [start];
  seen[start] = 1;
  for (let k = 0; k < out.length && out.length <= max; k++) {
    const i = out[k]!;
    const x = i % w;
    const add = (j: number): void => {
      if (!seen[j] && ok(j)) {
        seen[j] = 1;
        out.push(j);
      }
    };
    if (x > 0) add(i - 1);
    if (x < w - 1) add(i + 1);
    if (i >= w) add(i - w);
    if (i < w * (h - 1)) add(i + w);
  }
  return out;
}

/**
 * 1 pour un disque ou un ovale plein, bien moins pour une flaque de sauce tortueuse : aire
 * comparée à celle de l'ellipse de même étalement.
 */
function compactness(blob: readonly number[], w: number): number {
  const n = blob.length;
  let mx = 0;
  let my = 0;
  for (const i of blob) {
    mx += i % w;
    my += Math.floor(i / w);
  }
  mx /= n;
  my /= n;
  let xx = 1 / 12;
  let yy = 1 / 12;
  let xy = 0;
  for (const i of blob) {
    const dx = (i % w) - mx;
    const dy = Math.floor(i / w) - my;
    xx += (dx * dx) / n;
    yy += (dy * dy) / n;
    xy += (dx * dy) / n;
  }
  return n / (4 * Math.PI * Math.sqrt(Math.max(1e-6, xx * yy - xy * xy)));
}

const COMPACT = 0.78;
const LOOSE = 0.5;
/** La luminosité compte moins que la teinte : une ombre ne change pas la garniture. */
const LIGHT = 0.6;

export function findTopping(rgba: Uint8Array, w: number, h: number, polygon: readonly Vec2[], touch: Vec2): Topping | null {
  if (!pointInPolygon(touch, polygon)) return null;
  const n = w * h;
  const inside = new Uint8Array(n);
  let plate = 0;
  for (let y = 0; y < h; y++) {
    // Une ligne de l'image coupe le contour en segments : bien plus rapide que pixel par pixel.
    const xs: number[] = [];
    polygon.forEach((a, k) => {
      const b = polygon[(k + 1) % polygon.length]!;
      if (a.y > y !== b.y > y) xs.push(((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x);
    });
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k]!)); x <= Math.min(w - 1, xs[k + 1]!); x++) {
        inside[y * w + x] = 1;
        plate++;
      }
    }
  }
  if (plate < 400) return null;
  const [L, A, B] = toLab(rgba, w, h, Math.max(1, Math.round(Math.sqrt(plate) / 260)));

  // Couleur touchée : médiane d'un petit carré, insensible à un reflet ponctuel.
  const cx = Math.round(touch.x);
  const cy = Math.round(touch.y);
  const around: number[] = [];
  for (let y = Math.max(0, cy - 3); y <= Math.min(h - 1, cy + 3); y++) {
    for (let x = Math.max(0, cx - 3); x <= Math.min(w - 1, cx + 3); x++) around.push(y * w + x);
  }
  const med = (c: Float32Array): number => around.map((i) => c[i]!).sort((a, b) => a - b)[around.length >> 1]!;
  const far = new Float32Array(n);
  const measure = (color: readonly number[]): void => {
    for (let i = 0; i < n; i++) {
      far[i] = inside[i]
        ? Math.hypot(LIGHT * (L[i]! - color[0]!), A[i]! - color[1]!, B[i]! - color[2]!)
        : Infinity;
    }
  };
  measure([med(L), med(A), med(B)]);
  const start = around.reduce((a, b) => (far[b]! < far[a]! ? b : a));
  const smallest = Math.max(12, plate * 0.0002);
  let largest = plate * 0.1;

  /** Élargit la tolérance de couleur, et garde celle où la taille du morceau est stable. */
  const settle = (compact: number): { t: number; blob: number[] } | null => {
    const levels: { t: number; blob: number[] }[] = [];
    let leak = false;
    for (let t = 5; t <= 40; t += 1.5) {
      const raw = far[start]! < t ? flood(start, w, h, (i) => far[i]! < t, new Uint8Array(n), largest) : [];
      const blob = raw.length > largest ? raw : raw.length > 0 ? fillHoles(raw, w) : raw;
      // La couleur touchée se prolonge dans la sauce ou la croûte : on s'arrête juste avant.
      // (Aux premiers paliers, un morceau encore piqueté de bruit n'est pas une fuite.)
      const loose = blob.length >= smallest && compactness(blob, w) < compact;
      const found = levels.some((l) => l.blob.length >= smallest);
      leak = blob.length > largest || (loose && (found || t > 13));
      if (leak) break;
      levels.push({ t, blob: loose ? [] : blob });
    }
    let best: { t: number; blob: number[] } | null = null;
    let bestGrowth = Infinity;
    levels.forEach((level, k) => {
      const size = level.blob.length;
      if (k === 0 || size < smallest) return;
      const next = levels[k + 1]?.blob.length ?? size * (leak ? 1.5 : 1);
      const growth = (next - levels[k - 1]!.blob.length) / size + 0.004 * k;
      if (growth < bestGrowth) {
        bestGrowth = growth;
        best = level;
      }
    });
    return best;
  };
  // Forme pleine d'abord (olive, rondelle), puis irrégulière (basilic, brocoli, lanière).
  let compact = COMPACT;
  let best = settle(compact);
  if (!best) {
    // Une forme irrégulière et grande serait plutôt une flaque de sauce.
    compact = LOOSE;
    largest = plate * 0.02;
    best = settle(compact);
  }
  // Trop petit ou fondu dans le décor : mieux vaut le dire.
  if (!best) return null;
  // Deuxième passe avec la couleur moyenne du morceau, plus sûre que celle du point touché.
  const { blob: first } = best;
  const mean = [L, A, B].map((c) => first.reduce((a, i) => a + c[i]!, 0) / first.length);
  measure(mean);
  best = settle(compact) ?? best;

  const mask = new Uint8Array(n);
  const sizes: number[] = [];
  const size = best.blob.length;
  const keep = (blob: readonly number[]): void => {
    sizes.push(blob.length);
    for (const j of blob) mask[j] = 1;
  };
  // De la tolérance la plus large à la plus stricte : deux rondelles collées se séparent quand
  // la tolérance baisse, alors qu'une seule est reconnue tout de suite, en entier.
  // Forme irrégulière : les autres morceaux ne sont cherchés que si la couleur tranche vraiment
  // avec le plat (basilic, brocoli). Sinon, seul le morceau touché est marqué.
  const typicalColor = [L, A, B].map((c) => {
    const values: number[] = [];
    for (let i = 0; i < n; i += 7) if (inside[i]) values.push(c[i]!);
    return values.sort((a, b) => a - b)[values.length >> 1]!;
  });
  const contrast = Math.hypot(LIGHT * (mean[0]! - typicalColor[0]!), mean[1]! - typicalColor[1]!, mean[2]! - typicalColor[2]!);
  const steps = compact === COMPACT || contrast > 35 ? [1, 0.9, 0.8, 0.7, 0.6] : [];
  for (const k of steps) {
    const t = best.t * k;
    const seen = mask.slice();
    for (let i = 0; i < n; i++) {
      if (seen[i] || far[i]! >= t) continue;
      const blob = fillHoles(flood(i, w, h, (j) => far[j]! < t, seen), w);
      const ratio = blob.length / size;
      if (blob.length < 8 || ratio < 0.2 || blob.length > largest) continue;
      if (ratio < 2 && compactness(blob, w) >= (ratio < 0.5 ? compact * 0.9 : compact)) keep(blob);
      // Deux ou trois morceaux inséparables, à la dernière tolérance seulement.
      else if (k === 0.6 && ratio < 4 && compactness(blob, w) >= 0.6) keep(blob);
    }
  }
  // Le morceau touché compte toujours, même si sa forme est inhabituelle.
  if (!mask[start]) {
    keep(best.blob);
  }
  const typical = [...sizes].sort((a, b) => a - b)[sizes.length >> 1]!;
  const pieces = sizes.reduce((a, s) => a + Math.max(1, Math.round(s / typical)), 0);
  const c = start * 4;
  return { mask, pieces, color: [rgba[c]!, rgba[c + 1]!, rgba[c + 2]!] };
}
