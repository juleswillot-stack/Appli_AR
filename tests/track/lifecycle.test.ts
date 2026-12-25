import { beforeAll, describe, expect, it } from 'vitest';
import { analysisSize } from '../../src/coords';
import { multiply, scaling } from '../../src/geometry/mat3';
import type { CV, Mat } from '../../src/vision/cv';
import { PlateTracker } from '../../src/vision/tracker';
import { loadCv } from '../loadCv';
import { aimAt } from '../synth/camera';
import { handheld, PIZZA, pizzaTexture, Scene } from '../synth/scene';
import { cutSamples, grayMat, lineError, report, runTracker } from './harness';

let cv: CV;
beforeAll(async () => {
  cv = await loadCv();
});

describe('retour sur le plat, mémoire, résolution adaptative', () => {
  it('le téléphone regarde ailleurs puis revient tourné de 130°, plus près : retrouvé en moins d’une seconde', () => {
    const scene = new Scene({
      plate: PIZZA, top: pizzaTexture(), frames: 120, relief: 0.3, gloss: 0.5,
      pose: (i) => {
        // 0–29 : au-dessus ; 30–69 : ailleurs ; 70 et après : de retour, dans une autre pose.
        if (i < 30) return aimAt({ x: 0, y: 0 }, 60, { alpha: i * 0.3, beta: 8, gamma: 0 });
        if (i < 70) return aimAt({ x: 75, y: 20 }, 60, { alpha: 40, beta: 5, gamma: 5 });
        return aimAt({ x: 1, y: -1 + (i - 70) * 0.04 }, 47, { alpha: 130 + (i - 70) * 0.4, beta: 22, gamma: -8 });
      },
    });
    const s = runTracker(cv, scene);
    const away = s.errors.slice(31, 70);
    const back = s.errors.findIndex((e, i) => i >= 70 && e !== null);
    console.log(report('ailleurs puis retour', s));
    console.log(`[suivi] retrouvé ${((back - 70) / scene.fps).toFixed(2)} s après le retour`);
    expect(away.every((e) => e === null)).toBe(true);
    expect(back).toBeGreaterThan(0);
    expect((back - 70) / scene.fps).toBeLessThan(1);
    expect(s.wrong).toBe(0);
  });

  it('aucune fuite : la mémoire WebAssembly ne grossit plus après le démarrage', () => {
    const scene = new Scene({ plate: PIZZA, top: pizzaTexture(), frames: 12, pose: handheld({}) });
    const frames: Mat[] = Array.from({ length: 12 }, (_, i) => grayMat(cv, scene, i));
    const tracker = new PlateTracker(cv);
    const heap = (): number => (cv as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
    const run = (n: number): void => {
      for (let i = 0; i < n; i++) {
        if (i % 60 === 0) tracker.setReference(frames[0]!, scene.outlineInImage(0));
        // Aller-retour dans la séquence, comme un vrai mouvement continu.
        const k = i % 22;
        tracker.track(frames[k < 12 ? k : 22 - k]!);
      }
    };
    run(40);
    const before = heap();
    run(360);
    console.log(`[suivi] mémoire WebAssembly : ${(before / 1e6).toFixed(0)} Mo avant, ${(heap() / 1e6).toFixed(0)} Mo après 360 images`);
    expect(heap()).toBe(before);
    tracker.dispose();
    frames.forEach((f) => f.delete());
  });

  it('changement de résolution en plein suivi : les lignes restent en place', () => {
    const scene = new Scene({ plate: PIZZA, top: pizzaTexture(), frames: 24, pose: handheld({}) });
    const tracker = new PlateTracker(cv);
    const samples = cutSamples(scene);
    const first = grayMat(cv, scene, 0);
    tracker.setReference(first, scene.outlineInImage(0));
    first.delete();
    for (let i = 0; i < 24; i++) {
      const full = grayMat(cv, scene, i);
      const size = analysisSize({ w: scene.width, h: scene.height }, i < 8 ? 480 : i < 16 ? 320 : 400);
      const small = new cv.Mat();
      cv.resize(full, small, new cv.Size(size.w, size.h), 0, 0, cv.INTER_AREA);
      const r = tracker.track(small);
      full.delete();
      small.delete();
      expect(r.H).not.toBeNull();
      const H = multiply(scaling(scene.width / size.w, scene.height / size.h), r.H!);
      expect(lineError(scene, i, H, samples)).toBeLessThan(0.01);
    }
    tracker.dispose();
  });
});
