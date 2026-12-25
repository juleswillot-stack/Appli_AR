import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initOpenCv, type CV, type OpenCvFactory } from '../src/vision/cv';

let promise: Promise<CV> | undefined;

/** Charge dans Node exactement le même OpenCV.js que celui livré au navigateur. */
export function loadCv(): Promise<CV> {
  promise ??= (async () => {
    const dir = join(import.meta.dirname, '../vendor/opencv');
    const wasm = readFileSync(join(dir, 'opencv.wasm'));
    const buffer = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
    const module = (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'opencv.js')).href)) as {
      default: OpenCvFactory;
    };
    return initOpenCv(module.default, buffer as ArrayBuffer);
  })();
  return promise;
}
