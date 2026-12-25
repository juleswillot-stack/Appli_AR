import { beforeAll, describe, expect, it } from 'vitest';
import type { CV } from '../../src/vision/cv';
import { loadCv } from '../loadCv';
import { handheld, PIZZA, pizzaTexture, plainTexture, Scene } from '../synth/scene';
import { report, runTracker } from './harness';

let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

describe('occultation, vitesse, plat uni', () => {
  it('occultation totale : lignes masquées, puis relocalisation en moins d’une seconde', () => {
    const scene = new Scene({
      plate: PIZZA, top: pizzaTexture(), frames: 150, pose: handheld({ still: 5, roll: 40, speed: 1.3 }),
      hands: [{ from: 40, to: 85, mode: 'full' }],
    });
    const s = runTracker(cv, scene);
    const during = s.errors.slice(41, 85);
    const back = s.errors.findIndex((e, i) => i >= 85 && e !== null);
    const seconds = (back - 85) / scene.fps;
    console.log(report('occultation totale', s));
    console.log(`[suivi] relocalisation ${seconds.toFixed(2)} s après la fin de l’occultation`);
    expect(during.every((e) => e === null)).toBe(true);
    expect(back).toBeGreaterThan(0);
    expect(seconds).toBeLessThan(1);
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.wrong).toBe(0);
  });

  it('mouvements rapides avec flou de bougé et bruit fort : jamais de lignes fausses', () => {
    const scene = new Scene({
      plate: PIZZA, top: pizzaTexture(), frames: 120, noise: 6, motionSamples: 3,
      pose: handheld({ still: 3, speed: 2.6, drift: 6, roll: 35, tiltSwing: 12 }),
    });
    const s = runTracker(cv, scene);
    console.log(report('rapide + flou', s));
    expect(s.meanError).toBeLessThan(0.02);
    expect(s.shown).toBeGreaterThan(0.9);
    expect(s.wrong).toBe(0);
  });

  it('glaçage uni : signalé comme impossible à suivre, aucune ligne fausse', () => {
    const scene = new Scene({ plate: PIZZA, top: plainTexture(), frames: 40, pose: handheld({ still: 2 }) });
    const s = runTracker(cv, scene);
    console.log(`[suivi] plat uni : ${JSON.stringify(s.info)}, images fausses ${s.wrong}`);
    expect(s.info.textured).toBe(false);
    expect(s.wrong).toBe(0);
  });
});
