/**
 * Still-image compression that targets a hard byte limit while keeping quality as high as possible.
 * Strategy: keep the original if it already fits → highest quality that fits at full resolution →
 * (only if the quality floor still does not fit) the largest resolution that fits, then re-maximise quality.
 */
import type { ImageFormat, ImageParams, ResultInfo } from './types';
import { buildPalette, hasAlpha, mapImage, samplePixels, samplesToPixels, exactPalette } from './quantize';
import { encodeIndexedPng } from './png-writer';
import { GifWriter } from './gif-writer';

export type Report = (progress: number, stage: string, attempt?: number, detail?: string) => void;

export const MIME: Record<ImageFormat, string> = {
  jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif',
};
export const EXT: Record<ImageFormat, string> = { jpeg: 'jpg', png: 'png', webp: 'webp', avif: 'avif', gif: 'gif' };

interface Encoded { bytes: Uint8Array; width: number; height: number; scale: number; quality?: number; colors?: number }

class Canceled extends Error {}

function makeCanvas(w: number, h: number): OffscreenCanvas {
  return new OffscreenCanvas(w, h);
}

/** High-quality resize into RGBA ImageData. Flattens on white when `opaque`. */
export async function rasterize(src: ImageBitmap, w: number, h: number, opaque: boolean): Promise<ImageData> {
  let source: ImageBitmap = src;
  let created: ImageBitmap | null = null;
  if (w !== src.width || h !== src.height) {
    try {
      created = await createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      source = created;
    } catch {
      // Progressive halving fallback for browsers without resize options
      let cw = src.width, ch = src.height;
      let cur: CanvasImageSource = src;
      while (cw / 2 >= w && ch / 2 >= h) {
        cw = Math.round(cw / 2); ch = Math.round(ch / 2);
        const c = makeCanvas(cw, ch);
        const cx = c.getContext('2d')!;
        cx.imageSmoothingQuality = 'high';
        cx.drawImage(cur, 0, 0, cw, ch);
        cur = c;
      }
      const c = makeCanvas(w, h);
      const cx = c.getContext('2d')!;
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(cur, 0, 0, w, h);
      created = c.transferToImageBitmap();
      source = created;
    }
  }
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  if (opaque) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
  ctx.drawImage(source, 0, 0, w, h);
  created?.close();
  return ctx.getImageData(0, 0, w, h);
}

// ---------- codec adapters (lazy-loaded WebAssembly) ----------

async function encodeJpeg(img: ImageData, q: number): Promise<Uint8Array> {
  const { default: encode } = await import('@jsquash/jpeg/encode.js');
  return new Uint8Array(await encode(img, {
    quality: q, progressive: true, optimize_coding: true,
    // 4:4:4 chroma for very high quality keeps text/UI edges crisp
    auto_subsample: q < 90, chroma_subsample: q >= 90 ? 1 : 2,
  }));
}

async function encodeWebp(img: ImageData, q: number, lossless = false): Promise<Uint8Array> {
  const { default: encode } = await import('@jsquash/webp/encode.js');
  return new Uint8Array(await encode(img, lossless ? { lossless: 1, quality: 100, method: 4, exact: 0 } : { quality: q, method: 4 }));
}

async function encodeAvif(img: ImageData, q: number): Promise<Uint8Array> {
  const { default: encode } = await import('@jsquash/avif/encode.js');
  return new Uint8Array(await encode(img, { quality: q, speed: img.width * img.height > 4e6 ? 8 : 6 }));
}

async function oxipng(png: Uint8Array | ImageData, pixels: number): Promise<Uint8Array> {
  const { default: optimise } = await import('@jsquash/oxipng/optimise.js');
  const level = pixels > 8e6 ? 1 : 2;
  const input = png instanceof ImageData ? png : (png.slice().buffer as ArrayBuffer);
  return new Uint8Array(await optimise(input, { level, interlace: false, optimiseAlpha: true }));
}

