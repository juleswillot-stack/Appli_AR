/**
 * Contrôle après coupe : retrouve les vraies coupes sur la photo.
 *
 * Une coupe est un trait fin, d'une couleur différente de ses deux bords, et cela TOUT AU LONG
 * de la ligne (une olive ou une ombre ne l'est que par endroits). Les lignes prévues servent de
 * point de départ. Le résultat est une proposition : l'utilisateur peut déplacer chaque ligne.
 */
import { linesOf, rayHit, type Cuts, type GridCuts, type RadialCuts, type Segment } from '../geometry/cuts';
import { apply, invert, multiply, type Mat3, type Vec2 } from '../geometry/mat3';

export interface CutDetection {
  cuts: Cuts;
  /** Pour chaque trait (ordre de `linesOf`) : la coupe se voit-elle nettement ? */
  sure: boolean[];
}

interface Picture {
  data: Float32Array;
  w: number;
  h: number;
  /** Taille de la photo d'origine / taille de cette image. */
  scale: number;
}

/** Réduit par moyenne de blocs, puis adoucit légèrement (3×3). */
function picture(rgba: Uint8Array, w: number, h: number, factor: number): Picture {
  const W = Math.floor(w / factor);
  const H = Math.floor(h / factor);
  const small = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < factor; j++) for (let i = 0; i < factor; i++) sum += rgba[((y * factor + j) * w + x * factor + i) * 4 + c]!;
        small[(y * W + x) * 3 + c] = sum / (factor * factor);
      }
    }
  }
  const data = small.slice();
  const row = W * 3;
  for (let y = 1; y < H - 1; y++) {
    for (let k = y * row + 3; k < (y + 1) * row - 3; k++) {
      data[k] = 0.4 * small[k]! + 0.15 * (small[k - 3]! + small[k + 3]! + small[k - row]! + small[k + row]!);
    }
  }
  return { data, w: W, h: H, scale: factor };
}

/** Écarts testés entre le trait et ses bords, en pixels : de la coupe fine à la fente ouverte. */
const WIDTHS = [2, 4, 7];
const CLAMP = 45;

/** Netteté d'un trait de `a` à `b` (pixels de la photo d'origine), en niveaux de couleur. */
function lineScore(img: Picture, a: Vec2, b: Vec2, samples: number): number {
  const { data, w, h, scale } = img;
  const ax = a.x / scale;
  const ay = a.y / scale;
  const dx = b.x / scale - ax;
  const dy = b.y / scale - ay;
  const len = Math.hypot(dx, dy);
  if (len < 8) return 0;
  const nx = -dy / len;
  const ny = dx / len;
  let best = 0;
  for (const o of WIDTHS) {
    let n = 0;
    let m0 = 0;
    let m1 = 0;
    let m2 = 0;
    // Deux moitiés jugées séparément : un vrai trait existe du centre jusqu'au bord.
    const half = [0, 0, 0, 0, 0, 0];
    const count = [0, 0];
    for (let i = 0; i < samples; i++) {
      const t = (i + 0.5) / samples;
      const x = ax + dx * t;
      const y = ay + dy * t;
      const x0 = Math.round(x);
      const y0 = Math.round(y);
      const x1 = Math.round(x + nx * o);
      const y1 = Math.round(y + ny * o);
      const x2 = Math.round(x - nx * o);
      const y2 = Math.round(y - ny * o);
      if (Math.min(x0, x1, x2) < 0 || Math.min(y0, y1, y2) < 0 || Math.max(x0, x1, x2) >= w || Math.max(y0, y1, y2) >= h) continue;
      const c = (y0 * w + x0) * 3;
      const p = (y1 * w + x1) * 3;
      const q = (y2 * w + x2) * 3;
      const s = i * 2 < samples ? 0 : 3;
      count[s === 0 ? 0 : 1]!++;
      n++;
      for (let k = 0; k < 3; k++) {
        // Le trait doit différer de ses DEUX bords, dans le même sens : pas une simple marche.
        const u = data[c + k]! - data[p + k]!;
        const v = data[c + k]! - data[q + k]!;
        const d = u * v <= 0 ? 0 : Math.sign(u) * Math.min(Math.abs(u), Math.abs(v), CLAMP);
        half[s + k]! += d;
      }
    }
    if (n < samples * 0.4) continue;
    m0 = half[0]! + half[3]!;
    m1 = half[1]! + half[4]!;
    m2 = half[2]! + half[5]!;
    const norm = Math.hypot(m0, m1, m2);
    if (norm === 0) continue;
    const along = (s: number): number => (half[s]! * m0 + half[s + 1]! * m1 + half[s + 2]! * m2) / norm;
    const first = count[0]! > 3 ? along(0) / count[0]! : norm / n;
    const second = count[1]! > 3 ? along(3) / count[1]! : norm / n;
    const score = 0.4 * (norm / n) + 0.6 * Math.max(0, Math.min(first, second));
    if (score > best) best = score;
  }
  return best;
}

