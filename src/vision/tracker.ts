/**
 * Suivi du plat par sa TEXTURE. Sortie : homographie image de référence → image courante.
 *
 * À chaque image :
 *  1. mouvement : flot optique Lucas-Kanade pyramidal image précédente → courante, avec
 *     contrôle aller-retour, puis homographie RANSAC (la main et le couteau sont rejetés) ;
 *  2. recalage : la référence est redessinée dans la pose estimée, puis comparée à l'image
 *     courante. Chaque image est donc mesurée par rapport à la RÉFÉRENCE : aucune dérive ne
 *     s'accumule, et les points masqués un moment sont repris dès qu'ils réapparaissent ;
 *  3. vérification : corrélation par cases entre la référence et l'image. Si trop peu de
 *     cases concordent, le résultat est refusé : mieux vaut aucune ligne qu'une ligne fausse.
 * Une fois par seconde, et en continu quand le plat est perdu, ORB + RANSAC retrouvent la
 * pose sans aucun a priori.
 */
import type { CV, KeyPointVector, Mat, Matcher, Orb } from './cv';
import { scoped } from './cv';
import {
  apply,
  homographyFrom4,
  isConvex,
  multiply,
  normalize,
  projectiveW,
  scaling,
  signedArea,
  translation,
  type Mat3,
  type Vec2,
} from '../geometry/mat3';

const MAX_POINTS = 240;
/** Texture minimale : gradient moyen (niveaux de gris par pixel) dans la direction faible. */
const MIN_GRADIENT = 1.6;
const CELL_SAMPLES = 7;
const CELL_MATCH = 0.55;
/** Part minimale de cases concordantes : suivi en cours / après une relocalisation. */
const KEEP_CONFIDENCE = 0.3;
const RELOCALIZE_CONFIDENCE = 0.42;
/**
 * Une main posée sur un petit gâteau cache la moitié des cases. On accepte alors moins de
 * cases concordantes, à condition qu'elles soient réparties sur tout le plat. Mesuré sur les
 * scènes de test : une pose sans rapport avec la vraie n'obtient jamais plus de 7 %.
 */
const KEEP_SPREAD_CONFIDENCE = 0.12;
const RELOCALIZE_SPREAD_CONFIDENCE = 0.22;
const MIN_GOOD_CELLS = 7;
/** Images pendant lesquelles un plat tout juste perdu garde le seuil du suivi en cours. */
const GRACE_FRAMES = 10;
const MIN_CELL_SPREAD = 0.55;
const ORB_PERIOD = 30;

export interface ReferenceInfo {
  points: number;
  cells: number;
  orbFeatures: number;
  /** Faux si le plat est trop uni pour être suivi (glaçage lisse…). */
  textured: boolean;
}

export interface TrackResult {
  tracking: boolean;
  /** Référence → image courante, lissée. `null` si le plat est perdu. */
  H: Mat3 | null;
  /** Points de référence visibles, points suivis, puis points retenus par RANSAC. */
  visible: number;
  tracked: number;
  inliers: number;
  /** Part des cases du plat qui ressemblent à la référence (0 à 1). */
  confidence: number;
  relocalized: boolean;
  /** Durée du calcul, en ms. */
  ms: number;
  /** Positions des points retenus (x, y, x, y…), pour le mode debug. */
  points: Float32Array;
}

interface Cell {
  /** Points d'échantillonnage dans la référence demi-résolution. */
  xy: Float32Array;
  /** Valeurs centrées et normées. */
  ref: Float32Array;
}

interface Estimate {
  H: Mat3;
  used: number;
  inliers: number;
  points: Float32Array;
}

interface Reference {
  gray: Mat;
  half: Mat;
  w: number;
  h: number;
  polygon: Vec2[];
  area: number;
  center: Vec2;
  points: Float32Array;
  cells: Cell[];
  keypoints: Float32Array;
  descriptors: Mat;
}

/** Résultat de la vérification d'une pose. */
interface Match {
  /** Part des cases visibles qui concordent. */
  ratio: number;
  /** Nombre de cases concordantes. */
  good: number;
  /** Étendue des cases concordantes, rapportée à celle des cases visibles. */
  spread: number;
}
const NO_MATCH: Match = { ratio: 0, good: 0, spread: 0 };

