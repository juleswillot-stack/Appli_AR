/** Garnitures : un morceau touché, les autres retrouvés. */
import { describe, expect, it } from 'vitest';
import { apply, invert, multiply, scaling, translation, type Vec2 } from '../../src/geometry/mat3';
import { findTopping } from '../../src/vision/toppings';
import { handheld, PIZZA, pizzaTexture, Scene, toRgba, type Placed } from '../synth/scene';

const pc = (v: number): string => `${(v * 100).toFixed(0)} %`;

describe('garnitures', () => {
  it('olives, pepperoni, basilic : bien trouvés en 4 touches au plus, presque rien de faux', () => {
    for (const kind of ['olive', 'pepperoni', 'basilic'] as const) {
      const sum = { good: 0, painted: 0, first: 0, all: 0, visible: 0, taps: 0, refused: 0 };
      for (const seed of [3, 7, 12, 20]) {
        const placed: Placed[] = [];
        const scene = new Scene({
          plate: PIZZA, top: pizzaTexture(900, seed, placed), frames: 60, noise: 3, gloss: 0.3, relief: 0.2,
          pose: handheld({ distance: 52, tilt: 6, tiltSwing: 8, roll: 40, drift: 2, alpha0: seed * 37 }),
        });
        const f = seed * 2;
        const w = scene.width;
        const rgba = new Uint8Array(toRgba(scene.render(f)).buffer);
        const at = (p: Placed): Vec2 => scene.pixel(f, { x: (p.x - 0.5) * 30, y: (p.y - 0.5) * 30 });
        // Un morceau recouvert par un autre, posé après lui, n'est plus visible.
        const visible = placed.filter((p, i) => p.kind === kind && !placed.slice(i + 1).some((q) => q.kind !== 'herbe' && Math.hypot(q.x - p.x, q.y - p.y) < q.r * 1.5));
        const mask = new Uint8Array(w * scene.height);
        const marked = (p: Placed): boolean => mask[Math.round(at(p).y) * w + Math.round(at(p).x)] === 1;
        // Comme un utilisateur : il touche un morceau, puis ceux qui manquent encore.
        const queue = [...visible];
        for (let tap = 0; tap < 4 && queue.length > 0; ) {
          const p = queue.shift()!;
          if (marked(p)) continue;
          tap++;
          sum.taps++;
          const r = findTopping(rgba, w, scene.height, scene.outlineInImage(f), at(p));
          if (r) r.mask.forEach((v, i) => v && (mask[i] = 1));
          else sum.refused++;
          if (tap === 1) sum.first += visible.filter(marked).length;
        }
        sum.all += visible.filter(marked).length;
        sum.visible += visible.length;
        const back = multiply(translation(0.5, 0.5), multiply(scaling(1 / 30), invert(scene.truth(f))));
        mask.forEach((v, i) => {
          if (!v) return;
          sum.painted++;
          const q = apply(back, { x: i % w, y: Math.floor(i / w) });
          if (placed.some((o) => o.kind === kind && Math.hypot(o.x - q.x, o.y - q.y) < o.r * 1.35)) sum.good++;
        });
      }
      console.log(
        `[garnitures] ${kind} : ${pc(sum.first / sum.visible)} des morceaux en une touche, ${pc(sum.all / sum.visible)} en ${(sum.taps / 4).toFixed(1)} touches ; ` +
        `${pc(sum.good / sum.painted)} de la surface juste ; ${sum.refused} refus`,
      );
      expect(sum.all / sum.visible).toBeGreaterThan(0.75);
      expect(sum.good / sum.painted).toBeGreaterThan(0.75);
    }
  });
});