const TAU = 2 * Math.PI;
const wrapHalf = (a: number): number => a - TAU * Math.round(a / TAU);

/**
 * Une coupe est sûre si elle ressort nettement des traits quelconques du même plat : 2,4 fois
 * plus que les 3 % les plus marqués d'entre eux (bord d'un pepperoni, rangée d'olives…).
 */
const threshold = (background: readonly number[]): number => {
  const sorted = [...background].sort((a, b) => b - a);
  return Math.max(8, 2.4 * (sorted[Math.floor(sorted.length * 0.03)] ?? 0));
};

// ------------------------------------------------------------------ Rayons

/** Portion du rayon examinée : ni le centre (toutes les coupes s'y croisent), ni la croûte. */
const FROM = 0.2;
const TO = 0.92;

function detectRadial(coarse: Picture, fine: Picture, m: Mat3, outline: readonly Vec2[], plan: RadialCuts, anyRotation: boolean): CutDetection {
  const n = plan.angles.length;
  const seg = (c: Vec2, t: number): [Vec2, Vec2] => {
    const e = rayHit(outline, c, t);
    const at = (k: number): Vec2 => apply(m, { x: c.x + (e.x - c.x) * k, y: c.y + (e.y - c.y) * k });
    return [at(FROM), at(TO)];
  };
  const STEPS = 480;
  const profile = (c: Vec2): number[] =>
    Array.from({ length: STEPS }, (_, i) => lineScore(coarse, ...seg(c, (i / STEPS) * TAU), 24));
  const read = (s: readonly number[], i: number): number => s[((i % STEPS) + STEPS) % STEPS]!;
  const base = plan.angles.map((t) => (t / TAU) * STEPS);
  const gaps = base.map((_, i) => {
    const next = i + 1 < n ? base[i + 1]! : base[0]! + STEPS;
    return next - base[i]!;
  });

  /** Meilleures positions autour des lignes prévues, tournées de `shift`. */
  const pick = (s: readonly number[], shift: number): { total: number; at: number[] } => {
    let total = 0;
    const at = base.map((b, i) => {
      const lo = gaps[(i + n - 1) % n]! * 0.42;
      const hi = gaps[i]! * 0.42;
      let best = Math.round(b + shift);
      let bestScore = -1;
      for (let k = Math.ceil(b + shift - lo); k <= b + shift + hi; k++) {
        const off = (k - b - shift) / (k < b + shift ? lo : hi);
        const v = read(s, k) * (1 - 0.35 * off * off);
        if (v > bestScore) {
          bestScore = v;
          best = k;
        }
      }
      total += Math.max(0, bestScore);
      return best;
    });
    return { total, at };
  };

  let found = { total: -1, at: base, center: plan.center, shift: 0 };
  let first = profile(plan.center);
  const shifts: number[] = [0];
  if (anyRotation) {
    // Plat retrouvé dans un autre sens : on cherche d'abord la rotation d'ensemble.
    const rough: { shift: number; total: number }[] = [];
    for (let shift = 0; shift < STEPS; shift += 4) {
      const total = base.reduce((a, b) => {
        let top = 0;
        for (let k = -6; k <= 6; k++) top = Math.max(top, read(first, Math.round(b + shift) + k));
        return a + top;
      }, 0);
      rough.push({ shift, total });
    }
    rough.sort((a, b) => b.total - a.total);
    shifts.splice(0, 1, ...rough.slice(0, 4).map((r) => r.shift));
  }
  for (let j = -4; j <= 4; j++) {
    for (let i = -4; i <= 4; i++) {
      const center = { x: plan.center.x + i * 0.025, y: plan.center.y + j * 0.025 };
      const s = i === 0 && j === 0 ? first : profile(center);
      for (const shift of shifts) {
        const r = pick(s, shift);
        // À netteté égale, le centre prévu est le plus probable.
        const total = r.total * (1 - 0.012 * Math.hypot(i, j));
        if (total > found.total) {
          found = { total, at: r.at, center, shift };
          first = s;
        }
      }
    }
  }

  // Affinage sur la photo fine : chaque trait est recalé, puis le centre est leur croisement.
  let center = found.center;
  let angles = found.at.map((k) => (k / STEPS) * TAU);
  const refine = (t: number, c: Vec2, free: boolean): { p: Vec2; q: Vec2; score: number } => {
    const [a, b] = seg(c, t);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / len;
    const ny = (b.x - a.x) / len;
    const reach = Math.max(4, len * 0.035);
    const step = Math.max(1, fine.scale * 0.75);
    let best = { p: a, q: b, score: 0 };
    let bestScore = -1;
    for (let o = -reach; o <= reach; o += step) {
      const inner = free ? reach * 1.8 : 0;
      for (let i = (free ? 0 : o * 0.22) - inner; i <= (free ? 0 : o * 0.22) + inner; i += step) {
        const p = { x: a.x + nx * i, y: a.y + ny * i };
        const q = { x: b.x + nx * o, y: b.y + ny * o };
        const score = lineScore(fine, p, q, 48);
        const v = score * (1 - 0.05 * Math.abs(o / reach));
        if (v > bestScore) {
          bestScore = v;
          best = { p, q, score };
        }
      }
    }
    return best;
  };
  const inv = invertAt(m);
  // Bruit de fond : tous les rayons éloignés des coupes trouvées.
  const background: number[] = [];
  for (let k = 0; k < STEPS; k++) {
    const near = found.at.some((f) => Math.abs(wrapHalf(((k - f) / STEPS) * TAU)) < 0.09);
    if (!near) background.push(lineScore(fine, ...seg(center, (k / STEPS) * TAU), 48));
  }
  const limit = threshold(background);
  let sure: boolean[] = [];
  // Deux passes : recaler chaque trait déplace le croisement, ce qui permet de mieux recaler.
  for (let pass = 0; pass < 2; pass++) {
    const refined = angles.map((t) => refine(t, center, true));
    sure = refined.map((v) => v.score >= limit);
    const lines = refined.filter((_, i) => sure[i]);
    const before = center;
    if (lines.length >= 3 || (lines.length === 2 && n <= 3)) {
      const crossing = meet(lines.map(({ p, q }) => ({ a: inv(p), b: inv(q) })));
      if (crossing && Math.hypot(crossing.x - plan.center.x, crossing.y - plan.center.y) < 0.15) center = crossing;
    }
    angles = angles.map((t, i) => {
      // Même point du bord, vu du nouveau centre.
      const e = rayHit(outline, before, t);
      const q = sure[i] ? inv(refined[i]!.q) : e;
      return Math.atan2(q.y - center.y, q.x - center.x);
    });
  }
  // Coupe pas encore vue : on la cherche partout entre ses voisines, vue du bon centre.
  angles = angles.map((t, i) => {
    if (sure[i]) return t;
    const lo = wrapHalf(angles[(i + n - 1) % n]! - t);
    const hi = wrapHalf(angles[(i + 1) % n]! - t);
    const [a, b] = n > 2 && lo < 0 && hi > 0 ? [lo * 0.75, hi * 0.75] : [-0.6, 0.6];
    let best = { at: t, v: lineScore(fine, ...seg(center, t), 48) };
    for (let d = a; d <= b; d += 0.004) {
      const v = lineScore(fine, ...seg(center, t + d), 48);
      if (v > best.v) best = { at: t + d, v };
    }
    return best.v >= limit * 0.6 ? best.at : t;
  });
  const placed = angles.map((t) => refine(t, center, false));
  sure = placed.map((v) => v.score >= limit);
  angles = angles.map((t, i) => {
    // Coupe douteuse mais visible : sa position mesurée reste la meilleure proposition.
    if (placed[i]!.score < limit * 0.5) return t;
    const q = inv(placed[i]!.q);
    return Math.atan2(q.y - center.y, q.x - center.x);
  });
  // Angles croissants à partir du premier.
  const from = angles[0]!;
  let previous = 0;
  angles = angles.map((t, i) => {
    if (i === 0) return from;
    let d = wrapHalf(t - from);
    while (d <= previous) d += TAU;
    previous = d;
    return from + d;
  });
  if (previous >= TAU) return { cuts: { ...plan }, sure: sure.map(() => false) };
  return { cuts: { kind: 'radial', center, angles }, sure };
}

