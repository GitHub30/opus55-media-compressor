/**
 * Colour quantisation: weighted median-cut on a 15/19-bit histogram, refined by k-means,
 * plus a cached nearest-colour mapper and Floyd–Steinberg / ordered (Bayer) dithering.
 * Used for palette PNG, GIF stills and animated GIF encoding.
 */
import type { DitherMode } from './types';

export interface Palette {
  /** RGBA entries, length = count * 4 */
  rgba: Uint8Array;
  count: number;
  /** index of the fully transparent entry or -1 */
  transparentIndex: number;
  /** true when the palette holds every colour of the image exactly (lossless) */
  exact: boolean;
}

type Pixels = Uint8Array | Uint8ClampedArray;

const WR = 2, WG = 4, WB = 3, WA = 3;

/** Returns an exact palette if the image has at most `maxColors` unique colours. */
export function exactPalette(data: Pixels, maxColors: number, alpha: boolean): Palette | null {
  const map = new Map<number, number>();
  let hasTransparent = false;
  const view = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >> 2);
  const budget = maxColors;
  for (let i = 0; i < view.length; i++) {
    let v = view[i];
    if (alpha) {
      if ((v >>> 24) === 0) { hasTransparent = true; continue; }
    } else {
      v = (v | 0xff000000) >>> 0;
    }
    if (!map.has(v)) {
      map.set(v, map.size);
      if (map.size + (hasTransparent ? 1 : 0) > budget) return null;
    }
  }
  if (map.size + (hasTransparent ? 1 : 0) > budget) return null;
  const count = map.size + (hasTransparent ? 1 : 0);
  const rgba = new Uint8Array(Math.max(count, 1) * 4);
  let idx = 0;
  for (const v of map.keys()) {
    rgba[idx * 4] = v & 255;
    rgba[idx * 4 + 1] = (v >>> 8) & 255;
    rgba[idx * 4 + 2] = (v >>> 16) & 255;
    rgba[idx * 4 + 3] = (v >>> 24) & 255;
    idx++;
  }
  let transparentIndex = -1;
  if (hasTransparent) {
    transparentIndex = idx;
    rgba.fill(0, idx * 4, idx * 4 + 4);
  }
  return { rgba, count: Math.max(count, 1), transparentIndex, exact: true };
}

export function hasAlpha(data: Pixels): boolean {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}

/**
 * Builds a palette from RGBA samples.
 * @param reserve number of entries to keep free (e.g. 1 for a GIF transparency index)
 */
