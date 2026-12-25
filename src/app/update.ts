import { reportError } from './errors';

/**
 * Mises à jour automatiques. Le service worker télécharge la nouvelle version en arrière-plan ;
 * la page se recharge dès qu'elle est prête, mais jamais pendant une découpe ni sous les yeux de
 * quelqu'un qui vise : pendant le chargement, ou quand l'app passe en arrière-plan ou en revient.
 * Sinon, la prochaine ouverture prend de toute façon la nouvelle version.
 */
export function installUpdates(): void {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  // Première visite : le service worker prend la main, mais il n'y a rien à remplacer.
  let known = sw.controller !== null;
  let pending = false;
  const apply = (returning = false): void => {
    const { phase, camera } = document.body.dataset;
    // Ne pas interrompre la demande d'accès à la caméra.
    const free = !camera && (phase === 'home' || (phase === 'aim' && (returning || document.hidden)));
    if (!pending || !free) return;
    pending = false;
    location.reload();
  };
  new MutationObserver(() => apply()).observe(document.body, { attributeFilter: ['data-phase', 'data-camera'] });
  document.addEventListener('visibilitychange', () => apply(true));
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