function accepted(m: Match, lost: boolean): boolean {
  if (m.ratio >= (lost ? RELOCALIZE_CONFIDENCE : KEEP_CONFIDENCE)) return true;
  return (
    m.ratio >= (lost ? RELOCALIZE_SPREAD_CONFIDENCE : KEEP_SPREAD_CONFIDENCE) &&
    m.good >= MIN_GOOD_CELLS && m.spread >= MIN_CELL_SPREAD
  );
}

/** Remplit un polygone convexe à 255 dans une image en niveaux de gris. */
function fillConvex(data: Uint8Array, w: number, h: number, poly: readonly Vec2[]): void {
  const ys = poly.map((p) => p.y);
  const y0 = Math.max(0, Math.ceil(Math.min(...ys)));
  const y1 = Math.min(h - 1, Math.floor(Math.max(...ys)));
  for (let y = y0; y <= y1; y++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      if (a.y > y === b.y > y) continue;
      const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    const x0 = Math.max(0, Math.ceil(lo));
    const x1 = Math.min(w - 1, Math.floor(hi));
    if (x1 >= x0) data.fill(255, y * w + x0, y * w + x1 + 1);
  }
}

const shrink = (poly: readonly Vec2[], c: Vec2, k: number): Vec2[] =>
  poly.map((p) => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }));

const HALF = scaling(0.5);
const DOUBLE = scaling(2);
/**
 * Petit côté de l'image de recalage. Il ne baisse pas avec la résolution d'analyse : sur une image
 * plus petite, un petit gâteau n'accroche que par un bout et le reste des lignes part de travers.
 */
const WORK_SIDE = 240;

export class PlateTracker {
  private ref: Reference | null = null;
  private prev: Mat | null = null;
  /** Dernière pose fiable (non lissée). */
  private pose: Mat3 | null = null;
  private poseSize = { w: 0, h: 0 };
  /** Échelle de l'image de recalage par rapport à l'image d'analyse. */
  private k = 0.5;
  private smooth: Mat3 | null = null;
  private lostFrames = 0;
  private frame = 0;
  private readonly orbRef: Orb;
  private readonly orbLive: Orb;
  private readonly matcher: Matcher;
  private readonly none: Mat;

  constructor(private readonly cv: CV) {
    this.orbRef = new cv.ORB(600, 1.2, 8, 15, 0, 2, 0, 31, 8);
    this.orbLive = new cv.ORB(450, 1.2, 6, 15, 0, 2, 0, 31, 8);
    this.matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    this.none = new cv.Mat();
  }

  dispose(): void {
    this.clear();
    this.orbRef.delete();
    this.orbLive.delete();
    this.matcher.delete();
    this.none.delete();
  }

  /** Oublie la référence et libère toutes les images. */
  clear(): void {
    if (this.ref) for (const m of [this.ref.gray, this.ref.half, this.ref.descriptors]) m.delete();
    this.prev?.delete();
    this.ref = null;
    this.prev = null;
    this.pose = null;
    this.smooth = null;
    this.lostFrames = 0;
    this.frame = 0;
  }

  get hasReference(): boolean {
    return this.ref !== null;
  }