export function buildPalette(samples: Pixels, maxColors: number, alpha: boolean, reserve = 0): Palette {
  const exact = exactPalette(samples, maxColors - reserve, alpha);
  if (exact) return exact;

  let hasTransparent = false;
  let n = 0;
  let w: Float64Array, cr: Float32Array, cg: Float32Array, cb: Float32Array, ca: Float32Array;
  // 1) exact colours as bins when there are few enough (keeps smooth gradients from collapsing)
  const exactBins = new Map<number, number>();
  const view = new Uint32Array(samples.buffer, samples.byteOffset, samples.byteLength >> 2);
  for (let i = 0; i < view.length && exactBins.size <= 65536; i++) {
    let v = view[i];
    if (alpha) { if ((v >>> 24) === 0) { hasTransparent = true; continue; } } else v = (v | 0xff000000) >>> 0;
    exactBins.set(v, (exactBins.get(v) ?? 0) + 1);
  }
  if (exactBins.size <= 65536) {
    n = exactBins.size;
    w = new Float64Array(n); cr = new Float32Array(n); cg = new Float32Array(n); cb = new Float32Array(n); ca = new Float32Array(n);
    let j = 0;
    for (const [v, c] of exactBins) {
      w[j] = c; cr[j] = v & 255; cg[j] = (v >>> 8) & 255; cb[j] = (v >>> 16) & 255; ca[j] = alpha ? v >>> 24 : 255; j++;
    }
  } else {
    // 2) coarse histogram: 6 bits/channel when opaque, 5-5-5-4 with alpha
    hasTransparent = false;
    const bits = alpha ? 19 : 18;
    const size = 1 << bits;
    const cnt = new Float64Array(size);
    const sr = new Float64Array(size), sg = new Float64Array(size), sb = new Float64Array(size), sa = new Float64Array(size);
    for (let i = 0; i < samples.length; i += 4) {
      const r = samples[i], g = samples[i + 1], b = samples[i + 2];
      const a = alpha ? samples[i + 3] : 255;
      if (a === 0) { hasTransparent = true; continue; }
      const key = alpha
        ? ((r >> 3) << 14) | ((g >> 3) << 9) | ((b >> 3) << 4) | (a >> 4)
        : ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      cnt[key]++; sr[key] += r; sg[key] += g; sb[key] += b; sa[key] += a;
    }
    for (let k = 0; k < size; k++) if (cnt[k] > 0) n++;
    w = new Float64Array(n); cr = new Float32Array(n); cg = new Float32Array(n); cb = new Float32Array(n); ca = new Float32Array(n);
    let j = 0;
    for (let k = 0; k < size; k++) {
      const c = cnt[k];
      if (c > 0) { w[j] = c; cr[j] = sr[k] / c; cg[j] = sg[k] / c; cb[j] = sb[k] / c; ca[j] = sa[k] / c; j++; }
    }
  }
  const target = Math.max(1, maxColors - reserve - (hasTransparent ? 1 : 0));
  const chans = [cr, cg, cb, ca];
  const weights = [WR, WG, WB, alpha ? WA : 0];

  interface Box { idx: Int32Array; sse: number; mean: number[]; split: number }
  const stat = (idx: Int32Array): Box => {
    let tw = 0; const m = [0, 0, 0, 0];
    for (let q = 0; q < idx.length; q++) {
      const i = idx[q]; const wi = w[i]; tw += wi;
      m[0] += cr[i] * wi; m[1] += cg[i] * wi; m[2] += cb[i] * wi; m[3] += ca[i] * wi;
    }
    for (let c = 0; c < 4; c++) m[c] /= tw || 1;
    const v = [0, 0, 0, 0];
    for (let q = 0; q < idx.length; q++) {
      const i = idx[q]; const wi = w[i];
      for (let c = 0; c < 4; c++) { const d = chans[c][i] - m[c]; v[c] += d * d * wi; }
    }
    let sse = 0, best = 0, bestV = -1;
    for (let c = 0; c < 4; c++) { const wv = v[c] * weights[c]; sse += wv; if (wv > bestV) { bestV = wv; best = c; } }
    return { idx, sse: idx.length > 1 ? sse : 0, mean: m, split: best };
  };
  const all = new Int32Array(n);
  for (let q = 0; q < n; q++) all[q] = q;
  const boxes: Box[] = [stat(all)];
  while (boxes.length < target) {
    let bi = -1, bs = 0;
    for (let q = 0; q < boxes.length; q++) if (boxes[q].sse > bs) { bs = boxes[q].sse; bi = q; }
    if (bi < 0) break;
    const box = boxes[bi];
    const ch = chans[box.split];
    const sorted = Array.from(box.idx).sort((a, b) => ch[a] - ch[b]);
    let total = 0;
    for (const i of sorted) total += w[i];
    let acc = 0, cut = 1;
    for (let q = 0; q < sorted.length - 1; q++) {
      acc += w[sorted[q]];
      if (acc >= total / 2) { cut = q + 1; break; }
      cut = q + 1;
    }
    cut = Math.min(Math.max(cut, 1), sorted.length - 1);
    boxes.splice(bi, 1, stat(Int32Array.from(sorted.slice(0, cut))), stat(Int32Array.from(sorted.slice(cut))));
  }
  // k-means refinement on bins
  const k = boxes.length;
  const pr = new Float32Array(k), pg = new Float32Array(k), pb = new Float32Array(k), pa = new Float32Array(k);
  boxes.forEach((b, q) => { pr[q] = b.mean[0]; pg[q] = b.mean[1]; pb[q] = b.mean[2]; pa[q] = alpha ? b.mean[3] : 255; });
  const iters = n * k > 6e7 ? 1 : n * k > 2e7 ? 2 : 3;
  for (let it = 0; it < iters; it++) {
    const ar = new Float64Array(k), ag = new Float64Array(k), ab = new Float64Array(k), aa = new Float64Array(k), aw = new Float64Array(k);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      const r = cr[i], g = cg[i], b = cb[i], a = ca[i];
      for (let q = 0; q < k; q++) {
        const dr = r - pr[q], dg = g - pg[q], db = b - pb[q], da = alpha ? a - pa[q] : 0;
        const d = WR * dr * dr + WG * dg * dg + WB * db * db + WA * da * da;
        if (d < bd) { bd = d; best = q; }
      }
      const wi = w[i];
      ar[best] += r * wi; ag[best] += g * wi; ab[best] += b * wi; aa[best] += a * wi; aw[best] += wi;
    }
    for (let q = 0; q < k; q++) if (aw[q] > 0) { pr[q] = ar[q] / aw[q]; pg[q] = ag[q] / aw[q]; pb[q] = ab[q] / aw[q]; pa[q] = alpha ? aa[q] / aw[q] : 255; }
  }
  const count = k + (hasTransparent ? 1 : 0);
  const rgba = new Uint8Array(count * 4);
  for (let q = 0; q < k; q++) {
    rgba[q * 4] = Math.round(pr[q]); rgba[q * 4 + 1] = Math.round(pg[q]); rgba[q * 4 + 2] = Math.round(pb[q]);
    rgba[q * 4 + 3] = alpha ? Math.round(pa[q]) : 255;
  }
  let transparentIndex = -1;
  if (hasTransparent) transparentIndex = k;
  return { rgba, count, transparentIndex, exact: false };
}

