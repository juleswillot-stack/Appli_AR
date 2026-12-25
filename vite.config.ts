import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

/**
 * Règles imposées au navigateur dans la version publiée. `connect-src 'self'` lui interdit
 * d'envoyer quoi que ce soit à un autre site : une image ne peut pas quitter le téléphone,
 * même par erreur d'une bibliothèque.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self' blob:",
  "worker-src 'self'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Fichiers que la page met elle-même en cache, avec une barre de progression (assets.ts). */
const HEAVY = /\.(wasm|tflite)$|(opencv|vision_wasm_internal)-[\w-]+\.js$/;

/** Pour l'hébergeur ou la forme. `_headers` n'est pas servi : le demander ferait échouer tout le cache. */
const NOT_CACHED = new Set(['_headers', '404.html', 'licences.txt']);

function pwa(): Plugin {
  return {
    name: 'pwa',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
    generateBundle(_, bundle) {
      const hash = createHash('sha256');
      const shell = ['./'];
      for (const [name, file] of Object.entries(bundle)) {
        if (HEAVY.test(name) || name.endsWith('.map')) continue;
        hash.update(name).update(file.type === 'chunk' ? file.code : file.source);
        if (name !== 'index.html') shell.push(`./${name}`);
      }
      for (const entry of readdirSync('public', { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || NOT_CACHED.has(entry.name)) continue;
        const path = `${entry.parentPath}/${entry.name}`;
        hash.update(path).update(readFileSync(path));
        shell.push(`./${path.replace(/^public\//, '')}`);
      }
      const source = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('__SHELL__', JSON.stringify(shell));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  // Chemins relatifs : la même version marche à la racine d'un domaine comme dans un
  // sous-dossier de GitHub Pages (https://<compte>.github.io/<dépôt>/).
  base: './',
  plugins: [pwa()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 800 },
  server: { allowedHosts: ['.trycloudflare.com'] },
  preview: { allowedHosts: ['.trycloudflare.com'] },
});