  /** Verrouille le plat : `polygon` est son contour dans l'image de référence `source`. */
  setReference(source: Mat, polygon: readonly Vec2[]): ReferenceInfo {
    const { cv } = this;
    this.clear();
    const w = source.cols;
    const h = source.rows;
    const center = {
      x: polygon.reduce((s, p) => s + p.x, 0) / polygon.length,
      y: polygon.reduce((s, p) => s + p.y, 0) / polygon.length,
    };
    const gray = new cv.Mat();
    source.copyTo(gray);
    const half = new cv.Mat();
    cv.resize(gray, half, new cv.Size(w >> 1, h >> 1), 0, 0, cv.INTER_AREA);
    const descriptors = new cv.Mat();
    // Le bord touche la table et le flanc, qui bougent différemment : on reste en retrait.
    const inner = shrink(polygon, center, 0.95);
    const area = Math.abs(signedArea(polygon));

    const { points, keypoints } = scoped((keep) => {
      const mask = keep(new cv.Mat(h, w, cv.CV_8UC1));
      mask.data.fill(0);
      fillConvex(mask.data, w, h, inner);
      const corners = keep(new cv.Mat());
      const spacing = Math.min(16, Math.max(4, Math.sqrt(area / MAX_POINTS) * 0.72));
      cv.goodFeaturesToTrack(gray, corners, MAX_POINTS, 0.004, spacing, mask, 5);
      const kept: number[] = [];
      const xy = corners.data32F;
      for (let i = 0; i < corners.rows; i++) {
        const x = xy[i * 2]!;
        const y = xy[i * 2 + 1]!;
        if (gradientStrength(gray, x, y) >= MIN_GRADIENT) kept.push(x, y);
      }
      const kps = keep(new cv.KeyPointVector());
      this.orbRef.detectAndCompute(gray, mask, kps, descriptors);
      return { points: Float32Array.from(kept), keypoints: keypointArray(kps, 1) };
    });

    const cells = buildCells(half, shrink(inner, center, 1).map((p) => apply(HALF, p)));
    this.ref = { gray, half, w, h, polygon: [...polygon], area, center, points, cells, keypoints, descriptors };
    return {
      points: points.length / 2,
      cells: cells.length,
      orbFeatures: keypoints.length / 2,
      textured: points.length / 2 >= 30 && cells.length >= 10 && spreadSectors(points, center) >= 5,
    };
  }

  /** Analyse une image (niveaux de gris). `gray` est copiée si besoin, jamais conservée. */
  track(gray: Mat): TrackResult {
    const t0 = performance.now();
    const { cv, ref } = this;
    if (!ref) throw new Error('Aucune référence : setReference() d’abord');
    const w = gray.cols;
    const h = gray.rows;
    this.frame++;

    return scoped((keep) => {
      const wanted = WORK_SIDE / Math.min(w, h);
      this.k = wanted > 0.9 ? 1 : Math.max(0.5, wanted);
      const half = keep(new cv.Mat());
      cv.resize(gray, half, new cv.Size(Math.round(w * this.k), Math.round(h * this.k)), 0, 0, cv.INTER_AREA);

      let guess = this.pose;
      // Nouvelle taille d'analyse (résolution adaptative) : la pose suit le changement d'échelle.
      if (guess && (this.poseSize.w !== w || this.poseSize.h !== h)) {
        const sameShape = Math.abs(this.poseSize.w / this.poseSize.h - w / h) < 0.02;
        guess = sameShape
          ? multiply(scaling(w / this.poseSize.w, h / this.poseSize.h), guess)
          : null;
      }

      let best: Estimate | null = null;
      let tracked = 0;
      let relocalized = false;
      const visible = guess ? this.project(guess, w, h).count : 0;

      if (guess) {
        let start = guess;
        const usePrev = this.lostFrames === 0 && this.prev && this.prev.cols === w && this.prev.rows === h;
        if (usePrev) {
          const flow = this.flow(this.prev!, gray, guess);
          if (flow) {
            tracked = flow.used;
            if (this.plausible(flow.H, w, h, guess)) start = flow.H;
          }
        }
        const tryFrom = (from: Mat3): Estimate | null => {
          const found = this.align(half, from, w, h);
          return found && this.plausible(found.H, w, h, guess) ? found : null;
        };
        best = tryFrom(start);
        // Une main qui bouge peut entraîner le flot : on repart alors de la pose précédente.
        if (!best && start !== guess) best = tryFrom(guess);
        tracked = Math.max(tracked, best?.used ?? 0);
      }

      const check = best ? this.verify(half, best.H) : NO_MATCH;
      let confidence = check.ratio;
      let ok = accepted(check, this.lostFrames > GRACE_FRAMES);

      // Recalage périodique sans a priori, ou recherche du plat s'il est perdu.
      if (!ok || this.frame % ORB_PERIOD === 0) {
        // Perdu : on alterne deux échelles. La pleine résolution retrouve un petit plat.
        const fullSize = !ok && this.lostFrames % 2 === 1;
        const found = this.relocalize(half, fullSize ? gray : half, w, h);
        if (found) {
          const score = this.verify(half, found.H);
          if (ok ? score.ratio >= confidence + 0.12 : accepted(score, true)) {
            relocalized = !ok;
            best = found;
            confidence = score.ratio;
            ok = true;
          }
        }
      }

      if (ok && best) {
        this.smooth = this.lostFrames > 0 || relocalized ? best.H : this.filter(best.H);
        this.pose = best.H;
        this.poseSize = { w, h };
        this.lostFrames = 0;
        this.prev ??= new cv.Mat();
        gray.copyTo(this.prev);
      } else {
        this.lostFrames++;
        this.smooth = null;
        // La dernière pose sert encore un instant de point de départ, puis on l'oublie.
        if (this.lostFrames > 20) this.pose = null;
      }

      return {
        tracking: ok,
        H: ok ? this.smooth : null,
        visible,
        tracked: ok ? best!.used : tracked,
        inliers: ok ? best!.inliers : 0,
        confidence,
        relocalized,
        ms: performance.now() - t0,
        points: ok ? best!.points : new Float32Array(0),
      };
    });
  }

