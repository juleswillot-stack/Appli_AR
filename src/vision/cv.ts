/**
 * Sous-ensemble typé d'OpenCV.js (4.13.0) réellement utilisé, et son chargement.
 * La liste REQUIRED est vérifiée au démarrage : OpenCV.js 5.0 n'expose plus
 * `goodFeaturesToTrack`, une mise à jour irréfléchie serait détectée tout de suite.
 */
export interface Mat {
  readonly rows: number;
  readonly cols: number;
  readonly data: Uint8Array;
  readonly data32F: Float32Array;
  readonly data32S: Int32Array;
  readonly data64F: Float64Array;
  empty(): boolean;
  roi(r: CvRect): Mat;
  copyTo(m: Mat): void;
  setTo(s: number[]): void;
  delete(): void;
  isDeleted(): boolean;
}
export interface CvSize {
  width: number;
  height: number;
}
export interface CvRect extends CvSize {
  x: number;
  y: number;
}
export interface RotatedRect {
  center: { x: number; y: number };
  size: CvSize;
  angle: number;
}
interface Deletable {
  delete(): void;
}
export interface MatVector extends Deletable {
  size(): number;
  get(i: number): Mat;
}
export interface KeyPointVector extends Deletable {
  size(): number;
  get(i: number): { pt: { x: number; y: number } };
}
export interface DMatch {
  queryIdx: number;
  trainIdx: number;
  distance: number;
}
export interface DMatchVectorVector extends Deletable {
  size(): number;
  get(i: number): Deletable & { size(): number; get(i: number): DMatch };
}
export interface Orb extends Deletable {
  detectAndCompute(img: Mat, mask: Mat, kps: KeyPointVector, desc: Mat): void;
}
export interface Matcher extends Deletable {
  knnMatch(a: Mat, b: Mat, out: DMatchVectorVector, k: number): void;
}

export interface CV {
  Mat: { new (): Mat; new (rows: number, cols: number, type: number): Mat };
  MatVector: new () => MatVector;
  KeyPointVector: new () => KeyPointVector;
  DMatchVectorVector: new () => DMatchVectorVector;
  Size: new (w: number, h: number) => CvSize;
  Rect: new (x: number, y: number, w: number, h: number) => CvRect;
  TermCriteria: new (type: number, count: number, eps: number) => unknown;
  ORB: new (
    n?: number, scale?: number, levels?: number, edge?: number, first?: number,
    wta?: number, score?: number, patch?: number, fast?: number,
  ) => Orb;
  BFMatcher: new (norm: number, cross: boolean) => Matcher;
  cvtColor(src: Mat, dst: Mat, code: number): void;
  GaussianBlur(src: Mat, dst: Mat, k: CvSize, sigma: number): void;
  resize(src: Mat, dst: Mat, size: CvSize, fx: number, fy: number, interp: number): void;
  morphologyEx(src: Mat, dst: Mat, op: number, kernel: Mat): void;
  erode(src: Mat, dst: Mat, kernel: Mat): void;
  getStructuringElement(shape: number, size: CvSize): Mat;
  findContours(img: Mat, out: MatVector, hierarchy: Mat, mode: number, method: number): void;
  contourArea(c: Mat): number;
  pointPolygonTest(c: Mat, p: { x: number; y: number }, dist: boolean): number;
  convexHull(src: Mat, dst: Mat): void;
  fitEllipse(points: Mat): RotatedRect;
  minAreaRect(points: Mat): RotatedRect;
  goodFeaturesToTrack(
    img: Mat, out: Mat, max: number, quality: number, minDist: number, mask: Mat, block: number,
  ): void;
  calcOpticalFlowPyrLK(
    prev: Mat, next: Mat, prevPts: Mat, nextPts: Mat, status: Mat, err: Mat,
    win: CvSize, maxLevel: number, criteria: unknown, flags?: number, minEig?: number,
  ): void;
  findHomography(
    src: Mat, dst: Mat, method: number, threshold: number, mask: Mat, maxIters: number, confidence: number,
  ): Mat;
  warpPerspective(
    src: Mat, dst: Mat, m: Mat, size: CvSize, flags: number, border: number,
  ): void;
  getBuildInformation(): string;
  readonly CV_8UC1: number;
  readonly CV_8UC4: number;
  readonly CV_32FC2: number;
  readonly CV_64FC1: number;
  readonly COLOR_RGBA2GRAY: number;
  readonly INTER_AREA: number;
  readonly INTER_LINEAR: number;
  readonly BORDER_CONSTANT: number;
  readonly BORDER_REPLICATE: number;
  readonly MORPH_OPEN: number;
  readonly MORPH_CLOSE: number;
  readonly MORPH_ELLIPSE: number;
  readonly RETR_EXTERNAL: number;
  readonly CHAIN_APPROX_NONE: number;
  readonly RANSAC: number;
  readonly NORM_HAMMING: number;
  readonly OPTFLOW_USE_INITIAL_FLOW: number;
}

export const REQUIRED = [
  'goodFeaturesToTrack',
  'calcOpticalFlowPyrLK',
  'findHomography',
  'fitEllipse',
  'ORB',
  'BFMatcher',
  'warpPerspective',
  'convexHull',
  'morphologyEx',
  'minAreaRect',
  'pointPolygonTest',
] as const;

export type OpenCvFactory = (options: { wasmBinary: ArrayBuffer }) => Promise<unknown>;

export async function initOpenCv(factory: OpenCvFactory, wasmBinary: ArrayBuffer): Promise<CV> {
  const cv = (await factory({ wasmBinary })) as CV & Record<string, unknown>;
  const missing = REQUIRED.filter((name) => cv[name] === undefined);
  if (missing.length > 0) throw new Error(`OpenCV.js incomplet : ${missing.join(', ')}`);
  return cv;
}

/** Libère automatiquement toutes les matrices créées pendant `fn`. */
export function scoped<T>(fn: (keep: <M extends Deletable>(m: M) => M) => T): T {
  const all: Deletable[] = [];
  try {
    return fn((m) => {
      all.push(m);
      return m;
    });
  } finally {
    for (const m of all) m.delete();
  }
}

/** Les exceptions C++ d'OpenCV.js arrivent sous forme de nombre : on les rend lisibles. */
export function describeError(e: unknown): string {
  if (e instanceof Error) return e.stack ? `${e.message}\n${e.stack}` : e.message;
  if (typeof e === 'number') return `Exception OpenCV (pointeur ${e})`;
  return String(e);
}
