// Service worker : l'application s'ouvre sans connexion après la première visite.
// La version et la liste des fichiers sont remplies à la compilation (vite.config.ts).
const SHELL_CACHE = 'application-' + __VERSION__;
/** Rempli par la page elle-même (src/app/assets.ts) : WebAssembly et modèle, environ 26 Mo. */
const ENGINE_CACHE = 'moteur-de-vision';
const SHELL = __SHELL__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // « reload » : ignore le cache HTTP, pour ne jamais mélanger deux versions.
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith('application-') && n !== SHELL_CACHE)
            .map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      // La page elle-même, quels que soient ses paramètres (?debug=1).
      if (request.mode === 'navigate') return (await shell.match('./')) ?? fetch(request);
      const engine = await caches.open(ENGINE_CACHE);
      return (await shell.match(request)) ?? (await engine.match(request)) ?? fetch(request);
    })(),
  );
});
