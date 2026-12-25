/** Répartition équitable des garnitures : choisit la rotation des lignes. */
import type { CutPlan } from './cuts';
import { pointInPolygon, type Vec2 } from './mat3';

/** Points d'une garniture, dans le repère unité du plat. */
export type ToppingPoints = readonly Vec2[];

export interface Balance {
  /** Garniture de la part la moins servie, par rapport à sa juste part (1 = parfait). */
  worst: number;
  /** Écart type autour de la juste part. */
  rms: number;
}

/** Quantité de garniture dans chaque part, par rapport à sa juste part. */
export function portions(plan: CutPlan, points: ToppingPoints, weights: readonly number[]): number[] {
  const n = weights.length;
  const counts = new Array<number>(n).fill(0);
  if (plan.cuts.kind === 'radial') {
    const { center, angles } = plan.cuts;
    const first = angles[0]!;
    const TAU = 2 * Math.PI;
    const from = angles.map((a) => a - first);
    for (const p of points) {
      const t = (((Math.atan2(p.y - center.y, p.x - center.x) - first) % TAU) + TAU) % TAU;
      let i = n - 1;
      while (i > 0 && t < from[i]!) i--;
      counts[i]!++;
    }
  } else {
    for (const p of points) {
      const i = plan.pieces.findIndex((piece) => pointInPolygon(p, piece));
      if (i >= 0) counts[i]!++;
    }
  }
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  return counts.map((c, i) => c / total / weights[i]!);
}

export function balance(plan: CutPlan, toppings: readonly ToppingPoints[], weights: readonly number[]): Balance {
  let worst = Infinity;
  let sum = 0;
  let n = 0;
  for (const points of toppings) {
    for (const p of portions(plan, points, weights)) {
      worst = Math.min(worst, p);
      sum += (p - 1) ** 2;
      n++;
    }
  }
  return n === 0 ? { worst: 1, rms: 0 } : { worst, rms: Math.sqrt(sum / n) };
}

/** Essaie chaque découpe et garde la plus équitable (d'abord pour la part la moins servie). */
export function fairest<T>(
  options: readonly T[], plan: (o: T) => CutPlan, toppings: readonly ToppingPoints[], weights: readonly number[],
): { option: T; balance: Balance } {
  let best: { option: T; balance: Balance } | null = null;
  const value = (b: Balance): number => b.worst - 0.5 * b.rms;
  for (const option of options) {
    const b = balance(plan(option), toppings, weights);
    if (!best || value(b) > value(best.balance) + 1e-9) best = { option, balance: b };
  }
  return best!;
}