const invertAt = (m: Mat3): ((p: Vec2) => Vec2) => {
  const back = invert(m);
  return (p) => apply(back, p);
};

/** Point le plus proche de toutes les droites (moindres carrés). */
function meet(lines: readonly Segment[]): Vec2 | null {
  let xx = 0;
  let xy = 0;
  let yy = 0;
  let bx = 0;
  let by = 0;
  for (const { a, b } of lines) {
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / len;
    const ny = (b.x - a.x) / len;
    const c = nx * a.x + ny * a.y;
    xx += nx * nx;
    xy += nx * ny;
    yy += ny * ny;
    bx += nx * c;
    by += ny * c;
  }
  const det = xx * yy - xy * xy;
  if (det < 0.05 * lines.length) return null;
  return { x: (bx * yy - by * xy) / det, y: (by * xx - bx * xy) / det };
}

// ------------------------------------------------------------------ Rangées

/** Trait recalé dans une bande, et sa netteté. */
interface Slid {
  u0: number;
  u1: number;
  score: number;
  sure: boolean;
}

/** Recale les traits qui traversent une bande ; `at(u, v)` : position u du trait à la hauteur v. */
function slideAll(
  coarse: Picture, fine: Picture, m: Mat3, at: (u: number, v: number) => Vec2,
  starts: readonly number[], v0: number, v1: number,
): Slid[] {
  const pad = (v1 - v0) * 0.05;
  const score = (img: Picture, a: number, b: number, n: number): number =>
    lineScore(img, apply(m, at(a + (b - a) * 0.05, v0 + pad)), apply(m, at(b - (b - a) * 0.05, v1 - pad)), n);
  const p = apply(m, at(0.5, (v0 + v1) / 2));
  const q = apply(m, at(0.51, (v0 + v1) / 2));
  const perPixel = 0.01 / Math.max(1e-6, Math.hypot(q.x - p.x, q.y - p.y));
  const found = starts.map((u0, i): Omit<Slid, 'sure'> => {
    const reach = 0.4 * Math.min(u0 - (starts[i - 1] ?? 0), (starts[i + 1] ?? 1) - u0);
    let best = { a: u0, b: u0, v: -1 };
    const search = (img: Picture, a0: number, b0: number, span: number, n: number): void => {
      const step = Math.max(perPixel * img.scale, span / 40);
      for (let a = a0 - span; a <= a0 + span; a += step) {
        for (let b = b0 - span; b <= b0 + span; b += step) {
          // Une coupe reste à peu près parallèle à la ligne prévue.
          if (Math.abs(a - b - (a0 - b0)) > span * 0.8) continue;
          const v = score(img, a, b, n) * (1 - 0.15 * ((a + b - 2 * u0) / (2 * reach)) ** 2);
          if (v > best.v) best = { a, b, v };
        }
      }
    };
    search(coarse, u0, u0, reach, 24);
    const { a, b } = best;
    best.v = -1;
    search(fine, a, b, Math.max(perPixel * coarse.scale * 2, reach * 0.06), 48);
    return { u0: best.a, u1: best.b, score: score(fine, best.a, best.b, 48) };
  });
  // Bruit de fond : traits quelconques de TOUTE la bande, loin des coupes trouvées. Mesuré près
  // de chaque trait seulement, il serait trop pauvre quand les parts sont étroites.
  const background: number[] = [];
  const away = perPixel * 9;
  for (let i = 0; i <= 160; i++) {
    for (const tilt of [-0.12, -0.05, 0, 0.05, 0.12]) {
      const x = 0.03 + (0.94 * i) / 160 - tilt / 2;
      const y = x + tilt;
      if (Math.min(x, y) < 0.02 || Math.max(x, y) > 0.98) continue;
      // Un trait qui en croise un autre en biais n'en partage qu'un point : il compte.
      if (found.some((f) => (x - f.u0) * (y - f.u1) > 0 ? Math.min(Math.abs(x - f.u0), Math.abs(y - f.u1)) < away : Math.abs(x - f.u0) + Math.abs(y - f.u1) < 4 * away)) continue;
      background.push(score(fine, x, y, 48));
    }
  }
  const limit = threshold(background);
  return found.map((f) => ({ ...f, sure: f.score >= limit }));
}

