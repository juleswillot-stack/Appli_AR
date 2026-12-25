/** Gâteau rectangulaire dans Chromium : grille, bandes, quart de tour, photo sans partage. */
import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { apply } from '../../src/geometry/mat3';
import { judge, openPhone, pc, SHOTS } from './browser';
import { contourError, onScreen, record, referenceFrame, simulateSensors, state, waitForFrame } from './phone';
import { scenes } from './scenes';

mkdirSync(SHOTS, { recursive: true });

test('gâteau : grille et bandes ancrées', async ({}, info) => {
  const scene = scenes.gateau();
  const { browser, page, errors, outside } = await openPhone('gateau', info.project.use);
  const shot = (n: string): Promise<Buffer> => page.screenshot({ path: `${SHOTS}/gateau-${n}.png` });
  await simulateSensors(page, scene);
  await page.goto('./?debug=1');
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.locator('#debug').evaluate((e) => (e.style.visibility = 'hidden'));
  await page.getByRole('button', { name: 'Démarrer' }).tap();
  const seen = await waitForFrame(page, 5, 40);
  // Toucher décentré : la détection ne doit pas en dépendre.
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 5, y: -3 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
  let s = await state(page);
  const refFrame = (await referenceFrame(page))!;
  expect(s.plate!.detected).toBe(true);
  expect(s.plate!.kind).toBe('rect');
  const contour = contourError(scene, refFrame, s.plate!.unitToReference, s.plate!.outline);
  const corners = scene.outlineInImage(refFrame);
  const found = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }].map((p) => apply(s.plate!.unitToReference, p));
  const worst = Math.max(...corners.map((c) => Math.min(...found.map((f) => Math.hypot(f.x - c.x, f.y - c.y))))) / scene.diameter(refFrame);
  console.log(`[e2e] gâteau : contour à ${pc(contour)} de la diagonale, pire coin à ${pc(worst)}`);
  expect(worst).toBeLessThan(0.02);
  await shot('1-contour');

  await page.getByRole('button', { name: 'Valider' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'live');
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 5000 });
  s = await state(page);
  const samples = await record(page, 11_800);
  const r = judge('gateau', samples, refFrame, s.plate!.unitToReference, s.plan!);
  console.log(
    `[e2e] gâteau : ${samples.length} images, erreur moyenne ${pc(r.mean)}, max ${pc(r.max)}, lignes absentes ${r.missing}, ` +
    `cachées ${r.hidden} dont ${r.falseLines} avec lignes, retour en ${r.returns.map((x) => x.toFixed(2)).join(' et ')} s`,
  );
  expect(r.shown).toBeGreaterThan(100);
  expect(r.mean).toBeLessThan(0.02);
  expect(r.max).toBeLessThan(0.04);
  expect(r.falseLines).toBe(0);
  for (const back of r.returns) expect(back).toBeLessThan(1);

  await waitForFrame(page, 10, 40);
  await shot('2-grille-8');
  const more = page.getByRole('button', { name: 'Une part de plus' });
  for (let i = 0; i < 4; i++) await more.tap();
  await page.getByRole('button', { name: 'Tourner 90°' }).tap();
  await waitForFrame(page, 10, 60);
  await shot('3-grille-12-tournee');
  await page.getByRole('radio', { name: 'Bandes' }).tap();
  await waitForFrame(page, 10, 60);
  await shot('4-bandes-12');
  // Nombre premier : la grille n'est pas possible, on passe en bandes.
  await page.getByRole('radio', { name: 'Grille' }).tap();
  await more.tap();
  await expect(page.locator('#count')).toHaveText('13 parts');
  await expect(page.getByRole('radio', { name: 'Grille' })).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'Bandes' })).toHaveAttribute('aria-checked', 'true');

  // Contrôle en bandes, gâteau pas encore coupé : pas de faux résultat, les traits sont à poser.
  await page.getByRole('button', { name: 'Vérifier' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'check', { timeout: 10_000 });
  await expect(page.locator('#check-score')).toHaveText('?');
  await shot('6-controle');
  const doubts = (await state(page)).check!.sure.filter((x) => !x).length;
  console.log(`[gâteau] contrôle avant la coupe : ${12 - doubts} fausse coupe sur 12`);
  expect(doubts).toBeGreaterThanOrEqual(11);
  await page.getByRole('button', { name: 'Terminé' }).tap();
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 10_000 });

  // Sans feuille de partage : aperçu puis téléchargement.
  await page.evaluate(() => Object.assign(navigator, { canShare: undefined, share: undefined }));
  await waitForFrame(page, 10, 60);
  await page.getByRole('button', { name: 'Enregistrer la photo' }).tap();
  await expect(page.locator('#dialog')).toBeVisible();
  await page.waitForTimeout(200);
  await shot('5-photo');
  const download = page.waitForEvent('download');
  await page.locator('#dialog-main').tap();
  expect((await download).suggestedFilename()).toMatch(/\.jpg$/);

  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
  await browser.close();
});
