/** Tout le parcours dans Chromium, avec une vidéo synthétique à la place de la caméra. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { judge, openPhone, pc, SHOTS } from './browser';
import {
  anchorError, contourError, onScreen, realAreaSpread, record, referenceFrame, shownFrame, simulateSensors, state, waitForFrame,
} from './phone';
import { apply } from '../../src/geometry/mat3';
import { HIDDEN_FROM, scenes } from './scenes';

mkdirSync(SHOTS, { recursive: true });

test('pizza : du démarrage à la photo', async ({}, info) => {
  const scene = scenes.pizza();
  const { browser, page, errors, outside } = await openPhone('pizza', info.project.use);
  const shot = (n: string): Promise<Buffer> => page.screenshot({ path: `${SHOTS}/pizza-${n}.png` });
  await simulateSensors(page, scene);
  // Feuille de partage du téléphone : on garde le fichier reçu.
  await page.addInitScript(() => {
    Object.assign(navigator, {
      canShare: () => true,
      share: async (d: ShareData) => {
        const bytes = new Uint8Array(await d.files![0]!.arrayBuffer());
        (window as unknown as { __shared: unknown }).__shared = { name: d.files![0]!.name, type: d.files![0]!.type, bytes: [...bytes] };
      },
    });
  });

  await page.goto('./?debug=1');
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.locator('#debug').evaluate((e) => (e.style.visibility = 'hidden'));
  await page.waitForTimeout(1100); // fin de l'animation d'accueil
  await shot('1-accueil');

  await page.getByRole('button', { name: 'Démarrer' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'aim');
  await expect(page.locator('#hint')).toContainText('touche-le');
  await waitForFrame(page, 4, 30);
  await shot('2-visee');

  const seen = await waitForFrame(page, 5, 40);
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 0, y: 0 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
  let s = await state(page);
  const refFrame = (await referenceFrame(page))!;
  expect(s.plate!.detected).toBe(true);
  expect(s.plate!.kind).toBe('round');
  const contour = contourError(scene, refFrame, s.plate!.unitToReference, s.plate!.outline);
  console.log(`[e2e] pizza : contour détecté à ${pc(contour)} du diamètre du vrai bord (image ${refFrame}, inclinaison ${s.plate!.tilt?.toFixed(1)}°, réelle ${scene.tilt(refFrame).toFixed(1)}°)`);
  expect(contour).toBeLessThan(0.02);
  await shot('3-contour');

  // Rond ↔ rectangle, puis une poignée tirée et remise en place.
  await page.getByRole('radio', { name: 'Rectangle' }).tap();
  await shot('4-rectangle');
  await page.getByRole('radio', { name: 'Rond' }).tap();
  const before = s.plate!.unitToReference;
  // Bord droit du contour : extrémité de l'axe u, sous sa poignée.
  const ends = [apply(before, { x: 1, y: 0 }), apply(before, { x: -1, y: 0 }), apply(before, { x: 0, y: 1 }), apply(before, { x: 0, y: -1 })];
  const edge = onScreen(page, scene, ends.sort((a, b) => b.x - a.x)[0]!);
  const drag = async (from: { x: number; y: number }, dx: number, dy: number): Promise<void> => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx / 2, from.y + dy / 2);
    await page.mouse.move(from.x + dx, from.y + dy);
    await page.mouse.up();
  };
  const right = { x: Math.min(edge.x, 371), y: edge.y };
  await drag(right, -40, 0);
  const moved = (await state(page)).plate!.unitToReference;
  expect(contourError(scene, refFrame, moved, s.plate!.outline)).toBeGreaterThan(0.02);
  await shot('5-poignee');
  await drag({ x: right.x - 40, y: right.y }, 40, 0);
  const restored = (await state(page)).plate!.unitToReference;
  expect(contourError(scene, refFrame, restored, s.plate!.outline)).toBeLessThan(0.02);

  await page.getByRole('button', { name: 'Valider' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'live');
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 5000 });

  // Une boucle complète : la main passe, tout est caché une seconde, l'image revient.
  s = await state(page);
  const samples = await record(page, 11_800);
  const r = judge('pizza', samples, refFrame, s.plate!.unitToReference, s.plan!);
  const speed = samples.length / ((samples.at(-1)!.t - samples[0]!.t) / 1000);
  console.log(
    `[e2e] pizza : ${samples.length} images (${speed.toFixed(1)}/s), erreur moyenne ${pc(r.mean)}, max ${pc(r.max)}, ` +
    `lignes absentes ${r.missing}, images cachées ${r.hidden} dont ${r.falseLines} avec lignes, retour en ${r.returns.map((x) => x.toFixed(2)).join(' et ')} s`,
  );
  expect(r.shown).toBeGreaterThan(200);
  expect(r.mean).toBeLessThan(0.02);
  expect(r.max).toBeLessThan(0.04);
  expect(r.falseLines).toBe(0);
  expect(r.returns.length).toBeGreaterThan(0);
  for (const back of r.returns) expect(back).toBeLessThan(1);
  expect(samples.some((x) => x.hint?.includes('Reviens au-dessus du plat'))).toBe(true);

  // Les parts affichées, mesurées sur la vraie pizza.
  const good = samples.filter((x) => x.frame !== null && x.unitToVideo && x.frame < HIDDEN_FROM);
  const spreads = good.map((x) => realAreaSpread(scene, x.frame!, x.unitToVideo!, s.plan!));
  const atRef = realAreaSpread(scene, refFrame, s.plate!.unitToReference, s.plan!);
  const meanSpread = spreads.reduce((a, b) => a + b, 0) / spreads.length;
  console.log(`[e2e] pizza : écart d'aire réel entre les 8 parts : ${pc(atRef)} au repérage, ${pc(meanSpread)} en moyenne en direct, ${pc(Math.max(...spreads))} au pire`);
  expect(atRef).toBeLessThan(0.03);
  expect(meanSpread).toBeLessThan(0.03);

  await waitForFrame(page, 20, 40);
  await shot('6-direct-8-parts');
  await waitForFrame(page, 92, 100);
  await shot('7-main-devant');
  await waitForFrame(page, 176, 179);
  await shot('8-plat-cache');
  await waitForFrame(page, 130, 160);

  // Nombre de parts et rotation.
  const more = page.getByRole('button', { name: 'Une part de plus' });
  const less = page.getByRole('button', { name: 'Une part de moins' });
  for (let i = 0; i < 8; i++) await more.tap();
  await expect(page.locator('#count')).toHaveText('16 parts');
  await expect(more).toBeDisabled();
  for (let i = 0; i < 14; i++) await less.tap();
  await expect(page.locator('#count')).toHaveText('2 parts');
  await expect(less).toBeDisabled();
  for (let i = 0; i < 5; i++) await more.tap();
  await page.locator('#turn').fill('60');
  await waitForFrame(page, 125, 160);
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking);
  await shot('9-direct-7-parts');

  // Figer : l'image et ses lignes ne bougent plus.
  await page.getByRole('button', { name: 'Figer l’image' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'frozen');
  const still = await shot('10-figee');
  await page.waitForTimeout(500);
  expect(Buffer.compare(still, await page.screenshot())).toBe(0);
  s = await state(page);
  const frozenError = anchorError(scene, { frame: (await shownFrame(page))!, unitToVideo: s.unitToVideo! }, refFrame, s.plate!.unitToReference, s.plan!);
  console.log(`[e2e] pizza : image figée, erreur des lignes ${pc(frozenError)}`);
  expect(frozenError).toBeLessThan(0.01);
  await page.getByRole('button', { name: 'Enregistrer la photo' }).tap();
  await page.waitForFunction(() => (window as any).__shared, null, { timeout: 5000 });
  const shared = await page.evaluate(() => (window as any).__shared as { name: string; type: string; bytes: number[] });
  expect(shared.type).toBe('image/jpeg');
  writeFileSync(`${SHOTS}/pizza-11-photo.jpg`, Buffer.from(shared.bytes));

  await page.getByRole('button', { name: 'Reprendre' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'live');
  await page.getByRole('button', { name: 'Recommencer' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'aim');

  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
  await browser.close();
});