function detectGrid(coarse: Picture, fine: Picture, m: Mat3, plan: GridCuts): CutDetection & { total: number } {
  const sure: boolean[] = [];
  let total = 0;
  let count = 0;
  const judge = (r: { score: number; sure: boolean }): void => {
    sure.push(r.sure);
    total += r.score;
    count++;
  };
  const ys = plan.rows.map((l) => (l.a.y + l.b.y) / 2);
  const rows = slideAll(coarse, fine, m, (u, v) => ({ x: v, y: u }), ys, 0, 1).map((r) => {
    judge(r);
    return { a: { x: 0, y: r.u0 }, b: { x: 1, y: r.u1 } };
  });
  const cols: Segment[][] = [];
  for (let j = 0; j < plan.cols.length; ) {
    let end = j;
    while (end + 1 < plan.cols.length && plan.cols[end + 1] === plan.cols[j]) end++;
    const v0 = ys[j - 1] ?? 0;
    const v1 = ys[end] ?? 1;
    const xs = plan.cols[j]!.map((l) => (l.a.x + l.b.x) / 2);
    const lines = slideAll(coarse, fine, m, (u, v) => ({ x: u, y: v }), xs, v0, v1).map((r) => {
      judge(r);
      const slope = (r.u1 - r.u0) / (v1 - v0);
      return { a: { x: r.u0 - slope * v0, y: 0 }, b: { x: r.u1 + slope * (1 - v1), y: 1 } };
    });
    for (; j <= end; j++) cols.push(lines);
  }
  return { cuts: { kind: 'grid', rows, cols }, sure, total: total / Math.max(1, count) };
}

