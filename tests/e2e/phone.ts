/** Téléphone simulé : capteurs, lecture du numéro d'image, mesures face à la vérité terrain. */
import type { Page } from '@playwright/test';
import { videoToScreen } from '../../src/coords';
import type { CutPlan } from '../../src/geometry/cuts';
import { apply, polygonArea, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import type { Scene } from '../synth/scene';
import { CODE } from './scenes';

export interface AppState {
  phase: string;
  fps: number;
  timings: { capture: number; vision: number; draw: number };
  shortSide: number;
  parts: number;
  plan: CutPlan | null;
  plate: { kind: 'round' | 'rect' | 'free'; outline: Vec2[]; size: { w: number; h: number }; tilt: number | null; detected: boolean; unitToReference: Mat3 } | null;
  track: { tracking: boolean; confidence: number; ms: number; relocalized: boolean } | null;
  unitToVideo: Mat3 | null;
  video: { w: number; h: number };
  sizes: number[];
  turn: number;
  toppings: number[];
  check: { tracked: boolean; sure: boolean[]; measure: { each: number[]; spread: number } | null } | null;
  grips: { id: 'center' | { line: number; end: 'a' | 'b' }; pos: Vec2 }[];
}

/** Une image affichée : numéro de l'image d'origine et position des lignes. */
export interface Sample {
  t: number;
  frame: number | null;
  unitToVideo: Mat3 | null;
  hint: string | null;
}

/** À injecter avant la page : orientation du téléphone cohérente avec chaque image de la vidéo. */
export async function simulateSensors(page: Page, scene: Scene): Promise<void> {
  const angles = Array.from({ length: scene.o.frames }, (_, i) => {
    const { alpha, beta, gamma } = scene.pose(i);
    return [alpha, beta, gamma];
  });
  await page.addInitScript(
    ({ angles, CODE }) => {
      const read = (data: Uint8ClampedArray, w: number, scale: number): number | null => {
        let index = 0;
        let ones = 0;
        for (let b = 0; b < CODE.bits; b++) {
          const y = Math.round((CODE.y + (b + 0.5) * CODE.cell) * scale);
          const x = Math.round((CODE.x + CODE.width / 2) * scale);
          const on = data[(y * w + x) * 4]! > 125 ? 1 : 0;
          ones += on;
          if (b < CODE.bits - 1) index |= on << b;
        }
        return ones % 2 === 0 && index < angles.length ? index : null;
      };
      const canvas = document.createElement('canvas');
      canvas.width = CODE.width;
      canvas.height = CODE.y + CODE.bits * CODE.cell;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const current = (): number | null => {
        const video = document.querySelector('video');
        if (!video?.videoWidth || video.readyState < 2) return null;
        ctx.drawImage(video, 0, 0);
        return read(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, 1);
      };
      setInterval(() => {
        const [alpha, beta, gamma] = angles[current() ?? 0]!;
        // Un simple Event : DeviceOrientationEvent n'est pas constructible dans WebKit.
        window.dispatchEvent(Object.assign(new Event('deviceorientation'), { alpha, beta, gamma }));
      }, 20);

      type Hook = {
        state(): { unitToVideo: unknown };
        analysis(): { rgba: ArrayBuffer; size: { w: number } } | null;
        reference(): { rgba: ArrayBuffer; size: { w: number } } | null;
      };
      const frameOf = (a: { rgba: ArrayBuffer; size: { w: number } } | null): number | null =>
        a ? read(new Uint8ClampedArray(a.rgba), a.size.w, a.size.w / 480) : null;
      Object.assign(window, {
        __frames: {
          video: current,
          shown: () => frameOf((window as unknown as { __app: Hook }).__app.analysis()),
          reference: () => frameOf((window as unknown as { __app: Hook }).__app.reference()),
        },
        /** Relève chaque image affichée pendant `ms` millisecondes. */
        __record: (ms: number) =>
          new Promise((resolve) => {
            const app = (window as unknown as { __app: Hook }).__app;
            const out: unknown[] = [];
            const start = performance.now();
            let last: unknown = null;
            const tick = (): void => {
              const a = app.analysis();
              if (a && a !== last) {
                last = a;
                const hint = document.getElementById('hint')!;
                out.push({
                  t: performance.now() - start, frame: frameOf(a), unitToVideo: app.state().unitToVideo,
                  hint: hint.hidden ? null : hint.textContent,
                });
              }
              if (performance.now() - start < ms) requestAnimationFrame(tick);
              else resolve(out);
            };
            tick();
          }),
      });
    },
    { angles, CODE },
  );
}

export const state = (page: Page): Promise<AppState> =>
  page.evaluate(() => (window as unknown as { __app: { state(): unknown } }).__app.state()) as Promise<AppState>;

export const record = (page: Page, ms: number): Promise<Sample[]> =>
  page.evaluate((ms) => (window as unknown as { __record(ms: number): Promise<unknown> }).__record(ms), ms) as Promise<Sample[]>;

export const referenceFrame = (page: Page): Promise<number | null> =>
  page.evaluate(() => (window as unknown as { __frames: { reference(): number | null } }).__frames.reference());

/** Numéro de l'image affichée (en direct ou figée). */
export const shownFrame = (page: Page): Promise<number | null> =>
  page.evaluate(() => (window as unknown as { __frames: { shown(): number | null } }).__frames.shown());

/** Attend que la vidéo passe par l'une des images [from, to], et renvoie son numéro. */
export async function waitForFrame(page: Page, from: number, to: number): Promise<number> {
  const handle = await page.waitForFunction(
    ([from, to]) => {
      const f = (window as unknown as { __frames: { video(): number | null } }).__frames.video();
      return f !== null && f >= from! && f <= to! ? { f } : null;
    },
    [from, to],
    { polling: 15, timeout: 20_000 },
  );
  return (await handle.jsonValue())!.f;
}

/** Pixel de la vidéo → pixel de l'écran, comme l'application l'affiche. */
export function onScreen(page: Page, scene: Scene, p: Vec2): Vec2 {
  const view = page.viewportSize()!;
  return apply(videoToScreen({ w: scene.width, h: scene.height }, { w: view.width, h: view.height }), p);
}

/**
 * Erreur moyenne des lignes affichées à l'image `i`, en fraction du diamètre : chaque ligne
 * posée à l'image de référence doit rester sur les mêmes points réels du plat.
 */
export function anchorError(scene: Scene, s: { frame: number; unitToVideo: Mat3 }, refFrame: number, unitToRef: Mat3, plan: CutPlan): number {
  let sum = 0;
  let n = 0;
  for (const { a, b } of plan.lines) {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const unit = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const real = scene.plate(refFrame, apply(unitToRef, unit));
      const wanted = scene.pixel(s.frame, real);
      const got = apply(s.unitToVideo, unit);
      sum += Math.hypot(got.x - wanted.x, got.y - wanted.y);
      n++;
    }
  }
  return sum / n / scene.diameter(s.frame);
}

