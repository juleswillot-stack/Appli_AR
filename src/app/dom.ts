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

/** Bouton à icône : change l'icône, le texte court affiché et, au besoin, le nom complet lu à voix haute. */
export function setButton(id: string, icon: string, text: string, label = text): void {
  const el = $(id);
  el.querySelector('use')!.setAttribute('href', `#i-${icon}`);
  el.querySelector('span')!.textContent = text;
  el.setAttribute('aria-label', label);
}
