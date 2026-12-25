/** Cas difficiles : petit gâteau à moitié caché, saut de position, autre plat du même genre. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { CV } from '../../src/vision/cv';
import { PlateTracker } from '../../src/vision/tracker';
import { loadCv } from '../loadCv';
import { CAKE, cakeTexture, handheld, PIZZA, pizzaTexture, Scene, type Plate, type Texture } from '../synth/scene';
import { cutSamples, grayMat, lineError, report, runTracker } from './harness';

let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

const scene = (plate: Plate, top: Texture, hand = false): Scene =>
  new Scene({
    plate, top, frames: 165, relief: 0.3, gloss: 0.4, distortion: 0.015,
    pose: handheld({ distance: 52, tilt: 5, tiltSwing: 8, roll: 18, drift: 3, alpha0: plate.kind === 'rect' ? 74 : 0 }),
    hands: hand ? [{ from: 70, to: 125, mode: 'partial' }] : [],
  });

describe('cas difficiles', () => {
  it('petit gâteau brillant dont la main cache près de la moitié : les lignes restent, justes', () => {
    const s = runTracker(cv, scene(CAKE, cakeTexture(), true), 20);
    console.log(report('petit gâteau, main', s));
    expect(s.shown).toBeGreaterThan(0.95);
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.wrong).toBe(0);
  });

  it('retrouvé en moins d’une seconde depuis n’importe quelle position, sans jamais se tromper', () => {
    for (const [name, sc] of [['pizza', scene(PIZZA, pizzaTexture())], ['gâteau', scene(CAKE, cakeTexture())]] as const) {
      const samples = cutSamples(sc);
      const tracker = new PlateTracker(cv);
      const first = grayMat(cv, sc, 20);
      const waits: number[] = [];
      for (let start = 35; start < 160; start += 14) {
        tracker.setReference(first, sc.outlineInImage(20));
        let wait = 0;
        for (; wait < 30; wait++) {
          const g = grayMat(cv, sc, start + wait);
          const r = tracker.track(g);
          g.delete();
          if (!r.H) continue;
          expect(lineError(sc, start + wait, r.H, samples, 20)).toBeLessThan(0.02);
          break;
        }
        waits.push(wait);
      }
      first.delete();
      tracker.dispose();
      console.log(`[suivi] ${name} : images perdues avant de retrouver le plat : ${waits.join(', ')}`);
      expect(Math.max(...waits)).toBeLessThan(30);
    }
  });

  it('une autre pizza, un autre gâteau : aucune ligne', () => {
    let shown = 0;
    let best = 0;
    for (const [plate, make] of [[PIZZA, pizzaTexture], [CAKE, cakeTexture]] as const) {
      const mine = scene(plate, make());
      const tracker = new PlateTracker(cv);
      const first = grayMat(cv, mine, 20);
      tracker.setReference(first, mine.outlineInImage(20));
      first.delete();
      for (const seed of [101, 102, 103]) {
        const other = scene(plate, make(900, seed), true);
        for (let i = 5; i < 125; i += 6) {
          const g = grayMat(cv, other, i);
          const r = tracker.track(g);
          g.delete();
          if (r.tracking) shown++;
          best = Math.max(best, r.confidence);
        }
      }
      tracker.dispose();
    }
    console.log(`[suivi] autres plats : ${shown} images avec lignes sur 120, meilleure concordance ${(best * 100).toFixed(0)} %`);
    expect(shown).toBe(0);
  });
});
