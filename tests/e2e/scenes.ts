/** Vidéos synthétiques des tests de bout en bout, avec leur vérité terrain. */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { CAKE, cakeTexture, handheld, PIZZA, pizzaTexture, plainTexture, Scene, WONKY, type Frame, type Placed } from '../synth/scene';

/** Images calculées. La vidéo les joue à l'endroit puis à l'envers : boucle sans saut. */
export const FRAMES = 180;
export const FPS = 30;
/** Une main couvre tout l'objectif au milieu de la boucle : une seconde d'occultation totale. */
export const HIDDEN_FROM = 165;
export const HAND = { from: 70, to: 125 };

const common = {
  frames: FRAMES,
  relief: 0.3,
  gloss: 0.4,
  distortion: 0.015,
  noise: 3,
  hands: [
    { ...HAND, mode: 'partial' as const },
    { from: HIDDEN_FROM, to: FRAMES, mode: 'full' as const },
  ],
};

export const scenes = {
  pizza: (): Scene =>
    new Scene({
      ...common, plate: PIZZA, top: pizzaTexture(),
      pose: handheld({ distance: 52, tilt: 5, tiltSwing: 9, roll: 22, drift: 3 }),
    }),
  gateau: (): Scene =>
    new Scene({
      ...common, plate: CAKE, top: cakeTexture(),
      pose: handheld({ distance: 52, tilt: 5, tiltSwing: 8, roll: 18, drift: 3, alpha0: 74 }),
    }),
  /** Pizza irrégulière, olives mal réparties, coupée au couteau à partir de l'image 60. */
  coupee: (placed: Placed[] = []): Scene =>
    new Scene({
      plate: WONKY, top: pizzaTexture(900, 5, placed, 0.12), frames: 100,
      relief: 0.3, gloss: 0.4, distortion: 0.015, noise: 3,
      cuts: {
        width: 0.22, from: REAL_CUTS.from,
        lines: REAL_CUTS.angles.map((t) => ({
          a: REAL_CUTS.center, b: { x: REAL_CUTS.center.x + 30 * Math.cos(t), y: REAL_CUTS.center.y + 30 * Math.sin(t) },
        })),
      },
      pose: handheld({ distance: 52, tilt: 4, tiltSwing: 7, roll: 16, drift: 2, still: 30 }),
    }),
  /** Glaçage lisse : visible, mais impossible à suivre. */
  uni: (): Scene =>
    new Scene({
      plate: PIZZA, top: plainTexture(), frames: 40,
      pose: handheld({ distance: 55, tilt: 5, tiltSwing: 4, roll: 8, drift: 2 }),
    }),
};
/** Coupes réelles de la pizza irrégulière : six parts, volontairement un peu ratées. */
export const REAL_CUTS = {
  center: { x: 0.4, y: -0.3 },
  angles: [-90, -33, 31, 88, 153, 207].map((d) => (d * Math.PI) / 180),
  from: 60,
};
export type SceneName = keyof typeof scenes;

/** Numéro d'image écrit en noir et blanc sur le bord gauche (hors de l'écran du téléphone). */
export const CODE = { bits: 9, x: 0, width: 12, y: 20, cell: 20 };

export function stamp(f: Frame, index: number): Frame {
  // Un bit de parité évite de lire un mauvais numéro.
  let ones = 0;
  for (let b = 0; b < CODE.bits; b++) {
    const on = b === CODE.bits - 1 ? ones % 2 : (index >> b) & 1;
    ones += on;
    for (let y = CODE.y + b * CODE.cell; y < CODE.y + (b + 1) * CODE.cell; y++) {
      f.rgb.fill(on ? 235 : 16, (y * f.width + CODE.x) * 3, (y * f.width + CODE.x + CODE.width) * 3);
    }
  }
  return f;
}

function yuv420(f: Frame): Buffer {
  const { width: w, height: h, rgb } = f;
  const out = Buffer.alloc(w * h + 2 * (w >> 1) * (h >> 1));
  for (let i = 0, k = 0; i < w * h; i++, k += 3) {
    out[i] = 16 + 0.257 * rgb[k]! + 0.504 * rgb[k + 1]! + 0.098 * rgb[k + 2]!;
  }
  let u = w * h;
  let v = u + (w >> 1) * (h >> 1);
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const at = (dx: number, dy: number, c: number): number => rgb[((y + dy) * w + x + dx) * 3 + c]!;
      const mean = (c: number): number => (at(0, 0, c) + at(1, 0, c) + at(0, 1, c) + at(1, 1, c)) / 4;
      const [r, g, b] = [mean(0), mean(1), mean(2)];
      out[u++] = 128 - 0.148 * r - 0.291 * g + 0.439 * b;
      out[v++] = 128 + 0.439 * r - 0.368 * g - 0.071 * b;
    }
  }
  return out;
}

const DIR = '.cache/e2e';

/** Chemin de la vidéo y4m ; elle est recalculée seulement si le générateur a changé. */
export function videoPath(name: SceneName): string {
  const hash = createHash('sha256');
  for (const f of ['tests/synth/scene.ts', 'tests/synth/camera.ts']) hash.update(readFileSync(f));
  // Seule la vidéo dont la scène a changé est recalculée.
  const source = readFileSync('tests/e2e/scenes.ts', 'utf8');
  hash.update(new RegExp(`  ${name}: \\([^]*?\\n    \\}\\),`).exec(source)![0]);
  hash.update(JSON.stringify([common, REAL_CUTS, CODE, FPS]));
  return `${DIR}/${name}-${hash.digest('hex').slice(0, 10)}.y4m`;
}

export function makeVideo(name: SceneName): void {
  const path = videoPath(name);
  if (existsSync(path)) return;
  mkdirSync(DIR, { recursive: true });
  // Une vidéo pèse 220 Mo : on ne garde que la version à jour.
  for (const old of readdirSync(DIR)) if (old.startsWith(`${name}-`)) rmSync(`${DIR}/${old}`);
  const scene = scenes[name]();
  const frames = Array.from({ length: scene.o.frames }, (_, i) => yuv420(stamp(scene.render(i), i)));
  const fd = openSync(`${path}.tmp`, 'w');
  writeSync(fd, `YUV4MPEG2 W${scene.width} H${scene.height} F${FPS}:1 Ip A1:1 C420jpeg\n`);
  for (const f of [...frames, ...[...frames].reverse()]) {
    writeSync(fd, 'FRAME\n');
    writeSync(fd, f);
  }
  closeSync(fd);
  renameSync(`${path}.tmp`, path);
}
