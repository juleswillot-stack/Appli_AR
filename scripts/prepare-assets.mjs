// Prépare les fichiers lourds servis par l'application elle-même (aucun CDN).
//
// Le paquet npm d'OpenCV.js contient son WebAssembly encodé en base64 dans un
// fichier JS de 11 Mo. On le sépare en `opencv.wasm` + un petit `opencv.js` :
// téléchargement plus léger, et pas de chaîne de 11 Mo à décoder sur le téléphone.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'node_modules/@opencvjs/web/lib/opencv_js.js');
const version = JSON.parse(
  readFileSync(join(root, 'node_modules/@opencvjs/web/package.json'), 'utf8'),
).version;
const out = join(root, 'vendor/opencv');
const stamp = join(out, 'version.txt');

if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== version) {
  const js = readFileSync(source, 'utf8');
  const prefix = 'data:application/octet-stream;base64,';
  const start = js.indexOf(prefix + 'AGFzbQ'); // « \0asm » en base64
  const end = js.indexOf('"', start);
  if (start < 0 || end < 0) throw new Error('OpenCV.js : WebAssembly intégré introuvable');
  const wasm = Buffer.from(js.slice(start + prefix.length, end), 'base64');
  if (wasm.readUInt32LE(0) !== 0x6d736100) throw new Error('OpenCV.js : WebAssembly invalide');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'opencv.wasm'), wasm);
  writeFileSync(join(out, 'opencv.js'), js.slice(0, start) + 'opencv.wasm' + js.slice(end));
  writeFileSync(stamp, version);
  console.log(`OpenCV.js ${version} préparé (${(wasm.length / 1e6).toFixed(1)} Mo de WebAssembly).`);
}

// Le modèle est versionné dans le dépôt : on vérifie qu'il n'est pas corrompu.
const model = readFileSync(join(root, 'models/magic_touch.tflite'));
const expected = 'e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25';
if (createHash('sha256').update(model).digest('hex') !== expected) {
  throw new Error('models/magic_touch.tflite est corrompu (somme de contrôle inattendue).');
}
