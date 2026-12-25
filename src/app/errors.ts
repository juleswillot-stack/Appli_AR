/** Journal des erreurs, visible à l'écran en mode debug (pas de console sur iPhone). */
import { describeError } from '../vision/cv';

export interface LoggedError {
  time: string;
  source: string;
  text: string;
}

const log: LoggedError[] = [];
const listeners = new Set<() => void>();

export function reportError(source: string, error: unknown): void {
  const text = describeError(error);
  const last = log[log.length - 1];
  // Une erreur répétée à chaque image ne doit pas noyer les autres.
  if (last && last.text === text && last.source === source) return;
  log.push({ time: new Date().toLocaleTimeString('fr-FR'), source, text });
  if (log.length > 40) log.shift();
  for (const fn of listeners) fn();
}

export const errorLog = (): readonly LoggedError[] => log;
export function onError(fn: () => void): void {
  listeners.add(fn);
}

export function installErrorCapture(): void {
  addEventListener('error', (e) => {
    const where = e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno}:${e.colno})` : '';
    reportError('script', e.error ?? `${e.message}${where}`);
  });
  addEventListener('unhandledrejection', (e) => reportError('promesse', e.reason));
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    original(...args);
    const text = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ');
    // MediaPipe écrit ses messages d'information (I/W/INFO) sur la sortie d'erreur.
    if (!/^(INFO|WARNING|[IW]\d{4}|W\d{8})/.test(text)) reportError('console', text);
  };
}
