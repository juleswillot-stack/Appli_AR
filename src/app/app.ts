/** Enchaînement des écrans : accueil → visée → contour → découpe (en direct ou figée). */
import {
  analysisToScreen, analysisToVideo, screenToAnalysis, toNormalized, videoToScreen, type Size,
} from '../coords';
import {
  DEFAULT_FOV_DEG, intrinsics, MAX_LOCK_TILT_DEG, rectification, tiltDeg,
} from '../geometry/camera';
import { clampParts, gridAvailable, MAX_PARTS, MIN_PARTS, planCuts, type CutPlan } from '../geometry/cuts';
import { apply, IDENTITY, invert, multiply, pointInPolygon, type Mat3, type Vec2, type Vec3 } from '../geometry/mat3';
import {
  defaultShape, moveHandle, scaleShape, shapeCenter, shapeHandles, translateShape, unitOutline, unitToImage,
  type HandleId, type PlateKind, type PlateShape,
} from '../geometry/plate';
import { Segmenter } from '../vision/segmenter';
import type { TrackResult } from '../vision/tracker';
import { VisionClient } from '../vision/visionClient';
import { AdaptiveResolution } from './adaptive';
import { ASSETS, loadEngineFiles } from './assets';
import { cameraErrorMessage, closeStream, openCamera } from './camera';
import { debugEnabled, installDebugPanel, toggleDebug, type DebugPanel } from './debug';
import { $, ask, drawHero, setChecked, setHint, toast } from './dom';
import { reportError } from './errors';
import { FrameGrabber, releaseCanvas, videoClock } from './frames';
import { drawCuts, drawDebug, drawEditor, type HandleMark } from './overlay';
import { composePhoto, downloadPhoto, sharePhoto } from './photo';
import { GravitySensor } from './sensors';

type Phase = 'home' | 'aim' | 'detect' | 'adjust' | 'live' | 'frozen';

/** Zone verte du niveau : même mal calibré, l'écart entre parts reste sous 3 %. */
const GOOD_TILT_DEG = 10;
/** Côté de l'image de référence : toujours la meilleure résolution. */
const REFERENCE_SIDE = 480;

/** Le plat repéré : image de référence, redressement et forme. */
interface Plate {
  frame: HTMLCanvasElement;
  video: Size;
  size: Size;
  rgba: ArrayBuffer;
  rectify: Mat3;
  tilt: number | null;
  shapes: Record<PlateKind, PlateShape>;
  kind: PlateKind;
  detected: boolean;
  /** Faux si le dessus est trop uni pour être suivi (connu après « Valider »). */
  textured: boolean;
  hull: Vec2[] | null;
}

/** Image affichée et position du plat dedans (repère unité → pixels vidéo). */
interface Shown {
  frame: HTMLCanvasElement;
  video: Size;
  unitToVideo: Mat3 | null;
}

type Drag =
  | { mode: 'handle'; id: HandleId; offset: Vec2 }
  | { mode: 'move'; last: Vec2 }
  | { mode: 'scale'; start: number; shape: PlateShape };

export class App {
  private phase: Phase = 'home';
  private readonly video = $<HTMLVideoElement>('video');
  private readonly view = $<HTMLCanvasElement>('view');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly grabber = new FrameGrabber();
  private readonly sensor = new GravitySensor();
  private readonly resolution = new AdaptiveResolution();
  private readonly debug: DebugPanel | null;
  private readonly client: VisionClient;
  private engine: Promise<Segmenter>;
  private engineProgress = 0;
  private opencvVersion = '…';

  private stream: MediaStream | null = null;
  private cameraLabel = '';
  private openingCamera = false;
  private lastFrameAt = 0;
  private stopClock: (() => void) | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  private plate: Plate | null = null;
  private frozen: Shown | null = null;
  private track: TrackResult | null = null;
  private trackSize: Size = { w: 1, h: 1 };
  private lostSince = 0;
  private busy = false;
  private waiting = false;
  /** Change à chaque nouveau plat : ignore les réponses en retard du worker. */
  private session = 0;

  private parts = 8;
  private turn = 0;
  private layout: 'grid' | 'strips' = 'grid';
  private quarterTurn = false;
  private fov = DEFAULT_FOV_DEG;

  private readonly pointers = new Map<number, Vec2>();
  private drag: Drag | null = null;
  private pinch: { distance: number; shape: PlateShape; mid: Vec2 } | null = null;

  private readonly frameTimes: number[] = [];
  private timings = { capture: 0, vision: 0, draw: 0 };

