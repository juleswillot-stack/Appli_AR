/** Lancement de Chromium avec une vidéo comme caméra, et jugement des images relevées. */
import { chromium, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import type { CutPlan } from '../../src/geometry/cuts';
import type { Mat3 } from '../../src/geometry/mat3';
import { anchorError, type Sample } from './phone';
import { HIDDEN_FROM, scenes, videoPath, type SceneName } from './scenes';

export const SHOTS = 'test-results/captures';
export const pc = (v: number): string => `${(v * 100).toFixed(2)} %`;

/** Chaque vidéo demande son propre navigateur : la fausse caméra se choisit au lancement. */
export async function openPhone(name: SceneName, use: BrowserContextOptions): Promise<{ browser: Browser; page: Page; errors: string[]; outside: string[] }> {
  const browser = await chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${videoPath(name)}`,
    ],
  });
  const context = await browser.newContext(use);
  const page = await context.newPage();
  const errors: string[] = [];
  const outside: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/^(INFO|W\d{4}|I\d{4})/.test(m.text())) errors.push(m.text());
  });
  context.on('request', (r) => {
    if (!/^(http:\/\/localhost:|blob:|data:)/.test(r.url())) outside.push(r.url());
  });
  return { browser, page, errors, outside };
}

export function judge(name: SceneName, samples: Sample[], refFrame: number, unitToRef: Mat3, plan: CutPlan) {
  const scene = scenes[name]();
  const errors: number[] = [];
  let hidden = 0;
  let falseLines = 0;
  let missing = 0;
  for (const s of samples) {
    if (s.frame === null) continue;
    if (s.frame >= HIDDEN_FROM) {
      hidden++;
      if (s.unitToVideo) falseLines++;
    } else if (s.unitToVideo) errors.push(anchorError(scene, { frame: s.frame, unitToVideo: s.unitToVideo }, refFrame, unitToRef, plan));
    else missing++;
  }
  // Durée entre la fin de l'occultation et le retour des lignes.
  const returns: number[] = [];
  samples.forEach((s, i) => {
    const prev = samples[i - 1];
    if (!prev || prev.frame === null || s.frame === null || prev.frame < HIDDEN_FROM || s.frame >= HIDDEN_FROM) return;
    const back = samples.slice(i).find((x) => x.unitToVideo);
    returns.push(back ? (back.t - s.t) / 1000 : Infinity);
  });
  return {
    mean: errors.reduce((a, b) => a + b, 0) / errors.length, max: Math.max(...errors),
    shown: errors.length, missing, hidden, falseLines, returns,
  };
}
