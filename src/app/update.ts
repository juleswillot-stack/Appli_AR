import { reportError } from './errors';

/**
 * Mises à jour automatiques. Le service worker télécharge la nouvelle version en arrière-plan ;
 * la page se recharge dès qu'elle est prête, mais jamais pendant une découpe : dans ce cas, au
 * retour à l'accueil.
 */
export function installUpdates(): void {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  // Première visite : le service worker prend la main, mais il n'y a rien à remplacer.
  let known = sw.controller !== null;
  let pending = false;
  let busy = false;
  const apply = (): void => {
    if (!pending || busy) return;
    pending = false;
    location.reload();
  };
  // Dès « Démarrer » : ne pas interrompre la demande d'accès à la caméra.
  document.getElementById('start')?.addEventListener('click', () => (busy = true));
  new MutationObserver(() => {
    busy = document.body.dataset.phase !== 'home';
    apply();
  }).observe(document.body, { attributeFilter: ['data-phase'] });
  sw.addEventListener('controllerchange', () => {
    pending = known;
    known = true;
    apply();
  });

  sw.register('./sw.js', { scope: './' })
    .then((registration) => {
      // Application installée : iOS la réveille sans la recharger, il faut donc redemander.
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) registration.update().catch(() => {}); // Hors ligne : on garde la version actuelle.
      });
    })
    .catch((e) => reportError('service worker', e));
}