/**
 * `unitToImage` : repère unité du plat → pixels de la photo. Plusieurs plans possibles quand on
 * ne sait plus dans quel sens est le plat : le plus net l'emporte.
 */
export function detectCuts(
  rgba: Uint8Array, w: number, h: number, unitToImage: Mat3, outline: readonly Vec2[],
  candidates: readonly Cuts[], anyRotation: boolean,
): CutDetection {
  const short = Math.min(w, h);
  const coarse = picture(rgba, w, h, Math.max(1, Math.round(short / 320)));
  const fine = picture(rgba, w, h, Math.max(1, Math.floor(short / 720)));
  const plan = candidates[0]!;
  // Un plat est coupé ou ne l'est pas : une ou deux « coupes » isolées sont du hasard (rangée
  // d'amandes, bord de fraise). Mesuré sur 312 images : un plat entier monte jusqu'à la moitié de
  // traits « vus » quand les bandes sont très étroites ; un plat coupé dépasse presque toujours les
  // deux tiers. En dessous, la découpe prévue est un meilleur point de départ.
  const orPlan = (d: CutDetection): CutDetection =>
    d.sure.filter(Boolean).length * 3 >= d.sure.length * 2 ? { cuts: d.cuts, sure: d.sure } : { cuts: plan, sure: linesOf(plan, outline).map(() => false) };
  if (plan.kind === 'radial' && plan.end !== undefined) {
    // Plat entamé : les deux bords déjà coupés sont connus, seuls les traits entre eux sont cherchés.
    const d = detectRadial(coarse, fine, unitToImage, outline, plan, false);
    if (d.cuts.kind !== 'radial') return orPlan(d);
    const { center, angles } = d.cuts;
    const from = plan.angles[0]!;
    const { end } = plan;
    const all = [from, ...angles.slice(1).map((t) => t - TAU * Math.floor((t - from) / TAU))];
    if (![...all.slice(1), end].every((t, i) => t > all[i]!)) return orPlan({ cuts: plan, sure: d.sure.slice(1).map(() => false) });
    return orPlan({ cuts: { kind: 'radial', center, angles: all, end }, sure: d.sure.slice(1) });
  }
  if (plan.kind === 'radial') return orPlan(detectRadial(coarse, fine, unitToImage, outline, plan, anyRotation));
  if (plan.kind === 'slices') {
    const d = detectGrid(coarse, fine, multiply(unitToImage, plan.box), { kind: 'grid', rows: [], cols: [plan.lines] });
    return orPlan({ cuts: { ...plan, lines: d.cuts.kind === 'grid' ? d.cuts.cols[0]! : plan.lines }, sure: d.sure });
  }
  const results = candidates.flatMap((c) => (c.kind === 'grid' ? [detectGrid(coarse, fine, unitToImage, c)] : []));
  const { cuts, sure } = results.reduce((a, b) => (b.total > a.total ? b : a));
  if (linesOf(cuts, outline).length !== sure.length) throw new Error('Coupes incohérentes');
  return orPlan({ cuts, sure });
}
