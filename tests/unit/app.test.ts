import { describe, expect, it } from 'vitest';
import { AdaptiveResolution } from '../../src/app/adaptive';
import { cameraErrorMessage, pickMainBackCamera } from '../../src/app/camera';

const cams = (...labels: string[]) => labels.map((label, i) => ({ kind: 'videoinput', deviceId: `id${i}`, label }));

describe('choix de la caméra arrière principale', () => {
  it('iPhone 16 en français', () => {
    const list = cams('Caméra avant', 'Caméra arrière à double objectif grand-angle', 'Caméra ultra grand-angle arrière', 'Caméra arrière');
    expect(pickMainBackCamera(list)?.label).toBe('Caméra arrière');
  });
  it('iPhone en anglais, quel que soit l’ordre', () => {
    const list = cams('Back Ultra Wide Camera', 'Back Dual Wide Camera', 'Front Camera', 'Back Camera');
    expect(pickMainBackCamera(list)?.label).toBe('Back Camera');
    const pro = cams('Back Triple Camera', 'Back Telephoto Camera', 'Back Camera', 'Back Ultra Wide Camera');
    expect(pickMainBackCamera(pro)?.label).toBe('Back Camera');
  });
  it('Android : le plus petit numéro', () => {
    const list = cams('camera2 1, facing front', 'camera2 2, facing back', 'camera2 0, facing back');
    expect(pickMainBackCamera(list)?.label).toBe('camera2 0, facing back');
  });
  it('sans nom reconnaissable : on garde le choix du navigateur', () => {
    expect(pickMainBackCamera(cams('', ''))).toBeNull();
    expect(pickMainBackCamera(cams('FaceTime HD Camera'))).toBeNull();
  });
});

describe('résolution adaptative', () => {
  const feed = (r: AdaptiveResolution, ms: number, n: number): void => {
    for (let i = 0; i < n; i++) r.add(ms);
  };
  it('reste au maximum quand le téléphone suit', () => {
    const r = new AdaptiveResolution();
    feed(r, 18, 500);
    expect(r.shortSide).toBe(480);
  });
  it('baisse par paliers, puis remonte plus tard', () => {
    const r = new AdaptiveResolution();
    feed(r, 45, 40);
    expect(r.shortSide).toBe(400);
    feed(r, 40, 40);
    expect(r.shortSide).toBe(320);
    feed(r, 8, 100);
    expect(r.shortSide).toBe(320);
    feed(r, 8, 60);
    expect(r.shortSide).toBe(400);
  });
  it('ignore une image lente isolée', () => {
    const r = new AdaptiveResolution();
    feed(r, 16, 100);
    r.add(300);
    feed(r, 16, 100);
    expect(r.shortSide).toBe(480);
  });
});

it('chaque erreur de caméra a un message en français', () => {
  Object.assign(globalThis, { isSecureContext: true });
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'Autre']) {
    const m = cameraErrorMessage(new DOMException('x', name));
    expect(m.title.length).toBeGreaterThan(5);
    expect(m.text).toMatch(/caméra|Réglages/i);
  }
  Object.assign(globalThis, { isSecureContext: false });
  expect(cameraErrorMessage(new Error()).text).toContain('https://');
});