  /** Référence → image d'analyse, ramenée à : référence réduite de moitié → image de recalage. */
  private toWork(H: Mat3): Mat3 {
    return multiply(multiply(scaling(this.k), H), DOUBLE);
  }

  /** Points de référence projetés par H et visibles dans l'image. */
  private project(H: Mat3, w: number, h: number, margin = 6): { src: Float32Array; dst: Float32Array; count: number } {
    const pts = this.ref!.points;
    const src = new Float32Array(pts.length);
    const dst = new Float32Array(pts.length);
    let n = 0;
    for (let i = 0; i < pts.length; i += 2) {
      const p = { x: pts[i]!, y: pts[i + 1]! };
      if (projectiveW(H, p) <= 0) continue;
      const q = apply(H, p);
      if (q.x < margin || q.y < margin || q.x > w - 1 - margin || q.y > h - 1 - margin) continue;
      src[n * 2] = p.x;
      src[n * 2 + 1] = p.y;
      dst[n * 2] = q.x;
      dst[n * 2 + 1] = q.y;
      n++;
    }
    return { src: src.subarray(0, n * 2), dst: dst.subarray(0, n * 2), count: n };
  }

  /** Étape 1 : flot optique image précédente → image courante, avec contrôle aller-retour. */
  private flow(prev: Mat, cur: Mat, H: Mat3): Estimate | null {
    const { cv } = this;
    const { src, dst, count } = this.project(H, cur.cols, cur.rows);
    if (count < 8) return null;
    return scoped((keep) => {
      const box = this.region(dst, cur.cols, cur.rows, 56);
      const a = keep(prev.roi(box));
      const b = keep(cur.roi(box));
      const p0 = keep(new cv.Mat(count, 1, cv.CV_32FC2));
      for (let i = 0; i < count; i++) {
        p0.data32F[i * 2] = dst[i * 2]! - box.x;
        p0.data32F[i * 2 + 1] = dst[i * 2 + 1]! - box.y;
      }
      const p1 = keep(new cv.Mat());
      const back = keep(new cv.Mat());
      const s1 = keep(new cv.Mat());
      const s2 = keep(new cv.Mat());
      const err = keep(new cv.Mat());
      const win = new cv.Size(15, 15);
      const criteria = new cv.TermCriteria(3, 12, 0.05);
      cv.calcOpticalFlowPyrLK(a, b, p0, p1, s1, err, win, 3, criteria);
      // Retour, avec la position de départ comme première estimation.
      p0.copyTo(back);
      cv.calcOpticalFlowPyrLK(b, a, p1, back, s2, err, win, 1, criteria, cv.OPTFLOW_USE_INITIAL_FLOW);
      const f0 = p0.data32F;
      const f1 = p1.data32F;
      const fb = back.data32F;
      const from: number[] = [];
      const to: number[] = [];
      for (let i = 0; i < count; i++) {
        if (!s1.data[i] || !s2.data[i]) continue;
        if (Math.hypot(fb[i * 2]! - f0[i * 2]!, fb[i * 2 + 1]! - f0[i * 2 + 1]!) > 0.8) continue;
        from.push(src[i * 2]!, src[i * 2 + 1]!);
        to.push(f1[i * 2]! + box.x, f1[i * 2 + 1]! + box.y);
      }
      return this.ransac(from, to, 3);
    });
  }

