/** Accès au Web Worker de vision sous forme de promesses. */
import type { Mat3, Vec2 } from '../geometry/mat3';
import type { Answer, Envelope, ImagePayload, Replies, Request } from './protocol';

export class VisionClient {
  private readonly worker: Worker;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private nextId = 1;

  constructor(onCrash: (e: Error) => void) {
    this.worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<Answer>) => {
      const answer = e.data;
      const p = this.pending.get(answer.id);
      this.pending.delete(answer.id);
      if (answer.ok) p?.resolve(answer.value);
      else p?.reject(new Error(answer.error));
    };
    this.worker.onerror = (e) => {
      const error = new Error(`Web Worker : ${e.message || 'chargement impossible'}`);
      for (const p of this.pending.values()) p.reject(error);
      this.pending.clear();
      onCrash(error);
    };
  }

  private send<T extends Request['type']>(
    request: Extract<Request, { type: T }>,
    transfer: Transferable[] = [],
  ): Promise<Replies[T]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, request } satisfies Envelope, transfer);
    });
  }

  init(loaderUrl: string, wasm: ArrayBuffer): Promise<{ version: string }> {
    return this.send<'init'>({ type: 'init', loaderUrl, wasm }, [wasm]);
  }
  fit(image: ImagePayload, mask: ArrayBuffer, touch: Vec2, rectify: Mat3): Promise<Replies['fit']> {
    return this.send<'fit'>({ type: 'fit', mask, touch, rectify, ...image }, [mask, image.rgba]);
  }
  lock(image: ImagePayload, polygon: Vec2[]): Promise<Replies['lock']> {
    return this.send<'lock'>({ type: 'lock', polygon, ...image }, [image.rgba]);
  }
  track(image: ImagePayload): Promise<Replies['track']> {
    return this.send<'track'>({ type: 'track', ...image }, [image.rgba]);
  }
  cuts(image: ImagePayload, o: Omit<Extract<Request, { type: 'cuts' }>, 'type' | keyof ImagePayload>): Promise<Replies['cuts']> {
    return this.send<'cuts'>({ type: 'cuts', ...o, ...image }, [image.rgba]);
  }
  topping(image: ImagePayload, polygon: Vec2[], touch: Vec2): Promise<Replies['topping']> {
    return this.send<'topping'>({ type: 'topping', polygon, touch, ...image }, [image.rgba]);
  }
  unlock(): Promise<null> {
    return this.send<'unlock'>({ type: 'unlock' });
  }
}
