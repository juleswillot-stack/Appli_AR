/** Résolution d'analyse adaptative : baisse si le calcul est trop lent, remonte prudemment. */
import { ANALYSIS_LEVELS } from '../coords';

/** Budget par image : 33 ms pour tenir 30 images/s, avec une marge. */
export const SLOW_MS = 29;
export const FAST_MS = 13;
const LOWER_AFTER = 40;

export class AdaptiveResolution {
  private level = 0;
  private average = 0;
  private samples = 0;
  /** Images à attendre avant de remonter ; double à chaque remontée ratée. */
  private raiseAfter = 150;
  private raised = false;

  get shortSide(): number {
    return ANALYSIS_LEVELS[this.level]!;
  }
  get averageMs(): number {
    return this.average;
  }

  /** À appeler après chaque image. Renvoie vrai si la résolution a changé. */
  add(ms: number): boolean {
    // Une pause isolée (ramasse-miettes, notification) ne compte pas comme une lenteur.
    this.average = this.samples === 0 ? ms : this.average * 0.95 + Math.min(ms, this.average * 2 + 5) * 0.05;
    this.samples++;
    if (this.samples >= LOWER_AFTER && this.average > SLOW_MS && this.level < ANALYSIS_LEVELS.length - 1) {
      if (this.raised) this.raiseAfter = Math.min(3600, this.raiseAfter * 2);
      this.change(1);
      return true;
    }
    if (this.samples >= this.raiseAfter && this.average < FAST_MS && this.level > 0) {
      this.change(-1);
      return true;
    }
    return false;
  }

  private change(step: 1 | -1): void {
    this.level += step;
    this.raised = step < 0;
    this.samples = 0;
    this.average = 0;
  }
}