  /** Étape 2 : recalage fin sur la référence redessinée dans la pose estimée. */
  private align(half: Mat, start: Mat3, w: number, h: number): Estimate | null {
    const { cv, ref } = this;
    const { k } = this;
    let H = start;
    let result: Estimate | null = null;
    for (let pass = 0; pass < 2; pass++) {
      const step = scoped((keep): { est: Estimate; shift: number } | null => {
        const { src, dst, count } = this.project(H, w, h, 7 / k);
        if (count < 8) return null;
        const mid = dst.map((v) => v * k);
        const box = this.region(mid, half.cols, half.rows, 14);
        const m = multiply(translation(-box.x, -box.y), this.toWork(H));
        const M = keep(new cv.Mat(3, 3, cv.CV_64FC1));
        M.data64F.set(m);
        const view = keep(new cv.Mat());
        cv.warpPerspective(
          ref!.half, view, M, new cv.Size(box.width, box.height), cv.INTER_LINEAR, cv.BORDER_REPLICATE,
        );
        const target = keep(half.roi(box));
        const p0 = keep(new cv.Mat(count, 1, cv.CV_32FC2));
        for (let i = 0; i < count; i++) {
          p0.data32F[i * 2] = mid[i * 2]! - box.x;
          p0.data32F[i * 2 + 1] = mid[i * 2 + 1]! - box.y;
        }
        const p1 = keep(new cv.Mat());
        const st = keep(new cv.Mat());
        const err = keep(new cv.Mat());
        cv.calcOpticalFlowPyrLK(
          view, target, p0, p1, st, err, new cv.Size(11, 11), 1, new cv.TermCriteria(3, 12, 0.03),
        );
        const f0 = p0.data32F;
        const f1 = p1.data32F;
        const from: number[] = [];
        const to: number[] = [];
        for (let i = 0; i < count; i++) {
          const dx = f1[i * 2]! - f0[i * 2]!;
          const dy = f1[i * 2 + 1]! - f0[i * 2 + 1]!;
          if (!st.data[i] || Math.hypot(dx, dy) > 12) continue;
          from.push(src[i * 2]!, src[i * 2 + 1]!);
          to.push((f1[i * 2]! + box.x) / k, (f1[i * 2 + 1]! + box.y) / k);
        }
        const est = this.ransac(from, to, 1.1 / k);
        if (!est || !this.wellSpread(est.points, est.H)) return null;
        const c0 = apply(H, ref!.center);
        const c1 = apply(est.H, ref!.center);
        return { est, shift: Math.hypot(c1.x - c0.x, c1.y - c0.y) };
      });
      if (!step) return result;
      result = step.est;
      H = result.H;
      // Le premier passage suffit si l'estimation de départ était déjà bonne.
      if (step.shift * k < 1.25) break;
    }
    return result;
  }

  private ransac(from: number[], to: number[], threshold: number): Estimate | null {
    const { cv } = this;
    const n = from.length / 2;
    if (n < 8) return null;
    return scoped((keep) => {
      const a = keep(new cv.Mat(n, 1, cv.CV_32FC2));
      const b = keep(new cv.Mat(n, 1, cv.CV_32FC2));
      a.data32F.set(from);
      b.data32F.set(to);
      const mask = keep(new cv.Mat());
      const m = keep(cv.findHomography(a, b, cv.RANSAC, threshold, mask, 500, 0.99));
      if (m.empty()) return null;
      const H = normalize(Array.from(m.data64F));
      if (!H.every(Number.isFinite)) return null;
      const pts: number[] = [];
      for (let i = 0; i < n; i++) if (mask.data[i]) pts.push(to[i * 2]!, to[i * 2 + 1]!);
      const inliers = pts.length / 2;
      if (inliers < 9 || inliers / n < 0.22) return null;
      return { H, used: n, inliers, points: Float32Array.from(pts) };
    });
  }

