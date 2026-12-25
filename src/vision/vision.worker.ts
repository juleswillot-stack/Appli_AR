/// <reference lib="webworker" />
/** Web Worker : tout le calcul OpenCV se fait ici, jamais sur le fil de l'interface. */
import { describeError, initOpenCv, scoped, type CV, type Mat, type OpenCvFactory } from './cv';
import { detectCuts } from './cutlines';
import { contourFromMask, fitShapes } from './fit';
import { topSurface } from './top';
import type { Answer, Envelope, ImagePayload, Replies, Request } from './protocol';
import { findTopping } from './toppings';
import { PlateTracker } from './tracker';

declare const self: DedicatedWorkerGlobalScope;

let cv: CV | null = null;
let tracker: PlateTracker | null = null;

function ready(): { cv: CV; tracker: PlateTracker } {
  if (!cv || !tracker) throw new Error('OpenCV.js n’est pas encore chargé');
  return { cv, tracker };
}

function withGray<T>(cv: CV, image: ImagePayload, use: (gray: Mat) => T): T {
  return scoped((keep) => {
    const rgba = keep(new cv.Mat(image.h, image.w, cv.CV_8UC4));
    rgba.data.set(new Uint8Array(image.rgba));
    const gray = keep(new cv.Mat());
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    return use(gray);
  });
}

async function handle(r: Request): Promise<Replies[keyof Replies]> {
  switch (r.type) {
    case 'init': {
      // Nouvel essai après un échec de MediaPipe : OpenCV, lui, est peut-être déjà prêt.
      if (!cv) {
        const module = (await import(/* @vite-ignore */ r.loaderUrl)) as { default: OpenCvFactory };
        cv = await initOpenCv(module.default, r.wasm);
        tracker = new PlateTracker(cv);
      }
      const version = /OpenCV (\d+\.\d+\.\d+)/.exec(cv.getBuildInformation())?.[1] ?? '?';
      return { version };
    }
    case 'fit': {
      const { cv } = ready();
      const seen = contourFromMask(cv, new Uint8Array(r.mask), r.w, r.h, r.touch);
      const contour = seen && topSurface(cv, seen, new Uint8Array(r.rgba), r.w, r.h, r.touch, r.rectify);
      return {
        hull: contour?.hull ?? null,
        fit: contour ? fitShapes(cv, contour, r.rectify, r.w, r.h, r.touch) : null,
      };
    }
    case 'lock': {
      const { cv, tracker } = ready();
      return withGray(cv, r, (gray) => tracker.setReference(gray, r.polygon));
    }
    case 'track': {
      const { cv, tracker } = ready();
      return withGray(cv, r, (gray) => tracker.track(gray));
    }
    case 'cuts':
      return detectCuts(new Uint8Array(r.rgba), r.w, r.h, r.unitToImage, r.outline, r.candidates, r.anyRotation);
    case 'topping':
      return findTopping(new Uint8Array(r.rgba), r.w, r.h, r.polygon, r.touch);
    case 'unlock':
      tracker?.clear();
      return null;
  }
}

self.onmessage = async (e: MessageEvent<Envelope>) => {
  const { id, request } = e.data;
  let answer: Answer;
  try {
    answer = { id, ok: true, value: await handle(request) };
  } catch (err) {
    answer = { id, ok: false, error: `[${request.type}] ${describeError(err)}` };
  }
  self.postMessage(answer);
};
