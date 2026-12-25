/**
 * Fichiers lourds, hébergés avec l'application. Vite ajoute une empreinte au nom de chaque
 * fichier : une même URL désigne toujours le même contenu, on peut donc la garder en cache
 * pour toujours et l'utiliser hors ligne.
 */
import opencvLoaderUrl from '../../vendor/opencv/opencv.js?url';
import opencvWasmUrl from '../../vendor/opencv/opencv.wasm?url';
import mediapipeLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import mediapipeWasmUrl from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import modelUrl from '../../models/magic_touch.tflite?url';

const absolute = (url: string): string => new URL(url, document.baseURI).href;

export const ASSETS = {
  opencvLoader: absolute(opencvLoaderUrl),
  opencvWasm: absolute(opencvWasmUrl),
  mediapipeLoader: absolute(mediapipeLoaderUrl),
  mediapipeWasm: absolute(mediapipeWasmUrl),
  model: absolute(modelUrl),
};

const HEAVY = [ASSETS.opencvWasm, ASSETS.mediapipeWasm, ASSETS.model];
const LOADERS = [ASSETS.opencvLoader, ASSETS.mediapipeLoader];
/** Nom partagé avec le service worker (voir vite.config.ts). */
const CACHE = 'moteur-de-vision';

async function openCache(): Promise<Cache | null> {
  // Absent en HTTP simple et dans certains modes de navigation privée.
  try {
    return 'caches' in globalThis ? await caches.open(CACHE) : null;
  } catch {
    return null;
  }
}

async function download(url: string, onBytes: (n: number) => void): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Téléchargement impossible (${response.status}) : ${url}`);
  if (!response.body) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    onBytes(value.length);
  }
  const type = response.headers.get('content-type') ?? 'application/octet-stream';
  return new Response(new Blob(chunks), { headers: { 'content-type': type } });
}

/** Taille approximative des trois fichiers lourds, pour la barre de progression. */
const EXPECTED_BYTES = 25_900_000;

export interface EngineFiles {
  opencvWasm: ArrayBuffer;
  mediapipeWasm: ArrayBuffer;
  model: ArrayBuffer;
}

/**
 * Charge les fichiers lourds depuis le cache, sinon depuis le réseau (puis les met en
 * cache). `onProgress` reçoit une valeur de 0 à 1. `offline` : tout est gardé en cache.
 */
export async function loadEngineFiles(
  onProgress: (ratio: number) => void,
): Promise<{ files: EngineFiles; offline: boolean }> {
  const cache = await openCache();
  let bytes = 0;
  let offline = cache !== null;
  const get = async (url: string): Promise<ArrayBuffer> => {
    const known = await cache?.match(url);
    if (known) {
      const data = await known.arrayBuffer();
      bytes += data.byteLength;
      onProgress(Math.min(0.99, bytes / EXPECTED_BYTES));
      return data;
    }
    const response = await download(url, (n) => {
      bytes += n;
      onProgress(Math.min(0.99, bytes / EXPECTED_BYTES));
    });
    // Espace insuffisant : l'application marche quand même, mais pas hors ligne.
    await cache?.put(url, response.clone()).catch(() => (offline = false));
    return response.arrayBuffer();
  };
  const [opencvWasm, mediapipeWasm, model] = (await Promise.all(HEAVY.map(get))) as [
    ArrayBuffer, ArrayBuffer, ArrayBuffer,
  ];
  // Les deux petits chargeurs JS sont lus par URL : on les met aussi en cache.
  for (const url of LOADERS) {
    if (cache && !(await cache.match(url))) {
      await fetch(url)
        .then((r) => (r.ok ? cache.put(url, r) : Promise.reject(new Error(String(r.status)))))
        .catch(() => (offline = false));
    }
  }
  // Fichiers d'une version précédente.
  if (cache) {
    const keep = new Set([...HEAVY, ...LOADERS]);
    for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
  }
  onProgress(1);
  return { files: { opencvWasm, mediapipeWasm, model }, offline };
}
