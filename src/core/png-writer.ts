/** Indexed (palette) PNG writer. Deflate via CompressionStream when available, fflate otherwise. */
import type { Palette } from './quantize';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  const t = new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]);
  out.set(t, 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32([t, data]));
  return out;
}

export async function zlib(data: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate');
      const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(cs);
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch { /* fall through */ }
  }
  const { zlibSync } = await import('fflate');
  return zlibSync(data, { level: 9 });
}

export async function encodeIndexedPng(width: number, height: number, indices: Uint8Array, pal: Palette): Promise<Uint8Array> {
  const n = pal.count;
  const depth = n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : 8;
  const rowBytes = Math.ceil((width * depth) / 8);
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (rowBytes + 1);
    raw[o] = 0; // filter: none (best for palette data in most cases)
    const row = y * width;
    if (depth === 8) {
      raw.set(indices.subarray(row, row + width), o + 1);
    } else {
      const per = 8 / depth;
      for (let x = 0; x < width; x++) {
        const byte = o + 1 + Math.floor(x / per);
        const shift = 8 - depth * ((x % per) + 1);
        raw[byte] |= indices[row + x] << shift;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = depth;
  ihdr[9] = 3; // indexed colour
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const plte = new Uint8Array(n * 3);
  let lastAlpha = -1;
  for (let i = 0; i < n; i++) {
    plte[i * 3] = pal.rgba[i * 4];
    plte[i * 3 + 1] = pal.rgba[i * 4 + 1];
    plte[i * 3 + 2] = pal.rgba[i * 4 + 2];
    if (pal.rgba[i * 4 + 3] !== 255) lastAlpha = i;
  }
  const parts: Uint8Array[] = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
  ];
  if (lastAlpha >= 0) {
    const trns = new Uint8Array(lastAlpha + 1);
    for (let i = 0; i <= lastAlpha; i++) trns[i] = pal.rgba[i * 4 + 3];
    parts.push(chunk('tRNS', trns));
  }
  parts.push(chunk('IDAT', await zlib(raw)));
  parts.push(chunk('IEND', new Uint8Array(0)));
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
