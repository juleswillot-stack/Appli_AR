/** Pizza irrégulière : poids, contrôle après coupe, tailles et garnitures. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { describeCuts, deviations, normalizeWeights, shares } from '../../src/geometry/cuts';
import { apply, invert, pointInPolygon, polygonArea, type Mat3, type Vec2 } from '../../src/geometry/mat3';
import type { Placed, Scene } from '../synth/scene';
import { openPhone, pc, SHOTS } from './browser';
import { contourError, onScreen, referenceFrame, shownFrame, simulateSensors, state, waitForFrame, type AppState } from './phone';
import { REAL_CUTS, scenes } from './scenes';

mkdirSync(SHOTS, { recursive: true });

async function toAdjust(page: Page, scene: Scene, from: number, to: number): Promise<void> {
  await simulateSensors(page, scene);
  await page.goto('./?debug=1');
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.locator('#debug').evaluate((e) => (e.style.visibility = 'hidden'));
  const seen = await waitForFrame(page, from, to);
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 0, y: 0 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
}

/** Parts affichées, reportées en cm sur le vrai plat : aire réelle de chacune, somme 1. */
function realShares(scene: Scene, frame: number, unitToVideo: Mat3, s: AppState): number[] {
  const areas = s.plan!.pieces.map((p) => Math.abs(polygonArea(p.map((q) => scene.plate(frame, apply(unitToVideo, q))))));
  const sum = areas.reduce((a, b) => a + b, 0);
  return areas.map((a) => a / sum);
}