  /** Les points retenus doivent couvrir le plat : groupés dans un coin, H extrapole mal. */
  private wellSpread(points: Float32Array, H: Mat3): boolean {
    const size = Math.sqrt(Math.abs(signedArea(this.ref!.polygon.map((p) => apply(H, p)))));
    return narrowWidth(points) > 0.07 * size;
  }

  /** Étape 3 : part des cases du plat qui ressemblent à la référence. */
  private verify(half: Mat, H: Mat3): Match {
    const { cells } = this.ref!;
    const m = this.toWork(H);
    const data = half.data;
    const w = half.cols;
    const h = half.rows;
    const n = CELL_SAMPLES * CELL_SAMPLES;
    const seen: number[] = [];
    const good: number[] = [];
    for (const cell of cells) {
      let sum = 0;
      let sq = 0;
      let dot = 0;
      let out = false;
      for (let i = 0; i < n; i++) {
        const x = cell.xy[i * 2]!;
        const y = cell.xy[i * 2 + 1]!;
        const q = m[6]! * x + m[7]! * y + m[8]!;
        const u = (m[0]! * x + m[1]! * y + m[2]!) / q;
        const v = (m[3]! * x + m[4]! * y + m[5]!) / q;
        if (!(q > 0) || !(u >= 0) || !(v >= 0) || u >= w - 1 || v >= h - 1) {
          out = true;
          break;
        }
        const g = bilinear(data, w, u, v);
        sum += g;
        sq += g * g;
        dot += g * cell.ref[i]!;
      }
      if (out) continue;
      const mid = n >> 1;
      seen.push(cell.xy[mid * 2]!, cell.xy[mid * 2 + 1]!);
      const variance = sq - (sum * sum) / n;
      // cell.ref est centré et normé : le produit scalaire donne directement la corrélation.
      if (variance > 1e-3 && dot / Math.sqrt(variance) > CELL_MATCH) {
        good.push(cell.xy[mid * 2]!, cell.xy[mid * 2 + 1]!);
      }
    }
    if (seen.length / 2 < Math.max(6, cells.length * 0.18)) return NO_MATCH;
    return { ratio: good.length / seen.length, good: good.length / 2, spread: narrowWidth(good) / Math.max(1e-6, narrowWidth(seen)) };
  }

  /** Recherche du plat sans a priori : ORB + RANSAC, puis recalage fin. */
  private relocalize(half: Mat, source: Mat, w: number, h: number): Estimate | null {
    const { cv, ref } = this;
    if (ref!.descriptors.rows < 12) return null;
    const found = scoped((keep) => {
      const kps = keep(new cv.KeyPointVector());
      const desc = keep(new cv.Mat());
      this.orbLive.detectAndCompute(source, this.none, kps, desc);
      if (desc.rows < 12) return null;
      const live = keypointArray(kps, w / source.cols);
      const pairs = keep(new cv.DMatchVectorVector());
      this.matcher.knnMatch(desc, ref!.descriptors, pairs, 2);
      // Un même point de référence ne peut servir qu'une fois : on garde le plus proche.
      const byRef = new Map<number, { q: number; d: number }>();
      for (let i = 0; i < pairs.size(); i++) {
        const pair = pairs.get(i);
        if (pair.size() === 2) {
          const a = pair.get(0);
          if (a.distance < 0.8 * pair.get(1).distance && a.distance < 72) {
            const known = byRef.get(a.trainIdx);
            if (!known || a.distance < known.d) byRef.set(a.trainIdx, { q: a.queryIdx, d: a.distance });
          }
        }
        pair.delete();
      }
      const from: number[] = [];
      const to: number[] = [];
      for (const [t, { q }] of byRef) {
        from.push(ref!.keypoints[t * 2]!, ref!.keypoints[t * 2 + 1]!);
        to.push(live[q * 2]!, live[q * 2 + 1]!);
      }
      return this.ransac(from, to, 5);
    });
    if (!found || !this.plausible(found.H, w, h, null)) return null;
    const fine = this.align(half, found.H, w, h);
    return fine && this.plausible(fine.H, w, h, null) ? fine : null;
  }