async function encodePngLossless(img: ImageData): Promise<Uint8Array> {
  // Exact palette when ≤256 colours (lossless), otherwise truecolour
  const alpha = hasAlpha(img.data);
  const pal = exactPalette(img.data, 256, alpha);
  if (pal) {
    const idx = mapImage(img.data, img.width, img.height, pal, alpha, 'none');
    const png = await encodeIndexedPng(img.width, img.height, idx, pal);
    try { return await oxipng(png, img.width * img.height); } catch { return png; }
  }
  try {
    return await oxipng(img, img.width * img.height);
  } catch {
    const c = makeCanvas(img.width, img.height);
    c.getContext('2d')!.putImageData(img, 0, 0);
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  }
}

async function encodePngQuantized(img: ImageData, colors: number, dither: ImageParams['dither'], polish: boolean): Promise<Uint8Array> {
  const alpha = hasAlpha(img.data);
  const samples = img.width * img.height > 2e6 ? samplesToPixels(samplePixels(img.data, 2e6)) : img.data;
  const pal = buildPalette(samples, colors, alpha);
  const idx = mapImage(img.data, img.width, img.height, pal, alpha, dither);
  const png = await encodeIndexedPng(img.width, img.height, idx, pal);
  if (!polish) return png;
  try {
    const o = await oxipng(png, img.width * img.height);
    return o.length < png.length ? o : png;
  } catch { return png; }
}

async function encodeGifStill(img: ImageData, colors: number, dither: ImageParams['dither']): Promise<Uint8Array> {
  const alpha = hasAlpha(img.data);
  const samples = img.width * img.height > 2e6 ? samplesToPixels(samplePixels(img.data, 2e6)) : img.data;
  // GIF only supports binary transparency
  const pal = buildPalette(samples, Math.min(256, colors), false, alpha ? 1 : 0);
  let transparentIndex = -1;
  if (alpha) {
    transparentIndex = pal.count;
    const r = new Uint8Array((pal.count + 1) * 4);
    r.set(pal.rgba.subarray(0, pal.count * 4));
    pal.rgba = r;
    pal.count += 1;
    pal.transparentIndex = transparentIndex; // excluded from the Mapper (and its exact-colour map)
  }
  const idx = mapImage(img.data, img.width, img.height, pal, false, dither);
  if (alpha) for (let p = 0, i = 3; p < idx.length; p++, i += 4) if (img.data[i] < 128) idx[p] = transparentIndex;
  const w = new GifWriter(img.width, img.height, pal.rgba, pal.count, false);
  w.addFrame({ indices: idx, x: 0, y: 0, width: img.width, height: img.height, delay: 0, transparentIndex, disposal: 0 });
  return new Uint8Array(await w.finish().arrayBuffer());
}

// ---------- search ----------

