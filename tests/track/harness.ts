/** Fait passer une scène synthétique dans le suivi et mesure l'erreur réelle des lignes. */
import { planCuts } from '../../src/geometry/cuts';
import { apply, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import type { CV, Mat } from '../../src/vision/cv';
import { PlateTracker, type ReferenceInfo } from '../../src/vision/tracker';
import { toGray, type Scene } from '../synth/scene';

export interface RunStats {
  info: ReferenceInfo;
  /** Erreur moyenne des lignes affichées, en fraction du diamètre du plat. */
  meanError: number;
  p95Error: number;
  maxError: number;
  /** Part des images où les lignes sont affichées. */
  shown: number;
  /** Images où des lignes fausses (> 4 % du diamètre) ont été affichées. */
  wrong: number;
  /** Par image : erreur, ou null si les lignes sont masquées. */
  errors: (number | null)[];
  relocalizations: number[];
  meanMs: number;
  p95Ms: number;
}

/** Points répartis le long des lignes de coupe réelles, en cm sur le dessus du plat. */
export function cutSamples(scene: Scene, parts = 8): Vec2[] {
  const p = scene.o.plate;
  const pts: Vec2[] = [];
  if (p.kind === 'round') {
    const { lines } = planCuts(
      { kind: 'round', center: { x: 0, y: 0 }, u: { x: p.radius, y: 0 }, v: { x: 0, y: p.radius } },
      { parts, rotation: 0.3, layout: 'grid', quarterTurn: false },
    );
    for (const l of lines) for (const t of [0, 0.25, 0.5, 0.75, 1]) pts.push({ x: l.b.x * t * p.radius, y: l.b.y * t * p.radius });
  } else {
    for (const u of [0, 0.25, 0.5, 0.75, 1]) for (const v of [0, 0.25, 0.5, 0.75, 1]) pts.push({ x: (u - 0.5) * p.w, y: (v - 0.5) * p.h });
  }
  return pts;
}

export function grayMat(cv: CV, scene: Scene, i: number): Mat {
  const m = new cv.Mat(scene.height, scene.width, cv.CV_8UC1);
  m.data.set(toGray(scene.render(i)));
  return m;
}

/**
 * Erreur moyenne (fraction du diamètre) entre les lignes affichées et leur vraie position à
 * l'image i. Les pixels réels tiennent compte de la distorsion de l'objectif.
 */
export function lineError(scene: Scene, i: number, H: Mat3, samples: Vec2[], ref = 0): number {
  let sum = 0;
  for (const p of samples) {
    const a = apply(H, scene.pixel(ref, p));
    const b = scene.pixel(i, p);
    sum += Math.hypot(a.x - b.x, a.y - b.y);
  }
  return sum / samples.length / scene.diameter(i);
}

export function runTracker(cv: CV, scene: Scene, from = 0): RunStats {
  const tracker = new PlateTracker(cv);
  const samples = cutSamples(scene);
  const first = grayMat(cv, scene, from);
  const info = tracker.setReference(first, scene.outlineInImage(from));
  first.delete();
  const errors: (number | null)[] = [];
  const ms: number[] = [];
  const relocalizations: number[] = [];
  for (let i = from; i < scene.o.frames; i++) {
    const g = grayMat(cv, scene, i);
    const r = tracker.track(g);
    g.delete();
    ms.push(r.ms);
    if (r.relocalized) relocalizations.push(i);
    errors.push(r.H ? lineError(scene, i, r.H, samples, from) : null);
  }
  tracker.dispose();
  const shown = errors.filter((e): e is number => e !== null);
  const sorted = [...shown].sort((a, b) => a - b);
  const times = [...ms].sort((a, b) => a - b);
  return {
    info,
    meanError: shown.reduce((a, b) => a + b, 0) / Math.max(1, shown.length),
    p95Error: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    maxError: sorted[sorted.length - 1] ?? 0,
    shown: shown.length / errors.length,
    wrong: shown.filter((e) => e > 0.04).length,
    errors,
    relocalizations,
    meanMs: ms.reduce((a, b) => a + b, 0) / ms.length,
    p95Ms: times[Math.floor(times.length * 0.95)] ?? 0,
  };
}

export function report(name: string, s: RunStats): string {
  const pc = (v: number): string => `${(v * 100).toFixed(2)} %`;
  return (
    `[suivi] ${name} : erreur moyenne ${pc(s.meanError)}, 95e centile ${pc(s.p95Error)}, max ${pc(s.maxError)} ; ` +
    `lignes affichées ${pc(s.shown)} ; images fausses ${s.wrong} ; ${s.meanMs.toFixed(1)} ms/image (95e : ${s.p95Ms.toFixed(1)})`
  );
}
