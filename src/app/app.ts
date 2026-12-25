/** Enchaînement des écrans : accueil → visée → contour → découpe (en direct ou figée). */
import {
  analysisToScreen, analysisToVideo, screenToAnalysis, toNormalized, videoToScreen, type Size,
} from '../coords';
import {
  DEFAULT_FOV_DEG, intrinsics, MAX_LOCK_TILT_DEG, rectification, tiltDeg,
} from '../geometry/camera';
import { balance, fairest, type Balance, type ToppingPoints } from '../geometry/balance';
import {
  LONG_RATIO, longAxis, openedAt,
  clampParts, describeCuts, deviations, gridAvailable, MAX_PARTS, MIN_PARTS, normalizeWeights, planCuts, shares, splitWeight,
  type CutPlan, type Cuts,
} from '../geometry/cuts';
import { cutHandles, moveCut, type CutHandle } from '../geometry/editCuts';
import { apply, convexHull, IDENTITY, invert, multiply, pointInPolygon, type Mat3, type Vec2, type Vec3 } from '../geometry/mat3';
import {
  defaultShape, freeFromRound, moveHandle, scaleShape, shapeCenter, shapeHandles, shapeOutline, translateShape, unitToImage, unitToRectified,
  type HandleId, type PlateKind, type PlateShape,
} from '../geometry/plate';
import { Segmenter } from '../vision/segmenter';
import type { TrackResult } from '../vision/tracker';
import { VisionClient } from '../vision/visionClient';
import { AdaptiveResolution } from './adaptive';
import { ASSETS, loadEngineFiles } from './assets';
import { cameraErrorMessage, closeStream, openCamera } from './camera';
import { debugEnabled, installDebugPanel, toggleDebug, type DebugPanel } from './debug';
import { $, ask, drawHero, setButton, setChecked, setHint, toast } from './dom';
import { reportError } from './errors';
import { copyCanvas, FrameGrabber, releaseCanvas, videoClock } from './frames';
import { drawCuts, drawDebug, drawEditor, drawHandles, drawToppings, type CutStyle, type HandleMark } from './overlay';
import { composePhoto, downloadPhoto, sharePhoto } from './photo';
import { GravitySensor } from './sensors';

type Phase = 'home' | 'aim' | 'detect' | 'adjust' | 'live' | 'frozen' | 'toppings' | 'check';
/** Panneau ouvert par-dessus la découpe. */
type Tool = 'none' | 'sizes' | 'weight';

/** Zone verte du niveau : même mal calibré, l'écart entre parts reste sous 3 %. */
const GOOD_TILT_DEG = 10;
/** Côté de la photo de contrôle : une coupe ne fait que 1 à 3 mm. */
const CHECK_SIDE = 960;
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

/** Garniture repérée sur l'image de référence. */
interface FoundTopping {
  mask: Uint8Array;
  image: HTMLCanvasElement;
  points: ToppingPoints;
  pieces: number;
}

/** Contrôle après coupe : la photo remplace le plat de référence, gardé de côté. */
interface Check {
  original: Plate;
  /** Le plat était-il encore suivi au moment de la photo ? */
  tracked: boolean;
  cuts: Cuts | null;
  sure: boolean[];
  weights: number[];
}

