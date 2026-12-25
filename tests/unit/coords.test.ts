import { describe, expect, it } from 'vitest';
import { apply, multiply } from '../../src/geometry/mat3';
import {
  analysisSize, analysisToScreen, analysisToVideo, screenToAnalysis, screenToVideo, toNormalized, videoToScreen,
} from '../../src/coords';

const iphone = { w: 393, h: 852 };
const video = { w: 1080, h: 1920 };

describe('coordonnées', () => {
  it('image d’analyse : petit côté 480, proportions conservées', () => {
    expect(analysisSize(video, 480)).toEqual({ w: 480, h: 854 });
    expect(analysisSize({ w: 1920, h: 1080 }, 480)).toEqual({ w: 854, h: 480 });
    expect(analysisSize({ w: 320, h: 240 }, 480)).toEqual({ w: 320, h: 240 });
  });
  it('« cover » : le centre reste au centre, la hauteur remplit l’iPhone, les côtés sont rognés', () => {
    const m = videoToScreen(video, iphone);
    const c = apply(m, { x: 540, y: 960 });
    expect(c.x).toBeCloseTo(196.5);
    expect(c.y).toBeCloseTo(426);
    expect(apply(m, { x: 0, y: 0 }).y).toBeCloseTo(0);
    expect(apply(m, { x: 0, y: 1920 }).y).toBeCloseTo(852);
    expect(apply(m, { x: 0, y: 0 }).x).toBeLessThan(0);
  });
  it('paysage : la largeur remplit l’écran', () => {
    const m = videoToScreen({ w: 1920, h: 1080 }, { w: 852, h: 393 });
    expect(apply(m, { x: 0, y: 0 }).x).toBeCloseTo(0);
    expect(apply(m, { x: 0, y: 0 }).y).toBeLessThan(0);
  });
  it('aller-retour exact écran ↔ analyse, pour plusieurs tailles', () => {
    for (const v of [video, { w: 1920, h: 1080 }, { w: 720, h: 1280 }, { w: 640, h: 480 }]) {
      for (const s of [iphone, { w: 852, h: 393 }, { w: 1024, h: 768 }]) {
        for (const level of [480, 320]) {
          const a = analysisSize(v, level);
          const p = { x: 123.4, y: 321.9 };
          const q = apply(analysisToScreen(a, v, s), apply(screenToAnalysis(a, v, s), p));
          expect(q.x).toBeCloseTo(p.x, 8);
          expect(q.y).toBeCloseTo(p.y, 8);
          const viaVideo = multiply(videoToScreen(v, s), analysisToVideo(a, v));
          const r = apply(viaVideo, { x: 50, y: 60 });
          const d = apply(analysisToScreen(a, v, s), { x: 50, y: 60 });
          expect(r.x).toBeCloseTo(d.x, 8);
          expect(r.y).toBeCloseTo(d.y, 8);
        }
      }
    }
  });
  it('coordonnées normalisées bornées à [0,1]', () => {
    expect(toNormalized({ x: 240, y: -5 }, { w: 480, h: 854 })).toEqual({ x: 0.5, y: 0 });
    expect(apply(screenToVideo(video, iphone), { x: 196.5, y: 426 }).x).toBeCloseTo(540);
  });
});