/** Nearest-palette-colour lookup with a coarse cache. */
export class Mapper {
  private cache: Int16Array;
  /** alpha images: fully opaque pixels use a finer table than translucent ones */
  private opaqueCache: Int16Array | null = null;
  private exactMap: Map<number, number> | null = null;
  private readonly alpha: boolean;
  private readonly pal: Palette;
  /** number of palette entries that are real colours (excludes the transparent slot) */
  private readonly n: number;

  constructor(pal: Palette, alpha: boolean) {
    this.pal = pal;
    this.alpha = alpha;
    this.n = pal.count;
    // 7 bits/channel when opaque, 6-6-6-4 with alpha: fine enough that smooth gradients keep every palette level
    this.cache = new Int16Array(alpha ? 1 << 22 : 1 << 21).fill(-1);
    if (alpha) this.opaqueCache = new Int16Array(1 << 21).fill(-1);
    if (pal.exact) {
      this.exactMap = new Map();
      for (let i = 0; i < pal.count; i++) {
        if (i === pal.transparentIndex) continue;
        const v = (pal.rgba[i * 4] | (pal.rgba[i * 4 + 1] << 8) | (pal.rgba[i * 4 + 2] << 16) | ((alpha ? pal.rgba[i * 4 + 3] : 255) << 24)) >>> 0;
        this.exactMap.set(v, i);
      }
    }
  }

  private search(r: number, g: number, b: number, a: number): number {
    const p = this.pal.rgba;
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.n; i++) {
      if (i === this.pal.transparentIndex) continue;
      const o = i * 4;
      const dr = r - p[o], dg = g - p[o + 1], db = b - p[o + 2];
      let d = WR * dr * dr + WG * dg * dg + WB * db * db;
      if (this.alpha) { const da = a - p[o + 3]; d += WA * da * da; }
      if (d < bd) { bd = d; best = i; if (d === 0) break; }
    }
    return best;
  }

  nearest(r: number, g: number, b: number, a = 255): number {
    if (this.exactMap) {
      const v = (r | (g << 8) | (b << 16) | ((this.alpha ? a : 255) << 24)) >>> 0;
      const hit = this.exactMap.get(v);
      if (hit !== undefined) return hit;
    }
    let key: number, cr: number, cg: number, cb: number, ca = 255;
    if (this.opaqueCache && a === 255) {
      key = ((r >> 1) << 14) | ((g >> 1) << 7) | (b >> 1);
      let v = this.opaqueCache[key];
      if (v < 0) { v = this.search(r & ~1, g & ~1, b & ~1, 255); this.opaqueCache[key] = v; }
      return v;
    }
    if (this.alpha) {
      key = ((r >> 2) << 16) | ((g >> 2) << 10) | ((b >> 2) << 4) | (a >> 4);
      cr = (r & ~3) | 2; cg = (g & ~3) | 2; cb = (b & ~3) | 2; ca = (a & ~15) | 8;
    } else {
      key = ((r >> 1) << 14) | ((g >> 1) << 7) | (b >> 1);
      cr = r & ~1; cg = g & ~1; cb = b & ~1;
    }
    let v = this.cache[key];
    if (v < 0) { v = this.search(cr, cg, cb, ca); this.cache[key] = v; }
    return v;
  }
}