  /** Refuse les homographies impossibles (retournement, aire, saut brutal). */
  private plausible(H: Mat3, w: number, h: number, before: Mat3 | null): boolean {
    const { polygon, area, center, w: rw, h: rh } = this.ref!;
    if (polygon.some((p) => projectiveW(H, p) <= 1e-6)) return false;
    const poly = polygon.map((p) => apply(H, p));
    if (!isConvex(poly)) return false;
    const a = signedArea(poly);
    if (Math.sign(a) !== Math.sign(signedArea(polygon))) return false;
    const scale = Math.min(w, h) / Math.min(rw, rh);
    const ratio = Math.abs(a) / (area * scale * scale);
    if (ratio < 0.05 || ratio > 20) return false;
    // Un plat vu à plus de ~65° n'est pas exploitable.
    const c = apply(H, center);
    const e = 1;
    const dx = apply(H, { x: center.x + e, y: center.y });
    const dy = apply(H, { x: center.x, y: center.y + e });
    const j = [dx.x - c.x, dy.x - c.x, dx.y - c.y, dy.y - c.y] as const;
    const s = (j[0] ** 2 + j[1] ** 2 + j[2] ** 2 + j[3] ** 2) / 2;
    const d = Math.abs(j[0] * j[3] - j[1] * j[2]);
    const r = Math.sqrt(Math.max(0, s * s - d * d));
    if (Math.sqrt((s + r) / Math.max(1e-12, s - r)) > 2.6) return false;
    if (before) {
      const old = apply(before, center);
      if (Math.hypot(c.x - old.x, c.y - old.y) > 0.3 * Math.max(w, h)) return false;
      const change = Math.abs(a / signedArea(polygon.map((p) => apply(before, p))));
      if (change < 0.55 || change > 1.8) return false;
    }
    return true;
  }

  /**
   * Lissage adaptatif : amortit le tremblement (moins d'un pixel) quand le téléphone est
   * presque immobile, et suit sans retard dès qu'il bouge.
   */
  private filter(H: Mat3): Mat3 {
    const before = this.smooth;
    if (!before) return H;
    const { polygon } = this.ref!;
    const xs = polygon.map((p) => p.x);
    const ys = polygon.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const src = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    const now = src.map((p) => apply(H, p));
    const old = src.map((p) => apply(before, p));
    const move = Math.max(...now.map((p, i) => Math.hypot(p.x - old[i]!.x, p.y - old[i]!.y)));
    const alpha = Math.min(1, 0.35 + move / 3);
    if (alpha >= 1) return H;
    return homographyFrom4(
      src,
      now.map((p, i) => ({
        x: old[i]!.x + (p.x - old[i]!.x) * alpha,
        y: old[i]!.y + (p.y - old[i]!.y) * alpha,
      })),
    );
  }

  /** Rectangle entourant les points, avec une marge, limité à l'image. */
  private region(xy: Float32Array, w: number, h: number, margin: number) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < xy.length; i += 2) {
      x0 = Math.min(x0, xy[i]!);
      x1 = Math.max(x1, xy[i]!);
      y0 = Math.min(y0, xy[i + 1]!);
      y1 = Math.max(y1, xy[i + 1]!);
    }
    const x = Math.max(0, Math.floor(x0 - margin));
    const y = Math.max(0, Math.floor(y0 - margin));
    return new this.cv.Rect(
      x, y, Math.min(w, Math.ceil(x1 + margin)) - x, Math.min(h, Math.ceil(y1 + margin)) - y,
    );
  }
}

/** Écart-type d'un nuage de points (x, y, x, y…) dans sa direction la plus étroite. */
function narrowWidth(points: ArrayLike<number>): number {
  const n = points.length / 2;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += points[i * 2]! / n;
    my += points[i * 2 + 1]! / n;
  }
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (let i = 0; i < n; i++) {
    const dx = points[i * 2]! - mx;
    const dy = points[i * 2 + 1]! - my;
    xx += (dx * dx) / n;
    xy += (dx * dy) / n;
    yy += (dy * dy) / n;
  }
  const small = (xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
  return Math.sqrt(Math.max(0, small));
}

function bilinear(d: Uint8Array, w: number, x: number, y: number): number {
  const xi = x | 0;
  const yi = y | 0;
  const fx = x - xi;
  const fy = y - yi;
  const i = yi * w + xi;
  return (d[i]! * (1 - fx) + d[i + 1]! * fx) * (1 - fy) + (d[i + w]! * (1 - fx) + d[i + w + 1]! * fx) * fy;
}

