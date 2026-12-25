/** Scènes volontairement plus dures qu'un plan parfait : relief, reflets, objectif, découpe. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { CV } from '../../src/vision/cv';
import { loadCv } from '../loadCv';
import { handheld, PIZZA, pizzaTexture, Scene } from '../synth/scene';
import { report, runTracker } from './harness';

let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

describe('conditions réalistes', () => {
  it('garnitures en relief (±0,6 cm), reflets mobiles, distorsion de l’objectif, main : < 2 %', () => {
    const scene = new Scene({
      plate: PIZZA, top: pizzaTexture(), frames: 150, noise: 4, relief: 0.6, gloss: 0.8, distortion: 0.03,
      pose: handheld({ still: 5, tilt: 10, tiltSwing: 12, roll: 40, distance: 55 }),
      hands: [{ from: 50, to: 120, mode: 'partial' }],
    });
    const s = runTracker(cv, scene);
    console.log(report('relief + reflets + objectif + main', s));
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.shown).toBeGreaterThan(0.9);
    expect(s.wrong).toBe(0);
  });

  it('les parts s’écartent pendant la découpe (jusqu’à 0,8 cm) : jamais de lignes fausses', () => {
    const scene = new Scene({
      plate: PIZZA, top: pizzaTexture(), frames: 150, relief: 0.3, pose: handheld({ still: 5 }),
      gap: { slices: 8, at: (i) => Math.min(0.8, Math.max(0, (i - 40) / 60)) },
      hands: [{ from: 40, to: 110, mode: 'partial' }],
    });
    const s = runTracker(cv, scene);
    console.log(report('parts qui s’écartent', s));
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.wrong).toBe(0);
  });
});
