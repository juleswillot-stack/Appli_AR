/** Accès typé aux éléments de index.html, et petits composants d'interface. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Élément #${id} introuvable`);
  return el as T;
}

/** Change le texte seulement s'il est différent (évite des annonces vocales répétées). */
export function setHint(text: string | null, alert = false): void {
  const el = $('hint');
  if (text === null) {
    el.hidden = true;
    return;
  }
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('alert', alert);
  el.hidden = false;
}

let toastTimer = 0;
export function toast(text: string, ms = 3200): void {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), ms);
}

export interface DialogOptions {
  title: string;
  text: string;
  main: string;
  other?: string;
  imageUrl?: string;
  /** Appelé directement dans le geste, pour ce qu'iOS n'accorde qu'à ce moment. */
  onMain?: () => void;
}

/** Affiche un message et attend le choix : 'main', 'other', ou 'closed' (Échap). */
export function ask(o: DialogOptions): Promise<'main' | 'other' | 'closed'> {
  const dialog = $<HTMLDialogElement>('dialog');
  if (dialog.open) dialog.close();
  $('dialog-title').textContent = o.title;
  $('dialog-text').textContent = o.text;
  const image = $<HTMLImageElement>('dialog-image');
  image.hidden = !o.imageUrl;
  if (o.imageUrl) image.src = o.imageUrl;
  else image.removeAttribute('src');
  const main = $<HTMLButtonElement>('dialog-main');
  const other = $<HTMLButtonElement>('dialog-other');
  main.textContent = o.main;
  other.textContent = o.other ?? '';
  other.hidden = !o.other;
  return new Promise((resolve) => {
    let choice: 'main' | 'other' | 'closed' = 'closed';
    main.onclick = () => {
      choice = 'main';
      o.onMain?.();
      dialog.close();
    };
    other.onclick = () => {
      choice = 'other';
      dialog.close();
    };
    dialog.onclose = () => {
      // Événement tardif du message précédent : le nouveau est déjà ouvert.
      if (dialog.open) return;
      dialog.onclose = null;
      resolve(choice);
    };
    dialog.showModal();
  });
}

export function setChecked(ids: Record<string, boolean>): void {
  for (const [id, on] of Object.entries(ids)) $(id).setAttribute('aria-checked', String(on));
}

/** Pizza de l'accueil : huit parts égales, légèrement écartées. */
export function drawHero(): void {
  const ns = 'http://www.w3.org/2000/svg';
  const group = document.getElementById('hero-slices')!;
  const add = (parent: Element, tag: string, attrs: Record<string, string | number>): Element => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    parent.append(el);
    return el;
  };
  const N = 8;
  const at = (r: number, t: number): [number, number] => [200 + r * Math.cos(t), 200 + r * Math.sin(t)];
  const wedge = (r: number, a: number, b: number): string => {
    const [x0, y0] = at(r, a);
    const [x1, y1] = at(r, b);
    return `M200 200L${x0} ${y0}A${r} ${r} 0 0 1 ${x1} ${y1}Z`;
  };
  // Garniture posée à la main : [angle dans la part, rayon, taille, couleur].
  const toppings: [number, number, number, string][][] = [
    [[0.3, 120, 17, '#a92f1d'], [0.68, 78, 13, '#a92f1d'], [0.62, 142, 7, '#3e6b34']],
    [[0.5, 104, 18, '#a92f1d'], [0.24, 146, 7, '#2a2019'], [0.72, 146, 8, '#3e6b34']],
  ];
  for (let i = 0; i < N; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / N;
    const b = a + (2 * Math.PI) / N;
    const mid = (a + b) / 2;
    const g = add(group, 'g', {
      class: 'slice',
      style: `--i:${i};transform:translate(${9 * Math.cos(mid)}px,${9 * Math.sin(mid)}px)`,
    });
    add(g, 'path', { d: wedge(178, a, b), fill: '#c98a45' });
    add(g, 'path', { d: wedge(158, a, b), fill: '#d9482b' });
    add(g, 'path', { d: wedge(150, a, b), fill: '#f2bf57' });
    for (const [t, r, size, fill] of toppings[i % 2]!) {
      const [x, y] = at(r, a + t * (b - a));
      add(g, 'circle', { cx: x, cy: y, r: size, fill });
    }
  }
}