  constructor() {
    const ctx = this.view.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D indisponible');
    this.ctx = ctx;
    this.debug = debugEnabled()
      ? installDebugPanel({ get: () => this.fov, set: (v) => (this.fov = v) })
      : null;
    this.client = new VisionClient((e) => reportError('vision', e));
    drawHero();
    this.bind();
    this.resize();
    this.syncControls();
    this.engine = this.loadEngine();
    // L'échec est affiché sur l'accueil et réessayé au démarrage.
    this.engine.catch(() => undefined);
    if (this.debug) {
      setInterval(() => this.updateDebug(), 400);
      Object.assign(window, { __app: this.testHooks() });
    }
  }

  // ------------------------------------------------------------------ Moteur

  private async loadEngine(): Promise<Segmenter> {
    const box = $('engine');
    const label = $('engine-text');
    box.classList.remove('error', 'ready');
    try {
      const { files, offline } = await loadEngineFiles((ratio) => {
        this.engineProgress = ratio;
        label.textContent = ratio < 1 ? `Préparation… ${Math.round(ratio * 100)} %` : 'Démarrage du moteur…';
        $('engine-bar').style.transform = `scaleX(${ratio})`;
      });
      const [{ version }, segmenter] = await Promise.all([
        this.client.init(ASSETS.opencvLoader, files.opencvWasm),
        Segmenter.create(ASSETS.mediapipeLoader, files.mediapipeWasm, files.model),
      ]);
      this.opencvVersion = version;
      box.classList.add('ready');
      label.textContent = offline ? 'Prête, même sans connexion.' : 'Prête.';
      return segmenter;
    } catch (e) {
      reportError('moteur', e);
      box.classList.add('error');
      label.textContent = navigator.onLine
        ? 'Le chargement a échoué. Touche « Démarrer » pour réessayer.'
        : 'Connecte-toi à Internet pour la première ouverture.';
      throw e;
    }
  }

  // ------------------------------------------------------------------ Démarrage

  /** Appelée directement par le clic : les capteurs doivent être demandés en tout premier. */
  private start(): void {
    const sensors = this.sensor.request();
    if ($('engine').classList.contains('error')) {
      this.engine = this.loadEngine();
      this.engine.catch(() => undefined);
    }
    const button = $<HTMLButtonElement>('start');
    button.disabled = true;
    void sensors
      .catch(() => 'absents' as const)
      .then(() => this.startCamera())
      .then((ok) => {
        if (ok) this.setPhase('aim');
      })
      .finally(() => (button.disabled = false));
  }

  private async startCamera(): Promise<boolean> {
    if (this.openingCamera) return false;
    this.openingCamera = true;
    try {
      closeStream(this.stream);
      const { stream, label } = await openCamera();
      this.stream = stream;
      this.cameraLabel = label;
      this.video.srcObject = stream;
      await this.play();
      this.lastFrameAt = performance.now();
      this.stopClock ??= videoClock(this.video, () => this.onVideoFrame());
      return true;
    } catch (e) {
      reportError('caméra', e);
      const { title, text } = cameraErrorMessage(e);
      this.openingCamera = false;
      const choice = await ask({ title, text, main: 'Réessayer', other: 'Fermer' });
      if (choice === 'main') return await this.startCamera();
      this.goHome();
      return false;
    } finally {
      this.openingCamera = false;
    }
  }

  private async play(): Promise<void> {
    try {
      await this.video.play();
    } catch (e) {
      const { name } = e as Error;
      // Interrompu par un nouveau flux : la lecture reprendra d'elle-même (autoplay).
      if (name === 'AbortError') return;
      if (name !== 'NotAllowedError') throw e;
      // Lecture automatique bloquée (économie d'énergie) : un geste suffit à la débloquer.
      let playing: Promise<void> = Promise.resolve();
      await ask({
        title: 'Image en pause',
        text: 'Ton téléphone attend un geste pour afficher la caméra.',
        main: 'Afficher la caméra',
        onMain: () => (playing = this.video.play()),
      });
      await playing;
    }
  }

  private goHome(): void {
    this.dropPlate();
    closeStream(this.stream);
    this.stream = null;
    this.video.srcObject = null;
    this.setPhase('home');
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.pointers.clear();
    this.drag = null;
    this.pinch = null;
    document.body.dataset.phase = phase;
    $('level').hidden = true;
    $('spinner').hidden = phase !== 'detect';
    setHint(null);
    if (phase === 'adjust') {
      setHint(
        this.plate?.detected
          ? 'Vérifie le contour. Tire les poignées si besoin.'
          : 'Contour non trouvé : pose la forme sur le plat avec les poignées.',
      );
    }
    $('freeze').textContent = phase === 'frozen' ? 'Reprendre' : 'Figer l’image';
    this.lostSince = 0;
    void this.updateWakeLock();
    this.syncControls();
    this.paint();
  }

