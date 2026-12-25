import { beforeAll, describe, expect, it } from 'vitest';
import type { CV } from '../../src/vision/cv';
import { loadCv } from '../loadCv';
import { CAKE, cakeTexture, handheld, PIZZA, pizzaTexture, Scene } from '../synth/scene';
import { report, runTracker } from './harness';

let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

describe('suivi à main levée', () => {
  it('pizza, avec une main qui coupe : erreur moyenne < 2 % du diamètre', () => {
    const scene = new Scene({
      plate: PIZZA, top: pizzaTexture(), frames: 210, pose: handheld({ still: 5 }),
      hands: [{ from: 60, to: 150, mode: 'partial' }],
    });
    const s = runTracker(cv, scene);
    console.log(report('pizza + main', s));
    expect(s.info.textured).toBe(true);
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.shown).toBeGreaterThan(0.95);
    expect(s.wrong).toBe(0);
  });

  it('gâteau rectangulaire épais, avec une main qui coupe : erreur moyenne < 2 %', () => {
    const scene = new Scene({
      plate: CAKE, top: cakeTexture(), frames: 180, pose: handheld({ still: 5, alpha0: 20, tilt: 15, distance: 52 }),
      hands: [{ from: 50, to: 130, mode: 'partial' }],
    });
    const s = runTracker(cv, scene);
    console.log(report('gâteau + main', s));
    expect(s.info.textured).toBe(true);
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.shown).toBeGreaterThan(0.95);
    expect(s.wrong).toBe(0);
  });
});
