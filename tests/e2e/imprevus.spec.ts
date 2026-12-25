/** Refus de la caméra, téléphone trop incliné, rotation, retour d'arrière-plan, hors ligne. */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, expect, test } from '@playwright/test';
import { openPhone, SHOTS } from './browser';
import { onScreen, simulateSensors, state, waitForFrame } from './phone';
import { scenes } from './scenes';

test('caméra refusée : message en français, puis nouvel essai', async ({}, info) => {
  const { browser, page } = await openPhone('pizza', info.project.use);
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let refusals = 1;
    navigator.mediaDevices.getUserMedia = (c) =>
      refusals-- > 0 ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) : real(c);
  });
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Caméra refusée' })).toBeVisible();
  await expect(page.locator('#dialog-text')).toContainText('Réglages');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/imprevu-camera-refusee.png` });
  await page.getByRole('button', { name: 'Réessayer' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'aim');
  await browser.close();
});

test('trop incliné : l’application demande de se placer au-dessus', async ({}, info) => {
  const { browser, page } = await openPhone('pizza', info.project.use);
  await page.addInitScript(() => {
    setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 38, gamma: 4 })), 20);
  });
  await page.goto('./?debug=1');
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  await expect(page.locator('#hint')).toContainText('Trop incliné');
  await expect(page.locator('#level')).toHaveAttribute('data-zone', 'bad');
  await page.touchscreen.tap(196, 420);
  await expect(page.getByRole('heading', { name: /Place-toi davantage/ })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/imprevu-trop-incline.png` });
  await page.getByRole('button', { name: 'Reprendre la visée' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'aim');
  await browser.close();
});

