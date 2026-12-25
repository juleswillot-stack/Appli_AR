/**
 * WebKit (moteur de Safari) au format iPhone 16. Ce n'est PAS le vrai Safari d'iOS : pas de
 * caméra réelle, pas de puce Apple. On vérifie que tout se charge, que l'autorisation des
 * capteurs est demandée dans le geste de la première touche, et que le parcours va jusqu'aux lignes.
 */
import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { SHOTS, pc } from './browser';
import { anchorError, contourError, onScreen, realAreaSpread, record, referenceFrame, simulateSensors, state, waitForFrame } from './phone';
import { FPS, scenes, stamp } from './scenes';
import { encodePng } from '../synth/png';

mkdirSync(SHOTS, { recursive: true });
/** Images de la vidéo de remplacement (aller-retour, sans la main). */
const COUNT = 48;

test('iPhone 16 (WebKit) : chargement, autorisations, contour, lignes ancrées', async ({ page, context }) => {
  const scene = scenes.pizza();
  const errors: string[] = [];
  const outside: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/^(INFO|W\d{4}|I\d{4})/.test(m.text())) errors.push(m.text());
  });
  context.on('request', (r) => {
    if (!/^(http:\/\/localhost:|blob:|data:)/.test(r.url())) outside.push(r.url());
  });
  await page.route('**/__image/*', (route) => {
    const i = Number(route.request().url().split('/').pop());
    return route.fulfill({ contentType: 'image/png', body: encodePng(stamp(scene.render(i), i)) });
  });
  await simulateSensors(page, scene);
  // WebKit sous Linux annonce un angle de 90° en portrait ; un iPhone tenu droit annonce 0°.
  await page.addInitScript(() => Object.defineProperty(ScreenOrientation.prototype, 'angle', { get: () => 0 }));
  await page.addInitScript(
    ({ COUNT, FPS }) => {
      const calls: string[] = [];
      Object.assign(window, { __calls: calls });
      // Vraies touches seulement : Playwright compte aussi ses propres scripts comme des gestes.
      let touched = -Infinity;
      window.addEventListener('click', (e) => e.isTrusted && (touched = performance.now()), true);
      // Comme sur iOS : aucune mesure d'inclinaison avant l'autorisation.
      let granted = false;
      window.addEventListener('deviceorientation', (e) => granted || e.stopImmediatePropagation(), true);
      // iOS : l'autorisation n'est accordée que pendant le geste de l'utilisateur.
      const permission = (name: string) => async () => {
        const active = performance.now() - touched < 1000;
        calls.push(`${name}:${active ? 'geste' : 'hors geste'}`);
        granted ||= active;
        return active ? 'granted' : Promise.reject(new DOMException('geste requis', 'NotAllowedError'));
      };
      Object.assign(DeviceOrientationEvent, { requestPermission: permission('orientation') });
      if ('DeviceMotionEvent' in window) Object.assign(DeviceMotionEvent, { requestPermission: permission('mouvement') });

      const load = Promise.all(
        Array.from({ length: COUNT }, async (_, i) => createImageBitmap(await (await fetch(`./__image/${i}`)).blob())),
      );
      const getUserMedia = async (): Promise<MediaStream> => {
        calls.push('caméra');
        const frames = await load;
        const canvas = document.createElement('canvas');
        canvas.width = frames[0]!.width;
        canvas.height = frames[0]!.height;
        const ctx = canvas.getContext('2d')!;
        let k = 0;
        const draw = (): void => {
          const i = k++ % (2 * COUNT);
          ctx.drawImage(frames[i < COUNT ? i : 2 * COUNT - 1 - i]!, 0, 0);
        };
        draw();
        setInterval(draw, 1000 / FPS);
        return canvas.captureStream(FPS);
      };
      // Sur le prototype : WebKit recrée l'objet navigator.mediaDevices.
      Object.assign(MediaDevices.prototype, { getUserMedia, enumerateDevices: async () => [] });
    },
    { COUNT, FPS },
  );

  await page.goto('./?debug=1');
  await page.locator('#debug').evaluate((e) => (e.style.visibility = 'hidden'));
  await page.screenshot({ path: `${SHOTS}/webkit-1-chargement.png` });
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'aim', { timeout: 30_000 });
  // Sans geste, iOS refuse les capteurs : la caméra s'ouvre quand même.
  const calls = (): Promise<string[]> => page.evaluate(() => [...((window as any).__calls as string[])]);
  expect(await calls()).toContain('caméra');
  expect(await calls()).not.toContain('orientation:geste');
  await page.waitForTimeout(800);

  const seen = await waitForFrame(page, 3, COUNT - 1);
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 0, y: 0 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 30_000 });
  // La première touche a demandé les capteurs dans le geste, et a suffi à repérer le plat.
  expect(await calls()).toContain('orientation:geste');
  let s = await state(page);
  const refFrame = (await referenceFrame(page))!;
  expect(s.plate!.detected).toBe(true);
  expect(s.plate!.kind).toBe('round');
  const contour = contourError(scene, refFrame, s.plate!.unitToReference, s.plate!.outline);
  expect(contour).toBeLessThan(0.02);
  const areas = realAreaSpread(scene, refFrame, s.plate!.unitToReference, s.plan!);
  expect(areas).toBeLessThan(0.03);
  expect(Math.abs(s.plate!.tilt! - scene.tilt(refFrame))).toBeLessThan(2.5);
  await page.screenshot({ path: `${SHOTS}/webkit-2-contour.png` });

  await page.getByRole('button', { name: 'Valider' }).tap();
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 10_000 });
  s = await state(page);
  const samples = (await record(page, 6000)).filter((x) => x.frame !== null);
  const shown = samples.filter((x) => x.unitToVideo);
  const e = shown.map((x) => anchorError(scene, { frame: x.frame!, unitToVideo: x.unitToVideo! }, refFrame, s.plate!.unitToReference, s.plan!));
  const mean = e.reduce((a, b) => a + b, 0) / e.length;
  s = await state(page);
  console.log(
    `[webkit] contour ${pc(contour)}, écart d'aire réel ${pc(areas)}, inclinaison ${s.plate!.tilt!.toFixed(1)}° (réelle ${scene.tilt(refFrame).toFixed(1)}°), ${samples.length} images en 6 s, erreur moyenne ${pc(mean)}, max ${pc(Math.max(...e))}, ` +
    `lignes affichées ${pc(shown.length / samples.length)}, capture ${s.timings.capture.toFixed(0)} ms, calcul ${s.timings.vision.toFixed(0)} ms, dessin ${s.timings.draw.toFixed(0)} ms, analyse ${s.shortSide} px`,
  );
  expect(shown.length / samples.length).toBeGreaterThan(0.95);
  expect(mean).toBeLessThan(0.02);
  await page.screenshot({ path: `${SHOTS}/webkit-3-direct.png` });
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});