  private async updateWakeLock(): Promise<void> {
    const wanted = this.phase !== 'home' && !document.hidden;
    try {
      if (wanted && !this.wakeLock) {
        this.wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
        this.wakeLock?.addEventListener('release', () => (this.wakeLock = null));
      } else if (!wanted) await this.wakeLock?.release();
    } catch {
      // Refusé en mode économie d'énergie : sans gravité.
    }
  }

  // ------------------------------------------------------------------ Images de la vidéo

  private onVideoFrame(): void {
    this.lastFrameAt = performance.now();
    if (document.hidden) return;
    if (this.busy) {
      // Calcul en cours : on enchaînera dès qu'il finit, sans attendre l'image d'après.
      this.waiting = true;
      return;
    }
    if (this.phase === 'aim') {
      if (!this.grabber.capture(this.video)) return;
      this.grabber.commit();
      this.updateLevel();
      this.countFrame();
      this.paint();
    } else if (this.phase === 'live') void this.analyse();
  }

  private async analyse(): Promise<void> {
    this.busy = true;
    const session = this.session;
    const t0 = performance.now();
    try {
      if (!this.grabber.capture(this.video)) return;
      const { size, rgba } = this.grabber.shrinkNext(this.resolution.shortSide);
      const t1 = performance.now();
      const image = this.debug ? rgba.slice(0) : null;
      const track = await this.client.track({ rgba, w: size.w, h: size.h });
      const t2 = performance.now();
      // Image figée ou nouveau plat pendant le calcul.
      if (session !== this.session || this.phase !== 'live') return;
      this.grabber.commit();
      this.track = track;
      this.trackSize = size;
      if (image) this.lastAnalysis = { rgba: image, size };
      this.updateTrackingHint();
      this.countFrame();
      this.paint();
      const t3 = performance.now();
      this.timings = { capture: t1 - t0, vision: t2 - t1, draw: t3 - t2 };
      this.resolution.add(t3 - t0);
    } catch (e) {
      reportError('suivi', e);
      this.track = null;
      this.updateTrackingHint();
      this.paint();
    } finally {
      this.busy = false;
      if (this.waiting) {
        this.waiting = false;
        this.onVideoFrame();
      }
    }
  }

