/** Écriture PNG minimale (RGB 8 bits), pour inspecter les scènes et les résultats. */
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import type { Frame } from './scene';

export function encodePng(f: Frame): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(f.width, 0);
  head.writeUInt32BE(f.height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc(f.height * (f.width * 3 + 1));
  for (let y = 0; y < f.height; y++) {
    raw.set(f.rgb.subarray(y * f.width * 3, (y + 1) * f.width * 3), y * (f.width * 3 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw, { level: 4 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function savePng(path: string, f: Frame): void {
  writeFileSync(path, encodePng(f));
}

/** Assemble plusieurs images côte à côte. */
export function contactSheet(frames: Frame[], cols: number): Frame {
  const { width: w, height: h } = frames[0]!;
  const rows = Math.ceil(frames.length / cols);
  const out: Frame = { width: w * cols, height: h * rows, rgb: new Uint8ClampedArray(w * cols * h * rows * 3) };
  frames.forEach((f, i) => {
    const ox = (i % cols) * w;
    const oy = Math.floor(i / cols) * h;
    for (let y = 0; y < h; y++) {
      out.rgb.set(f.rgb.subarray(y * w * 3, (y + 1) * w * 3), ((oy + y) * out.width + ox) * 3);
    }
  });
  return out;
}
