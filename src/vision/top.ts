/**
 * Dessus d'un plat épais entamé (fromage, gâteau).
 *
 * Le modèle détoure tout ce qui est fromage, tranches verticales comprises. Dans le plan redressé, tout
 * point situé plus bas que le dessus glisse vers le point N placé à la verticale du téléphone : le pied du
 * plat est le dessus réduit d'un facteur `s` autour de N. Les bords tournés vers N montrent donc leur
 * flanc, les autres non. On cherche l'arête du dessus dans la photo, à toutes les hauteurs possibles,
 * puis on retire ce qui n'est que du flanc.
 */
import type { CV } from './cv';
import { apply, invert, projectiveW, signedArea, type Mat3, type Vec2 } from '../geometry/mat3';
import { openedAt } from '../geometry/cuts';
import { contourFromMask, fill, fitFree, resample, type MaskContour } from './fit';

/** Au-delà, la forme est pleine : ni part manquante, ni creux. */
const FULL = 0.97;
/** Plus petit rapport cherché : fromage de 3 cm filmé à 8 cm. */
const DEEPEST = 0.6;
/** Écart de couleur moyen (sur 255) à partir duquel l'arête est crue. */
const MIN_CONTRAST = 7;

/** Rapport pied / dessus, ou `null` si aucune arête nette ne ressort. */
export function footRatio(
  edge: readonly Vec2[], rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, rectify: Mat3,
): number | null {
  const back = invert(rectify);
  // La verticale passe par le centre de l'image une fois celle-ci redressée.
  const N = { x: w / 2, y: h / 2 };
  const n = 360;
  const raw = resample(edge, n).map((p) => apply(rectify, p));
  const flat = raw.map((_, i) => {
    let x = 0;
    let y = 0;
    for (let d = -3; d <= 3; d++) {
      const p = raw[(i + d + n) % n]!;
      x += p.x / 7;
      y += p.y / 7;
    }
    return { x, y };
  });
  const turn = Math.sign(signedArea(flat)) || 1;
  const walls = flat.flatMap((q, i) => {
    const a = flat[(i + n - 3) % n]!;
    const b = flat[(i + 3) % n]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const out = { x: (turn * (b.y - a.y)) / l, y: (-turn * (b.x - a.x)) / l };
    const far = Math.hypot(q.x - N.x, q.y - N.y);
    return far > 12 && (out.x * (q.x - N.x) + out.y * (q.y - N.y)) / far < -0.3 ? [{ q, out }] : [];
  });
  if (walls.length < n * 0.08) return null;

  const color = (p: Vec2): [number, number, number] | null => {
    if (projectiveW(back, p) <= 0) return null;
    const c = apply(back, p);
    const x = Math.round(c.x);
    const y = Math.round(c.y);
    if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) return null;
    const sum: [number, number, number] = [0, 0, 0];
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        for (let k = 0; k < 3; k++) sum[k]! += rgba[((y + j) * w + x + i) * 4 + k]! / 9;
      }
    }
    return sum;
  };
  const reach = Math.max(3, Math.min(w, h) * 0.008);
  /** Différence de couleur moyenne, dans le même sens tout du long : les taches s'annulent. */
  const contrast = (s: number): number => {
    const sum = [0, 0, 0];
    let count = 0;
    for (const { q, out } of walls) {
      const p = { x: N.x + (q.x - N.x) / s, y: N.y + (q.y - N.y) / s };
      // Flanc étroit : on compare de plus près, sans déborder sur la table.
      const gap = Math.max(1.5, Math.min(reach, Math.hypot(p.x - q.x, p.y - q.y) / 2.5));
      const a = color({ x: p.x + out.x * gap, y: p.y + out.y * gap });
      const b = color({ x: p.x - out.x * gap, y: p.y - out.y * gap });
      if (!a || !b) continue;
      for (let k = 0; k < 3; k++) sum[k]! += Math.max(-45, Math.min(45, a[k]! - b[k]!));
      count++;
    }
    return count < walls.length * 0.6 ? 0 : Math.hypot(sum[0]!, sum[1]!, sum[2]!) / count;
  };
  const scores: number[] = [];
  for (let s = 1; s >= DEEPEST - 1e-9; s -= 0.01) scores.push(contrast(s));
  // Creux puis bosse : le premier creux sépare le pied du plat (toujours contrasté) des arêtes. Le masque
  // déborde parfois de quelques pixels : une bosse collée au pied est encore le pied. De deux bosses
  // comparables, la plus éloignée est l'arête du dessus ; l'autre est une ligne du flanc.
  const far = walls.map(({ q }) => Math.hypot(q.x - N.x, q.y - N.y)).sort((a, b) => a - b)[walls.length >> 1]!;
  const peaks: number[] = [];
  let low = Infinity;
  let high = -1;
  scores.forEach((v, i) => {
    if (high < 0) {
      low = Math.min(low, v);
      if (low < v * 0.6) high = i;
    } else if (v > scores[high]!) high = i;
    else if (v < scores[high]! * 0.6) {
      peaks.push(high);
      high = -1;
      low = v;
    }
  });
  if (high >= 0 && high < scores.length - 1) peaks.push(high);
  const real = peaks.filter((i) => far * (1 / (1 - i * 0.01) - 1) > 6);
  const top = Math.max(...real.map((i) => scores[i]!));
  const best = real.filter((i) => scores[i]! >= top * 0.5).at(-1);
  if (best === undefined) return null;
  const calm = [...scores].sort((a, b) => a - b)[Math.floor(scores.length * 0.3)]!;
  const peak = scores[best]!;
  return peak >= MIN_CONTRAST && peak >= 2 * calm ? 1 - best * 0.01 : null;
}

/** Contour du dessus seul ; le contour d'origine si le plat est plat, plein, ou si l'arête ne se voit pas. */
export function topSurface(
  cv: CV, contour: MaskContour, rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, touch: Vec2, rectify: Mat3,
): MaskContour {
  const s = footRatio(contour.edge, rgba, w, h, rectify);
  if (s === null) return contour;
  const back = invert(rectify);
  const N = { x: w / 2, y: h / 2 };
  const all = fill(contour.edge, w, h);
  const top = new Uint8Array(w * h);
  const steps = 10;
  for (let i = 0; i < all.length; i++) {
    if (!all[i]) continue;
    const p = apply(rectify, { x: i % w, y: Math.floor(i / w) });
    let ok = true;
    // Un point du dessus est vu avec tout ce qu'il y a dessous, jusqu'au pied du plat.
    for (let k = 1; k <= steps && ok; k++) {
      const t = 1 - ((1 - s) * k) / steps;
      const q = apply(back, { x: N.x + (p.x - N.x) * t, y: N.y + (p.y - N.y) * t });
      const x = Math.round(q.x);
      const y = Math.round(q.y);
      ok = x < 0 || y < 0 || x >= w || y >= h || all[y * w + x]! > 0;
    }
    if (ok) top[i] = 255;
  }
  const found = contourFromMask(cv, top, w, h, touch);
  if (!found || found.areaRatio < contour.areaRatio * 0.4) return contour;
  if (contour.solidity <= FULL) return found;
  // Forme pleine : la croûte d'une pizza ressemble à un flanc. On n'y croit que pour un plat entamé,
  // coupé droit (demi-fromage, grosse part).
  const free = fitFree(found.edge, rectify, null, w, h);
  return free && openedAt(free) ? found : contour;
}