function fitBox(w: number, h: number, maxW: number, maxH: number): [number, number] {
  let s = 1;
  if (maxW > 0 && w > maxW) s = Math.min(s, maxW / w);
  if (maxH > 0 && h > maxH) s = Math.min(s, maxH / h);
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

export async function compressImage(
  bitmap: ImageBitmap, file: Blob, srcFormat: string | null, params: ImageParams, report: Report, signal: { canceled: boolean },
): Promise<{ blob: Blob; info: ResultInfo }> {
  const notes: ResultInfo['notes'] = [];
  let p = params;
  const fmt = p.format;
  p = { ...p, colors: p.colors ? Math.min(256, Math.max(2, Math.round(p.colors))) : 0, quality: Math.min(100, Math.max(0, Math.round(p.quality || 0))), minQuality: Math.min(100, Math.max(1, Math.round(p.minQuality || 1))) };
  let [baseW, baseH] = fitBox(bitmap.width, bitmap.height, p.maxWidth, p.maxHeight);
  // Codec limits: WebP ≤ 16383 px per side; keep the working raster within a safe pixel budget for WebAssembly memory.
  {
    const maxPx = fmt === 'png' || fmt === 'gif' ? 100e6 : fmt === 'avif' ? 35e6 : 60e6;
    let s = Math.min(1, Math.sqrt(maxPx / (baseW * baseH)));
    if (fmt === 'webp') s = Math.min(s, 16383 / baseW, 16383 / baseH);
    if (s < 1) { baseW = Math.max(1, Math.floor(baseW * s)); baseH = Math.max(1, Math.floor(baseH * s)); }
  }
  const resizedByUser = baseW !== bitmap.width || baseH !== bitmap.height;
  let attempts = 0;

  // 1) Already compliant → keep the original bytes (zero quality loss)
  if (p.keepOriginal && srcFormat === fmt && !resizedByUser && p.quality === 0 && file.size <= p.maxBytes) {
    notes.push(['note.keptOriginal']);
    return { blob: new Blob([file], { type: MIME[fmt] }), info: { width: bitmap.width, height: bitmap.height, notes, attempts: 0 } };
  }

  const opaque = fmt === 'jpeg';
  const cache = new Map<string, ImageData>();
  const pixelsAt = async (scale: number): Promise<ImageData> => {
    const w = Math.max(1, Math.round(baseW * scale)), h = Math.max(1, Math.round(baseH * scale));
    const key = `${w}x${h}`;
    let img = cache.get(key);
    if (!img) {
      img = await rasterize(bitmap, w, h, opaque);
      cache.clear(); // keep memory bounded: only one raster at a time
      cache.set(key, img);
    }
    return img;
  };
  const check = () => { if (signal.canceled) throw new Canceled('canceled'); };

  const lossy = fmt === 'jpeg' || fmt === 'webp' || fmt === 'avif';
  const encodeAt = async (scale: number, q: number, polish = true): Promise<Encoded> => {
    check();
    attempts++;
    const img = await pixelsAt(scale);
    report(Math.min(0.95, attempts / 14), 'encode', attempts, `${img.width}×${img.height}${lossy ? ` q${q}` : q ? ` ${q}c` : ''}`);
    let bytes: Uint8Array;
    switch (fmt) {
      case 'jpeg': bytes = await encodeJpeg(img, q); break;
      case 'webp': bytes = q >= 101 ? await encodeWebp(img, 100, true) : await encodeWebp(img, q); break;
      case 'avif': bytes = await encodeAvif(img, q); break;
      case 'png': bytes = q === 0 ? await encodePngLossless(img) : await encodePngQuantized(img, q, p.dither, polish); break;
      case 'gif': bytes = await encodeGifStill(img, q || 256, p.dither); break;
    }
    check();
    return { bytes, width: img.width, height: img.height, scale, quality: lossy ? q : undefined, colors: lossy ? undefined : q || undefined };
  };

  const max = p.maxBytes;
  const fits = (e: Encoded) => e.bytes.length <= max;

  /** Highest q in [lo, hi] that fits at `scale`. Returns null when even `lo` doesn't fit (with that result). */
  const bestQuality = async (scale: number, lo: number, hi: number): Promise<{ best: Encoded | null; atLo: Encoded | null }> => {
    const top = await encodeAt(scale, hi);
    if (fits(top)) return { best: top, atLo: null };
    if (lo >= hi) return { best: null, atLo: top };
    const bottom = await encodeAt(scale, lo);
    if (!fits(bottom)) return { best: null, atLo: bottom };
    let best = bottom;
    let a = lo, b = hi; // a fits, b does not
    while (b - a > 1) {
      const m = (a + b) >> 1;
      const e = await encodeAt(scale, m);
      if (fits(e)) { a = m; best = e; } else b = m;
    }
    return { best, atLo: null };
  };

  /** Largest scale (≤1) at which encodeAt(scale, q) fits. */
  const bestScale = async (q: number, first: Encoded): Promise<Encoded | null> => {
    if (!p.allowResize) return null;
    let lo = 0, hi = 1; // lo fits (unknown yet), hi does not
    let loEnc: Encoded | null = null;
    let s = Math.sqrt(max / first.bytes.length) * 0.97;
    for (let i = 0; i < 9; i++) {
      s = Math.min(Math.max(s, 0.01), hi * 0.995);
      const e = await encodeAt(s, q, false);
      if (fits(e)) { lo = s; loEnc = e; } else hi = s;
      if (loEnc && hi / lo < 1.015) break;
      if (Math.round(baseW * hi) - Math.round(baseW * lo) <= 1 && loEnc) break;
      s = loEnc ? Math.sqrt(lo * hi) : s * Math.sqrt(max / e.bytes.length) * 0.97;
    }
    if (loEnc) {
      notes.push(['note.resized', { w: loEnc.width, h: loEnc.height }]);
    }
    return loEnc ? { ...loEnc, quality: lossy ? q : undefined } : null;
  };

  let result: Encoded | null = null;

  if (lossy) {
    const qMax = 100;
    if (p.quality > 0) {
      const e = await encodeAt(1, p.quality);
      result = fits(e) ? e : null;
      if (!result) {
        const s = await bestScale(p.quality, e);
        result = s;
      }
    } else {
      // WebP from a lossless source: try lossless first
      if (fmt === 'webp' && (srcFormat === 'png' || srcFormat === 'gif' || srcFormat === 'webp')) {
        const e = await encodeAt(1, 101);
        if (fits(e)) { result = e; notes.push(['note.lossless']); }
      }
      if (!result) {
        const floor = Math.min(Math.max(1, p.minQuality), qMax);
        const r = await bestQuality(1, floor, qMax);
        result = r.best;
        if (!result && r.atLo) {
          const s = await bestScale(floor, r.atLo);
          if (s) {
            // re-maximise quality at the chosen resolution
            const r2 = await bestQuality(s.scale, floor, qMax);
            result = r2.best ?? s;
          }
        }
      }
    }
  } else if (fmt === 'png') {
    if (p.colors === 0) {
      const e = await encodeAt(1, 0);
      if (fits(e)) { result = e; notes.push(['note.lossless']); }
      else {
        const q = await encodeAt(1, 256);
        if (fits(q)) { result = q; notes.push(['note.quantized', { n: 256 }]); }
        else { result = await bestScale(256, q); if (result) notes.push(['note.quantized', { n: 256 }]); }
      }
    } else {
      const e = await encodeAt(1, p.colors);
      result = fits(e) ? e : await bestScale(p.colors, e);
      notes.push(['note.quantized', { n: p.colors }]);
    }
    // Downscaled palette PNG: the search used the fast encoder; polish with oxipng and spend the headroom.
    if (result && result.colors && result.scale < 1) {
      let best = result;
      let polished = await encodeAt(best.scale, best.colors!, true);
      if (fits(polished)) best = polished;
      for (let i = 0; i < 3 && fits(polished) && polished.bytes.length < max * 0.96 && best.scale < 1; i++) {
        const s = Math.min(1, best.scale * Math.sqrt(max / polished.bytes.length) * 0.99);
        if (Math.round(baseW * s) <= best.width) break;
        polished = await encodeAt(s, best.colors!, true);
        if (fits(polished)) best = polished;
      }
      result = best;
      const rn = notes.findIndex((n) => n[0] === 'note.resized');
      if (rn >= 0) notes.splice(rn, 1);
      if (result.scale < 1) notes.push(['note.resized', { w: result.width, h: result.height }]);
    }
  } else {
    // GIF still
    const colors = p.colors || 256;
    const e = await encodeAt(1, colors);
    result = fits(e) ? e : await bestScale(colors, e);
  }

  if (!result) {
    const err = new Error('cannot-fit');
    (err as Error & { code?: string }).code = 'cannot-fit';
    throw err;
  }
  report(1, 'done', attempts);
  if (result.width < bitmap.width && !notes.some((n) => n[0] === 'note.resized')) notes.push(['note.resized', { w: result.width, h: result.height }]);
  if (result.quality && !notes.some((n) => n[0] === 'note.lossless')) notes.push(['note.quality', { q: result.quality }]);
  return {
    blob: new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: MIME[fmt] }),
    info: { width: result.width, height: result.height, notes, attempts, quality: result.quality, colors: result.colors },
  };
}

export { Canceled };
