/** Gravité mesurée par le téléphone → normale du plan du plat. */
import { downFromOrientation, planeNormalInCamera, unit } from '../geometry/camera';
import type { Vec3 } from '../geometry/mat3';

export type SensorStatus = 'attente' | 'actifs' | 'refusés' | 'absents';

type Answer = 'granted' | 'denied' | 'prompt';
interface PermissionApi {
  requestPermission?: () => Promise<Answer>;
}

export function screenAngle(): number {
  const legacy = (globalThis as { orientation?: number }).orientation;
  return screen.orientation?.angle ?? legacy ?? 0;
}

/** Au-delà, la dernière mesure est jugée périmée. */
const STALE_MS = 1500;

export class GravitySensor {
  status: SensorStatus = 'attente';
  source: 'orientation' | 'mouvement' | null = null;
  private down: Vec3 | null = null;
  private last = 0;
  private lastOrientation = 0;
  private listening = false;

  /**
   * iOS : `requestPermission()` doit partir directement du geste de l'utilisateur. Cette
   * fonction l'appelle donc AVANT tout `await` ; il faut l'appeler en premier dans le clic.
   */
  request(): Promise<SensorStatus> {
    const ask = (api: unknown): Promise<Answer> | null => {
      const p = api as PermissionApi | undefined;
      try {
        return typeof p?.requestPermission === 'function' ? p.requestPermission() : null;
      } catch {
        return null;
      }
    };
    const g = globalThis as { DeviceOrientationEvent?: unknown; DeviceMotionEvent?: unknown };
    const pending = [ask(g.DeviceOrientationEvent), ask(g.DeviceMotionEvent)];
    return this.settle(pending);
  }

  private async settle(pending: (Promise<Answer> | null)[]): Promise<SensorStatus> {
    const answers = await Promise.all(pending.map((p) => p?.catch(() => 'denied' as const) ?? null));
    // On écoute quelle que soit la réponse : Chrome peut répondre « prompt » et envoyer quand
    // même les mesures. Un refus réel se voit à l'absence de mesures.
    this.listen();
    for (let i = 0; i < 12 && !this.down; i++) await new Promise((r) => setTimeout(r, 50));
    this.status = this.down ? 'actifs' : answers.includes('denied') ? 'refusés' : 'absents';
    return this.status;
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('deviceorientation', (e) => {
      if (e.beta === null || e.gamma === null) return;
      this.lastOrientation = performance.now();
      this.update(downFromOrientation(e.beta, e.gamma), 45, 'orientation');
    });
    window.addEventListener('devicemotion', (e) => {
      // Secours : l'accéléromètre brut contient aussi les mouvements de la main.
      if (performance.now() - this.lastOrientation < 500) return;
      const a = e.accelerationIncludingGravity;
      if (!a || a.x === null || a.y === null || a.z === null) return;
      const v = { x: a.x, y: a.y, z: a.z };
      if (Math.hypot(v.x, v.y, v.z) < 1) return;
      // Même sens que la mesure précédente (iOS et Android ont des signes opposés).
      const u = unit(v);
      const s = this.down && u.x * this.down.x + u.y * this.down.y + u.z * this.down.z < 0 ? -1 : 1;
      this.update({ x: u.x * s, y: u.y * s, z: u.z * s }, 350, 'mouvement');
    });
  }

  /** Filtre passe-bas : `tau` est la constante de temps en ms. */
  private update(v: Vec3, tau: number, source: 'orientation' | 'mouvement'): void {
    const now = performance.now();
    const k = this.down && now - this.last < STALE_MS ? 1 - Math.exp(-(now - this.last) / tau) : 1;
    const d = this.down ?? v;
    this.down = unit({ x: d.x + (v.x - d.x) * k, y: d.y + (v.y - d.y) * k, z: d.z + (v.z - d.z) * k });
    this.last = now;
    this.source = source;
    this.status = 'actifs';
  }

  /** Normale du plat dans le repère de l'image, ou `null` sans capteur. */
  normal(): Vec3 | null {
    if (!this.down || performance.now() - this.last > STALE_MS) return null;
    return planeNormalInCamera(this.down, screenAngle());
  }
}
