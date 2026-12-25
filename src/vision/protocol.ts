/** Messages échangés entre l'interface et le Web Worker de vision. */
import type { Mat3, Vec2 } from '../geometry/mat3';
import type { FitResult } from './fit';
import type { ReferenceInfo, TrackResult } from './tracker';

export interface ImagePayload {
  /** RGBA, 4 octets par pixel (transféré, pas copié). */
  rgba: ArrayBuffer;
  w: number;
  h: number;
}

export type Request =
  | { type: 'init'; loaderUrl: string; wasm: ArrayBuffer }
  | { type: 'fit'; mask: ArrayBuffer; w: number; h: number; touch: Vec2; rectify: Mat3 }
  | ({ type: 'lock'; polygon: Vec2[] } & ImagePayload)
  | ({ type: 'track' } & ImagePayload)
  | { type: 'unlock' };

export interface FitReply {
  hull: Vec2[] | null;
  fit: FitResult | null;
}

export interface Replies {
  init: { version: string };
  fit: FitReply;
  lock: ReferenceInfo;
  track: TrackResult;
  unlock: null;
}

export type Envelope = { id: number; request: Request };
export type Answer =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string };