  private countFrame(): void {
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes.length > 0 && now - this.frameTimes[0]! > 1500) this.frameTimes.shift();
  }

  private get fps(): number {
    const n = this.frameTimes.length;
    return n < 2 ? 0 : ((n - 1) * 1000) / (this.frameTimes[n - 1]! - this.frameTimes[0]!);
  }

  private updateTrackingHint(): void {
    if (this.track?.tracking) {
      this.lostSince = 0;
      setHint(null);
      return;
    }
    const now = performance.now();
    this.lostSince ||= now;
    // Les lignes disparaissent tout de suite ; le message attend un peu pour ne pas clignoter.
    if (now - this.lostSince > 250) {
      setHint(this.plate?.textured === false ? 'Plat trop uni pour être suivi : fige l’image' : 'Reviens au-dessus du plat', true);
    }
  }

  private updateLevel(): void {
    const normal = this.sensor.normal();
    const level = $('level');
    level.hidden = normal === null;
    if (!normal) {
      setHint('Place-toi bien au-dessus du plat, téléphone à plat, et touche-le');
      return;
    }
    const tilt = tiltDeg(normal);
    const zone = tilt <= GOOD_TILT_DEG ? 'good' : tilt <= MAX_LOCK_TILT_DEG ? 'fair' : 'bad';
    level.dataset.zone = zone;
    // La bulle monte vers le côté le plus haut, comme un vrai niveau.
    const k = Math.min(1, tilt / 35) * 34;
    const n = Math.hypot(normal.x, normal.y) || 1;
    (level.firstElementChild as HTMLElement).style.transform =
      `translate(${(-normal.x / n) * k}px, ${(-normal.y / n) * k}px)`;
    setHint(
      zone === 'bad'
        ? 'Trop incliné : place-toi davantage au-dessus du plat'
        : 'Place-toi au-dessus du plat et touche-le',
    );
  }

  // ------------------------------------------------------------------ Détection

  private async detect(touchScreen: Vec2): Promise<void> {
    const video = this.grabber.video;
    if (video.w === 0) return;
    const normal: Vec3 | null = this.sensor.normal();
    const tilt = normal ? tiltDeg(normal) : null;
    this.setPhase('detect');
    const session = ++this.session;

    if (tilt !== null && tilt > MAX_LOCK_TILT_DEG) {
      $('spinner').hidden = true;
      const choice = await ask({
        title: 'Place-toi davantage au‑dessus',
        text: `Le téléphone est incliné de ${Math.round(tilt)}°. Au-delà de ${MAX_LOCK_TILT_DEG}°, le côté du gâteau fausse le contour.`,
        main: 'Reprendre la visée',
        other: 'Continuer quand même',
      });
      if (session !== this.session) return;
      if (choice !== 'other') {
        this.setPhase('aim');
        return;
      }
      $('spinner').hidden = false;
    }

    const { size, rgba } = this.grabber.shrink(REFERENCE_SIDE);
    const frame = this.grabber.snapshot();
    const touch = apply(screenToAnalysis(size, video, this.screen), touchScreen);
    const rectify = normal ? rectification(intrinsics(size.w, size.h, this.fov), normal) : IDENTITY;
    const flat = apply(rectify, touch);
    const radius = Math.min(size.w, size.h) * 0.3;
    this.plate = {
      frame, video, size, rgba, rectify, tilt,
      kind: 'round',
      shapes: { round: defaultShape('round', flat, radius), rect: defaultShape('rect', flat, radius) },
      detected: false,
      textured: true,
      hull: null,
    };

    try {
      const label = $('spinner').lastElementChild!;
      if (this.engineProgress < 1) label.textContent = 'Fin du chargement…';
      const segmenter = await this.engine;
      label.textContent = 'Je cherche le contour…';
      // Laisse l'écran d'attente s'afficher : la segmentation occupe le fil principal.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      if (session !== this.session) return;
      const mask = segmenter.segment(this.grabber.small, size, touch);
      if (mask) {
        const { fit, hull } = await this.client.fit(mask.buffer, size.w, size.h, touch, rectify);
        if (session !== this.session) return;
        this.plate.hull = hull;
        if (fit) {
          this.plate.detected = true;
          this.plate.kind = fit.best;
          if (fit.round) this.plate.shapes.round = fit.round;
          if (fit.rect) this.plate.shapes.rect = fit.rect;
        }
      }
    } catch (e) {
      // La détection ne bloque jamais : la forme par défaut est déjà en place.
      reportError('détection', e);
    }
    if (session !== this.session) return;
    this.setPhase('adjust');
  }

  private dropPlate(): void {
    this.session++;
    releaseCanvas(this.plate?.frame ?? null);
    if (this.frozen && this.frozen.frame !== this.plate?.frame) releaseCanvas(this.frozen.frame);
    this.plate = null;
    this.frozen = null;
    this.track = null;
    this.client.unlock().catch((e) => reportError('vision', e));
  }

  private restart(): void {
    this.dropPlate();
    this.turn = 0;
    this.quarterTurn = false;
    this.setPhase('aim');
  }

  /** « Valider » : la référence est confiée au suivi, puis l'image repart en direct. */
  private async validate(): Promise<void> {
    const { plate } = this;
    if (!plate) return;
    const session = this.session;
    const button = $<HTMLButtonElement>('validate');
    button.disabled = true;
    try {
      const m = this.unitToReference();
      const polygon = unitOutline(plate.kind).map((p) => apply(m, p));
      const info = await this.client.lock({ rgba: plate.rgba.slice(0), w: plate.size.w, h: plate.size.h }, polygon);
      if (session !== this.session) return;
      this.track = null;
      plate.textured = info.textured;
      if (!info.textured) {
        const choice = await ask({
          title: 'Plat trop uni pour être suivi',
          text: 'Le dessus n’a pas assez de détails (glaçage lisse, sucre glace…). Fige l’image : les lignes resteront justes, et tu pourras t’en servir comme modèle.',
          main: 'Figer l’image',
          other: 'Essayer quand même',
        });
        if (session !== this.session) return;
        if (choice !== 'other') {
          this.freezeReference();
          return;
        }
      }
      this.setPhase('live');
    } catch (e) {
      reportError('verrouillage', e);
      if (session === this.session && this.plate) this.freezeReference();
    } finally {
      button.disabled = false;
    }
  }

  // ------------------------------------------------------------------ Figer, photo

  private freezeReference(): void {
    const { plate } = this;
    if (!plate) return;
    this.frozen = {
      frame: plate.frame,
      video: plate.video,
      unitToVideo: multiply(analysisToVideo(plate.size, plate.video), this.unitToReference()),
    };
    this.setPhase('frozen');
  }

  private toggleFreeze(): void {
    if (this.phase === 'frozen') {
      if (this.frozen && this.frozen.frame !== this.plate?.frame) releaseCanvas(this.frozen.frame);
      this.frozen = null;
      this.track = null;
      this.setPhase('live');
      return;
    }
    const shown = this.liveView();
    if (shown.unitToVideo) {
      this.frozen = { ...shown, frame: this.grabber.snapshot() };
      this.setPhase('frozen');
    } else {
      // Plat perdu à cet instant : l'image du repérage, elle, a des lignes sûres.
      this.freezeReference();
      toast('Image du repérage affichée');
    }
  }

  private async savePhoto(): Promise<void> {
    const { plate } = this;
    if (!plate) return;
    const shown = this.phase === 'frozen' ? this.frozen : this.liveView();
    if (!shown?.unitToVideo) {
      toast('Reviens au-dessus du plat pour prendre la photo');
      return;
    }
    let url = '';
    try {
      const file = await composePhoto(shown.frame, shown.video, shown.unitToVideo, plate.kind, this.plan());
      let outcome = await sharePhoto(file);
      if (outcome === 'needs-gesture') {
        url = URL.createObjectURL(file);
        const choice = await ask({
          title: 'Photo prête', text: 'Touche « Partager », puis « Enregistrer l’image ».',
          main: 'Partager', other: 'Fermer', imageUrl: url,
        });
        if (choice !== 'main') return;
        outcome = await sharePhoto(file);
      }
      if (outcome === 'unavailable' || outcome === 'needs-gesture') {
        url ||= URL.createObjectURL(file);
        const choice = await ask({
          title: 'Photo prête',
          text: 'Appuie longuement sur l’image pour l’enregistrer, ou télécharge-la.',
          main: 'Télécharger', other: 'Fermer', imageUrl: url,
        });
        if (choice === 'main') downloadPhoto(file);
      }
    } catch (e) {
      reportError('photo', e);
      toast('La photo n’a pas pu être enregistrée');
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  // ------------------------------------------------------------------ Géométrie affichée

  private get screen(): Size {
    return { w: this.view.clientWidth, h: this.view.clientHeight };
  }

  private get shape(): PlateShape {
    return this.plate!.shapes[this.plate!.kind];
  }

  /** Repère unité → image de référence (analyse). */
  private unitToReference(): Mat3 {
    return unitToImage(this.shape, this.plate!.rectify);
  }

  /** Plan redressé → écran, pour l'image de référence. */
  private flatToScreen(): Mat3 {
    const p = this.plate!;
    return multiply(analysisToScreen(p.size, p.video, this.screen), invert(p.rectify));
  }

  private liveView(): Shown {
    const video = this.grabber.video;
    const H = this.track?.H;
    return {
      frame: this.grabber.buffer,
      video,
      unitToVideo:
        H && this.plate
          ? multiply(analysisToVideo(this.trackSize, video), multiply(H, this.unitToReference()))
          : null,
    };
  }

  private plan(): CutPlan {
    const s = this.shape;
    // Rotation nulle : la première ligne part vers le haut, dans le sens horaire.
    let up = 0;
    if (s.kind === 'round') {
      const det = s.u.x * s.v.y - s.u.y * s.v.x;
      up = Math.atan2(-s.u.x / det, s.v.x / det);
    }
    const step = Math.PI / this.parts;
    return planCuts(s, {
      parts: this.parts,
      rotation: up + this.turn * step,
      layout: this.layout,
      quarterTurn: this.quarterTurn,
    });
  }

  // ------------------------------------------------------------------ Dessin

  private resize(): void {
    const ratio = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(this.view.clientWidth * ratio);
    const h = Math.round(this.view.clientHeight * ratio);
    if (this.view.width !== w || this.view.height !== h) {
      this.view.width = w;
      this.view.height = h;
    }
    this.paint();
  }

  private paint(): void {
    const { ctx, view, plate, phase } = this;
    if (phase === 'home') return;
    const shown: Shown | null =
      phase === 'frozen' ? this.frozen
      : phase === 'live' ? this.liveView()
      : phase === 'aim' ? { frame: this.grabber.buffer, video: this.grabber.video, unitToVideo: null }
      : plate ? { frame: plate.frame, video: plate.video, unitToVideo: null }
      : { frame: this.grabber.buffer, video: this.grabber.video, unitToVideo: null };
    if (!shown || shown.video.w === 0) return;

    const screen = this.screen;
    const px = view.width / screen.w;
    const place = videoToScreen(shown.video, screen);
    const scale = place[0]! * px;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(
      shown.frame, place[2]! * px, place[5]! * px, shown.video.w * scale, shown.video.h * scale,
    );
    const toCanvas: Mat3 = [scale, 0, place[2]! * px, 0, scale, place[5]! * px, 0, 0, 1];

    if (phase === 'adjust' && plate) {
      const m = multiply(toCanvas, multiply(analysisToVideo(plate.size, plate.video), this.unitToReference()));
      drawEditor(ctx, m, plate.kind, this.handleMarks(px), px);
      if (this.debug) {
        drawDebug(ctx, multiply(toCanvas, analysisToVideo(plate.size, plate.video)), plate.hull, null, px);
      }
    } else if (shown.unitToVideo && plate) {
      drawCuts(ctx, multiply(toCanvas, shown.unitToVideo), plate.kind, this.plan(), px);
      if (this.debug && phase === 'live' && this.track) {
        drawDebug(ctx, multiply(toCanvas, analysisToVideo(this.trackSize, shown.video)), null, this.track.points, px);
      }
    }
  }

  // ------------------------------------------------------------------ Poignées

  private outlineOnScreen(): Vec2[] {
    const p = this.plate!;
    const m = multiply(analysisToScreen(p.size, p.video, this.screen), this.unitToReference());
    return unitOutline(p.kind).map((q) => apply(m, q));
  }

  /**
   * Poignées du contour, à l'écran. Une pizza remplit souvent toute la largeur : une poignée
   * hors de l'écran est ramenée au bord, où on peut l'attraper.
   */
  private edgeHandles(): { id: HandleId; pos: Vec2 }[] {
    const m = this.flatToScreen();
    const { w, h } = this.screen;
    const bottom = $('adjust').getBoundingClientRect();
    const right = bottom.width < w * 0.9 ? bottom.left : w;
    const low = right === w && bottom.height > 0 ? bottom.top : h;
    const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
    return shapeHandles(this.shape).map(({ id, pos }) => {
      const p = apply(m, pos);
      return { id, pos: { x: clamp(p.x, 22, right - 22), y: clamp(p.y, 22, low - 22) } };
    });
  }

  /** Position à l'écran (pixels CSS) des poignées « déplacer » et « agrandir ». */
  private innerHandles(): { move: Vec2; scale: Vec2 } {
    const m = this.flatToScreen();
    const move = apply(m, shapeCenter(this.shape));
    // Sous le centre, à l'intérieur de la forme : toujours visible et loin des bords.
    const ys = this.outlineOnScreen().map((p) => p.y);
    return { move, scale: { x: move.x, y: move.y + Math.max(44, (Math.max(...ys) - move.y) * 0.5) } };
  }

  private handleMarks(px: number): HandleMark[] {
    const inner = this.innerHandles();
    const at = (p: Vec2): Vec2 => ({ x: p.x * px, y: p.y * px });
    const drag = this.drag;
    return [
      ...this.edgeHandles().map(({ id, pos }) => ({
        pos: at(pos),
        icon: 'edge' as const,
        active: drag?.mode === 'handle' && drag.id === id,
      })),
      { pos: at(inner.scale), icon: 'scale', active: drag?.mode === 'scale' },
      { pos: at(inner.move), icon: 'move', active: drag?.mode === 'move' },
    ];
  }

  private editStart(p: Vec2): void {
    const m = this.flatToScreen();
    const inner = this.innerHandles();
    const reach = 30;
    let best = reach;
    this.drag = null;
    const real = shapeHandles(this.shape);
    for (const { id, pos } of this.edgeHandles()) {
      const d = Math.hypot(pos.x - p.x, pos.y - p.y);
      if (d < best) {
        best = d;
        const q = apply(m, real.find((r) => r.id === id)!.pos);
        this.drag = { mode: 'handle', id, offset: { x: q.x - p.x, y: q.y - p.y } };
      }
    }
    if (this.drag) return;
    if (Math.hypot(inner.scale.x - p.x, inner.scale.y - p.y) < reach) {
      const start = Math.max(20, Math.hypot(p.x - inner.move.x, p.y - inner.move.y));
      this.drag = { mode: 'scale', start, shape: this.shape };
      return;
    }
    if (pointInPolygon(p, this.outlineOnScreen())) this.drag = { mode: 'move', last: p };
  }

  private editMove(p: Vec2): void {
    const { drag, plate } = this;
    if (!drag || !plate) return;
    const back = invert(this.flatToScreen());
    if (drag.mode === 'handle') {
      this.setShape(moveHandle(this.shape, drag.id, apply(back, { x: p.x + drag.offset.x, y: p.y + drag.offset.y })));
    } else if (drag.mode === 'move') {
      const a = apply(back, drag.last);
      const b = apply(back, p);
      this.setShape(translateShape(this.shape, b.x - a.x, b.y - a.y));
      drag.last = p;
    } else {
      const c = apply(this.flatToScreen(), shapeCenter(drag.shape));
      const k = Math.hypot(p.x - c.x, p.y - c.y) / drag.start;
      this.setShape(scaleShape(drag.shape, Math.min(6, Math.max(0.2, k))));
    }
  }

  private setShape(shape: PlateShape): void {
    const { plate } = this;
    if (!plate) return;
    // Le centre reste dans l'image : on ne peut pas perdre la forme hors de l'écran.
    const c = apply(this.flatToScreen(), shapeCenter(shape));
    const { w, h } = this.screen;
    if (c.x < 0 || c.y < 0 || c.x > w || c.y > h) return;
    plate.shapes[plate.kind] = shape;
    this.paint();
  }

  private onPointer(e: PointerEvent): void {
    const p = { x: e.offsetX, y: e.offsetY };
    if (this.phase !== 'adjust') {
      if (e.type === 'pointerup' && this.phase === 'aim' && this.pointers.delete(e.pointerId)) void this.detect(p);
      else if (e.type === 'pointerdown') this.pointers.set(e.pointerId, p);
      else if (e.type === 'pointercancel') this.pointers.delete(e.pointerId);
      return;
    }
    e.preventDefault();
    if (e.type === 'pointerdown') {
      this.view.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 1) this.editStart(p);
      else if (this.pointers.size === 2) {
        // Pincer : déplacer et agrandir à deux doigts.
        const [a, b] = [...this.pointers.values()] as [Vec2, Vec2];
        this.drag = null;
        this.pinch = {
          distance: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)),
          shape: this.shape,
          mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        };
      }
      this.paint();
      return;
    }
    if (!this.pointers.has(e.pointerId)) return;
    if (e.type === 'pointermove') {
      this.pointers.set(e.pointerId, p);
      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()] as [Vec2, Vec2];
        const back = invert(this.flatToScreen());
        const from = apply(back, this.pinch.mid);
        const to = apply(back, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        const k = Math.hypot(a.x - b.x, a.y - b.y) / this.pinch.distance;
        this.setShape(translateShape(scaleShape(this.pinch.shape, Math.min(6, Math.max(0.2, k))), to.x - from.x, to.y - from.y));
      } else this.editMove(p);
      return;
    }
    this.pointers.delete(e.pointerId);
    this.drag = null;
    if (this.pointers.size < 2) this.pinch = null;
    this.paint();
  }

  // ------------------------------------------------------------------ Commandes

  private syncControls(): void {
    const rect = this.plate?.kind === 'rect';
    $('count').innerHTML = `<b>${this.parts}</b> <span>parts</span>`;
    $<HTMLButtonElement>('less').disabled = this.parts <= MIN_PARTS;
    $<HTMLButtonElement>('more').disabled = this.parts >= MAX_PARTS;
    $('turn-row').hidden = rect;
    $('rect-row').hidden = !rect;
    $<HTMLInputElement>('turn').value = String(Math.round(this.turn * 100));
    const grid = gridAvailable(this.parts);
    $<HTMLButtonElement>('layout-grid').disabled = !grid;
    const asGrid = grid && this.layout === 'grid';
    setChecked({
      'layout-grid': asGrid,
      'layout-strips': !asGrid,
      'kind-round': !rect,
      'kind-rect': rect,
    });
  }

  private change(fn: () => void): void {
    fn();
    this.syncControls();
    this.paint();
  }

  private bind(): void {
    const on = (id: string, fn: () => void): void => {
      $(id).onclick = fn;
    };
    on('start', () => this.start());
    on('aim-back', () => this.goHome());
    on('adjust-restart', () => this.restart());
    on('validate', () => void this.validate());
    on('restart', () => this.restart());
    on('freeze', () => this.toggleFreeze());
    on('photo', () => void this.savePhoto());
    on('less', () => this.change(() => (this.parts = clampParts(this.parts - 1))));
    on('more', () => this.change(() => (this.parts = clampParts(this.parts + 1))));
    on('kind-round', () => this.change(() => this.plate && (this.plate.kind = 'round')));
    on('kind-rect', () => this.change(() => this.plate && (this.plate.kind = 'rect')));
    on('layout-grid', () => this.change(() => (this.layout = 'grid')));
    on('layout-strips', () => this.change(() => (this.layout = 'strips')));
    on('quarter', () => this.change(() => (this.quarterTurn = !this.quarterTurn)));
    const slider = $<HTMLInputElement>('turn');
    slider.oninput = () => {
      this.turn = Number(slider.value) / 100;
      this.paint();
    };

    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) {
      this.view.addEventListener(type, (e) => this.onPointer(e));
    }
    // Cinq touches sur le titre : active le mode debug dans l'app installée (pas d'adresse visible).
    let taps = 0;
    on('title', () => {
      if (++taps === 1) setTimeout(() => (taps = 0), 2500);
      if (taps >= 5) toggleDebug();
    });

    // Safari ignore « user-scalable=no » : on bloque le zoom à deux doigts de la page.
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    // Rotation, barre d'adresse qui se replie : on suit la taille réelle du canevas.
    new ResizeObserver(() => this.resize()).observe(this.view);
    document.addEventListener('visibilitychange', () => {
      void this.updateWakeLock();
      if (!document.hidden) this.wakeUp();
    });
    // iOS peut couper le flux sans prévenir (appel, autre application, verrouillage).
    setInterval(() => {
      const needsVideo = this.phase === 'aim' || this.phase === 'live';
      if (!needsVideo || document.hidden || $<HTMLDialogElement>('dialog').open) return;
      const ended = this.stream?.getVideoTracks()[0]?.readyState === 'ended';
      if (ended || performance.now() - this.lastFrameAt > 2500) this.wakeUp(true);
    }, 1000);
  }

  /** Retour au premier plan : relance la lecture, et rouvre la caméra si elle a été coupée. */
  private wakeUp(reopen = false): void {
    if (this.phase === 'home' || this.openingCamera) return;
    const track = this.stream?.getVideoTracks()[0];
    if (!track || track.readyState === 'ended' || reopen) {
      this.lastFrameAt = performance.now();
      void this.startCamera();
    } else void this.video.play().catch((e) => reportError('vidéo', e));
  }

  // ------------------------------------------------------------------ Debug

  private lastAnalysis: { rgba: ArrayBuffer; size: Size } | null = null;

  private updateDebug(): void {
    const n = this.sensor.normal();
    const t = this.track;
    const ms = (v: number): string => v.toFixed(1);
    this.debug!.update({
      'Images/s': this.fps.toFixed(1),
      'Temps (ms)': `capture ${ms(this.timings.capture)} | vision ${ms(this.timings.vision)} (calcul ${ms(t?.ms ?? 0)}) | dessin ${ms(this.timings.draw)}`,
      Vidéo: `${this.grabber.video.w}×${this.grabber.video.h} | analyse ${this.trackSize.w}×${this.trackSize.h}`,
      Points: t ? `${t.visible} visibles, ${t.tracked} suivis, ${t.inliers} retenus` : '–',
      Inliers: t && t.tracked > 0 ? `${Math.round((t.inliers / t.tracked) * 100)} %` : '–',
      Concordance: t ? `${Math.round(t.confidence * 100)} %` : '–',
      Inclinaison: n ? `${tiltDeg(n).toFixed(1)}° (${this.sensor.source})` : `capteurs ${this.sensor.status}`,
      'Au repérage': this.plate ? `${this.plate.tilt?.toFixed(1) ?? '?'}°, contour ${this.plate.detected ? 'détecté' : 'par défaut'}` : '–',
      Caméra: this.cameraLabel || '–',
      Moteur: `OpenCV ${this.opencvVersion}, écran ${this.phase}`,
    });
  }

  /** Accès pour les tests de bout en bout, seulement avec ?debug=1. */
  private testHooks() {
    return {
      state: () => ({
        phase: this.phase,
        fps: this.fps,
        timings: this.timings,
        track: this.track && { ...this.track, points: this.track.points.length / 2 },
        trackSize: this.trackSize,
        shortSide: this.resolution.shortSide,
        parts: this.parts,
        plan: this.plate ? this.plan() : null,
        plate: this.plate && {
          kind: this.plate.kind, size: this.plate.size, tilt: this.plate.tilt, detected: this.plate.detected,
          unitToReference: this.unitToReference(), touchable: toNormalized(shapeCenter(this.shape), this.plate.size),
        },
        unitToVideo: this.phase === 'live' ? this.liveView().unitToVideo : (this.frozen?.unitToVideo ?? null),
        video: this.grabber.video,
      }),
      /** Image qui a produit le résultat affiché (en direct), ou image vidéo en cours. */
      analysis: () =>
        this.phase === 'live' ? this.lastAnalysis : this.grabber.shrink(REFERENCE_SIDE, this.frozen?.frame),
      reference: () => this.plate && { rgba: this.plate.rgba, size: this.plate.size },
    };
  }
}
