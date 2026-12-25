/** Téléphone lent ou qui chauffe : la résolution d'analyse baisse, les lignes doivent rester justes. */
import { describe, expect, it } from 'vitest';
import { analysisSize, ANALYSIS_LEVELS } from '../../src/coords';
import { multiply, scaling } from '../../src/geometry/mat3';
import type { Mat } from '../../src/vision/cv';
import { PlateTracker } from '../../src/vision/tracker';
import { scenes } from '../e2e/scenes';
import { loadCv } from '../loadCv';
import { handheld, PIZZA, pizzaTexture, Scene } from '../synth/scene';
import { cutSamples, grayMat, lineError } from './harness';

const base = scenes.gateau();
const far = new Scene({
  ...base.o, plate: PIZZA, top: pizzaTexture(), pose: handheld({ distance: 90, tilt: 5, tiltSwing: 9, roll: 22, drift: 3 }),
});
const REF = 6;
/** Une image sur deux, comme un téléphone à la peine : main, objectif couvert, puis retour. */
const ORDER = [
  ...Array.from({ length: 80 }, (_, i) => REF + 2 * i),
  ...Array.from({ length: 82 }, (_, i) => 164 - 2 * i),
  ...Array.from({ length: 35 }, (_, i) => 2 * i),
];

describe('téléphone lent', () => {
  for (const [name, scene] of [['gâteau', base], ['pizza vue de loin', far]] as const) {
    it(`${name} : aucune ligne fausse, à toutes les résolutions d’analyse`, async () => {
      const cv = await loadCv();
      const samples = cutSamples(scene);
      const images = new Map<number, Mat>([...new Set(ORDER)].map((i) => [i, grayMat(cv, scene, i)]));
      for (const level of ANALYSIS_LEVELS) {
        const tracker = new PlateTracker(cv);
        tracker.setReference(images.get(REF)!, scene.outlineInImage(REF));
        const size = analysisSize({ w: scene.width, h: scene.height }, level);
        const errors: number[] = [];
        for (const i of ORDER) {
          const small = new cv.Mat();
          cv.resize(images.get(i)!, small, new cv.Size(size.w, size.h), 0, 0, cv.INTER_AREA);
          const { H } = tracker.track(small);
          small.delete();
          if (H) errors.push(lineError(scene, i, multiply(scaling(scene.width / size.w, scene.height / size.h), H), samples, REF));
        }
        tracker.dispose();
        const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
        const max = Math.max(...errors);
        console.log(`[lent] ${name}, ${level} px : ${errors.length}/${ORDER.length} images, moyenne ${(mean * 100).toFixed(2)} %, max ${(max * 100).toFixed(2)} %`);
        expect(errors.length / ORDER.length).toBeGreaterThan(0.9);
        expect(mean).toBeLessThan(0.02);
        expect(max).toBeLessThan(0.04);
      }
      for (const m of images.values()) m.delete();
    });
  }
});