/** Racine de la plus petite valeur propre du tenseur de structure (fenêtre 11×11). */
function gradientStrength(gray: Mat, cx: number, cy: number): number {
  const d = gray.data;
  const w = gray.cols;
  const h = gray.rows;
  const x0 = Math.max(1, Math.round(cx) - 5);
  const x1 = Math.min(w - 2, Math.round(cx) + 5);
  const y0 = Math.max(1, Math.round(cy) - 5);
  const y1 = Math.min(h - 2, Math.round(cy) + 5);
  let xx = 0;
  let xy = 0;
  let yy = 0;
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      // Gradient de Sobel ramené en niveaux par pixel : peu sensible au bruit du capteur.
      const gx = (d[i + 1 - w]! + 2 * d[i + 1]! + d[i + 1 + w]! - d[i - 1 - w]! - 2 * d[i - 1]! - d[i - 1 + w]!) / 8;
      const gy = (d[i + w - 1]! + 2 * d[i + w]! + d[i + w + 1]! - d[i - w - 1]! - 2 * d[i - w]! - d[i - w + 1]!) / 8;
      xx += gx * gx;
      xy += gx * gy;
      yy += gy * gy;
      n++;
    }
  }
  if (n === 0) return 0;
  const low = (xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
  return Math.sqrt(Math.max(0, low) / n);
}

function keypointArray(kps: KeyPointVector, scale: number): Float32Array {
  const n = kps.size();
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const { pt } = kps.get(i);
    out[i * 2] = pt.x * scale;
    out[i * 2 + 1] = pt.y * scale;
  }
  return out;
}

/** Nombre de secteurs (sur 8) contenant au moins 2 points. */
function spreadSectors(points: Float32Array, c: Vec2): number {
  const count = new Array<number>(8).fill(0);
  for (let i = 0; i < points.length; i += 2) {
    const t = Math.atan2(points[i + 1]! - c.y, points[i]! - c.x) / (2 * Math.PI) + 0.5;
    count[Math.min(7, Math.floor(t * 8))]!++;
  }
  return count.filter((n) => n >= 2).length;
}

/** Quadrillage du plat : cases texturées servant à vérifier chaque pose. */
function buildCells(half: Mat, polygon: readonly Vec2[]): Cell[] {
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const bw = Math.max(...xs) - x0;
  const bh = Math.max(...ys) - y0;
  const w = half.cols;
  const h = half.rows;
  const inside = new Uint8Array(w * h);
  fillConvex(inside, w, h, polygon);
  const size = Math.max(9, Math.sqrt((bw * bh) / 110));
  const cells: Cell[] = [];
  const n = CELL_SAMPLES;
  for (let cy = y0; cy + size <= y0 + bh + 1; cy += size) {
    for (let cx = x0; cx + size <= x0 + bw + 1; cx += size) {
      const xy = new Float32Array(n * n * 2);
      const values = new Float32Array(n * n);
      let ok = true;
      let sum = 0;
      for (let j = 0, k = 0; j < n && ok; j++) {
        for (let i = 0; i < n; i++, k++) {
          const x = cx + ((i + 0.5) / n) * size;
          const y = cy + ((j + 0.5) / n) * size;
          if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1 || !inside[Math.round(y) * w + Math.round(x)]) {
            ok = false;
            break;
          }
          xy[k * 2] = x;
          xy[k * 2 + 1] = y;
          values[k] = bilinear(half.data, w, x, y);
          sum += values[k]!;
        }
      }
      if (!ok) continue;
      const mean = sum / values.length;
      let norm = 0;
      for (let k = 0; k < values.length; k++) {
        values[k]! -= mean;
        norm += values[k]! ** 2;
      }
      // Case trop unie : elle ne prouverait rien.
      if (Math.sqrt(norm / values.length) < 5) continue;
      const inv = 1 / Math.sqrt(norm);
      for (let k = 0; k < values.length; k++) values[k]! *= inv;
      cells.push({ xy, ref: values });
    }
  }
  return cells;
}
