/** Panneau `?debug=1` : mesures en direct, erreurs, réglage du champ de vision, rapport. */
import { $, toast } from './dom';
import { errorLog, onError } from './errors';

const KEY = 'parts-egales-debug';

/** `?debug=1` l'active, `?debug=0` l'éteint ; mémorisé pour l'app lancée depuis l'accueil. */
export function debugEnabled(): boolean {
  const q = new URLSearchParams(location.search).get('debug');
  try {
    if (q !== null) localStorage.setItem(KEY, q === '1' ? '1' : '0');
    return (q ?? localStorage.getItem(KEY)) === '1';
  } catch {
    return q === '1';
  }
}

export function toggleDebug(): void {
  const on = !debugEnabled();
  const url = new URL(location.href);
  url.searchParams.set('debug', on ? '1' : '0');
  location.replace(url);
}

export interface DebugPanel {
  update(lines: Record<string, string>): void;
}

export function installDebugPanel(fov: { get(): number; set(v: number): void }): DebugPanel {
  const root = $('debug');
  root.hidden = false;
  root.innerHTML =
    '<div class="tools"><button id="debug-copy">Copier le rapport</button><button id="debug-fold">Réduire</button></div>' +
    '<label>Champ <input id="debug-fov" type="range" min="50" max="85" step="1" /><b id="debug-fov-value"></b></label>' +
    '<pre id="debug-lines"></pre><pre id="debug-errors" class="errors"></pre>';

  const lines = $('debug-lines');
  const errors = $('debug-errors');
  let latest: Record<string, string> = {};

  const showErrors = (): void => {
    errors.textContent = errorLog()
      .slice(-4)
      .map((e) => `${e.time} [${e.source}] ${e.text.slice(0, 400)}`)
      .join('\n');
  };
  onError(showErrors);
  showErrors();

  const slider = $<HTMLInputElement>('debug-fov');
  const value = $('debug-fov-value');
  slider.value = String(fov.get());
  value.textContent = `${fov.get()}°`;
  slider.oninput = () => {
    fov.set(Number(slider.value));
    value.textContent = `${slider.value}°`;
  };
  $('debug-fold').onclick = () => {
    const closed = root.classList.toggle('closed');
    $('debug-fold').textContent = closed ? 'Ouvrir' : 'Réduire';
  };

  $('debug-copy').onclick = async () => {
    const report = [
      `À parts égales ${__APP_VERSION__} — ${new Date().toISOString()}`,
      `Navigateur : ${navigator.userAgent}`,
      `Écran : ${innerWidth}×${innerHeight} @${devicePixelRatio}, angle ${screen.orientation?.angle ?? '?'}`,
      `Mode : ${matchMedia('(display-mode: standalone)').matches ? 'écran d’accueil' : 'navigateur'}`,
      `Processeurs : ${navigator.hardwareConcurrency ?? '?'}`,
      ...Object.entries(latest).map(([k, v]) => `${k} : ${v}`),
      '',
      `Erreurs (${errorLog().length}) :`,
      ...errorLog().map((e) => `${e.time} [${e.source}] ${e.text}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(report);
      toast('Rapport copié');
    } catch {
      // Presse-papiers refusé : on affiche le texte, sélectionné, à copier à la main.
      const area = document.createElement('textarea');
      area.value = report;
      area.style.cssText = 'position:fixed;inset:10% 5%;z-index:9;font:12px monospace;user-select:text';
      document.body.append(area);
      area.select();
      area.onblur = () => area.remove();
    }
  };

  return {
    update(values) {
      latest = values;
      lines.textContent = Object.entries(values)
        .map(([k, v]) => `${k} : ${v}`)
        .join('\n');
    },
  };
}