test('plat trop uni : prévenu, puis image figée avec ses lignes', async ({}, info) => {
  const scene = scenes.uni();
  const { browser, page, errors } = await openPhone('uni', info.project.use);
  await simulateSensors(page, scene);
  await page.goto('./?debug=1');
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.locator('#debug').evaluate((e) => (e.style.visibility = 'hidden'));
  const seen = await waitForFrame(page, 2, 38);
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 0, y: 0 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Valider' }).tap();
  await expect(page.getByRole('heading', { name: 'Plat trop uni pour être suivi' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/imprevu-plat-uni.png` });
  await page.locator('#dialog-main').tap();
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'frozen');
  expect((await state(page)).unitToVideo).not.toBeNull();
  await page.screenshot({ path: `${SHOTS}/imprevu-plat-uni-fige.png` });
  await page.getByRole('button', { name: 'Reprendre' }).tap();
  await expect(page.locator('#hint')).toContainText('fige l’image');
  expect((await state(page)).unitToVideo).toBeNull();
  expect(errors).toEqual([]);
  await browser.close();
});

test('détection impossible (pas de WebGL) : forme par défaut, suivi intact', async ({}, info) => {
  const scene = scenes.pizza();
  const { browser, page } = await openPhone('pizza', info.project.use);
  await simulateSensors(page, scene);
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext as (...a: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return /webgl/.test(type) ? null : real.call(this, type, ...rest);
    } as typeof HTMLCanvasElement.prototype.getContext;
    Object.assign(window, { OffscreenCanvas: undefined });
  });
  await page.goto('./?debug=1');
  await page.locator('#debug').evaluate((e) => (e.style.visibility = 'hidden'));
  const seen = await waitForFrame(page, 5, 40);
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 0, y: 0 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
  expect((await state(page)).plate!.detected).toBe(false);
  await expect(page.locator('#hint')).toContainText('Contour non trouvé');
  await page.screenshot({ path: `${SHOTS}/imprevu-forme-par-defaut.png` });
  await page.getByRole('button', { name: 'Valider' }).tap();
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 5000 });
  await browser.close();
});

test('rotation de l’écran, caméra coupée, mode debug', async ({}, info) => {
  const scene = scenes.pizza();
  const { browser, page, errors } = await openPhone('pizza', info.project.use);
  await simulateSensors(page, scene);
  await page.goto('./?debug=1');
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  const seen = await waitForFrame(page, 5, 40);
  const tap = onScreen(page, scene, scene.pixel(seen, { x: 0, y: 0 }));
  await page.touchscreen.tap(tap.x, tap.y);
  await expect(page.locator('body')).toHaveAttribute('data-phase', 'adjust', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Valider' }).tap();
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 5000 });
  await page.waitForTimeout(600);
  await expect(page.locator('#debug-lines')).toContainText('Images/s');
  await expect(page.locator('#debug-lines')).toContainText('Inliers');
  await page.screenshot({ path: `${SHOTS}/debug.png` });

  await page.setViewportSize({ width: 852, height: 393 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/paysage.png` });
  expect((await state(page)).phase).toBe('live');
  await page.setViewportSize({ width: 393, height: 852 });

  // iOS coupe la caméra pendant un appel : elle doit revenir seule, et les lignes avec.
  await page.evaluate(() => (document.querySelector('video')!.srcObject as MediaStream).getTracks().forEach((t) => t.stop()));
  await page.waitForTimeout(500);
  await page.waitForFunction(
    () => (document.querySelector('video')!.srcObject as MediaStream).getVideoTracks()[0]?.readyState === 'live',
    null, { timeout: 8000 },
  );
  await page.waitForFunction(() => (window as any).__app.state().track?.tracking, null, { timeout: 8000 });

  // Le rapport contient tout ce qu'il faut pour un diagnostic à distance.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write', 'camera']);
  await page.locator('#debug-copy').tap();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  for (const word of ['Navigateur', 'Images/s', 'Inclinaison', 'Erreurs (0)']) expect(report).toContain(word);
  expect(errors).toEqual([]);
  await browser.close();
});

test('hors ligne, dans un sous-dossier comme sur GitHub Pages', async ({}, info) => {
  const types: Record<string, string> = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json',
  };
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    let file = path.startsWith('/Appli_AR/') ? join('dist', path.slice(10)) : '';
    if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!file || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, r));
  const url = `http://localhost:${(server.address() as AddressInfo).port}/Appli_AR/`;
  // L'app ouvre la caméra d'elle-même : il lui en faut une.
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await (await browser.newContext(info.project.use)).newPage();
  await page.goto(url);
  await expect(page.locator('#engine-text')).toHaveText('Prête, même sans connexion.', { timeout: 30_000 });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Le serveur disparaît pour de bon.
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${url}?debug=1`);
  await expect(page.locator('#engine')).toHaveClass(/ready/, { timeout: 30_000 });
  await expect(page.locator('#debug-errors')).toHaveText('');
  expect(errors).toEqual([]);
  await browser.close();
});

test('nouvelle version : installée toute seule, jamais pendant une découpe', async ({}, info) => {
  let release = 1;
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    const file = join('dist', path === '/' ? 'index.html' : path);
    // Comme Cloudflare Pages : `_headers` n'est pas servi.
    if (path === '/_headers' || !existsSync(file)) return void res.writeHead(404).end();
    let body: Buffer | string = readFileSync(file);
    if (path === '/sw.js') body = `${body}\n// version ${release}`.replace("'application-' +", `'application-${release}-' +`);
    if (path === '/') body = String(body).replace('<html ', `<html data-release="${release}" `);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, r));
  const browser = await chromium.launch();
  const page = await (await browser.newContext(info.project.use)).newPage();
  let loads = 0;
  page.on('load', () => loads++);
  await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
  const html = page.locator('html');
  await expect(page.locator('#engine-text')).toHaveText('Prête, même sans connexion.', { timeout: 30_000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  expect(loads, 'pas de rechargement à la première visite').toBe(1);

  // L'application revient au premier plan : elle demande s'il y a du nouveau.
  const wake = (): Promise<unknown> => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  release = 2;
  await wake();
  await expect(html).toHaveAttribute('data-release', '2', { timeout: 15_000 });
  await page.waitForLoadState('load');
  await page.waitForTimeout(1000);
  expect(loads, 'un seul rechargement, pas de boucle').toBe(2);

  // En pleine découpe, la version suivante attend.
  await page.evaluate(() => (document.body.dataset.phase = 'live'));
  release = 3;
  const swapped = page.evaluate(
    () => new Promise<void>((r) => navigator.serviceWorker.addEventListener('controllerchange', () => r(), { once: true })),
  );
  await wake();
  await swapped;
  await page.waitForTimeout(500);
  await expect(html).toHaveAttribute('data-release', '2');
  // Ni pendant la visée, sous les yeux de l'utilisateur : seulement quand il quitte l'app ou y revient.
  await page.evaluate(() => (document.body.dataset.phase = 'aim'));
  await page.waitForTimeout(500);
  await expect(html).toHaveAttribute('data-release', '2');
  await wake();
  await expect(html).toHaveAttribute('data-release', '3', { timeout: 15_000 });
  await browser.close();
  await new Promise((r) => {
    server.close(r);
    server.closeAllConnections();
  });
});