/** Écart relatif (max − min) / moyenne entre les aires réelles des parts d'un plat rond. */
export function realAreaSpread(scene: Scene, frame: number, unitToVideo: Mat3, plan: CutPlan): number {
  const p = scene.o.plate;
  if (p.kind !== 'round') throw new Error('réservé aux plats ronds');
  // Les rayons affichés sont prolongés jusqu'au vrai bord du plat.
  const ends = plan.lines.map((l) => {
    const c = scene.plate(frame, apply(unitToVideo, l.a));
    const e = scene.plate(frame, apply(unitToVideo, l.b));
    const dx = e.x - c.x;
    const dy = e.y - c.y;
    const A = dx * dx + dy * dy;
    const B = c.x * dx + c.y * dy;
    const t = (-B + Math.sqrt(B * B - A * (c.x * c.x + c.y * c.y - p.radius ** 2))) / A;
    return { c, angle: Math.atan2(c.y + t * dy, c.x + t * dx) };
  });
  const sorted = [...ends].sort((a, b) => a.angle - b.angle);
  const areas = sorted.map(({ c, angle }, k) => {
    const next = sorted[(k + 1) % sorted.length]!.angle + (k + 1 === sorted.length ? 2 * Math.PI : 0);
    const arc = Array.from({ length: 41 }, (_, j) => {
      const t = angle + ((next - angle) * j) / 40;
      return { x: p.radius * Math.cos(t), y: p.radius * Math.sin(t) };
    });
    return polygonArea([c, ...arc]);
  });
  const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
  return (Math.max(...areas) - Math.min(...areas)) / mean;
}

/** Écart moyen entre le contour proposé et le vrai bord du dessus, en fraction du diamètre. */
export function contourError(scene: Scene, frame: number, unitToRef: Mat3, outline: readonly Vec2[]): number {
  const real = scene.outlineInImage(frame);
  const pts = outline.map((p) => apply(unitToRef, p));
  let sum = 0;
  for (const p of pts) {
    let best = Infinity;
    real.forEach((a, i) => {
      const b = real[(i + 1) % real.length]!;
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
      best = Math.min(best, Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y)));
    });
    sum += best;
  }
  return sum / pts.length / scene.diameter(frame);
}