export const BAYER8 = (() => {
  const m = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
    12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
    15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
  ];
  return Float32Array.from(m, (v) => (v + 0.5) / 64 - 0.5);
})();

/** Bayer amplitude in 0..255 units depending on palette size. */
export function bayerAmplitude(colors: number): number {
  return Math.min(48, Math.max(8, 255 / Math.cbrt(Math.max(2, colors))));
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

/** Maps an RGBA image onto the palette. Returns one palette index per pixel. */
export function mapImage(
  data: Pixels, width: number, height: number, pal: Palette, alpha: boolean, dither: DitherMode, strength = 0.85,
): Uint8Array {
  const mapper = new Mapper(pal, alpha);
  const out = new Uint8Array(width * height);
  const t = pal.transparentIndex;
  if (pal.exact || dither === 'none') {
    for (let i = 0, p = 0; p < out.length; p++, i += 4) {
      const a = alpha ? data[i + 3] : 255;
      out[p] = a === 0 && t >= 0 ? t : mapper.nearest(data[i], data[i + 1], data[i + 2], a);
    }
    return out;
  }
  if (dither === 'bayer') {
    const amp = bayerAmplitude(pal.count) * strength;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x, i = p * 4;
        const a = alpha ? data[i + 3] : 255;
        if (a === 0 && t >= 0) { out[p] = t; continue; }
        const o = BAYER8[((y & 7) << 3) | (x & 7)] * amp;
        out[p] = mapper.nearest(clamp(data[i] + o), clamp(data[i + 1] + o), clamp(data[i + 2] + o), a);
      }
    }
    return out;
  }
  // Floyd–Steinberg, serpentine
  const ch = alpha ? 4 : 3;
  let cur = new Float32Array((width + 2) * ch);
  let nxt = new Float32Array((width + 2) * ch);
  const p8 = pal.rgba;
  for (let y = 0; y < height; y++) {
    const ltr = (y & 1) === 0;
    for (let s = 0; s < width; s++) {
      const x = ltr ? s : width - 1 - s;
      const p = y * width + x, i = p * 4;
      const e = (x + 1) * ch;
      const a0 = alpha ? data[i + 3] : 255;
      if (a0 === 0 && t >= 0) { out[p] = t; continue; }
      const r = clamp(data[i] + cur[e]), g = clamp(data[i + 1] + cur[e + 1]), b = clamp(data[i + 2] + cur[e + 2]);
      const a = alpha ? clamp(a0 + cur[e + 3]) : 255;
      const q = mapper.nearest(r, g, b, a);
      out[p] = q;
      const er = (r - p8[q * 4]) * strength, eg = (g - p8[q * 4 + 1]) * strength, eb = (b - p8[q * 4 + 2]) * strength;
      const ea = alpha ? (a - p8[q * 4 + 3]) * strength : 0;
      const dx = ltr ? ch : -ch;
      // right
      cur[e + dx] += er * 7 / 16; cur[e + dx + 1] += eg * 7 / 16; cur[e + dx + 2] += eb * 7 / 16;
      // below-left, below, below-right
      nxt[e - dx] += er * 3 / 16; nxt[e - dx + 1] += eg * 3 / 16; nxt[e - dx + 2] += eb * 3 / 16;
      nxt[e] += er * 5 / 16; nxt[e + 1] += eg * 5 / 16; nxt[e + 2] += eb * 5 / 16;
      nxt[e + dx] += er / 16; nxt[e + dx + 1] += eg / 16; nxt[e + dx + 2] += eb / 16;
      if (alpha) {
        cur[e + dx + 3] += ea * 7 / 16; nxt[e - dx + 3] += ea * 3 / 16; nxt[e + 3] += ea * 5 / 16; nxt[e + dx + 3] += ea / 16;
      }
    }
    const tmp = cur; cur = nxt; nxt = tmp; nxt.fill(0);
  }
  return out;
}

/** Collects up to `max` evenly spaced RGBA pixels from an image (for palette building). */
export function samplePixels(data: Pixels, max: number, into?: number[]): number[] {
  const n = data.length >> 2;
  const step = Math.max(1, Math.floor(n / max));
  const out = into ?? [];
  const view = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >> 2);
  for (let p = 0; p < n; p += step) out.push(view[p]);
  return out;
}

export function samplesToPixels(samples: number[]): Uint8Array {
  const u32 = Uint32Array.from(samples);
  return new Uint8Array(u32.buffer);
}