type Drag =
  | { mode: 'handle'; id: HandleId; offset: Vec2 }
  | { mode: 'cut'; id: CutHandle; offset: Vec2 }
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
  private visionReady = false;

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
  private tool: Tool = 'none';
  /** Taille relative de chaque part (les `parts` premières servent). */
  private sizes: number[] = new Array<number>(MAX_PARTS).fill(1);
  private selected = 0;
  private grams = 0;
  private kcal = 0;
  private toppings: FoundTopping[] = [];
  private toppingsBusy = false;
  private before: Balance | null = null;
  /** Orientation des lignes avant la première garniture touchée. */
  private untouched = { turn: 0, quarterTurn: false };
  private backTo: 'live' | 'frozen' = 'live';
  private check: Check | null = null;
  private turn = 0;
  private layout: 'grid' | 'strips' = 'grid';
  private quarterTurn = false;
  /** Rond ou irrégulier : en étoile ou en tranches. `null` : selon la forme du plat. */
  private slicing: boolean | null = null;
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
    void this.start();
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
      const detection = Segmenter.create(ASSETS.mediapipeLoader, files.mediapipeWasm, files.model);
      detection.catch(() => undefined); // L'erreur est traitée plus bas, une fois OpenCV prêt.
      this.opencvVersion = (await this.client.init(ASSETS.opencvLoader, files.opencvWasm)).version;
      this.visionReady = true;
      const segmenter = await detection;
      box.classList.add('ready');
      label.textContent = offline ? 'Prête, même sans connexion.' : 'Prête.';
      return segmenter;
    } catch (e) {
      reportError('moteur', e);
      box.classList.add('error');
      label.textContent = navigator.onLine
        ? 'Le chargement a échoué. Vérifie ta connexion, puis réessaie.'
        : 'Connecte-toi à Internet pour la première ouverture.';
      throw e;
    }
  }

  // ------------------------------------------------------------------ Démarrage

  /** Dès que tout est chargé, la caméra s'ouvre sans rien demander à toucher. */
  private async start(): Promise<void> {
    const retry = $('retry');
    retry.hidden = true;
    if ($('engine').classList.contains('error')) this.engine = this.loadEngine();
    try {
      await this.engine;
    } catch {
      // Sans détection, l'app reste utilisable : la forme se pose au doigt. Sans OpenCV, non.
      if (!this.visionReady) {
        retry.hidden = false;
        return;
      }
    }
    void this.sensor.request();
    if (await this.startCamera()) this.setPhase('aim');
  }

  /** Première touche sur iPhone : l'accès aux capteurs, puis le plat. */
  private async touchPlate(p: Vec2): Promise<void> {
    if (this.sensor.needsGesture) {
      const t0 = performance.now();
      await this.sensor.askInGesture();
      if (this.phase !== 'aim') return;
      // Une question s'est affichée : le téléphone a bougé, l'endroit touché n'est plus le bon.
      if (performance.now() - t0 > 900) {
        toast('Maintenant, touche ton plat');
        return;
      }
    }
    await this.detect(p);
  }

  private async startCamera(): Promise<boolean> {
    if (this.openingCamera) return false;
    this.openingCamera = true;
    try {
      document.body.dataset.camera = 'ouverture';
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
      delete document.body.dataset.camera;
      const { title, text } = cameraErrorMessage(e);
      this.openingCamera = false;
      const choice = await ask({ title, text, main: 'Réessayer', other: 'Fermer' });
      if (choice === 'main') return await this.startCamera();
      this.goHome();
      return false;
    } finally {
      this.openingCamera = false;
      delete document.body.dataset.camera;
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
    $('retry').hidden = false;
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.pointers.clear();
    this.drag = null;
    this.pinch = null;
    document.body.dataset.phase = phase;
    this.setTool('none');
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
    if (phase === 'frozen') setButton('freeze', 'play', 'Reprendre');
    else setButton('freeze', 'pause', 'Figer', 'Figer l’image');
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
    const n = Math.hypot(normal.x, normal.y) || 1;
    // Le cadre penche comme le téléphone : son côté le plus haut paraît plus loin. Dans la zone verte,
    // il se redresse d'un coup : inutile de chercher le zéro exact, qui tremble avec la main.
    const angle = zone === 'good' ? 0 : Math.min(50, 14 + (tilt - GOOD_TILT_DEG) * 1.1);
    (level.firstElementChild as HTMLElement).style.transform =
      `rotateX(${(normal.y / n) * angle}deg) rotateY(${(-normal.x / n) * angle}deg)`;
    setHint(
      zone === 'bad'
        ? 'Trop incliné : place-toi davantage au-dessus du plat'
        : zone === 'good'
          ? 'C’est bon : touche ton plat'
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
    const { check } = this;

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
        if (check) this.closeCheck();
        else this.setPhase('aim');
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
      shapes: {
        round: defaultShape('round', flat, radius),
        rect: defaultShape('rect', flat, radius),
        free: defaultShape('free', flat, radius),
      },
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
        const { fit, hull } = await this.client.fit({ rgba: rgba.slice(0), w: size.w, h: size.h }, mask.buffer, touch, rectify);
        if (session !== this.session) return;
        this.plate.hull = hull;
        if (fit) {
          this.plate.detected = true;
          this.plate.kind = fit.best;
          if (fit.round) this.plate.shapes.round = fit.round;
          if (fit.rect) this.plate.shapes.rect = fit.rect;
          if (fit.free) this.plate.shapes.free = fit.free;
          else if (fit.round) this.plate.shapes.free = freeFromRound(fit.round);
        }
      }
    } catch (e) {
      // La détection ne bloque jamais : la forme par défaut est déjà en place.
      reportError('détection', e);
    }
    if (session !== this.session) return;
    // Photo de contrôle : même famille de forme que le plat déjà découpé.
    if (check) {
      const rect = check.original.kind === 'rect';
      if (rect !== (this.plate.kind === 'rect')) this.plate.kind = check.original.kind;
    }
    this.setPhase('adjust');
  }

  private dropPlate(): void {
    this.closeCheck(false);
    this.session++;
    releaseCanvas(this.plate?.frame ?? null);
    if (this.frozen && this.frozen.frame !== this.plate?.frame) releaseCanvas(this.frozen.frame);
    this.plate = null;
    this.frozen = null;
    this.track = null;
    this.clearToppings();
    this.sizes.fill(1);
    this.client.unlock().catch((e) => reportError('vision', e));
  }

  private restart(): void {
    // Depuis la photo de contrôle : on revient simplement au plat en direct.
    if (this.check) {
      this.closeCheck();
      return;
    }
    this.dropPlate();
    this.turn = 0;
    this.quarterTurn = false;
    this.slicing = null;
    this.setPhase('aim');
  }

  /** « Valider » : la référence est confiée au suivi, puis l'image repart en direct. */
  private async validate(): Promise<void> {
    const { plate } = this;
    if (!plate) return;
    if (this.check) {
      await this.findCuts();
      return;
    }
    const session = this.session;
    const button = $<HTMLButtonElement>('validate');
    button.disabled = true;
    try {
      const m = this.unitToReference();
      const polygon = convexHull(this.outline.map((p) => apply(m, p)));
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

  // ------------------------------------------------------------------ Figer, partager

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

  private async share(compose: () => Promise<File>): Promise<void> {
    let url = '';
    try {
      const file = await compose();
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
      toast('La photo n’a pas pu être partagée');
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

  /** Contour du plat, en repère unité. */
  private get outline(): Vec2[] {
    return shapeOutline(this.shape);
  }

  /** Tailles voulues, de somme 1. */
  private get weights(): number[] {
    return normalizeWeights(this.parts, this.sizes);
  }

  private get unequal(): boolean {
    return this.sizes.slice(0, this.parts).some((s) => s !== this.sizes[0]);
  }

  /** Coupe en tranches : choix de l'utilisateur, sinon tout plat nettement plus long que large. */
  private get sliced(): boolean {
    if (!this.plate || this.plate.kind === 'rect') return false;
    return this.slicing ?? (longAxis(this.shape).ratio > LONG_RATIO && !openedAt(this.shape));
  }

  /** Plat rond entamé, coupé depuis sa pointe : il n'y a rien à faire pivoter. */
  private get fromTip(): boolean {
    return this.slicing === null && !!this.plate && !this.sliced && openedAt(this.shape) !== null;
  }

  private plan(turn = this.turn, quarterTurn = this.quarterTurn): CutPlan {
    if (this.phase === 'check' && this.check?.cuts) return describeCuts(this.check.cuts, this.outline);
    const s = this.shape;
    // Rotation nulle : la première ligne part vers le haut, dans le sens horaire.
    let up = 0;
    if (s.kind !== 'rect') {
      const det = s.u.x * s.v.y - s.u.y * s.v.x;
      up = Math.atan2(-s.u.x / det, s.v.x / det);
    }
    // Parts inégales : tourner d'une part ne redonne pas la même découpe, il faut le tour entier.
    const step = this.unequal ? Math.PI : Math.PI / this.parts;
    return planCuts(s, {
      parts: this.parts,
      rotation: up + turn * step,
      ...(this.sliced ? { slices: (turn * Math.PI) / 2 } : {}),
      layout: this.layout,
      quarterTurn,
      middle: this.slicing !== null,
      weights: this.sizes,
    });
  }

  /** Image de référence (garniture) ou photo de contrôle, avec ses lignes. */
  private stillView(p: Plate): Shown {
    return { frame: p.frame, video: p.video, unitToVideo: multiply(analysisToVideo(p.size, p.video), this.unitToReference()) };
  }

  private cutStyle(): CutStyle {
    if (this.phase === 'check') return { tags: this.checkTags(), doubtful: this.check?.sure.map((s) => !s) };
    if (this.phase === 'toppings') return {};
    return { tags: this.weightTags(), selected: this.tool === 'sizes' ? this.selected : null };
  }

  // ------------------------------------------------------------------ Outils : tailles et poids

  private setTool(tool: Tool): void {
    this.tool = tool;
    document.body.dataset.tool = tool;
    if (tool !== 'weight') (document.activeElement as HTMLElement | null)?.blur();
  }

  private setParts(n: number): void {
    this.parts = clampParts(n);
    if (this.toppings.length > 0) this.rebalance();
  }

  private touchPart(p: Vec2): void {
    const shown = this.phase === 'frozen' ? this.frozen : this.liveView();
    if (!shown?.unitToVideo) return;
    const unit = apply(invert(multiply(videoToScreen(shown.video, this.screen), shown.unitToVideo)), p);
    const i = this.plan().pieces.findIndex((piece) => pointInPolygon(unit, piece));
    if (i >= 0) this.change(() => (this.selected = i));
  }

  private weightTags(): string[][] | null {
    if (this.grams <= 0) return null;
    return splitWeight(this.grams, this.weights).map((g) => [
      `${g} g`, ...(this.kcal > 0 ? [`${Math.round((g * this.kcal) / 100)} kcal`] : []),
    ]);
  }

  private weightText(): string {
    if (this.grams <= 0) return 'Pèse le plat entier : chaque part affichera son poids, à épaisseur égale.';
    const all = splitWeight(this.grams, this.weights);
    const [lo, hi] = [Math.min(...all), Math.max(...all)];
    const kcal = (g: number): number => Math.round((g * this.kcal) / 100);
    const range = (a: number, b: number, unit: string): string => (a === b ? `${a} ${unit}` : `${a} à ${b} ${unit}`);
    return `${range(lo, hi, 'g')} par part${this.kcal > 0 ? `, soit ${range(kcal(lo), kcal(hi), 'kcal')}` : ''}. Estimation à épaisseur égale.`;
  }

  // ------------------------------------------------------------------ Outils : garnitures

  private openToppings(): void {
    if (this.phase !== 'live' && this.phase !== 'frozen') return;
    this.backTo = this.phase;
    this.setPhase('toppings');
  }

  private clearToppings(): void {
    for (const t of this.toppings) releaseCanvas(t.image);
    this.toppings = [];
    this.before = null;
  }

  private async touchTopping(p: Vec2): Promise<void> {
    const { plate, session } = this;
    if (!plate || this.toppingsBusy) return;
    this.toppingsBusy = true;
    try {
      const { size, video } = plate;
      const toReference = this.unitToReference();
      const polygon = this.outline.map((q) => apply(toReference, q));
      const touch = apply(screenToAnalysis(size, video, this.screen), p);
      if (!pointInPolygon(touch, polygon)) return;
      const found = await this.client.topping({ rgba: plate.rgba.slice(0), w: size.w, h: size.h }, polygon, touch);
      if (session !== this.session || this.phase !== 'toppings') return;
      if (!found) {
        toast('Je ne distingue pas ce morceau. Essaie-en un autre, bien au centre.');
        return;
      }
      // Même garniture qu'un toucher précédent : les morceaux s'ajoutent au même tas.
      const { mask } = found;
      const overlaps = this.toppings.filter((t) => {
        let common = 0;
        let mine = 0;
        for (let i = 0; i < mask.length; i++) {
          mine += mask[i]!;
          common += mask[i]! & t.mask[i]!;
        }
        return common > mine * 0.15;
      });
      for (const t of overlaps) {
        t.mask.forEach((v, i) => v && (mask[i] = 1));
        releaseCanvas(t.image);
      }
      this.toppings = this.toppings.filter((t) => !overlaps.includes(t));
      const back = invert(toReference);
      const points: Vec2[] = [];
      for (let i = 0; i < mask.length; i++) {
        if (mask[i] && (i * 7) % 3 === 0) points.push(apply(back, { x: i % size.w, y: Math.floor(i / size.w) }));
      }
      if (this.toppings.length === 0 && overlaps.length === 0) this.untouched = { turn: this.turn, quarterTurn: this.quarterTurn };
      this.toppings.push({ mask, image: paintMask(mask, size), points, pieces: found.pieces });
      this.rebalance();
      this.syncControls();
      this.paint();
    } catch (e) {
      reportError('garniture', e);
      toast('La recherche a échoué. Réessaie.');
    } finally {
      this.toppingsBusy = false;
    }
  }

  /** Tourne les lignes pour que chaque part ait sa juste part de garniture. */
  private rebalance(): void {
    if (this.toppings.length === 0 || !this.plate) return;
    const piles = this.toppings.map((t) => t.points);
    const { weights } = this;
    this.before = balance(this.plan(this.untouched.turn, this.untouched.quarterTurn), piles, weights);
    if (this.plate.kind === 'rect') {
      this.quarterTurn = fairest([this.quarterTurn, !this.quarterTurn], (q) => this.plan(0, q), piles, weights).option;
      return;
    }
    const steps = this.unequal ? 240 : 60;
    // En tranches, on penche un peu les coupes, sans jamais finir dans le sens de la longueur.
    const reach = this.sliced ? 0.15 : 1;
    const turns = [this.turn, ...Array.from({ length: steps }, (_, i) => reach * (-1 + (2 * i) / steps))];
    this.turn = fairest(turns, (t) => this.plan(t), piles, weights).option;
  }

  private syncToppings(): void {
    const { before, toppings } = this;
    const text = $('toppings-text');
    $<HTMLButtonElement>('toppings-clear').disabled = toppings.length === 0;
    if (!before || toppings.length === 0 || !this.plate || this.phase !== 'toppings') {
      text.textContent = 'Touche une olive, un pepperoni… Je tourne les lignes pour que chaque part en ait autant.';
      return;
    }
    const now = balance(this.plan(), toppings.map((t) => t.points), this.weights);
    const pc = (b: Balance): string => `${Math.round(b.worst * 100)} %`;
    const better = now.worst > before.worst + 0.005;
    text.textContent =
      now.worst < 0.35
        ? `Garniture trop groupée : même au mieux, une part n’a que ${pc(now)} de sa juste part. Essaie avec moins de parts.`
        : `La part la moins garnie a ${pc(now)} de sa juste part${better ? `, contre ${pc(before)} avant` : ' : c’est le mieux possible'}. Touche un morceau oublié pour l’ajouter.`;
  }

  // ------------------------------------------------------------------ Outils : contrôle après coupe

  private startCheck(): void {
    const original = this.plate;
    if (!original || (this.phase !== 'live' && this.phase !== 'frozen')) return;
    const frozen = this.phase === 'frozen';
    const shown = frozen ? this.frozen! : this.liveView();
    if (this.sliced) this.slicing = true;
    this.check = { original, tracked: shown.unitToVideo !== null, cuts: null, sure: [], weights: this.weights };
    if (!shown.unitToVideo) {
      // Parts trop écartées pour le suivi : le contour est cherché à nouveau, au centre de l'écran.
      const { w, h } = this.screen;
      void this.detect({ x: w / 2, y: h * 0.42 });
      return;
    }
    this.session++;
    const { size, rgba } = this.grabber.shrink(REFERENCE_SIDE, shown.frame);
    // Même repère unité que le plat suivi : les lignes prévues tombent déjà au bon endroit.
    const toAnalysis = multiply(invert(analysisToVideo(size, shown.video)), shown.unitToVideo);
    this.plate = {
      ...original, frame: copyCanvas(shown.frame), video: shown.video, size, rgba,
      rectify: multiply(unitToRectified(this.shape), invert(toAnalysis)),
      shapes: { ...original.shapes }, hull: null,
    };
    void this.findCuts();
  }

  private async findCuts(): Promise<void> {
    const { plate, check } = this;
    if (!plate || !check) return;
    const session = ++this.session;
    this.setPhase('detect');
    $('spinner').lastElementChild!.textContent = 'Je cherche les coupes…';
    try {
      const { size, rgba } = this.grabber.shrink(CHECK_SIDE, plate.frame);
      const unitToImage = multiply(invert(analysisToVideo(size, plate.video)), multiply(analysisToVideo(plate.size, plate.video), this.unitToReference()));
      const candidates = [this.plan().cuts];
      if (!check.tracked && plate.kind === 'rect') candidates.push(this.plan(this.turn, !this.quarterTurn).cuts);
      check.cuts = candidates[0]!;
      check.sure = describeCuts(check.cuts, this.outline).lines.map(() => false);
      const found = await this.client.cuts(
        { rgba, w: size.w, h: size.h },
        { unitToImage, outline: this.outline, candidates, anyRotation: !check.tracked },
      );
      if (session !== this.session) return;
      check.cuts = found.cuts;
      check.sure = found.sure;
    } catch (e) {
      // Les lignes prévues restent affichées : il suffit de les poser sur les coupes.
      reportError('contrôle', e);
    }
    if (session !== this.session) return;
    this.setPhase('check');
  }

  private closeCheck(show = true): void {
    const { check } = this;
    if (!check) return;
    this.session++;
    if (this.plate && this.plate !== check.original) releaseCanvas(this.plate.frame);
    this.plate = check.original;
    this.check = null;
    if (this.frozen && this.frozen.frame !== this.plate.frame) releaseCanvas(this.frozen.frame);
    this.frozen = null;
    this.track = null;
    if (show) this.setPhase('live');
  }

  private measure(): { each: number[]; spread: number } | null {
    const { check } = this;
    if (this.phase !== 'check' || !check?.cuts) return null;
    return deviations(shares(this.shape, this.plan().pieces), check.weights);
  }

  private checkTags(): string[][] | null {
    const m = this.measure();
    // Pas de chiffre tant que toutes les coupes ne sont pas confirmées.
    if (!m || this.check!.sure.includes(false)) return null;
    const g = this.grams > 0 ? splitWeight(this.grams, shares(this.shape, this.plan().pieces)) : null;
    return m.each.map((d, i) => [percent(d), ...(g ? [`${g[i]} g`] : [])]);
  }

  private syncCheck(): void {
    const m = this.measure();
    if (!m || !this.check) return;
    const { each, spread } = m;
    const doubts = this.check.sure.filter((s) => !s).length;
    $('check-score').textContent = doubts > 0 ? '?' : `${Math.round(spread * 100)} %`;
    const big = each.indexOf(Math.max(...each));
    const small = each.indexOf(Math.min(...each));
    const verdict =
      spread < 0.06 ? 'Découpe presque parfaite.' : spread < 0.15 ? 'Belle découpe.' : spread < 0.3 ? 'Quelques jaloux à prévoir.' : 'La plus grosse part va être disputée !';
    $('check-text').textContent =
      doubts > 0
        ? `Je ne vois pas bien ${doubts === 1 ? 'une coupe' : `${doubts} coupes`}. Pose les pointillés sur tes vraies coupes, puis valide.`
        : `d’écart. ${verdict} Part ${big + 1} : ${percent(each[big]!)}, part ${small + 1} : ${percent(each[small]!)}.`;
    if (doubts > 0) setButton('check-share', 'done', 'Valider les traits');
    else setButton('check-share', 'share', 'Partager');
    $('check-share').className = `btn ${doubts > 0 ? 'primary' : 'ghost'}`;
    $('check-done').className = `btn ${doubts > 0 ? 'ghost' : 'primary'}`;
  }

  /** Poignées des coupes : au bout de chaque trait, ramenées dans la partie visible de l'écran. */
  private cutGrips(): { id: CutHandle; pos: Vec2; t: number }[] {
    const { plate, check } = this;
    if (!plate || !check?.cuts) return [];
    const m = multiply(analysisToScreen(plate.size, plate.video, this.screen), this.unitToReference());
    const { w, h } = this.screen;
    const panel = $('check').getBoundingClientRect();
    const side = panel.width < w * 0.9;
    const right = side ? panel.left : w;
    const low = !side && panel.height > 0 ? panel.top : h;
    const visible = (p: Vec2): boolean => p.x > 20 && p.y > 20 && p.x < right - 20 && p.y < low - 20;
    const grips = cutHandles(check.cuts, this.outline).map(({ id, line, end }) => {
      const tip = line[end];
      const root = line[end === 'a' ? 'b' : 'a'];
      const at = (t: number): Vec2 => apply(m, { x: root.x + (tip.x - root.x) * t, y: root.y + (tip.y - root.y) * t });
      let t = 0.97;
      while (t > 0.6 && !visible(at(t))) t -= 0.03;
      return { id, pos: at(t), t };
    });
    if (check.cuts.kind === 'radial') grips.push({ id: 'center', pos: apply(m, check.cuts.center), t: 1 });
    return grips;
  }

  private cutMarks(px: number): HandleMark[] {
    const { drag } = this;
    const same = (a: CutHandle, b: CutHandle): boolean =>
      a === 'center' || b === 'center' ? a === b : a.line === b.line && a.end === b.end;
    return this.cutGrips().map(({ id, pos }) => ({
      pos: { x: pos.x * px, y: pos.y * px }, icon: id === 'center' ? 'move' : 'edge',
      active: drag?.mode === 'cut' && same(drag.id, id),
    }));
  }

  private dragCut(e: PointerEvent, p: Vec2): void {
    const { check, plate } = this;
    if (!check?.cuts || !plate) return;
    e.preventDefault();
    if (e.type === 'pointerdown') {
      this.view.setPointerCapture(e.pointerId);
      let best = 34;
      this.drag = null;
      for (const { id, pos } of this.cutGrips()) {
        // Le centre s'attrape de plus loin : on peut le tirer par le côté, sans le cacher du doigt.
        const d = Math.hypot(pos.x - p.x, pos.y - p.y) - (id === 'center' ? 16 : 0);
        if (d < best) {
          best = d;
          this.drag = { mode: 'cut', id, offset: { x: pos.x - p.x, y: pos.y - p.y } };
        }
      }
      // Toucher une coupe en pointillés suffit à la confirmer.
      if (this.drag?.mode === 'cut' && this.drag.id !== 'center') {
        check.sure[this.drag.id.line] = true;
        this.syncCheck();
      }
    } else if (e.type === 'pointermove') {
      if (this.drag?.mode !== 'cut') return;
      const { id, offset } = this.drag;
      const m = multiply(analysisToScreen(plate.size, plate.video, this.screen), this.unitToReference());
      check.cuts = moveCut(check.cuts, this.outline, id, this.cutTarget(id, apply(invert(m), { x: p.x + offset.x, y: p.y + offset.y })));
      this.syncCheck();
    } else this.drag = null;
    this.paint();
  }

  /** La poignée est un peu avant le bout du trait : on prolonge jusqu'au bout. */
  private cutTarget(id: CutHandle, p: Vec2): Vec2 {
    const cuts = this.check!.cuts!;
    if (id === 'center' || cuts.kind === 'radial') return p;
    const line = this.plan().lines[id.line]!;
    const root = line[id.end === 'a' ? 'b' : 'a'];
    const tip = line[id.end];
    const along = Math.abs(tip.x - root.x) > Math.abs(tip.y - root.y) ? 'x' : 'y';
    const k = (tip[along] - root[along]) / (p[along] - root[along] || 1e-6);
    return Math.abs(k) > 4 ? tip : { x: root.x + (p.x - root.x) * k, y: root.y + (p.y - root.y) * k };
  }

  private async shareCheck(): Promise<void> {
    const { plate } = this;
    const m = this.measure();
    if (!plate || !m) return;
    const view = this.stillView(plate);
    await this.share(() =>
      composePhoto(view.frame, view.video, view.unitToVideo!, this.outline, this.plan(), this.cutStyle(), `Écart entre les parts : ${Math.round(m.spread * 100)} %`),
    );
  }

  private bindTools(on: (id: string, fn: () => void) => void): void {
    const open = (tool: Tool) => () => this.change(() => this.setTool(tool));
    on('tool-sizes', open('sizes'));
    on('tool-weight', open('weight'));
    on('sizes-done', open('none'));
    on('weight-done', open('none'));
    on('part-prev', () => this.change(() => (this.selected = (this.selected + this.parts - 1) % this.parts)));
    on('part-next', () => this.change(() => (this.selected = (this.selected + 1) % this.parts)));
    const resize = (fn: () => void): void =>
      this.change(() => {
        // La première ligne ne saute pas quand on passe de parts égales à inégales.
        const angle = this.turn * (this.unequal ? 1 : 1 / this.parts);
        fn();
        if (!this.sliced) this.turn = Math.max(-1, Math.min(1, angle * (this.unequal ? 1 : this.parts)));
        if (this.toppings.length > 0) this.rebalance();
      });
    for (const b of $('size-choice').querySelectorAll('button')) {
      b.onclick = () => resize(() => (this.sizes[this.selected] = Number(b.dataset.size)));
    }
    on('sizes-reset', () => resize(() => this.sizes.fill(1)));
    const number = (id: string, set: (v: number) => void): void => {
      const input = $<HTMLInputElement>(id);
      input.oninput = () => {
        input.value = input.value.replace(/\D/g, '');
        this.change(() => set(Number(input.value)));
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') input.blur();
      };
    };
    number('grams', (v) => (this.grams = v));
    number('kcal', (v) => (this.kcal = v));
    on('weight-clear', () =>
      this.change(() => {
        $<HTMLInputElement>('grams').value = $<HTMLInputElement>('kcal').value = '';
        this.grams = this.kcal = 0;
      }),
    );
    on('tool-toppings', () => this.openToppings());
    on('toppings-clear', () => this.change(() => this.clearToppings()));
    on('toppings-done', () => {
      this.track = null;
      this.setPhase(this.backTo);
    });
    on('tool-check', () => this.startCheck());
    on('check-contour', () => this.setPhase('adjust'));
    on('check-share', () => {
      if (this.check?.sure.includes(false)) this.change(() => this.check!.sure.fill(true));
      else void this.shareCheck();
    });
    on('check-done', () => this.closeCheck());
    // Clavier ouvert : le panneau remonte juste au-dessus.
    const vv = window.visualViewport;
    const lift = (): void => {
      const hidden = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      document.documentElement.style.setProperty('--keyboard', `${hidden > 80 ? hidden : 0}px`);
    };
    vv?.addEventListener('resize', lift);
    vv?.addEventListener('scroll', lift);
  }

  // ------------------------------------------------------------------ Dessin

  /**
   * App installée sur iPhone : iOS annonce parfois une page plus courte que l'écran, de la hauteur de
   * la barre d'état, et laisse une bande vide en bas. On demande la pleine hauteur, et l'image
   * descend de toute façon jusqu'en bas.
   */
  private fillScreen(): void {
    const installed = (navigator as { standalone?: boolean }).standalone === true;
    const gap = installed && innerHeight > innerWidth ? screen.height - innerHeight : 0;
    const missing = gap > 0 && gap < 130 ? gap : 0;
    const root = document.documentElement;
    if (missing > 0) root.classList.add('court');
    root.style.setProperty('--manque', `${missing}px`);
  }

  private resize(): void {
    this.fillScreen();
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
      : (phase === 'toppings' || phase === 'check') && plate ? this.stillView(plate)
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
      drawEditor(ctx, m, this.outline, this.handleMarks(px), px);
      if (this.debug) {
        drawDebug(ctx, multiply(toCanvas, analysisToVideo(plate.size, plate.video)), plate.hull, null, px);
      }
    } else if (shown.unitToVideo && plate) {
      if (phase === 'toppings') {
        drawToppings(ctx, this.toppings.map((t) => t.image), place[2]! * px, place[5]! * px, shown.video.w * scale, shown.video.h * scale);
      }
      drawCuts(ctx, multiply(toCanvas, shown.unitToVideo), this.outline, this.plan(), px, this.cutStyle());
      if (phase === 'check' && this.check?.cuts) drawHandles(ctx, this.cutMarks(px), px);
      if (this.debug && phase === 'live' && this.track) {
        drawDebug(ctx, multiply(toCanvas, analysisToVideo(this.trackSize, shown.video)), null, this.track.points, px);
      }
    }
  }

  // ------------------------------------------------------------------ Poignées

  private outlineOnScreen(): Vec2[] {
    const p = this.plate!;
    const m = multiply(analysisToScreen(p.size, p.video, this.screen), this.unitToReference());
    return this.outline.map((q) => apply(m, q));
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
    return { move, scale: { x: move.x, y: move.y + Math.max(56, (Math.max(...ys) - move.y) * 0.5) } };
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
    } else if (drag.mode === 'scale') {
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
    if (this.phase === 'check') {
      this.dragCut(e, p);
      return;
    }
    if (e.type === 'pointerup' && this.phase !== 'adjust' && this.pointers.delete(e.pointerId)) {
      if (this.phase === 'toppings') void this.touchTopping(p);
      else if (this.tool !== 'none') this.touchPart(p);
    }
    if (this.phase !== 'adjust') {
      if (e.type === 'pointerdown') this.pointers.set(e.pointerId, p);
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
    $('turn').hidden = this.fromTip;
    $('turn-label').textContent = this.fromTip ? 'Coupé depuis la pointe' : 'Pivoter';
    $('pattern').textContent = this.sliced ? 'En étoile' : 'En tranches';
    $('tool-sizes').classList.toggle('on', this.unequal);
    $('tool-weight').classList.toggle('on', this.grams > 0);
    $('tool-toppings').classList.toggle('on', this.toppings.length > 0);
    $<HTMLInputElement>('turn').value = String(Math.round(this.turn * 100));
    const grid = gridAvailable(this.parts);
    $<HTMLButtonElement>('layout-grid').disabled = !grid;
    const asGrid = grid && this.layout === 'grid';
    setChecked({
      'layout-grid': asGrid,
      'layout-strips': !asGrid,
      'kind-round': !this.plate || this.plate.kind === 'round',
      'kind-rect': rect,
      'kind-free': this.plate?.kind === 'free',
    });
    this.selected = Math.min(this.selected, this.parts - 1);
    $('part-name').innerHTML = `<b>Part ${this.selected + 1}</b>`;
    for (const b of $('size-choice').querySelectorAll('button')) {
      b.setAttribute('aria-checked', String(Number(b.dataset.size) === this.sizes[this.selected]));
    }
    $('weight-text').textContent = this.weightText();
    this.syncToppings();
    this.syncCheck();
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
    on('retry', () => void this.start());
    on('adjust-restart', () => this.restart());
    on('validate', () => void this.validate());
    on('restart', () => this.restart());
    on('freeze', () => this.toggleFreeze());
    on('less', () => this.change(() => this.setParts(this.parts - 1)));
    on('more', () => this.change(() => this.setParts(this.parts + 1)));
    this.bindTools(on);
    on('kind-round', () => this.change(() => this.plate && (this.plate.kind = 'round')));
    on('kind-rect', () => this.change(() => this.plate && (this.plate.kind = 'rect')));
    on('kind-free', () => this.change(() => this.plate && (this.plate.kind = 'free')));
    on('layout-grid', () => this.change(() => (this.layout = 'grid')));
    on('layout-strips', () => this.change(() => (this.layout = 'strips')));
    on('pattern', () =>
      this.change(() => {
        this.slicing = !this.sliced;
        this.turn = 0;
        if (this.toppings.length > 0) this.rebalance();
      }),
    );
    on('quarter', () => this.change(() => (this.quarterTurn = !this.quarterTurn)));
    const slider = $<HTMLInputElement>('turn');
    slider.oninput = () => {
      this.turn = Number(slider.value) / 100;
      this.paint();
    };

    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) {
      this.view.addEventListener(type, (e) => this.onPointer(e));
    }
    // « click » plutôt que « pointerup » : iOS n'ouvre sa question sur les capteurs que dans un vrai clic.
    this.view.addEventListener('click', (e) => {
      if (this.phase === 'aim') void this.touchPlate({ x: e.offsetX, y: e.offsetY });
    });
    // Cinq touches sur le nombre de parts : active le mode debug dans l'app installée (pas d'adresse visible).
    let taps = 0;
    on('count', () => {
      if (++taps === 1) setTimeout(() => (taps = 0), 2500);
      if (taps >= 5) toggleDebug();
    });

    // Safari ignore « user-scalable=no » : on bloque le zoom à deux doigts de la page.
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    // Rotation, barre d'adresse qui se replie : on suit la taille réelle du canevas.
    new ResizeObserver(() => this.resize()).observe(this.view);
    window.addEventListener('resize', () => this.resize());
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
          outline: this.outline,
          unitToReference: this.unitToReference(), touchable: toNormalized(shapeCenter(this.shape), this.plate.size),
        },
        tool: this.tool, sizes: this.sizes.slice(0, this.parts), turn: this.turn,
        toppings: this.toppings.map((t) => t.pieces),
        check: this.check && { tracked: this.check.tracked, sure: this.check.sure, measure: this.measure() },
        grips: this.phase === 'check' ? this.cutGrips() : [],
        unitToVideo: (this.phase === 'toppings' || this.phase === 'check') && this.plate ? this.stillView(this.plate).unitToVideo : this.phase === 'live' ? this.liveView().unitToVideo : (this.frozen?.unitToVideo ?? null),
        video: this.grabber.video,
      }),
      /** Image qui a produit le résultat affiché (en direct), ou image vidéo en cours. */
      analysis: () =>
        this.phase === 'live' ? this.lastAnalysis : this.grabber.shrink(REFERENCE_SIDE, this.frozen?.frame),
      reference: () => this.plate && { rgba: this.plate.rgba, size: this.plate.size },
    };
  }
}

/** « +4 % », « −3 % », avec un vrai signe moins. */
const percent = (v: number): string => {
  const n = Math.round(v * 100);
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)} %`;
};

/** Garniture en surbrillance, à la taille de l'image d'analyse. */
function paintMask(mask: Uint8Array, size: Size): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size.w;
  c.height = size.h;
  const ctx = c.getContext('2d')!;
  const image = ctx.createImageData(size.w, size.h);
  for (let i = 0; i < mask.length; i++) if (mask[i]) image.data.set([64, 224, 255, 165], i * 4);
  ctx.putImageData(image, 0, 0);
  return c;
}