/** Tous les boutons visibles du panneau : au moins 48 px, et dans l'écran. */
async function checkTargets(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!;
  for (const b of await page.locator('button:visible, input:visible').all()) {
    const box = (await b.boundingBox())!;
    const id = await b.evaluate((e) => e.id || e.textContent);
    expect(box.height, `hauteur de ${id}`).toBeGreaterThanOrEqual(47.5);
    expect(box.width, `largeur de ${id}`).toBeGreaterThanOrEqual(47.5);
    expect(box.x, `bord de ${id}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `bord de ${id}`).toBeLessThanOrEqual(width);
    expect(box.y + box.height, `bas de ${id}`).toBeLessThanOrEqual(height);
  }
}

test('pizza irrégulière : poids, contrôle, tailles, garnitures', async ({}, info) => {
  const placed: Placed[] = [];
  const scene = scenes.coupee(placed);
  const { browser, page, errors, outside } = await openPhone('coupee', info.project.use);
  const shot = (n: string): Promise<Buffer> => page.screenshot({ path: `${SHOTS}/outils-${n}.png` });
  await toAdjust(page, scene, 3, 25);
  let s = await state(page);
  const refFrame = (await referenceFrame(page))!;
  expect(refFrame).toBeLessThan(REAL_CUTS.from);
  expect(s.plate!.detected).toBe(true);
  expect(s.plate!.kind).toBe('free');
  const contour = contourError(scene, refFrame, s.plate!.unitToReference, s.plate!.outline);
  expect(contour).toBeLessThan(0.02);
  await checkTargets(page);
  await shot('1-contour');

  await page.getByRole('button', { name: 'Valider' }).tap();
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 10_000 });
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Une part de moins' }).tap();
  s = await state(page);
  expect(s.parts).toBe(6);
  const equal = deviations(realShares(scene, refFrame, s.plate!.unitToReference, s), normalizeWeights(6));
  console.log(`[outils] contour irrégulier : ${pc(contour)} du diamètre ; 6 parts « égales » : écart réel ${pc(equal.spread)}`);
  expect(equal.spread).toBeLessThan(0.03);
  await checkTargets(page);
  await shot('2-direct');

  // Poids : saisie, étiquettes, somme exacte.
  await page.getByRole('button', { name: 'Poids' }).tap();
  await page.locator('#grams').fill('452 g');
  await page.locator('#kcal').fill('250');
  await expect(page.locator('#grams')).toHaveValue('452');
  await expect(page.locator('#weight-text')).toContainText('75 à 76 g par part, soit 188 à 190 kcal');
  await checkTargets(page);
  await shot('3-poids');
  await page.locator('#weight-done').tap();
  await expect(page.locator('#cut')).toBeVisible();

  // Contrôle : la pizza est coupée à partir de l'image 60, plus ou moins droit.
  await waitForFrame(page, REAL_CUTS.from + 8, 97);
  await page.getByRole('button', { name: 'Vérifier' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'check', { timeout: 10_000 });
  s = await state(page);
  expect(s.check!.tracked).toBe(true);
  const checkFrame = (await shownFrame(page))!;
  const real = describeCuts({ kind: 'radial', center: REAL_CUTS.center, angles: [...REAL_CUTS.angles] }, scene.outline());
  const exact = deviations(shares({ kind: 'round', center: { x: 0, y: 0 }, u: { x: 1, y: 0 }, v: { x: 0, y: 1 } }, real.pieces), normalizeWeights(6));
  // Même part, même numéro : chaque part de l'app est retrouvée par sa position sur le vrai plat.
  const same = s.plan!.labels.map((l) => {
    const at = scene.plate(checkFrame, apply(s.unitToVideo!, l));
    return real.pieces.findIndex((piece) => pointInPolygon(at, piece));
  });
  expect([...same].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  const truth = { spread: exact.spread, each: same.map((i) => exact.each[i]!) };
  await shot('4-controle');
  const got = s.check!.measure!;
  console.log(
    `[outils] contrôle : écart mesuré ${pc(got.spread)}, réel ${pc(truth.spread)} ; par part ${got.each.map(pc).join(', ')} (réel ${truth.each.map(pc).join(', ')})`,
  );
  expect(s.check!.sure).toEqual(Array(6).fill(true));
  got.each.forEach((d, i) => expect(Math.abs(d - truth.each[i]!), `part ${i + 1}`).toBeLessThan(0.02));
  await expect(page.locator('#check-score')).toHaveText(`${Math.round(got.spread * 100)} %`);
  await checkTargets(page);

  // Photo partagée : lignes, écarts et résultat.
  await page.evaluate(() =>
    Object.assign(navigator, {
      canShare: () => true,
      share: async (d: ShareData) => Object.assign(window, { __shared: [...new Uint8Array(await d.files![0]!.arrayBuffer())] }),
    }),
  );
  await page.getByRole('button', { name: 'Partager' }).tap();
  await page.waitForFunction(() => (window as any).__shared, null, { timeout: 5000 });
  writeFileSync(`${SHOTS}/outils-4-partage.jpg`, Buffer.from(await page.evaluate(() => (window as any).__shared as number[])));

  // Sans feuille de partage : aperçu puis téléchargement.
  await page.evaluate(() => Object.assign(navigator, { canShare: undefined, share: undefined }));
  await page.getByRole('button', { name: 'Partager' }).tap();
  await expect(page.locator('#dialog')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.locator('#dialog-main').tap();
  expect((await download).suggestedFilename()).toMatch(/\.jpg$/);
  await expect(page.locator('#dialog')).toBeHidden();

  // Téléphone couché : le panneau passe à droite, les coupes restent accessibles.
  await page.setViewportSize({ width: 852, height: 393 });
  await page.waitForTimeout(300);
  await shot('4-paysage');
  await checkTargets(page);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(300);
  s = await state(page);

  // Une coupe déplacée au doigt change la mesure ; « Corriger le contour » relance la recherche.
  const grip = s.grips.find((g) => g.id !== 'center')!;
  const cdp = await page.context().newCDPSession(page);
  const drag = async (from: Vec2, to: Vec2): Promise<void> => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let k = 1; k <= 5; k++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * k) / 5, y: from.y + ((to.y - from.y) * k) / 5 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // Chrome ignore un toucher pendant l'élan qui suit un glissement.
    await page.waitForTimeout(400);
  };
  await drag(grip.pos, { x: grip.pos.x + 30, y: grip.pos.y });
  const dragged = (await state(page)).check!.measure!;
  expect(Math.abs(dragged.each[0]! - got.each[0]!)).toBeGreaterThan(0.05);
  await page.getByRole('button', { name: 'Corriger le contour' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust');
  await page.getByRole('button', { name: 'Valider' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'check', { timeout: 10_000 });
  expect(Math.abs((await state(page)).check!.measure!.spread - got.spread)).toBeLessThan(0.02);
  await page.locator('#check-done').tap();
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 10_000 });
  expect((await state(page)).check).toBeNull();

  // Tailles : une part double, choisie en la touchant sur l'image figée.
  await waitForFrame(page, 0, 45);
  await page.getByRole('button', { name: 'Figer' }).tap();
  await page.getByRole('button', { name: 'Tailles' }).tap();
  s = await state(page);
  const toScreen = (p: Vec2): Vec2 => onScreen(page, scene, apply(s.unitToVideo!, p));
  const at = toScreen(s.plan!.labels[3]!);
  await page.touchscreen.tap(at.x, at.y);
  await expect(page.locator('#part-name')).toHaveText('Part 4');
  await page.getByRole('radio', { name: 'Part double' }).tap();
  s = await state(page);
  expect(s.sizes).toEqual([1, 1, 1, 2, 1, 1]);
  const frame = (await shownFrame(page))!;
  const unequal = deviations(realShares(scene, frame, s.unitToVideo!, s), normalizeWeights(6, s.sizes));
  console.log(`[outils] une part double : écart réel à la taille voulue ${pc(unequal.spread)}`);
  expect(unequal.spread).toBeLessThan(0.04);
  await checkTargets(page);
  await shot('5-tailles');
  await page.getByRole('button', { name: 'Toutes égales' }).tap();
  await page.locator('#sizes-done').tap();

  // Garnitures : les olives sont tassées d'un côté.
  await page.getByRole('button', { name: 'Garniture' }).tap();
  await expect(page.locator('#toppings-text')).toContainText('Touche une olive');
  await shot('6-garniture-avant');
  s = await state(page);
  const cm = (p: Placed): Vec2 => ({ x: (p.x - 0.5) * 28, y: (p.y - 0.5) * 28 });
  const R = (scene.o.plate as { radius: number }).radius;
  const place = (p: Placed): Vec2 => ({ x: (cm(p).x / 28) * 2 * R, y: (cm(p).y / 28) * 2 * R });
  const olives = placed.filter((p) => p.kind === 'olive');
  const later = placed.filter((p) => p.kind === 'basilic');
  const free = olives.filter((o) => !later.some((b) => Math.hypot(b.x - o.x, b.y - o.y) < o.r + b.r));
  /** Aire d'olives par part, sur la vraie pizza : la moins garnie, par rapport à sa juste part. */
  const fairness = (st: AppState): number => {
    const back = invert(st.plate!.unitToReference);
    const amount = Array<number>(6).fill(0);
    for (const o of olives) {
      for (let k = 0; k < 40; k++) {
        const r = o.r * Math.sqrt((k + 0.5) / 40);
        const q = place({ ...o, x: o.x + r * Math.cos(k * 2.4), y: o.y + r * Math.sin(k * 2.4) });
        const pixel = scene.pixel(refFrame, q);
        const f = st.plate!.size.w / scene.width;
        const i = st.plan!.pieces.findIndex((piece) => pointInPolygon(apply(back, { x: pixel.x * f, y: pixel.y * f }), piece));
        if (i >= 0) amount[i]! += o.r * o.r;
      }
    }
    return (Math.min(...amount) * 6) / amount.reduce((a, b) => a + b, 0);
  };
  const before = fairness(s);
  const biggest = [...free].sort((a, b) => b.r - a.r);
  for (const o of biggest.slice(0, 3)) {
    const p = onScreen(page, scene, scene.pixel(refFrame, place(o)));
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(700);
  }
  s = await state(page);
  const after = fairness(s);
  console.log(`[outils] olives : part la moins garnie ${pc(before)} → ${pc(after)} de sa juste part (${s.toppings.join(' + ')} morceaux) « ${await page.locator('#toppings-text').textContent()} »`);
  expect(s.toppings.length).toBeGreaterThan(0);
  expect(after).toBeGreaterThan(before + 0.1);
  await checkTargets(page);
  await shot('7-garniture-apres');
  await page.locator('#toppings-done').tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'frozen');
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
  await browser.close();
});

test('contrôle sans suivi ni coupe visible : l’app le dit, et le doigt suffit', async ({}, info) => {
  const scene = scenes.uni();
  const { browser, page, errors } = await openPhone('uni', info.project.use);
  await toAdjust(page, scene, 2, 38);
  await page.getByRole('button', { name: 'Valider' }).tap();
  await page.getByRole('button', { name: 'Essayer quand même' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'live');
  await page.getByRole('button', { name: 'Vérifier' }).tap();
  // Plat non suivi : le contour est cherché à nouveau sur la photo.
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Valider' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'check', { timeout: 10_000 });
  let s = await state(page);
  expect(s.check!.tracked).toBe(false);
  expect(s.check!.sure).toEqual(Array(8).fill(false));
  await expect(page.locator('#check-score')).toHaveText('?');
  await page.screenshot({ path: `${SHOTS}/outils-8-sans-coupe.png` });
  // Toucher un trait le confirme ; un bouton valide tous les autres.
  const first = s.grips.find((g) => g.id !== 'center')!;
  await page.touchscreen.tap(first.pos.x, first.pos.y);
  expect((await state(page)).check!.sure.filter(Boolean)).toHaveLength(1);
  await page.getByRole('button', { name: 'Valider les traits' }).tap();
  s = await state(page);
  expect(s.check!.sure).toEqual(Array(8).fill(true));
  expect(s.check!.measure!.spread).toBeLessThan(0.01);
  await expect(page.locator('#check-share')).toHaveText('Partager');
  await expect(page.locator('#check-score')).toHaveText(/^\d+ %$/);
  await page.getByRole('button', { name: 'Terminé' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'live');
  expect(errors).toEqual([]);
  await browser.close();
});
