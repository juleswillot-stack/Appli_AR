/**
 * Masque du plat à partir du point touché (MediaPipe Interactive Segmenter).
 *
 * MediaPipe a besoin de WebGL ; dans un Web Worker, son support dépend du navigateur. On
 * l'exécute donc sur le fil principal, une seule fois par plat, pendant que l'image est figée.
 *
 * Modèle « magic_touch » v1 (6 Mo) : recouvrement médian de 0,94 sur 50 photos réelles annotées
 * (COCO), en 0,24 s. Le v2 (30 Mo) : 0,93 sur 6 photos, en 9 s.
 *
 * Version 0.10.35 VOLONTAIREMENT figée : à partir de la 1.0, MediaPipe envoie des statistiques
 * d'utilisation à Google (odml.pa.googleapis.com), ce que cette application s'interdit.
 */
import { InteractiveSegmenter } from '@mediapipe/tasks-vision';
import type { Size } from '../coords';
import { toNormalized } from '../coords';
import type { Vec2 } from '../geometry/mat3';

export class Segmenter {
  private constructor(private readonly task: InteractiveSegmenter) {}

  static async create(loaderUrl: string, wasm: ArrayBuffer, model: ArrayBuffer): Promise<Segmenter> {
    // Adresses locales « blob: » : les fichiers sont déjà en mémoire, rien n'est retéléchargé.
    // (`modelAssetBuffer` échoue avec cette version : « ExternalFile must specify… ».)
    const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
    const modelUrl = URL.createObjectURL(new Blob([model]));
    try {
      const task = await InteractiveSegmenter.createFromOptions(
        { wasmLoaderPath: loaderUrl, wasmBinaryPath: wasmUrl },
        {
          baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' },
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        },
      );
      return new Segmenter(task);
    } finally {
      URL.revokeObjectURL(wasmUrl);
      URL.revokeObjectURL(modelUrl);
    }
  }

  /** Renvoie un masque 0/255 de la taille de `image`, ou `null` si le modèle ne répond rien. */
  segment(image: HTMLCanvasElement, size: Size, touch: Vec2): Uint8Array<ArrayBuffer> | null {
    const result = this.task.segment(image, { keypoint: toNormalized(touch, size) });
    try {
      const mask = result.confidenceMasks?.[0];
      if (!mask) return null;
      const values = mask.getAsFloat32Array();
      const out = new Uint8Array(size.w * size.h);
      if (mask.width === size.w && mask.height === size.h) {
        for (let i = 0; i < out.length; i++) out[i] = values[i]! > 0.5 ? 255 : 0;
      } else {
        for (let y = 0; y < size.h; y++) {
          const sy = Math.min(mask.height - 1, Math.floor(((y + 0.5) * mask.height) / size.h));
          for (let x = 0; x < size.w; x++) {
            const sx = Math.min(mask.width - 1, Math.floor(((x + 0.5) * mask.width) / size.w));
            out[y * size.w + x] = values[sy * mask.width + sx]! > 0.5 ? 255 : 0;
          }
        }
      }
      return out;
    } finally {
      result.close();
    }
  }
}
